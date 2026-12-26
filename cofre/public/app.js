import { get, send, whenLoggedOut } from "./api.js";
import { h, toast, field, formDialog, menu, size, date, plural } from "./ui.js";
import { openWorkspace, closeWorkspace, hasUnsaved } from "./trabalho.js";
import { openSecurity, openConnect } from "./conta.js";

const app = document.getElementById("app");
const logo = () => h("img", { class: "logo", src: "/icone.svg", alt: "" });
const codeInput = (extra = {}) => h("input", { name: "code", class: "code-input", autocomplete: "one-time-code", required: true, maxlength: 14, ...extra });

function gate(node) {
  closeWorkspace();
  app.replaceChildren(h("div", { class: "gate" }, node));
  node.querySelector("input")?.focus();
}
function gateForm({ title, text, body, ok, submit }) {
  const err = h("p", { class: "error", role: "alert" });
  const btn = h("button", { class: "main" }, ok);
  const form = h("form", {
    onsubmit: async (e) => {
      e.preventDefault();
      btn.disabled = true;
      err.textContent = "";
      try { await submit(Object.fromEntries(new FormData(form))); } catch (x) { err.textContent = x.message; }
      btn.disabled = false;
    },
  }, logo(), h("h1", {}, title), h("p", { class: "mute" }, text), ...body, err, btn);
  gate(form);
}

// ---------- entrada ----------
function loginScreen(text = "Acesso de uma pessoa só. Digite a senha e o código do aplicativo.") {
  gateForm({
    title: "Entrar no cofre", text, ok: "Entrar",
    body: [
      field("Senha", h("input", { name: "password", type: "password", autocomplete: "current-password", required: true })),
      field("Código do aplicativo ou de recuperação", codeInput()),
    ],
    submit: async (v) => { await send("POST", "login", v); route(); },
  });
}

function setupScreen() {
  gateForm({
    title: "Configurar o cofre", ok: "Continuar",
    text: "Cole a chave de instalação. Ela é a SETUP_KEY do servidor, ou aparece no log quando ele liga.",
    body: [field("Chave de instalação", h("input", { name: "key", type: "password", autocomplete: "off", required: true }))],
    submit: async ({ key }) => {
      const { secret, qr } = await send("POST", "setup/begin", { key });
      setupAccess(key, secret, qr);
    },
  });
}
function setupAccess(key, secret, qr) {
  gateForm({
    title: "Criar o acesso único", ok: "Criar acesso",
    text: "Escolha uma senha longa e ligue um aplicativo autenticador, como Google Authenticator, Authy ou 1Password.",
    body: [
      field("Senha (mínimo de 12 caracteres)", h("input", { name: "password", type: "password", autocomplete: "new-password", minlength: 12, required: true })),
      field("Repita a senha", h("input", { name: "again", type: "password", autocomplete: "new-password", required: true })),
      h("img", { class: "qr", src: qr, alt: "QR code para o aplicativo autenticador" }),
      h("p", { class: "mute" }, "Leia o QR code no aplicativo. Se não der, digite esta chave:"),
      h("pre", {}, secret),
      field("Código de 6 números que o aplicativo mostra", codeInput({ inputmode: "numeric", maxlength: 7 })),
    ],
    submit: async ({ password, again, code }) => {
      if (password !== again) throw new Error("As senhas não são iguais.");
      const { recovery } = await send("POST", "setup/finish", { key, password, secret, code });
      gate(h("section", {}, logo(), h("h1", {}, "Guarde os códigos de recuperação"),
        h("p", { class: "mute" }, "Se perder o celular, cada um destes substitui o código do aplicativo uma vez. Eles não aparecem de novo. Guarde fora deste computador."),
        h("ul", { class: "codes" }, recovery.map((c) => h("li", {}, c))),
        h("button", { class: "main", onclick: () => route() }, "Já guardei, abrir o cofre")));
    },
  });
}

// ---------- projetos ----------
const EXPIRY = [["", "Nunca"], ["1", "Em 1 dia"], ["7", "Em 7 dias"], ["30", "Em 30 dias"], ["90", "Em 90 dias"]];
const expirySelect = () => h("select", { name: "days" }, EXPIRY.map(([v, l]) => h("option", { value: v }, l)));
const days = (v) => (v ? Number(v) : null);

async function newProject() {
  const p = await formDialog({
    title: "Novo projeto", ok: "Criar projeto",
    fields: [
      field("Nome", h("input", { name: "name", required: true, maxlength: 60, placeholder: "meu-projeto", autocomplete: "off" })),
      field("Apagar automaticamente", expirySelect()),
    ],
    submit: (v) => send("POST", "projects", { name: v.name, expiresInDays: days(v.days) }),
  });
  if (p) location.hash = `#/p/${p.id}`;
}

async function projectsScreen() {
  const { projects, maxTotalBytes } = await get("projects");
  closeWorkspace();
  document.title = "Cofre";
  const used = projects.reduce((n, p) => n + p.size, 0);
  const row = (p) => {
    const more = h("button", { class: "ghost", "aria-label": `Opções de ${p.name}`, onclick: () => menu(more, [
      ["Baixar .zip", () => { location.href = `/api/projects/${p.id}/zip`; }],
      ["Renomear", () => formDialog({
        title: "Renomear projeto", fields: [field("Nome", h("input", { name: "name", value: p.name, required: true, maxlength: 60 }))],
        submit: (v) => send("PATCH", `projects/${p.id}`, { name: v.name }),
      }).then((ok) => ok && projectsScreen())],
      ["Mudar prazo", () => formDialog({
        title: "Apagar automaticamente", text: "O prazo conta a partir de agora. Quando vence, o projeto é apagado de vez.",
        fields: [field("Quando apagar", expirySelect())],
        submit: (v) => send("PATCH", `projects/${p.id}`, { expiresInDays: days(v.days) }),
      }).then((ok) => ok && projectsScreen())],
      ["Apagar projeto", () => formDialog({
        title: `Apagar "${p.name}"?`, text: `${plural(p.files, "arquivo some", "arquivos somem")} do cofre de vez. As cópias nas suas máquinas não mudam.`,
        ok: "Apagar projeto", danger: true, submit: () => send("DELETE", `projects/${p.id}`),
      }).then((ok) => ok && projectsScreen()), "bad"],
    ]) }, "•••");
    return h("li", {},
      h("button", { class: "open", onclick: () => { location.hash = `#/p/${p.id}`; } }, h("b", {}, p.name),
        h("span", { class: "mute" }, `${plural(p.files, "arquivo", "arquivos")}, ${size(p.size)}. Mudou em ${date(p.updated)}.`,
          p.expires ? ` Será apagado em ${date(p.expires)}.` : "")), more);
  };
  app.replaceChildren(
    h("div", { class: "top" }, h("span", { class: "home" }, h("img", { src: "/icone.svg", alt: "" }), "Cofre"), h("span", { class: "gap" }),
      h("button", { class: "ghost", onclick: openConnect }, "Conectar máquina"),
      h("button", { class: "ghost", onclick: openSecurity }, "Segurança"),
      h("button", { class: "ghost", onclick: logout }, "Sair")),
    h("div", { class: "scroll" }, h("div", { class: "page" },
      h("header", {}, h("div", {}, h("h1", {}, "Projetos"), h("p", { class: "mute" }, `${size(used)} de ${size(maxTotalBytes)} usados`)),
        h("button", { class: "main", onclick: newProject }, "Novo projeto")),
      projects.length ? h("ul", { class: "rows" }, projects.map(row))
        : h("div", { class: "empty" }, h("b", {}, "Nenhum projeto ainda"),
          h("p", { class: "mute" }, "Crie um projeto e arraste uma pasta para dentro dele, ou conecte uma máquina para enviar pela linha de comando."),
          h("button", { onclick: openConnect }, "Conectar máquina")))));
}

async function logout() {
  await send("POST", "logout", {}).catch(() => {});
  loginScreen();
}

// ---------- navegação ----------
let current = location.hash;
async function route() {
  current = location.hash;
  try {
    const st = await get("status");
    if (!st.configured) return setupScreen();
    if (!st.authed) return loginScreen();
    const m = /^#\/p\/([a-f0-9]+)$/.exec(location.hash);
    if (!m) return await projectsScreen();
    await openWorkspace(app, m[1]);
  } catch (e) {
    if (e.status === 401) return;
    if (e.status === 404) { toast("Este projeto não existe mais.", true); location.hash = ""; return; }
    gate(h("section", {}, logo(), h("h1", {}, "Não deu para abrir"), h("p", { class: "mute" }, e.message),
      h("button", { class: "main", onclick: () => route() }, "Tentar de novo")));
  }
}
addEventListener("hashchange", () => {
  if (location.hash === current) return;
  if (hasUnsaved() && !confirm("Há arquivos sem salvar. Sair e perder essas mudanças?")) { history.replaceState(null, "", current || "/"); return; }
  route();
});
// Sessão caiu com texto não salvo: entra de novo por cima, sem perder o que está aberto.
let relogin = false;
whenLoggedOut(() => {
  if (!hasUnsaved()) return loginScreen("Sua sessão terminou. Entre de novo.");
  if (relogin) return;
  relogin = true;
  formDialog({
    title: "Sua sessão terminou", text: "Entre de novo para salvar o que está aberto. Nada foi perdido.", ok: "Entrar",
    fields: [field("Senha", h("input", { name: "password", type: "password", autocomplete: "current-password", required: true })), field("Código", codeInput())],
    submit: (v) => send("POST", "login", v),
  }).then(() => { relogin = false; });
});
route();
