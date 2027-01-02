import crypto from "node:crypto";

const ENC_PREFIX = "enc:v1:";
const DEV_JWT_FALLBACK = "dev-only-jwt-secret-change-in-production-32bytes";
const DEV_ENC_FALLBACK = "dev-config-encryption-key-change-me";
const DEV_VENDOR_FALLBACK = "dev-vendor-secret-change-me";

function isProdRuntime(): boolean {
  return (
    process.env.NODE_ENV === "production" &&
    process.env.NEXT_PHASE !== "phase-production-build"
  );
}

/** Resolve HMAC JWT signing secret; fails closed in production runtime if unset or default. */
export function getAuthJwtSecret(): string {
  const raw = process.env.AUTH_JWT_SECRET?.trim() ?? "";
  const isWeakOrDefault = !raw || raw.startsWith("dev-") || raw.length < 32;
  if (isProdRuntime() && isWeakOrDefault) {
    throw new Error("AUTH_JWT_SECRET must be set to a strong >= 32 character secret in production.");
  }
  return raw || DEV_JWT_FALLBACK;
}

/** Resolve Vendor Console admin secret; fails closed in production if unset or default. */
export function getVendorAdminSecret(): string {
  const raw = process.env.VENDOR_ADMIN_SECRET?.trim() ?? "";
  const isWeakOrDefault = !raw || raw.startsWith("dev-") || raw.length < 16;
  if (isProdRuntime() && isWeakOrDefault) {
    throw new Error("VENDOR_ADMIN_SECRET must be set to a strong >= 16 character secret in production.");
  }
  return raw || DEV_VENDOR_FALLBACK;
}

function getEncryptionKey(): Buffer {
  const raw = process.env.CONFIG_ENCRYPTION_KEY?.trim() ?? "";
  const isWeakOrDefault = !raw || raw.startsWith("dev-") || raw.length < 16;
  if (isProdRuntime() && isWeakOrDefault) {
    throw new Error("CONFIG_ENCRYPTION_KEY must be set to a strong encryption key in production.");
  }
  const effective = raw || DEV_ENC_FALLBACK;
  if (/^[0-9a-fA-F]{64}$/.test(effective)) {
    return Buffer.from(effective, "hex");
  }
  return crypto.createHash("sha256").update(effective).digest();
}

export function encryptSecret(plaintext: string): string {
  if (!plaintext) return "";
  if (plaintext.startsWith(ENC_PREFIX)) return plaintext;
  const key = getEncryptionKey();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENC_PREFIX}${iv.toString("hex")}:${tag.toString("hex")}:${encrypted.toString("hex")}`;
}

export function decryptSecret(stored: string): string {
  if (!stored) return "";
  if (!stored.startsWith(ENC_PREFIX)) return stored;
  const parts = stored.slice(ENC_PREFIX.length).split(":");
  if (parts.length !== 3) throw new Error("Malformed encrypted config secret");
  const [ivHex, tagHex, dataHex] = parts as [string, string, string];
  const decipher = crypto.createDecipheriv(
    "aes-256-gcm",
    getEncryptionKey(),
    Buffer.from(ivHex, "hex"),
  );
  decipher.setAuthTag(Buffer.from(tagHex, "hex"));
  const decrypted = Buffer.concat([
    decipher.update(Buffer.from(dataHex, "hex")),
    decipher.final(),
  ]);
  return decrypted.toString("utf8");
}

export function hashPin(pin: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const derived = crypto.scryptSync(pin, salt, 32).toString("hex");
  return `scrypt:${salt}:${derived}`;
}

export function verifyPin(pin: string, storedHash: string): boolean {
  if (!storedHash || !storedHash.startsWith("scrypt:")) return false;
  const parts = storedHash.split(":");
  if (parts.length !== 3) return false;
  const [, salt, hashHex] = parts as [string, string, string];
  const derived = crypto.scryptSync(pin, salt, 32);
  const expected = Buffer.from(hashHex, "hex");
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function hmacSha256Hex(secret: string, data: string): string {
  return crypto.createHmac("sha256", secret).update(data).digest("hex");
}

export function timingSafeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export function randomHex(bytes = 32): string {
  return crypto.randomBytes(bytes).toString("hex");
}
