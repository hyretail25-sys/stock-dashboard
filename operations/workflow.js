"use strict";
const { createHash } = require("node:crypto");
const { check, field, kst } = require("./domain");
const { accounts } = require("./connections");
const stamp = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const kinds = ["배송", "송장", "교환", "반품", "섭취법", "결제", "환불", "파손", "클레임", "기타"];
function purchase(inv, store, supplierId) {
  const g = inv.drafts.find((g) => g.supplierId === supplierId);
  const supplier = store.suppliers.find((s) => s.id === supplierId);
  check(supplier && g?.lines.length && Number.isSafeInteger(g.total) && g.total > 0);
  const lines = g.lines.map((code) => {
    const r = inv.rows.find((x) => x.code === code);
    check(r.cost > 0 && r.qty > 0);
    return { code, name: r.name, qty: r.qty, cost: r.cost };
  });
  const subject = "[한양리테일] 발주 요청 " + kst();
  const message = [
    "안녕하세요. 한양리테일입니다.",
    "첨부 발주서의 수량과 납기 가능 여부를 회신 부탁드립니다.",
    "요청 납기일 " + g.due,
    "총 " + lines.length + "종 · " + g.total.toLocaleString("ko-KR") + "원",
    "감사합니다.",
  ].join("\n");
  const p = {
    supplier: supplier.name,
    to: supplier.email || "",
    date: kst(),
    due: g.due,
    lines,
    total: g.total,
    subject,
    message,
  };
  return { ...p, revision: stamp([supplierId, inv.updatedAt, p]) };
}
function matchedOrders(t, orders) {
  if (!t.order) return [];
  return (orders || []).filter(
    (o) =>
      o.order === t.order &&
      (!t.site || t.site === o.site) &&
      (t.orderAccount ? o.account === t.orderAccount : !o.account && o.channel === t.channel),
  );
}
function ticketDraft(t, orders, policies) {
  const kind = kinds.includes(t.kind) ? t.kind : "기타";
  const matches = matchedOrders(t, orders),
    order = matches.length === 1 ? matches[0] : null;
  const shipping = ["배송", "송장"].includes(kind);
  const tracking = shipping && order?.tracking && order.carrier ? order.carrier + " " + order.tracking : "";
  const policy = policies[kind] || "";
  const revision = stamp([t, policy, matches]);
  const message = [policy, tracking ? "운송장 정보는 " + tracking + "입니다." : ""]
    .filter(Boolean)
    .join("\n");
  return {
    revision,
    message,
    review: !shipping || !tracking,
    matchCount: matches.length,
    order: order
      ? {
          site: order.site,
          carrier: order.carrier,
          tracking: order.tracking,
          state: order.state,
          product: order.product,
        }
      : null,
    state: order?.state || "",
    tracking,
    source: accounts.find((a) => a.id === t.account)?.name || t.channel,
  };
}
// Model receives only a controlled category and approved policy. No user text, customer data or tracking number.
async function aiDraft(t, draft, policies, model) {
  check(kinds.includes(t.kind) && !!policies[t.kind] && typeof model === "function");
  const message = field(await model({ category: t.kind, policy: policies[t.kind] }), 3000);
  check(message);
  return message + (draft.tracking ? "\n운송장 정보는 " + draft.tracking + "입니다." : "");
}
function reviewQueue(db) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS reviews (ref TEXT PRIMARY KEY, kind TEXT, revision TEXT, message TEXT, updated TEXT)",
  );
  db.exec(
    "CREATE TABLE IF NOT EXISTS workflow_states(ref TEXT PRIMARY KEY,revision TEXT NOT NULL,state TEXT NOT NULL,updated TEXT NOT NULL)",
  );
  const status = db.prepare("SELECT state FROM workflow_states WHERE ref=? AND revision=?");
  const mark = db.prepare(
    "INSERT INTO workflow_states VALUES(?,?,?,?) ON CONFLICT(ref) DO UPDATE SET revision=excluded.revision,state=excluded.state,updated=excluded.updated",
  );
  const lookup = db.prepare("SELECT revision,message,updated FROM reviews WHERE ref=?");
  const write = db.prepare(
    "INSERT INTO reviews VALUES (?,?,?,?,?) ON CONFLICT(ref) DO UPDATE SET revision=excluded.revision,message=excluded.message,updated=excluded.updated",
  );
  const ref = (kind, key) => stamp([kind, key]);
  return {
    state(kind, key, draft) {
      return status.get(ref(kind, key), draft.revision)?.state || "";
    },
    hold(key, draft, held) {
      mark.run(ref("cs", key), draft.revision, held ? "held" : "", new Date().toISOString());
      return { held, sent: false };
    },
    approve(key, draft) {
      check(this.get("po", key, draft));
      if (this.state("po", key, draft) !== "approved")
        mark.run(ref("po", key), draft.revision, "approved", new Date().toISOString());
      return { approved: true, sent: false };
    },
    get(kind, key, draft) {
      const r = lookup.get(ref(kind, key));
      return r?.revision === draft.revision ? r : null;
    },
    enqueue(kind, key, draft, input) {
      const message = field(input.message, 4000);
      check(message && input.revision === draft.revision);
      const id = ref(kind, key),
        prev = lookup.get(id);
      if (prev?.revision !== draft.revision || prev.message !== message)
        write.run(id, kind, draft.revision, message, new Date().toISOString());
      if (kind === "cs") this.hold(key, draft, false);
      return { status: "검토 대기", sent: false };
    },
  };
}
module.exports = { purchase, ticketDraft, reviewQueue, kinds, aiDraft };
