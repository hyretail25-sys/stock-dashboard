"use strict";
const { createHmac, createHash } = require("node:crypto");
const { setTimeout: delay } = require("node:timers/promises");
const { isIPv4 } = require("node:net");
const bcrypt = require("bcryptjs");
const { mask, category } = require("./channel");
const digest = (x) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
class MarketError extends Error {}
function ensure(ok, s = "응답 형식 확인") {
  if (!ok) throw new MarketError(s);
}
const list = (v) => {
  ensure(Array.isArray(v));
  return v;
};
const numberId = (v) => {
  ensure(/^\d+$/.test(String(v)) && Number.isSafeInteger(Number(v)));
  return Number(v);
};
const kst = (t) => new Date(t + 32400000).toISOString().slice(0, 19);
function time(v) {
  let s = String(v || "").replace(" ", "T");
  if (!s) return "";
  if (!/(Z|[+-]\d\d:\d\d)$/.test(s)) s += "+09:00";
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? kst(ms).replace("T", " ") : "";
}
function ticket(a, source, x) {
  ensure(x.ref != null && /^[A-Za-z0-9_.:-]{1,120}$/.test(String(x.ref)));
  const text = mask(
    String(x.text || "")
      .replace(/<[^>]*>/g, " ")
      .replace(/\s+/g, " ")
      .trim(),
  );
  const item = {
    id: source + ":" + (x.board ? x.board + ":" : "") + x.ref,
    account: a.id,
    channel: a.group,
    orderAccount: a.id,
    at: time(x.at),
    order: String(x.order ?? ""),
    kind: x.kind || category(text),
    text: text || x.kind || "내용 확인 필요",
    type: x.kind ? "claim" : "qa",
    source,
    actions: x.actions || [],
    state: x.state || "답변 대기",
    refund: x.refund || "",
    claimId: x.claimId,
    ref: String(x.ref),
    board: x.board,
    parent: x.parent,
    qty: x.qty,
    secret: x.secret,
    revision: x.revision,
  };
  return { ...item, version: digest(item) };
}
const smartTokens = new Map();
async function json(request, url, opts) {
  let res;
  try {
    res = await request(url, { ...opts, redirect: "error", signal: AbortSignal.timeout(12000) });
  } catch {
    throw new MarketError("통신 실패");
  }
  if (!res.ok && [401, 403].includes(res.status)) {
    const detail = await res.json().catch(() => null);
    if (
      ["MFA_REQUIRED", "2FA_REQUIRED", "OTP_REQUIRED", "TWO_FACTOR_AUTHENTICATION_REQUIRED"].includes(
        detail?.code,
      )
    )
      throw new MarketError("2FA 필요");
    if (detail?.code === "GW.IP_NOT_ALLOWED") throw new MarketError("허용 IP 등록 필요");
    if (/invalid signature/i.test(detail?.message || "")) throw new MarketError("인증 서명 확인");
  }
  if (!res.ok)
    throw new MarketError(
      {
        401: "인증 만료·키 확인",
        403: "접근 권한 확인",
        429: "호출 한도 초과",
        400: "요청·인증 정보 확인",
        404: "계정·경로 확인",
      }[res.status] || "판매처 응답 오류",
    );
  if (res.status === 204) return null;
  const raw = await res.text();
  ensure(raw.length <= 12 * 1024 * 1024);
  // Preserve 64-bit order numbers on Node 24.
  return JSON.parse(raw, (_, v, c) =>
    typeof v === "number" && Number.isInteger(v) && !Number.isSafeInteger(v) ? c.source : v,
  );
}
async function client(a, creds, env, request = fetch) {
  const [id, secret] = creds.map((x) => x.trim()),
    key = "CONNECT_" + a.id.toUpperCase(),
    staff = env[key + "_OPERATOR"],
    ip = env[key + "_CLIENT_IP"];
  const cafe = a.id.startsWith("cafe24"),
    smart = a.id.startsWith("smart");
  const proxyIds = (env.NAVER_CS_PROXY_STORE_IDS || "").split(",").map((x) => x.trim());
  const readOnly = smart && proxyIds.includes(a.id);
  if (readOnly) {
    // These IDs are the existing ORBIT apps verified against its named store accounts.
    const appIds = {
      smart_02: "5BVGb8qy27JckTXT2f6Fws",
      smart_03: "744rC6BRfSAgDqBmWURhHX",
      smart_04: "44JXWgiqNhpLJjWaLCkMWD",
      smart_08: "CEQvre9hZax2lOqHjGcjB",
      smart_09: "JO2L1L9l74fs2XAw5guZb",
      smart_10: "Ji1HsleYCoZTeIryxztmD",
    };
    ensure(id === appIds[a.id], "매장명·인증 계정 확인");
    const proxy = env.NAVER_CS_PROXY_URL,
      key = env.NAVER_CS_PROXY_KEY;
    ensure(
      proxy === "https://orbit-marketing-production.up.railway.app/api/desk/naver" &&
        typeof key === "string" && key.length >= 32,
      "네이버 중계 설정 확인",
    );
    const upstream = request;
    request = (url, opts) => {
      const target = new URL(url);
      ensure(
        target.origin === "https://api.commerce.naver.com" &&
          target.pathname.startsWith("/external/v1/"),
        "네이버 조회 경로 확인",
      );
      return upstream(proxy + "?path=" + encodeURIComponent(target.pathname + target.search), {
        ...opts,
        headers: { ...opts.headers, "x-desk-proxy-key": key },
      });
    };
  }
  const host = cafe
    ? "https://" + id + ".cafe24api.com"
    : smart
      ? "https://api.commerce.naver.com"
      : "https://api-gateway.coupang.com";
  let auth;
  if (cafe) {
    ensure(/^[a-z0-9][a-z0-9-]{0,62}$/.test(id), "몰 ID 확인");
    auth = "Bearer " + secret;
  } else if (smart) {
    const fp = digest(creds),
      cached = smartTokens.get(a.id);
    if (cached?.fp === fp && cached.expires > Date.now()) auth = cached.auth;
    else {
      ensure(
        /^\$2[aby]\$\d\d\$[./A-Za-z0-9]{22}$/.test(secret) && +secret.slice(4, 6) <= 14,
        "커머스 API 시크릿 확인",
      );
      const timestamp = String(Date.now()),
        signed = await bcrypt.hash(id + "_" + timestamp, secret);
      const body = new URLSearchParams({
        client_id: id,
        timestamp,
        client_secret_sign: Buffer.from(signed).toString("base64"),
        grant_type: "client_credentials",
        type: "SELF",
      });
      const r = await json(request, host + "/external/v1/oauth2/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body,
      });
      ensure(r?.access_token, "토큰 발급 실패");
      auth = "Bearer " + r.access_token;
      smartTokens.set(a.id, {
        fp,
        auth,
        expires: Date.now() + Math.max(0, Number(r.expires_in) - 120) * 1000,
      });
    }
  } else ensure(/^A\d{8}$/.test(a.vendor), "업체 코드 확인");
  async function call(path, params = {}, method = "GET", body) {
    if (readOnly) ensure(method === "GET", "네이버 중계는 조회 전용");
    const q = new URLSearchParams(params).toString(),
      headers = { Accept: "application/json", "Content-Type": "application/json" };
    if (cafe) {
      path = "/api/v2/admin" + path;
      headers["X-Cafe24-Api-Version"] = env.CAFE24_API_VERSION || "2026-12-01";
    }
    if (smart) path = "/external/v1" + path;
    if (a.vendor) {
      path = "/v2/providers/openapi/apis/api/" + path.replace(":vendor", a.vendor);
      const stamp = new Date().toISOString().slice(2, 19).replace(/[-:]/g, "") + "Z";
      const signature = createHmac("sha256", secret)
        .update(stamp + method + path + q)
        .digest("hex");
      headers.Authorization =
        "CEA algorithm=HmacSHA256, access-key=" + id + ", signed-date=" + stamp + ", signature=" + signature;
    } else headers.Authorization = auth;
    let r;
    try {
      r = await json(request, host + path + (q ? "?" + q : ""), {
        headers,
        method,
        body: body == null ? undefined : JSON.stringify(body),
      });
    } catch (e) {
      if (smart && e.message.includes("인증")) smartTokens.delete(a.id);
      throw e;
    }
    if (a.vendor) ensure(String(r?.code) === "200" && r?.data?.resultCode !== "FAIL", "쿠팡 응답 확인");
    if (cafe) ensure(r && !r.error, "카페24 응답 확인");
    if (smart && r?.code) ensure(["200", "SUCCESS", "OK"].includes(String(r.code)), "스마트스토어 응답 확인");
    return r;
  }
  const start = Date.now(),
    day = 86400000,
    from = kst(start - 6 * day).slice(0, 10),
    to = kst(start).slice(0, 10);
  const get = async (path, query, field) => {
    const result = [];
    for (let offset = 0; offset <= 8000; offset += 100) {
      const rows = list((await call(path, { ...query, limit: 100, offset }))[field]);
      result.push(...rows);
      if (rows.length < 100) return result;
    }
    throw new MarketError("조회 범위 초과");
  };
  const tasks = {};
  if (cafe) {
    const dates = { start_date: from, end_date: to };
    tasks["게시판·상품 Q&A"] = async () => {
      const boards = list((await call("/boards")).boards);
      const selected = (env[key + "_BOARDS"] || "")
        .split(",")
        .map((x) => x.trim())
        .filter(Boolean);
      const chosen = boards.filter((b) =>
        selected.length
          ? selected.includes(String(b.board_no))
          : /문의|Q\s*&?\s*A|1\s*:\s*1|상담/i.test(b.board_name) && !/제휴|도매|입점|광고/.test(b.board_name),
      );
      ensure(
        chosen.length && (!selected.length || chosen.length === selected.length),
        "문의 게시판 번호 확인",
      );
      const result = [];
      for (const b of chosen) {
        const board = numberId(b.board_no);
        const rows = await get(
          "/boards/" + board + "/articles",
          { ...dates, article_type: "normal", reply_status: "N" },
          "articles",
        );
        for (const x of rows) {
          if (
            x.notice === "T" ||
            x.reply === "T" ||
            x.reply_status === "C" ||
            (x.parent_article_no && String(x.parent_article_no) !== String(x.article_no))
          )
            continue;
          result.push(
            ticket(a, "board", {
              ref: x.article_no,
              board,
              at: x.created_date,
              text: [x.title, x.content].filter(Boolean).join(" · "),
              order: x.order_id,
              secret: x.secret !== "F",
              actions: staff && isIPv4(ip || "") ? ["reply"] : [],
            }),
          );
        }
      }
      return result;
    };
    tasks["1:1 문의"] = async () =>
      (await get("/urgentinquiry", dates, "urgentinquiry"))
        .filter((x) => x.reply_status !== "T")
        .map((x) =>
          ticket(a, "urgent", {
            ref: x.article_no,
            at: x.start_date,
            text: x.content || x.title,
            actions: staff ? ["reply"] : [],
          }),
        );
    for (const [kind, prefix, code] of [
      ["취소", "cancel", "C00"],
      ["반품", "return", "R00"],
      ["교환", "exchange", "E00"],
    ]) {
      tasks[kind] = async () => {
        const orders = await get(
          "/orders",
          { ...dates, date_type: prefix + "_request_date", order_status: code, embed: "items" },
          "orders",
        );
        return orders.flatMap((o) =>
          list(o.items)
            .filter((x) => x.order_status === code)
            .map((x) =>
              ticket(a, prefix, {
                kind,
                ref: x.order_item_code,
                order: o.order_id,
                text: x.product_name,
                at: x[prefix + "_request_date"] || o[prefix + "_request_date"] || o.order_date,
                state: kind + " 요청",
                actions: ["reject"],
              }),
            ),
        );
      };
    }
    tasks["환불"] = async () =>
      (await get("/refunds", { ...dates, date_type: "accepted_refund_date", refund_status: "F" }, "refunds"))
        .filter((x) => x.status === "F")
        .map((x) =>
          ticket(a, "refund", {
            kind: "환불",
            ref: x.refund_code,
            order: x.order_id,
            text: "환불 대기",
            at: x.accepted_refund_date,
            state: "환불 대기",
          }),
        );
  }

  async function paged(path, query, field, mode) {
    const result = [];
    for (let page = 1; page <= 80; page++) {
      const r = await call(path, {
        ...query,
        ...(mode === "wing" ? { pageNum: page, pageSize: 50 } : { page }),
      });
      const data = mode ? r.data : r;
      const rows = list(data?.[field]);
      result.push(...rows);
      const total = data.pagination?.totalPages ?? data.totalPages;
      if (
        data.last === true ||
        (Number.isInteger(total) && page >= total) ||
        !rows.length ||
        (!Number.isInteger(total) && rows.length < (query.size || query.pageSize || 50))
      )
        return result;
    }
    throw new MarketError("페이지 확인 필요");
  }
  if (smart) {
    if (!readOnly) {
      const replay = await call("/seller/channels");
      const channels = (Array.isArray(replay) ? replay : [replay]).filter(
        (x) => x?.channelType === "STOREFARM",
      );
      const norm = (s) =>
        String(s || "")
          .normalize("NFKC")
          .replace(/\s/g, "")
          .toLowerCase();
      ensure(
        channels.length === 1 &&
          norm(channels[0].name) === norm(a.name) &&
          !/^공쥬샵$/.test(norm(channels[0].name)),
        "매장명·인증 계정 확인",
      );
    }
    tasks["고객 문의"] = async () =>
      (
        await paged(
          "/pay-user/inquiries",
          { answered: "false", size: 200, startSearchDate: from, endSearchDate: to },
          "content",
        )
      )
        .filter((x) => !x.answered)
        .map((x) =>
          ticket(a, "customer", {
            ref: x.inquiryNo,
            text: x.inquiryContent || x.title,
            at: x.inquiryRegistrationDateTime,
            order: x.orderId,
            actions: readOnly ? [] : ["reply"],
          }),
        );
    tasks["상품 Q&A"] = async () =>
      (
        await paged(
          "/contents/qnas",
          {
            answered: false,
            size: 100,
            fromDate: from + "T00:00:00.000+09:00",
            toDate: new Date(start).toISOString(),
          },
          "contents",
        )
      )
        .filter((x) => !x.answered)
        .map((x) =>
          ticket(a, "qna", { ref: x.questionId, text: x.question, at: x.createDate, actions: readOnly ? [] : ["reply"] }),
        );
    tasks["주문 클레임"] = async () => {
      const result = [];
      for (let n = 0; n < 7; n++) {
        if (readOnly && n) await delay(1100);
        const last = start - n * day;
        const rows = await paged(
          "/pay-order/seller/product-orders",
          {
            from: new Date(last - day + 1).toISOString(),
            to: new Date(last).toISOString(),
            rangeType: "CLAIM_REQUESTED_DATETIME",
            pageSize: 300,
          },
          "contents",
          "order",
        );
        for (const record of rows) {
          const x = record.content || record,
            p = x.productOrder;
          ensure(p && p.productOrderId);
          const current = x.currentClaim || {};
          const active =
            current.cancel ||
            current.return ||
            current.exchange ||
            x.cancel ||
            x.return ||
            x.exchange ||
            current;
          const status = p.claimStatus || active.claimStatus || current.claimStatus,
            claim =
              p.claimType ||
              current.claimType ||
              (current.return ? "RETURN" : current.exchange ? "EXCHANGE" : null);
          const pending = String(active.refundStandbyStatus || "").trim();
          const refund =
            pending && !/^(?:NONE|NO|FALSE|DONE|F|N|완료|해제|없음|해당없음)$/i.test(pending)
              ? "환불 상태 · " + mask(pending).slice(0, 42)
              : "";
          const kind =
            {
              CANCEL_REQUEST: "취소",
              RETURN_REQUEST: "반품",
              EXCHANGE_REQUEST: "교환",
              CANCELING: "취소",
              ADMIN_CANCELING: "취소",
            }[status] ||
            (["COLLECTING", "COLLECT_DONE"].includes(status)
              ? { RETURN: "반품", EXCHANGE: "교환" }[claim]
              : null);
          if (!kind) {
            if (refund)
              result.push(
                ticket(a, "refund", {
                  ref: p.productOrderId,
                  claimId: active.claimId,
                  kind: "환불",
                  refund,
                  state: refund,
                  order: x.order?.orderId || p.orderId,
                  text: p.productName,
                  at: active.claimRequestDate || x.order?.orderDate,
                }),
              );
            continue;
          }
          const type = { 취소: "cancel", 교환: "exchange", 반품: "return" }[kind];
          const detail = current[type] || x[type] || current;
          const actions = readOnly ? [] :
            status === "CANCEL_REQUEST"
              ? ["approve"]
              : type === "cancel"
                ? []
                : [
                    ...(type === "return" && status === "COLLECT_DONE"
                      ? ["approve"]
                      : type === "exchange" && status === "COLLECTING"
                        ? ["received"]
                        : []),
                    "hold",
                    "reject",
                  ];
          result.push(
            ticket(a, type, {
              ref: p.productOrderId,
              refund,
              claimId: detail.claimId,
              kind,
              actions,
              order: x.order?.orderId || p.orderId,
              text: p.productName,
              at: detail.claimRequestDate || detail.requestDate || x.order?.orderDate,
              state:
                {
                  COLLECTING: "회수 중",
                  COLLECT_DONE: "회수 완료",
                  CANCELING: "취소 처리 중",
                  ADMIN_CANCELING: "직권 취소 중",
                }[status] || kind + " 요청",
            }),
          );
        }
      }
      return result;
    };
  }
  if (a.vendor) {
    for (const center of [false, true]) {
      const source = center ? "callCenterInquiries" : "onlineInquiries";
      tasks[center ? "고객센터 문의" : "온라인 문의"] = async () => {
        const items = await paged(
          "v5/vendors/:vendor/" + source,
          {
            vendorId: a.vendor,
            inquiryStartAt: from,
            inquiryEndAt: to,
            ...(center ? { partnerCounselingStatus: "NO_ANSWER" } : { answeredType: "NOANSWER" }),
          },
          "content",
          "wing",
        );
        return items.map((x) => {
          const last = x.replies?.filter((r) => r.needAnswer === true).at(-1);
          return ticket(a, source, {
            ref: x.inquiryId,
            parent: last?.answerId,
            at: last?.replyAt || x.inquiryAt,
            text: last?.content || x.content,
            order: x.orderId || x.orderIds?.[0],
            actions: staff && (!center || last?.answerId) ? ["reply"] : [],
          });
        });
      };
    }
    for (const [label, query] of [
      ["취소", { cancelType: "CANCEL" }],
      ["출고 중지", { status: "RU" }],
      ["반품", { status: "UC" }],
      ["쿠팡 확인", { status: "PR" }],
      ["교환", { status: "RECEIPT" }],
      ["교환 진행", { status: "PROGRESS" }],
    ]) {
      const exchange = label.startsWith("교환");
      tasks[label] = async () => {
        let nextToken;
        const result = [];
        for (let page = 1; page <= 80; page++) {
          const r = await call(
            exchange ? "v4/vendors/:vendor/exchangeRequests" : "v6/vendors/:vendor/returnRequests",
            {
              ...query,
              createdAtFrom: exchange ? from + "T00:00:00" : from,
              createdAtTo: exchange ? kst(start) : to,
              ...(nextToken ? { nextToken } : {}),
            },
          );
          for (const x of list(r.data)) {
            const state = exchange ? x.exchangeStatus : x.receiptStatus;
            const label = {
              RECEIPT: "교환 요청",
              PROGRESS: "교환 진행",
              RELEASE_STOP_UNCHECKED: "출고 중지 요청",
              RETURNS_UNCHECKED: "반품 접수",
              VENDOR_WAREHOUSE_CONFIRM: "입고 완료",
              REQUEST_COUPANG_CHECK: "쿠팡 확인 요청",
            }[state];
            if (!label) continue;
            const kind = exchange
              ? "교환"
              : x.receiptType === "CANCEL" || state === "RELEASE_STOP_UNCHECKED"
                ? "취소"
                : "반품";
            const actions = exchange
              ? state === "RECEIPT"
                ? ["soldout", "withdraw"]
                : ["received"]
              : kind === "반품"
                ? state === "RETURNS_UNCHECKED"
                  ? ["received"]
                  : state === "VENDOR_WAREHOUSE_CONFIRM" && x.cancelCountSum > 0
                    ? ["approve"]
                    : []
                : [];
            result.push(
              ticket(a, exchange ? "exchange" : "return", {
                ref: exchange ? x.exchangeId : x.receiptId,
                kind,
                actions,
                at: x.createdAt,
                text: x.reasonCodeText || x.cancelReason || label,
                order: x.orderId,
                qty: x.cancelCountSum,
                refund:
                  kind === "반품" && state === "VENDOR_WAREHOUSE_CONFIRM" && x.preRefund === false
                    ? "환불 승인 전 · 입고 완료"
                    : "",
                state: kind === "취소" && state === "RETURNS_UNCHECKED" ? "취소 요청" : label,
              }),
            );
          }
          if (!r.nextToken) return result;
          ensure(nextToken !== r.nextToken);
          nextToken = r.nextToken;
        }
        throw new MarketError("페이지 확인 필요");
      };
    }
  }
  async function execute(t, action, message) {
    ensure(t.account === a.id && t.actions.includes(action), "허용되지 않은 처리");
    ensure(typeof message === "string" && message.length <= 1000);
    if (["reply", "reject", "hold"].includes(action))
      ensure(message.trim().length >= 2, "답변·사유 입력 필요");
    const write = (path, body, method = "POST") => call(path, {}, method, body);
    const { ref, source } = t;
    if (cafe) {
      if (source === "board") {
        ensure(staff && isIPv4(ip || ""));
        const content = message
          .replaceAll("&", "&amp;")
          .replaceAll("<", "&lt;")
          .replaceAll(">", "&gt;")
          .replaceAll("\n", "<br>");
        const r = await write("/boards/" + numberId(t.board) + "/articles", {
          shop_no: 1,
          requests: [
            {
              writer: staff,
              title: "문의에 대한 답변입니다.",
              content,
              client_ip: ip,
              reply_article_no: numberId(ref),
              reply: "T",
              reply_status: "C",
              secret: t.secret ? "T" : "F",
              reply_mail: "N",
            },
          ],
        });
        ensure(r.articles?.[0]?.article_no);
      } else if (source === "urgent") {
        ensure(staff);
        const r = await write("/urgentinquiry/" + numberId(ref) + "/reply", {
          shop_no: 1,
          request: { user_id: staff, status: "T", content: message },
        });
        ensure(r.reply?.article_no);
      } else {
        ensure(action === "reject" && t.order);
        const route = {
          cancel: "cancellationrequests",
          return: "returnrequests",
          exchange: "exchangerequests",
        }[source];
        ensure(route);
        const r = await write(
          "/" + route,
          {
            shop_no: 1,
            requests: [
              {
                order_id: t.order,
                order_item_code: [ref],
                undone: "T",
                reason_type: "I",
                reason: message,
                reject_reason: message,
                display_reject_reason: "F",
              },
            ],
          },
          "PUT",
        );
        ensure(r[route]?.[0]?.undone === "T");
      }
    } else if (smart) {
      ensure(/^\d+$/.test(ref));
      if (source === "qna") await write("/contents/qnas/" + ref, { commentContent: message }, "PUT");
      else if (source === "customer") {
        const r = await write("/pay-merchant/inquiries/" + ref + "/answer", { answerComment: message });
        ensure(r?.data?.inquiryCommentNo);
      } else {
        const name = source === "return" ? "Return" : "Exchange";
        const suffix = {
          approve: "approve",
          reject: "reject",
          hold: "holdback",
          received: "collect/approve",
        }[action];
        ensure(suffix);
        const body =
          action === "reject"
            ? { ["reject" + name + "Reason"]: message }
            : action === "hold"
              ? { holdbackClassType: "ETC", ["holdback" + name + "DetailReason"]: message }
              : undefined;
        const r = await write(
          "/pay-order/seller/product-orders/" + ref + "/claim/" + source + "/" + suffix,
          body,
        );
        ensure(r?.traceId && !r.data?.failProductOrderInfos?.length && r.data?.success !== false);
      }
    } else {
      const vendorId = a.vendor,
        base = "v4/vendors/:vendor/";
      if (action === "reply") {
        ensure(staff);
        const center = source === "callCenterInquiries";
        const body = { vendorId, content: message, replyBy: staff };
        if (center) {
          ensure(t.parent);
          Object.assign(body, { inquiryId: ref, parentAnswerId: String(t.parent) });
        }
        await write(base + source + "/" + numberId(ref) + "/replies", body);
      } else if (source === "exchange") {
        const received = action === "received";
        await write(
          base + "exchangeRequests/" + numberId(ref) + (received ? "/receiveConfirmation" : "/rejection"),
          received
            ? { vendorId, exchangeId: numberId(ref) }
            : {
                vendorId,
                exchangeId: ref,
                exchangeRejectCode: action === "soldout" ? "SOLDOUT" : "WITHDRAW",
              },
          "PATCH",
        );
      } else {
        const approve = action === "approve";
        await write(
          base + "returnRequests/" + numberId(ref) + (approve ? "/approval" : "/receiveConfirmation"),
          { vendorId, receiptId: numberId(ref), ...(approve ? { cancelCount: numberId(t.qty) } : {}) },
          "PATCH",
        );
      }
    }
  }
  return { tasks, execute };
}
module.exports = { client, digest, MarketError, ticket };
