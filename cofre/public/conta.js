import { get, send } from "./api.js";
import { h, toast, field, formDialog, openDialog, date, day } from "./ui.js";

const code = () => field("Código do aplicativo", h("input", { name: "code", class: "code-input", autocomplete: "one-time-code", required: true, maxlength: 14 }));

// ---------- conectar máquina ou IA ----------
export async function openConnect() {
  const token = await formDialog({
    title: "Conectar máquina ou IA", ok: "Gerar token",
    text: "Crie um token para cada computador ou IA. Assim dá para revogar um sem mexer nos outros.",
    fields: [
      field("Nome", h("input", { name: "name", required: true, maxlength: 60, placeholder: "Notebook do trabalho", autocomplete: "off" })),
      h("div", { class: "two" },
        field("Permissão", h("select", { name: "scope" }, h("option", { value: "write" }, "Ler e enviar"), h("option", { value: "read" }, "Só ler"))),
        field("Validade", h("select", { name: "days" }, [7, 30, 90, 365].map((d) => h("option", { value: d, selected: d === 90 }, `${d} dias`))))),
      code(),
    ],
    submit: async (v) => (await send("POST", "tokens", { ...v, days: Number(v.days) })).token,
  });
  if (token) showToken(token);
}
function showToken(token) {
  const o = location.origin;
  const d = openDialog(
    h("h2", {}, "Token criado"),
    h("p", { class: "mute" }, "Copie agora: ele não aparece de novo."),
    h("pre", {}, token),
    h("div", { class: "end" }, h("button", { class: "main", onclick: async () => {
      try { await navigator.clipboard.writeText(token); toast("Token copiado."); } catch { toast("Selecione e copie o texto do token.", true); }
    } }, "Copiar token")),
    h("h3", {}, "Em um computador seu (precisa do Node)"),
    h("pre", {}, `curl -fsSo cofre.mjs ${o}/cofre.mjs\nnode cofre.mjs entrar ${o}`),
    h("p", { class: "mute" }, "Depois, dentro da pasta do projeto:"),
    h("pre", {}, "node cofre.mjs enviar meu-projeto\nnode cofre.mjs baixar meu-projeto"),
    h("h3", {}, "Em uma IA"),
    h("p", { class: "mute" }, "Defina COFRE_URL e COFRE_TOKEN nas variáveis do ambiente dela e peça para usar o cofre.mjs. Sem Node, ela consegue baixar assim:"),
    h("pre", {}, `curl -H "Authorization: Bearer $COFRE_TOKEN" -o projeto.zip ${o}/api/projects/meu-projeto/zip`),
    h("div", { class: "end" }, h("button", { onclick: () => d.close() }, "Fechar")));
}

// ---------- segurança ----------
const agent = (ua) => {
  const b = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Navegador";
  const s = /Windows/.test(ua) ? "Windows" : /Android/.test(ua) ? "Android" : /iPhone|iPad/.test(ua) ? "iOS" : /Mac OS/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "";
  return s ? `${b} no ${s}` : b;
};

export async function openSecurity() {
  const box = h("div");
  const d = openDialog(box);
  const act = (fn, msg) => async () => {
    try { await fn(); toast(msg); await draw(); } catch (e) { toast(e.message, true); }
  };
  const draw = async () => {
    const a = await get("account");
    box.replaceChildren(h("div", {},
      h("h2", {}, "Segurança"),
      h("p", { class: "mute" }, `Restam ${a.recoveryLeft} códigos de recuperação.`),
      h("h3", {}, "Navegadores conectados"),
      h("ul", { class: "rows" }, a.sessions.map((s) => h("li", {},
        h("div", { class: "info" }, agent(s.ua), s.current && " (este)", h("div", { class: "mute" }, `Ativo em ${date(s.last_seen)}, IP ${s.ip}`)),
        !s.current && h("button", { class: "bad", onclick: act(() => send("DELETE", `sessions/${s.id}`), "Sessão encerrada.") }, "Encerrar")))),
      a.sessions.length > 1 && h("div", { class: "end" }, h("button", { onclick: act(() => send("DELETE", "sessions/others"), "Outras sessões encerradas.") }, "Encerrar todas as outras")),
      h("h3", {}, "Tokens de máquinas e IAs"),
      a.tokens.length ? h("ul", { class: "rows" }, a.tokens.map((t) => h("li", {},
        h("div", { class: "info" }, t.name, h("div", { class: "mute" },
          `${t.scope === "write" ? "Lê e envia" : "Só lê"}. Vence em ${day(t.expires)}. ${t.last_used ? `Usado em ${date(t.last_used)}.` : "Nunca usado."}`)),
        h("button", { class: "bad", onclick: act(() => send("DELETE", `tokens/${t.id}`), "Token revogado.") }, "Revogar"))))
        : h("p", { class: "mute" }, "Nenhum token criado."),
      h("h3", {}, "Atividade recente"),
      h("ul", { class: "rows" }, a.events.slice(0, 12).map((e) => h("li", {}, h("div", { class: "info" }, e.detail, h("div", { class: "mute" }, `${date(e.ts)}, IP ${e.ip}`))))),
      h("div", { class: "end" }, h("button", { onclick: password }, "Trocar senha"), h("button", { class: "main", onclick: () => d.close() }, "Fechar"))));
  };
  const password = async () => {
    const pass = (name, label, ac) => field(label, h("input", { name, type: "password", autocomplete: ac, required: true }));
    const ok = await formDialog({
      title: "Trocar senha", text: "Os outros navegadores saem do cofre. Os tokens continuam valendo.", ok: "Trocar senha",
      fields: [pass("current", "Senha atual", "current-password"), pass("password", "Senha nova (mínimo de 12 caracteres)", "new-password"), pass("again", "Repita a senha nova", "new-password"), code()],
      submit: (v) => { if (v.password !== v.again) throw new Error("As senhas novas não são iguais."); return send("POST", "password", v); },
    });
    if (ok) { toast("Senha trocada."); draw().catch(() => {}); }
  };
  try { await draw(); } catch (e) { d.close(); toast(e.message, true); }
}
