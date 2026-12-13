import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

/**
 * 第三方平台權杖加密（AES-256-GCM）。
 * 金鑰放在伺服器環境變數 INTEGRATION_ENCRYPTION_KEY，不進資料庫。
 * 可以填 32 bytes 的 base64／64 個 16 進位字元；也可以直接填一串 32 字以上的亂碼（系統用 SHA-256 轉成金鑰）。
 * 資料庫裡只有密文；就算資料庫外洩，沒有金鑰也解不開。
 */
/** 金鑰屬於哪一種格式（不能用就回 null）。設定診斷也用這個判斷，只回格式、不回內容。 */
export function encryptionKeyFormat(raw: string): "hex" | "base64" | "phrase" | null {
  const s = raw.trim();
  if (/^[0-9a-fA-F]{64}$/.test(s)) return "hex";
  if (/^[A-Za-z0-9+/]{43}=$/.test(s)) return "base64";
  if (s.length >= 32) return "phrase";
  return null;
}

function key(raw = process.env.INTEGRATION_ENCRYPTION_KEY ?? ""): Buffer {
  const s = raw.trim();
  const f = encryptionKeyFormat(s);
  if (f === "hex") return Buffer.from(s, "hex");
  if (f === "base64") return Buffer.from(s, "base64");
  if (f === "phrase") return createHash("sha256").update(s, "utf8").digest();
  throw new Error("伺服器的 INTEGRATION_ENCRYPTION_KEY 沒有設定或太短（至少 32 個字）");
}

export function hasEncryptionKey(): boolean {
  try { key(); return true; } catch { return false; }
}

export function encryptSecret(plain: string, rawKey?: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", key(rawKey), iv);
  const enc = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), enc.toString("base64")].join(":");
}

export function decryptSecret(cipher: string, rawKey?: string): string {
  const [v, iv, tag, enc] = cipher.split(":");
  if (v !== "v1" || !iv || !tag || !enc) throw new Error("權杖密文格式不對");
  const d = createDecipheriv("aes-256-gcm", key(rawKey), Buffer.from(iv, "base64"));
  d.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([d.update(Buffer.from(enc, "base64")), d.final()]).toString("utf8");
}

/** 錯誤訊息要存進資料庫或顯示前，把任何權杖、密鑰遮掉 */
export const redact = (s: string) =>
  s.replace(/(access_token|client_secret|code)=[^&\s"]+/gi, "$1=***").replace(/IG[A-Za-z0-9_-]{30,}/g, "***").slice(0, 500);
