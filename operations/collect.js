"use strict";
const { join, resolve } = require("node:path");
const { randomUUID } = require("node:crypto");
const { mkdirSync, existsSync, writeFileSync, renameSync, rmSync } = require("node:fs");
const { read, validate, check } = require("./domain");
const { openVault } = require("./vault");
const { warehouses } = require("./connections");
const { allowedSnapshot, failurePath, stockPath } = require("./stock");
function promote(data, dir, site) {
  check(warehouses.includes(site) && site === data.site);
  validate(data);
  check(allowedSnapshot(data));
  const dest = stockPath(dir, site);
  if (existsSync(dest)) {
    const previous = validate(read(dest));
    const codes = new Set(data.products.map((p) => p.code));
    check(
      previous.site === site &&
        previous.updatedAt <= data.updatedAt &&
        previous.products.every((p) => codes.has(p.code)),
    );
    if (previous.updatedAt === data.updatedAt) check(JSON.stringify(previous) === JSON.stringify(data));
  }
  const temp = dest + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temp, JSON.stringify(data), { flag: "wx", mode: 0o600 });
    renameSync(temp, dest);
    rmSync(failurePath(dir, site), { force: true });
  } finally {
    rmSync(temp, { force: true });
  }
  return data.products.length;
}
async function collect(env = process.env, reader = require("./reader").readSite) {
  if ((env.NODE_ENV === "production" || env.RAILWAY_PROJECT_ID) && !env.PRIVATE_DIR)
    throw Error("PRIVATE_DIR 미설정");
  const dir = resolve(env.PRIVATE_DIR || join(__dirname, "private"));
  check(![resolve(__dirname, ".."), __dirname, join(__dirname, "public")].includes(dir));
  const results = [];
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const vault = openVault(dir, env);
  try {
    for (const site of warehouses) {
      let id, pw;
      try {
        [id, pw] = vault.resolve(site + "_stock") || [];
        check(id?.trim() && pw?.trim());
        const data = await reader(site, id, pw);
        results.push({ site, ok: true, count: promote(data, dir, site) });
      } catch {
        writeFileSync(failurePath(dir, site), new Date().toISOString());
        results.push({ site, ok: false, status: id && pw ? "조회 또는 검증 실패" : "계정 미설정" });
      }
    }
  } finally {
    vault.close();
  }
  return results;
}
if (require.main === module)
  collect()
    .then((result) => {
      console.log(result);
      if (result.some((r) => !r.ok)) process.exitCode = 1;
    })
    .catch(() => {
      console.error("비공개 수집 저장 경로 또는 설정 확인 필요");
      process.exitCode = 1;
    });
module.exports = { collect, promote };
