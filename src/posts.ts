import type { Session } from './auth';
import { deliver } from './deliver';
import { Fail, MINUTE, DAY, b64, body, json, lock, now, random, sha, unlock, word } from './lib';
import { type Mastodon, NetFail, endAccess, endMastodon, joinBluesky, mastodonServer, startMastodon } from './networks';
import { length } from './text';

type Post = { id: string; text: string; versions: string; accounts: string; media: string; at: number | null; planned: number; rev: number };
type Account = { id: string; network: string; name: string; most: number; broken: number };
const newId = (): string => b64(random(12));
const id = (v: unknown): string => { const s = word(v, 40); if (!/^[\w-]{16}$/.test(s)) throw new Fail(400, 'Not found.'); return s; };
const text = (v: unknown): string => { if (typeof v !== 'string') return ''; if (v.length > 12_000) throw new Fail(400, 'This text is too long.'); return v.replace(/\r\n?/g, '\n').trim(); };
const getPost = async (env: Env, i: string): Promise<Post> => { const p = await env.DB.prepare('SELECT id, text, versions, accounts, media, at, planned, rev FROM posts WHERE id = ?').bind(i).first<Post>(); if (!p) throw new Fail(404, 'This post is no longer there.'); return p; };
/** Problems of a network become an answer the owner can read. */
const net = async <T>(job: Promise<T>): Promise<T> => { try { return await job; } catch (e) { if (e instanceof NetFail) throw new Fail(400, e.message); throw e; } };

async function all(env: Env): Promise<Response> {
  const t = now();
  const [a, p, s, m] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare('SELECT id, network, name, most, broken FROM accounts ORDER BY made_at'),
    env.DB.prepare('SELECT * FROM (SELECT id, text, versions, accounts, media, at, planned, rev, changed_at FROM posts WHERE planned = 0 ORDER BY changed_at DESC LIMIT 100) UNION ALL SELECT * FROM (SELECT id, text, versions, accounts, media, at, planned, rev, changed_at FROM posts WHERE planned = 1 AND at > ? ORDER BY at DESC LIMIT 400)').bind(t - 100 * DAY),
    env.DB.prepare('SELECT id, post_id, account_id, network, name, state, at, next_at, tries, url, error, done_at FROM sends WHERE at > ? ORDER BY at DESC LIMIT 2000').bind(t - 101 * DAY),
    env.DB.prepare('SELECT id FROM media'),
  ]);
  return json({ accounts: a!.results, sends: s!.results, media: m!.results.map((x) => x.id), posts: p!.results.map((x) => ({ ...x, versions: JSON.parse(x.versions as string), accounts: JSON.parse(x.accounts as string), media: JSON.parse(x.media as string) })) });
}
async function save(env: Env, b: Record<string, unknown>): Promise<Response> {
  const accounts = [...new Set(Array.isArray(b.accounts) ? b.accounts.slice(0, 20).map(id) : [])];
  const versions: Record<string, string> = {}; if (b.versions && typeof b.versions === 'object') for (const [k, v] of Object.entries(b.versions).slice(0, 20)) { if (typeof v === 'string' && accounts.includes(k)) versions[k] = text(v); }
  const media = (Array.isArray(b.media) ? b.media.slice(0, 4) : []).map((m: { id?: unknown; alt?: unknown }) => ({ id: id(m?.id), alt: word(m?.alt, 1500) }));
  const at = typeof b.at === 'number' && Number.isSafeInteger(b.at) && b.at > 0 && b.at < now() + 730 * DAY ? b.at : null, t = now(), own = text(b.text);
  const row = [own, JSON.stringify(versions), JSON.stringify(accounts), JSON.stringify(media), at, t];
  if (b.id) {
    const i = id(b.id), r = await env.DB.prepare('UPDATE posts SET text = ?, versions = ?, accounts = ?, media = ?, at = ?, changed_at = ?, rev = rev + 1 WHERE id = ? AND rev = ? AND planned = 0').bind(...row, i, Number(b.rev) || 0).run();
    if (r.meta.changes !== 1) throw new Fail(409, 'This post was changed somewhere else. Open it again.');
    return json({ id: i, rev: (Number(b.rev) || 0) + 1 });
  }
  const i = newId();
  const made = await env.DB.prepare('INSERT INTO posts (text, versions, accounts, media, at, changed_at, id, made_at) SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM posts WHERE planned = 0) < 100').bind(...row, i, t).run();
  if (made.meta.changes !== 1) throw new Fail(409, 'You have 100 drafts. Delete some first.');
  return json({ id: i, rev: 1 });
}
async function plan(env: Env, ctx: ExecutionContext, b: Record<string, unknown>): Promise<Response> {
  const p = await getPost(env, id(b.id)), t = now(), at = b.now === true ? t : p.at;
  if (p.planned) throw new Fail(409, 'This post is already planned.');
  if (!at) throw new Fail(400, 'Choose a day and a time.');
  if (at < t - 2 * MINUTE) throw new Fail(400, 'This time has already passed.');
  const want = JSON.parse(p.accounts) as string[], versions = JSON.parse(p.versions) as Record<string, string>, media = JSON.parse(p.media) as { id: string }[];
  const { results: have } = await env.DB.prepare('SELECT id, network, name, most, broken FROM accounts WHERE id IN (SELECT value FROM json_each(?))').bind(p.accounts).all<Account>();
  if (!want.length) throw new Fail(400, 'Choose at least one account.');
  if (have.length !== want.length) throw new Fail(409, 'One of the accounts is no longer connected. Choose again.');
  const pictures = await env.DB.prepare("SELECT COUNT(*) AS n FROM media WHERE id IN (SELECT json_extract(value, '$.id') FROM json_each(?))").bind(p.media).first<{ n: number }>();
  if (pictures!.n !== new Set(media.map((m) => m.id)).size) throw new Fail(409, 'A picture is no longer there. Add it again.');
  const rows = have.map((a) => {
    const own = versions[a.id] ?? p.text, n = length(a.network, own);
    if (a.broken) throw new Fail(409, `${a.name} has to be connected again first.`);
    if (!own && !media.length) throw new Fail(400, 'Write something or add a picture.');
    if (n > a.most) throw new Fail(400, `The text is ${n - a.most} characters too long for ${a.name}.`);
    if (a.network === 'bluesky' && new TextEncoder().encode(own).length > 3000) throw new Fail(400, `The text is too long for ${a.name}.`);
    return { a, own };
  });
  const guard = 'EXISTS (SELECT 1 FROM posts WHERE id = ? AND planned = 1 AND rev = ?)';
  const [ok] = await env.DB.batch([
    env.DB.prepare('UPDATE posts SET planned = 1, at = ?, rev = rev + 1 WHERE id = ? AND rev = ? AND planned = 0').bind(at, p.id, Number(b.rev) || 0),
    ...rows.map(({ a, own }) => env.DB.prepare(`INSERT INTO sends (id, post_id, account_id, network, name, text, at, next_at) SELECT ?, ?, ?, ?, ?, ?, ?, ? WHERE ${guard} ON CONFLICT DO NOTHING`).bind(newId(), p.id, a.id, a.network, a.name, own, at, at, p.id, p.rev + 1)),
  ]);
  if (ok!.meta.changes !== 1) throw new Fail(409, 'This post was changed somewhere else. Open it again.');
  if (at <= t) ctx.waitUntil(deliver(env, p.id, 2));
  return json({ ok: true });
}
/** Back to the drafts. Works only while no part of the post is on its way. */
async function takeBack(env: Env, i: string): Promise<void> {
  const [, r] = await env.DB.batch([
    env.DB.prepare("DELETE FROM sends WHERE post_id = ?1 AND NOT EXISTS (SELECT 1 FROM sends WHERE post_id = ?1 AND (state <> 'waiting' OR tries > 0))").bind(i),
    env.DB.prepare('UPDATE posts SET planned = 0, rev = rev + 1, changed_at = ?2 WHERE id = ?1 AND planned = 1 AND NOT EXISTS (SELECT 1 FROM sends WHERE post_id = ?1)').bind(i, now()),
  ]);
  if (r!.meta.changes !== 1) throw new Fail(409, 'This post is already on its way, so it can no longer be changed.');
}
async function upload(req: Request, env: Env, url: URL): Promise<Response> {
  if (Number(req.headers.get('content-length') ?? 0) > 1_000_000) throw new Fail(413, 'This picture is too large.');
  const data = await req.arrayBuffer(), v = new Uint8Array(data);
  if (v.length > 1_000_000) throw new Fail(413, 'This picture is too large.');
  const type = v[0] === 0xff && v[1] === 0xd8 && v[2] === 0xff ? 'image/jpeg' : v[0] === 0x89 && v[1] === 0x50 && v[2] === 0x4e && v[3] === 0x47 ? 'image/png' : null;
  if (!type) throw new Fail(400, 'This is not a picture BayaCast can use.');
  const side = (k: string): number => { const n = Number(url.searchParams.get(k)); if (!Number.isInteger(n) || n < 1 || n > 10_000) throw new Fail(400, 'The size of the picture is missing.'); return n; };
  const width = side('w'), height = side('h'), i = newId();
  await env.MEDIA.put(`m/${i}`, data);
  await env.DB.prepare('INSERT INTO media (id, type, size, width, height, made_at) VALUES (?, ?, ?, ?, ?, ?)').bind(i, type, v.length, width, height, now()).run();
  return json({ id: i });
}
async function picture(env: Env, i: string): Promise<Response> {
  const m = await env.DB.prepare('SELECT type FROM media WHERE id = ?').bind(id(i)).first<{ type: string }>(), data = m && await env.MEDIA.get(`m/${i}`, 'stream');
  if (!m || !data) throw new Fail(404, 'This picture is no longer there.');
  return new Response(data, { headers: { 'content-type': m.type, 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox" } });
}
async function keep(env: Env, network: string, server: string, ext: string, name: string, most: number, secret: unknown): Promise<void> {
  const old = await env.DB.prepare('SELECT id FROM accounts WHERE network = ? AND server = ? AND ext_id = ?').bind(network, server, ext).first<{ id: string }>(), i = old?.id ?? newId();
  const r = await env.DB.prepare('INSERT INTO accounts (id, network, server, ext_id, name, secret, most, made_at) SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8 WHERE (SELECT COUNT(*) FROM accounts WHERE id <> ?1) < 20 ON CONFLICT (id) DO UPDATE SET name = excluded.name, secret = excluded.secret, most = excluded.most, broken = 0')
    .bind(i, network, server, ext, name.slice(0, 120), await lock(env, `account ${i}`, JSON.stringify(secret)), most, now()).run();
  if (!r.meta.changes) throw new Fail(409, 'You have 20 accounts. Remove one first.');
}

export async function posts(req: Request, env: Env, ctx: ExecutionContext, s: Session, path: string): Promise<Response> {
  const url = new URL(req.url), back = `${url.origin}/api/accounts/mastodon/done`;
  if (req.method === 'GET') {
    if (path === 'posts') return await all(env);
    if (path.startsWith('media/')) return await picture(env, path.slice(6));
    if (path === 'accounts/mastodon/done') {
      const go = (to: string): Response => new Response(null, { status: 303, headers: { location: `${url.origin}/#${to}`, 'cache-control': 'no-store' } });
      const j = await env.DB.prepare('DELETE FROM joins WHERE hash = ? AND session = ? AND ends_at > ? RETURNING server, secret').bind(await sha(url.searchParams.get('state') ?? ''), s.hash, now()).first<{ server: string; secret: string }>(), code = url.searchParams.get('code');
      if (!j || !code) return go('not-connected');
      try { const m = await endMastodon(env, j.server, back, JSON.parse(await unlock(env, 'join', j.secret)) as { id: string; key: string; verifier: string }, code); await keep(env, 'mastodon', j.server, m.ext, m.name, m.most, m.secret); } catch (e) { if (e instanceof NetFail || e instanceof Fail) return go('not-connected'); throw e; }
      return go('connected');
    }
    throw new Fail(404, 'Not found.');
  }
  if (req.method !== 'POST') throw new Fail(405, 'Use POST.');
  if (path === 'media') return await upload(req, env, url);
  const b = await body(req);
  switch (path) {
    case 'posts/save': return await save(env, b);
    case 'posts/plan': return await plan(env, ctx, b);
    case 'posts/back': await takeBack(env, id(b.id)); return json({ ok: true });
    case 'posts/remove': {
      // Only from BayaCast: what a network already shows stays there.
      const p = await getPost(env, id(b.id));
      const [, r] = await env.DB.batch([
        env.DB.prepare("DELETE FROM posts WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM sends WHERE post_id = ?1 AND (state = 'sending' OR (state = 'waiting' AND (tries > 0 OR EXISTS (SELECT 1 FROM sends o WHERE o.post_id = ?1 AND o.state <> 'waiting')))))").bind(p.id),
        env.DB.prepare('DELETE FROM sends WHERE post_id = ?1 AND NOT EXISTS (SELECT 1 FROM posts WHERE id = ?1)').bind(p.id),
      ]);
      void r; if (await env.DB.prepare('SELECT 1 FROM posts WHERE id = ?').bind(p.id).first()) throw new Fail(409, 'This post is on its way. Wait a moment.');
      return json({ ok: true });
    }
    case 'sends/again': {
      const i = id(b.id), t = now();
      // Failed: the same number, so nothing can appear twice. Unsure: the owner has looked, so it is a new post.
      const r = await env.DB.prepare("UPDATE sends SET code = CASE WHEN state = 'unsure' THEN NULL ELSE code END, first_at = CASE WHEN state = 'unsure' OR maybe = 0 THEN NULL ELSE first_at END, maybe = CASE WHEN state = 'unsure' THEN 0 ELSE maybe END, state = 'waiting', tries = 0, at = ?1, next_at = ?1, error = NULL WHERE id = ?2 AND (state = 'failed' OR (state = 'unsure' AND ?3 = 1)) RETURNING post_id").bind(t, i, b.looked === true ? 1 : 0).first<{ post_id: string }>();
      if (!r) throw new Fail(409, 'This is no longer needed. Load the page again.');
      ctx.waitUntil(deliver(env, r.post_id, 1)); return json({ ok: true });
    }
    case 'sends/leave': {
      const r = await env.DB.prepare("UPDATE sends SET state = 'done', done_at = ?, error = NULL WHERE id = ? AND state = 'unsure'").bind(now(), id(b.id)).run();
      if (!r.meta.changes) throw new Fail(409, 'This is no longer needed. Load the page again.'); return json({ ok: true });
    }
    case 'accounts/bluesky': {
      const handle = word(b.handle, 250).toLowerCase().replace(/^@/, '').replace(/^https:\/\/bsky\.app\/profile\//, ''), password = word(b.password, 60);
      if (!/^[a-z0-9.-]+\.[a-z0-9-]+$/.test(handle)) throw new Fail(400, 'Type your whole Bluesky name, for example me.bsky.social.');
      if (!/^[a-z0-9]{4}(-[a-z0-9]{4}){3}$/.test(password)) throw new Fail(400, 'This is not an app password. It looks like abcd-efgh-ijkl-mnop. Never use your normal password here.');
      const a = await net(joinBluesky(env, handle, password)); await keep(env, 'bluesky', 'bsky.social', a.did, a.name, 300, a.secret); return json({ ok: true });
    }
    case 'accounts/mastodon': {
      const server = mastodonServer(word(b.server, 300)), state = b64(random(32)), a = await net(startMastodon(env, server, back, state));
      await env.DB.batch([env.DB.prepare('DELETE FROM joins WHERE session = ? OR ends_at < ?').bind(s.hash, now()), env.DB.prepare('INSERT INTO joins (hash, session, server, secret, ends_at) VALUES (?, ?, ?, ?, ?)').bind(await sha(state), s.hash, server, await lock(env, 'join', JSON.stringify({ id: a.id, key: a.key, verifier: a.verifier })), now() + 15 * MINUTE)]);
      return json({ url: a.url });
    }
    case 'accounts/remove': {
      const i = id(b.id), a = await env.DB.prepare("DELETE FROM accounts WHERE id = ?1 AND NOT EXISTS (SELECT 1 FROM sends WHERE account_id = ?1 AND state IN ('waiting', 'sending')) RETURNING network, server, secret").bind(i).first<{ network: string; server: string; secret: string }>();
      if (!a) throw new Fail(409, 'Posts are still planned for this account. Take them back first.');
      if (a.network === 'mastodon') { const old = await unlock(env, `account ${i}`, a.secret).catch(() => null); if (old) ctx.waitUntil(endAccess(env, a.server, JSON.parse(old) as Mastodon)); }
      return json({ ok: true });
    }
  }
  throw new Fail(404, 'Not found.');
}
