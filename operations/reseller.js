"use strict";
const { randomBytes, createHash } = require("node:crypto");
const { execFile } = require("node:child_process");
const { join } = require("node:path");
const { check, field, kst } = require("./domain");
const { slots } = require("./connections");
const sheet = "1bJVqmoFohX0DHvwKPCYNi0FGiu5tEk39xa9t8SMzRFg";
const sources = { bulk: "다량구매자", blacklist: "블랙리스트", orders: "주문수집" };
const tabs = ["suspects", "all", "bulk", "orders", "blacklist", "matches", "clusters", "released"];
const hash = (x) => createHash("sha256").update(JSON.stringify(x)).digest("hex");
function verify(data) {
  check(
    ["brand", "sheets"].includes(data?.mode) &&
      Number.isSafeInteger(data.at) &&
      data.at > 0 &&
      data.at <= Date.now() + 60000,
  );
  check(Array.isArray(data.rows) && data.rows.length > 0 && data.rows.length <= 80000);
  const ids = new Set(),
    black = new Set();
  const counts = { bulk: 0, blacklist: 0, orders: 0 };
  for (const r of data.rows) {
    check(
      Object.hasOwn(sources, r.source) &&
        Number.isSafeInteger(r.row) &&
        r.row >= 2 &&
        r.id === r.source + ":" + r.row &&
        !ids.has(r.id),
    );
    check(Number.isSafeInteger(r.base) && r.base >= 0 && r.base <= 100 && Array.isArray(r.reasons));
    check(
      /^[a-f0-9]{40}$/.test(r.uid) &&
        Array.isArray(r.links) &&
        r.links.every((k) => /^[ap][a-f0-9]{40}$/.test(k)),
    );
    check(!r.order || /^[a-zA-Z0-9._-]{1,96}$/.test(r.order));
    check(!r.account || slots.some((a) => !a.hold && a.id === r.account));
    check(
      Object.keys(r).every((k) =>
        [
          "id",
          "source",
          "row",
          "brand",
          "product",
          "channel",
          "qty",
          "date",
          "cluster",
          "reasons",
          "base",
          "links",
          "uid",
          "matched",
          "firstParty",
          "order",
          "account",
        ].includes(k),
      ),
    );
    if (r.source === "blacklist") for (const k of r.links) black.add(k);
    ids.add(r.id);
    counts[r.source]++;
  }
  for (const k of Object.keys(sources)) check(counts[k] === data.counts[k]);
  let suspects = 0;
  for (const r of data.rows) {
    const hit = r.source === "blacklist" || r.links.some((k) => black.has(k));
    check(hit === r.matched);
    if (r.source !== "blacklist" && (hit || r.base >= 30)) suspects++;
  }
  return { total: ids.size, suspects, counts };
}
async function fetchTabs(env) {
  const info = JSON.parse(env.GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON);
  check(info.type === "service_account" && info.client_email && info.private_key);
  const { JWT } = require("google-auth-library");
  const auth = new JWT({
    email: info.client_email,
    key: info.private_key,
    scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"],
  });
  const url = new URL("https://sheets.googleapis.com/v4/spreadsheets/" + sheet + "/values:batchGet");
  for (const name of Object.values(sources)) url.searchParams.append("ranges", "'" + name + "'!A1:Z");
  const authHeader = await auth.getRequestHeaders();
  const response = await fetch(url, {
    headers: authHeader,
    redirect: "error",
    signal: AbortSignal.timeout(60000),
  });
  check(response.ok);
  const data = await response.json();
  check(data.spreadsheetId === sheet && data.valueRanges.length === 3);
  return Object.fromEntries(
    Object.values(sources).map((name, i) => {
      const range = data.valueRanges[i];
      check(range.range.split("!")[0].replaceAll("'", "") === name && range.values?.length);
      return [name, range.values];
    }),
  );
}
function score(input) {
  return new Promise((resolve, reject) => {
    const proc = execFile(
      process.platform === "win32" ? "python" : "python3",
      ["-B", join(__dirname, "reseller-sync.py")],
      {
        windowsHide: true,
        timeout: 115000,
        maxBuffer: 32 * 1024 * 1024,
        encoding: "utf8",
        env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot || "", PYTHONUTF8: "1" },
      },
      (err, out) => {
        if (err) return reject(Error("수집 형식 확인"));
        try {
          resolve(JSON.parse(out));
        } catch {
          reject(Error("집계 확인"));
        }
      },
    );
    proc.stdin.on("error", () => {});
    proc.stdin.end(JSON.stringify(input));
  });
}
function derive(data, changes) {
  const overrides = new Map(changes.map((c) => [c.uid, c.block]));
  const register = new Map();
  for (const r of data.rows) {
    if (overrides.get(r.uid) ?? r.source === "blacklist")
      for (const key of r.links) {
        if (!register.has(key)) register.set(key, new Set());
        register.get(key).add(r.id);
      }
  }
  const rows = data.rows
    .map((r) => {
      const listed = overrides.get(r.uid) ?? r.source === "blacklist";
      const related = [...new Set(r.links.flatMap((k) => [...(register.get(k) || [])]))].filter(
        (id) => id !== r.id,
      );
      const hit = listed || related.length > 0;
      const score = hit ? 100 : r.base;
      return {
        ...r,
        score,
        listed,
        related,
        hit,
        released: overrides.get(r.uid) === false,
        reasons: [...r.reasons, ...(hit ? ["블랙리스트 일치"] : [])],
        suspect: r.source !== "blacklist" && score >= 30,
      };
    })
    .sort((a, b) => b.score - a.score || b.date.localeCompare(a.date) || a.row - b.row);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const all = new Set(rows.map((r) => r.uid));
  const clusters = new Map();
  for (const r of rows) if (r.cluster) clusters.set(r.cluster, (clusters.get(r.cluster) || 0) + 1);
  return {
    rows,
    byId,
    clusters,
    counts: {
      total: rows.length,
      bulk: data.counts.bulk,
      orders: data.counts.orders,
      blacklist: rows.filter((r) => r.listed).length,
      original: data.counts.blacklist,
      matches: rows.filter((r) => r.source !== "blacklist" && r.hit).length,
      suspects: rows.filter((r) => r.suspect).length,
      clusters: clusters.size,
      firstParty: rows.filter((r) => r.firstParty).length,
      released: rows.filter((r) => r.released).length,
      mapped: rows.filter((r) => r.order && r.account).length,
      unmatched: [...overrides.keys()].filter((k) => !all.has(k)).length,
    },
  };
}
function resellerService(vault, env, markets, adapters = {}) {
  const intents = new Map();
  let cache = null,
    busy = false,
    closed = false,
    timer;
  const configured = !!env.GOOGLE_SHEETS_SERVICE_ACCOUNT_JSON?.trim(),
    geo = !!env.KAKAO_LOCAL_REST_API_KEY?.trim();
  function current() {
    if (!vault.enabled) return null;
    const rev = vault.resellerRevision("data"),
      auditRev = vault.resellerRevision("audit");
    if (!rev) return null;
    if (cache?.version === rev + "-" + auditRev) return cache;
    const data = vault.resellerRead("data"),
      changes = vault.resellerRead("audit") || [];
    verify(data);
    cache = { data, changes, version: rev + "-" + auditRev, auditRev, ...derive(data, changes) };
    return cache;
  }
  function status() {
    const state = current(),
      d = state?.data,
      attempt = vault.enabled ? vault.resellerRead("sync") : null;
    return {
      counts: state?.counts || null,
      at: d?.at || null,
      latest: d?.latest || "",
      mode: d?.mode || null,
      version: state?.version || "",
      busy,
      configured,
      geo,
      geocoded: d?.geocoded || 0,
      buildings: d?.buildings || 0,
      sheetsState: !vault.enabled
        ? "보관함 잠김"
        : !configured
          ? "미연결 · 읽기 계정 필요"
          : attempt?.failed
            ? "동기화 실패"
            : d?.mode === "sheets" && Date.now() - d.at < 26 * 3600000
              ? "자동 동기화 중"
              : busy
                ? "조회 중"
                : "연결 확인 필요",
      geoState: !geo
        ? "미연결 · 좌표 키 필요"
        : d?.geoState === "verified"
          ? "좌표 응답 확인"
          : d?.geoState === "failed"
            ? "좌표 조회 실패"
            : "연결 확인 필요",
      autoCancel: false,
    };
  }
  function expose(r, s) {
    const { uid, links, matched, order, account, related, ...allowed } = r;
    return {
      ...allowed,
      canList: !!links.length,
      related: related.slice(0, 8),
      groupSize: s.clusters.get(r.cluster) || 0,
    };
  }
  function query({ tab = "suspects", q = "", brand = "", page = 1 }) {
    const s = current();
    if (!s) return null;
    check(tabs.includes(tab) && Number.isInteger(page) && page >= 1);
    const term = field(q).toLowerCase();
    const selected = s.rows
      .filter((r) => !brand || r.brand === brand)
      .filter(
        (r) =>
          ({
            suspects: r.suspect,
            orders: r.source === "orders",
            all: true,
            matches: r.source !== "blacklist" && r.hit,
            blacklist: r.listed,
            bulk: r.source === "bulk",
            clusters: !!r.cluster,
            released: r.released,
          })[tab] &&
          (!term ||
            [r.brand, r.product, r.channel, r.id, r.cluster, ...r.reasons].some((v) =>
              v.toLowerCase().includes(term),
            )),
      );
    if (tab === "clusters")
      selected.sort(
        (a, b) => s.clusters.get(b.cluster) - s.clusters.get(a.cluster) || a.cluster.localeCompare(b.cluster),
      );
    const pages = Math.max(1, Math.ceil(selected.length / 30));
    page = Math.min(pages, page);
    return {
      version: s.version,
      page,
      pages,
      total: selected.length,
      brands: [...new Set(s.rows.map((r) => r.brand).filter(Boolean))].sort(),
      rows: selected.slice((page - 1) * 30, page * 30).map((r) => expose(r, s)),
    };
  }
  function candidate(r, s) {
    if (
      !r.order ||
      !r.suspect ||
      !r.account ||
      r.source !== "orders" ||
      s.data.mode !== "sheets" ||
      Date.now() - s.data.at > 86400000
    )
      return null;
    if (s.rows.filter((x) => x.order === r.order && x.account === r.account).length !== 1) return null;
    const feed = markets.combine({ tickets: [] });
    if (!feed.market.enabled) return null;
    const matches = feed.tickets.filter(
      (x) =>
        x.market &&
        x.account === r.account &&
        x.order === r.order &&
        x.source === "cancel" &&
        !x.stale &&
        !x.uncertain &&
        x.actions.includes("approve"),
    );
    return matches.length === 1 ? matches[0] : null;
  }
  function detail({ id, version }) {
    const s = current(),
      r = s?.byId.get(id);
    if (!r || s.version !== version) return null;
    const related = r.related.slice(0, 12).map((key) => {
      const x = s.byId.get(key);
      return { id: key, row: x.row, source: x.source };
    });
    const changes = s.changes
      .filter((c) => c.uid === r.uid)
      .slice(-5)
      .reverse()
      .map(({ at, block }) => ({ at, block }));
    const ticket = candidate(r, s);
    const gid = { bulk: 0, blacklist: 1617587966, orders: 545896595 }[r.source];
    return {
      ...expose(r, s),
      sourceUrl:
        "https://docs.google.com/spreadsheets/d/" +
        sheet +
        "/edit#gid=" +
        gid +
        "&range=A" +
        r.row +
        ":G" +
        r.row,
      related,
      changes,
      cancel: ticket ? { order: ticket.order, ref: ticket.ref, state: ticket.state } : null,
    };
  }
  function prepare({ id, version, action }, sid) {
    const s = current(),
      r = s?.byId.get(id);
    if (!r || s.version !== version) return null;
    const ticket = action === "cancel" ? candidate(r, s) : null;
    if (
      action === "cancel"
        ? !ticket
        : !["block", "release"].includes(action) ||
          r.listed === (action === "block") ||
          (!r.links.length && action === "block")
    )
      return null;
    const token = randomBytes(24).toString("hex");
    const affected =
      action === "cancel"
        ? 1
        : s.rows.filter((x) => x.uid === r.uid || r.links.some((k) => x.links.includes(k))).length;
    for (const [k, i] of intents) if (i.sid === sid || i.until < Date.now()) intents.delete(k);
    intents.set(token, {
      id,
      version,
      sid,
      action,
      until: Date.now() + 90000,
      target: ticket && hash([ticket.id, ticket.version, ticket.account, ticket.order]),
    });
    return {
      token,
      action,
      affected,
      order: ticket?.order,
      ref: ticket?.ref,
      product: ticket?.text || r.product,
      source: r.source,
      row: r.row,
      brand: r.brand,
    };
  }
  async function confirm({ token, ack, approval }, sid, active) {
    const i = intents.get(token);
    if (!i || i.sid !== sid) return { status: 409 };
    intents.delete(token);
    const s = current(),
      r = s?.byId.get(i.id);
    if (!r || s.version !== i.version || !active() || i.until < Date.now() || ack !== true)
      return { status: 409 };
    if (i.action === "cancel") {
      const t = candidate(r, s);
      if (!t || i.target !== hash([t.id, t.version, t.account, t.order])) return { status: 409 };
      const review = markets.prepare({ ...t, action: "approve", message: "" }, sid);
      if (review.status !== 200) return review;
      return markets.confirm(
        { token: review.body.token, approval },
        sid,
        () => active() && current()?.version === i.version && i.until >= Date.now(),
      );
    }
    const change = { uid: r.uid, block: i.action === "block", at: Date.now(), source: r.id };
    if (!vault.resellerWrite("audit", [...s.changes, change], s.auditRev)) return { status: 409 };
    return { status: 200, body: { saved: true } };
  }

  async function refresh(manual = false) {
    if (!configured || busy || closed || !vault.enabled) return false;
    const old = current(),
      last = vault.resellerRead("sync");
    if (last && Date.now() - last.at < (manual ? 60000 : geo ? 3600000 : 86400000)) return false;
    const rev = vault.resellerRevision("data"),
      logRev = vault.resellerRevision("sync");
    busy = true;
    try {
      let key = vault.resellerRead("key");
      if (!key) {
        key = randomBytes(32).toString("hex");
        check(vault.resellerWrite("key", key, 0));
      }
      const tabs = await (adapters.resellerFetch || fetchTabs)(env);
      if (closed) return false;
      const data = await score({
        tabs,
        known: old?.data.known || {},
        catalog: old?.data.catalog || {},
        mapping: JSON.parse(env.RESELLER_SHOPS || "{}"),
        key,
        geoKey: env.KAKAO_LOCAL_REST_API_KEY || "",
        geoCache: old?.data.geoCache || {},
        today: kst(),
        at: Date.now(),
      });
      if (closed) return false;
      verify(data);
      if (old) {
        for (const k of ["bulk", "blacklist"]) check(!old.data.counts[k] || data.counts[k] > 0);
        check(data.latest >= old.data.latest);
      }
      check(vault.resellerWrite("data", data, rev));
      vault.resellerWrite("sync", { at: Date.now(), failed: false }, logRev);
      return true;
    } catch {
      if (!closed) vault.resellerWrite("sync", { at: Date.now(), failed: true }, logRev);
      return false;
    } finally {
      busy = false;
    }
  }
  return {
    status,
    query,
    detail,
    prepare,
    confirm,
    refresh,
    start() {
      if (configured && vault.enabled) {
        const run = () => refresh().catch(() => {});
        run();
        timer = setInterval(run, 600000);
        timer.unref();
      }
    },
    close() {
      closed = true;
      clearInterval(timer);
      intents.clear();
      cache = null;
    },
  };
}
module.exports = { verify, score, resellerService };
