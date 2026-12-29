"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { join } = require("node:path");
const fs = require("node:fs");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const { createApp } = require("../server");
const { collect } = require("../collect");
const { openVault } = require("../vault");
const { feeds, read } = require("../domain");
const { credentialSpecs, registry } = require("../connections");
const { pull, channelService } = require("../channel");
const random = () => randomBytes(32).toString("hex");
const master = () => randomBytes(32).toString("base64");
function temp() {
  const root = join(__dirname, "../.qa");
  fs.mkdirSync(root, { recursive: true });
  return fs.mkdtempSync(join(root, "vault-test-"));
}
function folder(t) {
  const path = temp();
  t.after(() => fs.rmSync(path, { recursive: true, force: true }));
  return path;
}
const response = (v) => ({ ok: true, json: async () => v });
const msg = (id, plainText, extra = {}) => ({
  chatId: id,
  chatType: "userChat",
  personType: "user",
  plainText,
  createdAt: 1750000000000,
  ...extra,
});
const chat = (id, extra = {}) => ({ id, state: "opened", ...extra });
test("admin-only write-only storage, env priority and fail closed on missing or different master", (t) => {
  const dir = folder(t),
    env = { OPS_VAULT_KEY: master() };
  const values = [random(), random()];
  let vault = openVault(dir, {});
  assert.equal(vault.save({ slot: "channel", rev: 0, values }), 403);
  vault.close();
  vault = openVault(dir, env);
  try {
    for (const slot of credentialSpecs.keys()) {
      const fields = slot === "channel_hook" ? values.slice(0, 1) : values;
      assert.equal(vault.save({ slot, rev: 0, values: fields }), 200);
      assert.ok(JSON.stringify(vault.resolve(slot)) === JSON.stringify(fields));
    }
    assert.equal(vault.save({ slot: "channel", rev: 0, values }), 409);
    assert.equal(vault.save({ slot: "smart_11", rev: 0, values }), 403);
    assert.equal(vault.save({ slot: "channel", rev: 1, values: [""] }), 400);
    assert.equal(vault.save({ slot: "channel", rev: 1, values }), 200);
    for (const s of [...values, env.OPS_VAULT_KEY]) {
      assert.ok(!JSON.stringify(registry(env, vault)).includes(s));
      for (const f of fs.readdirSync(dir)) assert.ok(!fs.readFileSync(join(dir, f)).includes(s));
    }
  } finally {
    vault.close();
  }
  vault = openVault(dir, { OPS_VAULT_KEY: master() });
  assert.equal(vault.enabled, false);
  assert.equal(vault.resolve("channel"), null);
  assert.equal(vault.save({ slot: "channel", rev: 2, values }), 403);
  vault.close();
  vault = openVault(dir, { ...env, CHANNEL_ACCESS_KEY: random() });
  assert.equal(vault.resolve("channel"), null);
  assert.equal(vault.save({ slot: "channel", rev: 2, values }), 403);
  vault.close();
  vault = openVault(dir, env);
  assert.ok(vault.resolve("channel")[1] === values[1]);
  vault.close();
});
test("ID-only history stays hidden until replaced by a full partner login", (t) => {
  const slot = "login_partner_02",
    spec = credentialSpecs.get(slot),
    values = [random(), random()];
  const vault = openVault(folder(t), { OPS_VAULT_KEY: master() });
  try {
    credentialSpecs.set(slot, { labels: ["ID"], keys: [] });
    assert.equal(vault.save({ slot, rev: 0, values: values.slice(0, 1) }), 200);
    credentialSpecs.set(slot, spec);
    assert.equal(vault.status(slot).idOnly, true);
    assert.equal(vault.resolve(slot), null);
    assert(!JSON.stringify(vault.status(slot)).includes(values[0]));
    assert.equal(vault.save({ slot, rev: 1, values }), 200);
    assert.equal(vault.status(slot).idOnly, false);
    assert.equal(vault.status(slot).configured, true);
  } finally {
    credentialSpecs.set(slot, spec);
    vault.close();
  }
});
test("collector uses only the active sealed account after restart", async (t) => {
  const dir = folder(t),
    env = { OPS_VAULT_KEY: master(), PRIVATE_DIR: dir },
    vault = openVault(dir, env);
  const values = [random(), random()];
  assert.equal(vault.save({ slot: "dnslogis_stock", rev: 0, values }), 200);
  assert.equal(vault.save({ slot: "herelogis_stock", rev: 0, values }), 403);
  vault.close();
  const result = await collect(env, async (site, a, b) => {
    assert.ok(a === values[0] && b === values[1]);
    return { ...read(join(__dirname, "../../data.json")), site };
  });
  assert.deepEqual(
    result.map((r) => [r.site, r.ok]),
    [["dnslogis", true]],
  );
});
test("allow only channel native or known Q&A accounts, not other feeds or forwarded Kakao/phone", (t) => {
  const dir = folder(t);
  const records = [
    ["채널톡", "channel"],
    ["스마트스토어", "smart_01"],
    ["쿠팡", "coupang_02"],
    ["카페24 Q&A", "cafe24_01"],
    ["카카오톡", "channel"],
    ["아톡", "phone"],
    ["카페24", "smart_01"],
    ["채널톡", "widget"],
    ["네이버페이", "naverpay"],
    ["토스", "toss"],
    ["채널톡", "channel", "kakao"],
    ["채널톡", "channel", "phone"],
    ["쿠팡", "coupang_01", null, "claim"],
    ["스마트스토어", "smart_11"],
  ];
  const input = records.map(([channel, account, medium, type], i) => ({
    id: String(i),
    at: "12:00",
    kind: "교환",
    text: "문의",
    channel,
    account,
    medium,
    type,
  }));
  input.push({ ...input[0], id: "other", contactMediumType: "kakao" });
  fs.writeFileSync(join(dir, "inbox.json"), JSON.stringify(input));
  assert.deepEqual(
    feeds(dir).tickets.map((t) => t.id),
    ["0", "1", "2", "3"],
  );
});
test("native read-only API pagination, photo handling, outbound/other media filtering and masking", async () => {
  const keys = [random(), random()],
    calls = [];
  const rows = await pull(keys, async (url, req) => {
    assert.equal(req.method, "GET");
    assert.equal(req.redirect, "error");
    assert.ok(req.headers["x-access-key"] === keys[0] && req.headers["x-access-secret"] === keys[1]);
    const u = new URL(url);
    assert.equal(u.origin, "https://api.channel.io");
    calls.push(u.pathname);
    if (u.pathname.endsWith("/user-chats"))
      return response(
        u.searchParams.has("since")
          ? { userChats: [chat("a"), chat("b"), chat("c")] }
          : {
              userChats: [
                chat("a"),
                chat("x", { contactMediumType: "kakao" }),
                chat("y", { contactMediumType: "phone" }),
              ],
              next: "next",
            },
      );
    const id = u.pathname.split("/").at(-2);
    if (id === "a") return response({ messages: [msg(id, "배송 조회 010-0000-0000 test@example.invalid")] });
    if (id === "b")
      return response({
        messages: [msg(id, "파손", { files: [{ contentType: "image/png", key: "private" }] })],
      });
    return response({ messages: [msg(id, "응답", { personType: "manager" })] });
  });
  assert.equal(calls.length, 5);
  assert.deepEqual(
    rows.map((r) => r.kind),
    ["배송", "파손"],
  );
  assert.match(rows[1].text, /사진 첨부/);
  assert.doesNotMatch(JSON.stringify(rows), /0000|example.invalid|private/);
});
test("channel cache is encrypted, survives a failed refresh and is scoped to its credential pair", async (t) => {
  const dir = folder(t),
    vault = openVault(dir, { OPS_VAULT_KEY: master() });
  const text = random().replace(/[0-9]/g, "x"),
    values = [random(), random()];
  vault.save({ slot: "channel", rev: 0, values });
  let failure = false;
  const channel = channelService(vault, async (url) => {
    if (failure) throw Error("offline");
    return response(url.includes("/messages") ? { messages: [msg("A", text)] } : { userChats: [chat("A")] });
  });
  await channel.sync();
  failure = true;
  await assert.rejects(channel.sync());
  const f = channel.combine({ tickets: [] });
  assert.equal(f.channelState.failed, true);
  assert.ok(f.tickets[0].text === text);
  assert.ok(!fs.readFileSync(join(dir, "vault.sqlite")).includes(text));
  vault.save({ slot: "channel", rev: 1, values: [random(), random()] });
  assert.equal(channel.combine({ tickets: null }).tickets, null);
  channel.close();
  vault.close();
});
test("authenticated same-origin settings, private API and webhook trigger without trusting pushed message", async (t) => {
  const dir = temp(),
    origin = "http://127.0.0.1:3480",
    key = master(),
    password = random(),
    values = [random(), random()],
    token = random();
  let requests = 0;
  const app = createApp(
    { ADMIN_USER: "ops", ADMIN_PASSWORD: password, PRIVATE_DIR: dir, APP_ORIGIN: origin, OPS_VAULT_KEY: key },
    {
      channelFetch: async (url) => {
        requests++;
        return response(
          url.includes("/messages") ? { messages: [msg("A", "섭취법")] } : { userChats: [chat("A")] },
        );
      },
    },
  );
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  t.after(async () => {
    app.close();
    await once(app, "close");
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const base = "http://127.0.0.1:" + app.address().port;
  let cookie = "";
  const http = async (path, body, site = origin, hook = "") => {
    const r = await fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: {
        "Content-Type": "application/json",
        Origin: site,
        Cookie: cookie,
        "x-channel-hook-token": hook,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await r.text();
    for (const s of [key, password, token, ...values]) assert.ok(!data.includes(s));
    return { code: r.status, data: JSON.parse(data), cookie: r.headers.get("set-cookie") };
  };
  const payload = { slot: "channel", values, rev: 0 };
  assert.equal((await http("/api/credentials", payload)).code, 401);
  cookie = (await http("/api/login", { user: "ops", password })).cookie.split(";")[0];
  assert.equal((await http("/api/credentials", payload, "https://example.org")).code, 403);
  assert.equal((await http("/api/credentials", payload)).code, 200);
  assert.equal((await http("/api/credentials")).code, 404);
  assert.equal((await http("/vault.sqlite")).code, 404);
  assert.equal((await http("/api/credentials", { slot: "channel_hook", rev: 0, values: [token] })).code, 200);
  assert.equal((await http("/api/channel/sync", {})).data.count, 1);
  const saved = cookie;
  cookie = "";
  const event = { type: "message", entity: msg("A", "untrusted") };
  assert.equal((await http("/hooks/channel", event)).code, 403);
  assert.equal((await http("/hooks/channel", event, origin, token)).code, 202);
  assert.equal((await http("/hooks/channel", event, origin, token)).code, 202);
  await new Promise((resolve) => setTimeout(resolve, 2200));
  cookie = saved;
  const dashboard = (await http("/api/dashboard")).data;
  assert.equal(dashboard.tickets[0].text, "섭취법");
  assert.equal(requests, 4);
});
