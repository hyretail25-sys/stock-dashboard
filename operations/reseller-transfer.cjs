"use strict";
// Trusted workstation only. The unredacted sheet and original encryption keys are never exported.
const cp = require("node:child_process"),
  fs = require("node:fs"),
  path = require("node:path"),
  zlib = require("node:zlib");
function ssh(project, service, environment, command, input) {
  return cp.execFileSync(
    process.platform === "win32" ? "railway.exe" : "railway",
    ["ssh", "--project", project, "--service", service, "--environment", environment, command],
    {
      maxBuffer: 16000000,
      encoding: "utf8",
      input,
      stdio: [input ? "pipe" : "ignore", "pipe", "pipe"],
      timeout: 105000,
      windowsHide: true,
    },
  );
}
function read() {
  const code = ["reseller_projection.py", "reseller-export.py"]
    .map((f) => fs.readFileSync(path.join(__dirname, f), "utf8"))
    .join("\n");
  const raw = ssh(
    "5c5d7d8e-cd2b-4b60-a53c-c3378832a54d",
    "5dcb6444-d99d-474b-b36a-f67235bad487",
    "7aab0829-a4d6-4b7e-b35e-3eadc287bc40",
    `python -B -c 'import base64;exec(base64.b64decode("${Buffer.from(code).toString("base64")}"))'`,
  );
  let payload = "";
  for (const m of raw.matchAll(/RDATA (\d+) ([A-Za-z0-9+/=]+)/g)) {
    if (+m[1] !== payload.length) throw Error("incomplete");
    payload += m[2];
  }
  if (!payload || Number(raw.match(/REND (\d+)/)?.[1]) !== payload.length) throw Error("incomplete");
  return JSON.parse(
    zlib.gunzipSync(Buffer.from(payload, "base64"), { maxOutputLength: 24000000 }).toString(),
  );
}
const staging = path.join(__dirname, ".qa", "reseller-import.dpapi");
function protect(input, reverse = false) {
  if (process.platform !== "win32") throw Error("Windows profile required");
  const script =
    "$ErrorActionPreference='Stop';Add-Type -AssemblyName System.Security;$v=[Convert]::FromBase64String([Console]::In.ReadToEnd());$result=[System.Security.Cryptography.ProtectedData]::" +
    (reverse ? "Unprotect" : "Protect") +
    "($v,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser);[Console]::Write([Convert]::ToBase64String($result))";
  const result = cp.execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    windowsHide: true,
    stdio: ["pipe", "pipe", "pipe"],
    encoding: "utf8",
    input: input.toString("base64"),
    maxBuffer: 32000000,
  });
  return Buffer.from(result, "base64");
}
function staged() {
  return JSON.parse(zlib.gunzipSync(protect(fs.readFileSync(staging), true), { maxOutputLength: 24000000 }));
}
function migrate() {
  const data = process.argv.includes("--install") || process.argv.includes("--verify") ? staged() : read();
  const { verify } = require("./reseller");
  const summary = verify(data);
  console.log("source checked", summary);
  if (process.argv.includes("--stage")) {
    if (summary.total !== 6390 || summary.suspects !== 4514) throw Error("source changed");
    fs.mkdirSync(path.dirname(staging), { recursive: true });
    fs.writeFileSync(staging, protect(zlib.gzipSync(JSON.stringify(data))), { flag: "wx" });
    if (JSON.stringify(staged()) !== JSON.stringify(data)) throw Error("verification failed");
    console.log("Protected local transfer verified");
    return;
  }
  if (!process.argv.includes("--install")) return;
  const payload =
    zlib
      .gzipSync(JSON.stringify(data))
      .toString("base64")
      .match(/.{1,640}/g)
      .join("\n") + "\nEND\n";
  const result = ssh(
    "eb41ceaf-2e9b-44ba-a379-4c95250a22ee",
    "d0e76257-5797-468e-8df1-627e0c8a5bdf",
    "613ecd2d-5431-44e9-b211-4b2187e4cfed",
    "node /srv/operations/reseller-import.cjs",
    payload,
  );
  if (!result.includes("INSTALLED " + summary.total + " " + summary.suspects))
    throw Error("check destination");
  console.log("Verified imported counts");
}
module.exports = { read, staged };
if (require.main === module)
  try {
    migrate();
  } catch {
    console.error("Transfer incomplete. Verify the source and destination counts before continuing.");
    process.exitCode = 1;
  }
