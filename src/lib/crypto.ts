import "server-only";
import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

function need(name: string): string {
  const v = process.env[name];
  if (!v || v.length < 16) throw new Error(`${name} is not set (at least 16 characters).`);
  return v;
}

const encKey = () => createHash("sha256").update(need("ENCRYPTION_KEY")).digest();

/** AES-256-GCM, "v1.<iv>.<tag>.<data>" in base64url. */
export function encrypt(plain: string): string {
  if (!plain) return "";
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", encKey(), iv);
  const data = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64url"), c.getAuthTag().toString("base64url"), data.toString("base64url")].join(".");
}

export function decrypt(blob: string): string {
  if (!blob) return "";
  const [v, iv, tag, data] = blob.split(".");
  if (v !== "v1" || !iv || !tag || data === undefined) throw new Error("Unreadable encrypted value.");
  const d = createDecipheriv("aes-256-gcm", encKey(), Buffer.from(iv, "base64url"));
  d.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([d.update(Buffer.from(data, "base64url")), d.final()]).toString("utf8");
}

export const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export function hmac(data: string): string {
  return createHmac("sha256", need("SESSION_SECRET")).update(data).digest("base64url");
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export const randomToken = (bytes = 24) => randomBytes(bytes).toString("base64url");
export const randomId = (prefix: string) => `${prefix}_${randomBytes(6).toString("hex")}`;
