// Passphrase-based encryption for data kept in the browser.
// PBKDF2-HMAC-SHA256 (600k iterations, 16-byte random salt) → AES-256-GCM key.
// The key is non-extractable and only ever held in memory. Each save uses a fresh 12-byte IV.

export const KDF_ITERATIONS = 600_000;
const AAD = new TextEncoder().encode('sextant-vault-v1');
const subtle = globalThis.crypto.subtle;

export function randomBytes(n) {
  return globalThis.crypto.getRandomValues(new Uint8Array(n));
}

export async function deriveKey(passphrase, salt, iterations = KDF_ITERATIONS) {
  const base = await subtle.importKey('raw', new TextEncoder().encode(passphrase.normalize('NFKC')), 'PBKDF2', false, ['deriveKey']);
  return subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt, iterations },
    base,
    { name: 'AES-GCM', length: 256 },
    false, // non-extractable
    ['encrypt', 'decrypt']
  );
}

/** Encrypt a JSON-serialisable value. Returns a record safe to store as-is. */
export async function seal(key, kdf, value) {
  const iv = randomBytes(12);
  const plaintext = new TextEncoder().encode(JSON.stringify(value));
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: AAD }, key, plaintext);
  return { v: 1, alg: 'AES-256-GCM', kdf: 'PBKDF2-SHA256', iterations: kdf.iterations, salt: kdf.salt, iv, ct: new Uint8Array(ct) };
}

/** Decrypt a sealed record. Throws WrongPassphraseError if the key doesn't fit. */
export async function unseal(key, record) {
  try {
    const pt = await subtle.decrypt({ name: 'AES-GCM', iv: record.iv, additionalData: AAD }, key, record.ct);
    return JSON.parse(new TextDecoder().decode(pt));
  } catch {
    throw new WrongPassphraseError();
  }
}

export class WrongPassphraseError extends Error {
  constructor() {
    super("That passphrase didn't unlock your data.");
    this.name = 'WrongPassphraseError';
  }
}

/** Rough passphrase strength: returns { ok, hint }. */
export function checkPassphrase(p) {
  if (!p || p.length < 10) return { ok: false, hint: 'Use at least 10 characters.' };
  const classes = [/[a-z]/, /[A-Z]/, /\d/, /[^\w\s]/, /\s/].filter((re) => re.test(p)).length;
  if (p.length < 14 && classes < 3) return { ok: true, hint: 'OK. A few more words or symbols would make it stronger.' };
  return { ok: true, hint: 'Strong.' };
}
