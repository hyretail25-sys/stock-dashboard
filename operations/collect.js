"use strict";
// Run the existing collector in its own workspace. Never execute the Pages workflow or notification job.
const { spawnSync } = require("node:child_process");
const { join, resolve } = require("node:path");
const { mkdtempSync, copyFileSync, existsSync, renameSync, rmSync, mkdirSync } = require("node:fs");
const { validate, read } = require("./domain");
const root = resolve(__dirname, "..");
function promote(source, dir) {
  const next = validate(read(source));
  const dest = join(dir, "data.json");
  const previous = read(existsSync(dest) ? dest : join(root, "data.json"));
  if (next.updatedAt <= previous.updatedAt) throw Error("수집 시각이 이전과 같거나 오래된 자료입니다.");
  if (previous.products.some((p) => !next.products.some((r) => r.code === p.code)))
    throw Error("기존 품목이 누락됐습니다. 페이지 범위 및 단종 여부를 확인하세요.");
  renameSync(source, dest);
  return next.products.length;
}
function collect(env = process.env) {
  if (!["EZ_DOMAIN", "EZ_ID", "EZ_PW"].every((k) => env[k])) throw Error("이지어드민 수집 환경변수 미설정");
  if ((env.NODE_ENV === "production" || env.RAILWAY_PROJECT_ID) && !env.PRIVATE_DIR)
    throw Error("PRIVATE_DIR 미설정");
  const dir = resolve(env.PRIVATE_DIR || join(__dirname, "private"));
  if ([root, __dirname, join(__dirname, "public")].includes(dir)) throw Error("별도 비공개 폴더 필요");
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stage = mkdtempSync(join(dir, ".collect-"));
  try {
    copyFileSync(join(root, "template.html"), join(stage, "template.html"));
    const allow = [
      "PATH",
      "Path",
      "HOME",
      "USERPROFILE",
      "SystemRoot",
      "LOCALAPPDATA",
      "TEMP",
      "TMP",
      "TMPDIR",
      "PLAYWRIGHT_BROWSERS_PATH",
      "EZ_DOMAIN",
      "EZ_ID",
      "EZ_PW",
    ];
    const result = spawnSync(process.execPath, [join(root, "scrape.js")], {
      cwd: stage,
      windowsHide: true,
      timeout: 900000,
      stdio: "ignore",
      env: Object.fromEntries(allow.filter((k) => env[k]).map((k) => [k, env[k]])),
    });
    if (result.status !== 0) throw Error("수집 실패 · 기존 자료 유지. 계정·브라우저·조회 권한 확인 필요");
    return promote(join(stage, "data.json"), dir);
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
}
if (require.main === module) {
  try {
    console.log("비공개 재고 수집 완료", collect(), "품목");
  } catch (e) {
    console.error(
      "비공개 수집 중단",
      e.message.startsWith("수집 실패") ? e.message : "환경 설정 또는 수집 결과 확인 필요",
    );
    process.exitCode = 1;
  }
}
module.exports = { collect, promote };
