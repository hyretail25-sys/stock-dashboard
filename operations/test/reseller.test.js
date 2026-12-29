"use strict";
const { test } = require("node:test"),
  assert = require("node:assert/strict");
const { score, verify, resellerService } = require("../reseller");
const { openVault } = require("../vault"),
  { randomBytes } = require("node:crypto"),
  fs = require("node:fs"),
  path = require("node:path");
function sample() {
  const today = "2026-12-24";
  const location = "서울특별시 테스트구 가상로 10";
  return {
    tabs: {
      다량구매자: [
        ["수령자명", "브랜드", "주소", "연락처", "제품명", "수량", "발주일자"],
        ["먼저", "sample", location + " 1동 201호", "01000000001", "bulk6", 6, today],
        ["별도", "sample", "가상로 20", "01000000002", "bulk12", 12, today],
      ],
      블랙리스트: [
        ["수령자명", "브랜드", "주소", "연락처", "실번호", "메모", "발주일자"],
        ["별명", "sample", "시군구 가상로 30", "01000000001", "", "", today],
      ],
      주문수집: [
        [
          "제품",
          "판매처 옵션",
          "수령자이름",
          "수령자주소",
          "발주일",
          "판매처",
          "수령자휴대폰",
          "주문 IP",
          "카드사",
          "PG 마스킹 카드",
          "주문번호",
        ],
        ...[0, 1, 2, 3].map((i) => [
          "item" + i,
          "1개",
          "테스트" + i,
          "가상길 " + (i + 20),
          i === 3 ? "2026-09-25" : today,
          i === 2 ? "스마트스토어" : "자사몰",
          "0100000000" + (i + 3),
          "192.0.2.5",
          "test",
          "111111******4567",
          "O-" + i,
        ]),
      ],
    },
    known: { sample: "b1" },
    catalog: {},
    mapping: { 스마트스토어: "smart_01" },
    key: randomBytes(32).toString("hex"),
    geoKey: "",
    geoCache: {},
    today,
    at: Date.now(),
  };
}
function setup(
  t,
  data,
  market = { combine: () => ({ tickets: [], market: { enabled: false } }) },
  extra = {},
  adapters = {},
) {
  const base = path.resolve(__dirname, "../.qa");
  fs.mkdirSync(base, { recursive: true });
  const dir = fs.mkdtempSync(path.join(base, "rs-test-")),
    env = { OPS_VAULT_KEY: randomBytes(32).toString("base64"), ...extra };
  const vault = openVault(dir, env);
  if (data) vault.resellerWrite("data", data, 0);
  const service = resellerService(vault, env, market, adapters);
  t.after(() => {
    service.close();
    vault.close();
  });
  return { service, vault, dir };
}
test("brand rules keep all bulk and blacklist, 90 days of orders, validate first-party-only signals", async (t) => {
  const data = await score(sample()),
    result = verify(data);
  assert.deepEqual(result.counts, { bulk: 2, blacklist: 1, orders: 3 });
  assert.equal(result.suspects, 4);
  const { service, dir } = setup(t, data);
  const all = service.query({ tab: "all" }).rows;
  const row = (id) => all.find((x) => x.id === id);
  assert.equal(row("bulk:2").score, 100);
  assert.equal(row("bulk:3").score, 40);
  assert.equal(row("orders:2").score, 35);
  assert.equal(row("orders:4").score, 0);
  assert(!/가상로|01000000001|192\.0\.2\.5|111111|phone_key|links|uid/.test(JSON.stringify(all)));
  assert(!fs.readFileSync(path.join(dir, "vault.sqlite")).includes("bulk12"));
  assert.equal(service.status().autoCancel, false);
  assert.equal(service.prepare({ version: "1-0", id: "bulk:2", action: "cancel" }, "sid"), null);
});
test("blacklist decisions require confirmation, expire with state, re-score matches, and survive restart", async (t) => {
  const data = await score(sample()),
    { service, vault } = setup(t, data);
  const id = "blacklist:2",
    version = service.status().version;
  const p = service.prepare({ id, version, action: "release" }, "s");
  assert.equal((await service.confirm({ ...p, ack: true }, "wrong", () => true)).status, 409);
  assert.equal((await service.confirm({ ...p, ack: false }, "s", () => true)).status, 409);
  assert.equal(service.status().counts.matches, 1);
  const a = service.prepare({ id, version, action: "release" }, "s");
  const b = service.prepare({ id, version, action: "release" }, "t");
  assert.equal((await service.confirm({ ...a, ack: true }, "s", () => true)).status, 200);
  assert.equal((await service.confirm({ ...b, ack: true }, "t", () => true)).status, 409);
  assert.equal(service.status().counts.matches, 0);
  const restarted = resellerService(vault, {}, {});
  t.after(() => restarted.close());
  assert.equal(restarted.status().counts.released, 1);
  assert.equal(restarted.query({ tab: "bulk" }).rows.find((x) => x.id === "bulk:2").score, 30);
  const again = restarted.prepare({ id, version: restarted.status().version, action: "block" }, "new");
  assert.equal((await restarted.confirm({ ...again, ack: true }, "new", () => true)).status, 200);
  assert.equal(restarted.status().counts.matches, 1);
});
test("no automatic cancellation, stale/ambiguous targets refused, confirmed matching request dispatched once", async (t) => {
  const original = sample();
  original.tabs.주문수집[3][1] = "6개";
  const data = await score(original);
  let writes = 0;
  const ticket = {
    market: true,
    account: "smart_01",
    order: "O-2",
    actions: ["approve"],
    id: "cancel:123",
    source: "cancel",
    version: "old",
  };
  const tickets = [ticket],
    api = {
      combine: () => ({ market: { enabled: true }, tickets }),
      prepare: (x) => {
        assert.equal(x.action, "approve");
        return { status: 200, body: { token: "once" } };
      },
      confirm: (x, s, active) => {
        assert(active());
        writes++;
        return { status: 200 };
      },
    };
  const { service } = setup(t, data, api);
  const target = { id: "orders:4", action: "cancel", version: service.status().version };
  assert.equal(writes, 0);
  tickets.push({ ...ticket });
  assert(!service.prepare(target, "s"));
  tickets.pop();
  const p = service.prepare(target, "s");
  ticket.version = "new";
  assert.equal((await service.confirm({ ...p, ack: true }, "s", () => true)).status, 409);
  assert.equal(writes, 0);
  const intent = service.prepare(target, "s");
  assert.equal((await service.confirm({ ...intent, ack: true }, "s", () => true)).status, 200);
  assert.equal((await service.confirm({ ...intent, ack: true }, "s", () => true)).status, 409);
  assert.equal(writes, 1);
});
test("malformed sheet leaves the encrypted snapshot intact and reports failure", async (t) => {
  const data = await score(sample()),
    { service } = setup(
      t,
      data,
      undefined,
      { GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON: "test" },
      { resellerFetch: async () => ({}) },
    );
  assert.equal(await service.refresh(), false);
  assert.equal(service.status().sheetsState, "동기화 실패");
  assert.equal(service.status().counts.total, 6);
});
test("500m uses at least two buildings and three distinct order identities", () => {
  const result = require("node:child_process").execFileSync(
    process.platform === "win32" ? "python" : "python3",
    [
      "-B",
      "-c",
      `from reseller_rules import cluster_records
rows=[dict(source="orders",building_key=k,phone_key=str(i),name_key="",ordered_at="2026-12-24",product="p") for i,k in enumerate(["a","b","b","c"])]
cluster_records(rows,{"a":(37.503,127),"b":(37.5,127),"c":(37.51,127)})
assert all(x.get("cluster_id") for x in rows[:3]) and not rows[-1].get("cluster_id")
print("ok")`,
    ],
    { cwd: path.resolve(__dirname, ".."), encoding: "utf8" },
  );
  assert.equal(result.trim(), "ok");
});
test("successful scheduled sync replaces only the reseller snapshot, keeps its identity key private", async (t) => {
  const x = sample(),
    today = require("../domain").kst();
  x.tabs.주문수집.slice(1).forEach((r) => (r[4] = today));
  const { service, vault } = setup(
    t,
    null,
    undefined,
    { GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON: "test" },
    { resellerFetch: async () => x.tabs },
  );
  assert.equal(service.status().counts, null);
  assert.equal(await service.refresh(), true);
  const status = service.status();
  assert.equal(status.counts.total, 7);
  assert.equal(status.sheetsState, "자동 동기화 중");
  assert.equal(await service.refresh(), false);
  assert.equal(service.query({ tab: "orders" }).total, 4);
  assert(!JSON.stringify(status).includes(vault.resellerRead("key")));
  assert(
    service
      .detail({ version: status.version, id: "orders:3" })
      .sourceUrl.endsWith("#gid=545896595&range=A3:G3"),
  );
});
