"use strict";
const { test } = require("node:test"),
  assert = require("node:assert/strict");
const { randomBytes, createHmac } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const fs = require("node:fs"),
  path = require("node:path"),
  bcrypt = require("bcryptjs");
const { slots } = require("../connections");
const { client } = require("../market-api"),
  { marketService } = require("../market"),
  { openVault } = require("../vault");
const slot = (id) => slots.find((x) => x.id === id),
  random = () => randomBytes(32).toString("hex");
const ok = (data, status = 200) => new Response(JSON.stringify(data), { status });
const get = (p) => new URL(p).pathname;
const stamp = new Date().toISOString();
function cafeStub(observe) {
  return async (url, opts) => {
    const p = get(url);
    assert.equal(new URL(url).hostname, "shop.cafe24api.com");
    const chosen = observe?.(p, opts);
    if (chosen) return chosen;
    if (p.endsWith("/boards"))
      return ok({
        boards: [
          { board_no: 6, board_name: "상품 Q&A" },
          { board_no: 5, board_name: "공지" },
        ],
      });
    if (p.endsWith("/articles"))
      return ok({
        articles: [
          {
            article_no: 22,
            reply_status: "N",
            content: "배송 문의 customer@example.org",
            created_date: stamp,
          },
        ],
      });
    if (p.endsWith("/urgentinquiry"))
      return ok({
        urgentinquiry: [{ article_no: 23, reply_status: "F", content: "문의", start_date: stamp }],
      });
    if (p.endsWith("/orders")) {
      const code = new URL(url).searchParams.get("order_status");
      return ok({
        orders: [
          {
            order_id: "order",
            items: [{ order_item_code: "item-" + code, order_status: code, product_name: "상품" }],
          },
        ],
      });
    }
    if (p.endsWith("/refunds"))
      return ok({
        refunds: [
          { refund_code: "C1", status: "F" },
          { refund_code: "C2", status: "T" },
        ],
      });
    throw Error("unexpected request");
  };
}
function setup(t, request, extra = {}) {
  const dir = path.join(__dirname, "../.qa");
  fs.mkdirSync(dir, { recursive: true });
  const tmp = fs.mkdtempSync(path.join(dir, "markets-"));
  const env = { OPS_VAULT_KEY: randomBytes(32).toString("base64"), ...extra };
  const db = new DatabaseSync(":memory:"),
    vault = openVault(tmp, env);
  const service = marketService(db, vault, env, request);
  t.after(() => {
    service.close();
    db.close();
    vault.close();
  });
  return { service, vault, env, tmp, db };
}
test("22 distinct stores, unconfigured and excluded stores cannot generate tickets", async (t) => {
  const { service } = setup(t, () => assert.fail("unregistered"));
  await service.sync();
  const data = service.combine({ tickets: null });
  assert.equal(data.tickets, null);
  assert.equal(data.market.accounts.length, 22);
  assert.equal(data.market.accounts.filter((a) => a.full || a.partial || a.count !== null).length, 0);
  assert.equal(service.prepare({}, "s").status, 403);
  assert.equal((await service.confirm({}, "s", () => true)).status, 403);
  assert.equal(service.receive("{}", ""), 403);
});
test("seller login values never reach API requests or status, including after restart", async (t) => {
  let calls = 0;
  const { service, vault, env, tmp } = setup(t, () => {
    calls++;
    throw Error("unexpected");
  });
  const { registry } = require("../connections");
  const values = [random(), random()];
  for (const slot of [
    "cafe24_01",
    "smart_01",
    "coupang_01",
    "login_nubric_alt",
    "login_toss",
    "login_naverpay",
    "login_partner_01",
    "login_dnslogis_a",
  ]) {
    assert.equal(vault.save({ slot, values, rev: 0 }), 200);
  }
  await service.sync();
  assert.equal(calls, 0);
  const reopened = openVault(tmp, env);
  try {
    const info = registry(env, reopened);
    assert.equal(info.logins.filter((x) => x.configured).length, 8);
    assert(!info.accounts.some((x) => x.configured));
    assert.equal(info.marketApi.length, 22);
    assert(!info.marketApi.some((a) => a.configured));
    assert(!values.some((s) => JSON.stringify(info).includes(s)));
    assert.equal(reopened.resolve("api_smart_01"), null);
    assert.ok(reopened.resolve("smart_01")[1] === values[1]);
    assert.equal(reopened.save({ slot: "api_smart_01", values: [random(), random()], rev: 0 }), 200);
    assert.ok(reopened.resolve("api_smart_01")[1] !== values[1]);
    assert.ok(reopened.resolve("smart_01")[1] === values[1]);
    assert(registry(env, reopened).accounts.find((x) => x.id === "smart_01").configured);
  } finally {
    reopened.close();
  }
});
test("signed Cafe24 reads are scoped, encrypted, replay safe and never writable", (t) => {
  const secret = random(),
    { service, tmp } = setup(t, undefined, { MARKET_RELAY_SECRET: secret });
  const at = Date.now();
  const row = {
    board: [{ article_no: 22, board: 6, text: "비공개문의", answered: true }],
    urgent: [],
    cancel: [],
    exchange: [],
    return: [],
    refund: [],
  };
  const body = JSON.stringify({
    at,
    payload: { cafe24_01: row, cafe24_02: { ...row, board: 403, urgent: 403 } },
  });
  const sign = (b) => createHmac("sha256", secret).update(b).digest("hex");
  assert.equal(service.receive(body, sign("bad")), 403);
  assert.equal(service.receive(body, sign(body)), 200);
  assert.equal(service.receive(body, sign(body)), 409);
  const data = service.combine({});
  assert.equal(data.market.accounts.filter((a) => a.full).length, 1);
  assert.equal(data.market.accounts.filter((a) => a.partial).length, 1);
  assert.equal(data.market.accounts.filter((a) => a.claims).length, 2);
  assert.equal(data.tickets.length, 1);
  assert.equal(data.tickets[0].state, "답변 완료");
  assert.deepEqual(data.tickets[0].actions, []);
  assert(!fs.readFileSync(path.join(tmp, "vault.sqlite")).includes("비공개문의"));
});
test("Cafe24 six feeds use separate IDs, failed source is read-only, credentials invalidate cache", async (t) => {
  let fail = false,
    writes = 0;
  const { service, vault, env } = setup(
    t,
    cafeStub((p, o) => {
      if (o.method !== "GET") writes++;
      if (fail && p.endsWith("/articles")) return ok({}, 403);
    }),
    { CONNECT_CAFE24_01_ID: "shop", CONNECT_CAFE24_01_SECRET: random() },
  );
  await service.sync();
  let data = service.combine({});
  assert.equal(data.tickets.length, 6);
  assert.equal(data.tickets.filter((x) => x.type === "claim").length, 4);
  assert(!JSON.stringify(data).includes("customer@example.org"));
  assert(!JSON.stringify(data).includes(env.CONNECT_CAFE24_01_SECRET));
  fail = true;
  await service.sync();
  data = service.combine({});
  assert.equal(data.market.accounts[0].partial, true);
  assert.equal(data.market.accounts[0].qa, false);
  assert.equal(data.market.accounts[0].claims, true);
  assert(data.tickets.find((x) => x.source === "board").stale);
  assert.equal(writes, 0);
  env.CONNECT_CAFE24_01_SECRET = random();
  assert(!service.combine({}).tickets);
});
test("server binds approval to session, exact revision and text; cross-session replay and duplicate submit fail", async (t) => {
  let writes = 0,
    submitted,
    mutated = false;
  const { service, env } = setup(
    t,
    cafeStub((p, o) => {
      if (o.method === "POST") {
        writes++;
        submitted = JSON.parse(o.body);
        return ok({ articles: [{ article_no: 3 }] });
      }
      if (mutated && p.endsWith("/articles")) return ok({ articles: [] });
    }),
    {
      CONNECT_CAFE24_01_ID: "shop",
      CONNECT_CAFE24_01_SECRET: random(),
      CONNECT_CAFE24_01_OPERATOR: "운영자",
      CONNECT_CAFE24_01_CLIENT_IP: "192.0.2.1",
      MARKET_APPROVAL_SECRET: random(),
    },
  );
  await service.sync();
  const target = service.combine({}).tickets.find((x) => x.source === "board");
  const request = { ...target, action: "reply", message: "확인했습니다." };
  const prepare = () => service.prepare(request, "session").body.token;
  const confirm = (token, s = "session", approval = env.MARKET_APPROVAL_SECRET) =>
    service.confirm({ token, approval, message: "변경 불가" }, s, () => true);
  assert.equal(service.prepare({ ...request, action: "approve" }, "session").status, 409);
  assert.equal((await confirm(prepare(), "wrong")).status, 409);
  assert.equal((await confirm(prepare(), "session", random())).status, 403);
  const id = prepare();
  mutated = true;
  assert.equal((await confirm(id)).status, 409);
  mutated = false;
  const permit = prepare();
  assert.equal(writes, 0);
  assert.deepEqual(
    (await Promise.all([confirm(permit), confirm(permit)])).map((x) => x.status).sort(),
    [200, 409],
  );
  assert.equal(writes, 1);
  assert.equal(submitted.requests[0].content, request.message);
  assert.equal(service.prepare(request, "session").status, 409);
});
test("uncertain remote claim outcome is blocked from retry", async (t) => {
  let attempts = 0;
  const { service, env } = setup(
    t,
    cafeStub((p, o) => {
      if (o.method === "PUT") {
        attempts++;
        return ok({}, 500);
      }
    }),
    { CONNECT_CAFE24_01_ID: "shop", CONNECT_CAFE24_01_SECRET: random(), MARKET_APPROVAL_SECRET: random() },
  );
  await service.sync();
  const target = service.combine({}).tickets.find((x) => x.source === "return");
  const request = { ...target, action: "reject", message: "검토 사유" };
  const { token } = service.prepare(request, "s").body;
  assert.equal(
    (await service.confirm({ token, approval: env.MARKET_APPROVAL_SECRET }, "s", () => true)).status,
    502,
  );
  assert.equal(attempts, 1);
  assert.equal(service.prepare(request, "s").status, 409);
  assert(service.combine({}).tickets.find((x) => x.id === target.id).uncertain);
});
test("Naver seller identity, both inquiry routes, paged claims and answer formats", async () => {
  const secret = bcrypt.genSaltSync(4),
    a = slot("smart_01"),
    calls = [];
  const request = async (url, o) => {
    const p = get(url);
    calls.push([p, o.method]);
    assert.equal(new URL(url).hostname, "api.commerce.naver.com");
    if (p.endsWith("/oauth2/token")) return ok({ access_token: random(), expires_in: 120 });
    if (p.endsWith("/seller/channels")) return ok([{ channelType: "STOREFARM", name: a.name }]);
    if (o.method !== "GET") {
      if (p.endsWith("/qnas/2")) {
        assert(JSON.parse(o.body).commentContent);
        return new Response(null, { status: 204 });
      }
      if (p.endsWith("/inquiries/1/answer")) return ok({ data: { inquiryCommentNo: 3 } });
      if (p.endsWith("/claim/cancel/approve")) return ok({ traceId: random(), data: { success: true } });
      throw Error("unhandled");
    }
    if (p.endsWith("/inquiries"))
      return ok({ content: [{ inquiryNo: 1, inquiryContent: "배송" }], totalPages: 1 });
    if (p.endsWith("/qnas")) return ok({ contents: [{ questionId: 2, question: "문의" }], totalPages: 1 });
    if (p.endsWith("/product-orders"))
      return ok({
        data: {
          contents: [
            { content: { productOrder: { productOrderId: "12345", claimStatus: "CANCEL_REQUEST" } } },
          ],
          pagination: { totalPages: 1 },
        },
      });
  };
  const api = await client(a, [random(), secret], {}, request);
  const rows = (await Promise.all(Object.values(api.tasks).map((read) => read()))).flat();
  assert.equal(calls.filter((x) => x[1] !== "GET").length, 1);
  for (const item of rows.slice(0, 3)) await api.execute(item, item.actions[0], "상세 답변");
  assert.equal(calls.filter((x) => x[1] !== "GET").length, 4);
  await assert.rejects(client(slot("smart_02"), [random(), secret], {}, request), /계정 확인/);
});
test("Naver CS proxy routes selected store reads and disables write actions", async () => {
  const a = slot("smart_02"),
    secret = bcrypt.genSaltSync(4),
    seen = [];
  const env = {
    NAVER_CS_PROXY_STORE_IDS: a.id,
    NAVER_CS_PROXY_URL: "https://orbit-marketing-production.up.railway.app/api/desk/naver",
    NAVER_CS_PROXY_KEY: random(),
  };
  await assert.rejects(client(a, [random(), secret], env), /매장명·인증 계정 확인/);
  const api = await client(a, ["5BVGb8qy27JckTXT2f6Fws", secret], env, async (url, opts) => {
    const u = new URL(url),
      path = u.searchParams.get("path");
    assert.equal(u.hostname, "orbit-marketing-production.up.railway.app");
    assert(opts.headers["x-desk-proxy-key"]);
    seen.push(path);
    if (path.startsWith("/external/v1/oauth2/token")) return ok({ access_token: random(), expires_in: 120 });
    if (path.startsWith("/external/v1/seller/channels"))
      return ok([{ channelType: "STOREFARM", name: a.name }]);
    if (path.startsWith("/external/v1/pay-user/inquiries"))
      return ok({ content: [{ inquiryNo: 1, inquiryContent: "배송" }], totalPages: 1 });
    throw Error("unexpected proxy request");
  });
  const rows = await api.tasks["고객 문의"]();
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].actions, []);
  assert(seen.every((p) => p.startsWith("/external/v1/")));
  assert(!seen.some((p) => p.includes("/seller/channels")));
});
test("Coupang vendor signature, next page, parentAnswerId and distinct claim actions", async () => {
  const a = slot("coupang_02"),
    writes = [];
  const api = await client(
    a,
    [random(), random()],
    { CONNECT_COUPANG_02_OPERATOR: "agent" },
    async (url, o) => {
      const p = get(url),
        u = new URL(url);
      assert(
        u.hostname === "api-gateway.coupang.com" &&
          p.includes(a.vendor) &&
          o.headers.Authorization.startsWith("CEA "),
      );
      if (o.method !== "GET") {
        writes.push([p, JSON.parse(o.body)]);
        return ok({ code: "200", message: "OK" });
      }
      if (p.endsWith("Inquiries"))
        return ok({
          code: 200,
          data: {
            content: [
              {
                inquiryId: 3,
                content: "질문",
                replies: [{ needAnswer: true, answerId: 45, content: "답변 요청" }],
              },
            ],
            pagination: { totalPages: 1 },
          },
        });
      if (p.endsWith("exchangeRequests"))
        return ok({ code: 200, data: [{ exchangeStatus: "PROGRESS", exchangeId: 89 }] });
      if (u.searchParams.get("nextToken")) return ok({ code: 200, data: [] });
      return ok({
        code: 200,
        data: [{ receiptStatus: "RETURNS_UNCHECKED", receiptId: 66, receiptType: "RETURN" }],
        nextToken: "last",
      });
    },
  );
  const rows = (await Promise.all(Object.values(api.tasks).map((read) => read()))).flat();
  assert.equal(writes.length, 0);
  for (const t of [rows[0], rows[1], rows[2], rows.at(-1)]) await api.execute(t, t.actions[0], "답변 확인");
  assert.equal(writes.length, 4);
  assert.equal(writes[1][1].parentAnswerId, "45");
  assert(writes[2][0].endsWith("/receiveConfirmation"));
  assert(writes[3][0].endsWith("/receiveConfirmation"));
});
test("existing OAuth worker requires explicit one-time approval, matching snapshot and receipt", async (t) => {
  const secret = random(),
    approval = random();
  const { service } = setup(t, undefined, {
    MARKET_RELAY_SECRET: secret,
    MARKET_APPROVAL_SECRET: approval,
    MARKET_RELAY_WRITES: "true",
  });
  const row = {
    board: [{ article_no: 31, board: 6, text: "발송 문의", revision: random() }],
    urgent: [],
    cancel: [],
    return: [],
    exchange: [],
    refund: [],
    permissions: [true, true, true, true],
    operatorAvailable: true,
  };
  let at = Date.now() - 1000;
  const transfer = (data = { payload: { cafe24_01: row }, worker: { active: true, board: true } }) => {
    const text = JSON.stringify({ ...data, at: ++at });
    assert.equal(service.receive(text, createHmac("sha256", secret).update(text).digest("hex")), 200);
    return service.lease(text);
  };
  assert.deepEqual(transfer().jobs, []);
  const approve = async () => {
    const target = service.combine({}).tickets[0];
    const intent = service.prepare({ ...target, action: "reply", message: "승인된 문안" }, "staff");
    const r = await service.confirm({ token: intent.body.token, approval }, "staff", () => true);
    assert.equal(r.body.queued, true);
    assert.equal(
      (await service.confirm({ token: intent.body.token, approval }, "staff", () => true)).status,
      409,
    );
  };
  await approve();
  row.board[0].revision = random();
  assert.deepEqual(transfer().jobs, []);
  await approve();
  const jobs = transfer().jobs;
  assert.equal(jobs.length, 1);
  assert.equal(jobs[0].message, "승인된 문안");
  assert.deepEqual(transfer().jobs, []);
  transfer({ results: [{ lease: jobs[0].lease, accepted: true }] });
  assert.equal(service.combine({ tickets: [] }).tickets.length, 0);
});
