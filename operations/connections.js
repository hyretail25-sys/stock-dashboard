"use strict";
const warehouses = Object.freeze(["dnslogis"]);
const roles = { stock: "재고", po: "발주", cs: "CS" };
const stores = {
  cafe24: [
    "키르메스",
    "백년뒤앤",
    "업베이스",
    "핀나이트랩",
    "봄따라",
    "청본정",
    "루메네르",
    "순본담",
    "아이뮨랩",
    "누브릭",
  ],
  smart: [
    "누브릭",
    "백년뒤앤",
    "키르메스",
    "아이뮨랩",
    "에어웰큐",
    "바디메디",
    "닥터나드림",
    "HY바이오헬스케어",
    "봄따라",
    "바이오펜사",
    "11번째 매장 미확정",
  ],
  coupang: ["주식회사 한양리테일", "한양리테일"],
};
const platforms = { cafe24: "카페24", smart: "스마트스토어", coupang: "쿠팡" };
const lastStore = process.env.CONNECT_SMART_11_NAME?.trim();
const normalized = (s) => s.normalize("NFKC").replace(/\s/g, "").toLowerCase();
const verifiedName =
  !!lastStore &&
  lastStore.length <= 60 &&
  !["공쥬샵", "공주샵", ...stores.smart].some((n) => normalized(n) === normalized(lastStore));
if (verifiedName) stores.smart[10] = lastStore;
const slots = Object.entries(stores).flatMap(([platform, names]) =>
  names.map((name, i) => ({
    id: platform + "_" + String(i + 1).padStart(2, "0"),
    group: platforms[platform],
    name,
    hold: platform === "smart" && i === 10 && !verifiedName,
    ...(platform === "coupang" ? { vendor: ["A00436894", "A01302162"][i] } : {}),
  })),
);
const extra = [
  ["toss", "토스", "기타 판매처"],
  ["naverpay", "네이버페이 클레임", "기타 판매처"],
  ["playauto", "플레이오토", "기타 판매처"],
  ["channel", "채널톡", "상담"],
  ["naver_mail", "바디메디 발주 소통 메일", "네이버 메일"],
  ["reply_ai", "답변 초안", "AI"],
].map(([id, name, group]) => ({ id, name, group }));
const accounts = [...slots, ...extra];
const connectedIds = new Set(
  accounts.filter((a) => !a.hold && !["naver_mail", "reply_ai"].includes(a.id)).map((a) => a.id),
);
function loginKeys(site, role) {
  if (!warehouses.includes(site) || !Object.hasOwn(roles, role)) throw Error("계정 구분 오류");
  const base = ("EZ_" + site + "_" + role).toUpperCase();
  return [base + "_ID", base + "_PW"];
}
const credentialSpecs = new Map([
  [
    "channel",
    { labels: ["Access Key", "Access Secret"], keys: ["CHANNEL_ACCESS_KEY", "CHANNEL_ACCESS_SECRET"] },
  ],
  ["channel_hook", { labels: ["웹훅 전용 토큰"], keys: ["CHANNEL_WEBHOOK_TOKEN"] }],
  [
    "naver_mail",
    { labels: ["네이버 아이디", "메일 앱 비밀번호"], keys: ["NAVER_MAIL_ID", "NAVER_MAIL_APP_PASSWORD"] },
  ],
]);
for (const site of warehouses)
  for (const role of Object.keys(roles))
    credentialSpecs.set(site + "_" + role, {
      labels: ["이지어드민 아이디", "비밀번호"],
      keys: loginKeys(site, role),
    });
for (const s of slots.filter((s) => !s.hold)) {
  const base = "CONNECT_" + s.id.toUpperCase();
  // The original Desk slots contain web logins. Only dedicated API slots can power requests.
  credentialSpecs.set("api_" + s.id, {
    labels: s.vendor
      ? ["Access Key", "Secret Key"]
      : s.id.startsWith("smart_")
        ? ["애플리케이션 ID", "애플리케이션 시크릿"]
        : ["몰 ID", "OAuth 액세스 토큰"],
    keys: [base + "_ID", base + "_SECRET"],
  });
}
const loginSlots = [
  ...slots.filter((s) => !s.hold).map(({ id, group, name }) => ({ id, group, name })),
  { id: "login_nubric_alt", group: "스마트스토어", name: "누브릭 · 추가 계정" },
  { id: "login_toss", group: "기타 판매처", name: "토스" },
  { id: "login_naverpay", group: "기타 판매처", name: "네이버페이 · 백년뒤앤 / 루메네르 / 키르메스" },
  { id: "login_playauto", group: "기타 판매처", name: "플레이오토" },
  ...["백년뒤앤", "키르메스", "아이뮨랩", "핀나이트랩"].map((name, i) => ({
    id: "login_partner_0" + (i + 1),
    group: "쇼핑파트너센터",
    name,
  })),
  { id: "login_dnslogis_a", group: "물류 업무 확인", name: "dnslogis · 발주 시트 2행" },
  { id: "login_dnslogis_b", group: "물류 업무 확인", name: "dnslogis · 발주 시트 4행" },
];
for (const { id } of loginSlots) credentialSpecs.set(id, { labels: ["로그인 아이디", "비밀번호"], keys: [] });
function registry(env, vault) {
  function metadata(id) {
    const spec = credentialSpecs.get(id);
    if (!spec) return { configured: false };
    if (vault) return vault.status(id);
    return { configured: !!spec.keys.length && spec.keys.every((k) => !!env[k]?.trim()) };
  }
  return {
    unlocked: !!vault?.enabled,
    hook: metadata("channel_hook"),
    marketApi: slots.filter((s) => !s.hold).map((s) => ({ ...s, ...metadata("api_" + s.id) })),
    logins: loginSlots.map(({ id, group, name }) => ({ group, name, ...metadata(id) })),
    logistics: warehouses.map((site) => ({
      site,
      roles: Object.entries(roles).map(([role, name]) => ({
        role,
        name,
        ...metadata(site + "_" + role),
      })),
    })),
    accounts: accounts.map((a) => {
      const legacy = !!env["CONNECT_" + a.id.toUpperCase()]?.trim();
      if (a.hold) return { ...a, configured: false };
      if (legacy && a.id !== "channel" && a.id !== "naver_mail")
        return { ...a, configured: true, managed: true, state: "환경변수" };
      return { ...a, ...metadata(slots.includes(a) ? "api_" + a.id : a.id) };
    }),
  };
}
function allowedTicket(t) {
  if (!t || typeof t.channel !== "string") return false;
  const channel = t.channel.trim();
  if (
    [t.medium, t.mediumType, t.contactMediumType, t.sourceType].some(
      (x) => x && !["native", "channel", "web", "app", "channelTalk"].includes(x),
    ) ||
    t.phoneCall ||
    t.call ||
    t.meet
  )
    return false;
  if (channel === "채널톡") return (!t.account || t.account === "channel") && (!t.type || t.type === "chat");
  const slot = slots.find((a) => a.id === t.account && !a.hold);
  return (
    !!slot &&
    [slot.group, slot.group + " Q&A"].includes(channel) &&
    (!t.type || ["qa", "qna", "Q&A"].includes(t.type))
  );
}
module.exports = {
  warehouses,
  registry,
  loginKeys,
  accounts,
  connectedIds,
  credentialSpecs,
  allowedTicket,
  slots,
};
