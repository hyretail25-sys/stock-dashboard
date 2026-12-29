"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { join } = require("node:path");
const fs = require("node:fs");
const { DatabaseSync } = require("node:sqlite");
const { randomUUID } = require("node:crypto");
const { registry, loginKeys, warehouses } = require("../connections");
const { collect } = require("../collect");
const { loadStock } = require("../stock");
const { convert } = require("../reader");
const { purchase, ticketDraft, aiDraft, reviewQueue } = require("../workflow");
const { build } = require("../documents");
const { feeds, read, inventory } = require("../domain");
const root = join(__dirname, "../.."),
  raw = read(join(root, "data.json")),
  seed = read(join(root, "suppliers.json"));
const product = raw.products.find((p) => p.code === "02992");
function folder(t) {
  const base = join(__dirname, "../.qa");
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(join(base, "multi-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const put = (dir, name, body) => fs.writeFileSync(join(dir, name + ".json"), JSON.stringify(body));
test("3 roles, 23 storefront slots, no secrets or excluded shop, duplicate held", () => {
  const env = {},
    secret = randomUUID();
  for (const site of warehouses)
    for (const role of ["stock", "po", "cs"]) for (const k of loginKeys(site, role)) env[k] = secret;
  env.CONNECT_SMART_11 = secret;
  env.CONNECT_CAFE24_01 = secret;
  assert.deepEqual(warehouses, ["dnslogis"]);
  assert.throws(() => loginKeys("herelogis", "stock"));
  const r = registry(env);
  assert.equal(r.logistics.flatMap((l) => l.roles).filter((a) => a.configured).length, 3);
  assert.deepEqual(
    ["카페24", "스마트스토어", "쿠팡"].map((g) => r.accounts.filter((a) => a.group === g).length),
    [10, 11, 2],
  );
  assert.equal(r.accounts.filter((a) => a.hold).length, 1);
  assert.equal(r.accounts.find((a) => a.id === "smart_11").configured, false);
  assert.equal(new Set(r.accounts.map((a) => a.id)).size, r.accounts.length);
  assert.ok(!JSON.stringify(r).includes(secret) && !JSON.stringify(r).includes("공쥬샵"));
});
test("only dnslogis collected, even when archived credentials and inventory remain", async (t) => {
  const dir = folder(t),
    secret = randomUUID();
  const env = { PRIVATE_DIR: dir, EZ_HERELOGIS_STOCK_ID: secret, EZ_HERELOGIS_STOCK_PW: secret };
  for (const key of loginKeys("dnslogis", "stock")) env[key] = secret;
  const archived = { site: "herelogis", updatedAt: raw.updatedAt, products: [product] };
  put(dir, "stock-herelogis", archived);
  put(dir, "data", archived);
  assert.deepEqual(loadStock(dir, root).products, raw.products);
  const report = await collect(env, async (site, id, pw) => {
    assert.ok(id === secret && id === pw);
    return { ...archived, site };
  });
  assert.deepEqual(report, [{ site: "dnslogis", ok: true, count: 1 }]);
  let x = loadStock(dir, root);
  assert.equal(x.unmapped, 1);
  assert.equal(x.products[0].code, "dnslogis__" + product.code);
  assert.equal(x.complete, true);
  put(dir, "sku-map", {
    dnslogis: { [product.code]: product.code },
    herelogis: { [product.code]: product.code },
  });
  x = loadStock(dir, root);
  assert.equal(x.products.length, 1);
  assert.equal(x.products[0].stock, product.stock);
  assert.equal(x.products[0].code, product.code);
  assert.equal(x.products[0].parts.length, 1);
  const failed = await collect(env, async () => {
    throw Error(secret);
  });
  assert.ok(!JSON.stringify(failed).includes(secret));
  assert.equal(failed.length, 1);
  x = loadStock(dir, root);
  assert.equal(x.complete, false);
  assert.equal(x.sources.length, 1);
  assert.equal(x.sources[0].failed, true);
  assert.equal(x.sources[0].updatedAt, raw.updatedAt);
  for (const name of ["stock-herelogis", "data"]) assert.deepEqual(read(join(dir, name + ".json")), archived);
  assert(!fs.existsSync(join(dir, "failed-herelogis")));
});
test("archived files alone do not imply an active connection or a zero receipt", (t) => {
  const dir = folder(t);
  for (const name of ["orders", "purchases", "inbox", "receipts"]) put(dir, name, [{ site: "herelogis" }]);
  assert.deepEqual(feeds(dir), { tickets: null, orders: null, inbound: null, receiptsLinked: false });
  put(dir, "purchases", [{ site: "dnslogis", po: "TEST", code: "A", qty: 2, due: "2026-12-31" }]);
  assert.equal(feeds(dir).inbound[0].received, null);
  put(dir, "data", {
    ...raw,
    products: [{ ...product, parts: [{ site: "dnslogis" }, { site: "herelogis" }] }],
  });
  assert.equal(loadStock(dir, root).privateFile, false);
});
test("GH conversion is restricted to matching physical product", () => {
  const goods = [
    { code: "03000", name: "GH마사지기", stock: 1 },
    { code: "03132", name: "성장판자극기", stock: 13 },
  ];
  const sales = [{ code: "03000", daily: Array(14).fill(1) }];
  assert.equal(convert(goods, sales)[0].stock, 6);
  goods[1].name = "다른 물류사 상품";
  assert.equal(convert(goods, sales).length, 2);
});
test("archived warehouse orders, receipts, purchases and tickets stay on disk only", (t) => {
  const dir = folder(t);
  const order = {
    channel: "스마트스토어",
    order: "12",
    state: "배송",
    carrier: "택배",
    account: "smart_01",
    site: "dnslogis",
    tracking: "01",
  };
  const ticket = {
    channel: "채널톡",
    account: "channel",
    id: "Q",
    kind: "배송",
    at: "12:00",
    text: "문의",
    order: "12",
    orderAccount: "smart_01",
    site: "dnslogis",
  };
  put(dir, "orders", [
    order,
    { ...order, account: "smart_02", tracking: "02" },
    { ...order, site: "herelogis", tracking: "03" },
  ]);
  put(dir, "inbox", [
    ticket,
    { ...ticket, site: "herelogis" },
    { ...ticket, account: "widget" },
    { ...ticket, account: "smart_01", channel: "스마트스토어" },
  ]);
  const p = { code: "A", po: "B", qty: 3, due: "2026-12-23" };
  put(
    dir,
    "purchases",
    ["dnslogis", "herelogis"].map((site) => ({ ...p, site })),
  );
  put(
    dir,
    "receipts",
    ["dnslogis", "herelogis"].map((site, i) => ({ ...p, site, id: "one", qty: 1 + i })),
  );
  const f = feeds(dir);
  assert.equal(f.orders.length, 2);
  assert(!JSON.stringify(f).includes("herelogis"));
  for (const name of ["orders", "inbox", "purchases", "receipts"])
    assert(read(join(dir, name + ".json")).some((r) => r.site === "herelogis"));
  assert.deepEqual(
    f.inbound.map((i) => i.received),
    [1],
  );
  assert.deepEqual(
    f.tickets.map((t) => t.account),
    ["channel", "smart_01"],
  );
  assert.equal(ticketDraft(f.tickets[0], f.orders, {}).tracking, "택배 01");
  assert.equal(ticketDraft({ ...ticket, site: "" }, f.orders, {}).tracking, "택배 01");
  assert.equal(ticketDraft(ticket, [...f.orders, { ...order, tracking: "04" }], {}).tracking, "");
  assert.equal(ticketDraft({ ...ticket, kind: "환불" }, f.orders, {}).review, true);
  put(dir, "inbox", [{ ...ticket, account: "smart_11" }]);
  assert.deepEqual(feeds(dir).tickets, []);
});
test("AI interface excludes personal fields and approvals are local, idempotent and versioned", async () => {
  const t = { kind: "파손", id: "case", text: "마스킹 문의", account: "cafe24_01" };
  const policies = { 파손: "수령 상태 확인" },
    draft = ticketDraft(t, [], policies);
  const answer = await aiDraft(t, draft, policies, async (input) => {
    assert.deepEqual(input, { category: "파손", policy: policies.파손 });
    return "검토";
  });
  const db = new DatabaseSync(":memory:"),
    q = reviewQueue(db);
  for (let i = 0; i < 2; i++)
    assert.equal(q.enqueue("cs", t.id, draft, { message: answer, revision: draft.revision }).sent, false);
  assert.equal(db.prepare("SELECT COUNT(*) n FROM reviews").get().n, 1);
  const changed = ticketDraft(t, [], { 파손: "변경된 정책" });
  assert.equal(q.get("cs", t.id, changed), null);
  assert.throws(() => q.enqueue("cs", t.id, changed, { message: answer, revision: draft.revision }));
  db.close();
});
test("supplier draft generates Korean PDF, spreadsheet and unsent multipart message", async () => {
  const store = {
    ...seed,
    suppliers: [{ id: "s", name: "검증", email: "example@example.invalid" }],
    products: { [product.code]: { weeks: 7, supplierId: "s", cost: 100 } },
  };
  const inv = inventory({ updatedAt: raw.updatedAt, products: [product] }, store, null);
  const p = purchase(inv, store, "s");
  // As in template.html, ceil((29 / 7) * 7 * 7) is 204 in JS. 204 - 182 = 22.
  assert.equal(inv.rows[0].target, 204);
  assert.equal(inv.rows[0].reorder, 22);
  assert.equal(p.total, 2200);
  assert.equal((await build(p, "pdf")).subarray(0, 4).toString(), "%PDF");
  assert.equal((await build(p, "xlsx")).subarray(0, 2).toString(), "PK");
  const mail = (await build(p, "eml")).toString();
  assert.match(mail, /X-Unsent: 1/);
  assert.equal(mail.split("Content-Disposition: attachment").length, 3);
  await assert.rejects(build({ ...p, to: "x\r\nTo: xxx" }, "eml"));
  assert.throws(() => purchase(inv, store, null));
});
test("holds are isolated per account and cleared on review, never sent", () => {
  const db = new DatabaseSync(":memory:"),
    q = reviewQueue(db);
  const key = ["channel", "one"],
    d = { revision: "original" };
  assert.deepEqual(q.hold(key, d, true), { held: true, sent: false });
  assert.equal(q.state("cs", key, d), "held");
  assert.equal(q.state("cs", ["smart_01", "one"], d), "");
  assert.equal(q.state("cs", key, { revision: "changed" }), "");
  q.enqueue("cs", key, d, { revision: d.revision, message: "검토 요청" });
  assert.equal(q.state("cs", key, d), "");
  db.close();
});
test("purchase needs matching review before internal approval and expires on change", () => {
  const db = new DatabaseSync(":memory:"),
    q = reviewQueue(db),
    d = { revision: "draft" },
    key = "supplier";
  assert.throws(() => q.approve(key, d));
  q.enqueue("po", key, d, { revision: d.revision, message: "검토 요청" });
  for (let i = 0; i < 2; i++) assert.deepEqual(q.approve(key, d), { approved: true, sent: false });
  assert.equal(q.state("po", key, d), "approved");
  assert.equal(q.state("po", key, { revision: "changed" }), "");
  assert.throws(() => q.approve(key, { revision: "changed" }));
  assert.equal(db.prepare("SELECT COUNT(*) AS n FROM workflow_states").get().n, 1);
  db.close();
});
