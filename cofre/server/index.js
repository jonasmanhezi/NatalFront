import { loadConfig } from "./config.js";
import { openDb } from "./db.js";
import { makeBox, randomToken } from "./crypto.js";
import { createApp } from "./app.js";

let cfg;
try { cfg = loadConfig(); } catch (e) { console.error(`\n${e.message}\n`); process.exit(1); }

const db = await openDb(cfg);
const setupKey = cfg.setupKey || randomToken();
const { server, auth, projects } = createApp({ cfg, db, box: makeBox(cfg), setupKey });

server.listen(cfg.port, cfg.host, async () => {
  console.log(`Cofre em ${cfg.origin || `http://localhost:${cfg.port}`} (banco: ${db.kind})`);
  if (!(await auth.configured())) {
    console.log(cfg.setupKey ? "Primeiro acesso: use a sua SETUP_KEY." : `Primeiro acesso, chave de instalação: ${setupKey}`);
  }
});

const sweep = () => Promise.all([auth.cleanup(), projects.cleanup()]).catch((e) => console.error("Limpeza:", e.message));
sweep();
setInterval(sweep, 3600000).unref();

const stop = () => {
  server.close(async () => { await db.close(); process.exit(0); });
  server.closeIdleConnections();
  setTimeout(() => process.exit(0), 8000).unref();
};
process.on("SIGTERM", stop);
process.on("SIGINT", stop);
