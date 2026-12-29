"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const { randomBytes } = require("node:crypto");
const { join } = require("node:path");
const { mkdtempSync, writeFileSync, mkdirSync, rmSync } = require("node:fs");
const { createApp } = require("../server");
const { inventory, feeds, read } = require("../domain");
const root = join(__dirname, "../..");
const snapshot = read(join(root, "data.json"));
const seed = read(join(root, "suppliers.json"));
function temporary(t, cleanup = true) {
  const base = join(__dirname, "../.qa");
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(join(base, "test-"));
  if (cleanup) t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test("real source, complete product codes, calculations and no invented supplier", () => {
  const result = inventory(snapshot, seed, null);
  assert.equal(result.rows.length, snapshot.products.length);
  assert.equal(result.daily.length, 14);
  for (const r of result.rows) {
    assert.equal(r.available, r.stock - r.backlog);
    assert.equal(
      r.sales,
      r.daily.slice(-7).reduce((x, y) => x + y),
    );
    if (!seed.suppliers.length) assert.equal(r.supplierId, null);
  }
  if (snapshot.updatedAt === "2026-12-18 13:48") {
    assert.equal(result.rows.length, 42);
    assert.equal(result.rows[0].days, 43);
    assert.equal(result.rows[0].status, "주의");
    assert.equal(result.drafts.length, 0);
    assert.equal(result.rows.filter((r) => r.sales > 0).length, 9);
  }
});
test("short series or duplicate codes are rejected", () => {
  const p = snapshot.products[0];
  assert.throws(() => inventory({ ...snapshot, products: [p, p] }, seed, null));
  assert.throws(() => inventory({ ...snapshot, products: [{ ...p, daily: [] }] }, seed, null));
});
test("shortage, MOQ, manual safety, no sales and partial receipts", () => {
  const products = snapshot.products.slice(0, 3).map((p, i) => ({
    ...p,
    stock: [10, 1, 0][i],
    backlog: i === 0 ? 2 : 0,
    daily: Array(14).fill(i === 0 ? 2 : 0),
  }));
  const [a, b, c] = products.map((p) => p.code);
  const store = {
    settings: { weeks: 2, lead: 7 },
    suppliers: [{ id: "A", lead: 3, moq: 12 }],
    products: {
      [a]: { supplierId: "A", cost: 20 },
      [b]: { supplierId: "A", cost: 5, safety: 4 },
    },
  };
  const src = { ...snapshot, products };
  const inbound = [{ code: a, qty: 12, received: 2, due: "2026-12-31" }];
  const result = inventory(src, store, inbound, "2026-12-28");
  assert.equal(result.drafts.length, 1);
  assert.equal(result.drafts[0].total, 300);
  assert.equal(result.drafts[0].due, "2026-12-31");
  assert.equal(result.rows.find((r) => r.code === a).incoming, 10);
  assert.equal(result.rows.find((r) => r.code === c).days, null);
  assert.equal(result.rows.find((r) => r.code === b).low, true);
  assert.equal(inventory(src, store, null).rows.find((r) => r.code === a).qty, 20);
  delete store.products[b].cost;
  assert.equal(inventory(src, store, null).drafts[0].total, null);
  assert.equal(inventory(src, seed, null).drafts[0].due, null);
});
test("exact receipt match, duplicate rejection, no customer fields in orders", (t) => {
  const dir = temporary(t),
    put = (file, v) => writeFileSync(join(dir, file + ".json"), JSON.stringify(v));
  assert.equal(feeds(dir).tickets, null);
  put("orders", [{ channel: "A", order: "1", state: "배송", address: "private" }]);
  put("inbox", []);
  put("purchases", [{ po: "p", code: "a", qty: 4, due: "2026-12-20" }]);
  const r = { id: "r", po: "p", code: "a", qty: 1 };
  put("receipts", [r, { ...r, id: "other", code: "b" }]);
  const f = feeds(dir);
  assert.equal(f.inbound[0].received, 1);
  assert.deepEqual(f.tickets, []);
  assert.ok(!("address" in f.orders[0]));
  put("receipts", [r, r]);
  assert.throws(() => feeds(dir));
});
test("no default login or HTTP production origin", () => {
  assert.throws(() => createApp({}));
  assert.throws(() =>
    createApp({
      NODE_ENV: "production",
      ADMIN_USER: "ops",
      ADMIN_PASSWORD: randomBytes(24).toString("hex"),
      APP_ORIGIN: "http://localhost",
    }),
  );
});
test("auth, same-origin, no file serving, session revocation, optimistic writes", async (t) => {
  const origin = "http://127.0.0.1:3480",
    password = randomBytes(24).toString("hex");
  const dir = temporary(t, false);
  const app = createApp({
    ADMIN_USER: "ops",
    ADMIN_PASSWORD: password,
    PRIVATE_DIR: dir,
    APP_ORIGIN: origin,
  });
  app.listen(0, "127.0.0.1");
  await once(app, "listening");
  t.after(async () => {
    app.close();
    await once(app, "close");
    rmSync(dir, { recursive: true, force: true });
  });
  const base = "http://127.0.0.1:" + app.address().port;
  let cookie = "";
  const request = (path, body, site = origin) =>
    fetch(base + path, {
      method: body ? "POST" : "GET",
      headers: { Origin: site, Cookie: cookie, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
  for (const path of [
    "/api/dashboard",
    "/data.json",
    "/photo/02992",
    "/private/settings.sqlite",
    "/ingredients.json",
    "/suppliers.json",
  ])
    assert.equal((await request(path)).status, 401);
  const auth = { user: "ops", password };
  assert.equal((await request("/api/login", auth, "https://example.org")).status, 403);
  assert.equal((await request("/api/login", { ...auth, password: "" })).status, 401);
  const response = await request("/api/login", auth);
  const header = response.headers.get("set-cookie");
  assert.match(header, /HttpOnly; SameSite=Strict/);
  cookie = header.split(";")[0];
  assert.equal((await request("/server.js")).status, 404);
  const res = await request("/api/dashboard");
  assert.match(res.headers.get("cache-control"), /no-store/);
  const data = await res.json();
  assert.equal(data.rows.length, snapshot.products.length);
  assert.equal(data.tickets, null);
  assert.deepEqual(
    data.connections.logistics.map((x) => x.site),
    ["dnslogis"],
  );
  assert.equal(data.connections.logistics[0].roles.length, 3);
  assert(!JSON.stringify(data).includes("herelogis"));
  assert.equal(
    (await request("/api/credentials", { slot: "herelogis_stock", rev: 0, values: [] })).status,
    403,
  );
  assert(!data.connections.logins.some((a) => a.slot.startsWith("api_")));
  assert.ok(!JSON.stringify(data).includes(password));
  const edit = { rev: data.store.rev, type: "settings", weeks: 9, lead: 10 };
  assert.equal((await request("/api/config", edit, "https://example.org")).status, 403);
  assert.equal((await request("/api/config", { ...edit, weeks: -1 })).status, 400);
  assert.equal((await request("/api/config", edit)).status, 200);
  assert.equal((await request("/api/config", edit)).status, 409);
  assert.equal((await (await request("/api/dashboard")).json()).store.settings.weeks, 9);
  assert.deepEqual(read(join(root, "suppliers.json")), seed);
  await request("/api/logout", {});
  assert.equal((await request("/api/dashboard")).status, 401);
});

test("collector rejects a regressed or incomplete snapshot within each site", (t) => {
  const { promote } = require("../collect");
  const dir = temporary(t),
    site = "dnslogis",
    next = { ...snapshot, site };
  assert.equal(promote(next, dir, site), snapshot.products.length);
  assert.throws(() =>
    promote({ ...next, updatedAt: "2099-01-01 00:00", products: next.products.slice(1) }, dir, site),
  );
  assert.throws(() => promote({ ...next, updatedAt: "2000-01-01 00:00" }, dir, site));
  assert.throws(() => promote({ ...next, site: "herelogis" }, dir, "herelogis"));
  assert.deepEqual(read(join(dir, "stock-dnslogis.json")), next);
  assert.deepEqual(read(join(root, "data.json")), snapshot);
});
