const { chromium } = require("playwright"),
  fs = require("fs"),
  { DatabaseSync } = require("node:sqlite"),
  assert = require("node:assert/strict"),
  { once } = require("events"),
  { createApp } = require("../server"),
  { randomBytes } = require("crypto");
const { products } = require("../../data.json");
const { items } = require("../../ingredients.json");
const materialCount = products.filter((r) => items[r.code]?.part).length;
const output = require("path").join(__dirname, "..", ".qa");
fs.mkdirSync(output, { recursive: true });
const dir = fs.mkdtempSync(output + "/ux-"),
  password = randomBytes(32).toString("hex");
const server = createApp({
  ADMIN_USER: "관리자",
  ADMIN_PASSWORD: password,
  OPS_APPROVER: "관리자",
  PORT: "36875",
  PRIVATE_DIR: dir,
  OPS_VAULT_KEY: randomBytes(32).toString("base64"),
});
function fixture() {
  const db = new DatabaseSync(dir + "/settings.sqlite");
  const s = JSON.parse(db.prepare("select body from config").get().body);
  s.suppliers = ["한빛바이오", "온유헬스케어", "다온랩"].map((name, i) => ({
    id: "s" + i,
    name,
    lead: [7, 12, 14][i],
    email: "qa" + i + "@example.invalid",
  }));
  s.products = Object.fromEntries(
    ["02992", "02966", "02968", "02973", "04145", "04628"].map((code, i) => [
      code,
      {
        supplierId: "s" + Math.floor(i / 2),
        cost: [12500, 7100, 6350, 4850, 8400, 5800][i],
        weeks: [9, 22, 40, 42, 10, 12][i],
        safety: [200, 190, 8200, 2600, 1100, 2500][i],
      },
    ]),
  );
  s.policies = {
    배송: "안녕하세요. 주문하신 상품은 출고가 완료되었습니다. 아래 송장번호로 배송 상황을 확인하실 수 있습니다.",
  };
  db.prepare("update config set body=?").run(JSON.stringify(s));
  db.close();
  const put = (name, data) => fs.writeFileSync(dir + "/" + name + ".json", JSON.stringify(data));
  const at = (m) => new Date(Date.now() + 32400000 - m * 60000).toISOString().slice(0, 16).replace("T", " ");
  const text = "오늘 출고됐는지 확인 부탁드려요.",
    order = "QA-1220-041",
    site = "dnslogis";
  put("inbox", [
    {
      channel: "채널톡",
      account: "channel",
      id: "qa1",
      kind: "배송",
      text,
      at: at(7),
      order,
      orderAccount: "smart_01",
      site,
      priority: "urgent",
      messages: [
        { at: at(12), text: "안녕하세요. 주문한 상품이 언제 도착할까요?" },
        { at: at(10), text: "안녕하세요. 주문 내역을 확인해 드리겠습니다.", role: "manager" },
        { at: at(7), text },
      ],
      history: [
        { at: at(6 * 1440), kind: "배송", text: "배송지 변경이 가능한가요?" },
        { at: at(11 * 1440), kind: "섭취법", text: "제품 보관 방법이 궁금해요." },
      ],
    },
    ...[
      ["스마트스토어", "smart_02", "교환", "선물용으로 구매했는데 교환이 될까요?"],
      ["쿠팡", "coupang_01", "파손", "상자가 찌그러져서 왔어요. 사진 첨부합니다."],
      ["카페24", "cafe24_01", "섭취법", "하루 중 언제 먹으면 좋을까요?"],
      ["채널톡", "channel", "반품", "반품 신청 방법을 알려주세요."],
      ["스마트스토어", "smart_01", "결제", "주문 영수증은 어디에서 받나요?"],
    ].map(([channel, account, kind, text], i) => ({
      channel,
      account,
      kind,
      text,
      at: at([12, 24, 35, 47, 64][i]),
      id: "qm" + i,
      priority: i === 1 ? "urgent" : "normal",
    })),
  ]);
  put("orders", [
    {
      channel: "스마트스토어",
      account: "smart_01",
      order,
      site,
      state: "출고 완료",
      product: "검증용 주문 상품 1개",
      carrier: "CJ대한통운",
      tracking: "QA-7294-0301",
    },
  ]);
  put("purchases", [
    { site, code: "02966", po: "QA-028", qty: 20, due: "2026-12-23", supplier: "한빛바이오" },
    { site: "herelogis", code: "02973", po: "ARCHIVED-PO", qty: 28, due: "2026-12-20" },
    { site, code: "02973", po: "QA-029", qty: 40, due: "2026-12-21", supplier: "온유헬스케어" },
  ]);
  put("receipts", [{ site, code: "02973", po: "QA-029", id: "qa-in", qty: 30 }]);
}
(async () => {
  server.listen(36875, "127.0.0.1");
  await once(server, "listening");
  let b, p;
  const issues = [],
    errors = [];
  let count = 0;
  try {
    b = await chromium.launch({ channel: "chrome", headless: true });
    p = await b.newPage({ locale: "ko-KR", timezoneId: "Asia/Seoul" });
    p.setDefaultTimeout(5000);
    p.on("pageerror", (e) => {
      console.log(e.message);
      errors.push(e.message);
    });
    p.on("response", (r) => {
      if (r.status() >= 400 && r.status() !== 401) console.log(r.status(), r.url().split("/").at(-1));
    });
    await p.goto("http://127.0.0.1:36875");
    await p.fill("[name=user]", "관리자");
    await p.fill("[name=password]", password);
    await p.click("#login button");
    await p.waitForSelector(".metrics");
    const act = (k) => p.click('[data-desk="' + k + '"]'),
      nav = async (v) => {
        await p.click('nav [href="#' + v + '"]');
        await p.waitForSelector(".view-" + v);
        await p.evaluate(() => window.scrollTo(0, 0));
      },
      close = () => p.click("dialog [data-act=close]");
    let w;
    async function snap(k, save = true) {
      await p.evaluate(async () => {
        await document.fonts.ready;
        await Promise.all(
          [...document.images]
            .filter((i) => i.getBoundingClientRect().top < innerHeight)
            .map((i) => i.decode().catch(() => null)),
        );
      });
      await p.waitForTimeout(250);
      const result = await p.evaluate(() => {
        const problems = [];
        if (/히어로지스|herelogis|ARCHIVED-PO/i.test(document.body.innerText))
          problems.push("inactive warehouse");
        if (
          document.querySelector(".login-directory") &&
          document.querySelectorAll(".login-directory .filters button").length !== 6
        )
          problems.push("login groups");
        if (document.documentElement.scrollWidth > innerWidth) problems.push("page");
        const visible = (el) => el.clientWidth > 0 && el.clientHeight > 0;
        const root = document.querySelector("dialog[open]") || document;
        for (const el of root.querySelectorAll(
          "nav a,nav a span,.statcell span,.step b,.product b,.chip,button,.panel,.product b,h1,h2,h3,td,th,.qmeta,.ticket,.main,.desk,.ordercard,.task span,small,.days,.statcell,#docview,.syncstamp,.count,.link,.step,textarea",
        )) {
          if (!visible(el)) continue;
          if (
            el.scrollWidth > el.clientWidth + 1 ||
            (el.scrollHeight > el.clientHeight + 2 && !["docview"].includes(el.id) && el.tagName !== "MAIN")
          )
            problems.push([
              el.nodeName,
              el.className,
              el.scrollWidth - el.clientWidth,
              el.scrollHeight - el.clientHeight,
            ]);
          if (
            el.matches(
              ".notice-types button,.drawer footer small,nav a span,.chip,.step b,.btn,.primary,.link,h1,.sort,.filters button,.tabs button,.statcell span,.product b,th,.qmeta time",
            ) &&
            el.firstChild
          ) {
            const range = new Range();
            range.selectNodeContents(el);
            if (range.getBoundingClientRect().height > parseFloat(getComputedStyle(el).fontSize) * 1.75)
              problems.push("wrap " + el.className + el.textContent.slice(0, 22));
          }
        }
        if (innerWidth >= 1200)
          for (const tr of root.querySelectorAll(".inventory tbody tr"))
            if (tr.offsetHeight < 44 || tr.offsetHeight > 48) problems.push("row " + tr.offsetHeight);
        if (root === document && innerWidth > 760 && document.querySelector("aside").offsetWidth !== 220)
          problems.push("sidebar");
        return problems;
      });
      if (result.length) issues.push([k, w, result.slice(0, 4)]);
      if (save) await p.screenshot({ path: output + "/ux-" + k + "-" + w + ".png" });
      count++;
    }
    const size = async (width) => {
      w = width;
      await p.setViewportSize({ width, height: width === 390 ? 844 : width === 1920 ? 1080 : 1000 });
    };
    for (const width of [1440, 1920, 390]) {
      await size(width);
      for (const view of ["home", "cs", "po", "stock", "reseller", "settings"]) {
        await nav(view);
        await snap(view);
        if (view === "cs") {
          await act("marketMode:claims");
          await snap("claims");
          assert.equal(await p.locator(".tabs button").count(), 5);
          await act("marketMode:questions");
        }
        if (view === "settings") {
          await p.click("[data-act=admin-account]");
          await snap("account");
          assert.equal(await p.inputValue("#admin-account [name=username]"), "관리자");
          await close();
          await p.waitForSelector("#admin-account", { state: "detached" });
          assert.deepEqual(await p.locator("nav a span").allTextContents(), [
            "오늘 할 일",
            "CS 인박스",
            "발주 관리",
            "재고 현황",
            "연동·설정",
            "리셀러 관리",
          ]);
          assert.doesNotMatch(
            await p.locator("main").innerText(),
            /슬롯|환경변수|채팅 OFF|cafe24_01|CRM|MOQ/,
          );
          const field = p.locator("#template-text");
          const count = await p.locator(".notice-types button").count();
          assert.equal(count, 4);
          for (const name of ["footer", "chat", "qa", "ars"]) {
            await p.click('[data-act="template:' + name + '"]');
            const message = await field.inputValue();
            assert.doesNotMatch(message, /종료|중단|불가|전화|받지 않|연결되지/);
            assert.match(
              message,
              { footer: /채팅과 게시판/, chat: /섭취법/, qa: /공개 글/, ars: /한양리테일 고객센터/ }[name],
            );
            assert.equal(await p.locator(".notice-types [aria-pressed=true]").count(), 1);
            await snap("notice-" + name, name === "ars");
            await p.click("[data-act=selectText]");
            assert.equal(
              await field.evaluate((el) => el.value.slice(el.selectionStart, el.selectionEnd)),
              message,
            );
            assert.equal(await field.evaluate((el) => el.readOnly), true);
          }
          await p.click('[data-act="template:footer"]');
        }
        if (view === "stock") {
          await act("scope:parts");
          assert.ok((await p.locator(".pagination").innerText()).includes("/ " + materialCount + "종"));
          await snap("parts");
          await p.fill("#query", "02969");
          assert.equal(await p.locator(".inventory tbody tr").count(), 1);
          await p.fill("#query", "");
          await act("scope:products");
          assert.ok(
            (await p.locator(".pagination").innerText()).includes(
              "/ " + (products.length - materialCount) + "종",
            ),
          );
          await snap("products");
          await p.fill("#query", "03000");
          await p.click('[data-act="item:03000"]');
          assert.ok(
            (await p.locator("dialog").innerText()).includes(products.find((r) => r.code === "03000").opt),
          );
          await close();
          await p.fill("#query", "");
          await act("scope:all");
          await act("sources");
          assert.match(await p.locator("dialog").innerText(), /기존 재고/);
          await close();
          for (let n = 1; n < 4; n++) {
            await act("pg:" + n);
            await snap("page" + (n + 1), false);
          }
          await act("pg:0");
          await p.fill("#query", "02992");
          assert.equal(await p.locator(".inventory tbody tr").count(), 1);
          await p.fill("#query", "");
        }
      }
    }
    fixture();
    await p.click("[data-act=reload]");
    await p.waitForSelector("#notice");
    await p.waitForSelector("#notice", { state: "hidden" });
    for (const width of [1440, 1920, 390]) {
      await size(width);
      await nav("cs");
      await p.waitForFunction(
        () => document.querySelectorAll(".ticket").length === 6 && document.querySelector("[data-desk=hold]"),
      );
      await snap("inbox");
      if (w === 390) {
        await act("ticket:0");
        await snap("talk");
        await act("pane:info");
        await snap("info");
        await act("pane:chat");
      }
      assert.match(await p.inputValue("#message"), /QA-7294/);
      await act("draftedit");
      await p.fill("#message", "검증용 수정");
      if (w === 390) await act("pane:queue");
      await act("ticket:1");
      if (w === 390) await act("pane:queue");
      await act("ticket:0");
      await p.waitForFunction(() => document.querySelector("#message").value === "검증용 수정");
      await p.reload();
      await p.waitForSelector(".desk");
      await nav("po");
      await act("stage:0");
      await snap("orders");
      await act("po:0");
      await p.waitForSelector("#docview canvas");
      await snap("pdf");
      await act("preview:1");
      await p.waitForSelector(".sheet td");
      await snap("sheet");
      await act("preview:2");
      await p.waitForSelector(".mailbody");
      await snap("mail", false);
      await close();
      await act("stage:2");
      await snap("sent", false);
      await act("stage:3");
      await snap("receipt", false);
    }
    await size(1440);
    await nav("cs");
    await act("hold");
    await p.waitForSelector("text=보류 해제");
    await act("review");
    await p.waitForSelector("#queued:text-is('승인 대기')");
    await nav("po");
    await act("stage:0");
    await act("po:0");
    await act("poqueue");
    await act("approve");
    await p.waitForSelector("text=승인 완료 · 미발송");
    await close();
    await act("stage:2");
    assert.equal(await p.locator(".receipt").count(), 1);
    await nav("settings");
    await p.click("[data-act=admin-account]");
    const nextPassword = String(randomBytes(1)[0]).padStart(4, "0");
    for (const name of ["newPassword", "confirmPassword"])
      assert.equal(await p.locator("[name=" + name + "]").evaluate((el) => el.minLength), 4);
    await p.fill("#admin-account [name=username]", "admin");
    await p.fill("[name=currentPassword]", password);
    await p.fill("[name=newPassword]", nextPassword);
    await p.fill("[name=confirmPassword]", nextPassword);
    await p.click("#admin-account button");
    await p.waitForSelector("#login");
    assert.equal(await p.locator("#admin-account").count(), 0);
    await p.goto("http://127.0.0.1:36875/login");
    await p.fill("#login [name=user]", "admin");
    await p.fill("#login [name=password]", nextPassword);
    await p.click("#login button");
    await p.waitForSelector(".metrics");
    await nav("settings");
    assert.equal(await p.innerText(".admin-card b"), "admin");
    console.log(JSON.stringify({ count, issues, errors }));
    assert.equal(errors.length + issues.length, 0);
  } catch (e) {
    console.log(e.message.slice(0, 400));
    console.log(JSON.stringify(issues.slice(0, 8)));
    if (p) {
      await p.screenshot({ path: output + "/ux-debug.png" });
    }
    process.exitCode = 1;
  } finally {
    await b?.close();
    server.close();
  }
})();
