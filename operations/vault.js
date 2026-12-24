"use strict";
const { randomBytes, createCipheriv, createDecipheriv } = require("node:crypto");
const { DatabaseSync } = require("node:sqlite");
const { join } = require("node:path");
const { credentialSpecs } = require("./connections");

// A separate file contains authenticated ciphertext only. Never derive its key from an admin password.
function openVault(dir, env) {
  const db = new DatabaseSync(join(dir, "vault.sqlite"));
  db.exec(
    "PRAGMA busy_timeout=3000; CREATE TABLE IF NOT EXISTS sealed (slot TEXT PRIMARY KEY, rev INTEGER NOT NULL, nonce BLOB NOT NULL, tag BLOB NOT NULL, data BLOB NOT NULL)",
  );
  const key = Buffer.from(env.OPS_VAULT_KEY || "", "base64");
  let enabled = key.length === 32 && key.toString("base64") === env.OPS_VAULT_KEY;
  const lookup = db.prepare("SELECT * FROM sealed WHERE slot=?");
  const put = db.prepare(
    "INSERT INTO sealed VALUES(?,?,?,?,?) ON CONFLICT(slot) DO UPDATE SET rev=excluded.rev, nonce=excluded.nonce,tag=excluded.tag,data=excluded.data",
  );
  function seal(slot, rev, value) {
    const nonce = randomBytes(12),
      cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(Buffer.from(JSON.stringify(["hy-ops-v1", slot, rev])));
    const data = Buffer.concat([cipher.update(JSON.stringify(value), "utf8"), cipher.final()]);
    put.run(slot, rev, nonce, cipher.getAuthTag(), data);
  }
  function decrypt(r) {
    if (!enabled || !r) return null;
    const decipher = createDecipheriv("aes-256-gcm", key, r.nonce);
    decipher.setAAD(Buffer.from(JSON.stringify(["hy-ops-v1", r.slot, r.rev])));
    decipher.setAuthTag(r.tag);
    return JSON.parse(Buffer.concat([decipher.update(r.data), decipher.final()]).toString("utf8"));
  }
  function transaction(fn) {
    db.exec("BEGIN IMMEDIATE");
    try {
      const result = fn();
      db.exec("COMMIT");
      return result;
    } catch (e) {
      db.exec("ROLLBACK");
      throw e;
    }
  }
  if (enabled) {
    try {
      transaction(() => {
        const probe = lookup.get("_check");
        if (probe) enabled = decrypt(probe) === "verified";
        else if (db.prepare("SELECT 1 FROM sealed LIMIT 1").get()) enabled = false;
        else seal("_check", 1, "verified");
      });
    } catch {
      enabled = false;
    }
  }
  function status(id) {
    const spec = credentialSpecs.get(id);
    if (!spec) return { configured: false };
    const { keys, labels } = spec;
    const provided = keys.map((k) => !!env[k]?.trim());
    const managed = provided.some(Boolean);
    const rev = db.prepare("SELECT rev FROM sealed WHERE slot=?").get(id)?.rev || 0;
    // Imported partner logins may contain an ID only. Never return it or treat it as a complete pair.
    const idOnly =
      !!rev && enabled && id.startsWith("login_partner_") && decrypt(lookup.get(id)).length === 1;
    const configured = managed ? provided.every(Boolean) : !!rev && enabled && !idOnly;
    return {
      idOnly,
      slot: id,
      labels,
      rev,
      configured,
      managed,
      writable: enabled && !managed,
      state: idOnly
        ? "비밀번호 필요"
        : managed
          ? configured
            ? "환경변수"
            : "설정 미완료"
          : rev
            ? enabled
              ? "암호화 저장"
              : "잠김"
            : "설정 대기",
    };
  }
  function resolve(id) {
    const info = status(id);
    if (!info.configured) return null;
    return info.managed ? credentialSpecs.get(id).keys.map((k) => env[k]) : decrypt(lookup.get(id));
  }
  function save({ slot, rev, values }) {
    const spec = credentialSpecs.get(slot);
    if (
      !enabled ||
      !spec ||
      status(slot).managed ||
      (/^api_(smart|cafe24|coupang)_/.test(slot) && env["CONNECT_" + slot.slice(4).toUpperCase()]?.trim())
    )
      return 403;
    if (
      !Number.isSafeInteger(rev) ||
      !Array.isArray(values) ||
      values.length !== spec.labels.length ||
      values.some((x) => typeof x !== "string" || !x.trim() || x.length > 4096 || /[\r\n\0]/.test(x))
    )
      return 400;
    if (slot === "channel" && values.some((x) => !/^\S+$/.test(x))) return 400;
    if (slot === "channel_hook" && !/^[A-Za-z0-9_-]{32,256}$/.test(values[0])) return 400;
    return transaction(() => {
      const current = lookup.get(slot);
      if ((current?.rev || 0) !== rev) return 409;
      if (current) decrypt(current);
      seal(slot, rev + 1, values);
      return 200;
    });
  }
  return {
    status,
    resolve,
    save,
    enabled,
    resellerRevision: (id) =>
      enabled ? db.prepare("SELECT rev FROM sealed WHERE slot=?").get("_reseller_" + id)?.rev || 0 : 0,
    resellerRead: (id) => decrypt(lookup.get("_reseller_" + id)),
    resellerWrite(id, value, expected) {
      if (!enabled) throw Error("보관함 잠김");
      const slot = "_reseller_" + id;
      return transaction(() => {
        const rev = lookup.get(slot)?.rev || 0;
        if (expected !== rev) return false;
        seal(slot, rev + 1, value);
        return true;
      });
    },
    readCache: () => decrypt(lookup.get("_channel_inbox")),
    marketRead: (id) => decrypt(lookup.get("_market_" + id)),
    marketWrite(id, value) {
      if (!enabled) throw Error("보관함 잠김");
      const slot = "_market_" + id;
      transaction(() => seal(slot, (lookup.get(slot)?.rev || 0) + 1, value));
    },
    cache: (value) => {
      if (!enabled) throw Error("보관함 잠김");
      transaction(() => seal("_channel_inbox", (lookup.get("_channel_inbox")?.rev || 0) + 1, value));
    },
    close: () => {
      key.fill(0);
      db.close();
    },
  };
}
module.exports = { openVault };
