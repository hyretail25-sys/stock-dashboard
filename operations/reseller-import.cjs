"use strict";
// One-time operator import over Railway SSH. This script has no HTTP route.
const { createInterface } = require("node:readline");
const { gunzipSync } = require("node:zlib");
const { openVault } = require("./vault");
const { verify } = require("./reseller");
async function install() {
  if (process.env.RAILWAY_SERVICE_NAME !== "hanyang-desk" || process.env.PRIVATE_DIR !== "/srv/private")
    throw Error();
  if (
    process.env.RAILWAY_SERVICE_ID !== "d0e76257-5797-468e-8df1-627e0c8a5bdf" ||
    process.env.RAILWAY_ENVIRONMENT_ID !== "613ecd2d-5431-44e9-b211-4b2187e4cfed"
  )
    throw Error();
  if (process.getuid?.() === 0) {
    const { uid, gid } = require("node:fs").statSync("/home/node");
    if (!uid || !gid) throw Error();
    process.setgroups([]);
    process.setgid(gid);
    process.setuid(uid);
  }
  let raw = "",
    done = false;
  for await (const s of createInterface({ input: process.stdin })) {
    if (s === "END") {
      done = true;
      break;
    }
    if (!/^[a-zA-Z0-9+/=]{1,640}$/.test(s) || raw.length > 12000000) throw Error();
    raw += s;
  }
  if (!done) throw Error();
  const data = JSON.parse(gunzipSync(Buffer.from(raw, "base64"), { maxOutputLength: 24000000 }));
  const counts = verify(data);
  if (data.mode !== "brand" || counts.total !== 6390 || counts.suspects !== 4514) throw Error();
  const vault = openVault(process.env.PRIVATE_DIR, process.env);
  try {
    if (!vault.enabled || vault.resellerRevision("data") || vault.resellerRevision("audit")) throw Error();
    if (!vault.resellerWrite("data", data, 0)) throw Error();
    const checked = verify(vault.resellerRead("data"));
    console.log("INSTALLED", checked.total, checked.suspects);
  } finally {
    vault.close();
  }
}
install().catch(() => {
  console.error("Source counts or target state require review.");
  process.exitCode = 1;
});
