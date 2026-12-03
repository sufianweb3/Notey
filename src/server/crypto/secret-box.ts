/*
 * Encrypts BYOK provider keys at rest (CLAUDE.md rule 5): AES-256-GCM with a
 * key derived from NOTEY_SECRET by HKDF. Web Crypto only, so it runs on every
 * host. Stored as `v1:<iv b64>:<ciphertext b64>`.
 */

const enc = new TextEncoder();
const dec = new TextDecoder();
const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b));
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

const keys = new Map<string, Promise<CryptoKey>>();

function keyFor(secret: string, purpose: string): Promise<CryptoKey> {
  const id = `${purpose}\u0000${secret}`;
  let k = keys.get(id);
  if (!k) {
    k = crypto.subtle
      .importKey('raw', enc.encode(secret), 'HKDF', false, ['deriveKey'])
      .then((base) =>
        crypto.subtle.deriveKey(
          { name: 'HKDF', hash: 'SHA-256', salt: enc.encode('notey/secret-box/v1'), info: enc.encode(purpose) },
          base,
          { name: 'AES-GCM', length: 256 },
          false,
          ['encrypt', 'decrypt'],
        ),
      );
    keys.set(id, k);
  }
  return k;
}

export async function seal(secret: string, purpose: string, plaintext: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await keyFor(secret, purpose), enc.encode(plaintext)));
  return `v1:${b64(iv)}:${b64(ct)}`;
}

export async function open(secret: string, purpose: string, sealed: string): Promise<string> {
  const [v, iv, ct] = sealed.split(':');
  if (v !== 'v1' || !iv || !ct) throw new Error('Unknown sealed format');
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await keyFor(secret, purpose), unb64(ct));
  return dec.decode(pt);
}
