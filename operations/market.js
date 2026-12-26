"use strict";
const { randomBytes, timingSafeEqual, createHmac } = require("node:crypto");
const { slots } = require("./connections");
const { client, digest, MarketError, ticket } = require("./market-api");
const interval = 120000;
const errorLabel = (e) => (e instanceof MarketError ? e.message : "응답 확인 필요");
function marketService(db, vault, env, request = fetch) {
  const pending = new Map(),
    busy = new Map(),
    cache = new Map();
  const relay = env.MARKET_RELAY_SECRET?.length >= 32 && vault.enabled;
  const relayKey = relay ? digest(["cafe24-relay-v1", env.MARKET_RELAY_SECRET]) : null;
  const outbound = new Map(),
    leased = new Map();
  const dispatch = relay && env.MARKET_RELAY_WRITES === "true";
  const sections = {
    board: "게시판·상품 Q&A",
    urgent: "1:1 문의",
    cancel: "취소",
    return: "반품",
    exchange: "교환",
    refund: "환불",
  };
  const lastRelay = () => vault.marketRead("suite");
  let linked = relay ? lastRelay() : null;
  function receive(text, signature) {
    if (
      !relay ||
      !/^[a-f0-9]{64}$/.test(signature || "") ||
      !timingSafeEqual(
        createHmac("sha256", env.MARKET_RELAY_SECRET).update(text).digest(),
        Buffer.from(signature, "hex"),
      )
    )
      return 403;
    try {
      const { at, payload, checks, worker, results } = JSON.parse(text);
      if (!Number.isSafeInteger(at) || Math.abs(Date.now() - at) > 90000 || at <= (linked?.at || 0))
        return 409;
      if (results) {
        if (!dispatch || !enabled || !Array.isArray(results)) return 403;
        for (const r of results) {
          const job = leased.get(r.lease);
          if (job && job.until >= Date.now() && r.accepted === true) complete.run(job.id);
          leased.delete(r.lease);
        }
        return 200;
      }
      const working = !!(dispatch && enabled && worker?.active === true);
      const snapshot = { at, fp: relayKey, shops: {}, working },
        stamp = new Date(at).toISOString();
      if (checks && Number.isSafeInteger(checks.at) && checks.at <= at && at - checks.at < 86400000) {
        snapshot.checks = {
          at: checks.at,
          naverIP: checks.naverIP === true,
          signature: ["A00436894", "A01302162"].includes(checks.signature) ? checks.signature : null,
        };
      }
      for (const [id, values] of Object.entries(payload)) {
        const a = slots.find((x) => x.id === id && x.id.startsWith("cafe24_"));
        if (!a || !values) return 400;
        const parts = {},
          old = linked?.fp === relayKey ? linked.shops[id]?.parts : {};
        for (const [source, name] of Object.entries(sections)) {
          const rows = values[source];
          if (!Array.isArray(rows)) {
            parts[name] = {
              ...old?.[name],
              error: { 401: "재인증 필요", 403: "권한 부족", 429: "호출 한도 초과" }[rows] || "수집 실패",
            };
            continue;
          }
          const qa = source === "board" || source === "urgent";
          parts[name] = {
            at: stamp,
            items: rows.map((x) =>
              ticket(a, source, {
                ref: qa ? x.article_no : source === "refund" ? x.refund_code : x.ref,
                board: x.board,
                revision: x.revision,
                secret: x.secret,
                actions:
                  working && /^[a-f0-9]{64}$/.test(x.revision || "")
                    ? qa
                      ? !x.answered &&
                        values.permissions?.[1] &&
                        values.operatorAvailable &&
                        (source !== "board" || worker.board === true)
                        ? ["reply"]
                        : []
                      : source !== "refund" && values.permissions?.[3]
                        ? ["reject"]
                        : []
                    : [],
                order: x.order_id,
                at: x.at || x.created_date || x.start_date || x.accepted_refund_date,
                kind: qa ? null : name,
                text: x.text || name + " 대기",
                state: qa
                  ? x.answered
                    ? "답변 완료"
                    : "답변 대기"
                  : name + (source === "refund" ? " 대기" : " 요청"),
              }),
            ),
          };
        }
        snapshot.shops[id] = { parts, at: stamp, fp: relayKey, relay: true, permissions: values.permissions };
      }
      if (!Object.keys(snapshot.shops).length) return 400;
      vault.marketWrite("suite", snapshot);
      linked = snapshot;
      return 200;
    } catch {
      return 400;
    }
  }
  function lease(text) {
    if (!dispatch || !enabled || !linked?.working || JSON.parse(text).at !== linked.at) return {};
    for (const [nonce, v] of leased) if (v.until < Date.now()) leased.delete(nonce);
    const jobs = [];
    for (const [id, job] of outbound) {
      const { a, t, action, message, until } = job;
      outbound.delete(id);
      const data = current(a),
        part = data?.parts[t.part];
      if (
        until < Date.now() ||
        !data?.relay ||
        !part ||
        part.error ||
        !part.items.some((x) => x.id === t.id && x.version === t.version && x.actions.includes(action))
      )
        continue;
      const nonce = randomBytes(24).toString("hex");
      leased.set(nonce, { id, until: Date.now() + 240000 });
      jobs.push({
        lease: nonce,
        account: a.id,
        source: t.source,
        revision: t.revision,
        action,
        message,
        until,
      });
      if (jobs.length >= 5) break;
    }
    return { jobs };
  }
  let closed = false,
    timer;
  const enabled =
    vault.enabled &&
    typeof env.MARKET_APPROVAL_SECRET === "string" &&
    env.MARKET_APPROVAL_SECRET.trim().length >= 24;
  db.exec(
    "CREATE TABLE IF NOT EXISTS market_actions (action_id TEXT PRIMARY KEY, state TEXT NOT NULL, created_at TEXT NOT NULL)",
  );
  const prior = db.prepare("SELECT state FROM market_actions WHERE action_id=?");
  const reserve = db.prepare("INSERT OR IGNORE INTO market_actions VALUES(?, 'checking', ?)");
  const complete = db.prepare("UPDATE market_actions SET state='accepted' WHERE action_id=?");
  function identity(a) {
    if (!vault.enabled || a.hold) return null;
    const creds = vault.resolve("api_" + a.id);
    if (!creds) return null;
    const key = "CONNECT_" + a.id.toUpperCase();
    return {
      creds,
      fp: digest([
        a.id,
        creds,
        a.vendor,
        env[key + "_BOARDS"],
        env[key + "_OPERATOR"],
        env[key + "_CLIENT_IP"],
      ]),
    };
  }
  function current(a) {
    const auth = identity(a);
    if (!auth) return relay && linked?.fp === relayKey ? linked.shops[a.id] || null : null;
    if (!cache.has(a.id)) cache.set(a.id, vault.marketRead(a.id));
    const data = cache.get(a.id);
    return auth.fp === data?.fp ? data : null;
  }
  function status(a) {
    const c = current(a),
      v = vault.status("api_" + a.id),
      key = "CONNECT_" + a.id.toUpperCase();
    const diagnosis =
      linked?.checks && linked.fp === relayKey && Date.now() - linked.checks.at < 86400000
        ? linked.checks
        : null;
    const missing = a.hold
      ? "매장명 확인 필요"
      : !vault.enabled
        ? "보관함 잠김"
        : v.managed && !v.configured
          ? "인증 정보 일부 누락"
          : !v.configured
            ? env[key]
              ? "기존 인증 형식 확인"
              : a.vendor
                ? diagnosis?.signature === a.vendor
                  ? "인증 서명 오류"
                  : "키 필요"
                : a.id.startsWith("smart")
                  ? "커머스 API 키 필요"
                  : "OAuth 미등록"
            : busy.has(a.id)
              ? "조회 중"
              : "조회 전";
    const tasks = Object.entries(c?.parts || {}),
      ok = tasks.filter(([, p]) => !p.error).length;
    const stale = !!c && Date.now() - Date.parse(c.at) > 3 * interval;
    const errors = tasks.filter(([, p]) => p.error).map(([label, p]) => ({ label, error: p.error }));
    const full = !!ok && ok === tasks.length && !stale;
    const details = errors.map((x) => x.label + " · " + x.error).join(" / ");
    const attention = c?.relay
      ? c.permissions?.[0] === false
        ? "게시판 재인증 필요"
        : linked?.working && dispatch && enabled && c.permissions?.[1]
          ? "기존 OAuth · 승인 후 실행"
          : "기존 OAuth · 조회 전용"
      : !v.configured || a.hold
        ? ""
        : a.vendor && !env[key + "_OPERATOR"]
          ? "답변용 Wing ID 필요"
          : a.id.startsWith("cafe") && (!env[key + "_OPERATOR"] || !env[key + "_CLIENT_IP"])
            ? "답변용 운영자·IP 확인"
            : "";
    return {
      id: a.id,
      group: a.group,
      name: a.vendor || a.name,
      relay: !!c?.relay,
      qa: !stale && tasks.some(([k]) => /문의|Q&A/.test(k)) && !errors.some((e) => /문의|Q&A/.test(e.label)),
      claims:
        !stale &&
        tasks.some(([k]) => !/문의|Q&A|인증/.test(k)) &&
        !errors.some((e) => !/문의|Q&A|인증/.test(e.label)),
      full,
      twoFactorRequired: !stale && errors.some((x) => x.error === "2FA 필요"),
      partial: !!ok && !full && !stale,
      at: c?.at || null,
      label: !c
        ? missing
        : stale
          ? "갱신 지연"
          : full
            ? "조회 성공"
            : ok
              ? "일부 조회"
              : errors[0]?.error || "조회 전",
      details,
      attention,
      count: ok ? new Set(tasks.flatMap(([, p]) => (p.error ? [] : p.items.map((t) => t.id)))).size : null,
    };
  }
  async function pull(a, auth) {
    const at = new Date().toISOString(),
      parts = {},
      before = current(a);
    try {
      const api = await client(a, auth.creds, env, request);
      for (const [name, fn] of Object.entries(api.tasks)) {
        if (closed || identity(a)?.fp !== auth.fp) return;
        const prior = before?.parts[name];
        if (
          a.id.startsWith("smart") &&
          name === "주문 클레임" &&
          prior && !prior.error &&
          Date.now() - Date.parse(prior.at) < 15 * 60000
        ) {
          parts[name] = prior;
          continue;
        }
        try {
          parts[name] = { items: await fn(), at };
        } catch (e) {
          parts[name] = { ...before?.parts[name], error: errorLabel(e) };
          if (/인증 만료|호출 한도|2FA 필요/.test(parts[name].error)) {
            for (const k of Object.keys(api.tasks))
              parts[k] ??= { ...before?.parts[k], error: parts[name].error };
            break;
          }
        }
      }
    } catch (e) {
      for (const [k, p] of Object.entries(before?.parts || {})) parts[k] = { ...p, error: errorLabel(e) };
      if (!Object.keys(parts).length) parts["인증"] = { error: errorLabel(e) };
    }
    if (closed || identity(a)?.fp !== auth.fp) return;
    const data = { at, fp: auth.fp, parts };
    vault.marketWrite(a.id, data);
    cache.set(a.id, data);
  }
  function syncOne(a) {
    const auth = identity(a);
    if (!auth) return;
    if (busy.has(a.id)) return busy.get(a.id);
    const job = pull(a, auth).finally(() => busy.delete(a.id));
    busy.set(a.id, job);
    return job;
  }
  async function sync(id) {
    const work = slots.filter((a) => (!id || id === a.id) && identity(a));
    const worker = async () => {
      while (!closed && work.length) await syncOne(work.shift());
    };
    await Promise.all([worker(), worker(), worker()]);
  }
  function schedule() {
    if (closed || timer || !vault.enabled) return;
    timer = setTimeout(async () => {
      try {
        await sync();
      } catch {
      } finally {
        timer = null;
        schedule();
      }
    }, interval);
    timer.unref();
  }
  function rows(a) {
    const c = current(a),
      out = new Map();
    if (!c) return [];
    for (const [part, p] of Object.entries(c.parts)) {
      for (const t of p.items || []) {
        const stale = !!p.error || Date.now() - Date.parse(p.at) > 3 * interval;
        const id = digest([a.id, t.id, t.version]);
        const result = prior.get(id)?.state;
        if (result === "accepted") continue;
        if (out.has(t.id) && !out.get(t.id).stale) continue;
        out.set(t.id, {
          ...t,
          part,
          market: true,
          stale,
          uncertain: !!result,
          actionId: id,
          actions:
            stale || result || (c.relay && (!dispatch || !enabled || !linked.working)) ? [] : t.actions,
        });
      }
    }
    return [...out.values()];
  }
  function combine(feed) {
    const accounts = slots.filter((a) => !a.hold).map(status),
      tickets = slots.flatMap(rows);
    if (tickets.length || accounts.some((x) => x.full || x.partial)) {
      const keys = new Set(tickets.map((t) => JSON.stringify([t.account, t.id])));
      feed.tickets = [
        ...tickets,
        ...(feed.tickets || []).filter((t) => !keys.has(JSON.stringify([t.account, t.id]))),
      ].sort((a, b) => b.at.localeCompare(a.at));
    }
    feed.market = {
      accounts,
      enabled,
      interval,
      active: !!busy.size,
      naverIP: !!(
        linked?.fp === relayKey &&
        linked?.checks?.naverIP &&
        Date.now() - linked.checks.at < 86400000
      ),
    };
    return feed;
  }
  const find = (a, input) =>
    a &&
    rows(a).find((t) => t.id === input.id && t.version === input.version && t.actions.includes(input.action));
  function prepare(input, sid) {
    if (!enabled) return { status: 403 };
    const a = slots.find((s) => s.id === input.account),
      t = find(a, input);
    if (!t) return { status: 409 };
    const message = typeof input.message === "string" ? input.message.trim() : "";
    if (message.length > 1000 || (["reply", "hold", "reject"].includes(input.action) && message.length < 2))
      return { status: 400 };
    const token = randomBytes(24).toString("hex");
    for (const [k, v] of pending) if (v.sid === sid || v.until < Date.now()) pending.delete(k);
    pending.set(token, { sid, until: Date.now() + 90000, a, action: input.action, message, t });
    return {
      status: 200,
      body: {
        token,
        action: input.action,
        account: a.vendor || a.name,
        order: t.order,
        ref: t.ref,
        message,
        state: t.state,
        relay: !!current(a)?.relay,
      },
    };
  }
  async function confirm(input, sid, active) {
    if (!enabled) return { status: 403 };
    const intent = pending.get(input.token);
    if (!intent || intent.sid !== sid || intent.until < Date.now()) return { status: 409 };
    pending.delete(input.token);
    if (
      typeof input.approval !== "string" ||
      !timingSafeEqual(Buffer.from(digest(input.approval)), Buffer.from(digest(env.MARKET_APPROVAL_SECRET)))
    )
      return { status: 403 };
    const { a, t, action, message } = intent,
      auth = identity(a);
    if (!active() || prior.get(t.actionId)) return { status: 409 };
    if (!auth) {
      if (!dispatch || !linked?.working || !current(a)?.relay || !find(a, { ...t, action }) || !t.revision)
        return { status: 409 };
      for (const [id, j] of outbound) if (j.until < Date.now()) outbound.delete(id);
      if (outbound.size >= 5 || !reserve.run(t.actionId, new Date().toISOString()).changes)
        return { status: 409 };
      outbound.set(t.actionId, { a, t, action, message, until: Date.now() + 240000 });
      return { status: 200, body: { queued: true } };
    }
    let api;
    try {
      api = await client(a, auth.creds, env, request);
      const live = (await api.tasks[t.part]()).find(
        (x) => x.id === t.id && x.version === t.version && x.actions.includes(action),
      );
      if (
        !live ||
        !active() ||
        intent.until < Date.now() ||
        identity(a)?.fp !== auth.fp ||
        !find(a, { ...t, action })
      )
        return { status: 409 };
    } catch {
      return { status: 503 };
    }
    if (!reserve.run(t.actionId, new Date().toISOString()).changes) return { status: 409 };
    try {
      await api.execute(t, action, message);
      complete.run(t.actionId);
      return { status: 200, body: { accepted: true } };
    } catch {
      return { status: 502 };
    }
  }
  return {
    combine,
    receive,
    lease,
    sync,
    prepare,
    confirm,
    start() {
      schedule();
      sync().catch(() => {});
    },
    close() {
      closed = true;
      clearTimeout(timer);
      pending.clear();
      outbound.clear();
      leased.clear();
      cache.clear();
    },
  };
}
module.exports = { marketService };
