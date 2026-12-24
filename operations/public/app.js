"use strict";
const $ = (s) => document.querySelector(s);
const root = $("#root"),
  modal = $("#modal");
const fmt = (n) => Number(n).toLocaleString("ko-KR");
const esc = (v) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c],
  );
const icons = {
  reseller: "M12 22S4 19 4 12V5l8-3 8 3v7c0 7-8 10-8 10ZM8.5 12l2.25 2.25L15.5 9.5",
  home: "M3 11 12 3l9 8v9H15v-6H9v6H3Z",
  cs: "M5 4h14l3 10v6H2v-6ZM2 14h6l2 3h4l2-3h6",
  po: "M7 5H4v16h16V5h-3M8 3h8v4H8zM8 12h8m-8 4h5",
  stock: "M3 7l9-5 9 5v10l-9 5-9-5ZM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5",
  settings: "M3 7h4m4 0h10M3 17h10m4 0h4M7 4h4v6H7zm6 10h4v6h-4z",
  arrow: "M5 12h14m-6-6 6 6-6 6",
  chev: "m9 6 6 6-6 6",
  close: "m6 6 12 12M6 18 18 6",
  alert: "m12 3 10 18H2ZM12 10v4m0 3v.2",
  trend: "M3 17 9 11l4 4 8-10m-6 0h6v6",
  refresh: "M20 11a8 8 0 1 0-2 7M20 4v7h-7",
  logout: "M10 3H4v18h6m-1-9h12m-5-5 5 5-5 5",
  clock: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l3 2",
  check: "m5 12 4 4L19 6",
  search: "M17 10.5a6.5 6.5 0 1 1-13 0 6.5 6.5 0 0 1 13 0M15 15l6 6",
  lock: "M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3M12 14v3",
  plus: "M5 12h14M12 5v14",
};
const icon = (k) => `<svg class="ic" aria-hidden="true" viewBox="0 0 24 24"><path d="${icons[k]}"/></svg>`;
const brand = `<div class="brand"><i><svg viewBox="0 0 32 32"><path fill="currentColor" d="M5 6h6v8l10-5V6h6v20h-6V15l-10 5v6H5z"/></svg></i>한양리테일</div>`;
const pages = {
  home: "오늘 할 일",
  cs: "CS 인박스",
  po: "발주 관리",
  stock: "재고 현황",
  settings: "연동·설정",
  reseller: "리셀러 관리",
};
const kinds = ["배송", "송장", "파손", "교환", "반품", "섭취법", "결제", "환불", "클레임", "기타"];
const channels = ["채널톡", "카페24", "스마트스토어", "쿠팡"];
let d,
  filter = "전체",
  query = "",
  timer;
const page = () => (Object.hasOwn(pages, location.hash.slice(1)) ? location.hash.slice(1) : "home");
const chip = (s, t = "") => `<span class="chip ${t}">${esc(s)}</span>`;
const tone = (r) =>
  r.low || ["품절", "발주 필요"].includes(r.status)
    ? "red"
    : r.status === "주의"
      ? "amber"
      : r.status === "충분"
        ? "green"
        : "";
const row = (code) => d.rows.find((r) => r.code === code);
const supplier = (id) => d.store.suppliers.find((s) => s.id === id);
const btn = (text, action, cls = "btn") =>
  `<button class="${cls}" data-act="${esc(action)}">${text}</button>`;
const go = (p, text) => `<a class="link" href="#${p}">${text} ${icon("arrow")}</a>`;
const photo = (r) =>
  r.photo
    ? `<img class="photo" loading="lazy" src="/photo/${esc(r.code)}" alt="">`
    : `<span class="photo">${esc(r.name[0])}</span>`;
const title = (r, sub) =>
  `<div class="product">${photo(r)}<div><b>${esc(r.name)}</b><small>${esc(sub ?? (r.parts?.map((x) => siteName(x.site) + " " + x.localCode).join(" · ") || r.code))}</small></div></div>`;
const empty = (i, h, s) => `<div class="empty"><i>${icon(i)}</i><h3>${h}</h3><p>${s}</p></div>`;
function notice(s) {
  clearTimeout(timer);
  $("#notice").textContent = s;
  $("#notice").hidden = false;
  timer = setTimeout(() => ($("#notice").hidden = true), 3600);
}
async function api(path, body) {
  const res = await fetch(
    "/api/" + path,
    body
      ? { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }
      : {},
  );
  if (res.status === 401) {
    login();
    if (path === "login") throw Error("관리자 계정과 비밀번호를 확인해 주세요.");
    return null;
  }
  if (!res.ok && path.startsWith("reseller/"))
    throw Error(
      {
        400: "입력값을 확인해 주세요.",
        403: "승인 코드를 확인해 주세요.",
        409: "상태가 바뀌었거나 처리할 수 없는 건입니다. 다시 조회해 주세요.",
        502: "취소 결과 미확인 · 판매처에서 먼저 확인하세요.",
        503: "판매처 조회 실패로 처리하지 않았습니다.",
      }[res.status] || "리셀러 자료를 불러오지 못했습니다.",
    );
  if (!res.ok && path.startsWith("market/"))
    throw Error(
      {
        400: "입력 내용과 사유를 확인해 주세요.",
        403: "승인 권한과 처리 설정을 확인해 주세요.",
        409: "상태가 바뀌었거나 이미 처리 중입니다. 다시 조회해 주세요.",
        502: "처리 결과가 불확실합니다. 중복 처리 방지를 위해 판매처에서 확인하세요.",
        503: "판매처 상태 확인 실패로 실행하지 않았습니다.",
      }[res.status] || "판매처 조회에 실패했습니다.",
    );
  if (!res.ok)
    throw Error(
      {
        400: "입력값을 확인해 주세요.",
        403: "접속 주소를 확인해 주세요.",
        422: "현재 비밀번호가 맞지 않습니다. 다시 입력해 주세요.",
        409: "설정이 변경되었습니다. 새로고침 후 다시 시도해 주세요.",
        502: "채널톡 조회에 실패했습니다. 계정과 권한을 확인하세요.",
        429: "로그인 시도가 많습니다. 1분 뒤 다시 시도해 주세요.",
      }[res.status] || "데이터를 불러오지 못했습니다. 연결 및 원본을 확인해 주세요.",
    );
  return res.json();
}
function login() {
  loginGroup = "카페24";
  resetReseller();
  marketMode = "questions";
  edits.clear();
  selection = "";
  review = null;
  ++replySeq;
  d = null;
  modal.close();
  modal.innerHTML = "";
  root.innerHTML = `<main class="login"><form id="login" class="panel">${brand}<h1>운영 센터 로그인</h1><p>CS · 발주 · 재고 통합 관리</p><label>관리자 계정<input name="user" autocomplete="username" required></label><label>비밀번호<input type="password" autocomplete="current-password" name="password" minlength="4" required></label><button class="primary">로그인 ${icon("arrow")}</button></form></main>`;
}
let lastLoaded = 0;
async function load() {
  const data = await api("dashboard");
  if (!data) return;
  lastLoaded = Date.now();
  d = data;
  render();
}
function render() {
  if (!d) return;
  const key = page();
  document.title = pages[key] + " · 한양리테일";
  root.innerHTML = `<aside>${brand}<nav>${Object.entries(pages)
    .map(
      ([k, v]) => `<a href="#${k}" ${key === k ? 'aria-current="page"' : ""}>${icon(k)}<span>${v}</span></a>`,
    )
    .join("")}</nav>
    <div class="user"><i>관</i><div><b>${esc(d.user)}</b><small>운영 센터</small></div><button aria-label="로그아웃" data-act="logout">${icon("logout")}</button></div></aside>
    <main class="main view-${key}">${shellHeader(key)}${{ home, stock, po, cs, reseller, settings }[key]()}</main>`;
  if (key === "reseller") loadReseller().catch(error);
  if (key === "cs") hydrateReply().catch(error);
}
function ring(r) {
  const pct = r.days === null ? 0 : Math.min(100, (r.days / (r.weeks * 7 + 21)) * 100);
  return `<div class="ring ${tone(r)}" title="소진까지 남은 일수 / 주의 기준 일수"><svg viewBox="0 0 56 56"><circle cx="28" cy="28" r="25"/><circle cx="28" cy="28" r="25" pathLength="100" stroke-dasharray="${pct} 100"/></svg><b>${r.status === "품절" ? "품절" : r.days === null ? "—" : "D-" + r.days}</b></div>`;
}
const sum = (a) => a.reduce((x, y) => x + y, 0);
function chart() {
  if (!d.aligned)
    return `<section class="panel">${empty("clock", "판매량 확인 대기", "재고 기준일을 확인해 주세요.")}</section>`;
  const prev = d.daily.slice(0, 7),
    now = d.daily.slice(7);
  const max = Math.max(1, ...d.daily),
    width = 420,
    height = 155;
  const diff = sum(prev) ? ((sum(now) / sum(prev) - 1) * 100).toFixed(1) : null;
  return `<section class="panel chart"><div class="heading"><h2>판매 추이</h2><div class="legend"><span>직전 7일</span><span>최근 7일</span></div></div>
  <div class="chart-stat"><strong>${fmt(sum(now))}</strong> 개 ${diff === null ? "" : chip((diff > 0 ? "+" : "") + diff + "%", diff < 0 ? "red" : "green")}</div>
  <svg role="img" aria-label="직전 7일과 최근 7일의 일별 판매 수량 비교" viewBox="0 0 420 190">
  ${[0, 1, 2, 3].map((i) => `<path d="M0 ${height - i * 48}H420" stroke="#ebeaf0" stroke-dasharray="4 4"/>`).join("")}
  ${now
    .map((n, i) => {
      const date = new Date(Date.parse(d.updatedAt.slice(0, 10)) - (6 - i) * 86400000);
      const label = date.getUTCMonth() + 1 + "/" + date.getUTCDate();
      return `<g><title>${label} · ${n}개 / 7일 전 ${prev[i]}개</title>${[prev[i], n]
        .map((v, j) => {
          const h = v ? Math.max(2, (140 * v) / max) : 0;
          return `<rect x="${(i * width) / 7 + 13 + j * 18}" y="${height - h}" width="15" height="${h}" rx="4" fill="${j ? "#6453e9" : "#dedafa"}"/>`;
        })
        .join(
          "",
        )}<text x="${i * 60 + 30}" y="180" text-anchor="middle" font-size="12" fill="#767682">${label}</text></g>`;
    })
    .join("")}</svg></section>`;
}
function home() {
  const active = d.rows.filter((r) => r.sales > 0),
    urgent = d.rows.filter((r) => r.qty > 0 || r.low),
    watch = d.rows.filter((r) => r.status === "주의");
  const cards = [
    ["stock", "전체 품목", d.rows.length, "종", "최근 7일 판매 " + active.length + "종", "violet"],
    [
      "po",
      "발주 권장",
      d.rows.filter((r) => r.qty).length,
      "종",
      "안전재고 미달 " + d.rows.filter((r) => r.low).length + "종",
      "red",
    ],
    ["alert", "재고 주의", watch.length, "종", "적정재고 + 3주 이내", "amber"],
    [
      "cs",
      "CS 인박스",
      d.tickets?.length ?? "—",
      d.tickets ? "건" : "",
      d.tickets ? "문의 · 클레임" : "문의 채널 연결 필요",
      "green",
    ],
  ];
  const unassigned = active.filter((r) => !r.supplierId).length;
  const tasks = [
    ...(urgent.length
      ? [["po", "발주 수량 검토", urgent.length + "종 · 안전재고와 부족 수량 확인", "긴급", "red"]]
      : []),
    ...(watch.length
      ? [["stock", "재고 주의 상품 확인", watch.map((r) => r.name).join(", "), "주의", "amber"]]
      : []),
    ...(unassigned
      ? [
          [
            "settings",
            "공급사 등록",
            "최근 판매 상품 " + unassigned + "종에 공급사 미등록",
            "등록 필요",
            "violet",
          ],
        ]
      : []),
    [
      "cs",
      d.tickets ? "문의 검토" : "문의 채널 연결",
      d.tickets ? d.tickets.length + "건" : channels.join(" · "),
      d.tickets ? "조회 완료" : "연결 필요",
      d.tickets ? "green" : "",
    ],
  ];
  return `<div class="metrics">${cards.map(([i, h, n, u, s, t]) => `<a href="#${i === "alert" ? "stock" : i}" class="panel metric" ${i === "alert" ? 'data-watch="1"' : ""}><div><i class="${t}">${icon(i)}</i>${h}</div><strong>${n}</strong> ${u}<small>${s}</small></a>`).join("")}</div>
  <div class="columns"><section class="panel"><div class="heading"><h2>소진 임박 순</h2>${go("stock", "전체 보기")}</div>
    ${
      d.rows
        .filter((r) => r.days !== null)
        .sort((a, b) => a.days - b.days)
        .slice(0, 3)
        .map((r) =>
          btn(
            `${title(r, "가용 " + fmt(r.available) + "개 · 7일 판매 " + fmt(r.sales) + "개")}${chip(r.status, tone(r))}${ring(r)}`,
            "item:" + r.code,
            "rank",
          ),
        )
        .join("") || empty("stock", "예상 소진일 없음", "판매 이력이 필요합니다.")
    }</section>${chart()}</div>
  <section class="panel"><div class="heading"><h2>확인할 일 <em>${tasks.length}</em></h2></div>${tasks.map(([p, h, s, l, t]) => `<a href="#${p}" class="task" ${p === "stock" ? 'data-watch="1"' : ""}><i class="${t}">${icon(p)}</i><b>${h}</b><span>${esc(s)}</span>${chip(l, t)}${icon("chev")}</a>`).join("")}</section>`;
}
const input = (label, key, value = "", type = "text", attrs = "") =>
  `<label>${label}<input type="${type}" name="${key}" value="${esc(value)}" ${attrs}></label>`;
const number = (label, key, val, max = 1e9, min = 1, required = false) =>
  input(label, key, val, "number", `min="${min}" max="${max}" ${required ? "required" : ""}`);
const saveButton = '<button class="primary">저장</button>';
// Public-facing copy is separate from saved reply policies and never sent automatically.
const customerNotices = {
  footer: {
    label: "자사몰 푸터",
    text: "더 빠르고 정확한 답변을 위해 채팅과 게시판으로 상담합니다. 쇼핑몰의 채팅 버튼을 누르거나 문의 게시판에 글을 남겨 주세요.",
  },
  chat: {
    label: "채널톡",
    text: "안녕하세요! 무엇을 도와드릴까요? 배송 조회, 교환·반품·파손 사진, 섭취법 중 원하는 항목을 눌러 주세요. 다른 문의는 여기에 바로 남겨 주세요.",
  },
  qa: {
    label: "판매처 Q&A",
    text: "상품명과 궁금한 내용을 함께 남겨 주시면 확인 후 답변드리겠습니다. 공개 글에는 주문번호나 연락처를 적지 말아 주세요.",
  },
  ars: {
    label: "ARS",
    text: "안녕하세요. 한양리테일 고객센터입니다. 더 빠르고 정확한 답변을 위해 채팅과 게시판으로 상담하고 있습니다. 쇼핑몰의 채팅 버튼을 누르시거나 구매하신 곳의 문의 게시판에 글을 남겨 주세요. 감사합니다.",
  },
};
let currentTemplate = "footer";
const selectionTip = "문구를 선택한 뒤 Ctrl+C 또는 기기의 복사 메뉴를 이용하세요.";
function noticeTemplates() {
  const active = customerNotices[currentTemplate];
  return `<section class="panel notice-library" aria-labelledby="template-heading">
 <div class="heading"><h2 id="template-heading">고객용 CS 문구 · 공지 템플릿</h2>${chip("안내문 4종", "violet")}</div>
 <div class="notice-types" role="group" aria-label="사용할 곳">${Object.entries(customerNotices)
   .map(
     ([id, item]) =>
       `<button type="button" data-act="template:${id}" aria-controls="template-text" aria-pressed="${id === currentTemplate}">${esc(item.label)}</button>`,
   )
   .join("")}</div>
 <textarea id="template-text" readonly rows="5" aria-label="${esc(active.label)} 안내문" aria-describedby="template-help">${esc(active.text)}</textarea>
 <div class="notice-actions"><small id="template-help" role="status">${selectionTip}</small>${btn("문구 전체 선택", "selectText", "btn")}</div>
 </section>`;
}

function accountForm() {
  show(
    "관리자 계정 · 비밀번호 변경",
    `
    <form id="admin-account">
      <label>관리자 계정<input name="username" required autocomplete="username" maxlength="80" value="${esc(d.user)}"></label>
      <label>현재 비밀번호<input type="password" name="currentPassword" autocomplete="current-password" required></label>
      <label>새 비밀번호<input type="password" name="newPassword" autocomplete="new-password" minlength="4" maxlength="512" placeholder="4자 이상 · 16자 이상 권장" aria-describedby="password-hint"></label>
      <label>새 비밀번호 확인<input type="password" name="confirmPassword" autocomplete="new-password" minlength="4" maxlength="512" placeholder="새 비밀번호를 한 번 더 입력하세요"></label>
      <p id="password-hint">계정명만 바꾸려면 새 비밀번호 두 칸을 비워 두세요. 저장하면 모든 기기에서 로그아웃됩니다.</p>
      <button class="primary">저장하고 다시 로그인</button>
    </form>`,
  );
}
function settings() {
  const { settings: s, suppliers } = d.store;
  return (
    `<section class="panel admin-card"><i>${icon("lock")}</i>
      <div><h2>관리자 계정 · 비밀번호 변경</h2><p>현재 계정 <b>${esc(d.user)}</b></p></div>
      ${btn("변경", "admin-account")}</section>` +
    loginDirectory() +
    resellerSettings() +
    noticeTemplates() +
    directory() +
    `<div class="columns"><section class="panel"><div class="heading"><h2>기본 발주 기준</h2></div><form id="settings">
    ${number("적정재고 (주)", "weeks", s.weeks, 52, 1, true)}${number("입고 소요일 (일)", "lead", s.lead, 365, 1, true)}
    <p>상품별 기준이 우선입니다. 저장하면 발주 초안이 다시 계산됩니다.</p>${saveButton}</form></section>
  <section class="panel"><div class="heading"><h2>공급사 <em>${suppliers.length}</em></h2>${btn(icon("plus") + "공급사 등록", "supplier:", "primary")}</div>
  ${suppliers.map((s) => btn(`<b>${esc(s.name)}</b><span>입고 소요일 ${s.lead || d.store.settings.lead}일 · 최소 발주 ${s.moq || 1}개</span>${icon("chev")}`, "supplier:" + s.id, "task")).join("") || "<p>등록된 공급사가 없습니다. 등록 후 상품 상세에서 공급사와 단가를 연결하세요.</p>"}${go("stock", "상품별 연결")}</section></div>
  <section class="panel"><div class="heading"><h2>문의별 기본 답변</h2></div><div class="filters">${kinds.map((k) => btn(k + (d.store.policies[k] ? " ✓" : ""), "policy:" + k, "btn")).join("")}</div></section>`
  );
}
function show(h, content) {
  modal.classList.remove("drawer");
  ++previewSeq;
  modal.innerHTML = `<div class="heading"><h2>${h}</h2><button data-act="close" aria-label="닫기">${icon("close")}</button></div>${content}<p role="alert" id="error"></p>`;
  modal.showModal();
  modal.scrollTop = 0;
}
function product(code) {
  const r = row(code),
    c = d.store.products[code] || {},
    a = d.ingredients[code];
  const list = (items) =>
    items
      ?.map(
        (x) =>
          `<li>${esc(x.n)} ${esc(x.amt)} ${x.pct != null ? "(" + esc(x.pct) + "%)" : ""}${x.sub ? "<ul>" + list(x.sub) + "</ul>" : ""}</li>`,
      )
      .join("") || "";
  show(
    "상품 상세",
    `<div class="rank">${title(r, [code, r.opt].filter(Boolean).join(" · "))}${ring(r)}</div>
    ${r.parts?.map((x) => `<p>${siteName(x.site)} · ${esc(x.localCode)} · 정상 ${fmt(x.stock)}개 / 접수 ${fmt(x.backlog)}개 · ${esc(x.at)}</p>`).join("") || ""}<p>${r.part ? "부자재" : "판매 제품"} · 가용 ${fmt(r.available)}개 · 적정 ${fmt(r.target)}개 · 안전 ${fmt(r.safety)}개</p>
    <p>최근 7일 ${fmt(r.sales)}개 · 직전 7일 ${fmt(r.prev7)}개 · 권장 발주 ${fmt(r.reorder)}개</p>
    ${r.qty !== r.reorder ? "<p>발주 초안 " + fmt(r.qty) + "개 · 안전재고, 입고 예정량과 최소 발주 수량을 반영했습니다.</p>" : ""}
    <p>소진 예상 ${r.status === "품절" ? "품절" : (r.out ?? "예측 어려움")}${r.orderBy == null ? "" : r.orderBy <= 0 ? " · 즉시 발주" : " · " + fmt(r.orderBy) + "일 안에 발주"} · 재고 기준 ${esc(r.asOf || d.updatedAt)}</p>
    <details><summary>원료 · 전성분</summary><p>${esc([a?.type, a?.spec, a?.basis].filter(Boolean).join(" · "))}</p><p>${esc(a?.label)}</p><ul>${list(a?.ingredients)}</ul><p>${esc(a?.note || (!a?.label && !a?.ingredients ? "등록된 성분 정보가 없습니다." : ""))}</p>
      ${(a?.sources || []).map((s) => (/^https:\/\//.test(s.url) ? `<a class="source" target="_blank" rel="noreferrer" href="${esc(s.url)}">${esc(s.title)} ↗</a>` : "")).join("")}</details>
    <form id="product"><input type="hidden" name="code" value="${esc(code)}"><label>공급사<select name="supplierId"><option value="">미지정</option>${d.store.suppliers.map((s) => `<option value="${esc(s.id)}" ${r.supplierId === s.id ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select></label>
    <div class="grid">${number("단가 (원)", "cost", r.cost)}${number("최소 발주 수량 (개)", "moq", c.moq, 1e8)}${number("적정재고 (주)", "weeks", c.weeks, 52)}${number("안전재고 (개)", "safety", c.safety, 1e9, 0)}</div><p>빈칸은 기본 기준을 적용합니다. 단가를 모두 입력하면 발주 합계가 표시됩니다.</p>${saveButton}</form>`,
  );
}
function supplierForm(id) {
  const s = supplier(id) || {};
  show(
    id ? "공급사 수정" : "공급사 등록",
    `<form id="supplier"><input name="id" type="hidden" value="${esc(id)}">${input("공급사명", "name", s.name, "text", 'required maxlength="100"')}${input("전화번호", "phone", s.phone, "tel")}${input("이메일", "email", s.email, "email")}<div class="grid">${number("입고 소요일 (일)", "lead", s.lead || d.store.settings.lead, 365, 1, true)}${number("최소 발주 수량 (개)", "moq", s.moq || 1, 1e8, 1, true)}</div>${saveButton}</form>`,
  );
}
function error(e) {
  if (modal.open) $("#error").textContent = e.message;
  else notice(e.message);
}
document.addEventListener("click", async (e) => {
  const a = e.target.closest('a[href^="#"]');
  if (a) {
    stockPage = 0;
    scope = "all";
    pane = "queue";
    filter = a.dataset.watch ? "주의" : "전체";
    query = "";
    if (a.hash === location.hash) render();
    return;
  }
  const action = e.target.closest("[data-act]")?.dataset.act;
  if (!action) return;
  const [key, v] = action.split(":");
  try {
    if (key === "cs-status") return show("판매처 연결 현황", marketPanel());
    if (key === "admin-account") return accountForm();
    if (key === "logout") {
      login();
      await api("logout", {});
    }
    if (key === "reload") {
      if (page() === "stock" && !(await api("stock/refresh", {}))) return;
      await load();
      if (d)
        notice(
          d.stockSource.failed ? "재고를 불러오지 못해 마지막 자료를 표시합니다." : "화면을 새로고쳤습니다.",
        );
    }
    if (key === "template") {
      currentTemplate = v;
      const message = $("#template-text");
      message.value = customerNotices[v].text;
      message.setAttribute("aria-label", customerNotices[v].label + " 안내문");
      for (const tab of document.querySelectorAll(".notice-types button"))
        tab.setAttribute("aria-pressed", String(tab.dataset.act === action));
      $("#template-help").textContent = selectionTip;
    }
    if (key === "selectText") {
      const message = $("#template-text");
      message.focus({ preventScroll: true });
      message.select();
      message.setSelectionRange(0, message.value.length);
      $("#template-help").textContent =
        "문구 전체를 선택했습니다. Ctrl+C 또는 기기의 복사 메뉴를 이용하세요.";
    }
    if (key === "vault") credentialForm(v);
    if (key === "flow") {
      const selected = flowSteps[+v];
      for (const b of document.querySelectorAll(".flowgrid button"))
        b.setAttribute("aria-pressed", String(b.dataset.act === action));
      $("#guide").hidden = false;
      $("#guide").textContent = selected.guide;
    }
    if (key === "sync") {
      const target = e.target.closest("button");
      target.disabled = true;
      target.textContent = "조회 중";
      try {
        const result = await api("channel/sync", {});
        if (result) notice("채널톡 문의 " + result.count + "건을 확인했습니다.");
      } finally {
        await load();
        target.disabled = false;
      }
    }
    if (key === "item") product(v);
    if (key === "supplier") supplierForm(v);
    if (key === "loginGroup") {
      loginGroup = v;
      $(".login-directory").outerHTML = loginDirectory();
      return;
    }
    if (key === "slots") {
      slotGroup = v;
      render();
    }
    if (key === "file") await download(v);
    if (key === "policy")
      show(
        esc(v) + " 기본 답변",
        `<form id="policy"><input type="hidden" name="kind" value="${esc(v)}"><label>기본 답변 문구<textarea name="body" maxlength="3000">${esc(d.store.policies[v])}</textarea></label>${saveButton}</form>`,
      );
    if (key === "close") {
      if (modal.classList.contains("drawer")) review = null;
      modal.close();
    }
  } catch (e) {
    error(e);
  }
});
document.addEventListener("input", (e) => {
  if (e.target.id === "message" && review) {
    edits.set(review.revision, e.target.value);
    $("#queued").textContent = "수정 중";
  }
  if (e.target.id === "query") {
    query = e.target.value;
    stockPage = 0;
    $("#stocktable").innerHTML = stockTable();
  }
});
document.addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target,
    body = Object.fromEntries(new FormData(form)),
    button = form.querySelector("button");
  button.disabled = true;
  try {
    if (form.id.startsWith("rs-")) return await resellerSubmit(form, body);
    if (form.id === "market-review" || form.id === "market-confirm") return await marketSubmit(form, body);
    if (form.id === "admin-account") {
      body.username = body.username.trim();
      if (!body.username) throw Error("관리자 계정을 입력해 주세요.");
      if (body.newPassword !== body.confirmPassword) throw Error("새 비밀번호가 서로 다릅니다.");
      if (body.newPassword && !body.newPassword.trim())
        throw Error("공백만으로 비밀번호를 만들 수 없습니다.");
      if (body.username === d.user && (!body.newPassword || body.newPassword === body.currentPassword))
        throw Error("계정이나 비밀번호를 변경해 주세요.");
      const result = await api("admin-account", body);
      if (result) {
        login();
        notice("저장했습니다. 변경한 계정 정보로 다시 로그인해 주세요.");
        $("#login [name=user]").focus();
      }
      return;
    }
    if (form.id === "credential") {
      const values = Object.values(body);
      form.reset();
      try {
        const result = await api("credentials", {
          slot: form.dataset.slot,
          rev: Number(form.dataset.rev),
          values,
        });
        if (result) {
          modal.close();
          await load();
          notice("인증 정보를 암호화해 저장했습니다.");
        }
      } finally {
        values.fill("");
        for (const k of Object.keys(body)) body[k] = "";
      }
      return;
    }
    if (form.id === "login") {
      if (await api("login", body)) await load();
      return;
    }
    if (form.id === "order") {
      const result = await api("order", { order: body.order.trim() });
      if (result)
        $("#result").innerHTML =
          result.results
            .map(
              (o) =>
                `<p>${esc([siteName(o.site), o.channel, o.account, o.state, o.carrier, o.tracking].filter(Boolean).join(" · "))}</p>`,
            )
            .join("") || "<p>일치하는 주문이 없습니다.</p>";
      return;
    }
    for (const el of form.querySelectorAll("input[type=number]"))
      body[el.name] = el.value === "" ? null : el.valueAsNumber;
    if (body.supplierId === "") body.supplierId = null;
    if (await api("config", { ...body, rev: d.store.rev, type: form.getAttribute("id") })) {
      modal.close();
      await load();
      notice("설정을 저장했습니다.");
    }
  } catch (e) {
    error(e);
  } finally {
    if (form.id === "admin-account") {
      for (const k of Object.keys(body)) body[k] = "";
      form.elements.currentPassword.value = "";
    }
    button.disabled = false;
  }
});
modal.addEventListener("close", () => {
  if (!modal.open) {
    ++previewSeq;
    activePO = null;
    modal.classList.remove("drawer");
  }
  if (!modal.open && modal.querySelector("#credential, #admin-account, #market-review, #market-confirm"))
    modal.replaceChildren();
});
addEventListener("hashchange", () => {
  ++previewSeq;
  ++replySeq;
  modal.close();
  render();
  window.scrollTo(0, 0);
  refreshVisible();
});
// Refresh an open stock view without interrupting search, edits or other tabs.
async function updateVisibleStock() {
  if (
    !d ||
    page() !== "stock" ||
    document.hidden ||
    modal.open ||
    document.activeElement?.id === "query" ||
    Date.now() - lastLoaded < 900000
  )
    return;
  const current = d;
  const next = await api("dashboard");
  if (!next || d !== current || page() !== "stock" || modal.open || document.activeElement?.id === "query")
    return;
  lastLoaded = Date.now();
  d = next;
  render();
}
const refreshVisible = () => updateVisibleStock().catch(error);
setInterval(refreshVisible, 60000);
document.addEventListener("visibilitychange", refreshVisible);
addEventListener("pageshow", (e) => {
  if (e.persisted) location.reload();
});
load().catch((e) => {
  login();
  error(e);
});

function siteName(site) {
  return site === "dnslogis" ? "dnslogis" : "기존 자료";
}
function sources() {
  const state = d.legacy ? sourceName() : d.complete ? "재고 확인" : "최근 조회 확인 필요";
  return `<section class="panel sources"><div class="heading"><h2>재고 출처</h2>${chip(state, d.complete || (d.stockSource.checked && !d.stockSource.failed) ? "green" : "amber")}</div>
    ${d.stockSource.checked ? "<p>기존 재고 확인 시각 " + new Date(d.stockSource.checked).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" }) + "</p>" : ""}<div class="grid">${d.sources.map((x) => `<div class="warehouse"><i class="violet">${icon("stock")}</i><div><b>${siteName(x.site)}</b><small>${x.updatedAt ? esc(x.updatedAt) + " · " + x.count + "종" : "재고 내역 없음"}</small></div>${chip(x.failed ? "조회 실패" : x.updatedAt ? "내역 확인" : "연결 필요", x.failed ? "red" : x.updatedAt ? "green" : "")}</div>`).join("")}</div>
    <p>${d.legacy ? (d.stockSource.failed ? "기존 재고 조회에 실패해 마지막 자료를 표시합니다." : "기존 대시보드 자료는 dnslogis 연동 여부와 별개입니다.") : "상품 코드가 매칭되지 않은 " + d.unmapped + "종은 dnslogis 코드로 표시합니다."}</p></section>`;
}
const flowSteps = [
  {
    title: "배송 조회",
    icon: "stock",
    guide: "주문하신 곳과 주문번호를 알려 주세요. 배송 상태와 송장번호를 확인해 드릴게요.",
  },
  {
    title: "교환·반품·파손 사진",
    icon: "refresh",
    guide:
      "주문번호와 교환·반품 사유를 알려 주세요. 파손된 경우에는 사진 버튼으로 상품과 포장 상태를 보내 주세요. 송장의 이름과 주소는 가려 주세요.",
  },
  {
    title: "섭취법",
    icon: "check",
    guide: "제품 이름을 알려 주세요. 해당 제품의 표시사항을 확인해 섭취 방법을 안내해 드릴게요.",
  },
];
function flowPreview() {
  return `<section class="panel flow"><div class="heading"><h2>채널톡 상담 시작</h2>${chip("고객 화면 미리보기", "violet")}</div>
    <p>${esc(customerNotices.chat.text)}</p>
    <div class="flowgrid">${flowSteps.map((f, i) => `<button data-act="flow:${i}" aria-pressed="false" aria-controls="guide">${icon(f.icon)}${f.title}</button>`).join("")}</div>
    <div id="guide" role="status" hidden></div>
    <small>버튼을 눌러 안내 문구를 확인하세요. 실제 채널톡에는 게시되지 않았습니다.</small></section>`;
}
function credentialList() {
  return [
    d.connections.hook,
    ...d.connections.accounts,
    ...d.connections.marketApi,
    ...d.connections.logins,
    ...d.connections.logistics.flatMap((x) =>
      x.roles.map((r) => ({ ...r, name: siteName(x.site) + " · " + r.name })),
    ),
  ];
}
function credentialControl(a) {
  if (a.hold) return chip("매장명 확인", "amber");
  if (d.market.accounts.some((m) => m.id === a.id && m.relay))
    return (
      '<div class="secretbuttons">' +
      chip("기존 OAuth", "violet") +
      (a.writable ? btn("직접 연결", "vault:" + a.slot, "btn") : "") +
      "</div>"
    );
  const status = a.idOnly
    ? "비밀번호 필요"
    : a.managed
      ? a.configured
        ? "서버 관리"
        : "입력 미완료"
      : a.configured
        ? "저장 완료"
        : a.rev
          ? "잠김"
          : a.slot
            ? "미등록"
            : "연결 필요";
  const state = chip(status, a.configured ? "green" : a.rev || a.managed ? "amber" : "");
  if (!a.slot || a.managed) return state;
  return `<div class="secretbuttons">${state}${btn(a.rev ? "교체" : "입력", "vault:" + a.slot, "btn")}</div>`;
}
function credentialForm(id) {
  const a = credentialList().find((x) => x.slot === id);
  if (!a || a.managed) return;
  const name = id === "channel_hook" ? "채널톡 실시간 알림" : a.name;
  const caption = d.connections.logins.some((x) => x.slot === id)
    ? "아이디와 비밀번호를 함께 입력하세요. 암호화해 보관하며 판매처 API 인증과 분리합니다."
    : id.startsWith("api_")
      ? "CS 자동 조회용 API 인증입니다. 판매처 로그인 비밀번호는 입력하지 마세요."
      : id === "channel_hook"
        ? "API Secret과 다른 32자 이상의 무작위 웹훅 전용 토큰을 사용하세요."
        : id === "channel"
          ? "채널톡 API 키 관리에서 발급받은 두 값을 입력하세요."
          : "계정 정보는 이 연결에만 사용됩니다.";
  show(
    esc(name) + " · " + (a.rev ? "인증 정보 교체" : "인증 정보 입력"),
    `
    <p>${caption}</p>
    ${a.writable ? "" : '<p class="banner">암호화 보관함이 잠겨 있습니다. Railway의 마스터 키 설정을 확인하세요.</p>'}
    <form id="credential" autocomplete="off" data-slot="${esc(id)}" data-rev="${a.rev}">
    ${a.labels.map((label, i) => `<label>${esc(label)}<input name="value${i}" type="password" autocomplete="new-password" spellcheck="false" autocapitalize="off" required maxlength="${id === "channel_hook" ? 256 : 4096}" ${id === "channel_hook" ? 'minlength="32" pattern="[A-Za-z0-9_-]+"' : ""} ${a.writable ? "" : "disabled"}></label>`).join("")}
    <p>${a.rev ? "저장하면 기존 정보를 교체합니다. " : ""}저장 후에는 입력값을 다시 볼 수 없습니다.</p>
    <button class="primary" ${a.writable ? "" : "disabled"}>${icon("lock")}암호화 저장</button></form>`,
  );
}
let loginGroup = "카페24";
function loginDirectory() {
  const dnsCs = d.connections.logistics[0].roles.find((r) => r.role === "cs");
  const rows = [
    ...d.connections.logins.map((a) => (a.group === "물류 업무 확인" ? { ...a, group: "dnslogis" } : a)),
    { ...dnsCs, name: "dnslogis · CS", group: "dnslogis" },
  ];
  const pairs = rows.filter((a) => a.configured && !a.managed).length;
  const unfinished = rows.filter((a) => a.idOnly).length;
  const missing = rows.filter((a) => !a.rev && !a.managed).length;
  const groups = [...new Set(rows.map((r) => r.group))];
  const total = (list) => list.filter((r) => r.configured && !r.managed).length + " / " + list.length;
  const active = rows.filter((r) => r.group === loginGroup);
  return `<section class="panel login-directory">
    <div class="heading"><h2>로그인 계정</h2>${chip(d.connections.unlocked ? "암호화 저장 " + pairs + "건" : "보관함 잠김", d.connections.unlocked ? "green" : "amber")}</div>
    <div class="login-overview">${d.connections.unlocked ? "<span>아이디만 저장 <b>" + unfinished + "건</b></span>" : ""}<span>미등록 <b>${missing}건</b></span><span>판매처 API 인증은 별도입니다.</span></div>
    <div class="filters">${groups.map((g) => btn(esc(g) + " " + total(rows.filter((r) => r.group === g)), "loginGroup:" + g, g === loginGroup ? "selected" : "")).join("")}</div>
    <div class="accountlist">${active.map((a) => `<div class="account"><div><b>${esc(a.name)}</b><small>${a.configured ? "••••••••" : a.idOnly ? "아이디만 저장" : a.rev ? "보관함 잠김" : "아이디 · 비밀번호"}</small></div>${credentialControl(a)}</div>`).join("")}</div>
    ${loginGroup === "dnslogis" ? "<p>발주 시트 2행과 4행은 업무 구분 전까지 자동 조회에 사용하지 않습니다. CS 계정은 아래 이지어드민 설정과 같습니다.</p>" : ""}
    ${loginGroup === "스마트스토어" ? "<p>누브릭의 두 번째 로그인은 같은 매장의 추가 계정으로 보관합니다.</p>" : ""}
    </section>`;
}
function directory() {
  const { logistics, hook, unlocked } = d.connections;
  const accounts = d.connections.accounts.filter((a) => !a.hold);
  const core = accounts.filter((a) => ["channel", "naver_mail"].includes(a.id));
  const groups = [...new Set(accounts.filter((a) => !core.includes(a)).map((a) => a.group))];
  const selected = groups.includes(slotGroup) ? slotGroup : groups[0];
  const items = accounts.filter((a) => a.group === selected);
  return `<section class="panel"><div class="heading"><h2>상담과 발주 메일</h2>${chip(unlocked ? "안전 저장 가능" : "보관함 잠김", unlocked ? "green" : "amber")}</div>
    <div class="grid adapters">${core
      .map(
        (
          a,
        ) => `<div class="sitecard"><div class="heading"><h3>${a.id === "channel" ? "채널톡" : "네이버 메일"}</h3>${chip(a.id === "channel" ? "고객 상담" : "발주 전용", "violet")}</div>
    <div class="pair"><span>${a.id === "channel" ? "계정 인증" : "바디메디 발주 메일"}</span>${credentialControl(a)}</div>
    ${a.id === "channel" ? `<div class="pair"><span>실시간 알림 인증</span>${credentialControl(hook)}</div>` : "<p>PDF와 엑셀을 첨부한 메일 초안만 만듭니다.</p>"}</div>`,
      )
      .join("")}</div>
    <p>${icon("lock")} ${unlocked ? "계정 정보는 암호화해 저장하며 다시 표시하지 않습니다." : "관리자가 보관함을 열면 계정 정보를 저장할 수 있습니다."} ‘서버 관리’ 계정은 관리자에게 변경을 요청하세요.</p>
    <div class="policies"><div><b>카카오톡 채널</b>${chip("알림 전용")}<small>알림톡과 쿠폰을 보냅니다.</small></div><div><b>전화 안내</b>${chip("ARS 안내")}<small>채팅과 게시판 이용 방법을 안내합니다.</small></div></div>
    <small>카카오톡과 아톡 설정은 각 서비스에서 변경하세요.</small></section>
    <section class="panel"><div class="heading"><h2>이지어드민 · ${siteName(logistics[0].site)}</h2>${chip("업무별 계정 " + logistics[0].roles.length + "개", "violet")}</div>
    <div class="adapters sitecard">${logistics[0].roles.map((r) => `<div class="pair"><b>${r.name}</b>${credentialControl(r)}</div>`).join("")}</div></section>
    <section class="panel"><div class="heading"><h2>판매처 API와 업무 도구</h2>${chip("판매처 API " + d.connections.marketApi.length + "개", "violet")}</div>
    <div class="filters">${groups.map((g) => btn(g + " " + accounts.filter((a) => a.group === g).length, "slots:" + g, selected === g ? "selected" : "")).join("")}</div>
    <div class="accountlist">${items.map((a) => `<div class="account"><div><b>${esc(a.name)}${a.hold ? " · 추가 계정" : ""}</b>${a.id === "reply_ai" ? "<small>기본 답변으로 초안 작성</small>" : ""}</div>${credentialControl(a)}</div>`).join("")}</div>
    <p>${selected === "스마트스토어" ? "누브릭 추가 로그인은 같은 매장으로 집계합니다." : selected === "기타 판매처" ? "주문과 정산에 사용합니다. CS 인박스에는 표시되지 않습니다." : "CS 인박스의 연결 현황에서 조회 결과를 확인할 수 있습니다."}</p></section>`;
}
let slotGroup = "카페24",
  inboxFilter = "전체",
  review = null;
async function download(format) {
  const res = await fetch("/api/document", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ...review, format }),
  });
  if (res.status === 401) return login();
  if (!res.ok)
    throw Error(
      res.status === 409
        ? "발주 정보가 변경되었습니다. 새로고침 후 확인하세요."
        : "파일을 생성하지 못했습니다. 발주 정보를 확인하세요.",
    );
  const link = document.createElement("a");
  link.download = "한양리테일-발주초안." + format;
  link.href = URL.createObjectURL(await res.blob());
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 30000);
}
