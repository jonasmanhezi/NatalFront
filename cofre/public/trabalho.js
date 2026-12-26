// Área de trabalho: árvore de arquivos, abas e editor.
import { get, send, request, toBase64 } from "./api.js";
import { h, toast, field, formDialog, menu, size, date, plural } from "./ui.js";
import { openConnect } from "./conta.js";

const MAX_FILE = 5 * 1024 * 1024;
const BATCH = 6 * 1024 * 1024;
const SKIP = new Set([".git", "node_modules", ".venv", "venv", "__pycache__", ".next", ".DS_Store", ".cofre.json"]);
const P = encodeURIComponent;

let ws = null;
export const hasUnsaved = () => Boolean(ws && [...ws.tabs.values()].some((t) => t.dirty));
addEventListener("beforeunload", (e) => { if (hasUnsaved()) e.preventDefault(); });

let monacoReady;
const dark = matchMedia("(prefers-color-scheme: dark)");
function loadMonaco() {
  return (monacoReady ??= new Promise((ok, fail) => {
    window.require.config({ paths: { vs: "/vs" } });
    window.require(["vs/editor/editor.main"], () => {
      const m = window.monaco;
      m.editor.defineTheme("cofre-escuro", { base: "vs-dark", inherit: true, rules: [], colors: { "editor.background": "#151a19" } });
      m.editor.defineTheme("cofre-claro", { base: "vs", inherit: true, rules: [], colors: { "editor.background": "#fbfcfb" } });
      // Sem os outros arquivos do projeto, avisos de import e tipo seriam falsos.
      const ts = m.languages.typescript;
      for (const d of [ts?.typescriptDefaults, ts?.javascriptDefaults]) {
        d?.setDiagnosticsOptions({ noSemanticValidation: true });
        d?.setCompilerOptions({ ...d.getCompilerOptions(), jsx: ts.JsxEmit.Preserve, allowNonTsExtensions: true });
      }
      const theme = () => m.editor.setTheme(dark.matches ? "cofre-escuro" : "cofre-claro");
      theme();
      dark.addEventListener("change", theme);
      ok(m);
    }, () => { monacoReady = null; fail(new Error("O editor não carregou. Recarregue a página.")); });
  }));
}

export function closeWorkspace() {
  if (!ws) return;
  clearInterval(ws.timer);
  removeEventListener("keydown", ws.keys, true);
  document.removeEventListener("visibilitychange", ws.poll);
  for (const t of ws.tabs.values()) t.model?.dispose();
  ws.editor.dispose();
  ws = null;
}

let opening = 0;
export async function openWorkspace(root, id) {
  const turn = ++opening;
  const [monaco, project] = await Promise.all([loadMonaco(), get(`projects/${id}`)]);
  if (turn !== opening) return;
  closeWorkspace();
  document.title = `${project.name} · Cofre`;

  const s = ws = {
    id, project, monaco, tabs: new Map(), active: null, busy: false,
    open: new Set(), files: new Map(project.files.map((f) => [f.path, f])),
  };
  s.el = {
    tree: h("div", { class: "tree" }), tabs: h("div", { class: "tabs" }), strip: h("div", { class: "strip", hidden: true }),
    code: h("div"), blank: h("div", { class: "blank" }), left: h("span"), right: h("span"), pos: h("span"),
    save: h("button", { class: "main", onclick: () => save(s) }, "Salvar"),
  };
  const pickFiles = h("input", { type: "file", multiple: true, hidden: true, onchange: (e) => pick(s, e.target) });
  const pickFolder = h("input", { type: "file", webkitdirectory: true, hidden: true, onchange: (e) => pick(s, e.target) });
  const uploadBtn = h("button", { class: "ghost", onclick: () => menu(uploadBtn, [["Arquivos", () => pickFiles.click()], ["Pasta inteira", () => pickFolder.click()]]) }, "Enviar");
  const work = h("div", { class: "work files" },
    h("aside", { class: "side", "aria-label": "Arquivos" },
      h("div", { class: "tools" }, h("button", { class: "ghost", onclick: () => newFile(s) }, "Novo arquivo"), uploadBtn, pickFiles, pickFolder), s.el.tree),
    h("section", { class: "pane", "aria-label": "Editor" }, s.el.tabs, s.el.strip, h("div", { class: "editor" }, s.el.code, s.el.blank)));
  s.el.work = work;
  root.replaceChildren(
    h("div", { class: "top" },
      h("button", { class: "ghost home", onclick: () => { location.hash = "#/"; }, "aria-label": "Voltar aos projetos" }, h("img", { src: "/icone.svg", alt: "" }), h("span", { class: "word" }, "Projetos")),
      h("span", { class: "mute" }, "/"), h("span", { class: "name" }, project.name), h("span", { class: "gap" }),
      h("button", { class: "ghost files-btn", onclick: () => work.classList.toggle("files") }, "Arquivos"),
      h("button", { class: "ghost opt", onclick: openConnect }, "Conectar máquina"),
      h("button", { class: "ghost opt", onclick: () => { location.href = `/api/projects/${id}/zip`; } }, "Baixar .zip"), s.el.save),
    work, h("div", { class: "status" }, s.el.left, h("span", { class: "gap" }), s.el.pos, s.el.right));

  s.editor = monaco.editor.create(s.el.code, {
    model: null, automaticLayout: true, fontSize: 13.5, minimap: { enabled: innerWidth > 1100 }, scrollBeyondLastLine: false,
    fontFamily: 'ui-monospace, "Cascadia Code", "SF Mono", Menlo, Consolas, monospace', smoothScrolling: true, fixedOverflowWidgets: true,
    ariaLabel: "Editor de código",
  });
  s.editor.onDidChangeCursorPosition(({ position: p }) => { s.el.pos.textContent = `Linha ${p.lineNumber}, coluna ${p.column}`; });

  for (const zone of [s.el.tree, s.el.blank]) {
    const mark = zone === s.el.tree ? zone : zone.closest(".pane");
    zone.addEventListener("dragover", (e) => { e.preventDefault(); mark.classList.add("drop"); });
    zone.addEventListener("dragleave", () => mark.classList.remove("drop"));
    zone.addEventListener("drop", async (e) => {
      e.preventDefault();
      mark.classList.remove("drop");
      upload(s, await droppedFiles(e.dataTransfer));
    });
  }
  s.keys = (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key.toLowerCase() === "s") {
      e.preventDefault();
      if (!document.querySelector("dialog[open]")) save(s);
    }
  };
  addEventListener("keydown", s.keys, true);
  s.poll = () => { if (!document.hidden) refresh(s).catch(() => {}); };
  s.timer = setInterval(s.poll, 8000);
  document.addEventListener("visibilitychange", s.poll);
  drawTree(s);
  show(s, null);
}

// ---------- sincronização ----------
async function refresh(s) {
  if (s.busy || s !== ws) return;
  const p = await get(`projects/${s.id}`);
  if (s !== ws || s.busy || p.rev === s.project.rev) return;
  s.project = p;
  s.files = new Map(p.files.map((f) => [f.path, f]));
  for (const t of [...s.tabs.values()]) {
    const f = s.files.get(t.path);
    if (f?.version === t.version) continue;
    if (t.dirty) { t.conflict = f ? f.version : 0; continue; }
    if (f) await reload(s, t); else closeTab(s, t, true);
  }
  drawTree(s);
  drawTabs(s);
}
/** Manda mudanças e atualiza a lista local. */
async function change(s, body) {
  s.busy = true;
  try { await send("POST", `projects/${s.id}/changes`, body); } finally { s.busy = false; }
}

// ---------- árvore ----------
function drawTree(s) {
  const root = { dirs: new Map(), files: [] };
  for (const f of s.files.values()) {
    const parts = f.path.split("/");
    let n = root;
    for (const d of parts.slice(0, -1)) {
      if (!n.dirs.has(d)) n.dirs.set(d, { dirs: new Map(), files: [] });
      n = n.dirs.get(d);
    }
    n.files.push(f);
  }
  const out = [];
  const byName = (a, b) => a.localeCompare(b, "pt-BR", { numeric: true });
  const paint = (n, prefix, d) => {
    for (const name of [...n.dirs.keys()].sort(byName)) {
      const path = prefix + name;
      const open = s.open.has(path);
      const more = h("button", { class: "more", "aria-label": `Opções da pasta ${name}`, onclick: () => folderMenu(s, more, path) }, "•••");
      out.push(h("div", { class: "node", vars: { "--d": d } },
        h("button", { "aria-expanded": String(open), onclick: () => { if (open) s.open.delete(path); else s.open.add(path); drawTree(s); } },
          h("span", { class: `arrow${open ? " open" : ""}`, "aria-hidden": "true" }, "›"), h("span", { class: "n" }, name)), more));
      if (open) paint(n.dirs.get(name), `${path}/`, d + 1);
    }
    for (const f of n.files.sort((a, b) => byName(a.path, b.path))) {
      const name = f.path.slice(prefix.length);
      const more = h("button", { class: "more", "aria-label": `Opções de ${name}`, onclick: () => fileMenu(s, more, f) }, "•••");
      out.push(h("div", { class: `node${s.active?.path === f.path ? " on" : ""}`, vars: { "--d": d } },
        h("button", { title: `${f.path}\n${size(f.size)}, ${date(f.updated)}, por ${f.author}`, onclick: () => openFile(s, f.path) },
          h("span", { class: "arrow" }), h("span", { class: "n" }, name)), more));
    }
  };
  paint(root, "", 0);
  const top = s.el.tree.scrollTop;
  s.el.tree.replaceChildren(...(out.length ? out : [h("p", { class: "mute", vars: { padding: "12px" } }, "Vazio. Arraste arquivos ou uma pasta para cá.")]));
  s.el.tree.scrollTop = top;
  s.el.left.textContent = plural(s.files.size, "arquivo", "arquivos");
}

function newFile(s, folder = "") {
  return formDialog({
    title: "Novo arquivo", ok: "Criar arquivo", text: "Use / para criar dentro de uma pasta, como src/index.js.",
    fields: [field("Caminho", h("input", { name: "path", value: folder, required: true, maxlength: 400, autocomplete: "off", spellcheck: "false" }))],
    submit: async ({ path }) => {
      const p = path.trim().replace(/^\/+/, "");
      if (s.files.has(p)) throw new Error("Já existe um arquivo nesse caminho.");
      await change(s, { puts: [{ path: p, content: "", baseVersion: 0 }] });
      await refresh(s);
      reveal(s, p);
      openFile(s, p);
    },
  });
}
function reveal(s, path) {
  for (let i = path.indexOf("/"); i > 0; i = path.indexOf("/", i + 1)) s.open.add(path.slice(0, i));
  drawTree(s);
}

function askMove(s, from, title, list) {
  if (list.some((p) => s.tabs.get(p)?.dirty)) return toast("Salve as mudanças abertas antes de renomear.", true);
  return formDialog({
    title, ok: "Renomear", text: "Mude o nome ou a pasta. As barras separam as pastas.",
    fields: [field("Novo caminho", h("input", { name: "to", value: from, required: true, maxlength: 400, autocomplete: "off", spellcheck: "false" }))],
    submit: async ({ to }) => {
      const t = to.trim().replace(/^\/+|\/+$/g, "");
      if (!t || t === from) return;
      const moves = list.map((p) => ({ from: p, to: t + p.slice(from.length) }));
      await change(s, { moves });
      const was = s.active?.path;
      for (const p of list) { const tab = s.tabs.get(p); if (tab) closeTab(s, tab, true); }
      await refresh(s);
      reveal(s, moves[0].to);
      const next = moves.find((m) => m.from === was);
      if (next) openFile(s, next.to);
    },
  });
}
function askDelete(s, title, text, list) {
  return formDialog({
    title, text, ok: "Apagar", danger: true,
    submit: async () => {
      await change(s, { deletes: list });
      for (const p of list) { const t = s.tabs.get(p); if (t) closeTab(s, t, true); }
      await refresh(s);
    },
  });
}
const download = (s, path) => { location.href = `/api/projects/${s.id}/file?path=${P(path)}`; };
const fileMenu = (s, el, f) => menu(el, [
  ["Baixar", () => download(s, f.path)],
  ["Renomear ou mover", () => askMove(s, f.path, "Renomear arquivo", [f.path])],
  ["Apagar", () => askDelete(s, "Apagar arquivo?", `${f.path} some do cofre de vez.`, [f.path]), "bad"],
]);
const folderMenu = (s, el, dir) => {
  const list = [...s.files.keys()].filter((p) => p.startsWith(`${dir}/`));
  menu(el, [
    ["Novo arquivo aqui", () => newFile(s, `${dir}/`)],
    ["Renomear ou mover", () => askMove(s, dir, "Renomear pasta", list)],
    ["Apagar pasta", () => askDelete(s, "Apagar pasta?", `${dir} e ${plural(list.length, "arquivo somem", "arquivos somem")} do cofre de vez.`, list), "bad"],
  ]);
};

// ---------- abas e editor ----------
async function fetchFile(s, path) {
  const r = await request("GET", `projects/${s.id}/file?path=${P(path)}`);
  const bytes = new Uint8Array(await r.arrayBuffer());
  let text = null;
  // ignoreBOM mantém o BOM no texto, para salvar o arquivo igual ao original.
  if (!bytes.subarray(0, 8000).includes(0)) try { text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes); } catch { /* binário */ }
  return { text, version: Number(r.headers.get("X-Version")) };
}
async function openFile(s, path) {
  s.el.work.classList.remove("files");
  let t = s.tabs.get(path);
  if (!t) {
    let f;
    try { f = await fetchFile(s, path); } catch (e) { return toast(e.message, true); }
    if (s !== ws) return;
    t = s.tabs.get(path);
    if (!t) {
      t = { path, version: f.version, dirty: false, model: null, view: null };
      s.tabs.set(path, t);
      setText(s, t, f.text);
    }
  }
  show(s, t);
}
function setText(s, t, text) {
  t.dirty = false;
  if (text === null) { t.model?.dispose(); t.model = null; return; }
  const bom = text.startsWith("\ufeff");
  t.bom = bom;
  const body = bom ? text.slice(1) : text;
  if (t.model) { t.model.setValue(body); } else {
    t.model = s.monaco.editor.createModel(body, undefined, s.monaco.Uri.from({ scheme: "cofre", path: `/${s.id}/${t.path}` }));
    t.model.onDidChangeContent(() => {
      const dirty = t.model.getAlternativeVersionId() !== t.savedId;
      if (dirty !== t.dirty) { t.dirty = dirty; drawTabs(s); }
    });
  }
  t.savedId = t.model.getAlternativeVersionId();
  t.dirty = false;
}
async function reload(s, t) {
  const f = await fetchFile(s, t.path);
  if (s !== ws || !s.tabs.has(t.path)) return;
  const view = s.active === t ? s.editor.saveViewState() : null;
  t.version = f.version;
  t.conflict = undefined;
  setText(s, t, f.text);
  if (s.active === t) { show(s, t); if (view) s.editor.restoreViewState(view); }
}
function show(s, t) {
  if (s.active && s.active !== t && s.active.model) s.active.view = s.editor.saveViewState();
  s.active = t;
  s.editor.setModel(t?.model || null);
  if (t?.model) { if (t.view) s.editor.restoreViewState(t.view); s.editor.focus(); }
  s.el.blank.hidden = Boolean(t?.model);
  s.el.blank.replaceChildren(...(t
    ? [h("b", {}, "Este arquivo não é texto"), h("p", { class: "mute" }, "O cofre guarda o arquivo como está, mas não dá para editar aqui."), h("button", { onclick: () => download(s, t.path) }, "Baixar arquivo")]
    : [h("b", {}, s.files.size ? "Escolha um arquivo" : "Projeto vazio"), h("p", { class: "mute" }, s.files.size ? "Ou arraste mais arquivos e pastas para cá." : "Arraste arquivos ou uma pasta inteira para cá.")]));
  s.el.pos.textContent = "";
  s.el.right.textContent = t?.model ? t.model.getLanguageId() : "";
  drawTabs(s);
  drawTree(s);
}
function drawTabs(s) {
  s.el.tabs.replaceChildren(...[...s.tabs.values()].map((t) => {
    const name = t.path.split("/").pop();
    return h("div", { class: `tab${t === s.active ? " on" : ""}${t.dirty ? " dirty" : ""}` },
      h("button", { title: t.path, "aria-current": t === s.active ? "true" : null, onclick: () => show(s, t) }, name),
      h("button", { "aria-label": `Fechar ${name}`, onclick: () => closeTab(s, t) }, "×"));
  }));
  s.el.tabs.querySelector(".on")?.scrollIntoView({ block: "nearest", inline: "nearest" });
  const t = s.active;
  s.el.save.disabled = !t?.dirty;
  const clash = t && t.conflict !== undefined;
  s.el.strip.hidden = !clash;
  if (clash) {
    s.el.strip.replaceChildren(
      h("span", {}, t.conflict ? "Este arquivo mudou em outra máquina enquanto você editava." : "Este arquivo foi apagado em outra máquina enquanto você editava."),
      h("button", { onclick: () => (t.conflict ? reload(s, t).catch((e) => toast(e.message, true)) : closeTab(s, t, true)) }, t.conflict ? "Usar a versão do cofre" : "Descartar a minha"),
      h("button", { onclick: () => { t.version = t.conflict; t.conflict = undefined; save(s); } }, "Manter a minha"));
  }
}
function closeTab(s, t, force) {
  if (!force && t.dirty && !confirm(`Fechar ${t.path} sem salvar?`)) return;
  const list = [...s.tabs.values()];
  const i = list.indexOf(t);
  s.tabs.delete(t.path);
  if (s.active === t) { s.active = null; show(s, list[i + 1] || list[i - 1] || null); } else drawTabs(s);
  t.model?.dispose();
}
async function save(s) {
  const t = s.active;
  if (!t?.model || s.busy || t.conflict !== undefined) return;
  if (!t.dirty && s.files.get(t.path)?.version === t.version) return;
  const id = t.model.getAlternativeVersionId();
  const bytes = new TextEncoder().encode((t.bom ? "\ufeff" : "") + t.model.getValue());
  s.busy = true;
  try {
    const r = await send("POST", `projects/${s.id}/changes`, { puts: [{ path: t.path, content: toBase64(bytes), baseVersion: t.version }] });
    t.version = r.versions[t.path];
    t.savedId = id;
    t.dirty = t.model.getAlternativeVersionId() !== id;
    toast("Salvo.");
  } catch (e) {
    if (e.status === 409 && e.data?.path === t.path) t.conflict = e.data.version;
    else toast(e.message, true);
  } finally { s.busy = false; }
  drawTabs(s);
  refresh(s).catch(() => {});
}

// ---------- envio de arquivos ----------
function pick(s, input) {
  const list = [...input.files].map((file) => ({ path: file.webkitRelativePath || file.name, file }));
  input.value = "";
  upload(s, list);
}
async function droppedFiles(dt) {
  const out = [];
  const visit = async (entry, prefix) => {
    if (SKIP.has(entry.name)) return;
    const path = prefix + entry.name;
    if (entry.isFile) out.push({ path, file: await new Promise((ok, no) => entry.file(ok, no)) });
    else {
      const reader = entry.createReader();
      for (let part; (part = await new Promise((ok, no) => reader.readEntries(ok, no))).length; ) for (const e of part) await visit(e, `${path}/`);
    }
  };
  const entries = [...dt.items].map((i) => i.webkitGetAsEntry?.()).filter(Boolean);
  try { for (const e of entries) await visit(e, ""); } catch { toast("Não consegui ler tudo o que foi arrastado.", true); return []; }
  return out;
}
async function upload(s, list) {
  let items = list.filter(({ path }) => !path.split("/").some((p) => SKIP.has(p)));
  if (!items.length) return;
  // Uma pasta só arrastada para projeto vazio vira a raiz, para bater com a linha de comando.
  const top = items[0].path.split("/")[0];
  if (!s.files.size && items.every(({ path }) => path.startsWith(`${top}/`))) items = items.map((i) => ({ ...i, path: i.path.slice(top.length + 1) }));
  const big = items.filter((i) => i.file.size > MAX_FILE);
  items = items.filter((i) => i.file.size <= MAX_FILE);
  if (big.length) toast(`${plural(big.length, "arquivo passa", "arquivos passam")} de 5 MB e ${big.length === 1 ? "ficou" : "ficaram"} de fora.`, true);
  if (!items.length) return;
  const same = items.filter((i) => s.files.has(i.path)).length;
  if (same && !confirm(`${plural(same, "arquivo já existe", "arquivos já existem")} no projeto. Substituir?`)) return;
  if (items.some((i) => /(^|\/)\.env(\.|$)/.test(i.path)) && !confirm("Há arquivos .env, que costumam ter senhas. Enviar mesmo assim?")) {
    items = items.filter((i) => !/(^|\/)\.env(\.|$)/.test(i.path));
  }
  let sent = 0;
  try {
    let puts = [], bytes = 0;
    const flush = async () => {
      if (!puts.length) return;
      await change(s, { puts });
      sent += puts.length;
      s.el.left.textContent = `Enviando ${sent} de ${items.length}`;
      puts = []; bytes = 0;
    };
    for (const { path, file } of items) {
      if (bytes + file.size > BATCH || puts.length >= 500) await flush();
      puts.push({ path, content: toBase64(new Uint8Array(await file.arrayBuffer())) });
      bytes += file.size;
    }
    await flush();
    toast(`${plural(sent, "arquivo enviado", "arquivos enviados")}.`);
  } catch (e) { toast(`${e.message}${sent ? ` ${plural(sent, "arquivo já foi", "arquivos já foram")} enviado(s).` : ""}`, true); }
  await refresh(s).catch(() => {});
  if (s === ws) { drawTree(s); if (!s.active) show(s, null); }
}
