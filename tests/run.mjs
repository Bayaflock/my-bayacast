// End-to-end test: a real local Worker and database, and a phone-sized browser with a virtual passkey.
import { spawn, execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { PASS, networks } from './networks.mjs';
const PORT = 8799, U = `http://localhost:${PORT}`, DIR = '.wrangler/test', MASTER = 'm'.repeat(20) + 'Q7'.repeat(12), SETUP = 'blue-kettle-42-garden';
let bad = 0; const ok = (name, yes, more) => { console.log(yes ? 'ok  ' : 'FAIL', name, yes ? '' : more ?? ''); if (!yes) bad++; };
const wr = (...a) => execFileSync('npx', ['wrangler', ...a], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
const sql = (q) => JSON.parse(wr('d1', 'execute', 'DB', '--local', '--persist-to', DIR, '--json', '--command', q))[0].results;
rmSync(DIR, { recursive: true, force: true }); mkdirSync('tests/shots', { recursive: true });
wr('d1', 'migrations', 'apply', 'DB', '--local', '--persist-to', DIR);
const serve = async (vars) => {
  const p = spawn('npx', ['wrangler', 'dev', '--port', String(PORT), '--persist-to', DIR, '--test-scheduled', '--show-interactive-dev-session=false', ...vars.flatMap((v) => ['--var', v])], { stdio: ['ignore', 'pipe', 'pipe'], detached: true });
  let log = ''; p.stdout.on('data', (d) => { log += d; }); p.stderr.on('data', (d) => { log += d; });
  for (let i = 0; i < 120; i++) { try { if ((await fetch(U + '/api/health')).ok) return { stop: async () => { process.kill(-p.pid, 'SIGTERM'); await new Promise((r) => setTimeout(r, 1500)); }, log: () => log }; } catch { /* not up yet */ } await new Promise((r) => setTimeout(r, 500)); }
  console.log(log); throw new Error('The Worker did not start.');
};
const totp = (secret, plus = 0) => { const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567', bits = [...secret].map((c) => abc.indexOf(c).toString(2).padStart(5, '0')).join(''); const key = Buffer.from(bits.match(/.{8}/g).map((x) => parseInt(x, 2))); const n = Buffer.alloc(8); n.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30000) + plus)); const m = createHmac('sha1', key).update(n).digest(), o = m[19] & 15; return String((m.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0'); };
/** A code that was not used before: waits for the next 30 seconds when needed. */
let last = 0; const next = async (secret) => { while (Math.floor(Date.now() / 30000) <= last) await new Promise((r) => setTimeout(r, 500)); if (Date.now() % 30000 > 27000) await new Promise((r) => setTimeout(r, 3500)); last = Math.floor(Date.now() / 30000); return totp(secret); };
const exe = process.env.CHROMIUM ?? ['/opt/pw-browsers/chromium/chrome-linux/chrome', '/opt/pw-browsers/chromium'].find((x) => existsSync(x) && !x.endsWith('chromium'));
const browser = await chromium.launch(exe ? { executablePath: exe } : { channel: 'chrome' });
const phone = async () => {
  const c = await browser.newContext({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true }), p = await c.newPage(), errors = [];
  p.on('pageerror', (e) => errors.push(e.message)); p.on('console', (m) => { if (m.type() === 'error' && !/status of 4\d\d/.test(m.text())) errors.push(m.text()); });
  const cdp = await c.newCDPSession(p); await cdp.send('WebAuthn.enable');
  const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', { options: { protocol: 'ctap2', transport: 'internal', hasResidentKey: true, hasUserVerification: true, isUserVerified: true, automaticPresenceSimulation: true } });
  return { c, p, errors, cdp, authenticatorId, call: (path, data) => p.evaluate(async ([u, d]) => { const r = await fetch('/api/' + u, d ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(d) } : {}); return [r.status, await r.json()]; }, [path, data]) };
};
const net = await networks(8798), NETS = 'NETWORKS:http://localhost:8798';
const h1 = (p, t) => p.waitForSelector(`h1:has-text("${t}")`, { timeout: 15000 });
let s;
try {
  s = await serve(['MASTER_KEY:short', 'SETUP_CODE:short']);
  { const a = await phone(); await a.p.goto(U); await h1(a.p, 'Almost there'); ok('weak keys are refused with a clear message', (await a.p.innerText('main')).includes('MASTER_KEY and SETUP_CODE')); await a.c.close(); }
  await s.stop(); s = await serve([`MASTER_KEY:${MASTER}`, `SETUP_CODE:${SETUP}`, NETS]);
  const a = await phone(), p = a.p; await p.goto(U); await h1(p, 'Make this BayaCast yours'); await p.screenshot({ path: 'tests/shots/1-setup.png' });
  ok('nothing is open before the setup', (await a.call('home'))[0] === 401 && (await a.call('auth/passkey/new', {}))[0] === 401 && (await a.call('auth/login', {}))[0] === 409);
  await p.fill('#code', 'wrong-code-123'); await p.click('#f button'); await p.waitForSelector('#msg:has-text("not right")'); ok('a wrong setup code is refused', true);
  await p.fill('#code', SETUP); await p.click('#f button'); await h1(p, 'Your passkey'); await p.screenshot({ path: 'tests/shots/2-passkey.png' });
  ok('the app step needs a passkey first', await (async () => { const [, n] = await a.call('auth/app/new', {}); return (await a.call('auth/app/save', { code: totp(n.secret) }))[0] === 409; })());
  await p.click('#go'); await h1(p, 'The second step'); const before = (await p.innerText('#k')).trim(); await p.reload(); await h1(p, 'The second step'); ok('the key stays the same when the phone loads the page again', (await p.innerText('#k')).trim() === before);
  const secret = (await p.innerText('#k')).trim(); await p.screenshot({ path: 'tests/shots/3-app.png' });
  ok('the link for the authenticator app is right', (await p.getAttribute('a.btn', 'href')).startsWith(`otpauth://totp/BayaCast%3Alocalhost?secret=${secret}&issuer=BayaCast`));
  await p.fill('#code', totp(secret) === '000000' ? '111111' : '000000'); await p.click('#f button'); await p.waitForSelector('#msg:has-text("not right")'); ok('a wrong app code is refused', true);
  const first = await next(secret); await p.fill('#code', first); await p.click('#f button'); await h1(p, 'Keep these codes safe'); await p.screenshot({ path: 'tests/shots/4-codes.png' });
  const codes = (await p.locator('.codes li').allInnerTexts()).map((x) => x.trim()); ok('ten different recovery codes', new Set(codes).size === 10 && codes.every((c) => /^([A-Z2-9]{4}-){3}[A-Z2-9]{4}$/.test(c)));
  { const [, x] = await a.call('home'); ok('codes that were not confirmed are reported', x.seen === false && x.codes === 10); } await p.click('#go'); await h1(p, 'Your calendar'); ok('and no longer after that', (await a.call('home'))[1].seen === true && !(await p.innerText('main')).includes('Save your recovery codes')); await p.screenshot({ path: 'tests/shots/5-home.png', fullPage: true }); ok('signed in after the setup', (await a.call('home'))[0] === 200);
  const stored = JSON.stringify([sql('SELECT * FROM owner'), sql('SELECT * FROM recovery'), sql('SELECT * FROM sessions')]); const cookie = (await a.c.cookies())[0];
  ok('the database holds no readable secret', !stored.includes(secret) && !codes.some((c) => stored.includes(c.replaceAll('-', ''))) && !stored.includes(cookie.value));
  ok('the cookie is closed to scripts and other sites', cookie.name === '__Host-bayacast' && cookie.httpOnly && cookie.secure && cookie.sameSite === 'Lax');
  const b = await phone(); await b.p.goto(U); await h1(b.p, 'Welcome back');
  ok('nobody can take over a BayaCast that has an owner', (await b.call('auth/setup', { code: SETUP }))[0] === 409);
  ok('other sites cannot send changes', (await fetch(U + '/api/auth/others', { method: 'POST', headers: { origin: 'https://evil.example', cookie: `${cookie.name}=${cookie.value}` }, body: '{}' })).status === 403);
  await b.p.click('#go'); await b.p.waitForSelector('#msg:not(:empty)'); ok('a device without the passkey stays out', (await b.call('home'))[0] === 401);
  { const n = () => JSON.stringify(sql('SELECT (SELECT COUNT(*) FROM sessions) AS s, (SELECT COUNT(*) FROM misses) AS m, (SELECT COUNT(*) FROM used) AS u')); const was = n(), H = { origin: U, 'cf-connecting-ip': '203.0.113.9' };
    for (let i = 0; i < 12; i++) { await fetch(U + '/api/auth/login', { method: 'POST', headers: H, body: '{}' }); await fetch(U + '/api/auth/lost', { method: 'POST', headers: H, body: '{"code":"guess-guess-guess","recovery":"x"}' }); }
    ok('strangers write nothing into the database', n() === was, n()); }
  await p.click('#out'); await h1(p, 'Welcome back'); ok('sign out ends the session', (await a.call('home'))[0] === 401 && (await fetch(U + '/api/home', { headers: { cookie: `${cookie.name}=${cookie.value}` } })).status === 401); await p.screenshot({ path: 'tests/shots/6-login.png' });
  await p.click('#go'); await h1(p, 'One more step'); ok('a passkey alone is not enough', (await a.call('home'))[0] === 401 && (await a.call('auth/codes', {}))[0] === 401);
  ok('a code works only once', (await a.call('auth/login/code', { code: first }))[0] === 400);
  await p.fill('#code', await next(secret)); await p.click('#f button'); await h1(p, 'Your calendar'); ok('sign in with passkey and code', true);
  // Risky steps ask again after 10 minutes.
  await s.stop(); sql('UPDATE sessions SET proved_at = 0'); s = await serve([`MASTER_KEY:${MASTER}`, `SETUP_CODE:${SETUP}`, NETS]);
  await p.click('[data-go=safety]'); await h1(p, 'Your front door'); await p.click('#codes'); await h1(p, 'Is it you?'); ok('risky steps need a fresh code', (await a.call('auth/passkey/remove', { id: 'x' }))[1].error === 'fresh');
  await p.fill('#code', await next(secret)); await p.click('#f button'); await h1(p, 'Keep these codes safe'); const codes2 = (await p.locator('.codes li').allInnerTexts()).map((x) => x.trim()); await p.click('#go'); await h1(p, 'Your calendar');
  ok('the only passkey cannot be removed', (await a.call('auth/passkey/remove', { id: (await a.call('home'))[1].passkeys[0].id }))[0] === 409);
  // The phone is lost: setup code and one recovery code, new passkey, second recovery code.
  await b.p.goto(U); await h1(b.p, 'Welcome back'); await b.p.click('#lost'); await b.p.fill('#code', SETUP); await b.p.fill('#rec', codes[0]); await b.p.click('#f button'); await b.p.waitForSelector('#msg:has-text("recovery code is not right")'); ok('old recovery codes stop when new ones are made', true);
  await b.p.fill('#rec', codes2[0].toLowerCase()); await b.p.click('#f button'); await h1(b.p, 'A new passkey'); ok('a recovery code alone opens nothing', (await b.call('home'))[0] === 401);
  await b.p.click('#go'); await h1(b.p, 'One more step'); ok('each recovery code works once', (await b.call('auth/login/code', { code: codes2[0] }))[0] === 400);
  await b.p.fill('#code', codes2[1]); await b.p.click('#f button'); await h1(b.p, 'Your calendar'); ok('back in after a lost phone', (await b.call('home'))[1].codes === 8 && (await b.call('home'))[1].passkeys.length === 2);
  await b.p.click('[data-go=safety]'); await h1(b.p, 'Your front door'); await b.p.click('#others'); await b.p.waitForSelector('#msg.ok'); ok('all other devices can be signed out', (await a.call('home'))[0] === 401 && (await b.call('home'))[0] === 200);
  await b.p.locator('[data-id]').first().click(); await b.p.waitForSelector('#msg:has-text("removed")'); await a.p.goto(U); await h1(a.p, 'Welcome back'); await a.p.click('#go'); await a.p.waitForSelector('#msg:has-text("does not belong")'); ok('a removed passkey no longer works', true);
  // ---------- First posts ----------
  {
    const tick = () => fetch(U + '/__scheduled?cron=*+*+*+*+*'), until = async (f, ms = 15000) => { const e = Date.now() + ms; while (Date.now() < e) { const v = await f(); if (v) return v; await new Promise((r) => setTimeout(r, 200)); } return null; };
    const all = async () => (await b.call('posts'))[1], bp = b.p, state = async (id) => (await all()).sends.filter((x) => x.post_id === id);
    await bp.click('[data-go=accounts]'); await h1(bp, 'Your accounts'); await bp.screenshot({ path: 'tests/shots/7-accounts.png', fullPage: true });
    ok('a normal password is not taken', (await b.call('accounts/bluesky', { handle: 'bird.bsky.social', password: 'my real password' }))[1].error.includes('not an app password'));
    ok('a wrong app password is refused', (await b.call('accounts/bluesky', { handle: 'bird.bsky.social', password: 'aaaa-bbbb-cccc-dddd' }))[0] === 400);
    await bp.fill('#handle', '@Bird.bsky.social'); await bp.fill('#pass', PASS); await bp.click('#bs button'); await bp.waitForSelector('#msg:has-text("Bluesky is connected")');
    ok('only real server names are asked', (await Promise.all(['localhost', '127.0.0.1', 'http://10.0.0.1/', 'a b.com', '[::1]', 'x.com:8080'].map((x) => b.call('accounts/mastodon', { server: x })))).every((x) => x[0] === 400));
    await bp.fill('#server', 'https://nest.example/'); await bp.click('#ma button'); await bp.waitForSelector('#msg:has-text("Mastodon is connected")'); let d = await all();
    ok('both networks are connected', d.accounts.length === 2 && d.accounts.find((x) => x.network === 'mastodon').most === 600 && d.accounts.find((x) => x.network === 'mastodon').name === 'bird@nest.example');
    ok('a way back from Mastodon that nobody asked for is refused', await (async () => { const c = (await b.c.cookies()).find((y) => y.name === '__Host-bayacast'), r = await fetch(U + '/api/accounts/mastodon/done?code=x&state=y', { redirect: 'manual', headers: { cookie: `${c.name}=${c.value}` } }); return r.status === 303 && r.headers.get('location').endsWith('/#not-connected') && (await all()).accounts.length === 2; })());
    ok('keys are locked in the database', !JSON.stringify(sql('SELECT * FROM accounts')).match(new RegExp(`${PASS}|toot-token|csecret`)));
    const [A, M] = ['bluesky', 'mastodon'].map((x) => d.accounts.find((y) => y.network === x).id);
    const make = async (text, more = {}, now_ = false) => { const [, x] = await b.call('posts/save', { text, versions: {}, accounts: [A, M], media: [], at: Date.now() + 600_000, ...more }); const r = await b.call('posts/plan', { id: x.id, rev: x.rev, now: now_ }); return { id: x.id, r }; };
    const due = (id) => sql(`UPDATE sends SET next_at = ${Date.now() - 1000}, at = CASE WHEN tries = 0 THEN ${Date.now() - 1000} ELSE at END WHERE post_id = '${id}' AND state = 'waiting'`);
    // Write on the phone, with a picture and an own text for one network.
    await bp.click('[data-go=write]'); await h1(bp, 'Write a post'); await bp.fill('#text', 'Hello from the nest 🐦 https://bayaflock.com/a_(b). With @friend.bsky.social and #birds');
    const png = await bp.evaluate(() => { const c = document.createElement('canvas'); c.width = 3000; c.height = 1500; const x = c.getContext('2d'); for (let i = 0; i < 4000; i++) { x.fillStyle = `hsl(${i * 7} 80% 50%)`; x.fillRect((i * 137) % 3000, (i * 59) % 1500, 90, 60); } return c.toDataURL('image/png').split(',')[1]; });
    await bp.setInputFiles('#pics', { name: 'big.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') }); await bp.waitForSelector('[data-alt]'); await bp.fill('[data-alt]', 'Many colours'); await bp.locator(`[data-ver="${M}"]`).click(); await bp.fill(`[data-own="${M}"]`, 'Only for Mastodon'); await bp.fill('#at', '2099-01-01T10:00');
    await bp.waitForSelector('#saved:has-text("Saved")'); await bp.screenshot({ path: 'tests/shots/8-write.png', fullPage: true });
    { const [x] = sql('SELECT size, width, height FROM media'); ok('a large picture is made smaller on the phone', x.size < 1_000_000 && x.width === 2000 && x.height === 1000, x); }
    const pick = await bp.evaluate(() => { const t = new Date(Date.now() + 26 * 3600_000), p = (n) => String(n).padStart(2, '0'); return `${t.getFullYear()}-${p(t.getMonth() + 1)}-${p(t.getDate())}T10:00`; }); await bp.fill('#at', pick); await bp.click('#plan'); await h1(bp, 'Your calendar'); await bp.waitForSelector('#msg:has-text("Planned for")'); await bp.screenshot({ path: 'tests/shots/9-calendar.png', fullPage: true });
    d = await all(); const one = d.posts.find((x) => x.planned); ok('the planned time is the time of the phone', one.at === await bp.evaluate((x) => new Date(x).getTime(), pick));
    await tick(); await tick(); ok('nothing goes out before its time', net.posts.size === 0 && net.toots.length === 0);
    due(one.id); net.slow = 1200; await Promise.all([tick(), tick(), tick()]); await until(async () => (await state(one.id)).every((x) => x.state === 'done')); net.slow = 0; await tick();
    ok('a planned post goes out on time, once only', net.posts.size === 1 && net.toots.length === 1, [net.posts.size, net.toots.length]);
    { const x = [...net.posts.values()][0], by = Buffer.from(x.text), part = (f) => by.subarray(f.index.byteStart, f.index.byteEnd).toString(); ok('links, names and tags work on Bluesky', x.facets.map(part).join(' ') === 'https://bayaflock.com/a_(b) @friend.bsky.social #birds' && x.facets[1].features[0].did === 'did:plc:friend', JSON.stringify(x.facets));
      ok('the picture goes with its description', x.embed.images[0].alt === 'Many colours' && x.embed.images[0].aspectRatio.width === 2000 && net.toots[0].media.length === 1 && net.media[0].includes('Many colours')); ok('each network gets its own text', net.toots[0].text === 'Only for Mastodon'); }
    // Post now.
    { const x = await make('Right now', {}, true); await until(async () => (await state(x.id)).every((y) => y.state === 'done')); ok('post now works without waiting', net.posts.size === 2 && net.toots.length === 2); }
    // The line breaks after the network took the post.
    { net.trouble = { bluesky: ['lost'], mastodon: ['lost'] }; const x = await make('Lost answer'); due(x.id); await tick(); let y = await state(x.id); ok('a lost answer is tried again later', y.every((z) => z.state === 'waiting' && z.tries === 1), y); due(x.id); await tick(); y = await state(x.id); ok('and still posts only once', y.every((z) => z.state === 'done') && net.posts.size === 3 && net.toots.length === 3, [y, net.posts.size, net.toots.length]); }
    // BayaCast itself stops in the middle.
    { const x = await make('Stopped in the middle'); due(x.id); await tick(); const was = [net.posts.size, net.toots.length]; sql(`UPDATE sends SET state = 'sending', lease = 'x', lease_until = 1, done_at = NULL WHERE post_id = '${x.id}'`); await tick(); ok('a stop in the middle makes no second post', (await state(x.id)).every((y) => y.state === 'done') && was[0] === net.posts.size && was[1] === net.toots.length);
      sql(`UPDATE sends SET state = 'sending', lease = 'x', lease_until = 1, first_at = first_at - 7200000 WHERE post_id = '${x.id}'`); await tick(); const y = await state(x.id); ok('after too long, Mastodon waits for the owner', y.find((z) => z.network === 'mastodon').state === 'unsure' && y.find((z) => z.network === 'bluesky').state === 'done' && was[1] === net.toots.length, y);
      ok('an unsure post is not sent without looking', (await b.call('sends/again', { id: y.find((z) => z.network === 'mastodon').id }))[0] === 409); await bp.click('[data-go=calendar]'); await bp.waitForSelector('[data-leave]'); await bp.screenshot({ path: 'tests/shots/10-help.png', fullPage: true }); await bp.click('[data-leave]'); await bp.waitForSelector('[data-leave]', { state: 'detached' }); }
    { const x = await make('Killed'); sql(`UPDATE sends SET state = 'sending', lease = 'x', lease_until = 1, tries = 5 WHERE post_id = '${x.id}'`); const n = [net.posts.size, net.toots.length]; await tick(); ok('a post that is stopped again and again asks the owner', (await state(x.id)).map((y) => y.state).sort().join() === 'failed,unsure' && n[0] === net.posts.size && n[1] === net.toots.length); await b.call('posts/remove', { id: x.id }); }
    { const x = await make('Part one'); sql(`UPDATE sends SET next_at = 1, at = ${Date.now()} WHERE post_id = '${x.id}' AND network = 'bluesky'`); await tick(); ok('hiding a post cannot drop a part that is still to go out', (await b.call('posts/remove', { id: x.id }))[0] === 409 && (await state(x.id)).length === 2); due(x.id); await tick(); }
    // One network fails, the other does not.
    { net.trouble = { mastodon: [422] }; const n = net.posts.size, x = await make('Half'); due(x.id); await tick(); let y = await state(x.id); const f = y.find((z) => z.network === 'mastodon'); ok('one network can fail alone, with a reason', f.state === 'failed' && f.error.includes('Test trouble') && net.posts.size === n + 1, y); await bp.click('[data-go=calendar]'); await bp.click(`[data-again="${f.id}"]`); await until(async () => (await state(x.id)).every((z) => z.state === 'done')); ok('try again sends only the missing one', net.posts.size === n + 1 && net.toots.at(-1).text === 'Half'); }
    { net.trouble = { bluesky: [503, 503, 503, 503, 503], mastodon: [401] }; const x = await make('Down'); for (let i = 0; i < 5; i++) { due(x.id); await tick(); } const y = await state(x.id); ok('it gives up after five tries and says so', y.every((z) => z.state === 'failed') && y.find((z) => z.network === 'bluesky').tries === 5, y); ok('an account that no longer works is shown', (await all()).accounts.find((z) => z.id === M).broken === 1 && (await b.call('posts/save', { text: 'x', accounts: [M], at: Date.now() + 1e6 }).then(([, z]) => b.call('posts/plan', { id: z.id, rev: 1 })))[0] === 409); sql('UPDATE accounts SET broken = 0'); net.trouble = {}; }
    // Changes and wrong input.
    { const x = await make('Change me'); ok('a planned post can be taken back', (await b.call('posts/back', { id: x.id }))[0] === 200 && (await state(x.id)).length === 0); const [, s2] = await b.call('posts/save', { id: x.id, rev: 3, text: 'Changed', accounts: [A], at: Date.now() + 600_000 }); ok('an old copy cannot overwrite a newer one', s2.rev === 4 && (await b.call('posts/save', { id: x.id, rev: 3, text: 'Old' }))[0] === 409);
      ok('planning twice makes one post', (await Promise.all([b.call('posts/plan', { id: x.id, rev: 4 }), b.call('posts/plan', { id: x.id, rev: 4 })])).filter((y) => y[0] === 200).length === 1 && (await state(x.id)).length === 1); ok('an account with planned posts stays', (await b.call('accounts/remove', { id: A }))[0] === 409); const n = net.posts.size; await b.call('posts/remove', { id: x.id }); await tick(); ok('a deleted post does not go out', net.posts.size === n && (await state(x.id)).length === 0); }
    { const x = await make('Late'); sql(`UPDATE sends SET at = at - 86400000, next_at = at - 86400000 WHERE post_id = '${x.id}'`); const n = net.posts.size; await tick(); ok('a post that is hours late waits for the owner', net.posts.size === n && (await state(x.id)).every((y) => y.state === 'failed')); }
    ok('too long is refused before the time comes', (await make('x'.repeat(301))).r[1].error.includes('1 characters too long')); ok('emoji count as one', (await make('👨‍👩‍👧'.repeat(300), { accounts: [A] })).r[0] === 400 && (await make('👍🏽'.repeat(300), { accounts: [A] })).r[0] === 200); ok('a time in the past is refused', (await make('x', { at: Date.now() - 600_000 })).r[0] === 400); ok('an empty post is refused', (await make('')).r[0] === 400);
    ok('only pictures are taken', (await bp.evaluate(async () => (await fetch('/api/media?w=5&h=5', { method: 'POST', body: '<svg onload=alert(1)>' })).status)) === 400);
    ok('strangers see nothing', (await Promise.all(['posts', 'media/' + sql('SELECT id FROM media')[0].id].map((x) => fetch(U + '/api/' + x)))).every((r) => r.status === 401));
    { sql(`UPDATE media SET made_at = 1`); const left = sql('SELECT COUNT(*) AS n FROM media')[0].n; sql("INSERT INTO media VALUES ('unusedunused1234', 'image/png', 1, 1, 1, 1)"); await fetch(U + '/__scheduled?cron=23+3+*+*+*'); const rest = sql('SELECT id FROM media'); ok('pictures in use are kept, others go', left === 1 && rest.length === 1 && rest[0].id !== 'unusedunused1234', rest); }
    { d = await all(); for (const y of d.sends.filter((z) => z.account_id === M && z.state === 'waiting')) await b.call('posts/remove', { id: y.post_id }); ok('removing an account ends its access', (await b.call('accounts/remove', { id: M }))[0] === 200 && await until(() => net.revoked === 1)); }
    { await bp.click('[data-go=write]'); await h1(bp, 'Write a post'); await bp.fill('#text', 'Two places'); await bp.waitForSelector('#saved:has-text("Saved")'); const p1 = (await all()).posts.find((y) => y.text === 'Two places'); await b.call('posts/save', { id: p1.id, rev: p1.rev, text: 'From the other phone', accounts: [A] }); await bp.fill('#text', 'My longer text'); await bp.waitForSelector('#msg:has-text("new draft")'); const t = (await all()).posts.map((y) => y.text); ok('two places at once lose no text', t.includes('From the other phone') && t.includes('My longer text'), t); await bp.fill('#text', ''); await bp.click('#later'); await h1(bp, 'Your calendar'); }
    { await bp.click('[data-go=write]'); await h1(bp, 'Write a post'); await bp.route('**/api/media?*', async (y) => { await new Promise((z) => setTimeout(z, 1500)); await y.continue(); }); await bp.fill('#text', 'With a slow picture'); await bp.setInputFiles('#pics', { name: 'big.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') }); await bp.click('#nowb'); await h1(bp, 'Your calendar'); const y = await until(() => [...net.posts.values()].find((z) => z.text === 'With a slow picture')); ok('post now waits for a picture that is still on its way', y?.embed?.images.length === 1); await bp.unroute('**/api/media?*'); }
    await bp.click('[data-go=write]'); await h1(bp, 'Write a post'); await bp.fill('#text', '<img src=x onerror=alert(1)>'); await bp.waitForSelector('#saved:has-text("Saved")'); await bp.reload(); await h1(bp, 'Your calendar'); ok('a draft survives a closed page, and text is only text', (await bp.innerText('main')).includes('<img src=x onerror')); await bp.click('[data-go=safety]'); await h1(bp, 'Your front door');
  }
  await b.p.click('#app'); await h1(b.p, 'The second step'); const secret2 = (await b.p.innerText('#k')).trim(); await b.p.fill('#code', await next(secret2)); await b.p.click('#f button'); await b.p.waitForSelector('#msg:has-text("counts now")'); ok('a new authenticator app replaces the old one', (await b.call('auth/login/code', { code: totp(secret, 1) }))[0] === 400);
  { const many = await Promise.all(Array.from({ length: 14 }, () => b.call('auth/login/code', { code: 'YYYY' }))); ok('many guesses at once are stopped too', many.filter((x) => x[0] === 400).length <= 10 && many.some((x) => x[0] === 429)); }
  let wrong; for (let i = 0; i < 11; i++) wrong = (await b.call('auth/login/code', { code: 'ZZZZ' }))[0]; ok('guessing codes is stopped', wrong === 429, wrong);
  await b.p.setViewportSize({ width: 320, height: 640 }); ok('nothing is wider than a small phone', await b.p.evaluate('document.documentElement.scrollWidth') === 320);
  ok('hourly traffic from strangers is limited', (await Promise.all(Array.from({ length: 45 }, () => fetch(U + '/api/auth/login', { method: 'POST', headers: { origin: U }, body: '{}' })))).some((r) => r.status === 429));
  await fetch(U + '/__scheduled'); ok('no page errors', !a.errors.length && !b.errors.length, [...a.errors, ...b.errors]);
  ok('no secret in the log', ![secret, secret2, SETUP, PASS, 'toot-token', ...codes, ...codes2].some((x) => s.log().includes(x)));
} catch (e) { console.error(e); bad++; } finally { await browser.close(); await s?.stop(); net.stop(); }
console.log(bad ? `${bad} checks failed` : 'all checks passed'); process.exit(bad ? 1 : 0);
