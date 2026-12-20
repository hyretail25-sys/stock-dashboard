"use strict";
const { join } = require("node:path");
const { existsSync } = require("node:fs");
const { read, validate, check } = require("./domain");
const { warehouses } = require("./connections");
const stockPath = (dir, site) => join(dir, "stock-" + site + ".json");
const failurePath = (dir, site) => join(dir, "failed-" + site);
function loadStock(dir, root, fallback) {
  const statuses = warehouses.map((site) => {
    const path = stockPath(dir, site);
    const failed = existsSync(failurePath(dir, site));
    if (!existsSync(path)) return { site, failed };
    try {
      const data = validate(read(path));
      check(data.site === site);
      return { site, failed, updatedAt: data.updatedAt, count: data.products.length, data };
    } catch {
      return { site, failed: true };
    }
  });
  const live = statuses.filter((s) => s.data);
  const sources = statuses.map(({ data, ...s }) => s);
  if (!live.length) {
    const local = join(dir, "data.json");
    const privateFile = existsSync(local);
    const data = privateFile ? read(local) : fallback || read(join(root, "data.json"));
    return { ...validate(data), privateFile, sources, legacy: true, complete: false, aligned: true };
  }
  const path = join(dir, "sku-map.json");
  const mapping = existsSync(path) ? read(path) : {};
  const products = new Map(),
    dates = live.map((s) => s.updatedAt).sort();
  const aligned = dates[0].slice(0, 10) === dates.at(-1).slice(0, 10);
  let unmapped = 0;
  for (const { site, data } of live) {
    const seen = new Set();
    for (const p of data.products) {
      const mapped = mapping[site]?.[p.code];
      if (mapped !== undefined)
        check(typeof mapped === "string" && /^[\w-]{1,40}$/.test(mapped) && !mapped.includes("__"));
      // A matching local code alone is never proof that two sites carry the same SKU.
      const code = mapped && aligned ? mapped : site + "__" + p.code;
      check(!seen.has(code));
      seen.add(code);
      if (!mapped) unmapped++;
      const part = { site, localCode: p.code, stock: p.stock, backlog: p.backlog, at: data.updatedAt };
      const r = products.get(code);
      if (r) {
        r.stock += p.stock;
        r.backlog += p.backlog;
        r.daily = r.daily.map((x, i) => x + p.daily[i]);
        r.parts.push(part);
      } else
        products.set(code, {
          code,
          name: p.name,
          opt: p.opt || "",
          stock: p.stock,
          backlog: p.backlog,
          daily: [...p.daily],
          parts: [part],
          asOf: data.updatedAt,
          mapped: !!mapped,
        });
    }
  }
  return {
    updatedAt: dates[0],
    products: [...products.values()],
    sources,
    aligned,
    unmapped,
    legacy: false,
    complete: live.length === 2 && aligned && !statuses.some((s) => s.failed),
  };
}
module.exports = { stockPath, failurePath, loadStock };
