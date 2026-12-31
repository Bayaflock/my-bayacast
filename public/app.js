'use strict';
const $ = (i) => document.getElementById(i), main = $('main'), WA = window.SimpleWebAuthnBrowser;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
let timer;
const say = (text, ok) => { clearTimeout(timer); $('msg').textContent = text; $('msg').className = ok ? 'ok' : ''; if (text) timer = setTimeout(() => { $('msg').textContent = ''; }, 7000); };
async function api(path, data) {
  let r;
  try { r = await fetch('/api/' + path, data ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data), keepalive: path === 'posts/save' } : {}); } catch { throw new Error('No connection. Check your internet and try again.'); }
  const v = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(v.error || 'Something went wrong. Please try again.'), { status: r.status });
  return v;
}
/** Runs one step: the button rests while it works, and a problem is shown in plain words. */
const run = (el, job) => async (e) => {
  e?.preventDefault(); const b = el.matches('form') ? el.querySelector('button') : el; if (b.disabled) return; b.disabled = true; say('');
  try { await job(); } catch (x) {
    if (x.message === 'fresh') { askCode(() => job()); return; }
    if (x.name === 'NotAllowedError' || x.name === 'AbortError') say('The passkey was not used. Tap again when you are ready.');
    else if (x.name === 'InvalidStateError') say('This device already has a passkey for BayaCast.');
    else { say(x.message); if (x.status === 401) start(); }
  } finally { b.disabled = false; }
};
const on = (i, job) => { const el = $(i); el[el.matches('form') ? 'onsubmit' : 'onclick'] = run(el, job); };
const show = (html) => { main.innerHTML = html; $('out').hidden = !signedIn; $('nav').hidden = true; scrollTo(0, 0); (main.querySelector('form.box input') ?? main).focus({ preventScroll: true }); };
const bar = (n) => `<ol class="steps" aria-label="Step ${n} of 4">${[1, 2, 3, 4].map((i) => `<li class="${i <= n ? 'on' : ''}"></li>`).join('')}</ol>`;
const six = '<label>6-digit code<input id="code" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required></label>';
const any = '<label>Code<input id="code" autocomplete="one-time-code" autocapitalize="characters" maxlength="24" required></label>';
let signedIn = false; clearTimeout(watch);

async function passkey() {
  const options = await api('auth/passkey/new', {});
  await api('auth/passkey/save', { response: await WA.startRegistration({ optionsJSON: options }) });
}
function welcome() {
  show(`${bar(1)}<h1>Make this BayaCast yours</h1><p>It runs in your own Cloudflare account. Type the setup code that you chose there.</p><form class="box" id="f"><label>Setup code<input id="code" type="password" autocomplete="off" required></label><button>Go on</button></form>`);
  on('f', async () => { await api('auth/setup', { code: $('code').value }); key(); });
}
function key() {
  show(`${bar(2)}<h1>Your passkey</h1><p>You sign in with your finger, your face or the screen lock of this device. There is no password that somebody could steal.</p><div class="box"><button type="button" id="go">Make a passkey</button></div>`);
  if (!WA.browserSupportsWebAuthn()) say('This browser has no passkeys. Open this page in Chrome or Safari.');
  on('go', async () => { await passkey(); await authenticator(); });
}
async function authenticator(again) {
  const a = await api('auth/app/new', { again: !!again });
  show(`${again ? '' : bar(3)}<h1>The second step</h1><p>An authenticator app on your phone shows a new code every 30 seconds. Google Authenticator, Microsoft Authenticator and most password managers work.</p><div class="box"><a class="btn plain" href="${esc(a.link)}">Open my authenticator app</a><p>If nothing opens, add an account in the app by hand, choose "time based" and paste this key:</p><p class="key" id="k">${esc(a.secret)}</p><button type="button" class="plain" id="copy">Copy the key</button></div><form class="box" id="f">${six}<button>${again ? 'Use this app from now on' : 'Go on'}</button></form>`);
  on('copy', async () => { await navigator.clipboard.writeText(a.secret); say('Copied.', true); });
  on('f', async () => { const r = await api('auth/app/save', { code: $('code').value }); if (again) { await safety(); say('The new authenticator app counts now.', true); } else { signedIn = true; codes(r.codes, true); } });
}
function codes(list, first) {
  show(`${first ? bar(4) : ''}<h1>Keep these codes safe</h1><p>If you lose your phone, these codes let you in. Each one works once. They are shown only now.</p><div class="box"><ol class="key codes">${list.map((c) => `<li>${esc(c)}</li>`).join('')}</ol><button type="button" class="plain" id="copy">Copy all</button><button type="button" id="go">I have saved them</button></div><p class="small box">A password manager is a good place. Keep your setup code there too.</p>`);
  on('copy', async () => { await navigator.clipboard.writeText('BayaCast recovery codes for ' + location.host + '\n' + list.join('\n')); say('Copied. Now paste them in a safe place.', true); });
  on('go', async () => { await api('auth/codes/seen', {}); await home(); });
}
function login() {
  show(`<h1>Welcome back</h1><p>Two short steps: your passkey, then a code.</p><div class="box"><button type="button" id="go">Sign in with my passkey</button><button type="button" class="plain" id="lost">I lost my passkey</button></div>`);
  on('go', async () => { const options = await api('auth/login', {}); await api('auth/login/passkey', { response: await WA.startAuthentication({ optionsJSON: options }) }); second(); });
  $('lost').onclick = lost;
}
function second() {
  show(`<h1>One more step</h1><p>Type the code from your authenticator app. One of your recovery codes works too.</p><form class="box" id="f">${any}<button>Sign in</button></form>`);
  on('f', async () => { await api('auth/login/code', { code: $('code').value }); await home(); });
}
function lost() {
  show(`<h1>Get back in</h1><p>You need your setup code and one recovery code. After the new passkey you are asked for a code from your app, or for a second recovery code.</p><form class="box" id="f"><label>Setup code<input id="code" type="password" autocomplete="off" required></label><label>Recovery code<input id="rec" autocapitalize="characters" autocomplete="off" required></label><button>Go on</button></form><p class="small box">You can read and change SETUP_CODE only at Cloudflare: Workers, bayacast, Settings, Variables and Secrets. Cloudflare does not show the old one, but you can type a new one there.</p><button type="button" class="plain" id="back">Back</button>`);
  $('back').onclick = login;
  on('f', async () => { await api('auth/lost', { code: $('code').value, recovery: $('rec').value }); fresh(); });
}
function fresh() {
  show(`<h1>A new passkey</h1><p>Make one on this device. Remove the old one afterwards.</p><div class="box"><button type="button" id="go">Make a passkey</button></div>`);
  on('go', async () => { await passkey(); second(); });
}
/** Risky steps ask for a code again. */
function askCode(next) {
  show(`<h1>Is it you?</h1><p>This step needs a fresh code from your authenticator app, or a recovery code. If you just used one, wait for the next.</p><form class="box" id="f">${any}<button>Go on</button></form><button type="button" class="plain" id="back">Back</button>`);
  $('back').onclick = () => home();
  on('f', async () => { await api('auth/login/code', { code: $('code').value }); await home(); await next(); });
}
const day = (t) => new Date(t).toLocaleDateString(undefined, { day: 'numeric', month: 'long', year: 'numeric' });
let safe = { seen: true };
/** The page after signing in: the calendar, or an answer after the way back from Mastodon. */
async function home() {
  safe = await api('home'); signedIn = true; const from = location.hash; if (from) history.replaceState(null, '', location.pathname);
  if (from === '#connected' || from === '#not-connected') { await accounts(); if (from === '#connected') say('Mastodon is connected.', true); else say('Mastodon was not connected. Please try again.'); return; }
  await calendar();
}
async function safety() {
  const h = await api('home'); signedIn = true; safe = h;
  show(`<h1>Your front door</h1><p>Only you come in here: with a passkey and a code.</p>${h.seen ? '' : '\n<p class="box"><b>Your recovery codes are not saved yet.</b> Make new ones below and keep them safe. Without them, a lost phone can lock you out.</p>'}
<section class="box"><h2>Your passkeys</h2><ul class="rows">${h.passkeys.map((p) => `<li><div>${esc(p.label)}<span>Made on ${day(p.made_at)}</span></div>${h.passkeys.length > 1 ? `<button type="button" class="plain" data-id="${esc(p.id)}">Remove</button>` : ''}</li>`).join('')}</ul><button type="button" class="plain" id="add">Add a passkey on this device</button></section>
<section class="box"><h2>Signed in now</h2><ul class="rows">${h.devices.map((d) => `<li><div>${esc(d.device)}${d.here ? ', this one' : ''}<span>Since ${day(d.made_at)}</span></div></li>`).join('')}</ul>${h.devices.length > 1 ? '<button type="button" class="plain" id="others">Sign out all others</button>' : ''}</section>
<section class="box"><h2>Second step</h2><p>${h.codes} of 10 recovery codes left.</p><div class="two"><button type="button" class="plain" id="codes">New recovery codes</button><button type="button" class="plain" id="app">New authenticator app</button></div></section>`);
  nav('safety');
  on('add', async () => { await passkey(); await safety(); say('The passkey is saved.', true); });
  main.querySelectorAll('[data-id]').forEach((b) => { const id = b.dataset.id; b.onclick = run(b, async () => { await api('auth/passkey/remove', { id }); await safety(); say('The passkey is removed.', true); }); });
  if ($('others')) on('others', async () => { await api('auth/others', {}); await safety(); say('All others are signed out.', true); });
  on('codes', async () => { codes((await api('auth/codes', {})).codes); });
  on('app', () => authenticator(true));
}
document.querySelectorAll('#nav button').forEach((b) => { b.onclick = run(b, async () => { if (draft?.dirty) await save(); await ({ calendar: () => calendar(), write: () => write(), accounts, safety })[b.dataset.go](); }); });
$('out').onclick = async () => { try { if (draft?.dirty) await save(); draft = null; await api('auth/out', {}); } catch (x) { say(x.message); return; } start(); };
async function start() {
  signedIn = false;
  let s; try { s = await api('auth/state'); } catch (x) { show('<h1>BayaCast does not answer</h1><div class="box"><button type="button" id="go">Try again</button></div>'); on('go', start); say(x.message); return; }
  if (s.missing.length) return show(`<h1>Almost there</h1><div class="box"><p>${s.missing.map(esc).join(' and ')} ${s.missing.length > 1 ? 'are' : 'is'} missing or too short.</p><p>Open Cloudflare, then Workers, bayacast, Settings, Variables and Secrets. MASTER_KEY needs 40 or more characters, SETUP_CODE 12 or more. Choose the type "Secret".</p><button type="button" id="go">I have done it</button></div>`), on('go', start);
  if (s.stage === 'full') return home().catch((x) => say(x.message));
  if (s.stage === 'half') return second();
  if (s.stage === 'lost') return fresh();
  if (!s.owned) return s.stage === 'setup' ? (s.has ? authenticator().catch(() => welcome()) : key()) : welcome();
  login();
}
start();
