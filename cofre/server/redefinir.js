// Perdeu a senha ou o celular e os códigos de recuperação? Rode com acesso ao banco.
// Apaga a senha, as sessões e os tokens. Projetos e arquivos ficam.
import { loadConfig } from "./config.js";
import { openDb } from "./db.js";

const db = await openDb(loadConfig());
await db.tx(async (q) => {
  await q("DELETE FROM kv WHERE k = 'auth'");
  await q("DELETE FROM sessions");
  await q("DELETE FROM tokens");
});
await db.close();
console.log("Acesso redefinido. Abra o cofre e configure de novo com a chave de instalação.");
