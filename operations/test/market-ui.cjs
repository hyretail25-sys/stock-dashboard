"use strict";
const { chromium } = require("playwright"),
  fs = require("node:fs"),
  path = require("node:path"),
  assert = require("node:assert/strict"),
  { randomBytes } = require("node:crypto"),
  { once } = require("node:events"),
  { createApp } = require("../server");
const root = path.join(__dirname, "../.qa");
fs.mkdirSync(root, { recursive: true });
const secret = () => randomBytes(32).toString("base64");
const env = {
  APP_ORIGIN: "http://127.0.0.1:37771",
  ADMIN_USER: "operator",
  ADMIN_PASSWORD: secret(),
  PRIVATE_DIR: fs.mkdtempSync(path.join(root, "claims-")),
  OPS_VAULT_KEY: secret(),
  MARKET_APPROVAL_SECRET: secret(),
  CONNECT_COUPANG_01_ID: secret(),
  CONNECT_COUPANG_01_SECRET: secret(),
  CONNECT_COUPANG_01_OPERATOR: "tester",
};
let writes = [],
  step = "launch";
async function stub(url, options) {
  const u = new URL(url),
    p = u.pathname;
  const ok = (data) => Response.json({ code: 200, data });
  if (options.method !== "GET") {
    writes.push(p);
    return ok({});
  }
  if (p.endsWith("onlineInquiries"))
    return ok({
      content: [{ inquiryId: 111, content: "배송을 확인해 주세요.", inquiryAt: new Date(0).toISOString() }],
    });
  if (p.endsWith("callCenterInquiries")) return ok({ content: [] });
  if (p.endsWith("returnRequests") && u.searchParams.get("status") === "UC")
    return ok([
      {
        receiptId: 456,
        receiptStatus: "RETURNS_UNCHECKED",
        receiptType: "RETURN",
        orderId: 3333,
        createdAt: new Date(0).toISOString(),
      },
    ]);
  return ok([]);
}
(async () => {
  const server = createApp(env, { marketFetch: stub });
  server.listen(37771, "127.0.0.1");
  await once(server, "listening");
  let b;
  try {
    b = await chromium.launch({ channel: "chrome", headless: true });
    const p = await b.newPage({ viewport: { width: 1440, height: 900 } });
    p.setDefaultTimeout(8000);
    const errors = [];
    p.on("pageerror", (e) => errors.push(e.name));
    await p.goto(env.APP_ORIGIN + "/login#cs");
    await p.fill("#login [name=user]", env.ADMIN_USER);
    await p.fill("#login [name=password]", env.ADMIN_PASSWORD);
    await p.click("#login button");
    const act = (x) => p.click('[data-desk="' + x + '"]');
    step = "api credential separation";
    await p.click('[data-act="cs-status"]');
    await p.waitForSelector("dialog .market-summary");
    await p.click('[data-act="vault:api_cafe24_01"]');
    assert.deepEqual(
      await p.locator("#credential input[type=password]").evaluateAll((nodes) => nodes.map((n) => n.value)),
      ["", ""],
    );
    await p.click("dialog [data-act=close]");
    step = "answer preview";
    await act("draftedit");
    await p.fill("#message", "검증용 답변");
    await act("marketDo:reply");
    await p.click("#market-review button");
    await p.waitForSelector("#market-confirm");
    assert.equal(writes.length, 0);
    await p.click("dialog [data-act=close]");
    step = "cancel action";
    await act("marketMode:claims");
    await act("inbox:반품");
    await act("marketDo:received");
    await p.waitForSelector("#market-review");
    assert.match(await p.innerText("#market-review"), /환불/);
    await p.click("dialog [data-act=close]");
    assert.equal(writes.length, 0);
    step = "mobile confirmation";
    await p.setViewportSize({ width: 390, height: 844 });
    await act("pane:chat");
    await act("marketDo:received");
    await p.click("#market-review button");
    await p.waitForSelector("#market-confirm");
    assert.equal(writes.length, 0);
    assert(
      await p.evaluate(
        () =>
          document.querySelector("dialog").scrollWidth <= document.querySelector("dialog").clientWidth + 1,
      ),
    );
    await p.fill("#market-confirm [name=approval]", env.MARKET_APPROVAL_SECRET);
    await p.click("#market-confirm button");
    await p.waitForSelector("dialog", { state: "hidden" });
    assert.equal(writes.length, 1);
    assert(writes[0].endsWith("/456/receiveConfirmation"));
    assert(!errors.length);
    console.log(
      "Market UI: answer preview, cancellation, mobile refund warning and single confirmed stub passed",
    );
  } finally {
    await b?.close();
    server.close();
  }
})().catch((e) => {
  console.log("Failed", step, e.name);
  process.exitCode = 1;
});
