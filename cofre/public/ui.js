/** Cria um elemento. Texto sempre entra como texto, nunca como HTML. */
export function h(tag, props = {}, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith("on")) el.addEventListener(k.slice(2), v);
    else if (k === "class") el.className = v;
    else if (k === "value") el.value = v;
    else if (k === "vars") for (const [n, x] of Object.entries(v)) el.style.setProperty(n, x);
    else el.setAttribute(k, v === true ? "" : v);
  }
  el.append(...kids.flat().filter((x) => x !== null && x !== undefined && x !== false));
  return el;
}

export function toast(text, bad = false) {
  const el = h("div", { class: bad ? "bad" : "" }, text);
  document.getElementById("avisos").append(el);
  setTimeout(() => el.remove(), bad ? 7000 : 3000);
}

export const field = (label, input) => h("label", { class: "field" }, h("span", {}, label), input);

export function openDialog(...content) {
  const d = h("dialog", {}, ...content);
  d.addEventListener("close", () => d.remove());
  document.body.append(d);
  d.showModal();
  return d;
}

/** Janela com formulário. submit(valores) pode lançar erro, que aparece na própria janela. */
export function formDialog({ title, text, fields = [], ok = "Salvar", danger, submit }) {
  return new Promise((resolve) => {
    let result = null;
    const err = h("p", { class: "error", role: "alert" });
    const btn = h("button", { class: danger ? "bad" : "main", type: "submit" }, ok);
    const form = h("form", {
      onsubmit: async (e) => {
        e.preventDefault();
        btn.disabled = true;
        err.textContent = "";
        try {
          result = (await submit(Object.fromEntries(new FormData(form)))) ?? true;
          d.close();
        } catch (x) { err.textContent = x.message; }
        btn.disabled = false;
      },
    }, h("h2", {}, title), text && h("p", { class: "mute" }, text), ...fields, err,
    h("div", { class: "end" }, h("button", { type: "button", onclick: () => d.close() }, "Cancelar"), btn));
    const d = openDialog(form);
    d.addEventListener("close", () => resolve(result));
    const first = form.querySelector("input, select");
    first?.focus();
    first?.select?.();
  });
}

export function menu(anchor, items) {
  document.querySelector(".menu")?.remove();
  const close = () => { m.remove(); document.removeEventListener("pointerdown", away, true); document.removeEventListener("keydown", esc, true); };
  const away = (e) => { if (!m.contains(e.target)) close(); };
  const esc = (e) => { if (e.key === "Escape") { close(); anchor.focus(); } };
  const m = h("div", { class: "menu" }, items.map(([label, fn, cls]) =>
    h("button", { class: cls || "", onclick: () => { close(); fn(); } }, label)));
  document.body.append(m);
  const r = anchor.getBoundingClientRect();
  m.style.left = `${Math.max(8, Math.min(r.left, innerWidth - m.offsetWidth - 8))}px`;
  m.style.top = `${r.bottom + m.offsetHeight > innerHeight ? Math.max(8, r.top - m.offsetHeight) : r.bottom}px`;
  document.addEventListener("pointerdown", away, true);
  document.addEventListener("keydown", esc, true);
  m.querySelector("button").focus();
}

export const size = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1).replace(".", ",")} KB` : `${(n / 1048576).toFixed(1).replace(".", ",")} MB`);
export const date = (t) => new Date(t).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" });
export const day = (t) => new Date(t).toLocaleDateString("pt-BR");
export const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
