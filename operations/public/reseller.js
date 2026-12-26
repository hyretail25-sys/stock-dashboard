"use strict";
let rsFilter,
  rsSeq = 0;
const rsTabs = {
  suspects: "의심 주문",
  all: "전체",
  bulk: "다량구매자",
  orders: "주문수집",
  blacklist: "블랙리스트",
  matches: "명단 일치",
  clusters: "500m 군집",
  released: "해제 내역",
};
const rsSource = { bulk: "다량구매자", orders: "주문수집", blacklist: "블랙리스트" };
const rsLabel = { block: "블랙리스트 등록", release: "블랙리스트 해제", cancel: "주문 취소 승인" };
function resetReseller() {
  rsSeq++;
  rsFilter = { tab: "suspects", q: "", brand: "", page: 1 };
}
resetReseller();
const rsBtn = (key, label, cls = "btn") =>
  `<button type="button" data-rs="${esc(key)}" class="${cls}">${label}</button>`;
function rsStamp(v) {
  return v ? new Date(v + 32400000).toISOString().slice(0, 16).replace("T", " ") : "—";
}
function resellerSettings() {
  const s = d.reseller;
  return `<section class="panel rs-config"><div class="heading"><h2>리셀러 관리</h2>${go("reseller", "목록 보기")}</div>
 <div class="rs-config-row"><b>Google Sheets 자동 동기화</b>${chip(s.sheetsState, s.sheetsState === "자동 동기화 중" ? "green" : "amber")}</div>
 <div class="rs-config-row"><b>500m 좌표 조회 · 카카오</b>${chip(s.geoState, s.geoState === "좌표 응답 확인" ? "green" : "amber")}</div>
 <div class="rs-config-row"><b>자동 취소</b>${chip("꺼짐")}</div>
 <p>${s.counts ? `${s.mode === "brand" ? "브랜드 운영 자료" : "Google Sheets"} · ${fmt(s.counts.total)}건 · ${rsStamp(s.at)} 반영<br>좌표 ${fmt(s.geocoded)} / ${fmt(s.buildings)}곳 · 자사몰 IP·카드 자료 ${fmt(s.counts.firstParty)}건 · 주문번호와 판매처 연결 ${fmt(s.counts.mapped)}건` : "아직 가져온 자료가 없습니다."}</p>
 <small>${!s.configured ? "시트 읽기 전용 서비스 계정과 원본 시트 조회 권한이 필요합니다. " : ""}${!s.geo ? "반경 분석에는 카카오 로컬 API 키가 필요합니다." : ""} 블랙리스트 변경은 한양 데스크에만 저장됩니다.</small></section>`;
}
function reseller() {
  const s = d.reseller,
    c = s.counts;
  const above = `<div class="rs-source"><div><b>${s.mode === "brand" ? "브랜드 운영 자료" : s.mode === "sheets" ? "Google Sheets" : "자료 연결 필요"}</b>${s.at ? `<span>${rsStamp(s.at)} 반영</span><span>주문수집 최신 ${esc(s.latest || "—")}</span>` : ""}</div>
 <div>${s.configured ? rsBtn("refresh", icon("refresh") + (s.busy ? "동기화 중" : "시트 동기화")) : chip("자동 동기화 미연결", "amber")}${go("settings", "연동 설정")}</div></div>`;
  if (!c)
    return (
      above +
      `<section class="panel noorders">${empty("reseller", "리셀러 자료 연결 필요", "원본 자료를 가져오면 의심 주문과 판정 근거를 확인할 수 있습니다.")}</section>`
    );
  const cards = [
    ["all", "전체 자료", c.total, "3개 탭 합계"],
    ["suspects", "의심 주문", c.suspects, "30점 이상 · 명단 원본 제외"],
    ["blacklist", "블랙리스트", c.blacklist, "등록된 명단"],
    ["matches", "명단 일치", c.matches, "연락처 또는 이름·주소"],
  ];
  return (
    above +
    `<section class="panel rs-stats">${cards.map(([tab, label, n, note]) => rsBtn("tab:" + tab, `<span>${label}</span><strong>${fmt(n)}<small>건</small></strong><small>${note}</small>`, "rs-stat" + (rsFilter.tab === tab ? " chosen" : ""))).join("")}</section>
 <section class="panel rs-list">
 <div class="rs-tabs">${Object.entries(rsTabs)
   .map(([v, l]) => rsBtn("tab:" + v, l, "rs-tab" + (v === rsFilter.tab ? " chosen" : "")))
   .join("")}</div>
 <form id="rs-search"><select name="brand" aria-label="브랜드 선택"><option value="">전체 브랜드</option></select><input name="q" maxlength="100" aria-label="리셀러 검색" placeholder="제품명, 판매처, 판정 근거 검색" value="${esc(rsFilter.q)}"><button class="btn">검색</button>${rsBtn("rules", "판정 기준", "link")}</form>
 <div class="rs-note"><span id="rs-num">조회 중</span><span>${s.geocoded ? `좌표 ${fmt(s.geocoded)}곳${s.geo ? "" : " · 저장 자료"}` : "500m 분석 대기"} · ${c.firstParty ? "IP·카드 근거 " + fmt(c.firstParty) + "건" : "IP·카드 자료 없음"}</span></div>
 ${c.unmatched ? `<p class="banner">원본 변경으로 연결되지 않은 명단 결정 ${fmt(c.unmatched)}건은 다시 확인해 주세요.</p>` : ""}
 <div id="rs-rows" aria-live="polite"></div></section>`
  );
}
function rsScore(r) {
  return `<span class="rs-score ${r.hit ? "alert" : r.score >= 30 ? "watch" : ""}">${r.score}점</span>`;
}
function rsReason(r) {
  return r.hit ? "블랙리스트 일치" : r.reasons[0] || "가점 없음";
}
async function loadReseller() {
  if (!d?.reseller?.counts || page() !== "reseller") return;
  const seq = ++rsSeq,
    data = await api("reseller/list", rsFilter);
  if (!data || seq !== rsSeq || page() !== "reseller") return;
  if (data.version !== d.reseller.version) return load();
  rsFilter.page = data.page;
  const select = $("#rs-search select");
  select.innerHTML =
    '<option value="">전체 브랜드</option>' + data.brands.map((b) => `<option>${esc(b)}</option>`).join("");
  select.value = rsFilter.brand;
  select.onchange = () => {
    rsFilter.brand = select.value;
    rsFilter.page = 1;
    loadReseller().catch(error);
  };
  $("#rs-num").textContent = rsTabs[rsFilter.tab] + " " + fmt(data.total) + "건";
  const list = data.rows
    .map((r) =>
      rsBtn(
        "item:" + r.id,
        `<span class="rs-name"><b>${esc(r.product || r.brand || "상품명 미기재")}</b><small>${esc([r.brand, r.channel || rsSource[r.source]].filter(Boolean).join(" · "))}</small></span><span class="rs-date">${esc(r.date || "—")}</span><span class="rs-qty">${r.qty == null ? "—" : fmt(r.qty) + "개"}</span><span class="rs-why">${esc(rsReason(r))}${r.reasons.length > 1 ? ` <small>+${r.reasons.length - 1}</small>` : ""}</span>${rsScore(r)}${icon("chev")}`,
        "rs-item",
      ),
    )
    .join("");
  $("#rs-rows").innerHTML = list
    ? `<div class="rs-item rs-title"><span>제품 · 출처</span><span>발주일</span><span class="rs-qty">수량</span><span>판정 근거</span><span class="rs-right">위험도</span></div>${list}
 <div class="rs-pages">${data.page > 1 ? rsBtn("prev", "이전") : ""}<small>${data.page} / ${data.pages}</small>${data.page < data.pages ? rsBtn("next", "다음") : ""}</div>`
    : `<div class="noorders">${empty("reseller", rsFilter.tab === "clusters" && !d.reseller.geocoded ? "좌표 연결 필요" : "해당 자료가 없습니다", rsFilter.tab === "clusters" && !d.reseller.geocoded ? "좌표 조회가 완료된 주소만 반경 500m 분석에 사용합니다." : "검색 조건과 자료 반영일을 확인해 주세요.")}</div>`;
}
function rsRules() {
  show(
    "판정 기준",
    `<p>다량구매자와 블랙리스트 전 기간, 주문수집 최근 90일을 봅니다. 블랙리스트 원본은 의심 주문 수에서 제외합니다.</p>
 ${[
   ["의심 주문", "30점 이상"],
   ["6~11개 / 12개 이상", "30 / 40점"],
   ["연락처 반복", "20점"],
   ["같은 주소 / 같은 건물", "15 / 10점"],
   ["같은 건물에서 이름 유사", "10점"],
   ["같은 이름으로 주소 유사", "10점"],
   ["500m 이내 2개 건물·3건 이상", "20점"],
   ["자사몰 동일 IP / 마스킹 카드", "15 / 20점"],
   ["동일 회원·이메일", "15점"],
   ["블랙리스트 일치", "100점"],
 ]
   .map(([name, points]) => `<div class="rs-config-row">${name}<b>${points}</b></div>`)
   .join(
     "",
   )}<p>100점이 상한입니다. 카드사와 앞 6자리·뒤 4자리가 일치할 때만 비교합니다. 점수로 자동 취소하지 않습니다.</p>`,
  );
}
async function rsDetail(id) {
  const seq = ++rsSeq,
    r = await api("reseller/detail", { id, version: d.reseller.version });
  if (!r || seq !== rsSeq || page() !== "reseller") return;
  const title = esc(r.product || r.brand || "상품명 미기재");
  const original = r.sourceUrl;
  show(
    "판정 내역",
    `<section class="rs-detail"><div class="rs-config-row"><b>${title}</b>${rsScore(r)}</div>
 <p>${esc(rsSource[r.source])} · ${fmt(r.row)}행 · ${esc(r.date || "발주일 미기재")} · ${r.qty == null ? "수량 미기재" : fmt(r.qty) + "개"}</p>
 <a class="rs-open link" href="${esc(original)}" target="_blank" rel="noopener noreferrer">원본 시트에서 대조 ${icon("arrow")}</a>
 <h3>판정 근거</h3>${r.reasons.map((x) => chip(x, x === "블랙리스트 일치" ? "red" : "")).join(" ") || "가점 없음"}
 ${r.cluster ? `<p>반경 500m · ${fmt(r.groupSize)}건 ${rsBtn("cluster:" + r.cluster, "같은 군집 보기", "link")}</p>` : ""}
 ${r.related.length ? `<p>일치하는 명단</p>${r.related.map((x) => rsBtn("item:" + x.id, rsSource[x.source] + " " + x.row + "행", "link")).join(" ")}` : ""}
 <p>${r.listed ? rsBtn("release:" + r.id, "블랙리스트 해제") : r.canList && (!r.hit || r.released) ? rsBtn("block:" + r.id, "블랙리스트 등록") : ""}</p>
 ${r.changes.map((x) => `<small>${rsStamp(x.at)} · ${x.block ? "등록" : "해제"}</small>`).join("<br>")}
 <hr><h3>주문 취소</h3>${r.cancel ? `<p>주문 ${esc(r.cancel.order)} · ${esc(r.cancel.state)}</p>${rsBtn("cancel:" + r.id, "취소 요청 검토", "btn")}` : `<p>${r.source !== "orders" ? "주문수집 자료에서만 취소를 검토할 수 있습니다." : "주문번호와 판매처가 일치하는 취소 요청 한 건과 담당자 승인 설정이 필요합니다."}</p><button type="button" class="btn" disabled>취소 잠김</button>`}</section>`,
  );
}
async function rsPrepare(action, id) {
  const result = await api("reseller/prepare", { id, action, version: d.reseller.version });
  if (!result || !modal.open || page() !== "reseller") return;
  const cancel = action === "cancel";
  show(
    rsLabel[action] + " 확인",
    `<form id="rs-confirm"><p>${rsSource[result.source]} · ${result.row}행 · ${esc(result.brand)}<br>${esc(result.product)}</p>
 ${cancel ? `<p>주문 ${esc(result.order)} · 상품주문 ${esc(result.ref)}<br>판매처에서 실제 취소와 환불이 발생할 수 있습니다.</p><label>담당자 승인 코드<input required type="password" name="approval" autocomplete="off"></label>` : `<p>관련 자료 ${fmt(result.affected)}건을 다시 판정합니다. 한양 데스크에만 반영하며 원본 시트와 주문은 변경하지 않습니다.</p>`}
 <label class="rs-ack"><input type="checkbox" required name="ack">대상과 처리 내용을 확인했습니다.</label><button class="primary">${rsLabel[action]}</button></form>`,
  );
  $("#rs-confirm").intent = result.token;
}
async function resellerSubmit(form, body) {
  if (form.id === "rs-search") {
    rsFilter.q = body.q.trim();
    rsFilter.brand = body.brand;
    rsFilter.page = 1;
    return loadReseller();
  }
  if (form.id === "rs-confirm") {
    const token = form.intent;
    form.reset();
    const r = await api("reseller/confirm", { token, ack: body.ack === "on", approval: body.approval });
    if (!r) return;
    modal.close();
    await load();
    notice(r.saved ? "명단 변경을 저장했습니다." : "판매처에서 취소 요청을 접수했습니다.");
  }
}
document.addEventListener("click", async (e) => {
  const b = e.target.closest("[data-rs]");
  if (!b || !d || page() !== "reseller") return;
  const [cmd, ...parts] = b.dataset.rs.split(":"),
    id = parts.join(":");
  b.disabled = true;
  try {
    if (cmd === "rules") return rsRules();
    if (cmd === "refresh") {
      await api("reseller/refresh", {});
      return await load();
    }
    if (cmd === "item") return await rsDetail(id);
    if (["block", "release", "cancel"].includes(cmd)) return await rsPrepare(cmd, id);
    if (cmd === "cluster") {
      modal.close();
      rsFilter = { tab: "clusters", brand: "", q: id, page: 1 };
      return render();
    }
    if (cmd === "tab") {
      rsFilter = { tab: id, brand: "", q: "", page: 1 };
      return render();
    }
    if (cmd === "prev" || cmd === "next") {
      rsFilter.page += cmd === "prev" ? -1 : 1;
      await loadReseller();
      $(".rs-list")?.scrollIntoView();
    }
  } catch (e) {
    error(e);
  } finally {
    b.disabled = false;
  }
});
setInterval(() => {
  if (d?.reseller?.busy && !modal.open && !document.hidden && page() === "reseller") load().catch(error);
}, 5000);
