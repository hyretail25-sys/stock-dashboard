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
const alertText = () =>
  !d.legacy && !d.complete
    ? `<div class="banner">${icon("alert")} 물류사 자료가 불완전합니다. 발주 전 물류사별 수집 시각과 품목을 확인하세요.</div>`
    : d.stale
      ? `<div class="banner">${icon("clock")} 수집 후 36시간이 지났습니다. 수량과 소진일은 ${esc(d.updatedAt)} 기준입니다.</div>`
      : "";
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
  if (!res.ok)
    throw Error(
      {
        400: "입력값을 확인해 주세요.",
        403: "접속 주소를 확인해 주세요.",
        409: "설정이 변경되었습니다. 새로고침 후 다시 시도해 주세요.",
        502: "채널톡 조회에 실패했습니다. 계정과 권한을 확인하세요.",
        429: "로그인 시도가 많습니다. 1분 뒤 다시 시도해 주세요.",
      }[res.status] || "데이터를 불러오지 못했습니다. 연결 및 원본을 확인해 주세요.",
    );
  return res.json();
}
function login() {
  d = null;
  modal.close();
  modal.innerHTML = "";
  root.innerHTML = `<main class="login"><form id="login" class="panel">${brand}<h1>운영 센터 로그인</h1><p>CS · 발주 · 재고 통합 관리</p><label>관리자 계정<input name="user" autocomplete="username" required></label><label>비밀번호<input type="password" autocomplete="current-password" name="password" required></label><button class="primary">로그인 ${icon("arrow")}</button></form></main>`;
}
async function load() {
  const data = await api("dashboard");
  if (!data) return;
  d = data;
  render();
}
function render() {
  if (!d) return;
  const key = page(),
    day = new Date(d.today + "T00:00:00Z");
  document.title = pages[key] + " · 한양리테일";
  root.innerHTML = `<aside>${brand}<nav>${Object.entries(pages)
    .map(
      ([k, v]) => `<a href="#${k}" ${key === k ? 'aria-current="page"' : ""}>${icon(k)}<span>${v}</span></a>`,
    )
    .join("")}</nav>
    <div class="user"><i>관</i><div><b>${esc(d.user)}</b><small>관리자</small></div><button aria-label="로그아웃" data-act="logout">${icon("logout")}</button></div></aside>
    <main class="main"><header><div><div class="date">${day.getUTCFullYear()}년 ${day.getUTCMonth() + 1}월 ${day.getUTCDate()}일 ${"일월화수목금토"[day.getUTCDay()]}요일</div><h1>${pages[key]}</h1></div>
    <div class="sync"><span>${icon("clock")} ${esc(d.updatedAt)} KST 기준</span><button class="btn" aria-label="저장된 데이터 다시 읽기" title="저장된 데이터 다시 읽기" data-act="reload">${icon("refresh")}</button><button class="mobile" aria-label="로그아웃" data-act="logout">${icon("logout")}</button></div></header>
    ${["home", "po", "stock"].includes(key) ? alertText() : ""}${{ home, stock, po, cs, settings }[key]()}</main>`;
}
function ring(r) {
  const pct = r.days === null ? 0 : Math.min(100, (r.days / (r.weeks * 7 + 21)) * 100);
  return `<div class="ring ${tone(r)}" title="소진까지 남은 일수 / 주의 기준 일수"><svg viewBox="0 0 56 56"><circle cx="28" cy="28" r="25"/><circle cx="28" cy="28" r="25" pathLength="100" stroke-dasharray="${pct} 100"/></svg><b>${r.days === null ? "—" : "D-" + r.days}</b></div>`;
}
const sum = (a) => a.reduce((x, y) => x + y, 0);
function chart() {
  if (!d.aligned)
    return `<section class="panel">${empty("clock", "판매 합산 보류", "두 물류사의 수집일이 일치해야 합니다.")}</section>`;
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
      d.tickets ? "문의 · 클레임" : "판매처 연결 대기",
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
            "공급사 연결",
            "최근 판매 상품 " + unassigned + "종에 공급사 미지정",
            "설정 필요",
            "violet",
          ],
        ]
      : []),
    [
      "cs",
      d.tickets ? "문의 검토" : "판매처 문의 연동",
      d.tickets ? d.tickets.length + "건" : channels.join(" · "),
      d.tickets ? "수집됨" : "미연동",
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
function stock() {
  return (
    sources() +
    `<section class="panel"><div class="heading"><h2>상품별 재고 <em>${d.rows.length}</em></h2><label class="search">${icon("search")}<input id="query" aria-label="상품 검색" placeholder="상품명 또는 코드" value="${esc(query)}"></label></div>
    <div class="filters">${["전체", "안전재고 미달", "품절", "발주 필요", "주의", "충분", "판매없음"].map((t) => btn(t, "filter:" + t, filter === t ? "selected" : "")).join("")}</div>
    <div class="scroll"><table><thead><tr>${["상품명", "상태", "정상 / 접수", "가용", "7일 판매", "안전 / 적정", "예상 소진", "권장 발주"].map((h) => "<th>" + h + "</th>").join("")}</tr></thead><tbody id="rows">${stockRows()}</tbody></table></div>
    <p>가용 = 정상재고 − 접수 · 안전재고는 별도 설정이 없으면 리드타임 동안의 예상 판매량입니다. 판매없음에는 재고 0개 품목도 포함됩니다.</p></section>`
  );
}
function stockRows() {
  return (
    d.rows
      .filter(
        (r) =>
          (filter === "전체" || (filter === "안전재고 미달" ? r.low : r.status === filter)) &&
          (r.name + " " + r.code).toLowerCase().includes(query.trim().toLowerCase()),
      )
      .map(
        (
          r,
        ) => `<tr><td>${btn(title(r), "item:" + r.code, "bare")}</td><td>${chip(r.status, tone(r))}${r.low ? chip("안전 미달", "red") : ""}</td>
    <td>${fmt(r.stock)} / ${fmt(r.backlog)}</td><td><b>${fmt(r.available)}</b></td><td>${fmt(r.sales)}</td><td>${fmt(r.safety)} / ${fmt(r.target)}</td><td>${r.days === null ? "—" : "D-" + r.days + "<small>" + r.out + "</small>"}</td><td>${r.qty ? btn(fmt(r.qty) + "개", "item:" + r.code, "link") : "—"}</td></tr>`,
      )
      .join("") || '<tr><td colspan="8">조건에 맞는 상품이 없습니다.</td></tr>'
  );
}
function po() {
  return `<section class="panel"><div class="heading"><h2>바디메디 발주 소통 메일</h2>${chip("네이버 메일 · 미발송", "violet")}</div><p>공급사와 단가가 지정된 초안에서 PDF · 엑셀 발주서와 첨부 메일을 만듭니다.</p></section><section class="panel"><div class="heading"><h2>자동 발주 초안 <em>${d.drafts.filter((g) => g.supplierId).length}</em></h2>${go("settings", "공급사 설정")}</div>
    ${
      d.drafts
        .map(
          (
            g,
          ) => `<div class="group"><div class="heading"><h3>${esc(supplier(g.supplierId)?.name || "공급사 미지정")}</h3>${chip(g.total === null ? "정보 필요" : g.queued ? "승인 요청됨" : "초안", g.total === null ? "amber" : "violet")}</div>
      ${g.lines
        .map((code) => {
          const r = row(code);
          return btn(
            `${title(r, "가용 " + fmt(r.available) + "개 · 입고 반영 " + fmt(r.incoming) + "개 · MOQ " + r.moq)}<b>${fmt(r.qty)}개</b><span>${r.cost ? "× " + fmt(r.cost) + "원" : "단가 미등록"}</span>${icon("chev")}`,
            "item:" + r.code,
            "rank",
          );
        })
        .join("")}
      <p>오늘 발주 시 예상 납기 ${g.due ?? "미정"} · 합계 ${g.total === null ? "산출 대기" : fmt(g.total) + "원"}</p>${g.total !== null ? btn("발주서 · 메일 초안", "purchase:" + d.drafts.indexOf(g), "primary") : ""}</div>`,
        )
        .join("") ||
      empty(
        "check",
        "권장 발주 수량이 없습니다",
        "적정재고 또는 안전재고에 미달하면 공급사별로 초안을 만듭니다.",
      )
    }
    <p>기본 적정재고 ${d.store.settings.weeks}주 · 최소 발주 수량(MOQ) 적용 · 검토 요청만 저장하며 외부 발송은 꺼져 있습니다.</p></section>
    <section class="panel"><div class="heading"><h2>입고 예정 및 대조</h2>${chip(d.inbound && d.receiptsLinked ? "파일 연결" : "미연동", d.inbound && d.receiptsLinked ? "green" : "")}</div>
    ${d.inbound?.map((p) => `<div class="task"><b>${esc(p.po)} · ${siteName(p.site)}</b><span>${esc(row(p.code)?.name || p.code)} · ${p.due} 예정</span>${p.received ?? "—"} / ${p.qty}개 ${p.received === null ? chip("대조 대기") : p.received === p.qty ? chip("입고 완료", "green") : p.received > p.qty ? chip("초과 입고", "red") : chip(p.due < d.today ? "지연" : "미입고 잔량", "amber")}</div>`).join("") || "<p>" + (d.inbound ? "등록된 발주 내역이 없습니다." : "발주 내역과 이지어드민 입고 이력을 연결하면 발주번호·상품코드로 대조합니다.") + "</p>"}</section>`;
}
function cs() {
  return inbox();
}
const input = (label, key, value = "", type = "text", attrs = "") =>
  `<label>${label}<input type="${type}" name="${key}" value="${esc(value)}" ${attrs}></label>`;
const number = (label, key, val, max = 1e9, min = 1, required = false) =>
  input(label, key, val, "number", `min="${min}" max="${max}" ${required ? "required" : ""}`);
const saveButton = '<button class="primary">저장</button>';
function settings() {
  const { settings: s, suppliers } = d.store;
  return (
    directory() +
    `<div class="columns"><section class="panel"><div class="heading"><h2>기본 발주 기준</h2></div><form id="settings">
    ${number("적정재고 (주)", "weeks", s.weeks, 52, 1, true)}${number("리드타임 (일)", "lead", s.lead, 365, 1, true)}
    <p>상품별 기준이 우선입니다. 저장하면 발주 초안이 다시 계산됩니다.</p>${saveButton}</form></section>
  <section class="panel"><div class="heading"><h2>공급사 <em>${suppliers.length}</em></h2>${btn(icon("plus") + "공급사 등록", "supplier:", "primary")}</div>
  ${suppliers.map((s) => btn(`<b>${esc(s.name)}</b><span>리드타임 ${s.lead || d.store.settings.lead}일 · MOQ ${s.moq || 1}개</span>${icon("chev")}`, "supplier:" + s.id, "task")).join("") || "<p>등록된 공급사가 없습니다. 등록 후 상품 상세에서 공급사와 단가를 연결하세요.</p>"}${go("stock", "상품별 연결")}</section></div>
  <section class="panel"><div class="heading"><h2>CS 매뉴얼 · 답변 정책</h2></div><div class="filters">${kinds.map((k) => btn(k + (d.store.policies[k] ? " ✓" : ""), "policy:" + k, "btn")).join("")}</div></section>`
  );
}
function show(h, content) {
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
    ${r.parts?.map((x) => `<p>${siteName(x.site)} · ${esc(x.localCode)} · 정상 ${fmt(x.stock)}개 / 접수 ${fmt(x.backlog)}개 · ${esc(x.at)}</p>`).join("") || ""}<p>가용 ${fmt(r.available)}개 · 적정 ${fmt(r.target)}개 · 안전 ${fmt(r.safety)}개 · 권장 발주 ${fmt(r.qty)}개</p>
    <p>소진 예상 ${r.out ?? "산출 불가"} · 수집 기준 ${esc(r.asOf || d.updatedAt)}</p>
    <details><summary>원료 · 전성분</summary><p>${esc([a?.type, a?.spec, a?.basis].filter(Boolean).join(" · "))}</p><p>${esc(a?.label)}</p><ul>${list(a?.ingredients)}</ul><p>${esc(a?.note || (!a?.label && !a?.ingredients ? "등록된 성분 정보가 없습니다." : ""))}</p>
      ${(a?.sources || []).map((s) => (/^https:\/\//.test(s.url) ? `<a class="source" target="_blank" rel="noreferrer" href="${esc(s.url)}">${esc(s.title)} ↗</a>` : "")).join("")}</details>
    <form id="product"><input type="hidden" name="code" value="${esc(code)}"><label>공급사<select name="supplierId"><option value="">미지정</option>${d.store.suppliers.map((s) => `<option value="${esc(s.id)}" ${r.supplierId === s.id ? "selected" : ""}>${esc(s.name)}</option>`).join("")}</select></label>
    <div class="grid">${number("단가 (원)", "cost", r.cost)}${number("최소 발주 수량 (개)", "moq", c.moq, 1e8)}${number("적정재고 (주)", "weeks", c.weeks, 52)}${number("안전재고 (개)", "safety", c.safety, 1e9, 0)}</div><p>빈칸은 기본 기준을 적용합니다. 미등록 단가는 합계에서 제외하지 않고 계산을 보류합니다.</p>${saveButton}</form>`,
  );
}
function supplierForm(id) {
  const s = supplier(id) || {};
  show(
    id ? "공급사 수정" : "공급사 등록",
    `<form id="supplier"><input name="id" type="hidden" value="${esc(id)}">${input("공급사명", "name", s.name, "text", 'required maxlength="100"')}${input("전화번호", "phone", s.phone, "tel")}${input("이메일", "email", s.email, "email")}<div class="grid">${number("리드타임 (일)", "lead", s.lead || d.store.settings.lead, 365, 1, true)}${number("최소 발주 수량 (개)", "moq", s.moq || 1, 1e8, 1, true)}</div>${saveButton}</form>`,
  );
}
function error(e) {
  if (modal.open) $("#error").textContent = e.message;
  else notice(e.message);
}
document.addEventListener("click", async (e) => {
  const a = e.target.closest('a[href^="#"]');
  if (a) {
    filter = a.dataset.watch ? "주의" : "전체";
    query = "";
    if (a.hash === location.hash) render();
    return;
  }
  const action = e.target.closest("[data-act]")?.dataset.act;
  if (!action) return;
  const [key, v] = action.split(":");
  try {
    if (key === "logout") {
      login();
      await api("logout", {});
    }
    if (key === "reload") {
      await load();
      if (d) notice("저장된 데이터를 다시 읽었습니다.");
    }
    if (key === "filter") {
      filter = v;
      render();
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
    if (key === "slots") {
      slotGroup = v;
      render();
    }
    if (key === "inbox") {
      inboxFilter = v;
      render();
    }
    if (key === "ticket") await openReply(+v);
    if (key === "purchase") await openPurchase(+v);
    if (key === "file") await download(v);
    if (key === "ai") {
      const request = review,
        r = await api("ai", request);
      if (r && request === review && modal.open) {
        $("#message").value = r.message;
        $("#queued").innerHTML = "";
      }
    }
    if (key === "queue" || key === "poqueue") {
      const r =
        key === "queue"
          ? await api("review", { ...review, message: $("#message").value })
          : await api("purchase-review", review);
      if (r && modal.open) {
        $("#queued").innerHTML = chip(r.status, "green");
        await load();
      }
    }
    if (key === "policy")
      show(
        esc(v) + " 답변 정책",
        `<form id="policy"><input type="hidden" name="kind" value="${esc(v)}"><label>검토용 표준 문구<textarea name="body" maxlength="3000">${esc(d.store.policies[v])}</textarea></label>${saveButton}</form>`,
      );
    if (key === "close") {
      review = null;
      modal.close();
    }
  } catch (e) {
    error(e);
  }
});
document.addEventListener("input", (e) => {
  if (e.target.id === "message") $("#queued").innerHTML = "";
  if (e.target.id === "query") {
    query = e.target.value;
    $("#rows").innerHTML = stockRows();
  }
});
document.addEventListener("submit", async (e) => {
  e.preventDefault();
  const form = e.target,
    body = Object.fromEntries(new FormData(form)),
    button = form.querySelector("button");
  button.disabled = true;
  try {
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
      notice("비공개 설정을 저장했습니다.");
    }
  } catch (e) {
    error(e);
  } finally {
    button.disabled = false;
  }
});
modal.addEventListener("close", () => {
  if (!modal.open && modal.querySelector("#credential")) modal.replaceChildren();
});
addEventListener("hashchange", () => {
  modal.close();
  render();
  window.scrollTo(0, 0);
});
addEventListener("pageshow", (e) => {
  if (e.persisted) location.reload();
});
load().catch((e) => {
  login();
  error(e);
});

function siteName(site) {
  return site === "herelogis" ? "히어로지스" : site === "dnslogis" ? "dnslogis" : "기존 자료";
}
function sources() {
  const state = d.legacy
    ? "기존 재고 파일"
    : !d.aligned
      ? "수집일 불일치"
      : d.complete
        ? "두 곳 수집됨"
        : "일부 수집";
  return `<section class="panel sources"><div class="heading"><h2>물류사별 재고</h2>${chip(state, d.complete ? "green" : "amber")}</div>
    <div class="grid">${d.sources.map((x) => `<div class="warehouse"><i class="violet">${icon("stock")}</i><div><b>${siteName(x.site)}</b><small>${x.updatedAt ? esc(x.updatedAt) + " · " + x.count + "종" : "수집 자료 없음"}</small></div>${chip(x.failed ? "수집 실패" : x.updatedAt ? "파일 확인" : "연결 대기", x.failed ? "red" : x.updatedAt ? "green" : "")}</div>`).join("")}</div>
    <p>${d.legacy ? "기존 파일은 물류사 구분이 없어 한 번만 표시합니다." : d.aligned ? "연결이 확인된 상품만 합산합니다. 미연결 " + d.unmapped + "종은 물류사별로 표시합니다." : "수집일이 달라 상품과 판매량 합산을 보류했습니다."}</p></section>`;
}
const flowSteps = [
  {
    title: "배송 조회",
    icon: "stock",
    guide: "주문하신 곳과 주문번호를 알려 주세요. 배송 상태와 송장번호를 확인해 드릴게요.",
  },
  {
    title: "교환·반품/파손 사진",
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
    <p>무엇을 도와드릴까요?</p>
    <div class="flowgrid">${flowSteps.map((f, i) => `<button data-act="flow:${i}" aria-pressed="false" aria-controls="guide">${icon(f.icon)}${f.title}</button>`).join("")}</div>
    <div id="guide" role="status" hidden></div>
    <small>버튼을 눌러 안내 문구를 확인하세요. 실제 채널톡에는 게시되지 않았습니다.</small></section>`;
}
function credentialList() {
  return [
    d.connections.hook,
    ...d.connections.accounts,
    ...d.connections.logistics.flatMap((x) =>
      x.roles.map((r) => ({ ...r, name: siteName(x.site) + " · " + r.name })),
    ),
  ];
}
function credentialControl(a) {
  if (a.hold) return chip("중복 확인", "amber");
  const state = chip(a.state || "설정 대기", a.configured ? "green" : "");
  if (!a.slot || a.managed) return state;
  return `<div class="secretbuttons">${state}${btn(a.rev ? "교체" : "입력", "vault:" + a.slot, "btn")}</div>`;
}
function credentialForm(id) {
  const a = credentialList().find((x) => x.slot === id);
  if (!a || a.managed) return;
  const name = id === "channel_hook" ? "채널톡 웹훅" : a.name;
  const caption =
    id === "channel_hook"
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
function directory() {
  const { logistics, accounts, hook, unlocked } = d.connections;
  const core = accounts.filter((a) => ["channel", "naver_mail"].includes(a.id));
  const groups = [...new Set(accounts.filter((a) => !core.includes(a)).map((a) => a.group))];
  const selected = groups.includes(slotGroup) ? slotGroup : groups[0];
  const items = accounts.filter((a) => a.group === selected);
  return `<section class="panel"><div class="heading"><h2>상담 · 발주 소통</h2>${chip(unlocked ? "보관함 사용 가능" : "보관함 잠김", unlocked ? "green" : "amber")}</div>
    <div class="grid adapters">${core
      .map(
        (
          a,
        ) => `<div class="sitecard"><div class="heading"><h3>${a.id === "channel" ? "채널톡" : "네이버 메일"}</h3>${chip(a.id === "channel" ? "메인 상담" : "발주 소통", "violet")}</div>
    <div class="pair"><span>${a.id === "channel" ? "Access Key / Secret" : "바디메디 발주 메일"}</span>${credentialControl(a)}</div>
    ${a.id === "channel" ? `<div class="pair"><span>웹훅 인증</span>${credentialControl(hook)}</div>` : "<p>PDF·엑셀 첨부 초안만 생성합니다. 외부 발송은 꺼져 있습니다.</p>"}</div>`,
      )
      .join("")}</div>
    <p>${icon("lock")} ${unlocked ? "입력값은 암호화해 저장하며 다시 표시하지 않습니다." : "Railway에 마스터 키를 설정한 뒤 인증 정보를 저장할 수 있습니다."} 환경변수로 관리하는 계정은 서버에서만 교체할 수 있습니다.</p>
    <div class="policies"><div><b>카카오톡 채널</b>${chip("채팅 OFF")}<small>알림톡 · 쿠폰 CRM 전용</small></div><div><b>아톡 전화</b>${chip("상담 제외")}<small>표기용 번호 1개 · ARS 자동 안내 후 종료</small></div></div>
    <small>운영 방침입니다. 카카오톡과 아톡의 실제 설정은 별도로 적용합니다.</small></section>
    <section class="panel"><div class="heading"><h2>이지어드민 · 물류사 2곳</h2>${chip("역할별 계정 6개", "violet")}</div>
    <div class="grid adapters">${logistics.map((x) => `<div class="sitecard"><div class="heading"><h3>${siteName(x.site)}</h3><small>${x.site}</small></div>${x.roles.map((r) => `<div class="pair"><b>${r.name}</b>${credentialControl(r)}</div>`).join("")}</div>`).join("")}</div></section>
    <section class="panel"><div class="heading"><h2>판매처와 업무 채널</h2>${chip("판매처 23슬롯", "violet")}</div>
    <div class="filters">${groups.map((g) => btn(g + " " + accounts.filter((a) => a.group === g).length, "slots:" + g, selected === g ? "selected" : "")).join("")}</div>
    <div class="accountlist">${items.map((a) => `<div class="account"><div><b>${esc(a.name)}${a.hold ? " · 두 번째 행" : ""}</b><small>${a.id === "reply_ai" ? "정책 기반 · 발송 전 검토" : a.id}</small></div>${credentialControl(a)}</div>`).join("")}</div>
    <p>${selected === "스마트스토어" ? "공쥬샵 제외 · 누브릭 두 번째 행은 별도 계정 확인 전까지 수집하지 않습니다." : selected === "기타 판매처" ? "주문·정산 등 업무용입니다. CS 인박스에는 수집하지 않습니다." : "설정 상태는 연결 성공 여부와 다릅니다. 판매처 문의는 기본 Q&A만 수집 대상입니다."}</p></section>`;
}
function inbox() {
  const groups = ["전체", "채널톡", "판매처 Q&A", "클레임"];
  const items = (d.tickets || [])
    .map((t, i) => ({ t, i }))
    .filter(({ t }) => {
      if (inboxFilter === "전체") return true;
      if (inboxFilter === "클레임") return ["교환", "반품", "파손", "클레임", "환불"].includes(t.kind);
      return (t.account === "channel" ? "채널톡" : "판매처 Q&A") === inboxFilter;
    });
  const channel = d.connections.accounts.find((a) => a.id === "channel");
  const sync = d.channelState;
  return `<section class="panel"><div class="heading"><h2>문의 · 클레임</h2>${go("settings", "연동 설정")}</div>
    <div class="syncbox"><div><b>채널톡</b> ${chip("메인", "violet")}<small>${sync.failed ? "최근 조회 실패 · 이전 자료 유지" : sync.running ? "조회 중" : sync.at ? "마지막 확인 " + new Date(sync.at).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" }) : "실시간 수집 미확인"}</small></div>
      ${channel.configured && d.connections.unlocked ? btn("문의 가져오기", "sync", "btn") : go("settings", "계정 설정")}</div>
    <div class="filters">${groups.map((g) => btn(g, "inbox:" + g, g === inboxFilter ? "selected" : "")).join("")}</div>
    ${
      !d.tickets
        ? empty("cs", "문의 채널 연결 대기", "채널톡 · 스마트스토어 · 쿠팡 · 카페24 기본 Q&A")
        : items
            .map(({ t, i }) => {
              const a = d.connections.accounts.find((x) => x.id === t.account);
              return btn(
                `${chip(t.queued ? "승인 요청됨" : a?.name || t.channel, t.queued ? "green" : "violet")}<b>${esc(t.kind)}</b><span>${esc(t.text)}</span>${icon("chev")}`,
                "ticket:" + i,
                "task",
              );
            })
            .join("") || empty("check", "표시할 문의가 없습니다", "현재 선택한 분류 기준입니다.")
    }
    <p>환불 · 교환 · 파손은 승인 필수입니다. ${d.aiAvailable ? "AI 초안 사용 가능" : "AI 미연동 · 정책 문구 사용"} · 외부 발송 꺼짐</p></section>
    ${flowPreview()}
    <section class="panel"><div class="heading"><h2>주문 · 송장 조회</h2>${chip(d.ordersLinked ? "파일 연결" : "미연동", d.ordersLinked ? "green" : "")}</div>
    <form id="order" class="line"><input name="order" aria-label="주문번호" placeholder="주문번호 전체 입력" required ${d.ordersLinked ? "" : "disabled"}><button class="primary" ${d.ordersLinked ? "" : "disabled"}>조회</button></form><div id="result"></div></section>`;
}

let slotGroup = "카페24",
  inboxFilter = "전체",
  review = null;
async function openReply(i) {
  const t = d.tickets[i],
    key = { id: t.id, channel: t.channel, account: t.account };
  const r = await api("reply", key);
  if (!r) return;
  review = { ...key, revision: r.revision };
  show(
    esc(r.source) + " · " + esc(t.kind),
    `
    ${chip(r.review ? "승인 필수" : "송장 확인", "violet")} <span id="queued">${r.saved ? chip("검토 대기", "green") : ""}</span>
    <p>${esc(t.at)} · ${esc(t.order || "주문 미지정")} · ${r.matchCount === 1 ? esc(r.state) : r.matchCount > 1 ? "여러 주문 일치 · 송장 삽입 보류" : "주문 일치 없음"}</p>
    <div class="group">${esc(t.text)}</div>
    <label>답변 초안<textarea id="message" maxlength="4000" placeholder="검토할 답변을 작성하세요.">${esc(r.saved?.message ?? r.message)}</textarea></label>
    <div class="actions">${r.canAI ? btn("AI 초안 생성", "ai", "btn") : ""}${btn("승인 요청 저장", "queue", "primary")}<button class="btn" disabled>승인 발송</button></div>
    <p>검토 요청은 내부에만 저장됩니다. 고객에게 발송되지 않습니다.</p>`,
  );
}
async function openPurchase(i) {
  const supplierId = d.drafts[i].supplierId;
  const p = await api("purchase", { supplierId });
  if (!p) return;
  review = { supplierId, revision: p.revision };
  show(
    "네이버 메일 · 발주 초안",
    `<p>바디메디 발주 소통 메일</p>
    <div class="group"><b>${esc(p.supplier)}</b><p>${esc(p.to || "공급사 메일 미등록")}</p></div>
    <h3>${esc(p.subject)}</h3><p class="mailbody">${esc(p.message)}</p>
    <div class="actions">${btn("PDF", "file:pdf")}${btn("엑셀", "file:xlsx")}${p.to ? btn("메일 초안 (.eml)", "file:eml") : ""}</div>
    <div class="actions">${btn("승인 요청 저장", "poqueue", "primary")}<span id="queued">${p.saved ? chip("검토 대기", "green") : ""}</span><button class="btn" disabled>승인 발송</button></div>
    <p>첨부파일 2개가 포함된 검토용 메일입니다. 네이버 메일함 저장과 실제 발송은 차단되어 있습니다.</p>`,
  );
}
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
