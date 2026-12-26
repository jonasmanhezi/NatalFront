import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

export const sha256 = (v) => crypto.createHash("sha256").update(v).digest("hex");
export const randomId = (bytes = 9) => crypto.randomBytes(bytes).toString("hex");
export const randomToken = () => crypto.randomBytes(32).toString("base64url");
export const sameText = (a, b) =>
  crypto.timingSafeEqual(crypto.createHash("sha256").update(String(a)).digest(), crypto.createHash("sha256").update(String(b)).digest());

// ---------- cifra em repouso (AES-256-GCM) ----------
export function makeBox(cfg) {
  let secret = cfg.encryptionKey;
  if (!secret) {
    const file = path.join(cfg.dataDir, "chave");
    fs.mkdirSync(cfg.dataDir, { recursive: true, mode: 0o700 });
    if (!fs.existsSync(file)) fs.writeFileSync(file, randomToken(), { mode: 0o600, flag: "wx" });
    secret = fs.readFileSync(file, "utf8").trim();
  }
  const key = Buffer.from(crypto.hkdfSync("sha256", secret, "cofre", "conteudo-v1", 32));
  return {
    seal(data) {
      const iv = crypto.randomBytes(12);
      const c = crypto.createCipheriv("aes-256-gcm", key, iv);
      const body = Buffer.concat([c.update(data), c.final()]);
      return Buffer.concat([iv, c.getAuthTag(), body]);
    },
    open(blob) {
      const b = Buffer.from(blob);
      const d = crypto.createDecipheriv("aes-256-gcm", key, b.subarray(0, 12), { authTagLength: 16 });
      d.setAuthTag(b.subarray(12, 28));
      return Buffer.concat([d.update(b.subarray(28)), d.final()]);
    },
  };
}

// ---------- senha (scrypt, um por vez para não estourar a memória) ----------
const SCRYPT = { N: 2 ** 16, r: 8, p: 1, maxmem: 128 * 1024 * 1024 };
let queue = Promise.resolve();
const scrypt = (password, salt) => {
  const p = queue.then(() => new Promise((ok, fail) =>
    crypto.scrypt(password.normalize("NFKC"), salt, 32, SCRYPT, (e, k) => (e ? fail(e) : ok(k)))));
  queue = p.catch(() => {});
  return p;
};
export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  return { salt: salt.toString("hex"), hash: (await scrypt(password, salt)).toString("hex") };
}
export async function checkPassword(password, stored) {
  const got = await scrypt(String(password), Buffer.from(stored.salt, "hex"));
  return crypto.timingSafeEqual(got, Buffer.from(stored.hash, "hex"));
}

// ---------- TOTP (RFC 6238, SHA-1, 6 dígitos, 30 s) ----------
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
export function newTotpSecret() {
  return [...crypto.randomBytes(32)].map((b) => B32[b & 31]).join("");
}
function b32decode(s) {
  let bits = 0, val = 0;
  const out = [];
  for (const ch of s) {
    val = (val << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) { bits -= 8; out.push((val >>> bits) & 255); val &= (1 << bits) - 1; }
  }
  return Buffer.from(out);
}
export function totpAt(secret, step) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = crypto.createHmac("sha1", b32decode(secret)).update(msg).digest();
  const o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, "0");
}
/** Devolve o passo aceito, ou null. Passos já usados não valem de novo. */
export function matchTotp(secret, code, lastStep = 0, now = Date.now()) {
  const step = Math.floor(now / 30000);
  for (const s of [step, step - 1, step + 1]) {
    if (s > lastStep && sameText(totpAt(secret, s), code)) return s;
  }
  return null;
}
export const newRecoveryCodes = () =>
  Array.from({ length: 8 }, () => {
    const s = [...crypto.randomBytes(12)].map((b) => B32[b & 31]).join("").toLowerCase();
    return `${s.slice(0, 4)}-${s.slice(4, 8)}-${s.slice(8)}`;
  });
