"use strict";
// Run only on the trusted workstation with Railway access. No SSH credentials in the web service.
const { execFileSync } = require("node:child_process"),
  fs = require("node:fs"),
  path = require("node:path"),
  crypto = require("node:crypto");
const railway = (args, input) =>
  execFileSync(process.platform === "win32" ? "railway.exe" : "railway", args, {
    maxBuffer: 24 * 1024 * 1024,
    timeout: 110000,
    encoding: "utf8",
    windowsHide: true,
    input,
    stdio: [input ? "pipe" : "ignore", "pipe", "pipe"],
  });
const dispatch = process.argv.includes("--dispatch") && process.env.MARKET_RELAY_WRITES === "true";
function read() {
  return runSource();
}
function runSource(jobs) {
  if (jobs && !dispatch) throw Error("worker locked");
  const p = JSON.parse(railway(["list", "--json"])).find(
    (p) =>
      p.name === "cafe24-marketing-suite" &&
      p.services.edges.some((e) => e.node.id === "c1a14ee5-af30-4e70-8065-eb51b15c26ec"),
  );
  if (!p) throw Error("source");
  const load = (file) => fs.readFileSync(path.join(__dirname, file), "utf8");
  const python = Buffer.from((jobs ? load("cafe-action.py") + "\n" : "") + load("cafe-reader.py")).toString(
    "base64",
  );
  const input = jobs
    ? Buffer.from(JSON.stringify({ jobs, ip: process.env.CAFE24_REPLY_IP })).toString("base64") + "\n"
    : undefined;
  const result = railway(
    [
      "ssh",
      "--project",
      p.id,
      "--service",
      "c1a14ee5-af30-4e70-8065-eb51b15c26ec",
      "--environment",
      "4f024114-1c0c-4642-a9d2-867a7435fb2e",
      `python -c 'import base64;exec(base64.b64decode("${python}"))'`,
    ],
    input,
  );
  let encoded = "";
  for (const m of result.matchAll(/DESKROW (\d+) ([a-zA-Z0-9+/=]+)/g)) {
    if (Number(m[1]) !== encoded.length) throw Error("truncated frame");
    encoded += m[2];
  }
  if (!encoded || Number(result.match(/DESKEND (\d+)/)?.[1]) !== encoded.length)
    throw Error("source incomplete");
  return JSON.parse(Buffer.from(encoded, "base64").toString());
}
async function once() {
  const payload = read();
  for (const [id, r] of Object.entries(payload)) {
    if (!/^cafe24_\d\d$/.test(id)) throw Error("account");
    console.log(
      id,
      ["board", "urgent", "cancel", "return", "exchange", "refund"]
        .map((k) => (Array.isArray(r[k]) ? r[k].length : "error-" + (r[k] || "unknown")))
        .join(" / "),
      r.permissions?.map(Number).join(""),
    );
  }
  if (!process.argv.includes("--publish")) return;
  const key = process.env.MARKET_RELAY_SECRET;
  if (!key || key.length < 32) throw Error("relay disabled");
  const checks = process.env.MARKET_CHECK_FILE
    ? JSON.parse(fs.readFileSync(process.env.MARKET_CHECK_FILE, "utf8"))
    : null;
  const worker = dispatch
    ? { active: true, board: require("node:net").isIPv4(process.env.CAFE24_REPLY_IP || "") }
    : null;
  const { jobs } = await publish(key, { payload, checks, worker });
  console.log("Snapshot accepted");
  if (dispatch && jobs?.length) {
    const results = runSource(jobs);
    await publish(key, { results });
    console.log("Responses verified:", results.filter((x) => x.accepted === true).length, "of", jobs.length);
  }
}
async function publish(key, data) {
  const body = JSON.stringify({ at: Date.now(), ...data });
  const signature = crypto.createHmac("sha256", key).update(body).digest("hex");
  const res = await fetch("https://hanyang-desk-production.up.railway.app/hooks/market/cafe24", {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Market-Signature": signature },
    body,
    redirect: "error",
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw Error("desk refused");
  return res.json();
}
module.exports = { read };
async function run() {
  const start = Date.now();
  try {
    await once();
  } catch {
    console.error("Relay failed; no secret or customer content logged.");
    if (!process.argv.includes("--watch")) process.exitCode = 1;
  }
  if (process.argv.includes("--watch")) setTimeout(run, Math.max(10000, 120000 - (Date.now() - start)));
}
if (require.main === module) run();
