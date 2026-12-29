import crypto from "crypto";

// Random URL-safe token (used for sessions, email links, invite links).
export const randomToken = (bytes = 32) => crypto.randomBytes(bytes).toString("base64url");

// Tokens are stored only as SHA-256 hashes, so a database leak does not leak live sessions or links.
export const sha256 = (value) => crypto.createHash("sha256").update(String(value)).digest("hex");

// ---------- Field encryption (AES-256-GCM) ----------
// Uses PORTAL_ENCRYPTION_KEY (base64, 32 bytes) when set. Otherwise derives a separate
// key from JWT_SECRET with HKDF, so the portal can run on the backend's existing keys.
let cachedKey = null;
const encryptionKey = () => {
  if (cachedKey) return cachedKey;
  const explicit = process.env.PORTAL_ENCRYPTION_KEY;
  if (explicit) {
    const buf = Buffer.from(explicit, "base64");
    if (buf.length !== 32) throw new Error("PORTAL_ENCRYPTION_KEY must be 32 bytes, base64-encoded");
    cachedKey = buf;
  } else {
    if (!process.env.JWT_SECRET) throw new Error("JWT_SECRET or PORTAL_ENCRYPTION_KEY is required");
    cachedKey = Buffer.from(crypto.hkdfSync("sha256", process.env.JWT_SECRET, "lem-portal", "field-encryption-v1", 32));
  }
  return cachedKey;
};

export const encrypt = (plain) => {
  if (plain == null || plain === "") return null;
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", encryptionKey(), iv);
  const enc = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  return ["v1", iv.toString("base64"), cipher.getAuthTag().toString("base64"), enc.toString("base64")].join(".");
};

export const decrypt = (payload) => {
  if (!payload) return null;
  const [v, iv, tag, data] = payload.split(".");
  if (v !== "v1") throw new Error("Unknown ciphertext version");
  const decipher = crypto.createDecipheriv("aes-256-gcm", encryptionKey(), Buffer.from(iv, "base64"));
  decipher.setAuthTag(Buffer.from(tag, "base64"));
  return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
};

// ---------- TOTP (RFC 6238, SHA-1, 6 digits, 30 s) ----------
const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export const base32Encode = (buf) => {
  let bits = 0, value = 0, out = "";
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
};

export const base32Decode = (str) => {
  const clean = str.replace(/=+$/, "").replace(/\s+/g, "").toUpperCase();
  let bits = 0, value = 0;
  const out = [];
  for (const ch of clean) {
    const idx = B32.indexOf(ch);
    if (idx === -1) throw new Error("Invalid base32");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
};

export const generateTotpSecret = () => base32Encode(crypto.randomBytes(20));

export const totpCode = (secret, counter) => {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const hmac = crypto.createHmac("sha1", base32Decode(secret)).update(buf).digest();
  const offset = hmac[hmac.length - 1] & 0xf;
  const bin = ((hmac[offset] & 0x7f) << 24) | (hmac[offset + 1] << 16) | (hmac[offset + 2] << 8) | hmac[offset + 3];
  return String(bin % 1_000_000).padStart(6, "0");
};

// Accepts the current step and one step either side (clock drift). Returns the matched
// counter so callers can reject a code that was already used.
export const verifyTotp = (secret, code, now = Date.now()) => {
  const clean = String(code || "").replace(/\s+/g, "");
  if (!/^\d{6}$/.test(clean)) return null;
  const step = Math.floor(now / 30000);
  for (const c of [step, step - 1, step + 1]) {
    const expected = totpCode(secret, c);
    if (crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(clean))) return c;
  }
  return null;
};

export const totpUri = (secret, account, issuer = "Lumina Agent Portal") =>
  `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=6&period=30`;
