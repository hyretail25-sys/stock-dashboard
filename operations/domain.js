"use strict";
const { readFileSync, existsSync } = require("node:fs");
const { join } = require("node:path");
const { warehouses, connectedIds, allowedTicket } = require("./connections");
const { originalStock } = require("./legacy-stock");
const sum = (xs) => xs.reduce((a, b) => a + b, 0);
const dateAt = (day, days) =>
  new Date(Date.parse(day.slice(0, 10)) + days * 86400000).toISOString().slice(0, 10);
const kst = () => new Date(Date.now() + 9 * 3600000).toISOString().slice(0, 10);
const statuses = ["품절", "발주 필요", "주의", "충분", "판매없음"];
function check(v) {
  if (!v) throw new Error("입력 형식 오류");
}
function integer(x, max = 1e9, min = 0) {
  check(Number.isSafeInteger(x) && x >= min && x <= max);
  return x;
}
function field(x, max = 100) {
  check(typeof x === "string" && x.length <= max);
  return x.trim();
}
function read(file) {
  return JSON.parse(readFileSync(file, "utf8").replace(/^\uFEFF/, ""));
}
function validate(snapshot) {
  const { products, updatedAt } = snapshot;
  check(
    /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(updatedAt) &&
      Number.isFinite(Date.parse(updatedAt.replace(" ", "T") + "+09:00")),
  );
  check(
    Array.isArray(products) &&
      products.length &&
      new Set(products.map((p) => p.code)).size === products.length,
  );
  for (const p of products) {
    check(/^[a-zA-Z0-9_-]{1,96}$/.test(p.code) && field(p.name, 300));
    integer(p.stock, 1e9, -1e9);
    integer(p.backlog);
    check(Array.isArray(p.daily) && p.daily.length === 14);
    p.daily.forEach((x) => integer(x));
  }
  return snapshot;
}
// Only expose allowlisted operational fields, never raw channel payloads.
function feeds(dir) {
  const optional = (name) => {
    const path = join(dir, name + ".json");
    if (!existsSync(path)) return null;
    const data = read(path);
    check(Array.isArray(data));
    // Filter historical imports in memory only. Unassigned legacy records remain unassigned.
    const visible = data.filter((row) => !row?.site || warehouses.includes(field(row.site)));
    // Archived records alone do not establish a current connection or a zero receipt count.
    return data.length && !visible.length ? null : visible;
  };

  function source(obj) {
    const site = field(obj.site ?? ""),
      account = field(obj.account ?? "");
    check((!site || warehouses.includes(site)) && (!account || connectedIds.has(account)));
    return { site, account };
  }
  const tickets =
    optional("inbox")
      ?.filter(allowedTicket)
      .map((t) => {
        const channel = field(t.channel),
          id = field(t.id);
        check(channel && id && field(t.kind) && field(t.text, 4000));
        const orderAccount = field(t.orderAccount ?? t.account ?? "");
        check(!orderAccount || connectedIds.has(orderAccount));
        return {
          ...source(t),
          account: channel === "채널톡" ? "channel" : field(t.account),
          orderAccount,
          channel,
          id,
          kind: t.kind,
          text: t.text,
          order: field(t.order ?? ""),
          at: field(t.at),
          priority: t.priority === "urgent" ? "urgent" : "normal",
          messages: Array.isArray(t.messages)
            ? t.messages.slice(-50).map((m) => ({
                at: field(m.at),
                role: m.role === "manager" ? "manager" : "user",
                text: field(m.text, 4000),
              }))
            : [],
          history: Array.isArray(t.history)
            ? t.history.slice(0, 12).map((h) => ({
                at: field(h.at),
                kind: field(h.kind),
                text: field(h.text, 600),
              }))
            : [],
        };
      }) ?? null;
  const orders =
    optional("orders")?.map((o) => ({
      ...source(o),
      channel: field(o.channel),
      order: field(o.order),
      carrier: field(o.carrier ?? ""),
      tracking: field(o.tracking ?? ""),
      state: field(o.state),
      product: field(o.product ?? "", 300),
    })) ?? null;
  const purchases = optional("purchases"),
    receipts = optional("receipts");
  const unique = (rows, key) => check(new Set(rows.map(key)).size === rows.length);
  if (tickets) unique(tickets, (t) => JSON.stringify([t.account || t.channel, t.id]));
  if (orders) unique(orders, (o) => JSON.stringify([o.site, o.account || o.channel, o.order, o.tracking]));
  if (receipts) {
    unique(receipts, (r) => JSON.stringify([source(r).site, field(r.id)]));
    for (const r of receipts) check(r.id && field(r.po) && field(r.code) && integer(r.qty, 1e9, 1));
  }
  if (purchases) unique(purchases, (p) => JSON.stringify([source(p).site, p.po, p.code]));
  const inbound =
    purchases?.map((p) => {
      check(field(p.po) && field(p.code) && /^\d{4}-\d\d-\d\d$/.test(p.due));
      const qty = integer(p.qty, 1e9, 1);
      const received = receipts
        ? sum(
            receipts
              .filter((r) => (r.site ?? "") === (p.site ?? "") && r.po === p.po && r.code === p.code)
              .map((r) => r.qty),
          )
        : null;
      return {
        site: source(p).site,
        supplier: field(p.supplier ?? ""),
        po: p.po,
        code: p.code,
        due: p.due,
        qty,
        received,
      };
    }) ?? null;
  return { tickets, orders, inbound, receiptsLinked: receipts !== null };
}
function inventory(snapshot, store, inbound, day = kst()) {
  validate(snapshot);
  const { products, updatedAt } = snapshot;
  const rows = products
    .map((p) => {
      const c = store.products[p.code] || {};
      const base = originalStock(p, store, p.asOf || updatedAt);
      const { sup: supplier, avail: available, sales7: sales, avg7: avg, target, status, reorder } = base;
      const weeks = integer(+base.weeks, 52, 1);
      const lead = integer(+base.lead, 365, 1);
      const safety = integer(+(c.safety ?? Math.ceil(avg * lead)));
      const low = available < safety;
      const projected = status !== "판매없음" && Number.isFinite(base.daysLeft);
      const days = projected ? Math.floor(base.daysLeft) : null;
      const due = dateAt(day, lead);
      const incoming = sum(
        (inbound ?? [])
          .filter(
            (i) =>
              i.code === p.code &&
              (p.parts ? p.parts.some((part) => part.site === i.site) : !i.site) &&
              i.received !== null &&
              i.due >= day &&
              i.due <= due,
          )
          .map((i) => Math.max(0, i.qty - i.received)),
      );
      const gap = Math.max(0, Math.max(safety, target) - available - incoming);
      const moq = integer(+(c.moq || supplier?.moq || 1), 1e8, 1);
      const qty = gap > 0 && (status !== "판매없음" || low) ? Math.max(gap, moq) : 0;
      return {
        ...p,
        sales,
        available,
        days,
        status,
        safety,
        low,
        lead,
        weeks,
        target,
        qty,
        incoming,
        moq,
        supplierId: supplier?.id ?? null,
        cost: +c.cost > 0 ? integer(+c.cost) : null,
        reorder,
        avg7: avg,
        prev7: base.prev7,
        daysLeft: projected ? base.daysLeft : null,
        orderBy: projected ? Math.floor(base.orderBy) : null,
        out:
          projected && Number.isFinite(base.outDate?.getTime())
            ? base.outDate.toISOString().split("T")[0]
            : null,
        due,
      };
    })
    .sort(
      (a, b) =>
        (a.status === "품절" ? -1 : (a.daysLeft ?? Infinity)) -
          (b.status === "품절" ? -1 : (b.daysLeft ?? Infinity)) ||
        statuses.indexOf(a.status) - statuses.indexOf(b.status),
    );
  const groups = new Map();
  for (const r of rows.filter((x) => x.qty > 0)) {
    const id = r.supplierId;
    if (!groups.has(id))
      groups.set(id, { supplierId: id, lines: [], due: id ? r.due : null, total: id ? 0 : null });
    const group = groups.get(id);
    group.lines.push(r.code);
    group.total = group.total === null || !r.cost ? null : group.total + r.qty * r.cost;
  }
  return {
    updatedAt,
    rows,
    drafts: [...groups.values()],
    daily: products[0].daily.map((_, i) => sum(products.map((p) => p.daily[i]))),
  };
}
module.exports = { read, integer, field, check, validate, feeds, inventory, kst };
