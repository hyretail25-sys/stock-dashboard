"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { chromium } = require("playwright");
const { grid } = require("../reader");
const { existsSync } = require("node:fs");
const installed = existsSync(chromium.executablePath());
const chrome = existsSync("C:/Program Files/Google/Chrome/Application/chrome.exe");
test(
  "private jqGrid reader traverses pages, reorders date columns and checks counts",
  { skip: !installed && !chrome },
  async () => {
    const browser = await chromium.launch({ headless: true, ...(installed ? {} : { channel: "chrome" }) });
    try {
      const page = await browser.newPage();
      const setup = async (heads, values) => {
        await page.setContent(
          '<table class="ui-jqgrid-htable"><tr>' +
            heads.map((h) => "<th>" + h + "</th>").join("") +
            '</tr></table><table class="ui-jqgrid-btable"><tr class="jqgrow">' +
            values.map((v) => "<td>" + v + "</td>").join("") +
            '</tr></table><div class="ui-jqgrid-pager"><button id="next_page">next</button></div>',
        );
        await page.evaluate(() => {
          const table = document.querySelector(".ui-jqgrid-btable");
          table.p = { page: 1, lastpage: 2, records: 2 };
          document.querySelector("button").onclick = () => {
            table.p.page = 2;
            table.rows[0].cells[1].textContent = "002";
          };
        });
      };
      await setup(["상품코드", "상품코드", "상품명", "정상재고", "접수"], ["", "001", "검증", "1,234", "2"]);
      const stock = await grid(page, null);
      assert.deepEqual(
        stock.map((r) => r.code),
        ["001", "002"],
      );
      assert.equal(stock[0].stock, 1234);
      await setup(["상품코드", "상품코드", "12-02", "12-01"], ["", "001", "3", "7"]);
      assert.deepEqual((await grid(page, ["12-01", "12-02"]))[0].daily, [7, 3]);
      await setup(["상품코드", "상품코드", "상품명", "정상재고", "접수"], ["", "001", "검증", "1", "0"]);
      await page.evaluate(() => (document.querySelector(".ui-jqgrid-btable").p.records = 3));
      await assert.rejects(grid(page, null));
    } finally {
      await browser.close();
    }
  },
);
