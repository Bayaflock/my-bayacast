// End-to-end test: a real local Worker and database, and a phone-sized browser with a virtual passkey.
import { spawn, execFileSync } from 'node:child_process';
import { createHmac } from 'node:crypto';
import { existsSync, mkdirSync, rmSync } from 'node:fs';
import { chromium } from 'playwright-core';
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
const h1 = (p, t) => p.waitForSelector(`h1:has-text("${t}")`, { timeout: 15000 });
let s;
try {
  s = await serve(['MASTER_KEY:short', 'SETUP_CODE:short']);
  { const a = await phone(); await a.p.goto(U); await h1(a.p, 'Almost there'); ok('weak keys are refused with a clear message', (await a.p.innerText('main')).includes('MASTER_KEY and SETUP_CODE')); await a.c.close(); }
  await s.stop(); s = await serve([`MASTER_KEY:${MASTER}`, `SETUP_CODE:${SETUP}`]);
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
  { const [, x] = await a.call('home'); ok('codes that were not confirmed are reported', x.seen === false && x.codes === 10); } await p.click('#go'); await h1(p, 'The nest is ready'); ok('and no longer after that', (await a.call('home'))[1].seen === true && !(await p.innerText('main')).includes('not saved yet')); await p.screenshot({ path: 'tests/shots/5-home.png', fullPage: true }); ok('signed in after the setup', (await a.call('home'))[0] === 200);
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
  await p.fill('#code', await next(secret)); await p.click('#f button'); await h1(p, 'The nest is ready'); ok('sign in with passkey and code', true);
  // Risky steps ask again after 10 minutes.
  await s.stop(); sql('UPDATE sessions SET proved_at = 0'); s = await serve([`MASTER_KEY:${MASTER}`, `SETUP_CODE:${SETUP}`]);
  await p.click('#codes'); await h1(p, 'Is it you?'); ok('risky steps need a fresh code', (await a.call('auth/passkey/remove', { id: 'x' }))[1].error === 'fresh');
  await p.fill('#code', await next(secret)); await p.click('#f button'); await h1(p, 'Keep these codes safe'); const codes2 = (await p.locator('.codes li').allInnerTexts()).map((x) => x.trim()); await p.click('#go'); await h1(p, 'The nest is ready');
  ok('the only passkey cannot be removed', (await a.call('auth/passkey/remove', { id: (await a.call('home'))[1].passkeys[0].id }))[0] === 409);
  // The phone is lost: setup code and one recovery code, new passkey, second recovery code.
  await b.p.goto(U); await h1(b.p, 'Welcome back'); await b.p.click('#lost'); await b.p.fill('#code', SETUP); await b.p.fill('#rec', codes[0]); await b.p.click('#f button'); await b.p.waitForSelector('#msg:has-text("recovery code is not right")'); ok('old recovery codes stop when new ones are made', true);
  await b.p.fill('#rec', codes2[0].toLowerCase()); await b.p.click('#f button'); await h1(b.p, 'A new passkey'); ok('a recovery code alone opens nothing', (await b.call('home'))[0] === 401);
  await b.p.click('#go'); await h1(b.p, 'One more step'); ok('each recovery code works once', (await b.call('auth/login/code', { code: codes2[0] }))[0] === 400);
  await b.p.fill('#code', codes2[1]); await b.p.click('#f button'); await h1(b.p, 'The nest is ready'); ok('back in after a lost phone', (await b.call('home'))[1].codes === 8 && (await b.call('home'))[1].passkeys.length === 2);
  await b.p.click('#others'); await b.p.waitForSelector('#msg.ok'); ok('all other devices can be signed out', (await a.call('home'))[0] === 401 && (await b.call('home'))[0] === 200);
  await b.p.locator('[data-id]').first().click(); await b.p.waitForSelector('#msg:has-text("removed")'); await a.p.goto(U); await h1(a.p, 'Welcome back'); await a.p.click('#go'); await a.p.waitForSelector('#msg:has-text("does not belong")'); ok('a removed passkey no longer works', true);
  await b.p.click('#app'); await h1(b.p, 'The second step'); const secret2 = (await b.p.innerText('#k')).trim(); await b.p.fill('#code', await next(secret2)); await b.p.click('#f button'); await b.p.waitForSelector('#msg:has-text("counts now")'); ok('a new authenticator app replaces the old one', (await b.call('auth/login/code', { code: totp(secret, 1) }))[0] === 400);
  { const many = await Promise.all(Array.from({ length: 14 }, () => b.call('auth/login/code', { code: 'YYYY' }))); ok('many guesses at once are stopped too', many.filter((x) => x[0] === 400).length <= 10 && many.some((x) => x[0] === 429)); }
  let wrong; for (let i = 0; i < 11; i++) wrong = (await b.call('auth/login/code', { code: 'ZZZZ' }))[0]; ok('guessing codes is stopped', wrong === 429, wrong);
  await b.p.setViewportSize({ width: 320, height: 640 }); ok('nothing is wider than a small phone', await b.p.evaluate('document.documentElement.scrollWidth') === 320);
  ok('hourly traffic from strangers is limited', (await Promise.all(Array.from({ length: 45 }, () => fetch(U + '/api/auth/login', { method: 'POST', headers: { origin: U }, body: '{}' })))).some((r) => r.status === 429));
  await fetch(U + '/__scheduled'); ok('no page errors', !a.errors.length && !b.errors.length, [...a.errors, ...b.errors]);
  ok('no secret in the log', ![secret, secret2, SETUP, ...codes, ...codes2].some((x) => s.log().includes(x)));
} catch (e) { console.error(e); bad++; } finally { await browser.close(); await s?.stop(); }
console.log(bad ? `${bad} checks failed` : 'all checks passed'); process.exit(bad ? 1 : 0);
