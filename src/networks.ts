import { Fail, b64, random } from './lib';
import { type Part, parts } from './text';

/** again: nothing was posted, try later. maybe: it is not known if it was posted. account: connect it again. final: trying again does not help. */
export class NetFail extends Error { constructor(readonly kind: 'again' | 'maybe' | 'account' | 'final', message: string) { super(message); } }
export type Picture = { data: ArrayBuffer; type: string; alt: string; width: number; height: number };
export type Item = { text: string; code: string; firstAt: number; before: boolean; pictures: Picture[] };
export type Sent = { url: string };
type Bluesky = { did: string; password: string };
export type Mastodon = { token: string; id: string; key: string };

const root = (env: Env, network: string, server: string): string => (env.NETWORKS ? `${env.NETWORKS}/${network}/${server}` : `https://${server}`);
async function call(url: string, init: RequestInit, who: string, posting = false): Promise<{ status: number; ok: boolean; data: Record<string, any> }> {
  let r: Response, text: string;
  try { r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(20_000), ...init }); text = await r.text(); } catch { throw new NetFail(posting ? 'maybe' : 'again', `${who} did not answer.`); }
  let data: Record<string, any> = {};
  try { const v: unknown = JSON.parse(text); if (v && typeof v === 'object') data = v as Record<string, any>; } catch { /* not JSON */ }
  if (r.status >= 300 && r.status < 400) throw new NetFail('final', `${who} sent us to another address.`);
  if (r.status === 429) throw new NetFail('again', `${who} asks us to slow down.`);
  if (r.status >= 500) throw new NetFail(posting ? 'maybe' : 'again', `${who} has a problem right now.`);
  return { status: r.status, ok: r.ok, data };
}
const post = (body: unknown, token?: string): RequestInit => ({ method: 'POST', headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: JSON.stringify(body) });
const reason = (d: Record<string, any>): string => (typeof d.message === 'string' ? d.message : typeof d.error_description === 'string' ? d.error_description : typeof d.error === 'string' ? d.error : '').replace(/\s+/g, ' ').slice(0, 160);

// ---------- Bluesky ----------
const BSKY = 'bsky.social', FEED = 'app.bsky.feed.post';
async function blueskySession(env: Env, identifier: string, password: string): Promise<{ jwt: string; did: string; handle: string }> {
  const r = await call(`${root(env, 'bluesky', BSKY)}/xrpc/com.atproto.server.createSession`, post({ identifier, password }), 'Bluesky');
  if (!r.ok || typeof r.data.accessJwt !== 'string' || typeof r.data.did !== 'string') throw new NetFail('account', 'Bluesky did not accept the name or the app password.');
  return { jwt: r.data.accessJwt, did: r.data.did, handle: String(r.data.handle ?? identifier) };
}
export async function joinBluesky(env: Env, handle: string, password: string): Promise<{ did: string; name: string; secret: Bluesky }> {
  const s = await blueskySession(env, handle, password);
  return { did: s.did, name: s.handle, secret: { did: s.did, password } };
}
/** The name of a post on Bluesky: a time and a random part. Made once for each post, so a second try cannot make a second post. */
export function postCode(ms: number): string {
  const abc = '234567abcdefghijklmnopqrstuvwxyz', r = random(2);
  let n = (BigInt(ms) * 1000n << 10n) | BigInt(((r[0]! << 8) | r[1]!) & 1023), out = '';
  for (let i = 0; i < 13; i++) { out = abc[Number(n & 31n)] + out; n >>= 5n; }
  return out;
}
async function facet(env: Env, p: Part): Promise<unknown> {
  const index = { byteStart: p.start, byteEnd: p.end }, make = (f: unknown) => ({ index, features: [f] });
  if (p.link) return make({ $type: 'app.bsky.richtext.facet#link', uri: p.link });
  if (p.tag) return make({ $type: 'app.bsky.richtext.facet#tag', tag: p.tag });
  const r = await call(`${root(env, 'bluesky', BSKY)}/xrpc/com.atproto.identity.resolveHandle?handle=${encodeURIComponent(p.handle!)}`, {}, 'Bluesky');
  return r.ok && typeof r.data.did === 'string' ? make({ $type: 'app.bsky.richtext.facet#mention', did: r.data.did }) : null;
}
async function sendBluesky(env: Env, secret: Bluesky, item: Item): Promise<Sent> {
  const at = `${root(env, 'bluesky', BSKY)}/xrpc`, s = await blueskySession(env, secret.did, secret.password);
  const sent: Sent = { url: `https://bsky.app/profile/${s.did}/post/${item.code}` };
  const there = async (): Promise<boolean> => (await call(`${at}/com.atproto.repo.getRecord?repo=${encodeURIComponent(s.did)}&collection=${FEED}&rkey=${item.code}`, { headers: { authorization: `Bearer ${s.jwt}` } }, 'Bluesky')).ok;
  if (item.before && await there()) return sent;
  const images: unknown[] = [];
  for (const p of item.pictures) {
    const r = await call(`${at}/com.atproto.repo.uploadBlob`, { method: 'POST', headers: { 'content-type': p.type, authorization: `Bearer ${s.jwt}` }, body: p.data }, 'Bluesky');
    if (!r.ok || !r.data.blob) throw new NetFail('final', `Bluesky did not take a picture. ${reason(r.data)}`.trim());
    images.push({ alt: p.alt, image: r.data.blob, aspectRatio: { width: p.width, height: p.height } });
  }
  let names = 0; const facets: unknown[] = [];
  for (const p of parts(item.text).slice(0, 60)) { if (p.handle && ++names > 5) continue; const f = await facet(env, p); if (f) facets.push(f); }
  const record = { $type: FEED, text: item.text, createdAt: new Date(item.firstAt).toISOString(), ...(facets.length ? { facets } : {}), ...(images.length ? { embed: { $type: 'app.bsky.embed.images', images } } : {}) };
  const r = await call(`${at}/com.atproto.repo.createRecord`, post({ repo: s.did, collection: FEED, rkey: item.code, record }, s.jwt), 'Bluesky', true);
  if (r.ok) return sent;
  if (await there()) return sent;
  throw new NetFail(r.status === 401 ? 'account' : 'final', `Bluesky did not take the post. ${reason(r.data)}`.trim());
}

// ---------- Mastodon ----------
export const SCOPES = 'read:accounts write:statuses write:media';
export function mastodonServer(given: string): string {
  const host = given.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/[/?#].*$/, '').replace(/^.*@/, '');
  if (host.length > 200 || !/^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+(?:[a-z]{2,}|xn--[a-z0-9-]+)$/.test(host)) throw new Fail(400, 'Type the address of your server, for example mastodon.social.');
  return host;
}
export async function startMastodon(env: Env, server: string, back: string, state: string): Promise<{ url: string; id: string; key: string; verifier: string }> {
  const r = await call(`${root(env, 'mastodon', server)}/api/v1/apps`, post({ client_name: 'BayaCast', redirect_uris: back, scopes: SCOPES, website: new URL(back).origin }), server);
  if (!r.ok || typeof r.data.client_id !== 'string' || typeof r.data.client_secret !== 'string') throw new NetFail('final', `${server} does not look like a Mastodon server.`);
  const verifier = b64(random(32)), challenge = b64(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const q = new URLSearchParams({ response_type: 'code', client_id: r.data.client_id, redirect_uri: back, scope: SCOPES, state, code_challenge: challenge, code_challenge_method: 'S256' });
  return { url: `${root(env, 'mastodon', server)}/oauth/authorize?${q}`, id: r.data.client_id, key: r.data.client_secret, verifier };
}
export async function endMastodon(env: Env, server: string, back: string, app: { id: string; key: string; verifier: string }, code: string): Promise<{ ext: string; name: string; most: number; secret: Mastodon }> {
  const at = root(env, 'mastodon', server);
  const t = await call(`${at}/oauth/token`, post({ grant_type: 'authorization_code', code, client_id: app.id, client_secret: app.key, redirect_uri: back, code_verifier: app.verifier }), server);
  if (!t.ok || typeof t.data.access_token !== 'string') throw new NetFail('final', `${server} did not finish the sign-in.`);
  const me = await call(`${at}/api/v1/accounts/verify_credentials`, { headers: { authorization: `Bearer ${t.data.access_token}` } }, server);
  if (!me.ok || !me.data.id) throw new NetFail('final', `${server} did not say who you are.`);
  const info = await call(`${at}/api/v2/instance`, {}, server).catch(() => null), most = Number(info?.data.configuration?.statuses?.max_characters);
  return { ext: String(me.data.id), name: `${String(me.data.username).slice(0, 60)}@${server}`, most: Number.isInteger(most) && most >= 100 && most <= 10_000 ? most : 500, secret: { token: t.data.access_token, id: app.id, key: app.key } };
}
export async function endAccess(env: Env, server: string, s: Mastodon): Promise<void> { await call(`${root(env, 'mastodon', server)}/oauth/revoke`, post({ client_id: s.id, client_secret: s.key, token: s.token }), server).catch(() => null); }
async function sendMastodon(env: Env, server: string, secret: Mastodon, item: Item): Promise<Sent> {
  const at = root(env, 'mastodon', server), auth = { authorization: `Bearer ${secret.token}` };
  const denied = (status: number): void => { if (status === 401 || status === 403) throw new NetFail('account', `${server} no longer accepts the connection.`); };
  const ids: string[] = [];
  for (const p of item.pictures) {
    const f = new FormData(); f.set('file', new Blob([p.data], { type: p.type }), p.type === 'image/png' ? 'picture.png' : 'picture.jpg'); if (p.alt) f.set('description', p.alt);
    const r = await call(`${at}/api/v2/media`, { method: 'POST', headers: auth, body: f }, server); denied(r.status);
    if (!r.ok || !r.data.id) throw new NetFail('final', `${server} did not take a picture. ${reason(r.data)}`.trim());
    const id = String(r.data.id);
    for (let i = 0, wait = r.status === 202; wait; i++) {
      if (i === 5) throw new NetFail('again', `${server} is still working on a picture.`);
      await new Promise((f_) => setTimeout(f_, 2000)); wait = (await call(`${at}/api/v1/media/${encodeURIComponent(id)}`, { headers: auth }, server)).status === 206;
    }
    ids.push(id);
  }
  const f = new URLSearchParams({ status: item.text }); for (const id of ids) f.append('media_ids[]', id);
  const r = await call(`${at}/api/v1/statuses`, { method: 'POST', headers: { ...auth, 'idempotency-key': `bayacast-${item.code}` }, body: f }, server, true); denied(r.status);
  if (r.ok && !r.data.id) throw new NetFail('maybe', `${server} gave an answer we cannot read.`);
  if (!r.ok) throw new NetFail('final', `${server} did not take the post. ${reason(r.data)}`.trim());
  const url = typeof r.data.url === 'string' && r.data.url.startsWith('https://') ? r.data.url : `https://${server}`;
  return { url };
}
export const send = (env: Env, network: string, server: string, secret: unknown, item: Item): Promise<Sent> => (network === 'bluesky' ? sendBluesky(env, secret as Bluesky, item) : sendMastodon(env, server, secret as Mastodon, item));
