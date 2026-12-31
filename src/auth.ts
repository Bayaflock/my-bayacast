import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse, type AuthenticationResponseJSON, type AuthenticatorTransport, type RegistrationResponseJSON } from '@simplewebauthn/server';
import { DAY, Fail, MINUTE, b64, body, json, lock, now, random, same, sha, sign, unb64, unlock, word } from './lib';
import { check, newSecret } from './totp';

// Signing in takes two steps: a passkey, then a code from an authenticator app or one recovery code.
// setup: the setup code was right, nobody owns this BayaCast yet
// half: the passkey was right   lost: may add a new passkey   full: signed in
type Stage = 'setup' | 'half' | 'lost' | 'full';
export type Session = { hash: string; stage: Stage; challenge: string | null; secret: string | null; proved_at: number; made_at: number; ends_at: number };
type Owner = { user_handle: string; totp: string | null; totp_step: number; ready: number; codes_seen: number };
type Passkey = { id: string; public_key: string; counter: number; transports: string };

const COOKIE = '__Host-bayacast';
const life: Record<Stage, number> = { setup: 30 * MINUTE, half: 10 * MINUTE, lost: 15 * MINUTE, full: 30 * DAY };
const setCookie = (token: string, ms: number): string => `${COOKIE}=${token}; Path=/; Max-Age=${Math.floor(ms / 1000)}; HttpOnly; Secure; SameSite=Lax`;
const device = (req: Request): string => {
  const u = req.headers.get('user-agent') ?? '';
  const os = /iPhone|iPad/.test(u) ? 'iPhone or iPad' : /Android/.test(u) ? 'Android' : /Windows/.test(u) ? 'Windows' : /Mac OS/.test(u) ? 'Mac' : /Linux/.test(u) ? 'Linux' : 'Unknown device';
  const app = /Edg\//.test(u) ? 'Edge' : /Firefox\//.test(u) ? 'Firefox' : /Chrome\/|CriOS\//.test(u) ? 'Chrome' : /Safari\//.test(u) ? 'Safari' : '';
  return app ? `${app} on ${os}` : os;
};
export async function session(req: Request, env: Env): Promise<Session | null> {
  const token = (req.headers.get('cookie') ?? '').split(/;\s*/).find((x) => x.startsWith(`${COOKIE}=`))?.slice(COOKIE.length + 1);
  if (!token || !/^[\w-]{43}$/.test(token)) return null;
  return env.DB.prepare('SELECT hash, stage, challenge, secret, proved_at, made_at, ends_at FROM sessions WHERE hash = ? AND ends_at > ?').bind(await sha(token), now()).first<Session>();
}
/** Every step up gets a new cookie, so an old one is worth nothing. */
async function open(req: Request, env: Env, stage: Stage, old: Session | null, more: { proved?: boolean } = {}): Promise<string> {
  const token = b64(random(32)), t = now();
  const add = env.DB.prepare('INSERT INTO sessions (hash, stage, device, proved_at, made_at, ends_at) VALUES (?, ?, ?, ?, ?, ?)').bind(await sha(token), stage, device(req), more.proved ? t : 0, t, t + life[stage]);
  await env.DB.batch(old ? [env.DB.prepare('DELETE FROM sessions WHERE hash = ?').bind(old.hash), add] : [add]);
  return setCookie(token, life[stage]);
}
const owner = (env: Env): Promise<Owner | null> => env.DB.prepare('SELECT user_handle, totp, totp_step, ready, codes_seen FROM owner WHERE id = 1').first<Owner>();
/** Counts a try before it is checked, so many tries at the same moment cannot slip through. Gives back a way to take it off again when the try was right. */
async function attempt(env: Env, kind: string): Promise<() => Promise<unknown>> {
  const r = await env.DB.prepare('INSERT INTO misses (kind, at) SELECT ?, ? WHERE (SELECT COUNT(*) FROM misses WHERE kind = ? AND at > ?) < 10').bind(kind, now(), kind, now() - 15 * MINUTE).run();
  if (r.meta.changes !== 1) throw new Fail(429, 'Too many wrong tries. Wait 15 minutes, then try again.');
  return () => env.DB.prepare('DELETE FROM misses WHERE id = ?').bind(r.meta.last_row_id).run();
}
export function configured(env: Env): string[] {
  const bad: string[] = [];
  if ((env.MASTER_KEY ?? '').trim().length < 40) bad.push('MASTER_KEY');
  if ((env.SETUP_CODE ?? '').trim().length < 12) bad.push('SETUP_CODE');
  return bad;
}
async function setupCode(env: Env, given: unknown): Promise<void> {
  // No shared counter here: a stranger could use it to keep the owner out. Tries are limited for each address in index.ts.
  if (!(await same(word(given, 500), env.SETUP_CODE.trim()))) throw new Fail(400, 'This setup code is not right. It is the SETUP_CODE you typed at Cloudflare.');
}
const clean = (v: unknown): string => word(v, 40).toUpperCase().replace(/[^A-Z0-9]/g, '');
/** Uses one recovery code up. Only one of two requests at the same time can win. */
async function spend(env: Env, given: string): Promise<boolean> {
  if (given.length !== 16) return false;
  return (await env.DB.prepare('DELETE FROM recovery WHERE hash = ?').bind(await sha(given)).run()).meta.changes === 1;
}
async function secondStep(env: Env, given: unknown): Promise<void> {
  const o = await owner(env), g = clean(given);
  if (!o?.ready || !o.totp) throw new Fail(409, 'This BayaCast is not set up yet.');
  const right = await attempt(env, 'code');
  if (/^\d{6}$/.test(g)) {
    const step = await check(await unlock(env, 'totp', o.totp), g, o.totp_step);
    // A code counts once, also when it is sent twice at the same moment.
    if (step && (await env.DB.prepare('UPDATE owner SET totp_step = ? WHERE id = 1 AND totp_step < ?').bind(step, step).run()).meta.changes === 1) { await right(); return; }
  } else if (await spend(env, g)) { await right(); return; }
  throw new Fail(400, 'This code is not right, or it was used before. Wait for the next one.');
}
/** The writes count only while the owner has this authenticator key, so an old request cannot change newer codes. */
async function newCodes(env: Env, totp: string): Promise<{ codes: string[]; writes: D1PreparedStatement[] }> {
  const ABC = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const codes = Array.from({ length: 10 }, () => [...random(16)].map((x) => ABC[x & 31]).join(''));
  const own = 'EXISTS (SELECT 1 FROM owner WHERE ready = 1 AND totp = ?)';
  const writes = [env.DB.prepare(`DELETE FROM recovery WHERE ${own}`).bind(totp), env.DB.prepare('UPDATE owner SET codes_seen = 0 WHERE ready = 1 AND totp = ?').bind(totp)];
  for (const c of codes) writes.push(env.DB.prepare(`INSERT INTO recovery (hash) SELECT ? WHERE ${own}`).bind(await sha(c), totp));
  return { codes: codes.map((c) => c.match(/.{4}/g)!.join('-')), writes };
}
const app = (host: string, secret: string) => ({ secret, link: `otpauth://totp/${encodeURIComponent(`BayaCast:${host}`)}?secret=${secret}&issuer=BayaCast` });

export async function auth(req: Request, env: Env, path: string): Promise<Response> {
  const url = new URL(req.url), rpID = url.hostname, origin = url.origin;
  const s = await session(req, env), at = (...stages: Stage[]): Session => { if (!s || !stages.includes(s.stage)) throw new Fail(401, 'Please start again.'); return s; };
  /** Steps that could lock the owner out need a code from the last 10 minutes. */
  const fresh = (): Session => { const x = at('full'); if (x.proved_at < now() - 10 * MINUTE) throw new Fail(403, 'fresh'); return x; };

  if (path === 'state' && req.method === 'GET') {
    const bad = configured(env), o = await owner(env);
    const stage = s?.stage ?? null;
    const has = stage === 'setup' ? !!(await env.DB.prepare('SELECT 1 FROM passkeys LIMIT 1').first()) : false;
    return json({ missing: bad, owned: !!o?.ready, stage, has });
  }
  if (req.method !== 'POST') throw new Fail(405, 'Use POST.');
  if (configured(env).length) throw new Fail(409, 'MASTER_KEY or SETUP_CODE is missing or too short.');
  const b = await body(req);

  switch (path) {
    case 'setup': {
      if ((await owner(env))?.ready) throw new Fail(409, 'This BayaCast already has an owner. Sign in instead.');
      await setupCode(env, b.code);
      const cookie = await open(req, env, 'setup', s);
      // A setup that was not finished starts from zero. The check for "ready" is part of each write.
      await env.DB.batch([
        env.DB.prepare('DELETE FROM passkeys WHERE NOT EXISTS (SELECT 1 FROM owner WHERE ready = 1)'),
        env.DB.prepare('INSERT INTO owner (id, user_handle, made_at) VALUES (1, ?, ?) ON CONFLICT (id) DO NOTHING').bind(b64(random(32)), now()),
      ]);
      return json({ ok: true }, 200, { 'set-cookie': cookie });
    }
    case 'passkey/new': {
      const x = s?.stage === 'full' ? fresh() : at('setup', 'lost'), o = await owner(env);
      if (!o || (x.stage === 'setup' && o.ready)) throw new Fail(409, 'Please start again.');
      const { results } = await env.DB.prepare('SELECT id, transports FROM passkeys').all<Passkey>();
      if (results.length >= 10 && x.stage !== 'lost') throw new Fail(409, 'You have 10 passkeys. Remove one first.');
      const options = await generateRegistrationOptions({ rpName: 'BayaCast', rpID, userID: unb64(o.user_handle), userName: `BayaCast at ${rpID}`, userDisplayName: 'BayaCast owner', attestationType: 'none',
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' }, excludeCredentials: results.map((p) => ({ id: p.id, transports: JSON.parse(p.transports) as AuthenticatorTransport[] })) });
      await env.DB.prepare('UPDATE sessions SET challenge = ? WHERE hash = ?').bind(options.challenge, x.hash).run();
      return json(options);
    }
    case 'passkey/save': {
      const x = s?.stage === 'full' ? fresh() : at('setup', 'lost');
      const challenge = await takeChallenge(env, x);
      const v = await verifyRegistrationResponse({ response: b.response as RegistrationResponseJSON, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true }).catch(() => null);
      if (!v?.verified) throw new Fail(400, 'The passkey could not be saved. Please try again.');
      const c = v.registrationInfo.credential;
      const saved = await env.DB.prepare("INSERT INTO passkeys (id, public_key, counter, transports, label, made_at) SELECT ?, ?, ?, ?, ?, ? WHERE ? <> 'setup' OR NOT EXISTS (SELECT 1 FROM owner WHERE ready = 1)")
        .bind(c.id, b64(c.publicKey), c.counter, JSON.stringify(c.transports ?? []), (b.response as RegistrationResponseJSON).authenticatorAttachment === 'cross-platform' ? 'Phone or security key' : device(req), now(), x.stage).run();
      if (!saved.meta.changes) throw new Fail(409, 'This BayaCast already has an owner.');
      // After a lost passkey the second step still follows.
      return json({ ok: true }, 200, x.stage === 'lost' ? { 'set-cookie': await open(req, env, 'half', x) } : {});
    }
    case 'app/new': {
      const x = s?.stage === 'full' ? fresh() : at('setup');
      // A phone may load the page again while the owner is in the other app. The key they just added must stay the same.
      if (x.secret && b.again !== true) return json(app(rpID, await unlock(env, 'totp', x.secret)));
      const secret = newSecret();
      await env.DB.prepare('UPDATE sessions SET secret = ? WHERE hash = ?').bind(await lock(env, 'totp', secret), x.hash).run();
      return json(app(rpID, secret));
    }
    case 'app/save': {
      const x = s?.stage === 'full' ? fresh() : at('setup');
      if (!x.secret) throw new Fail(409, 'Please start again.');
      const right = await attempt(env, 'code');
      const step = await check(await unlock(env, 'totp', x.secret), clean(b.code));
      if (!step) throw new Fail(400, 'This code is not right. Wait for the next one and check the clock of your phone.');
      await right();
      if (x.stage === 'full') {
        await env.DB.batch([env.DB.prepare('UPDATE owner SET totp = ?, totp_step = ? WHERE id = 1').bind(x.secret, step), env.DB.prepare('UPDATE sessions SET secret = NULL WHERE hash = ?').bind(x.hash)]);
        return json({ ok: true });
      }
      const { codes, writes } = await newCodes(env, x.secret);
      // Owner and recovery codes are written together, or not at all.
      const [done] = await env.DB.batch([env.DB.prepare('UPDATE owner SET totp = ?, totp_step = ?, ready = 1 WHERE id = 1 AND ready = 0 AND EXISTS (SELECT 1 FROM passkeys)').bind(x.secret, step), ...writes]);
      if (done!.meta.changes !== 1) throw new Fail(409, 'Save a passkey first, or sign in if this BayaCast already has an owner.');
      await env.DB.prepare('DELETE FROM sessions WHERE hash <> ?').bind(x.hash).run();
      return json({ codes }, 200, { 'set-cookie': await open(req, env, 'full', x, { proved: true }) });
    }
    case 'login': {
      if (!(await owner(env))?.ready) throw new Fail(409, 'This BayaCast is not set up yet.');
      const options = await generateAuthenticationOptions({ rpID, userVerification: 'required' });
      const ask = `${options.challenge}.${now() + 5 * MINUTE}`;
      return json(options, 200, { 'set-cookie': `${ASK}=${ask}.${await sign(env, ask)}; Path=/; Max-Age=300; HttpOnly; Secure; SameSite=Lax` });
    }
    case 'login/passkey': {
      const challenge = await asked(req, env), r = b.response as AuthenticationResponseJSON | undefined;
      const p = await env.DB.prepare('SELECT id, public_key, counter, transports FROM passkeys WHERE id = ?').bind(word(r?.id, 1500)).first<Passkey>();
      const v = p && await verifyAuthenticationResponse({ response: r!, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
        credential: { id: p.id, publicKey: unb64(p.public_key), counter: p.counter, transports: JSON.parse(p.transports) as AuthenticatorTransport[] } }).catch(() => null);
      if (!p || !v || !v.verified) throw new Fail(400, 'This passkey does not belong to this BayaCast.');
      const once = await env.DB.prepare('INSERT INTO used (hash, ends_at) VALUES (?, ?) ON CONFLICT DO NOTHING').bind(await sha(challenge), now() + 10 * MINUTE).run();
      if (once.meta.changes !== 1) throw new Fail(400, 'Please start again.');
      await env.DB.prepare('UPDATE passkeys SET counter = ?, used_at = ? WHERE id = ?').bind(v.authenticationInfo.newCounter, now(), p.id).run();
      return json({ ok: true }, 200, { 'set-cookie': await open(req, env, 'half', s) });
    }
    case 'login/code': {
      const x = at('half', 'full');
      await secondStep(env, b.code);
      if (x.stage === 'full') { await env.DB.prepare('UPDATE sessions SET proved_at = ? WHERE hash = ?').bind(now(), x.hash).run(); return json({ ok: true }); }
      return json({ ok: true }, 200, { 'set-cookie': await open(req, env, 'full', x, { proved: true }) });
    }
    case 'lost': {
      if (!(await owner(env))?.ready) throw new Fail(409, 'This BayaCast is not set up yet.');
      await setupCode(env, b.code);
      const right = await attempt(env, 'lost');
      if (!(await spend(env, clean(b.recovery)))) throw new Fail(400, 'This recovery code is not right, or it was used before.');
      await right();
      return json({ ok: true }, 200, { 'set-cookie': await open(req, env, 'lost', s) });
    }
    case 'codes': {
      fresh(); const { codes, writes } = await newCodes(env, (await owner(env))?.totp ?? ''); const [, done] = await env.DB.batch(writes);
      if (done!.meta.changes !== 1) throw new Fail(409, 'Please try again.');
      return json({ codes });
    }
    case 'codes/seen': { at('full'); await env.DB.prepare('UPDATE owner SET codes_seen = 1 WHERE id = 1').run(); return json({ ok: true }); }
    case 'passkey/remove': {
      fresh();
      const gone = await env.DB.prepare('DELETE FROM passkeys WHERE id = ? AND (SELECT COUNT(*) FROM passkeys) > 1').bind(word(b.id, 1500)).run();
      if (!gone.meta.changes) throw new Fail(409, 'This is your only passkey. Add another one first.');
      return json({ ok: true });
    }
    case 'others': { const x = at('full'); await env.DB.prepare('DELETE FROM sessions WHERE hash <> ?').bind(x.hash).run(); return json({ ok: true }); }
    case 'out': { if (s) await env.DB.prepare('DELETE FROM sessions WHERE hash = ?').bind(s.hash).run(); return json({ ok: true }, 200, { 'set-cookie': setCookie('', 0) }); }
  }
  throw new Fail(404, 'Not found.');
}
/** A question to a passkey can be answered once. */
async function takeChallenge(env: Env, s: Session): Promise<string> {
  const r = s.challenge && await env.DB.prepare('UPDATE sessions SET challenge = NULL WHERE hash = ? AND challenge = ?').bind(s.hash, s.challenge).run();
  if (!s.challenge || !r || r.meta.changes !== 1) throw new Fail(400, 'Please start again.');
  return s.challenge;
}
const ASK = '__Host-bayacast-ask';
/** The question from "login" comes back in a signed cookie. */
async function asked(req: Request, env: Env): Promise<string> {
  const [challenge, ends, mark] = ((req.headers.get('cookie') ?? '').split(/;\s*/).find((x) => x.startsWith(`${ASK}=`))?.slice(ASK.length + 1) ?? '').split('.');
  if (!challenge || !ends || !mark || !(await same(mark, await sign(env, `${challenge}.${ends}`))) || Number(ends) < now()) throw new Fail(400, 'Please start again.');
  return challenge;
}
export async function home(env: Env, s: Session): Promise<Response> {
  const [p, d, r] = await env.DB.batch<Record<string, unknown>>([
    env.DB.prepare('SELECT id, label, made_at, used_at FROM passkeys ORDER BY made_at'),
    env.DB.prepare("SELECT device, made_at, hash = ? AS here FROM sessions WHERE stage = 'full' AND ends_at > ? ORDER BY made_at DESC").bind(s.hash, now()),
    env.DB.prepare('SELECT COUNT(*) AS n, (SELECT codes_seen FROM owner WHERE id = 1) AS seen FROM recovery'),
  ]);
  return json({ passkeys: p!.results, devices: d!.results, codes: r!.results[0]!.n, seen: r!.results[0]!.seen === 1 });
}
export const tidy = (env: Env): Promise<unknown> => env.DB.batch([env.DB.prepare('DELETE FROM sessions WHERE ends_at < ?').bind(now()), env.DB.prepare('DELETE FROM used WHERE ends_at < ?').bind(now()), env.DB.prepare('DELETE FROM misses WHERE at < ?').bind(now() - DAY)]);
