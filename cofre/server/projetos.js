import { randomId, sha256 } from "./crypto.js";
import { fail } from "./erro.js";

const DAY = 86400000;
export const EXPIRY_DAYS = [1, 7, 30, 90];

export function checkPath(p) {
  const bad = (why) => fail(400, `Caminho não aceito (${why}): ${String(p).slice(0, 120)}`);
  if (typeof p !== "string" || !p) bad("vazio");
  if (p.length > 400) bad("longo demais");
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f\\<>:"|?*]/.test(p)) bad("caractere inválido");
  for (const seg of p.split("/")) {
    if (!seg || seg === "." || seg === "..") bad("pasta inválida");
    if (/[. ]$/.test(seg)) bad("nome terminado em ponto ou espaço");
    if (/^(\.git|git~\d+)$/i.test(seg)) bad("a pasta .git não é guardada");
  }
  return p;
}
function checkName(name) {
  const n = String(name || "").trim();
  if (!/^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,59}$/u.test(n)) {
    fail(400, "Use até 60 letras, números, espaços, ponto, hífen ou sublinhado, começando por letra ou número.");
  }
  return n;
}
const isUnique = (e) => e.code === "23505" || /UNIQUE/.test(e.message);

export function makeProjects({ db, box, cfg }) {
  const now = () => Date.now();
  const meta = (p) => ({ id: p.id, name: p.name, rev: p.rev, created: p.created, updated: p.updated, expires: p.expires });

  async function find(ref) {
    const { rows } = await db.q("SELECT * FROM projects WHERE (id = ? OR name = ?) AND (expires IS NULL OR expires > ?)", [ref, ref, now()]);
    return rows[0] || fail(404, "Projeto não encontrado.");
  }
  function expiry(days) {
    if (days === null || days === undefined) return null;
    if (!EXPIRY_DAYS.includes(days)) fail(400, "Prazo inválido.");
    return now() + days * DAY;
  }
  const listFiles = async (id) =>
    (await db.q("SELECT path, version, size, sha, updated, author FROM files WHERE project_id = ? ORDER BY path", [id])).rows;

  async function read(projectId, path) {
    const { rows } = await db.q("SELECT * FROM files WHERE project_id = ? AND path = ?", [projectId, path]);
    if (!rows[0]) fail(404, "Arquivo não encontrado.");
    return { version: rows[0].version, sha: rows[0].sha, content: box.open(rows[0].content) };
  }

  return {
    find, listFiles, read,

    async list() {
      const { rows } = await db.q(
        `SELECT p.id, p.name, p.rev, p.created, p.updated, p.expires,
                COUNT(f.path) AS files, COALESCE(SUM(f.size), 0) AS size
         FROM projects p LEFT JOIN files f ON f.project_id = p.id
         WHERE p.expires IS NULL OR p.expires > ?
         GROUP BY p.id, p.name, p.rev, p.created, p.updated, p.expires ORDER BY p.updated DESC`, [now()]);
      return rows.map((r) => ({ ...r, files: Number(r.files), size: Number(r.size) }));
    },
    async get(ref) {
      const p = await find(ref);
      return { ...meta(p), files: await listFiles(p.id) };
    },

    async create({ name, expiresInDays }) {
      const p = { id: randomId(), name: checkName(name), rev: 0, created: now(), updated: now(), expires: expiry(expiresInDays) };
      // Libera o nome de um projeto que já venceu mas ainda não foi varrido.
      await db.q("DELETE FROM projects WHERE expires IS NOT NULL AND expires <= ?", [now()]);
      try {
        await db.q("INSERT INTO projects (id, name, rev, created, updated, expires) VALUES (?,?,?,?,?,?)",
          [p.id, p.name, p.rev, p.created, p.updated, p.expires]);
      } catch (e) {
        if (isUnique(e)) fail(409, "Já existe um projeto com esse nome.");
        throw e;
      }
      return p;
    },
    async update(ref, body) {
      const p = await find(ref);
      const name = body.name === undefined ? p.name : checkName(body.name);
      const expires = body.expiresInDays === undefined ? p.expires : expiry(body.expiresInDays);
      try {
        await db.q("UPDATE projects SET name = ?, expires = ? WHERE id = ?", [name, expires, p.id]);
      } catch (e) {
        if (isUnique(e)) fail(409, "Já existe um projeto com esse nome.");
        throw e;
      }
      return { ...meta(p), name, expires };
    },
    async remove(ref) {
      const p = await find(ref);
      await db.q("DELETE FROM projects WHERE id = ?", [p.id]);
    },

    /**
     * Aplica um lote de mudanças, tudo ou nada.
     * baseRev: recusa se o projeto mudou desde então (usado pela linha de comando).
     * puts[].baseVersion: recusa se aquele arquivo mudou (usado pelo editor); 0 = arquivo novo.
     */
    async change(ref, { baseRev, puts = [], deletes = [], moves = [] }, author) {
      const p = await find(ref);
      if (![puts, deletes, moves].every(Array.isArray)) fail(400, "Lote inválido.");
      if (puts.length + deletes.length + moves.length > 5000) fail(413, "Mudanças demais em um lote só.");
      const ready = puts.map((f) => {
        checkPath(f?.path);
        if (typeof f.content !== "string") fail(400, `Sem conteúdo: ${f.path}`);
        const data = Buffer.from(f.content, "base64");
        if (data.length > cfg.maxFileBytes) fail(413, `Arquivo grande demais (máximo ${cfg.maxFileBytes / 1048576} MB): ${f.path}`);
        return { path: f.path, baseVersion: f.baseVersion, size: data.length, sha: sha256(data), blob: box.seal(data) };
      });
      for (const m of moves) { checkPath(m?.from); checkPath(m?.to); }
      for (const d of deletes) if (typeof d !== "string") fail(400, "Lote inválido.");

      return db.tx(async (q) => {
        const cur = (await q("SELECT rev FROM projects WHERE id = ? FOR UPDATE", [p.id])).rows[0];
        if (!cur) fail(404, "Projeto não encontrado.");
        if (baseRev !== undefined && baseRev !== null && baseRev !== cur.rev) {
          fail(409, "O projeto mudou em outra máquina.", { rev: cur.rev });
        }
        const rev = cur.rev + 1;
        const t = now();
        const files = new Map((await q("SELECT path, version FROM files WHERE project_id = ?", [p.id])).rows.map((r) => [r.path, r.version]));

        for (const m of moves) {
          if (!files.has(m.from)) fail(404, `Arquivo não encontrado: ${m.from}`);
          if (files.has(m.to)) fail(409, `Já existe um arquivo em ${m.to}`);
          await q("UPDATE files SET path = ?, version = ?, updated = ?, author = ? WHERE project_id = ? AND path = ?", [m.to, rev, t, author, p.id, m.from]);
          files.delete(m.from);
          files.set(m.to, rev);
        }
        for (const d of deletes) {
          await q("DELETE FROM files WHERE project_id = ? AND path = ?", [p.id, d]);
          files.delete(d);
        }
        for (const f of ready) {
          if (f.baseVersion !== undefined && f.baseVersion !== null && f.baseVersion !== (files.get(f.path) ?? 0)) {
            fail(409, `${f.path} mudou em outra máquina.`, { path: f.path, version: files.get(f.path) ?? 0 });
          }
          await q(`INSERT INTO files (project_id, path, version, size, sha, updated, author, content) VALUES (?,?,?,?,?,?,?,?)
                   ON CONFLICT (project_id, path) DO UPDATE SET version = excluded.version, size = excluded.size, sha = excluded.sha,
                     updated = excluded.updated, author = excluded.author, content = excluded.content`,
            [p.id, f.path, rev, f.size, f.sha, t, author, f.blob]);
          files.set(f.path, rev);
        }
        // Um nome não pode ser arquivo e pasta ao mesmo tempo.
        for (const path of files.keys()) {
          for (let i = path.indexOf("/"); i > 0; i = path.indexOf("/", i + 1)) {
            if (files.has(path.slice(0, i))) fail(409, `"${path.slice(0, i)}" já é um arquivo, não pode ser pasta.`);
          }
        }
        if (ready.length) {
          const total = Number((await q("SELECT COALESCE(SUM(size), 0) AS n FROM files")).rows[0].n);
          if (total > cfg.maxTotalBytes) fail(413, `O cofre está cheio (limite de ${cfg.maxTotalBytes / 1048576} MB). Apague projetos antigos.`);
        }
        await q("UPDATE projects SET rev = ?, updated = ? WHERE id = ?", [rev, t, p.id]);
        return { rev, versions: Object.fromEntries(ready.map((f) => [f.path, rev])) };
      });
    },

    async cleanup() {
      await db.q("DELETE FROM projects WHERE expires IS NOT NULL AND expires <= ?", [now()]);
    },
  };
}
