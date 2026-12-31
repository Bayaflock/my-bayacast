import { auth, home, session, tidy } from './auth';
import { deliver, tidyMedia } from './deliver';
import { Fail, json } from './lib';
import { posts } from './posts';

export default {
  async fetch(req, env, ctx): Promise<Response> {
    const url = new URL(req.url);
    try {
      if (!url.pathname.startsWith('/api/')) return await env.ASSETS.fetch(req);
      const path = url.pathname.slice(5);
      // Changes must come from our own page.
      if (req.method !== 'GET' && req.headers.get('origin') !== url.origin) throw new Fail(403, 'This request came from another site.');
      if (path === 'health') { await env.DB.prepare('SELECT 1 FROM owner LIMIT 1').first(); return json({ ok: true }); }
      if (path.startsWith('auth/')) {
        // One internet connection can have many IPv6 addresses, so only the first half counts.
        const ip = req.headers.get('cf-connecting-ip') ?? 'none', place = ip.includes(':') ? ip.split(':').slice(0, 4).join(':') : ip;
        if (req.method !== 'GET' && !(await env.DOOR.limit({ key: place })).success) throw new Fail(429, 'Too many tries. Wait a minute, then try again.');
        return await auth(req, env, path.slice(5));
      }
      const s = await session(req, env);
      if (s?.stage !== 'full') throw new Fail(401, 'Please sign in.');
      if (path === 'home' && req.method === 'GET') return await home(env, s);
      if (/^(posts|sends|media|accounts)(\/|$)/.test(path)) return await posts(req, env, ctx, s, path);
      throw new Fail(404, 'Not found.');
    } catch (e) {
      if (e instanceof Fail) return json({ error: e.message }, e.status);
      // The message of an error can hold values, so only its kind is written down.
      console.error(JSON.stringify({ at: url.pathname, kind: e instanceof Error ? e.name : 'unknown' }));
      return json({ error: 'Something went wrong. Please try again.' }, 500);
    }
  },
  /** Every minute: send what is due. Once a day: tidy up. */
  async scheduled(event, env): Promise<void> {
    if (event.cron === '23 3 * * *') { await tidy(env); await tidyMedia(env); return; }
    await deliver(env);
  },
} satisfies ExportedHandler<Env>;
