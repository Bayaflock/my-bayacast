'use strict';
/* Writing, planning and accounts. The helpers ($, api, run, show ...) are in app.js. */
const NET = { bluesky: 'Bluesky', mastodon: 'Mastodon' };
let data = { accounts: [], posts: [], sends: [], media: [] }, month = null, chosen = null, draft = null, watch, saving = Promise.resolve(), saveTimer;
const load = async () => { data = await api('posts'); return data; };
const pad = (n) => String(n).padStart(2, '0');
const dayKey = (t) => { const d = new Date(t); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const clock = (t) => new Date(t).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const when = (t) => new Date(t).toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
const each = (sel, job) => main.querySelectorAll(sel).forEach((b) => { b.onclick = run(b, () => job(b.dataset, b)); });
const short = (s, n = 110) => (s.length > n ? s.slice(0, n).trimEnd() + '…' : s);

// The same count as src/text.ts. The server counts again before a post is planned.
const seg = window.Intl?.Segmenter ? new Intl.Segmenter('en', { granularity: 'grapheme' }) : null;
const count = (net, s) => {
  s = s.trim();
  if (net === 'mastodon') s = s.replace(/https?:\/\/[^\s<>"]+/g, (u) => { let v = u.replace(/[.,;:!?'"]+$/, ''); while (v.endsWith(')') && !v.includes('(')) v = v.slice(0, -1).replace(/[.,;:!?'"]+$/, ''); return 'x'.repeat(23) + u.slice(v.length); }).replace(/(^|[^\w/])@(\w+)@[\w.-]+\w/g, '$1@$2');
  return seg ? [...seg.segment(s)].length : [...s].length;
};

const sendsOf = (p) => data.sends.filter((s) => s.post_id === p.id);
const mood = (list) => (list.some((s) => s.state === 'failed' || s.state === 'unsure') ? 'help' : list.length && list.every((s) => s.state === 'done') ? 'flown' : 'egg');
const MARK = { egg: '<svg viewBox="0 0 20 20" class="mark egg" aria-hidden="true"><path d="M10 2c4 0 6.6 5.6 6.6 9.4A6.5 6.5 0 0 1 10 18a6.5 6.5 0 0 1-6.6-6.6C3.4 7.6 6 2 10 2Z"/></svg>', flown: '<svg viewBox="0 0 60 50" class="mark" aria-hidden="true"><use href="#bird"/></svg>', help: '<svg viewBox="0 0 20 20" class="mark help" aria-hidden="true"><path d="M10 1.5 19 18H1Z"/><path class="in" d="M9 7h2v5H9zM9 13.5h2v2H9z"/></svg>' };
const NAME = { egg: 'planned', flown: 'posted', help: 'needs you' };

function nav(here) {
  $('nav').hidden = false;
  $('nav').querySelectorAll('button').forEach((b) => { if (b.dataset.go === here) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); });
}
function line(s) {
  const text = s.state === 'done' ? 'Posted' : s.state === 'failed' ? 'Not posted' : s.state === 'unsure' ? 'Not sure' : s.state === 'sending' ? 'On its way' : s.tries ? `Trying again at ${clock(s.next_at)}` : 'Planned';
  return `<li class="send"><div><b>${esc(s.name)}</b><span>${NET[s.network]}. ${text}.${s.error && s.state !== 'done' ? ' ' + esc(s.error) : ''}</span></div>${s.state === 'done' && s.url ? `<a class="btn plain" href="${esc(s.url)}" target="_blank" rel="noreferrer">See it</a>` : ''}${s.state === 'failed' ? `<button type="button" class="plain" data-again="${s.id}">Try again</button>` : ''}</li>${s.state === 'unsure' ? `<li class="two"><button type="button" class="plain" data-leave="${s.id}">It is there</button><button type="button" class="plain" data-looked="${s.id}">It is not there, post it</button></li>` : ''}`;
}
function card(p) {
  const list = sendsOf(p), m = mood(list), still = list.length && list.every((s) => s.state === 'waiting' && !s.tries);
  return `<article class="box post">${p.planned ? `<p class="time">${MARK[m]}<b>${esc(when(p.at))}</b> <span>${NAME[m]}</span></p>` : ''}<p class="body">${esc(short(p.text || Object.values(p.versions)[0] || 'Only pictures', 220))}</p>${p.media.length ? `<div class="pics">${p.media.map((x) => (data.media.includes(x.id) ? `<img src="/api/media/${x.id}" alt="${esc(x.alt)}" loading="lazy">` : '')).join('')}</div>` : ''}${list.length ? `<ul class="rows">${list.map(line).join('')}</ul>` : ''}<div class="row">${!p.planned ? `<button type="button" class="plain" data-edit="${p.id}">Go on writing</button>` : still ? `<button type="button" class="plain" data-edit="${p.id}">Change</button>` : `<button type="button" class="plain" data-copy="${p.id}">Use again</button>`}<button type="button" class="plain" data-drop="${p.id}">${still ? 'Cancel and delete' : p.planned ? 'Hide here' : 'Delete'}</button></div></article>`;
}

/** The first page: a month, and the posts of one day. */
async function calendar(quiet, look) {
  const at = scrollY, was = JSON.stringify(data); await load(); clearTimeout(watch); if (look && !$('prev')) return;
  // While something is on its way, look again.
  const later = () => { if (data.sends.some((s) => s.state === 'sending' || (s.state === 'waiting' && s.next_at < Date.now() + 60_000))) watch = setTimeout(() => { if ($('prev') && !document.hidden) calendar(true, true).catch(() => {}); }, 4000); };
  if (look && was === JSON.stringify(data)) return later();
  const today = dayKey(Date.now()); chosen ??= today; month ??= new Date(new Date().getFullYear(), new Date().getMonth(), 1);
  const planned = data.posts.filter((p) => p.planned).sort((a, b) => a.at - b.at), drafts = data.posts.filter((p) => !p.planned), help = planned.filter((p) => mood(sendsOf(p)) === 'help'), by = {};
  for (const p of planned) (by[dayKey(p.at)] ??= []).push(p);
  const first = (month.getDay() + 6) % 7, days = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate(), names = Array.from({ length: 7 }, (_, i) => new Date(2024, 0, i + 1).toLocaleDateString(undefined, { weekday: 'short' }));
  let grid = names.map((n) => `<span class="dow" aria-hidden="true">${esc(n)}</span>`).join('') + '<span></span>'.repeat(first);
  for (let i = 1; i <= days; i++) {
    const d = new Date(month.getFullYear(), month.getMonth(), i), k = dayKey(d), list = by[k] ?? [], moods = list.map((p) => mood(sendsOf(p)));
    grid += `<button type="button" class="day${k === today ? ' now' : ''}" data-day="${k}" aria-pressed="${k === chosen}" aria-label="${esc(d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }))}, ${list.length} ${list.length === 1 ? 'post' : 'posts'}${moods.includes('help') ? ', needs you' : ''}">${i}<span class="marks">${moods.length ? MARK[moods.includes('help') ? 'help' : moods.includes('egg') ? 'egg' : 'flown'] + (moods.length > 1 ? `<i>${moods.length}</i>` : '') : ''}</span></button>`;
  }
  const on_ = by[chosen] ?? [], date = new Date(chosen + 'T12:00'), past = chosen < today;
  const html = `<h1>Your calendar</h1>${safe.seen ? '' : '<section class="box"><h2>Save your recovery codes</h2><p>Without them, a lost phone can lock you out.</p><button type="button" id="save">Make new codes</button></section>'}${data.accounts.length ? '' : '<section class="box"><h2>First, connect an account</h2><p>BayaCast can post to Bluesky and Mastodon. More networks follow.</p><button type="button" id="join">Connect an account</button></section>'}${data.accounts.filter((a) => a.broken).map((a) => `<section class="box"><h2>${esc(a.name)} is not connected</h2><p>${NET[a.network]} no longer accepts the connection. Connect it again, then try the post again.</p><button type="button" class="join2">Connect again</button></section>`).join('')}${help.length ? `<h2 class="part">Needs you</h2>${help.map(card).join('')}` : ''}
<section class="box cal"><div class="turn"><button type="button" class="plain" id="prev" aria-label="Month before">‹</button><h2>${esc(month.toLocaleDateString(undefined, { month: 'long', year: 'numeric' }))}</h2><button type="button" class="plain" id="nextm" aria-label="Next month">›</button></div><div class="grid">${grid}</div><p class="small key2">${MARK.egg} planned ${MARK.flown} posted ${MARK.help} needs you</p></section>
<h2 class="part">${chosen === today ? 'Today' : esc(date.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' }))}</h2>${on_.filter((p) => !help.includes(p)).map(card).join('') || (on_.length ? '' : `<p>${past ? 'Nothing was posted.' : 'Nothing is planned.'}</p>`)}${past ? '' : '<button type="button" id="here" class="gap">Write for this day</button>'}
${drafts.length ? `<h2 class="part">Drafts</h2>${drafts.map(card).join('')}` : ''}`;
  show(html); nav('calendar'); if (quiet) scrollTo(0, at);
  if ($('save')) on('save', async () => { codes((await api('auth/codes', {})).codes); });
  if ($('join')) on('join', async () => accounts());
  main.querySelectorAll('.join2').forEach((b) => { b.onclick = () => accounts().catch((x) => say(x.message)); });
  if ($('here')) on('here', async () => write(null, chosen));
  const go = (n) => async () => { month = new Date(month.getFullYear(), month.getMonth() + n, 1); await calendar(true); };
  on('prev', go(-1)); on('nextm', go(1));
  each('[data-day]', async (d) => { chosen = d.day; await calendar(true); });
  each('[data-edit]', async (d) => { const p = data.posts.find((x) => x.id === d.edit); if (p.planned) { await api('posts/back', { id: p.id }); await load(); } await write(data.posts.find((x) => x.id === d.edit)); if (p.planned) say('This post is a draft again until you plan it.', true); });
  each('[data-copy]', async (d) => { const p = data.posts.find((x) => x.id === d.copy); await write({ ...p, id: null, rev: 0, at: null, media: p.media.filter((m) => data.media.includes(m.id)) }); });
  each('[data-drop]', async (d, b) => { if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Tap again to be sure'; return; } await api('posts/remove', { id: d.drop }); if (draft?.id === d.drop) draft = null; await calendar(true); say('Done.', true); });
  each('[data-again]', async (d) => { await api('sends/again', { id: d.again }); await calendar(true); });
  each('[data-looked]', async (d) => { await api('sends/again', { id: d.looked, looked: true }); await calendar(true); });
  each('[data-leave]', async (d) => { await api('sends/leave', { id: d.leave }); await calendar(true); });
  later();
}

/** Makes a picture small enough for every network. It also takes out hidden details, such as where a photo was made. */
async function shrink(file) {
  let img; try { img = await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch { throw new Error('This phone cannot open that picture. Try a JPG or PNG.'); }
  for (let side = 2000, q = 0.88; side >= 600; side -= 300, q -= 0.05) {
    const k = Math.min(1, side / Math.max(img.width, img.height)), c = document.createElement('canvas'); c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(img, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', q)); if (blob && blob.size <= 950_000) return { blob, w: c.width, h: c.height };
  }
  throw new Error('This picture is too large.');
}
async function upload(file) {
  const p = await shrink(file); let r;
  try { r = await fetch(`/api/media?w=${p.w}&h=${p.h}`, { method: 'POST', body: p.blob }); } catch { throw new Error('No connection. Check your internet and try again.'); }
  const v = await r.json().catch(() => ({})); if (!r.ok) throw Object.assign(new Error(v.error || 'The picture did not arrive.'), { status: r.status }); return v.id;
}
const empty = (d) => !d.text.trim() && !d.media.length && !Object.values(d.versions).some((v) => v.trim());
/** Saves one after the other, so a slow connection cannot mix them up. */
const store = async (d) => {
  d.dirty = false;
  try { const r = await api('posts/save', { id: d.id, rev: d.rev, text: d.text, versions: d.versions, accounts: d.accounts, media: d.media, at: d.at }); d.id = r.id; d.rev = r.rev; if ($('saved') && d === draft) $('saved').textContent = 'Saved as a draft.'; } catch (x) {
    d.dirty = true; if (x.status !== 409 || !d.id) throw x;
    // Changed somewhere else, or an answer got lost on the way. The text must not get lost with it.
    const there = (await load()).posts.find((p) => p.id === d.id);
    if (there?.planned) { d.dirty = false; if (d === draft) draft = null; throw new Error('This post is already planned. You find it in the calendar.'); }
    d.id = null; d.rev = 0; await store(d); say('This draft was changed somewhere else, so your text is kept as a new draft.');
  }
};
const save = () => { clearTimeout(saveTimer); const d = draft; saving = saving.catch(() => {}).then(async () => { if (d && d.dirty && (!empty(d) || d.id)) await store(d); }); return saving; };
const touch = () => { if (!draft) return; draft.dirty = true; if ($('saved')) $('saved').textContent = ''; clearTimeout(saveTimer); saveTimer = setTimeout(() => save().catch((x) => say(x.message)), 1500); };
const ownText = (d, a) => d.versions[a.id] ?? d.text;

async function write(p, forDay) {
  if (!data.accounts.length) await load();
  if (p) draft = { id: p.id, rev: p.rev, text: p.text, versions: { ...p.versions }, accounts: p.accounts.filter((i) => data.accounts.some((a) => a.id === i)), media: p.media.map((m) => ({ ...m })), at: p.at, dirty: !p.id };
  else if (p === null || !draft) { let at = null; if (forDay) { const t = new Date(forDay + 'T09:00'); if (t < Date.now()) { t.setTime(Date.now() + 3600_000); t.setMinutes(0, 0, 0); } at = t.getTime(); } draft = { id: null, rev: 0, text: '', versions: {}, accounts: data.accounts.filter((a) => !a.broken).map((a) => a.id), media: [], at, dirty: false }; }
  draft.accounts = draft.accounts.filter((i) => data.accounts.some((a) => a.id === i));
  draw();
}
function draw() {
  const d = draft, local = d.at ? `${dayKey(d.at)}T${pad(new Date(d.at).getHours())}:${pad(new Date(d.at).getMinutes())}` : '';
  show(`<h1>Write a post</h1>${data.accounts.length ? '' : '<section class="box"><p>You can write now. To post, connect an account first.</p><button type="button" class="plain" id="join">Connect an account</button></section>'}
<section class="box"><label>Your text<textarea id="text" rows="6" maxlength="10000">${esc(d.text)}</textarea></label><p class="small" id="saved" role="status">${d.id && !d.dirty ? 'Saved as a draft.' : ''}</p>
<div id="media">${d.media.map((m, i) => `<div class="media"><img src="/api/media/${m.id}" alt=""><label>What is in this picture?<input data-alt="${i}" maxlength="1500" value="${esc(m.alt)}" placeholder="For people who cannot see it"></label><button type="button" class="plain" data-out="${i}">Take out</button></div>`).join('')}</div>${d.media.length < 4 ? '<label class="btn plain file">Add pictures<input type="file" id="pics" accept="image/*" multiple></label>' : ''}</section>
${data.accounts.length ? `<section class="box"><h2>Where does it go?</h2>${data.accounts.map((a) => { const yes = d.accounts.includes(a.id), own = d.versions[a.id] !== undefined; return `<div class="acc"><label class="tick"><input type="checkbox" data-acc="${a.id}" ${yes ? 'checked' : ''} ${a.broken && !yes ? 'disabled' : ''}><span><b>${esc(a.name)}</b><span class="soft">${NET[a.network]}${a.broken ? '. Connect it again first.' : ''}</span></span></label>${yes ? `<p class="count" data-count="${a.id}"></p>${own ? `<label>Text only for ${esc(a.name)}<textarea rows="5" maxlength="10000" data-own="${a.id}">${esc(d.versions[a.id])}</textarea></label>` : ''}<button type="button" class="link" data-ver="${a.id}">${own ? 'Use the same text as the others' : 'Write a different text here'}</button>` : ''}</div>`; }).join('')}</section>
<section class="box"><h2>When?</h2><label>Day and time<input type="datetime-local" id="at" value="${local}"></label><p class="small">In the time of this device: ${esc(Intl.DateTimeFormat().resolvedOptions().timeZone)}. BayaCast looks once a minute.</p><button type="button" id="plan">Plan it</button><button type="button" class="plain" id="nowb">Post now</button></section>` : ''}<button type="button" class="plain gap" id="later">Keep as a draft</button>`);
  nav('write'); counts();
  $('text').oninput = (e) => { d.text = e.target.value; touch(); counts(); };
  main.querySelectorAll('[data-own]').forEach((t) => { t.oninput = () => { d.versions[t.dataset.own] = t.value; touch(); counts(); }; });
  main.querySelectorAll('[data-alt]').forEach((t) => { t.oninput = () => { d.media[t.dataset.alt].alt = t.value; touch(); }; });
  main.querySelectorAll('[data-acc]').forEach((t) => { t.onchange = () => { d.accounts = t.checked ? [...d.accounts, t.dataset.acc] : d.accounts.filter((x) => x !== t.dataset.acc); if (!t.checked) delete d.versions[t.dataset.acc]; touch(); again(); }; });
  each('[data-ver]', async (x) => { if (d.versions[x.ver] === undefined) d.versions[x.ver] = d.text; else delete d.versions[x.ver]; touch(); again(); });
  each('[data-out]', async (x) => { d.media.splice(x.out, 1); touch(); again(); });
  if ($('pics')) $('pics').onchange = (e) => { d.adding = (async () => { const files = [...e.target.files], room = 4 - d.media.length, l = e.target.closest('label'); l.classList.add('busy'); try { for (const f of files.slice(0, room)) { say('Adding the picture.', true); d.media.push({ id: await upload(f), alt: '' }); touch(); } say(files.length > room ? 'A post can have 4 pictures.' : ''); } catch (x) { say(x.message); } d.adding = null; if (d === draft && $('text')) again(); })(); };
  if ($('join')) on('join', async () => { await save(); await accounts(); });
  if ($('at')) $('at').onchange = (e) => { const t = new Date(e.target.value).getTime(); d.at = Number.isFinite(t) ? t : null; touch(); };
  const ready = async () => { if (d.adding) { say('One moment, the picture is still on its way.', true); const n = d.media.length; await d.adding; if (d.media.length === n) throw new Error('The picture could not be added. Please check the post.'); } };
  const send = (now_) => async () => {
    await ready();
    if (!now_ && !d.at) throw new Error('Choose a day and a time first.');
    d.dirty = true; await save(); if (!d.id) throw new Error('Write something or add a picture.');
    await api('posts/plan', { id: d.id, rev: d.rev, now: now_ }); draft = null; chosen = dayKey(now_ ? Date.now() : d.at); month = new Date(chosen.slice(0, 7) + '-01T12:00'); await calendar(); say(now_ ? 'It is on its way.' : `Planned for ${when(d.at)}.`, true);
  };
  if ($('plan')) { on('plan', send(false)); on('nowb', send(true)); }
  on('later', async () => { await ready(); const had = !empty(d); if (had) { d.dirty = true; await save(); } draft = null; await calendar(); if (had) say('Kept in your drafts.', true); });
}
const again = () => { const y = scrollY; draw(); document.activeElement?.blur(); scrollTo(0, y); };
function counts() {
  main.querySelectorAll('[data-count]').forEach((c) => { const a = data.accounts.find((x) => x.id === c.dataset.count); if (!a) return; const n = a.most - count(a.network, ownText(draft, a)); c.textContent = n < 0 ? `${-n} characters too long` : `${n} characters left`; c.classList.toggle('over', n < 0); });
}

async function accounts() {
  await load();
  show(`<h1>Your accounts</h1><p>BayaCast posts only what you plan. The keys stay locked in your own database.</p>${data.accounts.length ? `<section class="box"><h2>Connected</h2><ul class="rows">${data.accounts.map((a) => `<li><div>${esc(a.name)}<span>${NET[a.network]}${a.broken ? '. Connect it again.' : ''}</span></div><button type="button" class="plain" data-rm="${a.id}">Remove</button></li>`).join('')}</ul></section>` : ''}
<form class="box" id="bs"><h2>Bluesky</h2><p>Make an app password first. It can post for you, but it cannot change or delete your Bluesky account.</p><a class="btn plain" href="https://bsky.app/settings/app-passwords" target="_blank" rel="noreferrer">Make an app password</a><label>Your Bluesky name<input id="handle" autocapitalize="none" autocomplete="off" spellcheck="false" placeholder="me.bsky.social" required></label><label>App password<input id="pass" type="password" autocomplete="off" placeholder="xxxx-xxxx-xxxx-xxxx" required></label><button>Connect Bluesky</button></form>
<form class="box" id="ma"><h2>Mastodon</h2><p>You go to your server, say yes there, and come back here.</p><label>Your server<input id="server" autocapitalize="none" autocomplete="off" spellcheck="false" inputmode="url" placeholder="mastodon.social" required></label><button>Go to my server</button></form>`);
  main.focus({ preventScroll: true }); nav('accounts');
  on('bs', async () => { await api('accounts/bluesky', { handle: $('handle').value, password: $('pass').value }); await accounts(); say('Bluesky is connected.', true); });
  on('ma', async () => { location.href = (await api('accounts/mastodon', { server: $('server').value })).url; });
  each('[data-rm]', async (d, b) => { if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Tap again to be sure'; return; } await api('accounts/remove', { id: d.rm }); if (draft) draft.accounts = draft.accounts.filter((x) => x !== d.rm); await accounts(); say('The account is removed.', true); });
}
addEventListener('pagehide', () => { if (draft?.dirty) save().catch(() => {}); });
document.addEventListener('visibilitychange', () => { if (document.hidden) { if (draft?.dirty) save().catch(() => {}); } else if ($('prev')) calendar(true, true).catch(() => {}); });
