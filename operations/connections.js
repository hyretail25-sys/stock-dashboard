"use strict";
const warehouses = ["dnslogis", "herelogis"];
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
    "누브릭",
  ],
  coupang: ["주식회사 한양리테일", "한양리테일"],
};
const platforms = { cafe24: "카페24", smart: "스마트스토어", coupang: "쿠팡" };
const slots = Object.entries(stores).flatMap(([platform, names]) =>
  names.map((name, i) => ({
    id: platform + "_" + String(i + 1).padStart(2, "0"),
    group: platforms[platform],
    name,
    hold: platform === "smart" && i === 10,
  })),
);
const extra = [
  ["toss", "토스", "기타 판매처"],
  ["naverpay", "네이버페이 클레임", "기타 판매처"],
  ["playauto", "플레이오토", "기타 판매처"],
  ["channel", "채널톡", "비동기 CS"],
  ["widget", "자체 1:1 게시판", "비동기 CS"],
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
function registry(env) {
  const ready = (keys) => keys.every((k) => !!env[k]?.trim());
  return {
    logistics: warehouses.map((site) => ({
      site,
      roles: Object.entries(roles).map(([role, name]) => ({
        role,
        name,
        configured: ready(loginKeys(site, role)),
      })),
    })),
    accounts: accounts.map((a) => ({
      ...a,
      configured:
        !a.hold &&
        ready(
          a.id === "naver_mail"
            ? ["NAVER_MAIL_ID", "NAVER_MAIL_APP_PASSWORD"]
            : ["CONNECT_" + a.id.toUpperCase()],
        ),
    })),
  };
}
module.exports = { warehouses, registry, loginKeys, accounts, connectedIds };
