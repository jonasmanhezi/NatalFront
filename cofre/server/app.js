import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { once } from "node:events";
import QRCode from "qrcode";
import { ROOT } from "./config.js";
import { fail, HttpError } from "./erro.js";
import { makeAuth } from "./auth.js";
import { makeProjects } from "./projetos.js";
import { zipStream } from "./zip.js";

const TYPES = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".ttf": "font/ttf", ".json": "application/json",
};
const CSP = [
  "default-src 'none'", "script-src 'self'", "worker-src 'self' blob:",
  "style-src 'self' 'unsafe-inline'", // o editor Monaco injeta estilos
  "img-src 'self' data:", "font-src 'self' data:", "connect-src 'self'",
  "base-uri 'none'", "form-action 'self'", "frame-ancestors 'none'",
].join("; ");

export function createApp({ cfg, db, box, setupKey }) {
  const auth = makeAuth({ db, box, setupKey });
  const projects = makeProjects({ db, box, cfg });
  const cookieName = cfg.secure ? "__Host-cofre" : "cofre";
  const cookie = (value, age) =>
    `${cookieName}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${cfg.secure ? "; Secure" : ""}`;

  const clientIp = (req) => {
    const direct = req.socket.remoteAddress || "?";
    if (!cfg.proxyHops) return direct;
    // Conta da direita para a esquerda: só o que os proxies confiáveis escreveram.
    const list = String(req.headers["x-forwarded-for"] || "").split(",").map((s) => s.trim()).filter(Boolean);
    return (list[list.length - cfg.proxyHops] || direct).slice(0, 64);
  };
  const readCookie = (req) => {
    for (const part of String(req.headers.cookie || "").split(";")) {
      const i = part.indexOf("=");
      if (part.slice(0, i).trim() === cookieName) return part.slice(i + 1).trim();
    }
    return null;
  };
  async function body(req, max) {
    if (!/^application\/json\b/.test(req.headers["content-type"] || "")) fail(415, "Envie JSON.");
    if (Number(req.headers["content-length"]) > max) fail(413, "Envio grande demais.");
    const chunks = [];
    let n = 0;
    for await (const c of req) {
      n += c.length;
      if (n > max) fail(413, "Envio grande demais.");
      chunks.push(c);
    }
    let v;
    try { v = JSON.parse(Buffer.concat(chunks).toString()); } catch { fail(400, "JSON inválido."); }
    return v && typeof v === "object" && !Array.isArray(v) ? v : fail(400, "JSON inválido.");
  }
  // Barra pedidos disparados por outros sites usando o cookie do dono.
  function checkOrigin(req) {
    const o = req.headers.origin;
    if (!o) fail(403, "Origem ausente.");
    const ok = cfg.origin ? o === cfg.origin : o === `http://${req.headers.host}`;
    if (!ok) fail(403, "Origem recusada. Confira o PUBLIC_URL do servidor.");
  }
  const json = (res, status, data, headers = {}) => {
    res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", ...headers });
    res.end(JSON.stringify(data));
  };
  const attachment = (name) => `attachment; filename="arquivo"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, escape)}`;

  async function api(req, res, url) {
    const { method } = req;
    const seg = url.pathname.split("/").slice(2).map((s) => {
      try { return decodeURIComponent(s); } catch { return fail(400, "Endereço inválido."); }
    });
    const route = `${method} ${seg[0]}`;
    const write = method !== "GET";
    const ip = clientIp(req);
    const ua = req.headers["user-agent"];

    // ---------- quem está pedindo ----------
    let who = null;
    const bearer = /^Bearer (\S+)$/.exec(req.headers.authorization || "");
    if (bearer) {
      who = await auth.bearer(bearer[1]);
      if (!who) fail(401, "Token inválido ou vencido.");
    } else {
      if (write) checkOrigin(req);
      who = await auth.session(readCookie(req));
    }

    // ---------- sem login ----------
    if (route === "GET status") return json(res, 200, { configured: await auth.configured(), authed: Boolean(who) });
    if (route === "POST setup" && seg[1] === "begin") {
      const { secret } = await auth.setupBegin(await body(req, 10000), ip);
      const uri = `otpauth://totp/Cofre:${encodeURIComponent(url.hostname)}?secret=${secret}&issuer=Cofre`;
      return json(res, 200, { secret, qr: await QRCode.toDataURL(uri, { margin: 2, width: 440 }) });
    }
    if (route === "POST setup" && seg[1] === "finish") {
      const { token, recovery } = await auth.setupFinish(await body(req, 10000), ip, ua);
      return json(res, 200, { recovery }, { "Set-Cookie": cookie(token, 30 * 86400) });
    }
    if (route === "POST login") {
      const token = await auth.login(await body(req, 10000), ip, ua);
      return json(res, 200, { ok: true }, { "Set-Cookie": cookie(token, 30 * 86400) });
    }

    if (!who) fail(401, "Entre no cofre primeiro.");

    // ---------- projetos (navegador e tokens) ----------
    if (seg[0] === "projects") {
      if (write && !who.canWrite) fail(403, "Este token só pode ler.");
      const ref = seg[1];
      if (!ref) {
        if (method === "GET") return json(res, 200, { projects: await projects.list(), maxTotalBytes: cfg.maxTotalBytes });
        if (method === "POST") return json(res, 201, await projects.create(await body(req, 10000)));
      } else if (seg.length === 2) {
        if (method === "GET") return json(res, 200, await projects.get(ref));
        if (who.type !== "session") fail(403, "Renomear, mudar prazo e apagar projetos só pelo navegador.");
        if (method === "PATCH") return json(res, 200, await projects.update(ref, await body(req, 10000)));
        if (method === "DELETE") { await projects.remove(ref); return json(res, 200, { ok: true }); }
      } else if (seg[2] === "changes" && method === "POST") {
        return json(res, 200, await projects.change(ref, await body(req, cfg.maxBodyBytes), who.author));
      } else if (seg[2] === "file" && method === "GET") {
        const p = await projects.find(ref);
        const file = url.searchParams.get("path") || "";
        const f = await projects.read(p.id, file);
        // Sempre como download binário: código guardado nunca roda como página do cofre.
        res.writeHead(200, {
          "Content-Type": "application/octet-stream", "Content-Length": f.content.length,
          "Content-Disposition": attachment(file.split("/").pop()), "X-Version": f.version, "X-Sha256": f.sha,
        });
        return res.end(f.content);
      } else if (seg[2] === "zip" && method === "GET") {
        const p = await projects.find(ref);
        const files = await projects.listFiles(p.id);
        res.writeHead(200, { "Content-Type": "application/zip", "Content-Disposition": attachment(`${p.name}.zip`) });
        for await (const chunk of zipStream(files, async (f) => (await projects.read(p.id, f)).content)) {
          if (res.destroyed) return;
          if (!res.write(chunk)) await Promise.race([once(res, "drain"), once(res, "close")]);
        }
        return res.end();
      }
      fail(404, "Rota não encontrada.");
    }

    // ---------- conta: tokens não entram aqui ----------
    if (who.type !== "session") fail(403, "Disponível só pelo navegador.");
    if (route === "GET account") return json(res, 200, await auth.account(who.id));
    if (route === "POST logout") {
      await auth.endSession(who.id);
      return json(res, 200, { ok: true }, { "Set-Cookie": cookie("", 0), "Clear-Site-Data": '"cache", "storage"' });
    }
    if (route === "POST tokens") return json(res, 201, { token: await auth.createToken(await body(req, 10000), ip) });
    if (route === "DELETE tokens" && seg[1]) { await auth.deleteToken(seg[1], ip); return json(res, 200, { ok: true }); }
    if (route === "DELETE sessions") {
      if (seg[1] === "others") await auth.endOthers(who.id, ip);
      else await auth.endSession(seg[1]);
      return json(res, 200, { ok: true });
    }
    if (route === "POST password") {
      await auth.changePassword(await body(req, 10000), who.id, ip);
      return json(res, 200, { ok: true });
    }
    fail(404, "Rota não encontrada.");
  }

  // ---------- arquivos da interface ----------
  const MONACO = path.join(ROOT, "node_modules/monaco-editor/min/vs");
  const PUBLIC = path.join(ROOT, "public");
  function serveStatic(req, res, url) {
    if (!["GET", "HEAD"].includes(req.method)) fail(405, "Método não aceito.");
    let p;
    try { p = decodeURIComponent(url.pathname); } catch { fail(400, "Endereço inválido."); }
    if (p.includes("\0")) fail(400, "Endereço inválido.");
    const [base, rel] = p.startsWith("/vs/") ? [MONACO, p.slice(4)] : [PUBLIC, p === "/" ? "index.html" : p.slice(1)];
    const file = path.resolve(base, rel);
    if (!file.startsWith(base + path.sep) || !fs.statSync(file, { throwIfNoEntry: false })?.isFile()) fail(404, "Não encontrado.");
    const st = fs.statSync(file);
    const etag = `"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
    const headers = {
      "Content-Type": TYPES[path.extname(file)] || "application/octet-stream", ETag: etag,
      "Cache-Control": base === MONACO ? "public, max-age=86400" : "no-cache",
    };
    if (req.headers["if-none-match"] === etag) { res.writeHead(304, headers); return res.end(); }
    res.writeHead(200, { ...headers, "Content-Length": st.size });
    if (req.method === "HEAD") return res.end();
    fs.createReadStream(file).on("error", () => res.destroy()).pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    res.setHeader("Content-Security-Policy", CSP);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("X-Frame-Options", "DENY");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin");
    res.setHeader("Cross-Origin-Resource-Policy", "same-origin");
    res.setHeader("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    if (cfg.secure) res.setHeader("Strict-Transport-Security", "max-age=31536000");
    try {
      const url = new URL(req.url, cfg.origin || `http://${req.headers.host || "localhost"}`);
      if (url.pathname.startsWith("/api/")) {
        res.setHeader("Cache-Control", "no-store");
        await api(req, res, url);
      } else serveStatic(req, res, url);
    } catch (e) {
      const known = e instanceof HttpError;
      if (!known && e.code !== "ERR_INVALID_URL") console.error(e);
      if (res.headersSent) return res.destroy();
      if (!req.complete) res.setHeader("Connection", "close");
      json(res, known ? e.status : 500, { error: known ? e.message : "Erro interno no servidor.", ...(known ? e.extra : {}) });
    }
  });
  server.requestTimeout = 120000;
  server.headersTimeout = 20000;
  return { server, auth, projects };
}
