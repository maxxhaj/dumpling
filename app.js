import { db, uid } from './db.js';
import * as pip from './brain.js';
import { readFiles, toItems } from './importers.js';

/* ---------------- helpers ---------------- */
const $ = s => document.querySelector(s);
const view = $('#view');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const todayISO = () => new Date().toLocaleDateString('en-CA');
const dayISO = d => new Date(d).toLocaleDateString('en-CA');
const CUR = ['₹', '$', '€', '£', 'Rs', 'INR', 'USD'];
const money = (n, unit) => {
  const v = Math.round(n * 100) / 100, s = v.toLocaleString('en-IN', { maximumFractionDigits: 2 });
  if (!unit) return s; if (CUR.includes(unit)) return (unit === 'INR' || unit === 'Rs' ? '₹' : unit === 'USD' ? '$' : unit) + s; return `${s} ${unit}`;
};
const fmtDay = iso => { if (!iso) return ''; const d = new Date(iso.length <= 10 ? iso + 'T00:00' : iso); return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); };
const fmtWhen = iso => {
  const d = new Date(iso.length <= 10 ? iso + 'T00:00' : iso), t = new Date(todayISO() + 'T00:00');
  const diff = Math.round((new Date(dayISO(d) + 'T00:00') - t) / 864e5);
  const time = iso.length > 10 ? ' · ' + d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' }) : '';
  if (diff === 0) return 'today' + time; if (diff === 1) return 'tomorrow' + time; if (diff === -1) return 'yesterday' + time;
  if (diff < 0) return `${-diff} days ago`; if (diff < 7) return d.toLocaleDateString('en-GB', { weekday: 'long' }) + time;
  return `in ${diff} days`;
};
const ICON = {
  check: '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  back: '<svg viewBox="0 0 24 24"><path d="M15 5l-7 7 7 7"/></svg>',
  home: '<svg viewBox="0 0 24 24"><path d="M4 11l8-7 8 7v8.5a1 1 0 0 1-1 1h-4.5v-6h-5v6H5a1 1 0 0 1-1-1z"/></svg>',
  dots: '<svg viewBox="0 0 24 24"><circle cx="6" cy="12" r="1.2"/><circle cx="12" cy="12" r="1.2"/><circle cx="18" cy="12" r="1.2"/></svg>',
  chev: '<svg class="chev" viewBox="0 0 24 24"><path d="M6 9l6 6 6-6"/></svg>',
  refresh: '<svg viewBox="0 0 24 24"><path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6"/></svg>',
  cal: '<svg viewBox="0 0 24 24" style="width:14px;height:14px"><rect x="4" y="5" width="16" height="15" rx="2"/><path d="M4 10h16M9 3v4M15 3v4"/></svg>',
};
function toast(msg, ms = 2600) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), ms); }
const blobUrls = {};
async function hydrateImgs(root = document) {
  for (const img of root.querySelectorAll('img[data-blob]')) {
    const id = img.dataset.blob;
    if (!blobUrls[id]) { const b = await db.get('blobs', id); if (!b) continue; blobUrls[id] = URL.createObjectURL(b.blob); }
    img.src = blobUrls[id]; img.removeAttribute('data-blob');
  }
}
function md(text = '') {
  let h = esc(text)
    .replace(/\[\[([^|\]]+)\|([^\]]+)\]\]/g, (_, id, l) => `<span class="hl" data-page="${id}">${l}</span>`)
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*(?!\s)(.+?)\*/g, '$1<i>$2</i>');
  return h.split(/\n{2,}/).map(par => {
    const ls = par.split('\n');
    if (ls.every(l => /^\s*[-•*] /.test(l))) return '<ul>' + ls.map(l => `<li>${l.replace(/^\s*[-•*] /, '')}</li>`).join('') + '</ul>';
    if (/^#{1,3} /.test(par)) return `<h3>${par.replace(/^#{1,3} /, '')}</h3>`;
    return `<p>${ls.join('<br>')}</p>`;
  }).join('');
}

/* ---------------- state ---------------- */
const S = { tab: 'home', route: [], focus: null, atts: [], busy: false, rec: null };
let settings;

async function boot() {
  settings = await pip.settings();
  if (!(await db.all('spaces')).length) {
    await db.putMany('spaces', [
      { id: 's_personal', name: 'Personal', icon: '👤', blurb: 'Money, food, gym, people, trips', order: 0 },
      { id: 's_studies', name: 'Studies', icon: '🎓', blurb: 'Classes, notes, exams, placements', order: 1 },
      { id: 's_work', name: 'Work', icon: '💼', blurb: 'Projects, hackathons, gigs', order: 2 },
    ]);
  }
  S.tab = (await db.kv('tab')) || 'home';
  bindChrome();
  await handlePair();
  await handleShare();
  go(S.tab);
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
}

/* ---------------- chrome: tabs, composer, drawer ---------------- */
function setPill() {
  const on = $(`#seg button[data-tab="${S.tab}"]`), pill = $('#segPill');
  document.querySelectorAll('#seg button').forEach(b => b.classList.toggle('on', b === on));
  if (on) { pill.style.left = on.offsetLeft + 'px'; pill.style.width = on.offsetWidth + 'px'; }
}
async function go(tab, route) {
  S.tab = tab; db.kv('tab', tab);
  if (route !== undefined) S.route = route;
  if (tab !== 'library') S.focus = null;
  setPill(); window.scrollTo(0, 0);
  await render();
}
async function render() {
  const p = S.tab === 'chat' ? renderChat() : S.tab === 'home' ? renderHome() : renderLibrary();
  await p; updateComposer(); hydrateImgs(view);
}

function bindChrome() {
  $('#seg').addEventListener('click', e => { const b = e.target.closest('button'); if (b) go(b.dataset.tab, b.dataset.tab === 'library' ? [] : undefined); });
  window.addEventListener('resize', setPill);
  document.fonts?.ready.then(setPill);
  $('#menuBtn').onclick = openDrawer;
  $('#searchBtn').onclick = openSearch;
  $('#scrim').onclick = closeOverlays;
  const inp = $('#input');
  inp.addEventListener('input', () => { inp.style.height = 'auto'; inp.style.height = Math.min(inp.scrollHeight, 140) + 'px'; updateComposer(); });
  inp.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && matchMedia('(pointer:fine)').matches) { e.preventDefault(); send(); } });
  $('#composer').onsubmit = e => { e.preventDefault(); send(); };
  $('#plusBtn').onclick = () => $('#filePick').click();
  $('#filePick').onchange = async e => { for (const f of e.target.files) S.atts.push(await shrink(f)); e.target.value = ''; renderAtts(); };
  $('#micBtn').onclick = toggleRec;
  $('#importPick').onchange = e => { const fs = [...e.target.files]; e.target.value = ''; if (fs.length) importFlow(fs); };
  // global taps: page links in chat, page cards, etc.
  document.addEventListener('click', e => {
    const hl = e.target.closest('[data-page]');
    if (hl && !e.target.closest('.sheet')) { e.preventDefault(); openPage(hl.dataset.page); }
    else if (hl) { closeOverlays(); openPage(hl.dataset.page); }
  });
}
function openPage(id) { go('library', [{ page: id }]); }
function updateComposer() {
  const has = $('#input').value.trim() || S.atts.length;
  $('#sendBtn').hidden = !has; $('#micBtn').hidden = !!has;
  const chip = $('#aboutChip');
  if (S.focus) { chip.hidden = false; chip.innerHTML = `About <b>${esc(S.focus.title)}</b><button aria-label="Clear">✕</button>`; chip.querySelector('button').onclick = () => { S.focus = null; updateComposer(); }; }
  else chip.hidden = true;
}
function renderAtts() {
  const r = $('#attachRow');
  r.hidden = !S.atts.length;
  r.innerHTML = S.atts.map((a, i) => `<div class="att">${a.type.startsWith('image') ? `<img src="${URL.createObjectURL(a)}">` : `<span>🎙️ voice note</span>`}<button class="x" data-i="${i}">✕</button></div>`).join('');
  r.querySelectorAll('.x').forEach(b => (b.onclick = () => { S.atts.splice(+b.dataset.i, 1); renderAtts(); }));
  updateComposer();
}
async function shrink(file, max = 1400) {
  if (!file.type.startsWith('image/')) return file;
  try {
    const bmp = await createImageBitmap(file);
    const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement('canvas'); c.width = Math.round(bmp.width * k); c.height = Math.round(bmp.height * k);
    c.getContext('2d').drawImage(bmp, 0, 0, c.width, c.height);
    return await new Promise(r => c.toBlob(r, 'image/jpeg', 0.82));
  } catch { return file; }
}

/* ---------------- voice: record → WAV (Gemini-friendly) ---------------- */
async function toggleRec() {
  const btn = $('#micBtn');
  if (S.rec) { S.rec.stop(); return; }
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (SR && settings.provider !== 'gemini') {
    const rec = new SR(); rec.lang = settings.lang || 'en-IN'; rec.interimResults = true; rec.continuous = false;
    const inp = $('#input'), before = inp.value ? inp.value + ' ' : ''; let finalTxt = '';
    rec.onresult = e => { let interim = ''; for (let i = e.resultIndex; i < e.results.length; i++) { const r = e.results[i]; if (r.isFinal) finalTxt += r[0].transcript; else interim += r[0].transcript; } inp.value = before + finalTxt + interim; updateComposer(); };
    rec.onerror = e => { if (e.error !== 'no-speech' && e.error !== 'aborted') toast('Mic: ' + e.error); };
    rec.onend = () => { btn.classList.remove('rec'); S.rec = null; if (finalTxt.trim()) send(); };
    rec.start(); S.rec = rec; btn.classList.add('rec'); toast('Listening… talk, Pip sends when you stop');
    return;
  }
  if (settings.provider !== 'gemini') return toast('This browser has no speech-to-text. Try Chrome.');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    const mr = new MediaRecorder(stream); const chunks = [];
    mr.ondataavailable = e => chunks.push(e.data);
    mr.onstop = async () => {
      stream.getTracks().forEach(t => t.stop()); btn.classList.remove('rec'); S.rec = null;
      const wav = await toWav(new Blob(chunks, { type: mr.mimeType }));
      S.atts.push(wav); renderAtts(); send();
    };
    mr.start(); S.rec = mr; btn.classList.add('rec'); toast('Listening… tap the mic again to send');
  } catch { toast('Mic blocked — allow microphone access for this app'); }
}
async function toWav(blob) {
  const ac = new (window.AudioContext || window.webkitAudioContext)();
  const buf = await ac.decodeAudioData(await blob.arrayBuffer()); ac.close();
  const rate = 16000, src = buf.getChannelData(0), ratio = buf.sampleRate / rate, n = Math.floor(src.length / ratio);
  const dv = new DataView(new ArrayBuffer(44 + n * 2));
  const w = (o, s) => [...s].forEach((c, i) => dv.setUint8(o + i, c.charCodeAt(0)));
  w(0, 'RIFF'); dv.setUint32(4, 36 + n * 2, true); w(8, 'WAVEfmt '); dv.setUint32(16, 16, true); dv.setUint16(20, 1, true); dv.setUint16(22, 1, true);
  dv.setUint32(24, rate, true); dv.setUint32(28, rate * 2, true); dv.setUint16(32, 2, true); dv.setUint16(34, 16, true); w(36, 'data'); dv.setUint32(40, n * 2, true);
  for (let i = 0; i < n; i++) { const v = Math.max(-1, Math.min(1, src[Math.floor(i * ratio)])); dv.setInt16(44 + i * 2, v * 0x7fff, true); }
  return new Blob([dv], { type: 'audio/wav' });
}

/* ---------------- the main loop: dump → Pip → library ---------------- */
async function send() {
  const text = $('#input').value.trim();
  const atts = S.atts.splice(0);
  if (!text && !atts.length) return;
  if (!pip.ready(settings)) { S.atts = atts; openSettings(); toast('Connect Pip’s brain first'); return; }
  if (S.busy) { S.atts = atts; toast('Pip is still chewing on the last one'); return; }
  $('#input').value = ''; $('#input').style.height = 'auto'; renderAtts();
  const images = atts.filter(a => a.type.startsWith('image')), audio = atts.find(a => a.type.startsWith('audio'));
  const imageIds = [];
  for (const im of images) { const id = uid('b_'); await db.put('blobs', { id, blob: im }); imageIds.push(id); }
  const item = { id: uid('i_'), type: images.length ? 'image' : audio ? 'voice' : 'text', source: 'chat', ts: Date.now(), text: text || (audio ? '(voice note)' : '(photo)'), imageIds };
  await db.put('items', item);
  const focus = S.focus;
  const me = { id: uid('m_'), role: 'me', text, imageIds, audio: !!audio, focus: focus?.title, ts: Date.now() };
  await db.put('chat', me);
  if (S.tab !== 'chat') await go('chat'); else await renderChat();
  S.busy = true; showTyping(true);
  try {
    const history = (await chatLog()).slice(-9, -1).map(m => ({ role: m.role, text: m.text || '' }));
    const out = await pip.think(settings, { text, images, audio, focusPageId: focus?.id, history });
    const { refs } = await pip.applyOps(out.ops || [], { imageId: imageIds[0], itemId: item.id });
    let reply = String(out.reply || 'Got it.').replace(/\[\[([^|\]]+)\|/g, (m, id) => (refs[id] ? `[[${refs[id]}|` : m));
    if (out.heard) { me.text = out.heard; await db.put('chat', me); }
    item.text = [me.text || '', images.length || audio ? `[Pip: ${reply.replace(/\[\[[^|]+\|([^\]]+)\]\]/g, '$1')}]` : ''].filter(Boolean).join('\n');
    await db.put('items', item);
    await db.put('chat', { id: uid('m_'), role: 'pip', text: reply, ts: Date.now() });
    pip.invalidateMem();
    pip.embedPending(settings).catch(() => {});
  } catch (e) {
    await db.put('chat', { id: uid('m_'), role: 'pip', text: `Couldn't reach Gemini — ${e.message}. Your dump is saved; try again in a bit.`, ts: Date.now(), err: true });
  } finally { S.busy = false; showTyping(false); if (S.tab === 'chat') renderChat(); else render(); }
}
async function chatLog() { return (await db.all('chat')).sort((a, b) => a.ts - b.ts); }
function showTyping(on) {
  const t = $('.chat .typing'); if (t) t.remove();
  clearInterval(showTyping._i);
  if (on && $('.chat')) {
    $('.chat').insertAdjacentHTML('beforeend', '<div class="typing"><i></i><i></i><i></i><span></span></div>'); scrollEnd();
    const lines = ['chewing', 'filing', 'cross-referencing', 'consulting the dumpling council', 'almost'];
    showTyping._t0 ||= Date.now();
    showTyping._i = setInterval(() => { const el = $('.chat .typing span'); if (!el) return; const s = Math.round((Date.now() - showTyping._t0) / 1000); el.textContent = s > 3 ? `${lines[Math.min(lines.length - 1, Math.floor(s / 6))]}… ${s}s` : ''; }, 1000);
  } else showTyping._t0 = 0;
}
const scrollEnd = () => requestAnimationFrame(() => window.scrollTo(0, document.body.scrollHeight));

/* ---------------- Chat ---------------- */
async function renderChat() {
  const log = await chatLog();
  if (!log.length) {
    const hi = settings.name ? `Hey ${esc(settings.name.split(' ')[0])}.` : 'Hey there.';
    view.innerHTML = `<div class="hello fade"><h2>${hi}<br>Dump it <em>all</em> here.</h2>
      <p>Thoughts, photos, receipts, voice notes, screenshots, chats. Pip files it and remembers it.</p>
      ${pip.ready(settings) ? '' : '<button class="btn" id="connect" style="margin-bottom:16px">Connect Pip’s brain 🧠</button>'}
      <div class="chips">${['spent 240 on biryani with Ayaan', 'Ammi’s birthday is 14 March', 'OA for Atlassian on Friday 7pm', 'what did I spend this week?'].map(c => `<button class="chip">${c}</button>`).join('')}</div></div>`;
    view.querySelectorAll('.chip').forEach(c => (c.onclick = () => { $('#input').value = c.textContent; updateComposer(); $('#input').focus(); }));
    $('#connect') && ($('#connect').onclick = openSettings);
    return;
  }
  view.innerHTML = `<div class="chat">${log.map(m => m.role === 'me'
    ? `<div class="msg me ${!m.text && !m.audio ? 'img-only' : ''}">${(m.imageIds || []).map(id => `<img data-blob="${id}" alt="">`).join('')}${m.audio && !m.text ? '<span class="audio">🎙️ voice note</span>' : esc(m.text)}${m.audio && m.text ? '<span class="meta">🎙️ from a voice note</span>' : ''}</div>`
    : `<div class="msg pip">${md(m.text)}</div>`).join('')}</div>`;
  if (S.busy) showTyping(true);
  hydrateImgs(view); scrollEnd();
}

/* ---------------- Home ---------------- */
async function renderHome() {
  const pages = await db.all('pages');
  const h = new Date().getHours();
  const hi = h < 5 ? 'Still up' : h < 12 ? 'Morning' : h < 17 ? 'Afternoon' : 'Evening';
  const name = settings.name ? ', ' + esc(settings.name.split(' ')[0]) : '';
  let html = `<div class="greet fade"><h1>${hi}${name}</h1><p>${new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</p></div>`;

  // Pip's brief
  const b = await db.kv('brief');
  html += `<div class="card fade"><div class="card-h">Pip’s brief <button id="rebrief" class="muted" aria-label="Refresh">${ICON.refresh}</button></div>
    <div class="brief" id="briefBody">${b?.text ? md(b.text) : `<span class="muted">${pip.ready(settings) ? 'Thinking…' : 'Connect Pip’s brain (☰ → Brain) and Pip will brief you here.'}</span>`}</div></div>`;

  // Coming up: tasks + birthdays
  const now = todayISO(), soon = [];
  for (const p of pages) for (const e of p.entries || []) {
    if (e.due && !e.done) { const d = e.due.slice(0, 10); const days = (new Date(d) - new Date(now)) / 864e5; if (days <= 14) soon.push({ p, e, sort: e.due, kind: 'task', days }); }
    if (e.birthday) { const nb = nextBday(e.birthday); if (nb.days <= 30) soon.push({ p, e, sort: nb.iso, kind: 'bday', days: nb.days }); }
  }
  soon.sort((a, b) => a.sort.localeCompare(b.sort));
  if (soon.length) html += `<div class="card fade"><div class="card-h">Coming up <span class="n">${soon.length}</span></div>${soon.slice(0, 7).map(x => x.kind === 'task'
    ? `<div class="row"><button class="check" data-done="${x.p.id}:${x.e.id}">${ICON.check}</button><div class="t" data-page="${x.p.id}"><b>${esc(x.e.text)}</b><small>${esc(x.p.title)}${x.e.sub ? ' · ' + esc(x.e.sub) : ''}</small></div><span class="v" style="${x.days < 0 ? 'color:#b03a2e' : ''}">${fmtWhen(x.e.due)}</span></div>`
    : `<div class="row" data-page="${x.p.id}"><span style="font-size:20px">🎂</span><div class="t"><b>${esc(x.e.text)}</b><small>Birthday · ${fmtDay(nextBday(x.e.birthday).iso)}</small></div><span class="v">${x.days === 0 ? 'today!' : 'in ' + x.days + ' days'}</span></div>`).join('')}</div>`;

  // Habits
  const habits = pages.filter(p => p.kind === 'habits').flatMap(p => (p.entries || []).map(e => ({ p, e })));
  if (habits.length) {
    const done = habits.filter(x => x.e.log?.[now]).length;
    html += `<div class="card fade"><div class="card-h"><span>Habits <span class="n">${done}/${habits.length}</span></span>${ICON.chev}</div>${habits.map(habitRow).join('')}</div>`;
  }

  // Trackers
  const logs = pages.filter(p => p.kind === 'log' && p.entries?.length);
  if (logs.length) html += `<div class="card fade"><div class="card-h">This week</div>${logs.map(p => {
    const wk = sumSince(p, 7);
    return `<div class="row" data-page="${p.id}"><span style="font-size:18px">${p.icon}</span><div class="t"><b>${esc(p.title)}</b><small>${p.entries.length} entries</small></div><span class="v"><b style="color:var(--ink)">${money(wk, p.unit)}</b></span></div>`;
  }).join('')}</div>`;

  // Recent pages
  const recent = [...pages].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 4);
  if (recent.length) html += `<div class="sec-t">Recently touched</div><div class="pgrid fade">${recent.map(pcard).join('')}</div>`;
  else html += `<div class="card empty fade">Your library is empty. Go to <b>Chat</b> and dump literally anything — a thought, a bill, a photo — and watch pages appear.</div>`;

  view.innerHTML = html;
  bindHabitChecks(); bindDoneChecks();
  $('#rebrief').onclick = () => refreshBrief(true);
  const stale = !b || b.day !== now || Math.abs(b.hour - h) >= 4;
  if (pip.ready(settings) && stale) refreshBrief(false);
}
async function refreshBrief(force) {
  if (!pip.ready(settings)) return openSettings();
  const el = $('#briefBody'); if (el && force) el.innerHTML = '<span class="muted">Thinking…</span>';
  try {
    const text = await pip.brief(settings);
    await db.kv('brief', { text, day: todayISO(), hour: new Date().getHours() });
    if ($('#briefBody')) $('#briefBody').innerHTML = md(text);
  } catch (e) { if ($('#briefBody')) $('#briefBody').innerHTML = `<span class="muted">Brief failed: ${esc(e.message)}</span>`; }
}
function nextBday(mmdd) {
  const [m, d] = mmdd.split('-').map(Number), t = new Date(todayISO() + 'T00:00');
  let x = new Date(t.getFullYear(), m - 1, d); if (x < t) x = new Date(t.getFullYear() + 1, m - 1, d);
  return { iso: dayISO(x), days: Math.round((x - t) / 864e5) };
}
function sumSince(p, days) {
  const from = new Date(Date.now() - (days - 1) * 864e5).toLocaleDateString('en-CA');
  return (p.entries || []).filter(e => e.amount != null && (e.date || '') >= from).reduce((s, e) => s + e.amount, 0);
}
function habitRow({ p, e }) {
  const now = todayISO(), on = !!e.log?.[now];
  const dots = Array.from({ length: 14 }, (_, i) => { const d = dayISO(Date.now() - (13 - i) * 864e5); return d === now ? `<i class="today ${on ? 'done' : ''}"></i>` : `<i class="${e.log?.[d] ? '' : 'off'}"></i>`; }).join('');
  return `<div class="row ${on ? 'habit-done' : ''}"><button class="check ${on ? 'on' : ''}" data-habit="${p.id}:${e.id}">${ICON.check}</button><div class="t"><b>${esc(e.text)}</b><div class="dots">${dots}</div></div><span class="v">${esc(e.sub || '')}</span></div>`;
}
function bindHabitChecks() {
  view.querySelectorAll('[data-habit]').forEach(b => (b.onclick = async ev => {
    ev.stopPropagation();
    const [pid, eid] = b.dataset.habit.split(':'); const p = await db.get('pages', pid); const e = p.entries.find(x => x.id === eid);
    e.log ||= {}; e.log[todayISO()] = !e.log[todayISO()]; p.updatedAt = Date.now(); await db.put('pages', p); render();
  }));
}
function bindDoneChecks() {
  view.querySelectorAll('[data-done]').forEach(b => (b.onclick = async ev => {
    ev.stopPropagation();
    const [pid, eid] = b.dataset.done.split(':'); const p = await db.get('pages', pid); const e = p.entries.find(x => x.id === eid);
    e.done = !e.done; await db.put('pages', p); b.classList.toggle('on', e.done); setTimeout(render, 350);
  }));
}
const pcard = p => `<button class="card pcard" data-page="${p.id}"><span class="e">${p.icon || '📄'}</span><b>${esc(p.title)}</b><small>${esc(p.description || (p.entries?.length || 0) + ' entries')}</small></button>`;

/* ---------------- Library ---------------- */
async function renderLibrary() {
  const r = S.route[S.route.length - 1];
  if (r?.page) return renderPage(r.page);
  S.focus = null;
  const [spaces, pages] = await Promise.all([db.all('spaces'), db.all('pages')]);
  spaces.sort((a, b) => (a.order ?? 9) - (b.order ?? 9));
  if (r?.space) {
    const sp = spaces.find(x => x.id === r.space); const list = pages.filter(p => p.spaceId === r.space).sort((a, b) => b.updatedAt - a.updatedAt);
    view.innerHTML = `<div class="pnav"><button class="circle" id="bk">${ICON.back}</button><span class="grow"></span><button class="circle" id="newPg" aria-label="New page"><svg viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></svg></button></div>
      <h1 class="lib-h">${sp?.icon || ''} ${esc(sp?.name || 'Space')}</h1>
      ${list.length ? `<div class="pgrid fade">${list.map(pcard).join('')}</div>` : `<div class="card empty">Nothing here yet. Tell Pip something about ${esc((sp?.name || '').toLowerCase())} stuff.</div>`}`;
    $('#bk').onclick = () => go('library', []);
    $('#newPg').onclick = () => newPageSheet(r.space);
    return;
  }
  const colors = ['#2c5aa0', '#6a3fb0', '#2f7a4f', '#b06a2c', '#a03a5a'];
  view.innerHTML = `<h1 class="lib-h fade">Library</h1>
    ${spaces.map((s, i) => `<button class="card space fade" data-space="${s.id}"><span class="ic" style="color:${colors[i % 5]}">${s.icon}</span><span><b>${esc(s.name)}</b><small>${esc(s.blurb || pages.filter(p => p.spaceId === s.id).length + ' pages')}</small></span></button>`).join('')}
    ${pages.length ? `<div class="sec-t">All pages <span class="muted">${pages.length}</span></div><div class="pgrid">${[...pages].sort((a, b) => b.updatedAt - a.updatedAt).map(pcard).join('')}</div>` : ''}`;
  view.querySelectorAll('[data-space]').forEach(b => (b.onclick = () => go('library', [{ space: b.dataset.space }])));
}

async function renderPage(id) {
  const p = await db.get('pages', id);
  if (!p) { view.innerHTML = '<div class="empty">That page is gone.</div>'; return; }
  const sp = await db.get('spaces', p.spaceId);
  S.focus = { id: p.id, title: p.title };
  const E = p.entries || [];
  let body = '';
  if (p.kind === 'log') body = logBody(p, E);
  else if (p.kind === 'people') body = peopleBody(p, E);
  else if (p.kind === 'habits') body = `<div class="card"><div class="card-h">Habits <span class="n">${E.filter(e => e.log?.[todayISO()]).length}/${E.length}</span></div>${E.map(e => habitRow({ p, e })).join('') || '<div class="empty">No habits yet</div>'}</div>`;
  else if (p.kind === 'tasks') body = tasksBody(p, E);
  else if (p.kind === 'collection') body = collectionBody(p, E);
  else body = E.length ? `<div class="card"><div class="card-h">Details <span class="n">${E.length}</span></div>${[...E].reverse().map(e => entryRow(p, e)).join('')}</div>` : '';
  if (p.notes) body = `<div class="card notes">${md(p.notes)}</div>` + body;
  if (!body) body = `<div class="card empty">Empty page. Type below to tell Pip what goes here.</div>`;
  view.innerHTML = `<div class="pnav"><button class="circle" id="bk">${ICON.back}</button><button class="circle" id="hm">${ICON.home}</button><span class="grow"></span><button class="circle" id="more">${ICON.dots}</button></div>
    <div class="crumb">${sp?.icon || ''} ${esc(sp?.name || '')} ›</div>
    <h1 class="ptitle">${p.icon || ''} ${esc(p.title)}</h1>
    ${p.description ? `<p class="pdesc">${esc(p.description)}</p>` : ''}<div class="pdivider"></div><div class="fade">${body}</div>`;
  $('#bk').onclick = () => { S.route.pop(); S.route.length ? render() : go('library', sp ? [{ space: sp.id }] : []); };
  $('#hm').onclick = () => go('home');
  $('#more').onclick = () => pageMenu(p);
  view.querySelectorAll('[data-entry]').forEach(r => (r.onclick = () => entrySheet(p, r.dataset.entry)));
  bindHabitChecks(); bindDoneChecks();
}
const entryRow = (p, e) => `<div class="row" data-entry="${e.id}">${e.image ? `<img class="entry-img" data-blob="${e.image}">` : ''}<div class="t"><b>${esc(e.text)}</b><small>${[e.date && fmtDay(e.date), e.sub].filter(Boolean).map(esc).join(' · ') || '&nbsp;'}</small></div>${e.amount != null ? `<span class="v">${money(e.amount, p.unit)}</span>` : e.url ? `<a class="v" href="${esc(e.url)}" target="_blank" rel="noopener" onclick="event.stopPropagation()">open ↗</a>` : ''}</div>`;

function logBody(p, E) {
  const month = todayISO().slice(0, 7);
  const mTot = E.filter(e => (e.date || '').startsWith(month)).reduce((s, e) => s + (e.amount || 0), 0);
  const wk = sumSince(p, 7);
  const days = Array.from({ length: 7 }, (_, i) => dayISO(Date.now() - (6 - i) * 864e5));
  const vals = days.map(d => E.filter(e => e.date === d).reduce((s, e) => s + (e.amount || 0), 0)), max = Math.max(...vals, 1);
  const bars = days.map((d, i) => `<div class="bar ${i === 6 ? 'cur' : ''}">${vals[i] ? `<em>${Math.round(vals[i] * 10) / 10}</em>` : ''}<i style="height:${Math.max(2, (vals[i] / max) * 100)}%"></i><span class="d">${new Date(d + 'T00:00').toLocaleDateString('en-US', { weekday: 'narrow' })}</span></div>`).join('');
  const sorted = [...E].sort((a, b) => (b.date || '').localeCompare(a.date || '') || b.at - a.at);
  return `<div class="stats"><div class="card stat"><b>${money(mTot, p.unit)}</b><small>this month</small></div><div class="card stat"><b>${money(wk, p.unit)}</b><small>last 7 days</small></div></div>
    <div class="card"><div class="card-h">Daily <span class="n">${fmtDay(days[0])} – ${fmtDay(days[6])}</span></div><div class="bars">${bars}</div></div>
    <div class="card"><div class="card-h"><span>Recent <span class="n">${E.length}</span></span>${ICON.chev}</div>${sorted.slice(0, 60).map(e => entryRow(p, e)).join('')}</div>`;
}
function peopleBody(p, E) {
  const tint = ['#f6d1d9', '#f8e3a8', '#cddff2', '#d6ecd2', '#e5d6f3'];
  const up = E.filter(e => e.birthday).map(e => ({ e, nb: nextBday(e.birthday) })).sort((a, b) => a.nb.days - b.nb.days).slice(0, 5);
  const groups = {}; E.forEach(e => (groups[e.group || 'Others'] ||= []).push(e));
  return (up.length ? `<div class="card"><div class="card-h"><span>Upcoming birthdays</span>${ICON.chev}</div>${up.map(({ e, nb }, i) => {
    const d = new Date(nb.iso + 'T00:00');
    return `<div class="row" data-entry="${e.id}"><div class="bday" style="background:${tint[i % 5]}"><b>${d.getDate()}</b><small>${d.toLocaleDateString('en-US', { month: 'short' })}</small></div><div class="t"><b>${esc(e.text)}</b></div><span class="v">${nb.days === 0 ? 'today 🎉' : 'in ' + nb.days + ' days'} 🎂</span></div>`;
  }).join('')}</div>` : '') + Object.entries(groups).map(([g, list]) => `<div class="card"><div class="card-h"><span>${esc(g)} <span class="n">${list.length}</span></span></div>${list.map(e =>
    `<div class="row" data-entry="${e.id}"><div class="avatar">${esc(e.text.split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase())}</div><div class="t"><b>${esc(e.text)}</b><small>${esc(e.sub || '')}</small></div></div>`).join('')}</div>`).join('');
}
function tasksBody(p, E) {
  const open = E.filter(e => !e.done).sort((a, b) => (a.due || '9').localeCompare(b.due || '9')), done = E.filter(e => e.done);
  const row = e => `<div class="row"><button class="check ${e.done ? 'on' : ''}" data-done="${p.id}:${e.id}">${ICON.check}</button><div class="t" data-entry="${e.id}"><b>${esc(e.text)}</b><small>${esc(e.sub || '')}</small></div><span class="v">${e.due ? fmtWhen(e.due) : ''}</span></div>`;
  return `<div class="card"><div class="card-h">Up next <span class="n">${open.length}</span></div>${open.map(row).join('') || '<div class="empty">All clear ✨</div>'}</div>` +
    (done.length ? `<div class="card"><div class="card-h">Done <span class="n">${done.length}</span></div>${done.slice(-15).reverse().map(row).join('')}</div>` : '');
}
function collectionBody(p, E) {
  const imgs = E.filter(e => e.image), rest = E.filter(e => !e.image);
  return (imgs.length ? `<div class="cgrid">${[...imgs].reverse().map(e => `<figure data-entry="${e.id}"><img data-blob="${e.image}" alt=""><figcaption>${esc(e.text)}</figcaption></figure>`).join('')}</div><div style="height:12px"></div>` : '') +
    (rest.length ? `<div class="card"><div class="card-h">Saved <span class="n">${rest.length}</span></div>${[...rest].reverse().map(e => entryRow(p, e)).join('')}</div>` : '');
}

/* ---------------- sheets ---------------- */
function sheet(html) {
  const sh = $('#sheet'); sh.innerHTML = `<div class="grab"></div><button class="sheet-x" aria-label="Close">✕</button>${html}`; sh.querySelector('.sheet-x').onclick = closeOverlays; sh.hidden = false; $('#scrim').hidden = false; sh.scrollTop = 0;
  return sh;
}
function closeOverlays() { $('#sheet').hidden = true; $('#drawer').hidden = true; $('#scrim').hidden = true; }

function entrySheet(p, eid) {
  const e = p.entries.find(x => x.id === eid); if (!e) return;
  const f = (k, label, type = 'text') => `<label class="field"><span>${label}</span><input name="${k}" type="${type}" value="${esc(e[k] ?? '')}" ${type === 'number' ? 'step="any"' : ''}></label>`;
  const sh = sheet(`<h3>${esc(e.text)}</h3><p class="lead">${esc(p.title)}</p>
    ${e.image ? `<img data-blob="${e.image}" style="width:100%;border-radius:16px;margin-bottom:12px">` : ''}
    <form id="ef">${f('text', 'What')}${f('sub', 'Detail')}${p.kind === 'log' || e.amount != null ? f('amount', 'Amount (' + (p.unit || '') + ')', 'number') : ''}${f('date', 'Date', 'date')}
    ${p.kind === 'tasks' || e.due ? f('due', 'Due', 'datetime-local') : ''}${p.kind === 'people' ? f('group', 'Group') + f('birthday', 'Birthday (MM-DD)') : ''}${e.url || p.kind === 'collection' ? f('url', 'Link', 'url') : ''}
    <div class="btns"><button class="btn" type="submit">Save</button><button class="btn danger" type="button" id="del">Delete</button></div></form>`);
  hydrateImgs(sh);
  sh.querySelector('#ef').onsubmit = async ev => {
    ev.preventDefault();
    for (const [k, v] of new FormData(ev.target)) { if (v === '') delete e[k]; else e[k] = k === 'amount' ? Number(v) : v; }
    p.updatedAt = Date.now(); await db.put('pages', p); closeOverlays(); render();
  };
  sh.querySelector('#del').onclick = async () => { if (!confirm('Delete this entry?')) return; p.entries = p.entries.filter(x => x.id !== eid); await db.put('pages', p); closeOverlays(); render(); };
}
async function pageMenu(p) {
  const spaces = await db.all('spaces');
  const sh = sheet(`<h3>${p.icon} ${esc(p.title)}</h3><p class="lead">${(p.entries || []).length} entries · ${p.kind}</p>
    <form id="pf"><label class="field"><span>Title</span><input name="title" value="${esc(p.title)}"></label>
    <label class="field"><span>Icon (emoji)</span><input name="icon" value="${esc(p.icon)}"></label>
    <label class="field"><span>Description</span><input name="description" value="${esc(p.description)}"></label>
    <label class="field"><span>Space</span><select name="spaceId">${spaces.map(s => `<option value="${s.id}" ${s.id === p.spaceId ? 'selected' : ''}>${esc(s.name)}</option>`).join('')}</select></label>
    <label class="field"><span>Kind</span><select name="kind">${['log', 'people', 'habits', 'tasks', 'collection', 'notes'].map(k => `<option ${k === p.kind ? 'selected' : ''}>${k}</option>`).join('')}</select></label>
    <label class="field"><span>Unit</span><input name="unit" value="${esc(p.unit)}" placeholder="₹, kcal, km…"></label>
    <div class="btns"><button class="btn">Save</button><button type="button" class="btn ghost" id="tidy">✨ Ask Pip to tidy</button><button type="button" class="btn danger" id="delp">Delete page</button></div></form>`);
  sh.querySelector('#pf').onsubmit = async ev => { ev.preventDefault(); Object.assign(p, Object.fromEntries(new FormData(ev.target))); p.updatedAt = Date.now(); await db.put('pages', p); closeOverlays(); render(); };
  sh.querySelector('#delp').onclick = async () => { if (!confirm(`Delete “${p.title}” and its ${(p.entries || []).length} entries? This can't be undone.`)) return; await db.del('pages', p.id); closeOverlays(); go('library', []); };
  sh.querySelector('#tidy').onclick = () => { closeOverlays(); $('#input').value = 'Tidy this page: merge duplicates, fix messy entries, and refresh the notes.'; send(); };
}
function newPageSheet(spaceId) {
  const sh = sheet(`<h3>New page</h3><p class="lead">Or just tell Pip — it makes pages on its own.</p><form id="np">
    <label class="field"><span>Title</span><input name="title" required placeholder="Gym, DSA prep, Goa trip…"></label>
    <label class="field"><span>Icon</span><input name="icon" value="📄"></label>
    <label class="field"><span>Kind</span><select name="kind"><option>notes</option><option>log</option><option>tasks</option><option>people</option><option>habits</option><option>collection</option></select></label>
    <label class="field"><span>Unit (for logs)</span><input name="unit" placeholder="₹"></label><button class="btn">Create</button></form>`);
  sh.querySelector('#np').onsubmit = async ev => {
    ev.preventDefault(); const f = Object.fromEntries(new FormData(ev.target));
    const p = { id: uid('p_'), spaceId, ...f, description: '', notes: '', entries: [], createdAt: Date.now(), updatedAt: Date.now() };
    await db.put('pages', p); closeOverlays(); openPage(p.id);
  };
}

/* ---------------- drawer ---------------- */
async function openDrawer() {
  const items = await db.all('items');
  const d = $('#drawer');
  d.innerHTML = `<h2>dump<em>ling</em> 🥟</h2><p class="sub">${items.length} memories · all on this phone</p>
    <button class="dl" data-a="import"><span class="ic">📥</span>Import WhatsApp / Instagram</button>
    <button class="dl" data-a="memory"><span class="ic">🧠</span>Memory (raw dumps)</button>
    <button class="dl" data-a="settings"><span class="ic">🧠</span>Brain & settings</button>
    <button class="dl" data-a="backup"><span class="ic">💾</span>Backup & restore</button>
    <button class="dl" data-a="clearchat"><span class="ic">🧹</span>Clear chat thread</button>
    <button class="dl" data-a="help"><span class="ic">💡</span>How to use</button>`;
  d.hidden = false; $('#scrim').hidden = false;
  d.querySelectorAll('[data-a]').forEach(b => (b.onclick = () => {
    closeOverlays();
    ({ import: importSheet, memory: memorySheet, settings: openSettings, backup: backupSheet, help: helpSheet,
      clearchat: async () => { if (confirm('Clear the chat thread? Your library and memories stay.')) { await db.clear('chat'); render(); } } })[b.dataset.a]();
  }));
}

function decodePair(code) {
  code = code.trim().replace(/^.*#pair=/, '');
  const j = JSON.parse(atob(code.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((code.length + 3) % 4)));
  if (!j.u || !j.t) throw new Error('bad code');
  return j;
}
async function pairWith(j) {
  settings = { ...settings, provider: 'agy', bridgeUrl: j.u, bridgeToken: j.t, beaconId: j.b || '' };
  await pip.saveSettings(settings);
  try { await pip.health(settings); toast('Pip’s brain is connected 🧠'); } catch (e) { toast('Paired, but the VM didn’t answer yet: ' + e.message, 5000); }
}
async function handlePair() {
  if (!location.hash.startsWith('#pair=')) return;
  const code = location.hash.slice(6); history.replaceState(null, '', location.pathname);
  try { await pairWith(decodePair(code)); } catch { toast('That pair link looks broken — run dumpling-pair again'); }
}

function openSettings() {
  const s = settings, agy = s.provider !== 'gemini';
  const origin = location.origin + location.pathname.replace(/[^/]*$/, '');
  const sh = sheet(`<h3>Pip’s brain</h3><p class="lead">Pip thinks with <b>Antigravity (agy)</b> on your own VM, signed in with your Google AI Pro. No API key, no bills.</p>
    <div class="card" style="padding:12px 14px"><div class="row" style="border:0;padding:4px 0"><span id="dot" style="width:10px;height:10px;border-radius:50%;background:#bbb;flex:none"></span>
      <div class="t"><b id="bstat">${pip.ready(s) ? (agy ? 'Checking your VM…' : 'Using Gemini API key') : 'Not connected'}</b><small id="bsub">${agy && s.bridgeUrl ? esc(new URL(s.bridgeUrl).host) : ''}</small></div></div></div>
    ${agy ? `<div class="note"><b>Set up once</b> — on your VM (Oracle), paste this and follow the 1 sign-in:<br>
      <code style="display:block;margin-top:6px;word-break:break-all;font-size:12px;background:#fff;padding:8px;border-radius:8px" id="cmd">curl -fsSL ${origin}brain.sh | APP=${origin.replace(/\/$/, '')} bash</code>
      <button class="pill-btn" id="copy" style="margin-top:8px">Copy command</button><br>It ends with a QR — scan it with this phone. That’s it.</div>
    <label class="field"><span>…or paste the pair code (needed on iPhone home-screen app)</span><input id="paircode" placeholder="eyJ1Ijoi…"></label>` : ''}
    <form id="sf">
    <label class="field"><span>Your name</span><input name="name" value="${esc(s.name)}" placeholder="Minhaj"></label>
    <label class="field"><span>Your name in WhatsApp/IG exports</span><input name="chatName" value="${esc(s.chatName)}" placeholder="same as above if blank"></label>
    ${agy ? `<label class="field"><span>Model</span><select name="agyModel" id="agyModel"><option value="">agy default</option>${s.agyModel ? `<option selected>${esc(s.agyModel)}</option>` : ''}</select><small><a href="#" id="loadAgy">Load models from agy</a></small></label>
    <label class="field"><span>Speed vs smarts</span><select name="effort">${['low', 'medium', 'high'].map(e => `<option ${e === s.effort ? 'selected' : ''}>${e}</option>`).join('')}</select><small>low = snappy filing. Bump it for gnarly questions.</small></label>
    <label class="field"><span>Voice language</span><select name="lang">${[['en-IN', 'English (India) / Hinglish'], ['hi-IN', 'Hindi'], ['en-US', 'English (US)'], ['ur-IN', 'Urdu']].map(([v, l]) => `<option value="${v}" ${v === (s.lang || 'en-IN') ? 'selected' : ''}>${l}</option>`).join('')}</select></label>` : ''}
    <details style="margin:4px 0 14px"><summary class="muted" style="font-size:13px">Advanced: use a Gemini API key instead</summary>
      <label class="field" style="margin-top:10px"><span>Brain</span><select name="provider"><option value="agy" ${agy ? 'selected' : ''}>agy on my VM</option><option value="gemini" ${!agy ? 'selected' : ''}>Gemini API key</option></select></label>
      <label class="field"><span>Gemini API key</span><input name="apiKey" type="password" value="${esc(s.apiKey)}" placeholder="AIza…" autocomplete="off"></label>
      <label class="field"><span>Gemini model</span><input name="model" value="${esc(s.model)}"></label></details>
    <div class="btns"><button class="btn">Save</button><button type="button" class="btn ghost" id="test">Test Pip</button></div></form>`);
  const form = sh.querySelector('#sf');
  const read = () => ({ ...settings, ...Object.fromEntries(new FormData(form)) });
  const setStat = (ok, t, sub) => { sh.querySelector('#dot').style.background = ok ? '#3f6b4f' : ok === false ? '#b03a2e' : '#bbb'; sh.querySelector('#bstat').textContent = t; if (sub != null) sh.querySelector('#bsub').textContent = sub; };
  if (agy && pip.ready(s)) pip.health(settings).then(h => setStat(true, 'Brain online', `${new URL(settings.bridgeUrl).host} · ${h.calls} thoughts${h.last_ms ? ' · last ' + (h.last_ms / 1000).toFixed(1) + 's' : ''}`))
    .catch(e => setStat(false, 'VM not answering', e.message));
  sh.querySelector('#copy') && (sh.querySelector('#copy').onclick = () => navigator.clipboard.writeText(sh.querySelector('#cmd').textContent).then(() => toast('Copied — paste it in your VM terminal')));
  sh.querySelector('#paircode') && (sh.querySelector('#paircode').onchange = async e => { try { await pairWith(decodePair(e.target.value)); closeOverlays(); render(); } catch { toast('That code doesn’t look right'); } });
  sh.querySelector('#loadAgy') && (sh.querySelector('#loadAgy').onclick = async ev => {
    ev.preventDefault(); ev.target.textContent = 'asking agy…';
    try { const ms = await pip.agyModels(settings); const cur = read().agyModel; $('#agyModel').innerHTML = '<option value="">agy default</option>' + ms.map(m => `<option ${m === cur ? 'selected' : ''}>${esc(m)}</option>`).join(''); ev.target.textContent = ms.length + ' models'; }
    catch (e) { ev.target.textContent = e.message; }
  });
  sh.querySelector('#test').onclick = async () => {
    const t0 = Date.now(); toast('Poking Pip…', 60000);
    try { const t = await pip.generate(read(), { system: 'Reply with one cheerful word and an emoji.', parts: [{ text: 'ping' }], json: false }); toast(`Pip: ${t.trim().slice(0, 60)}  (${((Date.now() - t0) / 1000).toFixed(1)}s)`, 5000); }
    catch (e) { toast('❌ ' + e.message, 6000); }
  };
  form.onsubmit = async ev => { ev.preventDefault(); settings = read(); await pip.saveSettings(settings); closeOverlays(); toast('Saved'); render(); };
}

function importSheet() {
  const sh = sheet(`<h3>Import your chats</h3><p class="lead">Pip reads exports from your phone. Nothing leaves the phone until Pip searches or digests it.</p>
    <div class="note"><b>WhatsApp:</b> open a chat → ⋮ → More → Export chat → <i>Without media</i> → share to Dumpling (Android) or save the file and pick it here.</div>
    <div class="note"><b>Instagram:</b> Settings → Accounts Center → Your information and permissions → Download your information → pick <b>Messages</b> (and Saved) → format <b>JSON</b>. When the zip arrives, pick it here.</div>
    <div class="note"><b>Anything else:</b> .txt, .md, .json, .csv notes — they all become searchable memory.</div>
    <button class="btn" id="pick">Choose files</button>`);
  sh.querySelector('#pick').onclick = () => $('#importPick').click();
}

async function importFlow(files) {
  const sh = sheet(`<h3>Reading…</h3><p class="lead" id="st">Opening ${files.length} file(s)</p>`);
  let parsed;
  try { parsed = await readFiles(files, m => (sh.querySelector('#st').textContent = m)); }
  catch (e) { sh.querySelector('#st').textContent = 'Could not read that: ' + e.message; return; }
  const chats = [...parsed.whatsapp.map(c => ({ ...c, src: 'whatsapp' })), ...parsed.instagram.map(c => ({ ...c, src: 'instagram' })), ...parsed.files.map(c => ({ ...c, src: 'file' }))]
    .filter(c => c.messages.length).sort((a, b) => b.messages.length - a.messages.length);
  if (!chats.length) { sh.querySelector('#st').textContent = 'Found nothing readable in there. For Instagram pick the JSON format.'; return; }
  sheet(`<h3>Found ${chats.length} chat${chats.length > 1 ? 's' : ''}</h3><p class="lead">Pick what goes into memory.</p>
    <div class="card" style="max-height:42vh;overflow:auto">${chats.map((c, i) => `<label class="row"><input type="checkbox" data-i="${i}" checked><div class="t"><b>${esc(c.name)}</b><small>${c.src} · ${c.messages.length.toLocaleString()} msgs</small></div></label>`).join('')}</div>
    <label class="row" style="border:0"><input type="checkbox" id="dig" ${pip.ready(settings) ? 'checked' : 'disabled'}><div class="t"><b>Let Pip read them</b><small>Pulls people, birthdays, plans, money into your Library. Takes a while on big chats.</small></div></label>
    <div class="prog" hidden><i></i></div><p class="lead" id="st2"></p>
    <div class="btns"><button class="btn" id="go">Save to memory</button><button class="btn ghost" id="stop" hidden>Stop</button></div>`);
  const sh2 = $('#sheet'); let stop = false;
  sh2.querySelector('#stop').onclick = () => (stop = true);
  sh2.querySelector('#go').onclick = async () => {
    const pickedIdx = [...sh2.querySelectorAll('[data-i]')].filter(x => x.checked).map(x => +x.dataset.i);
    const picked = pickedIdx.map(i => chats[i]);
    const items = toItems({ whatsapp: picked.filter(c => c.src === 'whatsapp'), instagram: picked.filter(c => c.src === 'instagram'), files: picked.filter(c => c.src === 'file') });
    const prog = sh2.querySelector('.prog'), bar = prog.querySelector('i'), st = sh2.querySelector('#st2');
    sh2.querySelector('#go').hidden = true; sh2.querySelector('#stop').hidden = false; prog.hidden = false;
    await db.putMany('items', items); pip.invalidateMem();
    st.textContent = `Saved ${items.length} memory chunks.`;
    if (pip.ready(settings)) {
      try { await pip.embedPending(settings, (a, b) => { bar.style.width = (a / b) * 50 + '%'; st.textContent = `Indexing for search… ${a}/${b}`; }); }
      catch (e) { st.textContent = 'Indexing paused (' + e.message + '). Keyword search still works; retry from Memory.'; }
    }
    if (sh2.querySelector('#dig').checked && pip.ready(settings)) {
      const batches = []; let cur = [], len = 0;
      for (const it of items) { if (len > 18000) { batches.push(cur); cur = []; len = 0; } cur.push(it.text); len += it.text.length; }
      if (cur.length) batches.push(cur);
      const learned = [];
      for (let i = 0; i < batches.length && !stop; i++) {
        st.textContent = `Pip is reading… ${i + 1}/${batches.length}`; bar.style.width = 50 + ((i + 1) / batches.length) * 50 + '%';
        try { const out = await pip.digest(settings, batches[i], picked.map(c => c.src).join('/')); await pip.applyOps(out.ops || []); if (out.reply) learned.push(out.reply); }
        catch (e) { st.textContent = 'Stopped: ' + e.message; break; }
      }
      if (learned.length) await db.put('chat', { id: uid('m_'), role: 'pip', text: `Read your imports 📚 ${learned.slice(0, 6).join(' ')}`, ts: Date.now() });
    }
    bar.style.width = '100%'; st.textContent = `Done. ${items.length} chunks in memory${stop ? ' (stopped early)' : ''}.`;
    sh2.querySelector('#stop').hidden = true; render();
  };
}

async function memorySheet() {
  const items = (await db.all('items')).sort((a, b) => b.ts - a.ts);
  const pending = items.filter(i => !i.vec && i.text).length;
  const sh = sheet(`<h3>Memory</h3><p class="lead">${items.length} raw dumps. Pip searches these when you ask things.</p>
    <input class="search-in" id="mq" placeholder="Search memory…">
    ${pending && settings.provider === 'gemini' ? `<button class="btn ghost" id="emb" style="margin-bottom:10px">Index ${pending} for smart search</button>` : ''}
    <div id="ml"></div>`);
  const list = (arr) => (sh.querySelector('#ml').innerHTML = arr.slice(0, 80).map(i => `<div class="card" style="padding:12px"><span class="tag">${i.source}</span><span class="tag">${new Date(i.ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: '2-digit' })}</span>${i.vec ? '' : '<span class="tag">not indexed</span>'}
    ${(i.imageIds || []).map(id => `<img data-blob="${id}" style="width:64px;height:64px;object-fit:cover;border-radius:10px;display:block;margin:6px 0">`).join('')}
    <div class="mem">${esc(i.text)}</div><button class="swipe-del" data-del="${i.id}">delete</button></div>`).join('') || '<div class="empty">Nothing</div>', hydrateImgs(sh),
    sh.querySelectorAll('[data-del]').forEach(b => (b.onclick = async () => { await db.del('items', b.dataset.del); pip.invalidateMem(); b.closest('.card').remove(); })));
  list(items);
  let t; sh.querySelector('#mq').oninput = e => { clearTimeout(t); t = setTimeout(async () => list(e.target.value.trim() ? await pip.searchMemory(settings, e.target.value, 40) : items), 350); };
  sh.querySelector('#emb') && (sh.querySelector('#emb').onclick = async ev => {
    if (settings.provider !== 'gemini' || !settings.apiKey) return toast('Smart (semantic) indexing needs the optional Gemini key. Keyword search works already.');
    try { await pip.embedPending(settings, (a, b) => (ev.target.textContent = `Indexing ${a}/${b}…`)); ev.target.textContent = 'All indexed ✓'; }
    catch (e) { ev.target.textContent = 'Paused: ' + e.message; }
  });
}

async function backupSheet() {
  const sh = sheet(`<h3>Backup</h3><p class="lead">Everything lives in this browser on this phone. Export a backup now and then — clearing site data deletes it.</p>
    <div class="btns"><button class="btn" id="exp">Export backup</button><button class="btn ghost" id="imp">Restore from file</button></div>
    <div class="note">Backups contain your private stuff in plain JSON. Keep them somewhere safe.</div>
    <div class="btns"><button class="btn danger" id="wipe">Wipe everything</button></div><input type="file" id="rf" accept=".json" hidden>`);
  sh.querySelector('#exp').onclick = async () => {
    const out = {};
    for (const s of ['items', 'pages', 'spaces', 'chat', 'kv']) out[s] = (await db.all(s)).map(x => (x.vec ? { ...x, vec: Array.from(x.vec) } : x));
    out.kv = out.kv.map(x => (x.k === 'settings' ? { k: 'settings', v: { ...x.v, apiKey: '' } } : x));
    out.blobs = [];
    for (const b of await db.all('blobs')) out.blobs.push({ id: b.id, type: b.blob.type, data: await pip.b64(b.blob) });
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([JSON.stringify(out)], { type: 'application/json' }));
    a.download = `dumpling-backup-${todayISO()}.json`; a.click();
  };
  sh.querySelector('#imp').onclick = () => sh.querySelector('#rf').click();
  sh.querySelector('#rf').onchange = async e => {
    const f = e.target.files[0]; if (!f) return;
    if (!confirm('Restore will merge this backup into the app. Continue?')) return;
    const j = JSON.parse(await f.text());
    for (const s of ['items', 'pages', 'spaces', 'chat']) await db.putMany(s, (j[s] || []).map(x => (x.vec ? { ...x, vec: new Float32Array(x.vec) } : x)));
    for (const b of j.blobs || []) { const bin = Uint8Array.from(atob(b.data), c => c.charCodeAt(0)); await db.put('blobs', { id: b.id, blob: new Blob([bin], { type: b.type }) }); }
    pip.invalidateMem(); toast('Restored ✓'); closeOverlays(); render();
  };
  sh.querySelector('#wipe').onclick = async () => {
    if (!confirm('Delete EVERYTHING in Dumpling on this phone — pages, memories, photos, chat, settings? This cannot be undone.')) return;
    await db.wipe(); location.reload();
  };
}

function helpSheet() {
  sheet(`<h3>How to use</h3><div class="notes">${md(`**Dump anything** in Chat: "paid 450 for petrol", a photo of the mess bill, "Ayaan's bday 3 Feb", or tap the mic and just talk. Pip files it into pages and updates every page it touches.

**Ask anything**: "what did Riya say about Goa?", "how much went on food this week?" — Pip searches your pages and imported chats.

**Page chats**: open a page and type — the bar says *About Expenses*, so Pip knows the context.

**Share into it (Android)**: install it (Chrome ⋮ → Add to Home screen / Install). Then share texts, links, reels, photos or a WhatsApp export straight to Dumpling.

**The brain**: Antigravity CLI (agy -p) on your VM, signed in with your Google AI Pro. If the VM reboots, the tunnel moves and the app finds it again by itself.

**Privacy**: pages, photos and chats live on this phone. Each message sends just the relevant bits through your tunnel to your VM and Google. Back up from the menu now and then.`)}</div>`);
}

/* ---------------- search ---------------- */
async function openSearch() {
  const sh = sheet(`<input class="search-in" id="q" placeholder="Search pages, entries, memories…" autofocus><div id="res"><p class="lead">Try a name, a place, an amount…</p></div>`);
  const q = sh.querySelector('#q'); setTimeout(() => q.focus(), 50);
  let t;
  q.oninput = () => { clearTimeout(t); t = setTimeout(run, 300); };
  async function run() {
    const v = q.value.trim().toLowerCase(), res = sh.querySelector('#res');
    if (!v) { res.innerHTML = ''; return; }
    const pages = await db.all('pages');
    const pm = pages.filter(p => (p.title + ' ' + p.description + ' ' + (p.notes || '')).toLowerCase().includes(v));
    const em = pages.flatMap(p => (p.entries || []).filter(e => JSON.stringify(e).toLowerCase().includes(v)).map(e => ({ p, e }))).slice(0, 30);
    res.innerHTML = (pm.length ? `<div class="sec-t">Pages</div><div class="pgrid">${pm.slice(0, 6).map(pcard).join('')}</div>` : '') +
      (em.length ? `<div class="sec-t">Entries</div><div class="card">${em.map(({ p, e }) => `<div class="row" data-page="${p.id}"><span>${p.icon}</span><div class="t"><b>${esc(e.text)}</b><small>${esc(p.title)}${e.date ? ' · ' + fmtDay(e.date) : ''}</small></div>${e.amount != null ? `<span class="v">${money(e.amount, p.unit)}</span>` : ''}</div>`).join('')}</div>` : '') +
      `<div class="sec-t">Memories</div><div id="mres"><p class="lead">Searching…</p></div>`;
    const mem = await pip.searchMemory(settings, q.value, 15);
    const mr = sh.querySelector('#mres'); if (!mr) return;
    mr.innerHTML = mem.map(i => `<div class="card" style="padding:12px"><span class="tag">${i.source}</span><span class="tag">${new Date(i.ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: '2-digit' })}</span><div class="mem">${esc(i.text)}</div></div>`).join('') || '<p class="lead">No memories match.</p>';
  }
}

/* ---------------- share target (Android) ---------------- */
async function handleShare() {
  if (!new URLSearchParams(location.search).has('share') || !('caches' in window)) return;
  history.replaceState(null, '', location.pathname);
  const c = await caches.open('share-inbox');
  const base = new URL('share-inbox/', location.href).href;
  const metaR = await c.match(base + 'meta'); if (!metaR) return;
  const meta = await metaR.json(); const files = [];
  for (let i = 0; i < meta.n; i++) {
    const r = await c.match(base + 'file-' + i); if (!r) continue;
    const blob = await r.blob(); files.push(new File([blob], decodeURIComponent(r.headers.get('x-name') || 'shared'), { type: blob.type }));
  }
  for (const k of await c.keys()) await c.delete(k);
  const imgs = files.filter(f => f.type.startsWith('image/')), docs = files.filter(f => !f.type.startsWith('image/'));
  for (const f of imgs) S.atts.push(await shrink(f));
  $('#input').value = [meta.title, meta.text, meta.url].filter(Boolean).filter((v, i, a) => a.indexOf(v) === i).join('\n');
  S.tab = 'chat'; renderAtts();
  if (docs.length) setTimeout(() => importFlow(docs), 300);
}

boot();
