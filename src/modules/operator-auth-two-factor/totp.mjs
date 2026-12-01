import { constantEqual } from '../operator-auth/crypto.mjs';
import { decryptJson, encryptJson, utf8 } from '../operator-auth/identity/oidc/aes-gcm.mjs';

const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function newAuthenticatorKey() {
  const bytes = crypto.getRandomValues(new Uint8Array(20));
  let value = '';
  for (let i = 0; i < bytes.length; i += 5) {
    const [a, b, c, d, e] = bytes.subarray(i, i + 5);
    for (const index of [a >> 3, ((a & 7) << 2) | (b >> 6), (b >> 1) & 31, ((b & 1) << 4) | (c >> 4),
      ((c & 15) << 1) | (d >> 7), (d >> 2) & 31, ((d & 3) << 3) | (e >> 5), e & 31]) value += alphabet[index];
  }
  return value;
}

export async function verifyAuthenticatorCode(secret, code, now, lastCounter = -1) {
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) return null;
  const bytes = [];
  let bits = 0, buffer = 0;
  for (const character of secret) {
    buffer = (buffer << 5) | alphabet.indexOf(character);
    bits += 5;
    if (bits >= 8) { bits -= 8; bytes.push((buffer >> bits) & 255); }
  }
  const key = await crypto.subtle.importKey('raw', Uint8Array.from(bytes), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const current = Math.floor(now / 30_000);
  for (const counter of [current, current - 1, current + 1]) {
    if (counter <= lastCounter) continue;
    const data = new DataView(new ArrayBuffer(8));
    data.setBigUint64(0, BigInt(counter));
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, data));
    const offset = mac.at(-1) & 15;
    const number = new DataView(mac.buffer).getUint32(offset) & 0x7fffffff;
    if (constantEqual(String(number % 1_000_000).padStart(6, '0'), code)) return counter;
  }
  return null;
}

export function sealedAuthenticatorKeys(hash) {
  const key = async () => {
    const digest = await hash('two-factor:encryption', '');
    const bytes = Uint8Array.from(digest.match(/../g), pair => parseInt(pair, 16));
    return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt', 'decrypt']);
  };
  const aad = operator => utf8.encode(`oa:two-factor:totp:${operator}`);
  return {
    async seal(operator, secret) { return JSON.stringify(await encryptJson(await key(), aad(operator), secret)); },
    async open(operator, sealed) { return decryptJson(await key(), aad(operator), JSON.parse(sealed)); },
  };
}
