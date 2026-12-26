import {
  sha256, randomId, randomToken, sameText, hashPassword, checkPassword,
  newTotpSecret, matchTotp, newRecoveryCodes,
} from "./crypto.js";
import { fail } from "./erro.js";

const DAY = 86400000;
const SESSION_IDLE = 7 * DAY;
const SESSION_MAX = 30 * DAY;
const WINDOW = 15 * 60000;
const PER_IP = 8;
const GLOBAL = 100;

export function makeAuth({ db, box, setupKey }) {
  // ---------- limite de tentativas ----------
  const attempts = new Map();
  function hit(key, max) {
    const now = Date.now();
    const a = attempts.get(key);
    const cur = a && a.until > now ? a : { n: 0, until: now + WINDOW };
    cur.n++;
    attempts.set(key, cur);
    if (cur.n > max) {
      const min = Math.ceil((cur.until - now) / 60000);
      fail(429, `Muitas tentativas. Tente de novo em ${min} min.`);
    }
  }
  function guard(ip) {
    if (attempts.size > 10000) for (const [k, a] of attempts) if (a.until < Date.now()) attempts.delete(k);
    hit(`ip:${ip}`, PER_IP);
    hit("global", GLOBAL);
  }
  function forgive(ip) {
    attempts.delete(`ip:${ip}`);
    const g = attempts.get("global");
    if (g) g.n = Math.max(0, g.n - 1);
  }

  const event = async (kind, detail, ip) => {
    await db.q("INSERT INTO events (id, ts, kind, detail, ip) VALUES (?,?,?,?,?)", [randomId(), Date.now(), kind, detail, ip]);
  };

  async function getAuth(q = db.q, lock = "") {
    const { rows } = await q(`SELECT v FROM kv WHERE k = 'auth'${lock}`);
    return rows[0] ? JSON.parse(rows[0].v) : null;
  }
  const sealText = (s) => box.seal(Buffer.from(s)).toString("base64");
  const openText = (s) => box.open(Buffer.from(s, "base64")).toString();

  function checkNewPassword(p) {
    if (typeof p !== "string" || p.length < 12) fail(400, "A senha precisa ter pelo menos 12 caracteres.");
    if (p.length > 200) fail(400, "Senha longa demais.");
    if (new Set(p).size < 6) fail(400, "Senha repetitiva demais. Uma frase com 4 palavras funciona bem.");
  }

  /** Confere o segundo fator e queima o código usado, dentro de uma transação. */
  async function spendCode(code) {
    const c = String(code || "").trim().toLowerCase().replace(/\s/g, "");
    return db.tx(async (q) => {
      const auth = await getAuth(q, " FOR UPDATE");
      let how = null;
      if (/^\d{6}$/.test(c)) {
        const step = matchTotp(openText(auth.totp), c, auth.lastStep);
        if (step) { auth.lastStep = step; how = "app"; }
      } else if (c) {
        const h = sha256(c);
        const i = auth.recovery.findIndex((r) => sameText(r, h));
        if (i >= 0) { auth.recovery.splice(i, 1); how = "recuperacao"; }
      }
      if (how) await q("UPDATE kv SET v = ? WHERE k = 'auth'", [JSON.stringify(auth)]);
      return how;
    });
  }

  async function openSession(ip, ua) {
    const token = randomToken();
    const now = Date.now();
    await db.q("INSERT INTO sessions (id, hash, created, last_seen, ua, ip) VALUES (?,?,?,?,?,?)",
      [randomId(), sha256(token), now, now, String(ua || "").slice(0, 300), ip]);
    return token;
  }

  const checkSetupKey = async (key, ip) => {
    if (await getAuth()) fail(409, "O cofre já está configurado.");
    guard(ip);
    if (!sameText(String(key || "").trim(), setupKey)) fail(401, "Chave de instalação incorreta.");
    forgive(ip);
  };

  return {
    configured: async () => Boolean(await getAuth()),

    async setupBegin({ key }, ip) {
      await checkSetupKey(key, ip);
      return { secret: newTotpSecret() };
    },

    async setupFinish({ key, password, secret, code }, ip, ua) {
      await checkSetupKey(key, ip);
      checkNewPassword(password);
      if (!/^[A-Z2-7]{32}$/.test(String(secret))) fail(400, "Segredo inválido. Recarregue a página.");
      const step = matchTotp(secret, String(code || "").replace(/\s/g, ""));
      if (!step) fail(400, "O código do aplicativo não confere. Veja se o relógio do celular está certo.");
      const recovery = newRecoveryCodes();
      const auth = { ...(await hashPassword(password)), totp: sealText(secret), lastStep: step, recovery: recovery.map(sha256) };
      const { count } = await db.q("INSERT INTO kv (k, v) VALUES ('auth', ?) ON CONFLICT (k) DO NOTHING", [JSON.stringify(auth)]);
      if (!count) fail(409, "O cofre já está configurado.");
      await event("instalacao", "Cofre configurado", ip);
      return { token: await openSession(ip, ua), recovery };
    },

    async login({ password, code }, ip, ua) {
      const auth = await getAuth();
      if (!auth) fail(409, "O cofre ainda não foi configurado.");
      guard(ip);
      const okPass = typeof password === "string" && password.length <= 200 && (await checkPassword(password, auth));
      const how = okPass ? await spendCode(code) : null;
      if (!how) {
        await event("falha", "Tentativa de entrada recusada", ip);
        fail(401, "Senha ou código incorreto. Cada código vale uma vez só.");
      }
      forgive(ip);
      await event("entrada", how === "app" ? "Entrada com senha e código" : "Entrada com código de recuperação", ip);
      return openSession(ip, ua);
    },

    /** Pede o segundo fator de novo antes de ações sensíveis. */
    async stepUp(code, ip) {
      guard(ip);
      if (!(await spendCode(code))) fail(403, "Código incorreto ou já usado. Espere o próximo.");
      forgive(ip);
    },

    async session(token) {
      if (!token) return null;
      const { rows } = await db.q("SELECT * FROM sessions WHERE hash = ?", [sha256(token)]);
      const s = rows[0];
      if (!s) return null;
      const now = Date.now();
      if (now - s.last_seen > SESSION_IDLE || now - s.created > SESSION_MAX) {
        await db.q("DELETE FROM sessions WHERE id = ?", [s.id]);
        return null;
      }
      if (now - s.last_seen > 60000) await db.q("UPDATE sessions SET last_seen = ? WHERE id = ?", [now, s.id]);
      return { type: "session", id: s.id, author: "navegador", canWrite: true };
    },

    async bearer(token) {
      const { rows } = await db.q("SELECT * FROM tokens WHERE hash = ?", [sha256(token)]);
      const t = rows[0];
      const now = Date.now();
      if (!t || t.expires < now) return null;
      if (now - (t.last_used || 0) > 60000) await db.q("UPDATE tokens SET last_used = ? WHERE id = ?", [now, t.id]);
      return { type: "token", id: t.id, author: t.name, canWrite: t.scope === "write" };
    },

    async account(currentId) {
      const auth = await getAuth();
      const now = Date.now();
      const s = await db.q("SELECT id, created, last_seen, ua, ip FROM sessions WHERE last_seen > ? AND created > ? ORDER BY last_seen DESC",
        [now - SESSION_IDLE, now - SESSION_MAX]);
      const t = await db.q("SELECT id, name, scope, created, last_used, expires FROM tokens ORDER BY created DESC");
      const e = await db.q("SELECT ts, kind, detail, ip FROM events ORDER BY ts DESC LIMIT 30");
      return {
        sessions: s.rows.map((r) => ({ ...r, current: r.id === currentId })),
        tokens: t.rows, events: e.rows, recoveryLeft: auth.recovery.length,
      };
    },

    async createToken({ name, scope, days, code }, ip) {
      const n = String(name || "").trim().slice(0, 60);
      if (!n) fail(400, "Dê um nome para reconhecer este acesso depois.");
      if (!["read", "write"].includes(scope)) fail(400, "Permissão inválida.");
      if (![7, 30, 90, 365].includes(days)) fail(400, "Validade inválida.");
      await this.stepUp(code, ip);
      const token = `cofre_${randomToken()}`;
      const now = Date.now();
      await db.q("INSERT INTO tokens (id, hash, name, scope, created, last_used, expires) VALUES (?,?,?,?,?,NULL,?)",
        [randomId(), sha256(token), n, scope, now, now + days * DAY]);
      await event("token", `Acesso criado: ${n}`, ip);
      return token;
    },
    async deleteToken(id, ip) {
      await db.q("DELETE FROM tokens WHERE id = ?", [id]);
      await event("token", "Acesso revogado", ip);
    },
    async endSession(id) { await db.q("DELETE FROM sessions WHERE id = ?", [id]); },
    async endOthers(id, ip) {
      await db.q("DELETE FROM sessions WHERE id <> ?", [id]);
      await event("sessao", "Outras sessões encerradas", ip);
    },

    async changePassword({ current, password, code }, sessionId, ip) {
      checkNewPassword(password);
      guard(ip);
      if (typeof current !== "string" || current.length > 200 || !(await checkPassword(current, await getAuth()))) fail(403, "A senha atual não confere.");
      forgive(ip);
      await this.stepUp(code, ip);
      const next = await hashPassword(password);
      await db.tx(async (q) => {
        const auth = await getAuth(q, " FOR UPDATE");
        await q("UPDATE kv SET v = ? WHERE k = 'auth'", [JSON.stringify({ ...auth, ...next })]);
        await q("DELETE FROM sessions WHERE id <> ?", [sessionId]);
      });
      await event("senha", "Senha trocada; outras sessões encerradas", ip);
    },

    async cleanup() {
      const now = Date.now();
      await db.q("DELETE FROM sessions WHERE last_seen < ? OR created < ?", [now - SESSION_IDLE, now - SESSION_MAX]);
      await db.q("DELETE FROM tokens WHERE expires < ?", [now]);
      await db.q("DELETE FROM events WHERE ts < ?", [now - 90 * DAY]);
    },
  };
}
