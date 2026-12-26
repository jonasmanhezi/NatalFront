// Um SQL só para dois bancos: SQLite (arquivo local) ou Postgres (DATABASE_URL).
import fs from "node:fs";
import path from "node:path";

const SCHEMA = [
  `CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sessions (
     id TEXT PRIMARY KEY, hash TEXT UNIQUE NOT NULL, created BIGINT NOT NULL,
     last_seen BIGINT NOT NULL, ua TEXT NOT NULL, ip TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS tokens (
     id TEXT PRIMARY KEY, hash TEXT UNIQUE NOT NULL, name TEXT NOT NULL, scope TEXT NOT NULL,
     created BIGINT NOT NULL, last_used BIGINT, expires BIGINT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS projects (
     id TEXT PRIMARY KEY, name TEXT UNIQUE NOT NULL, rev BIGINT NOT NULL,
     created BIGINT NOT NULL, updated BIGINT NOT NULL, expires BIGINT)`,
  `CREATE TABLE IF NOT EXISTS files (
     project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
     path TEXT NOT NULL, version BIGINT NOT NULL, size BIGINT NOT NULL, sha TEXT NOT NULL,
     updated BIGINT NOT NULL, author TEXT NOT NULL, content BYTEA NOT NULL,
     PRIMARY KEY (project_id, path))`,
  `CREATE TABLE IF NOT EXISTS events (
     id TEXT PRIMARY KEY, ts BIGINT NOT NULL, kind TEXT NOT NULL, detail TEXT NOT NULL, ip TEXT NOT NULL)`,
];

export async function openDb(cfg) {
  const db = cfg.databaseUrl ? await openPostgres(cfg) : await openSqlite(cfg.dataDir);
  for (const sql of SCHEMA) await db.q(sql);
  if (db.kind === "postgres") {
    // O Supabase expõe o schema public por uma API. Com RLS e sem políticas, só o dono das tabelas lê.
    for (const t of ["kv", "sessions", "tokens", "projects", "files", "events"]) {
      await db.q(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY`);
    }
  }
  return db;
}

async function openSqlite(dir) {
  const { DatabaseSync } = await import("node:sqlite");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const file = path.join(dir, "cofre.db");
  const raw = new DatabaseSync(file);
  fs.chmodSync(file, 0o600);
  raw.exec("PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; PRAGMA busy_timeout=5000;");

  const run = async (sql, params = []) => {
    const st = raw.prepare(sql.replace(/ FOR UPDATE/g, "").replace(/BYTEA/g, "BLOB"));
    if (/^\s*SELECT/i.test(sql)) return { rows: st.all(...params), count: 0 };
    return { rows: [], count: Number(st.run(...params).changes) };
  };

  // Uma conexão só: a fila impede que uma consulta entre no meio de uma transação.
  let tail = Promise.resolve();
  const locked = (fn) => {
    const p = tail.then(fn);
    tail = p.catch(() => {});
    return p;
  };
  return {
    kind: "sqlite",
    q: (sql, params) => locked(() => run(sql, params)),
    tx: (fn) => locked(async () => {
      raw.exec("BEGIN IMMEDIATE");
      try {
        const out = await fn(run);
        raw.exec("COMMIT");
        return out;
      } catch (e) {
        raw.exec("ROLLBACK");
        throw e;
      }
    }),
    close: async () => raw.close(),
  };
}

/** Fora da máquina ou da rede interna, exige TLS com certificado conferido. */
export function pgOptions({ databaseUrl, databaseCa }) {
  const u = new URL(databaseUrl);
  const internal = !u.hostname.includes(".") || u.hostname === "127.0.0.1";
  // O pg deixaria estes parâmetros valerem mais que a opção ssl abaixo.
  for (const k of ["ssl", "sslmode", "sslrootcert", "sslcert", "sslkey", "uselibpqcompat"]) u.searchParams.delete(k);
  const ssl = databaseCa ? { ca: databaseCa, rejectUnauthorized: true } : internal ? false : { rejectUnauthorized: true };
  return { connectionString: u.href, ssl };
}

async function openPostgres(cfg) {
  const { default: pg } = await import("pg");
  pg.types.setTypeParser(20, Number);
  const pool = new pg.Pool({ ...pgOptions(cfg), max: 5, connectionTimeoutMillis: 15000 });
  pool.on("error", (e) => console.error("Postgres:", e.message));
  const on = (client) => async (sql, params = []) => {
    let n = 0;
    const r = await client.query(sql.replace(/\?/g, () => `$${++n}`), params);
    return { rows: r.rows, count: r.rowCount };
  };
  return {
    kind: "postgres",
    q: on(pool),
    tx: async (fn) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const out = await fn(on(client));
        await client.query("COMMIT");
        return out;
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        throw e;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  };
}
