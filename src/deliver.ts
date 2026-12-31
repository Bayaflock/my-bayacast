import { DAY, MINUTE, b64, now, random, unlock } from './lib';
import { NetFail, type Picture, postCode, send } from './networks';

type Row = { id: string; post_id: string; account_id: string; network: string; text: string; at: number; tries: number; code: string; first_at: number; maybe: number };
/** Said when an earlier try may have worked. */
const LOOK = 'It may be there already. Look at your profile first.';
const LEASE = 5 * MINUTE, WAIT = [1, 3, 8, 15];
/** Mastodon remembers the number of a post for an hour. After that a second try could make a second post. */
const REMEMBERS = 50 * MINUTE;

/** Takes one post that is due. The database does this in one step, so two runs can never take the same one. */
const take = (env: Env, lease: string, t: number, post: string | null): Promise<Row | null> => env.DB.prepare(`UPDATE sends SET maybe = maybe OR state = 'sending', state = 'sending', tries = tries + 1, lease = ?1, lease_until = ?2, code = COALESCE(code, ?3), first_at = COALESCE(first_at, ?4)
  WHERE id = (SELECT id FROM sends WHERE ((state = 'waiting' AND next_at <= ?4) OR (state = 'sending' AND lease_until < ?4)) AND (?5 IS NULL OR post_id = ?5) ORDER BY next_at LIMIT 1)
  RETURNING id, post_id, account_id, network, text, at, tries, code, first_at, maybe`).bind(lease, t + LEASE, postCode(t), t, post).first<Row>();

async function one(env: Env, row: Row): Promise<string> {
  const [a, p] = await env.DB.batch<Record<string, string>>([env.DB.prepare('SELECT server, secret FROM accounts WHERE id = ?').bind(row.account_id), env.DB.prepare('SELECT m.id, m.type, m.width, m.height, j.value AS item FROM posts, json_each(posts.media) j JOIN media m ON m.id = json_extract(j.value, \'$.id\') WHERE posts.id = ? ORDER BY j.key').bind(row.post_id)]);
  const account = a!.results[0];
  if (!account) throw new NetFail('final', 'This account is no longer connected.');
  const wanted = await env.DB.prepare('SELECT json_array_length(media) AS n FROM posts WHERE id = ?').bind(row.post_id).first<{ n: number }>();
  if (!wanted || wanted.n !== p!.results.length) throw new NetFail('final', 'A picture of this post is missing.');
  const pictures = await Promise.all(p!.results.map(async (m): Promise<Picture> => {
    const data = await env.MEDIA.get(`m/${m.id}`, 'arrayBuffer');
    if (!data) throw new NetFail('again', 'A picture is not ready yet.');
    return { data, type: m.type!, alt: String((JSON.parse(m.item!) as { alt?: string }).alt ?? ''), width: Number(m.width), height: Number(m.height) };
  }));
  const secret: unknown = JSON.parse(await unlock(env, `account ${row.account_id}`, account.secret!));
  return (await send(env, row.network, account.server!, secret, { text: row.text, code: row.code, firstAt: row.first_at, before: row.tries > 1 || row.maybe === 1, pictures })).url;
}

/** Sends what is due. A few at a time, because the free plan of Cloudflare allows little work in one run; the rest follows a minute later. */
export async function deliver(env: Env, post: string | null = null, most = 3): Promise<void> {
  for (let i = 0; i < most; i++) {
    const lease = b64(random(12)), t = now(), row = await take(env, lease, t, post);
    if (!row) return;
    const end = (sql: string, ...v: (string | number | null)[]): Promise<unknown> => env.DB.prepare(`UPDATE sends SET ${sql}, lease = NULL, lease_until = NULL WHERE id = ? AND lease = ?`).bind(...v, row.id, lease).run();
    if (row.tries === 1 && t - row.at > 180 * MINUTE) { await end("state = 'failed', error = ?", 'This time has passed while BayaCast could not work. Send it now, or plan it again.'); continue; }
    if (row.network === 'mastodon' && row.maybe && t - row.first_at > REMEMBERS) { await end("state = 'unsure', error = ?", 'It is not known if this post went out. Look at your profile first.'); continue; }
    // Stopped in the middle again and again: tell the owner instead of trying for ever.
    if (row.tries > WAIT.length + 1) { await end('state = ?, error = ?', row.network === 'mastodon' ? 'unsure' : 'failed', `BayaCast was stopped too often. ${LOOK}`); continue; }
    let sent = false;
    try {
      const url = await one(env, row); sent = true;
      await end("state = 'done', url = ?, error = NULL, done_at = ?", url, now());
    } catch (e) {
      const f = e instanceof NetFail ? e : new NetFail(sent ? 'maybe' : 'again', 'Something went wrong in BayaCast.');
      if (!(e instanceof NetFail)) console.error(JSON.stringify({ at: 'deliver', kind: e instanceof Error ? e.name : 'unknown' }));
      const maybe = row.maybe || f.kind === 'maybe' ? 1 : 0, wait = WAIT[row.tries - 1];
      if ((f.kind === 'again' || f.kind === 'maybe') && wait) await end("state = 'waiting', maybe = ?, next_at = ?, error = ?", maybe, now() + wait * MINUTE, f.message);
      else await end('state = ?, maybe = ?, error = ?', maybe && row.network === 'mastodon' && f.kind !== 'final' ? 'unsure' : 'failed', maybe, maybe ? `${f.message} ${LOOK}` : f.message);
      if (f.kind === 'account') await env.DB.prepare('UPDATE accounts SET broken = 1 WHERE id = ?').bind(row.account_id).run();
    }
  }
}
/** Pictures go away 2 days after nobody uses them, or 30 days after their post went out. */
export async function tidyMedia(env: Env): Promise<void> {
  const t = now(), { results } = await env.DB.prepare(`WITH used AS (SELECT json_extract(j.value, '$.id') AS id FROM posts p, json_each(p.media) j WHERE p.media <> '[]'
    AND (p.planned = 0 OR EXISTS (SELECT 1 FROM sends s WHERE s.post_id = p.id AND (s.state <> 'done' OR s.done_at > ?2))))
    SELECT id FROM media WHERE made_at < ?1 AND id NOT IN (SELECT id FROM used) LIMIT 100`).bind(t - 2 * DAY, t - 30 * DAY).all<{ id: string }>();
  for (const { id } of results) { await env.MEDIA.delete(`m/${id}`); await env.DB.prepare('DELETE FROM media WHERE id = ?').bind(id).run(); }
}
