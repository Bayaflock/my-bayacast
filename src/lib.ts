export class Fail extends Error { constructor(readonly status: number, message: string) { super(message); } }
export const now = (): number => Date.now();
export const MINUTE = 60_000, DAY = 86_400_000;
const enc = new TextEncoder();
export const hex = (b: ArrayBuffer | Uint8Array): string => [...new Uint8Array(b as ArrayBuffer)].map((x) => x.toString(16).padStart(2, '0')).join('');
export const b64 = (b: Uint8Array): string => btoa(String.fromCharCode(...b)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '');
export const unb64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
export const random = (n: number): Uint8Array<ArrayBuffer> => crypto.getRandomValues(new Uint8Array(n));
export const sha = async (s: string): Promise<string> => hex(await crypto.subtle.digest('SHA-256', enc.encode(s)));
/** Compares two texts without showing by the time taken how much of them is equal. */
export async function same(a: string, b: string): Promise<boolean> {
  const [x, y] = await Promise.all([crypto.subtle.digest('SHA-256', enc.encode(a)), crypto.subtle.digest('SHA-256', enc.encode(b))]);
  return crypto.subtle.timingSafeEqual(x, y);
}
export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', ...headers } });
}
export async function body(req: Request): Promise<Record<string, unknown>> {
  const text = await req.text();
  if (text.length > 20_000) throw new Fail(413, 'That is too long.');
  try { const v: unknown = text ? JSON.parse(text) : {}; if (v && typeof v === 'object' && !Array.isArray(v)) return v as Record<string, unknown>; } catch { /* answered below */ }
  throw new Fail(400, 'This request could not be read.');
}
export const word = (v: unknown, max: number): string => (typeof v === 'string' ? v.trim().slice(0, max) : '');

async function key(env: Env, use: string): Promise<CryptoKey> {
  const base = await crypto.subtle.importKey('raw', enc.encode(env.MASTER_KEY), 'HKDF', false, ['deriveKey']);
  return crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode('bayacast'), info: enc.encode(use) }, base, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
}
/** Signs a short text that a browser keeps for us, so strangers cannot fill the database with questions. */
export async function sign(env: Env, text: string): Promise<string> {
  const base = await crypto.subtle.importKey('raw', enc.encode(env.MASTER_KEY), 'HKDF', false, ['deriveKey']);
  const k = await crypto.subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: enc.encode('bayacast'), info: enc.encode('ask') }, base, { name: 'HMAC', hash: 'SHA-256', length: 256 }, false, ['sign']);
  return b64(new Uint8Array(await crypto.subtle.sign('HMAC', k, enc.encode(text))));
}
/** Locks a secret for the database. "use" is part of the lock, so a value cannot be moved to another place. */
export async function lock(env: Env, use: string, text: string): Promise<string> {
  const iv = random(12);
  return `1.${b64(iv)}.${b64(new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, await key(env, use), enc.encode(text))))}`;
}
export async function unlock(env: Env, use: string, text: string): Promise<string> {
  const [v, iv, data] = text.split('.');
  if (v !== '1' || !iv || !data) throw new Fail(500, 'A stored secret cannot be read.');
  try { return new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: unb64(iv) }, await key(env, use), unb64(data))); }
  catch { throw new Fail(409, 'MASTER_KEY has changed, so your authenticator app no longer fits. Put the old MASTER_KEY back in Cloudflare.'); }
}
