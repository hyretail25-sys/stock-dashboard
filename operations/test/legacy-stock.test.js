"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { DatabaseSync } = require("node:sqlite");
const { readFileSync } = require("node:fs");
const { join } = require("node:path");
const { stockSource } = require("../stock-source");
const { read, inventory } = require("../domain");
const root = join(__dirname, "../.."),
  noFiles = join(__dirname, ".empty-input");
const seed = read(join(root, "suppliers.json")),
  snapshot = read(join(root, "data.json")),
  catalog = read(join(root, "ingredients.json"));

test("the private dashboard uses the original template compute function", () => {
  const source = readFileSync(join(root, "template.html"), "utf8");
  const original = source
    .slice(source.indexOf("function compute(p) {"), source.indexOf("function baseDate()"))
    .trim();
  const port = readFileSync(join(__dirname, "../legacy-stock.js"), "utf8");
  const strip = (s) =>
    s
      .split(/\r?\n/)
      .map((x) => x.trim())
      .join("\n");
  assert.ok(original.includes("daysLeft") && strip(port).includes(strip(original)));
  const { rows } = inventory(snapshot, seed, null);
  if (snapshot.updatedAt === "2026-12-18 13:48") {
    const a = rows.find((r) => r.code === "02992"),
      b = rows.find((r) => r.code === "02966");
    assert.deepEqual([a.days, a.out, a.target, a.status], [43, "2027-01-31", 175, "주의"]);
    assert.deepEqual([b.days, b.out, b.target], [123, "2027-04-21", 55]);
    assert.equal(rows.filter((r) => catalog.items[r.code]?.part).length, 15);
    assert.equal(rows.find((r) => r.code === "03000").stock, 31);
    assert.equal(
      rows.some((r) => r.code === "03132"),
      false,
    );
  }
});
test("fractional stock days include source time, and standard reorder is independent of draft rules", () => {
  const p = { code: "009", name: "test", daily: Array(14).fill(2), stock: 4, backlog: 1 };
  const store = {
    settings: { weeks: 6, lead: 7 },
    products: { "009": { weeks: 2, moq: 50 } },
    suppliers: [],
  };
  const calc = () => inventory({ updatedAt: "2026-12-18 13:48", products: [p] }, store, null).rows[0];
  const r = calc();
  assert.deepEqual([r.days, r.out, r.reorder, r.qty, r.status], [1, "2026-12-20", 25, 50, "발주 필요"]);
  p.stock = 29;
  assert.deepEqual([calc().status, calc().reorder], ["발주 필요", 0]);
  p.stock = 71;
  assert.equal(calc().status, "주의");
  p.stock = 72;
  assert.equal(calc().status, "충분");
  p.stock = 0;
  assert.equal(calc().status, "품절");
  p.daily.fill(0);
  p.backlog = 0;
  assert.deepEqual([calc().days, calc().out, calc().status], [null, null, "판매없음"]);
});
test("one read-only refresh for simultaneous requests, last good pair survives errors and restarts", async (t) => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const current = structuredClone(snapshot);
  current.products[0].stock += 3;
  const calls = [];
  const request = async (url, options) => {
    calls.push([url, options.method, options.credentials, options.redirect, options.body]);
    return Response.json(url.endsWith("/data.json") ? current : catalog);
  };
  const feed = stockSource(db, noFiles, root, request);
  await Promise.all([feed.refresh(), feed.refresh(), feed.refresh(true)]);
  await feed.refresh();
  assert.equal(calls.length, 2);
  for (const [i, f] of ["data.json", "ingredients.json"].entries()) {
    assert.deepEqual(calls[i], [
      "https://hyretail25-sys.github.io/stock-dashboard/" + f,
      "GET",
      "omit",
      "error",
      undefined,
    ]);
  }
  assert.equal(feed.info(feed.snapshot()).kind, "dashboard");
  assert.equal(feed.snapshot().products[0].stock, current.products[0].stock);
  for (const bad of [
    async () => {
      throw Error("offline");
    },
    async (url) =>
      Response.json(url.endsWith("data.json") ? { ...current, updatedAt: "2020-01-01 00:00" } : catalog),
    async (url) => Response.json(url.endsWith("data.json") ? snapshot : { ...catalog, items: {} }),
    async (url) =>
      Response.json(
        url.endsWith("data.json")
          ? { ...snapshot, products: [current.products[0], current.products[0]] }
          : catalog,
      ),
  ]) {
    const restored = stockSource(db, noFiles, root, bad);
    await restored.refresh(true);
    assert.equal(restored.info(restored.snapshot()).failed, true);
    assert.equal(restored.snapshot().products[0].stock, current.products[0].stock);
    assert.deepEqual(restored.ingredients(), catalog);
  }
});
