"use strict";
const PDF = require("pdfkit");
const xlsx = require("write-excel-file/node");
const { join } = require("node:path");
const { randomUUID } = require("node:crypto");
const { check } = require("./domain");
const headers = ["상품 코드", "상품명", "수량", "단가 (원)", "금액 (원)"];
const amount = (n) => n.toLocaleString("ko-KR");
const values = (l) => [l.code, l.name, l.qty, l.cost, l.qty * l.cost];
function pdf(p) {
  const doc = new PDF({ size: "A4", margin: 43, info: { Title: "한양리테일 발주서 초안" } });
  const chunks = [];
  const done = new Promise((resolve, reject) => {
    doc.on("data", (v) => chunks.push(v));
    doc.once("error", reject);
    doc.once("end", () => resolve(Buffer.concat(chunks)));
  });
  doc.font(join(__dirname, "NanumGothic-Regular.ttf"));
  const widths = [84, 182, 56, 86, 101],
    ink = "#22223c",
    accent = "#5844cb";
  function cells(arr, y, color, size) {
    let x = 43;
    arr.forEach((value, i) => {
      doc
        .fillColor(color)
        .fontSize(size)
        .text(String(value), x + 6, y, { width: widths[i] - 12, align: i >= 2 ? "right" : "left" });
      x += widths[i];
    });
  }
  function top() {
    doc.fillColor(accent).fontSize(11).text("한양리테일    /    구매 관리", 43, 45);
    doc.fontSize(24).fillColor(ink).text("발주서", 43, 78);
    doc
      .fontSize(10)
      .fillColor(accent)
      .text("검토용 초안  ·  미발송", 360, 88, { width: 192, align: "right" });
    doc
      .fillColor(ink)
      .fontSize(11)
      .text("공급사   " + p.supplier, 43, 130, { width: 505 });
    const y = doc.y + 12;
    doc
      .fontSize(10)
      .text("작성일   " + p.date + "        납기 요청일   " + p.due + "        금액 단위   원", 43, y);
    doc.rect(43, y + 29, 509, 30).fill(accent);
    cells(headers, y + 38, "white", 9);
    return y + 60;
  }
  let y = top();
  for (const l of p.lines) {
    const arr = values(l).map((x) => (typeof x === "number" ? amount(x) : x));
    doc.fontSize(9);
    const h = Math.max(34, ...arr.map((x, i) => doc.heightOfString(x, { width: widths[i] - 12 }) + 22));
    if (y + h > 734) {
      doc.addPage();
      y = top();
    }
    cells(arr, y + 11, ink, 9);
    y += h;
    doc.moveTo(43, y).lineTo(552, y).strokeColor("#e6e5ef").stroke();
  }
  if (y > 710) {
    doc.addPage();
    y = top();
  }
  doc.rect(43, y + 8, 509, 44).fill("#f0edff");
  doc
    .fillColor(accent)
    .fontSize(13)
    .text("합계   " + amount(p.total) + " 원", 55, y + 23, { width: 484, align: "right" });
  doc
    .fontSize(9)
    .fillColor("#5b5b70")
    .text("수량과 납기를 확인해 주세요. 담당자 검토 전에는 발주가 확정되지 않습니다.", 43, y + 71);
  doc.end();
  return done;
}
async function excel(p) {
  const band = {
    backgroundColor: "#5844cb",
    textColor: "#ffffff",
    fontWeight: "bold",
    alignVertical: "center",
    height: 28,
  };
  const full = (value, style = {}) => [
    { value, type: String, columnSpan: 5, height: 24, alignVertical: "center", ...style },
    null,
    null,
    null,
    null,
  ];
  const rows = [
    full("한양리테일   /   발주서     ·     검토용 초안", { ...band, fontSize: 15, height: 36 }),
    full("공급사   " + p.supplier, {
      fontWeight: "bold",
      height: Math.max(26, Math.ceil(p.supplier.length / 42) * 20),
      wrap: true,
    }),
    full("작성일   " + p.date + "       납기 요청일   " + p.due + "       금액 단위   원"),
    headers.map((value) => ({ value, ...band, align: "center" })),
  ];
  const numeric = { align: "right", format: "#,##0", alignVertical: "center" };
  for (const l of p.lines) {
    const n = rows.length + 1;
    const h = Math.max(27, Math.ceil(l.name.length / 17) * 18, Math.ceil(l.code.length / 15) * 18);
    rows.push(
      values(l).map((value, i) => ({
        height: h,
        backgroundColor: n % 2 ? "#f6f6fb" : "#ffffff",
        alignVertical: "center",
        ...(i < 2
          ? { type: String, value, wrap: true, align: i === 0 ? "center" : "left" }
          : i === 4
            ? { type: "Formula", value: "C" + n + "*D" + n, ...numeric }
            : { type: Number, value, ...numeric }),
      })),
    );
  }
  rows.push([
    { value: "합계", ...band, columnSpan: 4 },
    null,
    null,
    null,
    { ...band, ...numeric, type: "Formula", value: "SUM(E5:E" + rows.length + ")" },
  ]);
  return xlsx(
    rows,
    { sheet: "발주서", columns: [19, 42, 14, 19, 23].map((width) => ({ width })), stickyRowsCount: 4 },
    { fontFamily: "Malgun Gothic", fontSize: 11 },
  ).toBuffer();
}
const encode = (x) =>
  Buffer.from(x)
    .toString("base64")
    .match(/.{1,76}/g)
    .join("\r\n");
const types = {
  pdf: "application/pdf",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  eml: "message/rfc822",
};
async function build(p, format) {
  check(Object.hasOwn(types, format));
  if (format === "pdf") return pdf(p);
  if (format === "xlsx") return excel(p);
  check(/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(p.to));
  const boundary = randomUUID();
  const mime = [
    "X-Unsent: 1",
    "To: " + p.to,
    "Subject: =?UTF-8?B?" + Buffer.from(p.subject).toString("base64") + "?=",
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="' + boundary + '"',
    "",
    "--" + boundary,
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64",
    "",
    encode(p.message),
  ];
  for (const ext of ["pdf", "xlsx"])
    mime.push(
      "--" + boundary,
      "Content-Type: " + types[ext],
      'Content-Disposition: attachment; filename="purchase-draft.' + ext + '"',
      "Content-Transfer-Encoding: base64",
      "",
      encode(await build(p, ext)),
    );
  return Buffer.from([...mime, "--" + boundary + "--", ""].join("\r\n"));
}
module.exports = { types, build };
