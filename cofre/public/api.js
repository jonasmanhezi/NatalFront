let onLogout = () => {};
export const whenLoggedOut = (fn) => { onLogout = fn; };

export async function request(method, route, body) {
  let r;
  try {
    r = await fetch(`/api/${route}`, {
      method, headers: body ? { "Content-Type": "application/json" } : {}, body: body && JSON.stringify(body),
    });
  } catch { throw new Error("Sem conexão com o cofre. Tente de novo."); }
  if (r.ok) return r;
  const data = await r.json().catch(() => ({}));
  if (r.status === 401 && route !== "login" && !route.startsWith("setup")) onLogout();
  throw Object.assign(new Error(data.error || `Erro ${r.status}`), { status: r.status, data });
}
export const get = async (route) => (await request("GET", route)).json();
export const send = async (method, route, body) => (await request(method, route, body)).json();

export function toBase64(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
