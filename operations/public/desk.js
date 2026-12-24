"use strict";
let scope = "all";
let stage = 0,
  stockPage = 0,
  stockSort = "priority",
  ascending = true;
let selection = "",
  pane = "queue",
  replySeq = 0,
  previewSeq = 0,
  activePO = null;
const edits = new Map();
const extraPaths = {
  spark: "M11 3c.5 6 2 8 8 9-6 1-7.5 3-8 9-1-6-3-8-9-9 6-1 8-3 9-9Zm8-2v6m-3-3h6",
  truck:
    "M2 6h12v11H8m-5 0H2V6m12 4h4l4 4v3h-2m-5 0h-1M8 18a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Zm12 0a2.5 2.5 0 1 1-5 0 2.5 2.5 0 1 1 5 0Z",
  edit: "M4 16 16 4l4 4L8 20l-5 1zM13 7l4 4",
  send: "m3 4 18 8-18 8 3-8zM6 12h15",
  back: "M20 12H4m7 7-7-7 7-7",
  pause: "M8 5v14m8-14v14",
  down: "M5 9l7 7 7-7",
  download: "M12 3v12m-5-5 5 5 5-5M4 16v5h16v-5",
  sort: "M8 4v16M4 8l4-4 4 4m4 12V4m-4 12 4 4 4-4",
  thread: "M4 4h16v13H9l-5 4zM8 9h8m-8 4h5",
  building: "M3 21h18M5 21V5l11-2v18m0-13h4v13M9 8h3m-3 4h3m-3 4h3",
};
function glyph(k) {
  return `<svg aria-hidden="true" class="ic" viewBox="0 0 24 24"><path d="${extraPaths[k]}"/></svg>`;
}
const action = (text, id, cls = "btn") =>
  `<button type="button" class="${cls}" data-desk="${esc(id)}">${text}</button>`;
const countTag = (n) => `<span class="count">${fmt(n)}</span>`;
const mdDate = (s) => s?.slice(5, 10).replace("-", ".") || "—";
const money = (n) => (n == null ? "미등록" : fmt(n) + "원");
const ticker = (t) => JSON.stringify([t.account || t.channel, t.id]);
function shellHeader(key) {
  const day = new Date(d.today + "T00:00:00Z"),
    stamp =
      day.getUTCMonth() + 1 + "월 " + day.getUTCDate() + "일 " + "일월화수목금토"[day.getUTCDay()] + "요일";
  const sync = d.channelState;
  const info =
    key === "cs"
      ? sync.at
        ? "채널톡 " +
          new Date(sync.at).toLocaleTimeString("ko-KR", {
            hour: "2-digit",
            minute: "2-digit",
            timeZone: "Asia/Seoul",
          })
        : d.tickets
          ? "저장된 문의 기준"
          : "채널 연결 필요"
      : key === "reseller"
        ? "자동 취소 꺼짐"
        : key === "settings"
          ? "관리자 전용"
          : mdDate(d.updatedAt) + " " + d.updatedAt.slice(11) + " 기준";
  const warn =
    key === "cs"
      ? sync.failed
      : !["settings", "reseller"].includes(key) && (d.stale || (!d.legacy && !d.complete));
  const status = key === "cs" ? "조회 실패" : !d.legacy && !d.complete ? "일부만 확인" : "업데이트 지연";
  return `<header class="topline"><div class="pageTitle"><h1>${pages[key]}</h1>${key === "home" ? `<span class="today">${stamp}</span>` : ""}</div>
 <div class="sync">${warn ? `<span class="signal amber" title="최근 조회 시각을 확인하세요">${status}</span>` : ""}<span class="syncstamp">${esc(info)}</span>
 <button class="btn" title="새로고침" aria-label="새로고침" data-act="reload">${icon("refresh")}</button><button class="mobile" aria-label="로그아웃" data-act="logout">${icon("logout")}</button></div></header>`;
}
function sourceName() {
  if (d.stockSource.failed) return "마지막 저장 자료";
  return {
    dashboard: "기존 재고 연동",
    bundled: "기존 재고 파일",
    private: "별도 재고 파일",
    warehouse: "물류사별 재고",
  }[d.stockSource.kind];
}
function stock() {
  const parts = d.rows.filter((r) => r.part).length;
  const scopes = [
    ["all", "전체", d.rows.length],
    ["products", "판매 제품", d.rows.length - parts],
    ["parts", "부자재", parts],
  ];
  const stats = [
    ["전체", d.rows.length],
    ["발주 필요", d.rows.filter((r) => ["발주 필요", "품절"].includes(r.status)).length],
    ["주의", d.rows.filter((r) => r.status === "주의").length],
    ["안전재고 미달", d.rows.filter((r) => r.low).length],
  ];
  return `<section class="stocktop panel">${stats.map(([s, n]) => action(`<span>${s === "전체" ? "전체 품목" : s}</span><b>${n}<small>종</small></b>`, "stat:" + s, "statcell" + (filter === s || (filter === "발주 필요 전체" && s === "발주 필요") ? " on" : ""))).join("")}</section>
 <section class="panel stockpanel"><div class="scopebar"><div class="scopes" role="group" aria-label="품목 구분">${scopes.map(([key, label, n]) => action(label + " " + countTag(n), "scope:" + key, scope === key ? "picked" : "")).join("")}</div>${action((d.stockSource.failed ? "조회 실패 · " : "") + sourceName() + icon("chev"), "sources", d.stockSource.failed ? "feed failed" : "feed")}</div><div class="stocktools"><div class="filters">${["전체", "품절", "발주 필요", "주의", "충분", "판매없음"].map((s) => action(s === "판매없음" ? "판매 없음" : s, "filter:" + s, filter === s ? "selected" : "")).join("")}</div>
 <div class="toolset"><label class="search">${icon("search")}<input id="query" aria-label="상품 검색" placeholder="상품명 또는 코드" value="${esc(query)}"></label></div></div>
 <div class="stocktable" id="stocktable">${stockTable()}</div>
 <div class="stocknote">${icon("clock")}<span>¹ 일평균 출고는 최근 7일 이지어드민 발주량으로 추정합니다. 소진일은 가용재고와 최근 7일 판매량 기준입니다. 발주 초안에는 안전재고, 입고 예정량과 최소 수량도 반영합니다.</span></div></section>`;
}
function stockTable() {
  const visible = d.rows.filter(
    (r) =>
      (scope === "all" || (scope === "parts") === r.part) &&
      (filter === "전체" ||
        filter === r.status ||
        (filter === "발주 필요 전체" && ["품절", "발주 필요"].includes(r.status)) ||
        (filter === "안전재고 미달" && r.low)) &&
      [r.name, r.opt, r.code, supplier(r.supplierId)?.name]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  if (stockSort !== "priority")
    visible.sort((a, b) =>
      a[stockSort] == null
        ? b[stockSort] == null
          ? 0
          : 1
        : b[stockSort] == null
          ? -1
          : (a[stockSort] - b[stockSort]) * (ascending ? 1 : -1),
    );
  const size = 12,
    pages = Math.max(1, Math.ceil(visible.length / size));
  stockPage = Math.min(stockPage, pages - 1);
  const part = visible.slice(stockPage * size, stockPage * size + size);
  const heads = [
    ["상품명"],
    ["상태"],
    ["현재고", "stock"],
    ["주문 접수", "backlog"],
    ["가용재고", "available"],
    ["일평균 출고¹", "sales"],
    ["안전 / 적정"],
    ["품절 예상", "daysLeft"],
    ["권장 발주량", "reorder"],
  ];
  return `<table class="inventory"><thead><tr>${heads.map(([label, key]) => `<th>${key ? action(label + (stockSort === key ? (ascending ? " ↑" : " ↓") : glyph("sort")), "sort:" + key, "sort") : label}</th>`).join("")}</tr></thead><tbody>${part
    .map((r) => {
      const bar = r.days === null ? 0 : Math.min(100, (r.days / (r.weeks * 7 + 21)) * 100);
      const t = tone(r),
        status = r.status === "판매없음" ? "판매 없음" : r.status;
      return `<tr><td>${btn(title(r, r.parts ? undefined : r.code + (r.part ? " · 부자재" : "") + (r.low ? " · 안전재고 미달" : "")), "item:" + r.code, "bare")}</td><td>${chip(status, t)}</td>
 <td data-label="현재고">${fmt(r.stock)}</td><td>${fmt(r.backlog)}</td><td>${fmt(r.available)}</td>
 <td data-label="일평균 출고¹">${r.avg7.toLocaleString("ko-KR", { minimumFractionDigits: 1, maximumFractionDigits: 1 })}</td>
 <td>${fmt(r.safety)} <span class="slash">/</span> ${fmt(r.target)}</td>
 <td class="forecast" title="${r.out || "최근 판매 없음"}"><div class="days ${t}"><b>${r.out && r.status !== "품절" ? "<span>" + mdDate(r.out) + "</span>" : ""}${r.status === "품절" ? "품절" : r.days === null ? "—" : "D-" + r.days}</b><svg viewBox="0 0 100 4" preserveAspectRatio="none"><rect width="100" height="4" rx="2" fill="#EAECF0"/><rect width="${bar}" height="4" rx="2" fill="currentColor"/></svg></div></td>
 <td data-label="권장 발주량">${r.reorder ? btn(fmt(r.reorder) + "개", "item:" + r.code, "link") : "—"}</td></tr>`;
    })
    .join(
      "",
    )}</tbody></table>${part.length ? "" : empty("search", "일치하는 상품이 없습니다", "검색어나 재고 상태를 바꿔 보세요.")}
 <div class="pagination"><span>${visible.length ? stockPage * size + 1 : 0}–${stockPage * size + part.length} / ${visible.length}종</span><div>${Array.from({ length: pages }, (_, i) => action(i + 1, "pg:" + i, i === stockPage ? "current" : "")).join("")}</div></div>`;
}
function po() {
  const inbound = d.inbound || [];
  const groups = [
    d.drafts.filter((g) => !g.queued),
    d.drafts.filter((g) => g.queued),
    inbound.filter((p) => p.received == null || p.received === 0),
    inbound.filter((p) => p.received > 0),
  ];
  const labels = ["초안", "승인 대기", "발주 완료", "입고 대조"];
  const stages = labels
    .map((name, i) =>
      action(
        `<span class="stepno">0${i + 1}</span><b>${name}</b>${countTag(groups[i].length)}${i === 3 ? "" : icon("chev")}`,
        "stage:" + i,
        "step" + (i === stage ? " active" : ""),
      ),
    )
    .join("");
  const list = groups[stage];
  return `<section class="pipeline panel">${stages}</section>
 <div class="sectionTitle"><div><h2>${["자동 발주 초안", "승인·발송 대기", "발주 완료 · 입고 예정", "입고 수량 확인"][stage]}</h2><small>${stage < 2 ? "공급사별 묶음 · 기본 적정재고 " + d.store.settings.weeks + "주" : "확정 발주번호와 물류사별 입고 이력 기준"}</small></div>${go("settings", "공급사 설정")}</div>
 <div class="ordercards">${
   list
     .map((g) => {
       if (stage > 1) {
         const r = row(g.code);
         return `<section class="panel receipt"><div class="heading"><h3>${esc(g.supplier || g.po)}</h3>${chip(g.received === g.qty ? "입고 완료" : g.received > g.qty ? "초과 입고" : g.due < d.today ? "입고 지연" : g.received ? "부분 입고" : "입고 예정", g.received === g.qty ? "green" : g.received > g.qty || g.due < d.today ? "red" : "amber")}</div>
    <small>${esc(g.po)} · ${siteName(g.site)} · ${esc(g.due)}</small><div class="lineitem">${r ? title(r) : esc(g.code)}<b>${g.received == null ? "—" : fmt(g.received)} / ${fmt(g.qty)}개</b></div></section>`;
       }
       const id = d.drafts.indexOf(g),
         s = supplier(g.supplierId),
         lines = g.lines.map(row);
       return action(
         `<div class="supplierline"><i>${glyph("building")}</i><div><h3>${esc(s?.name || "공급사 미등록")}</h3><small>${s ? "납기 요청 " + g.due : "공급사와 단가를 등록하세요"}</small></div>${chip(g.total == null ? "등록 필요" : g.approved ? "승인 완료 · 미발송" : g.queued ? "승인 대기" : "자동 생성", g.total == null || (g.queued && !g.approved) ? "amber" : g.approved ? "green" : "violet")}</div>
   ${lines.map((r) => `<div class="lineitem">${title(r, r.cost ? "단가 " + money(r.cost) : "단가 미등록")}<b>${fmt(r.qty)}개</b></div>`).join("")}
   <div class="totalrow"><small>${lines.length}종 · ${fmt(sum(lines.map((r) => r.qty)))}개</small><strong>${g.total == null ? "금액 미정" : money(g.total)}</strong>${icon("chev")}</div>`,
         "po:" + id,
         "ordercard panel",
       );
     })
     .join("") ||
   `<section class="panel noorders">${empty(stage < 2 ? "po" : "stock", ["발주가 필요한 상품이 없습니다", "승인 대기 중인 발주서가 없습니다", d.inbound ? "입고 예정인 발주가 없습니다" : "발주 내역 연결 필요", d.receiptsLinked ? "입고 대조할 내역이 없습니다" : "입고 내역 연결 필요"][stage], ["적정재고나 안전재고가 부족하면 공급사별 초안이 생성됩니다.", "초안에서 승인 요청을 저장하면 이곳에 표시됩니다.", "실제 발주한 내역만 이곳에 표시됩니다.", "입고 수량을 발주 수량과 대조합니다."][stage])}${stage === 0 ? go("stock", "재고 현황 보기") : action("초안 보기", "stage:0")}</section>`
 }</div>
 <div class="panel dispatch">${icon("lock")}<div><b>바디메디 발주 메일</b><small>네이버 메일 · PDF와 엑셀 첨부 초안</small></div>${chip("발송 잠김")}</div>`;
}
async function openPO(index) {
  const g = d.drafts[index],
    seq = ++previewSeq;
  if (g.total == null) {
    show(
      "발주 정보 확인",
      `<p>상품별로 공급사와 단가를 등록하면 미리보기가 열립니다.</p>${g.lines.map((c) => btn(title(row(c)) + icon("chev"), "item:" + c, "rank")).join("")}`,
    );
    return;
  }
  const p = await api("purchase", { supplierId: g.supplierId });
  if (!p || seq !== previewSeq || page() !== "po") return;
  activePO = p;
  review = { supplierId: g.supplierId, revision: p.revision };
  modal.classList.add("drawer");
  modal.innerHTML = `<div class="drawerhead"><div><small>발주서 미리보기</small><h2>${esc(p.supplier)}</h2></div>${chip(p.approved ? "승인 완료" : p.saved ? "승인 대기" : "초안", p.approved ? "green" : p.saved ? "amber" : "violet")}<button aria-label="닫기" data-act="close">${icon("close")}</button></div>
 <div class="orderfacts"><div><small>납기 요청일</small><b>${p.due}</b></div><div><small>품목 수</small><b>${p.lines.length}종</b></div><div><small>합계</small><b>${money(p.total)}</b></div></div>
 <div class="docbar"><div>${["PDF", "엑셀", "메일"].map((n, i) => action(n, "preview:" + i, i === 0 ? "picked" : "")).join("")}</div><span id="getDoc"></span></div>
 <div id="docview" aria-live="polite"></div>
 <footer><div><b>${p.approved ? "승인 완료 · 미발송" : p.saved ? "승인 대기" : "발주서 초안"}</b><small>${p.saved && !p.canApprove && !p.approved ? "대표 계정에서 승인할 수 있습니다." : "공급사에 자동 발송되지 않습니다."}</small></div>${p.approved ? chip("승인 완료", "green") : p.saved ? (p.canApprove ? action(icon("check") + "승인하기", "approve", "primary") : '<button class="btn" disabled>승인</button>') : action("승인 요청", "poqueue", "primary")}</footer><p role="alert" id="error"></p>`;
  modal.showModal();
  await preview(0);
}
async function preview(i) {
  const seq = ++previewSeq,
    p = activePO,
    ctx = review;
  const target = $("#docview"),
    format = ["pdf", "xlsx", "eml"][i];
  if (!target || !p) return;
  target.innerHTML = '<div class="loading">문서를 불러오는 중입니다.</div>';
  target.scrollTop = 0;
  document
    .querySelectorAll(".docbar button[data-desk]")
    .forEach((b, n) => b.classList.toggle("picked", n === i));
  $("#getDoc").innerHTML =
    i === 2 && !p.to ? "" : btn(glyph("download") + "내려받기", "file:" + format, "link");
  try {
    if (i === 2) {
      target.innerHTML = `<article><small>받는 사람</small><b>${esc(p.to || "공급사 메일 미등록")}</b><h3>${esc(p.subject)}</h3><p class="mailbody">${esc(p.message)}</p><div class="actions">${chip("발주서.pdf")}${chip("발주서.xlsx")}</div></article>`;
    } else if (i === 1) {
      const x = await api("sheet-preview", ctx);
      if (!x || seq !== previewSeq) return;
      target.innerHTML = `<article class="sheet"><h3>발주서 · ${esc(p.supplier)}</h3><small>${p.date} 작성 · ${p.due} 납기 요청</small><table><thead><tr><th>상품명</th><th>수량</th><th>단가</th><th>금액</th></tr></thead><tbody>${x.lines.map((l) => `<tr><td>${esc(l.name)}<small>${esc(l.code)}</small></td><td>${fmt(l.qty)}</td><td>${fmt(l.cost)}</td><td>${fmt(l.amount)}</td></tr>`).join("")}</tbody></table><div class="totalrow">합계<strong>${money(x.total)}</strong></div></article>`;
    } else {
      const response = await fetch("/api/document", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...ctx, format }),
      });
      if (response.status === 401) return login();
      if (!response.ok) throw Error();
      const lib = await import("/pdf.mjs");
      lib.GlobalWorkerOptions.workerSrc = "/pdf.worker.mjs";
      const loading = lib.getDocument({
        data: await response.arrayBuffer(),
        isEvalSupported: false,
        useWasm: false,
      });
      try {
        const pdf = await loading.promise;
        for (let n = 1; n <= pdf.numPages && seq === previewSeq; n++) {
          const pg = await pdf.getPage(n),
            vp = pg.getViewport({ scale: 2 }),
            canvas = document.createElement("canvas");
          canvas.width = vp.width;
          canvas.height = vp.height;
          canvas.setAttribute("aria-label", "발주서 " + n + "페이지");
          await pg.render({ canvasContext: canvas.getContext("2d"), viewport: vp }).promise;
          if (seq !== previewSeq) return;
          if (n === 1) target.replaceChildren();
          target.append(canvas);
        }
      } finally {
        await loading.destroy();
      }
    }
  } catch {
    if (seq === previewSeq)
      target.innerHTML = "<article>미리보기를 불러오지 못했습니다. 발주서를 다시 열어 주세요.</article>";
  }
}
function waitTime(t) {
  const m = Math.floor(
    (Date.now() -
      Date.parse(
        t.at.replace(" ", "T") + (t.at.length === 16 ? ":00" : "") + (t.at.length <= 19 ? "+09:00" : ""),
      )) /
      60000,
  );
  return !Number.isFinite(m)
    ? t.at || "—"
    : m <= 0
      ? "방금"
      : m < 60
        ? m + "분"
        : m < 1440
          ? Math.floor(m / 60) + "시간 " + (m % 60) + "분"
          : Math.floor(m / 1440) + "일";
}
function channelName(t) {
  return t.channel === "스마트스토어" ? "스스" : t.channel;
}
function selectedTicket() {
  return d.tickets?.find((t) => ticker(t) === selection);
}
function cs() {
  const all = d.tickets || [],
    claims = marketMode === "claims",
    tabs = claims ? ["전체", "취소", "반품", "교환", "환불"] : ["전체", "채널톡", "판매처", "보류"];
  const items = all.filter(
    (t) =>
      (t.type === "claim") === claims &&
      (claims
          ? inboxFilter === "전체" || inboxFilter === t.kind || (inboxFilter === "환불" && t.refund)
        : inboxFilter === "전체" ||
          (inboxFilter === "보류"
            ? t.held
            : inboxFilter === "채널톡"
              ? t.account === "channel"
              : t.account !== "channel")),
  );
  const t = items.find((x) => ticker(x) === selection) || items[0];
  selection = t ? ticker(t) : "";
  review = null;
  const channel = d.connections.accounts.find((a) => a.id === "channel");
  const messages = t?.messages?.length ? t.messages : t ? [t] : [];
  const source = t && d.connections.accounts.find((a) => a.id === t.account);
  return (
    marketBar() +
    `<div class="switcher">${[claims ? "요청 목록" : "문의 목록", claims ? "요청 내용" : "대화", "주문 정보"].map((n, i) => action(n, "pane:" + ["queue", "chat", "info"][i], ["queue", "chat", "info"][i] === pane ? "picked" : "")).join("")}</div>
 <section class="desk panel" data-pane="${pane}">
 <div class="queue"><div class="paneTitle"><h2>${claims ? "요청 목록" : "문의 목록"} ${(claims ? d.market.accounts.some((a) => a.full || a.partial) : d.tickets) || items.length ? countTag(items.length) : ""}</h2>${!claims && channel.configured && d.connections.unlocked ? btn(icon("refresh") + "가져오기", "sync", "link") : go("settings", "연동 설정")}</div>
 <div class="tabs">${tabs.map((n) => action(n, "inbox:" + n, n === inboxFilter ? "picked" : "")).join("")}</div>
 <div class="tickets">${items.map((x) => action(`<div class="qmeta">${chip(channelName(x), x.account === "channel" ? "violet" : "")}<b>${esc(x.type === "claim" ? x.state : x.kind)}</b>${x.state === "답변 완료" ? chip("완료", "green") : x.held ? chip("보류", "amber") : x.queued ? chip("승인 대기", "green") : x.priority === "urgent" ? chip("긴급", "red") : ""}<time data-wait="${all.indexOf(x)}">${esc(waitTime(x))}</time></div><span class="excerpt">${esc((x.market ? (d.market.accounts.find((a) => a.id === x.account)?.name || "") + " · " : "") + x.text)}</span>`, "ticket:" + all.indexOf(x), "ticket" + (x === t ? " chosen" : ""))).join("") || (claims ? empty("cs", d.market.accounts.some((a) => a.full || a.partial) ? "표시할 요청이 없습니다" : "판매처 연결 필요", "상단 연결 현황에서 판매처별 조회 상태를 확인하세요.") : empty("cs", d.tickets ? "표시할 문의가 없습니다" : "문의 채널 연결 필요", d.tickets ? "다른 분류를 선택해 보세요." : "채널톡과 판매처 Q&A를 연결하세요."))}</div>
 ${action(glyph("thread") + "채널톡 상담 메뉴" + icon("chev"), "flowmodal", "flowlink")}</div>
 <div class="chat"><div class="paneTitle"><h2>${t ? esc(t.type === "claim" ? t.state : t.kind + " 문의") : "대화"}</h2>${t ? chip(source?.vendor || source?.name || t.channel, "violet") : ""}</div>
 <div class="timeline">${t ? `<div class="dateline">${esc(t.at.slice(0, 10).replaceAll("-", ". "))}</div>${messages.map((m) => `<div class="turn ${m.role === "manager" ? "mine" : ""}"><small>${m.role === "manager" ? "상담사" : "고객"} · ${esc(m.at.slice(11, 16))}</small><div>${esc(m.text)}</div></div>`).join("")}` : empty("cs", "선택한 대화가 없습니다", "문의 목록에서 대화를 선택하세요.")}</div>
 <div id="compose">${composer()}</div></div>
 <div class="info"><div class="paneTitle"><h2>주문 정보</h2>${action(icon("search") + "조회", "searchOrder", "link")}</div><div id="orderinfo">${orderInfo(t)}</div>
 <section class="past"><h3>과거 문의 ${countTag(t?.history?.length || 0)}</h3>${t?.history?.map((m) => `<div><small>${esc(m.at.slice(0, 10))} · ${esc(m.kind)}</small><p>${esc(m.text)}</p></div>`).join("") || "<p>연결된 이전 문의가 없습니다.</p>"}</section></div></section>`
  );
}
function orderInfo(t, r) {
  const o = r?.order;
  const fields = [
    ["주문번호", t?.order],
    ["상품", o?.product],
    ["물류사", o?.site === "herelogis" ? "herelogis" : o?.site],
    ["택배사", o?.carrier],
    ["송장번호", o?.tracking],
  ];
  return `<div class="shipment">${glyph("truck")}<b>이지어드민</b>${chip(o?.state || (r?.matchCount > 1 ? "주문 확인 필요" : r ? "주문 없음" : "조회 전"), o?.state ? "green" : "")}</div><dl>${fields.map(([k, v]) => `<div><dt>${k}</dt><dd>${esc(v || "—")}</dd></div>`).join("")}</dl>`;
}
function composer(t, r) {
  if (t?.market && t.state === "답변 완료")
    return '<div class="market-tools"><small>답변 완료 · 중복 발송 방지</small></div>';
  if (t?.type === "claim") return marketTools(t);
  return `<div class="draft"><div class="drafttitle">${glyph("spark")}<b>AI 답변 초안</b><span id="queued">${r?.saved ? "승인 대기" : r?.review ? "승인 필요" : ""}</span>${r?.canAI ? action("생성", "gen", "link") : ""}</div>
 <textarea id="message" aria-label="답변 초안" maxlength="4000" ${r ? "readonly" : "disabled"} placeholder="${r ? "수정을 눌러 답변을 작성하세요." : "문의를 선택하면 초안이 표시됩니다."}">${esc(r ? (edits.get(r.revision) ?? r.saved?.message ?? r.message) : "")}</textarea>
 <div class="replybar">${r ? action(glyph("edit") + "수정", "draftedit", "edit") + action(t.held ? "보류 해제" : "보류", "hold", "edit") + action("승인 요청", "review", "primary") : ""}${t?.market ? "" : `<button disabled class="btn" title="발송 잠김">${glyph("send")}바로 발송</button>`}</div></div>
 <small class="safety">${icon("lock")} ${r?.canAI ? "AI 생성 가능" : "기본 답변 사용"} · ${t?.market ? "자동 발송 안 함" : "발송 잠김"}</small>`;
}
async function hydrateReply() {
  const t = selectedTicket(),
    seq = ++replySeq;
  if (!t) return;
  const key = { id: t.id, account: t.account, channel: t.channel },
    r = await api("reply", key);
  if (!r || seq !== replySeq || page() !== "cs") return;
  review = { ...key, revision: r.revision };
  $("#compose").innerHTML =
    composer(t, r) + (t.type === "claim" || t.state === "답변 완료" ? "" : marketTools(t));
  $("#orderinfo").innerHTML = orderInfo(t, r);
  $(".timeline").scrollTop = $(".timeline").scrollHeight;
}
document.addEventListener("click", async (e) => {
  const button = e.target.closest("[data-desk]");
  if (!button || !d) return;
  const [cmd, v] = button.dataset.desk.split(":"),
    ctx = review;
  try {
    switch (cmd) {
      case "marketMode":
        marketMode = v;
        inboxFilter = "전체";
        selection = "";
        pane = "queue";
        return render();
      case "marketSync":
        button.disabled = true;
        if (await api("market/sync", {})) {
          await load();
          notice(
            d.market.accounts.some((a) => a.at)
              ? "판매처 수집 상태를 확인했습니다."
              : "먼저 판매처 인증 정보를 등록해 주세요.",
          );
        }
        return;
      case "marketDo":
        return marketDialog(v);
      case "scope":
        scope = v;
        filter = "전체";
        stockPage = 0;
        return render();
      case "stat":
        filter = v === "발주 필요" ? "발주 필요 전체" : v;
        scope = "all";
        stockPage = 0;
        query = "";
        return render();
      case "filter":
        filter = v;
        stockPage = 0;
        return render();
      case "pg":
        stockPage = +v;
        $("#stocktable").innerHTML = stockTable();
        return $(".stockpanel").scrollIntoView({ block: "nearest" });
      case "sort":
        ascending = stockSort === v ? !ascending : true;
        stockSort = v;
        stockPage = 0;
        return render();
      case "sources":
        return show("재고 조회 현황", sources());
      case "stage":
        stage = +v;
        return render();
      case "po":
        return await openPO(+v);
      case "preview":
        return await preview(+v);
      case "poqueue":
      case "approve": {
        button.disabled = true;
        const r = await api(cmd === "poqueue" ? "purchase-review" : "purchase-approve", ctx);
        if (!r || ctx !== review || !modal.open) return;
        stage = 1;
        await load();
        if (!d || !modal.open || ctx !== review) return;
        const index = d.drafts.findIndex((g) => g.supplierId === ctx.supplierId);
        if (index < 0) return modal.close();
        return await openPO(index);
      }
      case "pane":
        pane = v;
        $(".desk").dataset.pane = v;
        document
          .querySelectorAll(".switcher button")
          .forEach((b) => b.classList.toggle("picked", b === button));
        if (v === "chat") $(".timeline").scrollTop = $(".timeline").scrollHeight;
        return;
      case "ticket":
        selection = ticker(d.tickets[+v]);
        pane = "chat";
        {
          const scroll = $(".tickets").scrollTop;
          render();
          $(".tickets").scrollTop = scroll;
          return;
        }
      case "inbox":
        inboxFilter = v;
        return render();
      case "flowmodal":
        return show("채널톡 상담 메뉴", flowPreview());
      case "searchOrder":
        return show(
          "주문 · 송장 조회",
          `<form id="order" class="line"><input name="order" aria-label="주문번호" placeholder="주문번호 전체 입력" required ${d.ordersLinked ? "" : "disabled"}><button class="primary" ${d.ordersLinked ? "" : "disabled"}>조회</button></form><div id="result">${d.ordersLinked ? "" : "<p>주문 내역을 먼저 연결하세요.</p>"}</div>`,
        );
      case "draftedit":
        $("#message").readOnly = false;
        $("#message").focus();
        return;
      case "gen": {
        button.disabled = true;
        const before = $("#message").value,
          r = await api("ai", ctx);
        if (r && ctx === review && $("#message").value === before) {
          $("#message").value = r.message;
          $("#message").dispatchEvent(new Event("input", { bubbles: true }));
          $("#queued").textContent = "AI 생성됨";
        }
        return;
      }
      case "review":
      case "hold": {
        const held = !selectedTicket().held,
          message = $("#message").value.trim();
        if (cmd === "review" && !message) return notice("답변을 먼저 작성해 주세요.");
        button.disabled = true;
        const r = await api(cmd, cmd === "hold" ? { ...ctx, held } : { ...ctx, message });
        if (!r || ctx !== review) return;
        if (cmd === "review" && $("#message").value.trim() === message) edits.delete(ctx.revision);
        await load();
        notice(
          cmd === "review"
            ? "승인을 요청했습니다. 고객에게는 발송되지 않았습니다."
            : held
              ? "문의를 보류했습니다."
              : "보류를 해제했습니다.",
        );
        return;
      }
    }
  } catch (err) {
    error(err);
  } finally {
    button.disabled = false;
  }
});

setInterval(() => {
  if (page() !== "cs" || !d?.tickets) return;
  for (const el of document.querySelectorAll("[data-wait]")) {
    const t = d.tickets[Number(el.dataset.wait)];
    if (t) el.textContent = waitTime(t);
  }
}, 60000);
