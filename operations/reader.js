"use strict";
const { check, kst } = require("./domain");
const { warehouses } = require("./connections");
const { chromium } = require("playwright");

function convert(stock, sales) {
  const map = new Map(sales.map((r) => [r.code, r.daily]));
  check(map.size === sales.length && sales.length > 0);
  const rows = stock.map((p) => ({
    ...p,
    name: p.name.replace(/^성장판자극기/, "키르메스 그로우맥스프로"),
    opt: "",
    daily: map.get(p.code) ?? Array(14).fill(0),
  }));
  const set = rows.find((p) => p.code === "03000" && p.name.replace(/\s/g, "").includes("GH마사지기"));
  const unit = stock.find((p) => p.code === "03132" && p.name === "성장판자극기");
  if (set && unit) {
    set.name = "키르메스 GH마사지기 본품";
    set.stock = Math.floor(unit.stock / 2);
    set.opt = "낱개 " + unit.stock + "개 · 2개 1세트";
    return rows.filter((r) => r.code !== unit.code);
  }
  return rows;
}
// Extract only the fields required by the stock model. Do not persist page HTML, cookies or screenshots.
async function grid(page, dates) {
  const all = [];
  let count,
    previous = "";
  for (let pageNo = 1; pageNo <= 500; pageNo++) {
    await page.waitForFunction(
      ({ previous, pageNo }) => {
        const t = document.querySelector(".ui-jqgrid-btable");
        if (!t || t.grid?.hDiv?.loading || t.grid?.loading) return false;
        const p = t.p;
        return !!t.querySelector("tr.jqgrow") && (!p || +p.page === pageNo) && t.innerText !== previous;
      },
      { previous, pageNo },
      { timeout: 45000 },
    );
    const result = await page.evaluate((dates) => {
      const h = [...document.querySelectorAll(".ui-jqgrid-htable th")].map((t) =>
        t.textContent.replace(/\s+/g, ""),
      );
      const t = document.querySelector(".ui-jqgrid-btable");
      const code = h.lastIndexOf("상품코드");
      const cols = dates
        ? dates.map((d) => h.indexOf(d))
        : ["상품명", "정상재고", "접수"].map((d) => h.indexOf(d));
      if (code < 0 || cols.includes(-1)) throw Error("열 확인 필요");
      const rows = [...t.querySelectorAll("tr.jqgrow")].map((tr) => {
        const value = (i) => tr.cells[i].textContent.trim();
        const num = (i) => {
          const s = value(i).replace(/,/g, "");
          if (!/^-?\d+$/.test(s) && s !== "" && s !== "-") throw Error("수량 확인 필요");
          return !s || s === "-" ? 0 : Number(s);
        };
        return dates
          ? { code: value(code), daily: cols.map(num) }
          : { code: value(code), name: value(cols[0]), stock: num(cols[1]), backlog: num(cols[2]) };
      });
      return { rows, records: +t.p?.records, last: +t.p?.lastpage, text: t.innerText };
    }, dates);
    check(Number.isInteger(result.records) && result.records > 0 && result.last >= pageNo);
    count ??= result.records;
    check(result.records === count);
    all.push(...result.rows);
    if (result.last === pageNo) {
      check(all.length === count);
      return all;
    }
    previous = result.text;
    await page.locator('.ui-jqgrid-pager [id^="next_"]:visible').first().click();
  }
  throw Error("페이지 제한");
}
async function readSite(site, id, password) {
  check(warehouses.includes(site) && id && password);
  const browser = await chromium.launch({ headless: true });
  try {
    const page = await browser.newPage({ locale: "ko-KR", timezoneId: "Asia/Seoul" });
    for (const host of ["login2", "login3"]) {
      await page.goto("https://" + host + ".ezadmin.co.kr/login.htm", { waitUntil: "domcontentloaded" });
      if (!["login2.ezadmin.co.kr", "login3.ezadmin.co.kr"].includes(new URL(page.url()).hostname)) continue;
      const dom = page.locator('#login-domain:visible, input[placeholder="도메인"]:visible').first();
      if (!(await dom.isVisible())) await page.evaluate(() => typeof goLogin === "function" && goLogin());
      if (
        !(await dom.waitFor({ timeout: 7000 }).then(
          () => true,
          () => false,
        ))
      )
        continue;
      check(/^https:\/\/login[23]\.ezadmin\.co\.kr\//.test(page.url()));
      await dom.fill(site);
      await page.locator('#login-id:visible,input[placeholder="아이디"]:visible').first().fill(id);
      await page.locator('#login-pwd:visible,input[placeholder="비밀번호"]:visible').first().fill(password);
      await page
        .locator('.btn-login:visible,.login-btn:visible,button:visible:has-text("로그인")')
        .first()
        .click();
      await page.waitForURL(/^https:\/\/(?!login\d*\.|www\.)[a-z0-9-]+\.ezadmin\.co\.kr\//, {
        timeout: 60000,
      });
      break;
    }
    const origin = new URL(page.url()).origin;
    check(/^https:\/\/(?!login\d*\.|www\.)[a-z0-9-]+\.ezadmin\.co\.kr$/.test(origin));
    const end = kst(),
      dates = Array.from({ length: 14 }, (_, i) =>
        new Date(Date.parse(end) - (13 - i) * 86400000).toISOString().slice(0, 10),
      );
    async function search(route, days) {
      await page.goto(origin + route, { waitUntil: "domcontentloaded" });
      await page.getByText("검색(F2)", { exact: true }).first().waitFor();
      if (days) {
        const filters = await page.evaluate(
          ([start, end]) => {
            const inputs = [...document.querySelectorAll("input[type=text]")].filter((i) =>
              /^\d{4}-\d\d-\d\d$/.test(i.value),
            );
            const work = [...document.querySelectorAll("select")].find((s) =>
              [...s.options].some((o) => o.value === "order"),
            );
            if (inputs.length < 2 || !work) return false;
            for (const [i, v] of [
              [inputs[0], start],
              [inputs[1], end],
              [work, "order"],
            ]) {
              i.value = v;
              i.dispatchEvent(new Event("change", { bubbles: true }));
            }
            return inputs[0].value === start && inputs[1].value === end && work.value === "order";
          },
          [days[0], end],
        );
        check(filters);
      }
      await page.getByText("검색(F2)", { exact: true }).first().click();
      await page.waitForTimeout(3000);
      return grid(page, days?.map((d) => d.slice(5)) ?? null);
    }
    const stock = await search("/template35.htm?template=I100");
    const sales = await search("/template40.htm?template=IE10", dates);
    check(kst() === end);
    return {
      site,
      updatedAt: new Date(Date.now() + 32400000).toISOString().slice(0, 16).replace("T", " "),
      products: convert(stock, sales),
    };
  } finally {
    await browser.close();
  }
}
module.exports = { readSite, convert, grid };
