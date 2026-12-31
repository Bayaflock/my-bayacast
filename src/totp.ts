import { random } from './lib';
// Six-digit codes from an authenticator app (RFC 6238, SHA-1, 30 seconds).
const ABC = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
export function newSecret(): string { return [...random(32)].map((x) => ABC[x & 31]).join(''); }
function bytes(secret: string): Uint8Array<ArrayBuffer> {
  let bits = 0, value = 0; const out: number[] = [];
  for (const c of secret) { value = (value << 5) | ABC.indexOf(c); bits += 5; if (bits >= 8) { bits -= 8; out.push((value >>> bits) & 255); value &= (1 << bits) - 1; } }
  return Uint8Array.from(out);
}
async function code(secret: string, step: number): Promise<string> {
  const k = await crypto.subtle.importKey('raw', bytes(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const n = new DataView(new ArrayBuffer(8)); n.setBigUint64(0, BigInt(step));
  const m = new DataView(await crypto.subtle.sign('HMAC', k, n.buffer));
  return String((m.getUint32(m.getUint8(19) & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}
/** Gives the time step of a right code, or 0. One step before and after is allowed for clocks that differ a little. */
export async function check(secret: string, given: string, after = 0): Promise<number> {
  if (!/^\d{6}$/.test(given)) return 0;
  const t = Math.floor(Date.now() / 30_000);
  for (const step of [t, t - 1, t + 1]) if (step > after && (await code(secret, step)) === given) return step;
  return 0;
}
