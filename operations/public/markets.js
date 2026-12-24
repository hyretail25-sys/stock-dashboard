"use strict";
let marketMode = "questions";
const marketActions = {
  reply: "답변 발송",
  approve: "승인",
  reject: "거절",
  hold: "보류",
  received: "회수 확인",
  soldout: "품절로 거절",
  withdraw: "고객 철회 확인",
};
function marketPanel() {
  const rows = d.market.accounts;
  const ready = rows.filter((a) => a.full).length,
    partial = rows.filter((a) => a.partial).length;
  const summary = ["카페24", "스마트스토어", "쿠팡"]
    .map((group) => {
      const groupRows = rows.filter((a) => a.group === group);
      const reasons = new Map();
      for (const a of groupRows) {
        const label = a.label + (a.attention ? " · " + a.attention : "");
        if (!reasons.has(label)) reasons.set(label, []);
        reasons.get(label).push(a.name);
      }
      return `<div class="market-line" role="row"><b role="cell">${group} · ${groupRows.length}</b><strong role="cell">문의 ${groupRows.filter((a) => a.qa).length}곳<br>클레임 ${groupRows.filter((a) => a.claims).length}곳</strong>
  <div role="cell">${[...reasons].map(([label, names]) => `<div><span>${esc(label)}</span> ${esc(names.join(" · "))}</div>`).join("")}${group === "스마트스토어" && d.market.naverIP ? "<div>기존 연동 계정은 허용 IP 등록이 필요합니다. 매장명은 확인 전입니다.</div>" : ""}</div></div>`;
    })
    .join("");
  return `<section class="panel market-summary"><div class="heading"><h2>판매처 수집 현황</h2>${action(icon("refresh") + "지금 확인", "marketSync", "btn")}</div>
 <div class="market-stats"><b>조회 성공 ${ready}곳</b><span>일부 조회 ${partial}곳</span><span>확인 필요 ${rows.length - ready - partial}곳</span></div>
 <div role="table" aria-label="판매처별 인증 상태"><div class="market-line market-caption" role="row"><b>판매처</b><b>조회 성공</b><b>매장별 상태</b></div>${summary}</div>
 <p>최근 7일 · 2분 간격으로 수집합니다. 이전 자료는 조회 성공에서 제외합니다. 환불 대기는 판매처가 명시한 건만 표시합니다.</p>
 <p>자동 승인·자동 환불 꺼짐 · ${d.market.enabled ? "발송 및 처리 시 별도 승인 필요" : "발송·처리 잠김 · 승인 수단 미설정"}</p></section>`;
}
function marketRow(a) {
  const item = d.market.accounts.find((x) => x.id === a.id);
  if (!item) return "";
  return `<small>${esc(item.label)}${item.at ? " · " + new Date(item.at).toLocaleString("ko-KR", { timeZone: "Asia/Seoul", month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }) : ""}${item.count != null ? " · 조회 " + item.count + "건" : ""}</small>${[
    item.details,
    item.attention,
  ]
    .filter(Boolean)
    .map((s) => `<small>${esc(s)}</small>`)
    .join("")}`;
}
function marketBar() {
  const rows = d.market.accounts;
  const last = rows
    .map((r) => r.at)
    .filter(Boolean)
    .sort()
    .at(-1);
  const tabs = [
    ["questions", "문의"],
    ["claims", "취소·반품·교환·환불"],
  ];
  return `<div class="market-bar"><div>${tabs.map(([id, label]) => action(label, "marketMode:" + id, marketMode === id ? "on" : "")).join("")}</div>
 <span>${last ? new Date(last).toLocaleTimeString("ko-KR", { timeZone: "Asia/Seoul", hour: "2-digit", minute: "2-digit" }) + " 확인 · " : ""}문의 ${rows.filter((r) => r.qa).length}곳 · 클레임 ${rows.filter((r) => r.claims).length}곳</span>
 ${action(icon("refresh") + "판매처 조회", "marketSync", "btn")}</div>`;
}
function marketTools(t) {
  if (!t?.market) return "";
  const hint = t.uncertain
    ? "처리 결과 미확인 · 판매처에서 확인하세요"
    : t.state === "답변 완료"
      ? "이미 답변한 문의입니다."
      : t.stale
        ? "이전 조회 결과 · 새로 조회해 주세요"
        : !t.actions.length
          ? "판매처에서 처리하거나 답변 권한을 확인하세요"
          : !d.market.enabled
            ? "승인 수단 미설정 · 처리 잠김"
            : "담당자 확인 후 실행";
  return `<div class="market-tools"><small>${esc(t.part)} · ${esc(t.state)}${t.refund && t.refund !== t.state ? " · " + esc(t.refund) : ""}</small><div>${t.actions.map((k) => `<button class="btn" data-desk="marketDo:${k}" ${d.market.enabled ? "" : "disabled"}>${marketActions[k]}</button>`).join("")}</div><small>${esc(hint)}</small></div>`;
}
function marketDialog(k) {
  const t = selectedTicket();
  if (!d.market.enabled || !t?.actions?.includes(k)) return;
  const msg = k === "reply" ? $("#message").value.trim() : "";
  if (k === "reply" && (msg.length < 2 || msg.length > 1000))
    return notice("답변은 2~1,000자로 작성해 주세요.");
  const source = d.market.accounts.find((a) => a.id === t.account);
  show(
    marketActions[k] + " 검토",
    `<form id="market-review" data-key="${k}" data-version="${esc(t.version)}">
 <p>${esc(source.group + " · " + source.name)} · ${esc(t.state)}</p><b>${esc(t.order || t.ref)}</b>
 ${["reject", "hold", "reply"].includes(k) ? `<label>${k === "reply" ? "답변 내용" : "처리 사유"}<textarea name="message" minlength="2" maxlength="1000" required>${esc(msg)}</textarea></label>` : ""}
 <p>${k === "reply" ? "고객에게 실제 전송될 답변을 확인하세요." : "처리 후 주문 상태가 변경됩니다. 승인 또는 회수 확인 시 즉시 환불될 수 있습니다."}</p>
 <button class="primary">처리 내용 확인</button></form>`,
  );
}
async function marketSubmit(form, body) {
  if (form.id === "market-review") {
    const t = selectedTicket();
    if (!t || t.version !== form.dataset.version) throw Error("대상을 다시 확인해 주세요.");
    const r = await api("market/prepare", {
      action: form.dataset.key,
      id: t.id,
      version: t.version,
      account: t.account,
      message: body.message,
    });
    if (!r || !modal.open || !form.isConnected) return;
    show(
      "최종 확인",
      `<form id="market-confirm" autocomplete="off"><p>${esc(r.account)} · ${esc(r.state)} · ${esc(r.order || r.ref)}</p>
  <p class="market-copy">${esc(r.message)}</p>
  <p>${r.relay ? "다음 수집 때 원문과 상태를 확인한 후 한 번만 실행합니다." : r.action === "reply" ? "확인하면 고객에게 바로 발송합니다." : "판매처에 즉시 반영되며 환불이 발생할 수 있습니다."}</p>
  <label>담당자 승인 코드<input type="password" name="approval" autocomplete="off" required></label><button class="primary">${marketActions[r.action]} 실행</button></form>`,
    );
    $("#market-confirm").intent = r.token;
  } else {
    form.reset();
    const r = await api("market/confirm", { token: form.intent, approval: body.approval });
    if (r?.accepted || r?.queued) {
      modal.close();
      await load();
      notice(
        r.queued ? "승인 완료 · 다음 수집 때 처리 결과를 확인하세요." : "판매처에서 요청을 접수했습니다.",
      );
    }
  }
}
setInterval(async () => {
  if (
    !d ||
    document.hidden ||
    page() !== "cs" ||
    modal.open ||
    edits.size ||
    document.activeElement?.matches("textarea,input")
  )
    return;
  try {
    const current = d,
      result = await api("dashboard");
    if (
      result &&
      current === d &&
      page() === "cs" &&
      !modal.open &&
      !edits.size &&
      !document.activeElement?.matches("textarea,input")
    ) {
      d = result;
      render();
    }
  } catch {
    notice("인박스를 새로 불러오지 못했습니다.");
  }
}, 120000);
