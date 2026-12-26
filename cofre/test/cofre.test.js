import test, { before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFile, execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { loadConfig } from "../server/config.js";
import { openDb, pgOptions } from "../server/db.js";
import { makeBox, matchTotp, totpAt } from "../server/crypto.js";
import { createApp } from "../server/app.js";

// Para testar no Postgres: TEST_DATABASE_URL=postgres://... npm test (o banco é apagado!)
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "cofre-"));
const CLI = fileURLToPath(new URL("../public/cofre.mjs", import.meta.url));
const PASS = "quatro palavras bem longas";
const b64 = (s) => Buffer.from(s).toString("base64");
let base, db, server, cookie, secret, recovery, token, ro, pid;

const req = (method, route, body, headers = {}) => fetch(`${base}/api/${route}`, {
  method, body: body && JSON.stringify(body),
  headers: { Origin: base, ...(body ? { "Content-Type": "application/json" } : {}), ...headers },
});
const me = (m, r, b) => req(m, r, b, { Cookie: cookie });
const bot = (m, r, b, t = token) => req(m, r, b, { Authorization: `Bearer ${t}`, Origin: "" });
const resetAttempts = async () => { // novo processo = contador zerado
  server.close(); server.closeAllConnections();
  await start();
};
let cfg;
async function start() {
  ({ server } = createApp({ cfg, db, box: makeBox(cfg), setupKey: "chave-de-teste" }));
  await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
  base = `http://127.0.0.1:${server.address().port}`;
}
before(async () => {
  cfg = loadConfig({ DATA_DIR: tmp, DATABASE_URL: process.env.TEST_DATABASE_URL, DATABASE_CA: process.env.TEST_DATABASE_CA, ENCRYPTION_KEY: "x".repeat(40), MAX_TOTAL_MB: "8" });
  db = await openDb(cfg);
  for (const t of ["files", "projects", "tokens", "sessions", "events", "kv"]) await db.q(`DELETE FROM ${t}`);
  await start();
});
after(async () => { server.close(); server.closeAllConnections(); await db.close(); fs.rmSync(tmp, { recursive: true }); });

test("TOTP bate com o vetor da RFC 6238 e não aceita repetição", () => {
  const s = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ";
  assert.equal(totpAt(s, 1), "287082");
  assert.equal(matchTotp(s, "287082", 0, 59000), 1);
  assert.equal(matchTotp(s, "287082", 1, 59000), null);
});

test("configuração recusa ambiente inseguro", () => {
  assert.throws(() => loadConfig({ PUBLIC_URL: "http://exemplo.com" }), /https/);
  assert.throws(() => loadConfig({ PUBLIC_URL: "https://exemplo.com" }), /ENCRYPTION_KEY/);
  assert.equal(loadConfig({}).host, "127.0.0.1");
});

test("banco externo sempre usa TLS conferido", () => {
  const o = pgOptions({ databaseUrl: "postgres://u:p@a.pooler.supabase.com:5432/postgres?sslmode=disable" });
  assert.deepEqual(o.ssl, { rejectUnauthorized: true });
  assert.ok(!o.connectionString.includes("sslmode"));
});

test("instalação exige chave, senha forte e código", async () => {
  assert.equal((await req("GET", "projects")).status, 401);
  assert.equal((await req("POST", "setup/begin", { key: "errada" })).status, 401);
  ({ secret } = await (await req("POST", "setup/begin", { key: "chave-de-teste" })).json());
  const step = Math.floor(Date.now() / 30000);
  const f = { key: "chave-de-teste", secret, password: PASS, code: totpAt(secret, step - 1) };
  assert.equal((await req("POST", "setup/finish", { ...f, password: "curta" })).status, 400);
  assert.equal((await req("POST", "setup/finish", { ...f, code: "abc" })).status, 400);
  const r = await req("POST", "setup/finish", f);
  assert.equal(r.status, 200);
  assert.match(r.headers.get("set-cookie"), /HttpOnly; SameSite=Strict/);
  cookie = r.headers.get("set-cookie").split(";")[0];
  ({ recovery } = await r.json());
  assert.equal(recovery.length, 8);
  assert.equal((await req("POST", "setup/begin", { key: "chave-de-teste" })).status, 409);
});

test("login: senha e código juntos, código de recuperação vale uma vez, tentativas limitadas", async () => {
  assert.equal((await req("POST", "login", { password: PASS, code: "000000x" })).status, 401);
  assert.equal((await req("POST", "login", { password: "errada errada", code: recovery[0] })).status, 401);
  assert.equal((await req("POST", "login", { password: PASS, code: recovery[0] })).status, 200);
  assert.equal((await req("POST", "login", { password: PASS, code: recovery[0] })).status, 401);
  let last;
  for (let i = 0; i < 9; i++) last = await req("POST", "login", { password: "x", code: "1" });
  assert.equal(last.status, 429);
  assert.equal((await me("GET", "account")).status, 200, "quem já entrou continua dentro");
  await resetAttempts();
});

test("pedidos vindos de outro site são recusados", async () => {
  for (const o of ["https://mal.example", "null", ""]) {
    assert.equal((await req("POST", "projects", { name: "x" }, { Cookie: cookie, Origin: o })).status, 403);
  }
});

test("projetos e arquivos: grava cifrado, detecta conflito, recusa caminhos perigosos", async () => {
  ({ id: pid } = await (await me("POST", "projects", { name: "teste" })).json());
  assert.equal((await me("POST", "projects", { name: "teste" })).status, 409);
  const put = (p, c, v) => me("POST", `projects/${pid}/changes`, { puts: [{ path: p, content: b64(c), baseVersion: v }] });
  assert.equal((await put("src/a.js", "SEGREDO-VISIVEL", 0)).status, 200);
  const { rows } = await db.q("SELECT content FROM files");
  assert.ok(!Buffer.from(rows[0].content).includes("SEGREDO"));
  assert.equal((await put("src/a.js", "dois", 1)).status, 200);
  assert.equal((await put("src/a.js", "velho", 1)).status, 409);
  const f = await me("GET", `projects/${pid}/file?path=src/a.js`);
  assert.match(f.headers.get("content-disposition"), /^attachment/);
  assert.equal(await f.text(), "dois");
  for (const p of ["../x", "/etc/x", "a/../b", "a\\b", ".git/hooks/x", "a/.GIT/x", "a//b", "c:x", "src/a.js/b", "src"]) {
    assert.ok([400, 409].includes((await put(p, "x")).status), p);
  }
  assert.equal((await put("g.bin", Buffer.alloc(5 * 1024 * 1024 + 1))).status, 413);
  assert.equal((await put("g1.bin", Buffer.alloc(5 * 1024 * 1024))).status, 200);
  assert.equal((await put("g2.bin", Buffer.alloc(5 * 1024 * 1024))).status, 413, "limite total");
  await me("POST", `projects/${pid}/changes`, { deletes: ["g1.bin"], moves: [{ from: "src/a.js", to: "lib/ação.js" }] });
  const p = await (await me("GET", `projects/${pid}`)).json();
  assert.deepEqual(p.files.map((x) => x.path), ["lib/ação.js"]);
});

test("envios simultâneos: só um vence", async () => {
  const { rev } = await (await me("GET", `projects/${pid}`)).json();
  const rs = await Promise.all([1, 2, 3, 4].map((i) => me("POST", `projects/${pid}/changes`, { baseRev: rev, puts: [{ path: "c.txt", content: b64(String(i)) }] })));
  assert.deepEqual(rs.map((r) => r.status).sort(), [200, 409, 409, 409]);
});

test("zip abre com o unzip do sistema", async () => {
  const f = path.join(tmp, "p.zip");
  fs.writeFileSync(f, Buffer.from(await (await me("GET", `projects/${pid}/zip`)).arrayBuffer()));
  execFileSync("python3", ["-c", "import sys,zipfile; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; assert z.read('lib/ação.js')==b'dois'", f]);
});

test("tokens: criação pede código, permissões respeitadas", async () => {
  const mk = async (scope, i) => (await me("POST", "tokens", { name: scope, scope, days: 7, code: recovery[i] })).json();
  assert.equal((await me("POST", "tokens", { name: "x", scope: "write", days: 7, code: "" })).status, 403);
  ({ token } = await mk("write", 1));
  ({ token: ro } = await mk("read", 2));
  assert.equal((await bot("GET", "projects", null, ro)).status, 200);
  assert.equal((await bot("POST", "projects", { name: "z" }, ro)).status, 403);
  assert.equal((await bot("GET", "account")).status, 403);
  assert.equal((await bot("DELETE", `projects/${pid}`)).status, 403);
  assert.equal((await bot("GET", "projects", null, "cofre_falso")).status, 401);
});

test("linha de comando: enviar, baixar, conflito e apagamento entre duas máquinas", async () => {
  const run = (dir, ...a) => new Promise((ok) => execFile(process.execPath, [CLI, ...a, "--pasta", dir],
    { env: { ...process.env, COFRE_URL: base, COFRE_TOKEN: token } }, (e, out, err) => ok({ code: e?.code || 0, out: out + err })));
  const A = path.join(tmp, "A"), B = path.join(tmp, "B");
  const w = (d, p, c) => { fs.mkdirSync(path.dirname(path.join(d, p)), { recursive: true }); fs.writeFileSync(path.join(d, p), c); };
  const r = (d, p) => fs.readFileSync(path.join(d, p), "utf8");
  fs.mkdirSync(B);
  w(A, "a.txt", "1"); w(A, "sub/b.txt", "2"); w(A, ".env", "SENHA=1"); w(A, "node_modules/x.js", "x");
  let o = await run(A, "enviar", "cli");
  assert.equal(o.code, 0, o.out);
  assert.match(o.out, /2 enviado.*[\s\S]*\.env/);
  assert.equal((await run(B, "baixar", "cli")).code, 0);
  assert.equal(r(B, "sub/b.txt"), "2");
  // B edita e apaga; A recebe
  w(B, "a.txt", "1b"); fs.rmSync(path.join(B, "sub/b.txt"));
  o = await run(B, "enviar");
  assert.match(o.out, /1 enviado\(s\), 1 apagado/);
  w(A, "novo.txt", "n");
  assert.equal((await run(A, "enviar")).code, 1, "A está atrás e não pode enviar");
  o = await run(A, "baixar");
  assert.equal(o.code, 0, o.out);
  assert.equal(r(A, "a.txt"), "1b");
  assert.ok(!fs.existsSync(path.join(A, "sub/b.txt")));
  assert.equal(r(A, "novo.txt"), "n");
  assert.equal((await run(A, "enviar")).code, 0);
  // os dois mudam o mesmo arquivo
  w(A, "a.txt", "deA"); await run(A, "enviar");
  w(B, "a.txt", "deB");
  o = await run(B, "baixar");
  assert.equal(o.code, 1);
  assert.equal(r(B, "a.txt"), "deB", "nada é sobrescrito sem --forcar");
  assert.equal((await run(B, "baixar", "--forcar")).code, 0);
  assert.equal(r(B, "a.txt"), "deA");
  assert.match((await run(B, "estado")).out, /não tem novidade[\s\S]*Nada mudou/);
  // link simbólico não serve de saída da pasta
  const C = path.join(tmp, "C"), fora = path.join(tmp, "fora");
  fs.mkdirSync(C); fs.mkdirSync(fora);
  await bot("POST", "projects/cli/changes", { puts: [{ path: "l/x.txt", content: b64("x") }] });
  fs.symlinkSync(fora, path.join(C, "l"));
  assert.equal((await run(C, "baixar", "cli", "--forcar")).code, 1);
  assert.deepEqual(fs.readdirSync(fora), []);
});

test("projeto vencido some", async () => {
  const p = await (await me("POST", "projects", { name: "curto", expiresInDays: 1 })).json();
  await db.q("UPDATE projects SET expires = ? WHERE id = ?", [Date.now() - 1, p.id]);
  assert.equal((await me("GET", `projects/${p.id}`)).status, 404);
  assert.equal((await me("POST", "projects", { name: "curto" })).status, 201, "o nome fica livre");
});

test("trocar senha encerra outras sessões", async () => {
  const old = (await req("POST", "login", { password: PASS, code: recovery[3] })).headers.get("set-cookie").split(";")[0];
  const r = await me("POST", "password", { current: PASS, password: "outra frase bem comprida", code: recovery[4] });
  assert.equal(r.status, 200, await r.text());
  assert.equal((await req("GET", "account", null, { Cookie: old })).status, 401);
  assert.equal((await me("GET", "account")).status, 200);
});

test("arquivos estáticos não escapam da pasta pública", async () => {
  for (const p of ["/..%2fpackage.json", "/%2e%2e/server/app.js", "/vs/..%2f..%2fpackage.json", "/%00"]) {
    assert.ok((await fetch(base + p)).status >= 400, p);
  }
  const r = await fetch(base);
  assert.match(r.headers.get("content-security-policy"), /script-src 'self';/);
});
