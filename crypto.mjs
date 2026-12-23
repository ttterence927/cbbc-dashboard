const AUTH_VERIFIER = {
  v: 1,
  alg: "AES-256-GCM",
  kdf: "PBKDF2-SHA256",
  iter: 210000,
  salt: "OdZjhdYqnznBuSF/GPN9Ng==",
  iv: "9098DS7h+Z9TEysv",
  ct: "3wj/rdqFz5HQLf7k40fe8jWFQNqPZs1boMtYVrX3GGEJH4Y05ZTxYw==",
};

function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

async function deriveAesKey(password, salt, iterations) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) throw new Error("Web Crypto API unavailable (requires HTTPS or localhost)");
  const enc = new TextEncoder();
  const keyMaterial = await subtle.importKey(
    "raw",
    enc.encode(password),
    "PBKDF2",
    false,
    ["deriveKey"],
  );
  return subtle.deriveKey(
    { name: "PBKDF2", salt, iterations, hash: "SHA-256" },
    keyMaterial,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"],
  );
}

export async function decryptEnvelope(envelope, password) {
  if (!envelope || envelope.v !== 1 || envelope.alg !== "AES-256-GCM") {
    throw new Error("Unsupported encrypted payload");
  }
  if (typeof password !== "string" || !password.length) {
    throw new Error("Password required");
  }
  const salt = b64ToBytes(envelope.salt);
  const iv = b64ToBytes(envelope.iv);
  const ct = b64ToBytes(envelope.ct);
  const iter = Number(envelope.iter) || 210000;
  const key = await deriveAesKey(password, salt, iter);
  const plainBuf = await globalThis.crypto.subtle.decrypt(
    { name: "AES-GCM", iv },
    key,
    ct,
  );
  return JSON.parse(new TextDecoder().decode(plainBuf));
}

export async function verifyPassword(password) {
  if (typeof password !== "string" || !password.length) return false;
  try {
    const res = await decryptEnvelope(AUTH_VERIFIER, password);
    return Boolean(res && res.ok === true && res.app === "CDRF");
  } catch {
    return false;
  }
}
