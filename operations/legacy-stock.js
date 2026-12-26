"use strict";
// template.html compute() is copied verbatim from the tracked dashboard. A parity test guards drift.
// Use UTC fields for Korean wall-clock arithmetic so the container time zone never changes the date.
function originalStock(product, store, updatedAt) {
  const pinfo = code => store.products[code] || {};
  const supById = id => store.suppliers.find(s => s.id === id);
  const globalWeeks = store.settings.weeks || 6;
  const baseDate = () => new Date(updatedAt.replace(" ", "T") + ":00Z");
  function compute(p) {
    const info = pinfo(p.code);
    const ovr = info.weeks != null;
    const weeks = ovr ? info.weeks : globalWeeks;
    const sales7 = p.daily.slice(-7).reduce((a, b) => a + b, 0);
    const prev7 = p.daily.slice(0, 7).reduce((a, b) => a + b, 0);
    const avg7 = sales7 / 7;
    const target = Math.ceil(avg7 * weeks * 7);
    const avail = p.stock - p.backlog;
    const daysLeft = avail <= 0 ? 0 : (avg7 > 0 ? avail / avg7 : Infinity);
    let status;
    if (avg7 === 0 && p.backlog === 0) status = "판매없음";
    else if (avail <= 0) status = "품절";
    else if (avail <= target) status = "발주 필요";
    else if (avail <= target + avg7 * 21) status = "주의";
    else status = "충분";
    const reorder = (status === "발주 필요" || status === "품절") ? Math.max(0, target - avail) : 0;
    const sup = info.supplierId ? supById(info.supplierId) : null;
    const lead = (sup && +sup.lead) || +store.settings.lead || 7;
    const outDate = isFinite(daysLeft) ? new Date(baseDate().getTime() + daysLeft * 864e5) : null;
    const orderBy = isFinite(daysLeft) ? daysLeft - lead : null;   // 이 날 안에 발주해야 품절 전 입고
    return { ...p, weeks, ovr, target, avail, sales7, prev7, avg7, daysLeft, status, reorder, outDate,
             sup, lead, orderBy, cost: +info.cost || 0, memo: info.memo || "", link: info.link || "" };
  }
  return compute(product);
}
module.exports = { originalStock };
