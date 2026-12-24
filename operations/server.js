"use strict";
const { createServer } = require("node:http");
const { DatabaseSync } = require("node:sqlite");
const { randomBytes, randomUUID, scryptSync, scrypt, timingSafeEqual } = require("node:crypto");
const { promisify } = require("node:util");
const { join, resolve } = require("node:path");
const { existsSync, mkdirSync, readFileSync } = require("node:fs");
const { read, integer, field, check, feeds, inventory, kst } = require("./domain");
const { openVault } = require("./vault");
const { channelService } = require("./channel");
const { marketService } = require("./market");
const { resellerService } = require("./reseller");
const { registry } = require("./connections");
const { stockSource } = require("./stock-source");
const { purchase, ticketDraft, reviewQueue, kinds, aiDraft } = require("./workflow");
const { types: documentTypes, build } = require("./documents");
const root = resolve(__dirname, "..");
const minAdminLength = 4;
const initialLoginError = `ADMIN_USER 및 ${minAdminLength}자 이상 ADMIN_PASSWORD가 필요합니다.`;
const assets = new Map([
  ["/", "index.html"],
  ["/login", "index.html"],
  ["/login/", "index.html"],
  ["/app.js", "app.js"],
  ["/desk.js", "desk.js"],
  ["/markets.js", "markets.js"],
  ["/reseller.js", "reseller.js"],
  ["/reseller.css", "reseller.css"],
  ["/desk.css", "desk.css"],
  ["/pdf.mjs", "../node_modules/pdfjs-dist/build/pdf.min.mjs"],
  ["/pdf.worker.mjs", "../node_modules/pdfjs-dist/build/pdf.worker.min.mjs"],
  ["/style.css", "style.css"],
  ["/font.woff2", "PretendardVariable.woff2"],
  ["/font-license", "Pretendard-LICENSE.txt"],
]);
const types = {
  html: "text/html; charset=utf-8",
  css: "text/css",
  js: "text/javascript",
  mjs: "text/javascript",
  woff2: "font/woff2",
  txt: "text/plain",
  png: "image/png",
  gif: "image/gif",
};
const names = {
  아이뮨랩: "eyemyunlab",
  루마큐라: "eyemyunlab",
  키르메스: "kirmes",
  루메네르: "lumenere",
  업베이스: "upbase",
  순본담: "sunbondam",
  핀나이트랩: "finnightlab",
  백년뒤앤: "baeknyeon",
  누브릭: "nubrick",
};
function photo(p) {
  for (const ext of ["png", "gif"]) {
    const path = join(__dirname, "photos", p.code + "." + ext);
    if (existsSync(path)) return path;
  }
  const brand = Object.keys(names).find((x) => p.name.includes(x));
  if (brand) return join(root, "logos", names[brand] + ".png");
}
function privateModel(env) {
  if (!env.CONNECT_REPLY_AI) return undefined;
  const auth = env.CONNECT_REPLY_AI;
  return async (input) => {
    const response = await fetch("http://reply-ai.railway.internal:8080/draft", {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer " + auth },
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(15000),
      redirect: "error",
    });
    if (!response.ok) throw Error("초안 생성 실패");
    return (await response.json()).message;
  };
}
function createApp(env = process.env, adapters = { model: privateModel(env) }) {
  const production = env.NODE_ENV === "production" || !!env.RAILWAY_PROJECT_ID;
  const port = Number(env.PORT || 3480);
  const origin = env.APP_ORIGIN || (!production ? "http://127.0.0.1:" + port : "");
  if (
    !origin ||
    new URL(origin).origin !== origin ||
    (production && (!origin.startsWith("https://") || !env.PRIVATE_DIR))
  )
    throw Error("운영 시 HTTPS APP_ORIGIN과 PRIVATE_DIR가 필요합니다.");
  const dir = resolve(env.PRIVATE_DIR || join(__dirname, "private"));
  const hasInitialLogin =
    env.ADMIN_USER?.trim() &&
    typeof env.ADMIN_PASSWORD === "string" &&
    env.ADMIN_PASSWORD.trim() &&
    env.ADMIN_PASSWORD.length >= minAdminLength &&
    !/[\r\n]/.test(env.ADMIN_PASSWORD);
  if (!hasInitialLogin && !existsSync(join(dir, "settings.sqlite"))) throw Error(initialLoginError);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(dir, "settings.sqlite"));
  db.exec(`CREATE TABLE IF NOT EXISTS admin_credentials (
    id INTEGER PRIMARY KEY CHECK(id=1), username TEXT NOT NULL,
    salt BLOB NOT NULL CHECK(length(salt)=32), hash BLOB NOT NULL CHECK(length(hash)=64),
    revision INTEGER NOT NULL)`);
  const readAdmin = db.prepare("SELECT username,salt,hash,revision FROM admin_credentials WHERE id=1");
  const initial = readAdmin.get();
  if (!initial && !hasInitialLogin) {
    db.close();
    throw Error(initialLoginError);
  }
  // Keep bootstrap credentials out of SQLite until the administrator explicitly saves.
  const salt = initial ? null : randomBytes(32);
  const bootstrap = initial
    ? null
    : {
        username: env.ADMIN_USER,
        salt,
        hash: scryptSync(env.ADMIN_PASSWORD, salt, 64),
        revision: 0,
      };
  const admin = () => readAdmin.get() ?? bootstrap;
  const derive = promisify(scrypt);
  db.exec(
    "CREATE TABLE IF NOT EXISTS config (id INTEGER PRIMARY KEY, rev INTEGER NOT NULL, body TEXT NOT NULL)",
  );
  const seed = read(join(root, "suppliers.json"));
  db.prepare("INSERT OR IGNORE INTO config VALUES(1,0,?)").run(JSON.stringify({ ...seed, policies: {} }));
  const config = () => {
    const rec = db.prepare("SELECT * FROM config WHERE id=1").get();
    return { ...JSON.parse(rec.body), rev: rec.rev };
  };
  const sessions = new Map(),
    attempts = new Map();
  const cookie = (id, age) =>
    "hy_session=" +
    id +
    "; Path=/; HttpOnly; SameSite=Strict; Max-Age=" +
    age +
    (origin.startsWith("https:") ? "; Secure" : "");
  const vault = openVault(dir, env);
  const channel = channelService(vault, adapters.channelFetch);
  const markets = marketService(db, vault, env, adapters.marketFetch);
  const reseller = resellerService(vault, env, markets, adapters);
  const inbox = () => markets.combine(channel.combine(feeds(dir)));
  const queue = reviewQueue(db);
  // Renaming the single administrator must never grant approval privileges.
  const canApprove = !!env.OPS_APPROVER && env.OPS_APPROVER === env.ADMIN_USER;
  const stockFeed = stockSource(db, dir, root, adapters.stockFetch ?? (production ? fetch : null));
  const { snapshot, ingredients } = stockFeed;
  function save(input) {
    const c = config();
    if (input.rev !== c.rev) return false;
    if (input.type === "supplier") {
      const s = {
        name: field(input.name),
        phone: field(input.phone),
        email: field(input.email, 254),
        lead: integer(input.lead, 365, 1),
        moq: integer(input.moq, 1e8, 1),
      };
      check(s.name && (!s.email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s.email)));
      if (input.id) {
        const old = c.suppliers.find((x) => x.id === input.id);
        check(old);
        Object.assign(old, s);
      } else c.suppliers.push({ id: randomUUID(), ...s });
    } else if (input.type === "product") {
      check(snapshot().products.some((p) => p.code === input.code));
      check(input.supplierId === null || c.suppliers.some((s) => s.id === input.supplierId));
      c.products[input.code] = {
        ...c.products[input.code],
        supplierId: input.supplierId,
        cost: input.cost === null ? null : integer(input.cost, 1e9, 1),
        weeks: input.weeks === null ? null : integer(input.weeks, 52, 1),
        safety: input.safety === null ? null : integer(input.safety),
        moq: input.moq === null ? null : integer(input.moq, 1e8, 1),
      };
    } else if (input.type === "policy") {
      check(kinds.includes(input.kind));
      c.policies[input.kind] = field(input.body, 3000);
    } else if (input.type === "settings") {
      c.settings = { ...c.settings, weeks: integer(input.weeks, 52, 1), lead: integer(input.lead, 365, 1) };
    } else check(false);
    c.updatedAt = new Date().toISOString();
    return (
      db.prepare("UPDATE config SET rev=rev+1,body=? WHERE id=1 AND rev=?").run(JSON.stringify(c), c.rev)
        .changes === 1
    );
  }
  const server = createServer(async (req, res) => {
    res.setHeader("Cache-Control", "private, no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'; object-src 'none'",
    );
    if (production) res.setHeader("Strict-Transport-Security", "max-age=31536000");
    const json = (code, payload) => {
      res.writeHead(code, { "Content-Type": "application/json; charset=utf-8" });
      res.end(JSON.stringify(payload));
    };
    const file = (path) => {
      const b = readFileSync(path);
      res.writeHead(200, { "Content-Type": types[path.split(".").pop()] });
      res.end(b);
    };
    const path = req.url,
      post = req.method === "POST";
    try {
      if (!post && req.method !== "GET") return json(405, {});
      if (!post && path === "/health") return json(200, { ok: true });
      if (!post && assets.has(path)) return file(join(__dirname, "public", assets.get(path)));
      if (post && path === "/hooks/market/cafe24") {
        if (req.headers["content-type"] !== "application/json" || !req.headers["x-market-signature"])
          return json(403, {});
        let raw = "";
        req.setEncoding("utf8");
        for await (const chunk of req) {
          raw += chunk;
          if (raw.length > 2097152) return json(413, {});
        }
        const status = markets.receive(raw, req.headers["x-market-signature"]);
        return json(status, status === 200 ? markets.lease(raw) : {});
      }
      if (post && path.split("?")[0] === "/hooks/channel") {
        const token =
          req.headers["x-channel-hook-token"] || new URL(path, "https://localhost").searchParams.get("token");
        if (!channel.accepts(token)) return json(403, {});
        if (req.headers["content-type"]?.split(";")[0] !== "application/json") return json(415, {});
        let text = "";
        req.setEncoding("utf8");
        for await (const chunk of req) {
          text += chunk;
          if (text.length > 524288) return json(413, {});
        }
        let event;
        try {
          event = JSON.parse(text);
        } catch {
          return json(400, {});
        }
        return json(channel.notify(event), {});
      }
      if (post && (req.headers.origin !== origin || req.headers["content-type"] !== "application/json"))
        return json(403, {});
      const now = Date.now();
      for (const cache of [sessions, attempts]) for (const [k, v] of cache) if (v.exp <= now) cache.delete(k);
      const sid = req.headers.cookie?.match(/(?:^|;\s*)hy_session=([a-f0-9]{64})(?:;|$)/)?.[1];
      const login = post && path === "/api/login";
      const validSession = () => {
        const session = sessions.get(sid);
        return session && session.exp > Date.now() && session.revision === admin().revision;
      };
      if (!login && !validSession()) return json(401, {});
      let body = {};
      if (post) {
        let data = "";
        req.setEncoding("utf8");
        for await (const chunk of req) {
          data += chunk;
          if (data.length > 16384) return json(413, {});
        }
        try {
          body = JSON.parse(data);
          check(body && typeof body === "object");
        } catch {
          return json(400, {});
        }
      }
      if (!login && !validSession()) return json(401, {});
      const changeAdmin = post && path === "/api/admin-account";
      if (login || changeAdmin) {
        const ip = login ? req.socket.remoteAddress : "admin-change";
        const limit = attempts.get(ip) || { count: 0, exp: now + 60000 };
        if (++limit.count > 8) return json(429, {});
        attempts.set(ip, limit);
        const current = admin();
        const password = login ? body.password : body.currentPassword;
        const test = await derive(typeof password === "string" ? password : "", current.salt, 64);
        if (current.revision !== admin().revision || (changeAdmin && !validSession())) return json(401, {});
        if (!timingSafeEqual(test, current.hash) || (login && body.user !== current.username))
          return json(login ? 401 : 422, {});
        attempts.delete(ip);
        if (changeAdmin) {
          const username = typeof body.username === "string" ? body.username.trim() : "";
          const { newPassword, confirmPassword } = body;
          if (
            !username ||
            username.length > 80 ||
            /[\x00-\x1f\x7f]/.test(username) ||
            typeof newPassword !== "string" ||
            newPassword !== confirmPassword ||
            (newPassword &&
              (!newPassword.trim() ||
                newPassword.length < minAdminLength ||
                newPassword.length > 512 ||
                /[\r\n]/.test(newPassword))) ||
            (username === current.username && (!newPassword || newPassword === password))
          )
            return json(400, {});
          const nextSalt = randomBytes(32);
          const hash = await derive(newPassword || password, nextSalt, 64);
          if (!validSession()) return json(401, {});
          const saved = db
            .prepare(
              `INSERT INTO admin_credentials VALUES(1,?,?,?,1)
            ON CONFLICT(id) DO UPDATE SET username=excluded.username, salt=excluded.salt,
            hash=excluded.hash, revision=revision+1 WHERE revision=?`,
            )
            .run(username, nextSalt, hash, current.revision);
          if (saved.changes !== 1) return json(409, {});
          sessions.clear();
          res.setHeader("Set-Cookie", cookie("", 0));
          return json(200, { ok: true });
        }
        sessions.delete(sid);
        const id = randomBytes(32).toString("hex");
        sessions.set(id, { exp: now + 8 * 3600000, revision: current.revision });
        res.setHeader("Set-Cookie", cookie(id, 28800));
        return json(200, { ok: true });
      }
      if (post && path === "/api/logout") {
        sessions.delete(sid);
        res.setHeader("Set-Cookie", cookie("", 0));
        return json(200, {});
      }
      if (post && path === "/api/credentials") {
        const result = vault.save(body);
        if (result === 200 && /^api_(smart|cafe24|coupang)_/.test(body.slot))
          markets.sync(body.slot.slice(4)).catch(() => {});
        return json(result, { ok: result === 200 });
      }
      if (post && path.startsWith("/api/reseller/")) {
        if (path === "/api/reseller/refresh") {
          if (!reseller.status().configured) return json(409, {});
          reseller.refresh(true).catch(() => {});
          return json(200, reseller.status());
        }
        if (path === "/api/reseller/confirm") {
          const result = await reseller.confirm(body, sid, validSession);
          return json(result.status, result.body || {});
        }
        const result =
          path === "/api/reseller/list"
            ? reseller.query(body)
            : path === "/api/reseller/detail"
              ? reseller.detail(body)
              : path === "/api/reseller/prepare"
                ? reseller.prepare(body, sid)
                : null;
        return json(result ? 200 : 409, result || {});
      }
      if (post && path === "/api/market/sync") {
        await markets.sync();
        return json(200, { ok: true });
      }
      if (post && ["/api/market/prepare", "/api/market/confirm"].includes(path)) {
        const result = path.endsWith("/prepare")
          ? markets.prepare(body, sid)
          : await markets.confirm(body, sid, validSession);
        return json(result.status, result.body || {});
      }
      if (post && path === "/api/channel/sync") {
        if (!vault.enabled || !vault.status("channel").configured) return json(409, {});
        try {
          return json(200, await channel.sync());
        } catch {
          return json(502, {});
        }
      }
      if (post && path === "/api/config") {
        let saved;
        try {
          saved = save(body);
        } catch (e) {
          if (e.message === "입력 형식 오류") return json(400, {});
          throw e;
        }
        return json(saved ? 200 : 409, {});
      }
      if (post && ["/api/reply", "/api/review", "/api/ai", "/api/hold"].includes(path)) {
        const { tickets, orders } = inbox(),
          store = config();
        const t = tickets?.find(
          (x) => x.id === body.id && x.channel === body.channel && x.account === body.account,
        );
        if (!t) return json(409, {});
        const key = [t.account || t.channel, t.id];
        const draft = ticketDraft(t, orders, store.policies);
        if (path === "/api/reply")
          return json(200, {
            ...draft,
            saved: queue.get("cs", key, draft),
            canAI: !!adapters.model && kinds.includes(t.kind) && !!store.policies[t.kind],
          });
        if (body.revision !== draft.revision) return json(409, {});
        if (path === "/api/hold") {
          check(typeof body.held === "boolean");
          return json(200, queue.hold(key, draft, body.held));
        }
        if (path === "/api/ai") {
          if (!adapters.model) return json(403, {});
          return json(200, { message: await aiDraft(t, draft, store.policies, adapters.model) });
        }
        return json(200, queue.enqueue("cs", key, draft, body));
      }
      if (
        post &&
        [
          "/api/purchase",
          "/api/purchase-review",
          "/api/document",
          "/api/purchase-approve",
          "/api/sheet-preview",
        ].includes(path)
      ) {
        const store = config(),
          stock = snapshot(),
          inv = inventory(stock, store, feeds(dir).inbound);
        const draft = purchase(inv, store, body.supplierId);
        const key = body.supplierId;
        if (path === "/api/purchase")
          return json(200, {
            ...draft,
            saved: !!queue.get("po", key, draft),
            approved: queue.state("po", key, draft) === "approved",
            canApprove,
          });
        if (body.revision !== draft.revision) return json(409, {});
        if (path === "/api/purchase-approve") {
          if (!canApprove) return json(403, {});
          return json(200, queue.approve(key, draft));
        }
        if (path === "/api/sheet-preview") {
          const { readSheet } = require("read-excel-file/node");
          const rows = await readSheet(await build(draft, "xlsx"));
          const lines = rows
            .slice(4, 4 + draft.lines.length)
            .map(([code, name, qty, cost]) => ({ code, name, qty, cost, amount: qty * cost }));
          check(
            lines.length === draft.lines.length && lines.reduce((a, l) => a + l.amount, 0) === draft.total,
          );
          return json(200, { lines, total: draft.total });
        }
        if (path === "/api/purchase-review")
          return json(
            200,
            queue.enqueue("po", key, draft, { revision: body.revision, message: draft.message }),
          );
        if (!["pdf", "xlsx", "eml"].includes(body.format)) return json(400, {});
        const buf = await build(draft, body.format);
        res.writeHead(200, {
          "Content-Type": documentTypes[body.format],
          "Content-Disposition": "attachment; filename=purchase-draft." + body.format,
        });
        return res.end(buf);
      }
      if (post && path === "/api/order") {
        const list = feeds(dir).orders;
        return json(200, {
          linked: list !== null,
          results:
            list?.filter(
              (o) => o.order && o.order === body.order && (!body.channel || o.channel === body.channel),
            ) ?? [],
        });
      }
      if (post && path === "/api/stock/refresh") {
        await stockFeed.refresh(true);
        return json(200, stockFeed.info(snapshot()));
      }
      if (!post && path === "/api/dashboard") {
        await stockFeed.refresh();
        const store = config(),
          { tickets, orders, inbound, receiptsLinked, channelState, market } = inbox();
        const stock = snapshot(),
          inv = inventory(stock, store, inbound);
        const sources = stock.sources;
        for (const g of inv.drafts) {
          if (g.supplierId && g.total > 0 && Number.isSafeInteger(g.total)) {
            const draft = purchase(inv, store, g.supplierId);
            g.queued = !!queue.get("po", g.supplierId, draft);
            g.approved = queue.state("po", g.supplierId, draft) === "approved";
          }
        }
        const displayTickets =
          tickets?.map((t) => {
            const key = [t.account || t.channel, t.id],
              draft = ticketDraft(t, orders, store.policies);
            return {
              ...t,
              held: queue.state("cs", key, draft) === "held",
              queued: !!queue.get("cs", key, draft),
            };
          }) ?? null;
        const ing = ingredients();
        for (const r of inv.rows) {
          r.photo = !!photo(r);
          r.part = !!ing.items[r.code]?.part;
        }
        return json(200, {
          ...inv,
          store: {
            ...store,
            products: Object.fromEntries(
              inv.rows
                .filter((r) => Object.hasOwn(store.products, r.code))
                .map((r) => [r.code, store.products[r.code]]),
            ),
          },
          today: kst(),
          user: admin().username,
          stale: Date.now() - Date.parse(inv.updatedAt.replace(" ", "T") + "+09:00") > 36 * 3600000,
          ingredients: ing.items,
          ingredientDate: ing.updatedAt,
          stockSource: stockFeed.info(stock),
          tickets: displayTickets,
          inbound,
          receiptsLinked,
          ordersLinked: orders !== null,
          connections: registry(env, vault),
          channelState,
          market,
          reseller: reseller.status(),
          sources,
          legacy: stock.legacy,
          complete: stock.complete,
          aligned: stock.aligned,
          unmapped: stock.unmapped || 0,
          aiAvailable: !!adapters.model,
        });
      }
      const code = path.match(/^\/photo\/([a-zA-Z0-9_-]+)$/)?.[1];
      if (!post && code) {
        const p = snapshot().products.find((x) => x.code === code);
        if (p && photo(p)) return file(photo(p));
      }
      return json(404, {});
    } catch (e) {
      if (e.message === "입력 형식 오류") return json(400, {});
      json(500, { error: "데이터 또는 저장소 상태를 확인해 주세요." });
    }
  });
  if (production || adapters.marketFetch) server.once("listening", () => markets.start());
  if (production) server.once("listening", () => reseller.start());
  server.on("close", () => {
    reseller.close();
    markets.close();
    channel.close();
    vault.close();
    db.close();
  });
  return server;
}
if (require.main === module) {
  const prod = process.env.NODE_ENV === "production" || !!process.env.RAILWAY_PROJECT_ID;
  createApp().listen(+(process.env.PORT || 3480), prod ? "::" : "127.0.0.1");
}
module.exports = { createApp };
