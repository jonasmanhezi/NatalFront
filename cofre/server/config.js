import path from "node:path";
import { fileURLToPath } from "node:url";

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function loadConfig(env = process.env) {
  const publicUrl = env.PUBLIC_URL || env.RENDER_EXTERNAL_URL || "";
  let origin = null;
  if (publicUrl) {
    const u = new URL(publicUrl);
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname);
    if (u.protocol !== "https:" && !local) {
      throw new Error("PUBLIC_URL precisa ser https://. Sem HTTPS, senha e código trafegam abertos.");
    }
    origin = u.origin;
  }
  if (env.ENCRYPTION_KEY && env.ENCRYPTION_KEY.length < 32) {
    throw new Error("ENCRYPTION_KEY precisa ter pelo menos 32 caracteres. Gere com: openssl rand -base64 32");
  }
  if (!env.ENCRYPTION_KEY && (env.DATABASE_URL || origin?.startsWith("https:"))) {
    throw new Error("Defina ENCRYPTION_KEY. Gere com: openssl rand -base64 32 (e guarde: sem ela não dá para ler os arquivos).");
  }
  return {
    port: Number(env.PORT || 4000),
    host: env.HOST || (origin?.startsWith("https:") ? "0.0.0.0" : "127.0.0.1"),
    origin,
    secure: Boolean(origin?.startsWith("https:")),
    databaseUrl: env.DATABASE_URL || "",
    databaseCa: (env.DATABASE_CA || "").replace(/\\n/g, "\n"),
    dataDir: path.resolve(env.DATA_DIR || path.join(ROOT, "data")),
    encryptionKey: env.ENCRYPTION_KEY || "",
    setupKey: env.SETUP_KEY || "",
    // Quantos proxies confiáveis existem na frente do servidor.
    proxyHops: Number(env.PROXY_HOPS ?? (env.RENDER ? 1 : 0)),
    maxFileBytes: Number(env.MAX_FILE_MB || 5) * 1024 * 1024,
    maxTotalBytes: Number(env.MAX_TOTAL_MB || 300) * 1024 * 1024,
    maxBodyBytes: 20 * 1024 * 1024,
  };
}
