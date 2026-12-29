"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { randomBytes } = require("node:crypto");
const { once } = require("node:events");
const { mkdirSync, mkdtempSync, readFileSync } = require("node:fs");
const { join } = require("node:path");
const { DatabaseSync } = require("node:sqlite");
const { createApp } = require("../server");

test("admin rotation requires reauthentication, revokes sessions and persists across restarts", async (t) => {
  const base = join(__dirname, "../.qa");
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, "admin-"));
  const origin = "http://127.0.0.1:36577";
  const old = randomBytes(24).toString("hex"),
    next = randomBytes(24).toString("hex");
  const initial = { ADMIN_USER: "관리자", ADMIN_PASSWORD: old };
  let server, url;
  async function start(credentials) {
    server = createApp({ ...credentials, PRIVATE_DIR: dir, APP_ORIGIN: origin });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    url = "http://127.0.0.1:" + server.address().port + "/api/";
  }
  async function stop() {
    if (!server?.listening) return;
    server.close();
    await once(server, "close");
  }
  t.after(stop);
  const request = (path, cookie = "", body, source = origin) =>
    fetch(url + path, {
      method: body ? "POST" : "GET",
      headers: { cookie, origin: source, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const login = async (user, password, status = 200) => {
    const res = await request("login", "", { user, password });
    assert.equal(res.status, status);
    return res.headers.get("set-cookie")?.split(";")[0];
  };
  await start(initial);
  const a = await login("관리자", old),
    b = await login("관리자", old);
  const change = { username: "새관리자", currentPassword: old, newPassword: next, confirmPassword: next };
  const write = (patch = {}) => request("admin-account", a, { ...change, ...patch });
  assert.equal((await request("admin-account", "", change)).status, 401);
  assert.equal((await request("admin-account", a, change, "https://example.invalid")).status, 403);
  assert.equal((await write({ currentPassword: next })).status, 422);
  assert.equal((await write({ username: " " })).status, 400);
  assert.equal(
    (await write({ newPassword: next.slice(0, 3), confirmPassword: next.slice(0, 3) })).status,
    400,
  );
  assert.equal((await write({ confirmPassword: old })).status, 400);
  const results = await Promise.all([write(), write()]);
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 401]);
  assert.match(results.find((r) => r.ok).headers.get("set-cookie"), /Max-Age=0/);
  for (const cookie of [a, b]) assert.equal((await request("dashboard", cookie)).status, 401);
  await login("관리자", old, 401);
  await login("새관리자", old, 401);
  await stop();
  const file = join(dir, "settings.sqlite");
  const db = new DatabaseSync(file, { readOnly: true });
  const row = db.prepare("SELECT * FROM admin_credentials").get();
  db.close();
  assert.equal(row.hash.length, 64);
  assert.equal(row.salt.length, 32);
  assert.equal(row.revision, 1);
  for (const pw of [old, next]) assert.equal(readFileSync(file).includes(pw), false);
  await start(initial);
  await login("관리자", old, 401);
  const cookie = await login("새관리자", next);
  const dashboard = await (await request("dashboard", cookie)).json();
  assert.equal(dashboard.user, "새관리자");
  assert.equal(JSON.stringify(dashboard).includes(next), false);
  assert.equal(
    (
      await request("admin-account", cookie, {
        username: "이름변경",
        currentPassword: next,
        newPassword: "",
        confirmPassword: "",
      })
    ).status,
    200,
  );
  await stop();
  await start({});
  await login("새관리자", next, 401);
  const last = await login("이름변경", next);
  assert.equal(
    (
      await request("admin-account", last, {
        ...change,
        username: "이름변경",
        currentPassword: next,
        newPassword: old,
        confirmPassword: old,
      })
    ).status,
    200,
  );
  await login("이름변경", old);
});

test("four-character admin passwords retain leading zeroes on bootstrap, rotation and restart", async (t) => {
  const base = join(__dirname, "../.qa");
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, "login-"));
  const origin = "http://127.0.0.1:36577";
  const password = String(randomBytes(1)[0]).padStart(4, "0");
  const next = String(300 + randomBytes(1)[0]).padStart(4, "0");
  const config = { PRIVATE_DIR: dir, APP_ORIGIN: origin, ADMIN_USER: "admin", ADMIN_PASSWORD: password };
  for (const invalid of [password.slice(1), "    ", ""]) {
    assert.throws(() => createApp({ ...config, ADMIN_PASSWORD: invalid }), /ADMIN_PASSWORD/);
  }
  let server, url;
  async function start() {
    server = createApp(config);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    url = "http://127.0.0.1:" + server.address().port;
  }
  async function close() {
    if (!server?.listening) return;
    server.close();
    await once(server, "close");
  }
  t.after(close);
  const post = (route, body, cookie = "") =>
    fetch(url + "/api/" + route, {
      method: "POST",
      headers: { origin, cookie, "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
  const login = (value) => post("login", { user: config.ADMIN_USER, password: value });
  await start();
  for (const path of ["/", "/login", "/login/"]) {
    const page = await fetch(url + path);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /src="\/app.js"/);
  }
  assert.equal((await fetch(url + "/api/dashboard")).status, 401);
  const response = await login(password);
  assert.equal(response.status, 200);
  const cookie = response.headers.get("set-cookie").split(";")[0];
  const change = (value) =>
    post(
      "admin-account",
      {
        username: config.ADMIN_USER,
        currentPassword: password,
        newPassword: value,
        confirmPassword: value,
      },
      cookie,
    );
  assert.equal((await change(next.slice(1))).status, 400);
  assert.equal((await change(next)).status, 200);
  assert.equal((await fetch(url + "/api/dashboard", { headers: { cookie } })).status, 401);
  await close();
  await start();
  assert.equal((await login(password)).status, 401);
  assert.equal((await login(next)).status, 200);
});
