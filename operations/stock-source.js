"use strict";
const { join } = require("node:path");
const { check, field, read, validate } = require("./domain");
const { loadStock, allowedSnapshot } = require("./stock");
const base = "https://hyretail25-sys.github.io/stock-dashboard/";
const maxBytes = 4 * 1024 * 1024;
const interval = 15 * 60_000;

// Read only the fixed public JSON endpoints. No private data or session headers are forwarded.
async function download(request, file) {
  const res = await request(base + file, {
    method: "GET",
    redirect: "error",
    credentials: "omit",
    cache: "no-store",
    signal: AbortSignal.timeout(7000),
  });
  check(res.ok && res.body && Number(res.headers.get("content-length") || 0) <= maxBytes);
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    check(size <= maxBytes);
    chunks.push(chunk);
  }
  return JSON.parse(
    Buffer.concat(chunks)
      .toString("utf8")
      .replace(/^\uFEFF/, ""),
  );
}
function checkedStock(raw) {
  const { updatedAt, products } = validate(raw);
  check(products.length <= 10000 && allowedSnapshot(raw));
  const date = new Date(updatedAt.replace(" ", "T") + ":00Z");
  check(date.toISOString().slice(0, 16).replace("T", " ") === updatedAt);
  check(date.getTime() <= Date.now() + 9 * 3600000 + 5 * 60000);
  return {
    updatedAt,
    products: products.map(({ code, name, opt, stock, backlog, daily }) => {
      check(typeof code === "string" && !Object.hasOwn(Object.prototype, code));
      return { code, name, opt: field(opt ?? "", 300), stock, backlog, daily };
    }),
  };
}
function checkedCatalog(raw) {
  const { updatedAt, items } = raw;
  check(typeof updatedAt === "string" && /^\d{4}-\d\d-\d\d \d\d:\d\d$/.test(updatedAt));
  check(items && typeof items === "object" && !Array.isArray(items) && Object.keys(items).length > 0);
  function list(values, depth = 0) {
    if (values == null) return;
    check(depth < 10 && Array.isArray(values));
    for (const item of values) {
      check(item && typeof item === "object");
      list(item.sub, depth + 1);
    }
  }
  for (const [code, item] of Object.entries(items)) {
    check(
      /^[\w-]{1,96}$/.test(code) &&
        !Object.hasOwn(Object.prototype, code) &&
        item &&
        typeof item === "object" &&
        !Array.isArray(item),
    );
    check(item.part === undefined || typeof item.part === "boolean");
    list(item.ingredients);
    if (item.sources != null)
      check(Array.isArray(item.sources) && item.sources.every((s) => s && typeof s.url === "string"));
  }
  return { updatedAt, items };
}
function stockSource(db, dir, root, request) {
  db.exec(
    "CREATE TABLE IF NOT EXISTS stock_cache (id INTEGER PRIMARY KEY CHECK(id=1), checked INTEGER NOT NULL, payload TEXT NOT NULL)",
  );
  const write = db.prepare("INSERT OR REPLACE INTO stock_cache VALUES (1,?,?)");
  const saved = db.prepare("SELECT checked,payload FROM stock_cache WHERE id=1").get();
  let data = read(join(root, "data.json")),
    catalog = read(join(root, "ingredients.json")),
    checked = 0;
  if (saved) {
    const cache = JSON.parse(saved.payload);
    if (
      allowedSnapshot(cache.data) &&
      cache.data.updatedAt >= data.updatedAt &&
      cache.catalog.updatedAt >= catalog.updatedAt
    ) {
      ({ data, catalog } = cache);
      checked = saved.checked;
    }
  }
  let failed = false,
    pending = null,
    lastTry = 0;
  const snapshot = () => loadStock(dir, root, data);
  function info(stock) {
    if (!stock.legacy) return { kind: "warehouse" };
    if (stock.privateFile) return { kind: "private" };
    return { kind: checked ? "dashboard" : "bundled", checked, failed };
  }
  async function refresh(force = false) {
    if (!request) return;
    if (pending) return pending;
    const now = Date.now();
    if (now - lastTry < 10000 || (!force && now - Math.max(lastTry, checked) < (failed ? 60000 : interval)))
      return;
    const stock = snapshot();
    if (!stock.legacy || stock.privateFile) return;
    lastTry = now;
    pending = (async () => {
      try {
        const [next, items] = await Promise.all([
          download(request, "data.json").then(checkedStock),
          download(request, "ingredients.json").then(checkedCatalog),
        ]);
        check(next.updatedAt >= data.updatedAt && items.updatedAt >= catalog.updatedAt);
        check(next.products.some((p) => Object.hasOwn(items.items, p.code)));
        // A truncated catalog must not silently turn an existing packaging item into a sale item.
        check(
          next.products.every(
            (p) => !Object.hasOwn(catalog.items, p.code) || Object.hasOwn(items.items, p.code),
          ),
        );
        write.run(now, JSON.stringify({ data: next, catalog: items }));
        data = next;
        catalog = items;
        checked = now;
        failed = false;
      } catch {
        // Keep the last complete pair. Never mix an incomplete update into a purchase.
        failed = true;
      } finally {
        pending = null;
      }
    })();
    return pending;
  }
  return { snapshot, refresh, info, ingredients: () => catalog };
}
module.exports = { stockSource };
