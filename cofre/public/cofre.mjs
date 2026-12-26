#!/usr/bin/env node
// Cofre na linha de comando. Precisa só do Node 18 ou mais novo.
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import readline from "node:readline";
import { execFileSync } from "node:child_process";

const HELP = `Uso: node cofre.mjs <comando>

  entrar <endereço>         guarda o endereço e o token nesta máquina
  lista                     mostra os projetos
  enviar [projeto]          manda a pasta atual para o cofre (cria o projeto se não existir)
  baixar [projeto]          traz o projeto para a pasta atual
  estado                    mostra o que mudou aqui e se há novidade no cofre

Opções
  --pasta <caminho>         usa outra pasta em vez da atual
  --com-env                 inclui arquivos .env no envio
  --forcar                  ignora conflitos: enviar sobrescreve o cofre, baixar sobrescreve a pasta

Depois do primeiro enviar ou baixar, o nome do projeto fica lembrado na pasta.
Em máquinas de IA, use as variáveis COFRE_URL e COFRE_TOKEN em vez de "entrar".`;

const CONFIG = path.join(os.homedir(), ".cofre", "acesso.json");
const LINK = ".cofre.json";
const SKIP = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", ".next", ".DS_Store", LINK]);
const BATCH = 6 * 1024 * 1024;
const MAX_FILE = 5 * 1024 * 1024;

const die = (m) => { console.error(m); process.exit(1); };
const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");

const args = process.argv.slice(2);
const flag = (n) => { const i = args.indexOf(n); if (i < 0) return false; args.splice(i, 1); return true; };
const option = (n) => { const i = args.indexOf(n); return i < 0 ? null : args.splice(i, 2)[1]; };
const force = flag("--forcar");
const withEnv = flag("--com-env");
const root = path.resolve(option("--pasta") || ".");
const [cmd, arg] = args;

function access() {
  if (process.env.COFRE_URL && process.env.COFRE_TOKEN) return { url: process.env.COFRE_URL, token: process.env.COFRE_TOKEN };
  try { return JSON.parse(fs.readFileSync(CONFIG, "utf8")); } catch { die("Esta máquina ainda não tem acesso. Rode: node cofre.mjs entrar https://seu-cofre"); }
}
function cleanUrl(raw) {
  let u;
  try { u = new URL(raw); } catch { die("Endereço inválido. Exemplo: https://meu-cofre.onrender.com"); }
  if (u.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(u.hostname)) die("Use um endereço https://, senão o token trafega aberto.");
  return u.origin;
}
let conn;
async function call(method, route, body) {
  conn ??= access();
  let r;
  try {
    r = await fetch(`${cleanUrl(conn.url)}/api/${route}`, {
      method, redirect: "error",
      headers: { Authorization: `Bearer ${conn.token}`, ...(body ? { "Content-Type": "application/json" } : {}) },
      body: body && JSON.stringify(body),
    });
  } catch (e) { die(`Não consegui falar com o cofre: ${e.cause?.message || e.message}`); }
  if (r.ok) return r;
  const e = await r.json().catch(() => ({}));
  const err = new Error(e.error || `Erro ${r.status}`);
  err.status = r.status;
  throw err;
}
const getJson = async (route) => (await call("GET", route)).json();
const P = encodeURIComponent;

// ---------- pasta local ----------
const readLink = () => { try { return JSON.parse(fs.readFileSync(path.join(root, LINK), "utf8")); } catch { return null; } };
const saveLink = (l) => fs.writeFileSync(path.join(root, LINK), JSON.stringify(l, null, 1));
const isEnv = (p) => { const n = p.split("/").pop(); return /^\.env(\.|$)/.test(n) && !/\.(example|sample|exemplo)$/.test(n); };

function walk(dir = "", out = []) {
  for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
    if (SKIP.has(e.name)) continue;
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (e.isDirectory()) walk(rel, out);
    else if (e.isFile()) out.push(rel);
  }
  return out;
}
function localFiles() {
  let list;
  try {
    // Dentro de um repositório, respeita o .gitignore.
    const git = (...a) => execFileSync("git", ["-C", root, ...a], { encoding: "utf8", maxBuffer: 1e8, stdio: ["ignore", "pipe", "ignore"] });
    list = git("ls-files", "-z", "--cached", "--others", "--exclude-standard").split("\0").filter(Boolean);
    list.push(...walk().filter(isEnv));
    list = [...new Set(list)];
  } catch { list = walk(); }
  const files = new Map();
  const skipped = [];
  for (const p of list) {
    if (p.split("/").some((s) => SKIP.has(s))) continue;
    const st = fs.lstatSync(path.join(root, p), { throwIfNoEntry: false });
    if (!st?.isFile()) continue;
    if (isEnv(p) && !withEnv) { skipped.push(`${p} (segredos; use --com-env para incluir)`); continue; }
    if (st.size > MAX_FILE) { skipped.push(`${p} (maior que 5 MB)`); continue; }
    if (/[\\<>:"|?*\u0000-\u001f]/.test(p)) { skipped.push(`${p} (nome não aceito)`); continue; }
    files.set(p, sha(fs.readFileSync(path.join(root, p))));
  }
  return { files, skipped };
}
/** Caminho seguro para gravar: dentro da pasta, fora do .git e sem atravessar links. */
function target(p) {
  const segs = p.split("/");
  if (segs.some((s) => !s || s === "." || s === ".." || /^(\.git|git~\d+)$/i.test(s) || /[\\:\u0000]/.test(s))) die(`Caminho recusado: ${p}`);
  let cur = root;
  for (const s of segs) {
    cur = path.join(cur, s);
    if (fs.lstatSync(cur, { throwIfNoEntry: false })?.isSymbolicLink()) die(`${p} passa por um link simbólico. Nada foi gravado nele.`);
  }
  return cur;
}
const localSha = (p) => { try { return sha(fs.readFileSync(target(p))); } catch { return null; } };

// ---------- comandos ----------
async function entrar() {
  if (!arg) die("Informe o endereço: node cofre.mjs entrar https://seu-cofre");
  const url = cleanUrl(arg);
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
  const token = await new Promise((ok) => {
    rl.question("Cole o token (não aparece na tela): ", (v) => { rl.close(); console.log(); ok(v.trim()); });
    if (process.stdin.isTTY) rl._writeToOutput = () => {};
  });
  conn = { url, token };
  await call("GET", "projects");
  fs.mkdirSync(path.dirname(CONFIG), { recursive: true, mode: 0o700 });
  fs.rmSync(CONFIG, { force: true });
  fs.writeFileSync(CONFIG, JSON.stringify(conn), { mode: 0o600 });
  console.log("Pronto, esta máquina tem acesso ao cofre.");
}

async function lista() {
  const { projects } = await getJson("projects");
  if (!projects.length) return console.log("Nenhum projeto ainda.");
  for (const p of projects) {
    const until = p.expires ? `, apaga em ${new Date(p.expires).toLocaleDateString("pt-BR")}` : "";
    console.log(`${p.name}  (${p.files} arquivos, ${new Date(p.updated).toLocaleString("pt-BR")}${until})`);
  }
}

function pickProject() {
  const link = readLink();
  const name = arg || link?.name || die("Diga o nome do projeto. Exemplo: node cofre.mjs enviar meu-projeto");
  return { name, link: link && (!arg || arg === link.name) ? link : null };
}

async function enviar() {
  let { name, link } = pickProject();
  let remote;
  try { remote = await getJson(`projects/${P(link?.id || name)}`); }
  catch (e) {
    if (e.status !== 404) throw e;
    if (link && !force) die("Este projeto não existe mais no cofre. Use --forcar para criar de novo.");
    remote = await (await call("POST", "projects", { name })).json();
    remote.files = [];
    link = null;
  }
  if (!link && remote.files.length && !force) die(`"${name}" já tem arquivos no cofre. Rode "baixar" antes, ou use --forcar para sobrescrever.`);
  if (link && link.rev !== remote.rev && !force) die('O cofre tem mudanças de outra máquina. Rode "baixar" antes, ou use --forcar para sobrescrever.');

  const { files, skipped } = localFiles();
  const there = new Map(remote.files.map((f) => [f.path, f.sha]));
  const puts = [...files].filter(([p, h]) => there.get(p) !== h);
  // Só apaga no cofre o que esta pasta já teve e não tem mais.
  const deletes = Object.keys(link?.files || {}).filter((p) => there.has(p) && !fs.existsSync(path.join(root, p)));

  const state = { id: remote.id, name: remote.name, rev: remote.rev, files: { ...(link?.files || {}) } };
  const send = async (batch, dels) => {
    const r = await (await call("POST", `projects/${P(remote.id)}/changes`, { baseRev: state.rev, deletes: dels, puts: batch })).json();
    state.rev = r.rev;
    for (const d of dels) delete state.files[d];
    for (const b of batch) state.files[b.path] = files.get(b.path);
    saveLink(state);
  };
  let batch = [], size = 0, dels = deletes;
  for (const [p] of puts) {
    const data = fs.readFileSync(path.join(root, p));
    files.set(p, sha(data));
    if (batch.length && (size + data.length > BATCH || batch.length >= 500)) { await send(batch, dels); batch = []; size = 0; dels = []; }
    batch.push({ path: p, content: data.toString("base64") });
    size += data.length;
  }
  if (batch.length || dels.length) await send(batch, dels);
  for (const [p, h] of files) state.files[p] = h;
  for (const p of Object.keys(state.files)) if (!fs.existsSync(path.join(root, p))) delete state.files[p];
  saveLink(state);
  console.log(`${state.name}: ${puts.length} enviado(s), ${deletes.length} apagado(s), ${files.size - puts.length} sem mudança.`);
  if (skipped.length) console.log(`Ficaram de fora:\n  ${skipped.join("\n  ")}`);
}

async function baixar() {
  const { name, link } = pickProject();
  const remote = await getJson(`projects/${P(link?.id || name)}`);
  const known = link?.files || {};
  const there = new Set(remote.files.map((f) => f.path));
  const todo = [], clash = [], gone = [];
  for (const f of remote.files) {
    const mine = localSha(f.path);
    if (mine === f.sha) continue;
    // Mudou aqui e não mudou no cofre: é trabalho local a enviar, não conflito.
    if (mine && known[f.path] === f.sha && !force) continue;
    if (fs.existsSync(target(f.path)) && mine !== known[f.path]) clash.push(f.path);
    todo.push(f);
  }
  for (const p of Object.keys(known)) {
    if (there.has(p)) continue;
    const mine = localSha(p);
    if (!mine) continue;
    if (mine !== known[p]) clash.push(`${p} (apagado no cofre)`);
    gone.push(p);
  }
  if (clash.length && !force) die(`Estes arquivos mudaram aqui e no cofre:\n  ${clash.join("\n  ")}\nNada foi alterado. Guarde uma cópia deles e use --forcar para ficar com a versão do cofre.`);

  // Baixa tudo antes de gravar, para não deixar a pasta pela metade.
  const got = new Map();
  const queue = [...todo];
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let f; (f = queue.shift()); ) {
      const data = Buffer.from(await (await call("GET", `projects/${P(remote.id)}/file?path=${P(f.path)}`)).arrayBuffer());
      if (sha(data) !== f.sha) die("O projeto mudou durante o download. Rode de novo.");
      got.set(f.path, data);
    }
  }));
  for (const p of gone) fs.rmSync(target(p));
  for (const [p, data] of got) {
    const t = target(p);
    fs.mkdirSync(path.dirname(t), { recursive: true });
    fs.writeFileSync(t, data);
  }
  saveLink({ id: remote.id, name: remote.name, rev: remote.rev, files: Object.fromEntries(remote.files.map((f) => [f.path, f.sha])) });
  console.log(`${remote.name}: ${got.size} baixado(s), ${gone.length} apagado(s), ${remote.files.length - got.size} já em dia ou só alterado(s) aqui.`);
}

async function estado() {
  const link = readLink() || die("Esta pasta ainda não está ligada a um projeto. Use enviar ou baixar.");
  const remote = await getJson(`projects/${P(link.id)}`);
  const { files } = localFiles();
  const lines = [];
  for (const [p, h] of files) if (link.files[p] !== h) lines.push(`${link.files[p] ? "mudou " : "novo  "} ${p}`);
  for (const p of Object.keys(link.files)) if (!fs.existsSync(path.join(root, p))) lines.push(`apagou ${p}`);
  console.log(`Projeto: ${remote.name}`);
  console.log(remote.rev === link.rev ? "O cofre não tem novidade." : 'O cofre tem mudanças de outra máquina: rode "baixar".');
  console.log(lines.length ? `Mudanças aqui:\n  ${lines.join("\n  ")}` : "Nada mudou aqui.");
}

const run = { entrar, lista, enviar, baixar, estado }[cmd];
if (!run) { console.log(HELP); process.exit(cmd && cmd !== "ajuda" && cmd !== "--help" ? 1 : 0); }
run().catch((e) => die(e.message));
