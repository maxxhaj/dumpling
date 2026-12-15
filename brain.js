// Pip — the brain. Default: your own VM running `agy -p` on your Google AI Pro login (via bridge.py).
// Optional: a Gemini API key straight from the phone.
import { db, uid } from './db.js';

const API = 'https://generativelanguage.googleapis.com/v1beta';
export const DEFAULTS = { name: '', chatName: '', provider: 'agy', bridgeUrl: '', bridgeToken: '', beaconId: '', agyModel: '', effort: 'low',
  apiKey: '', model: 'gemini-3.6-flash', embedModel: 'gemini-embedding-001' };
export const ready = s => (s.provider === 'gemini' ? !!s.apiKey : !!(s.bridgeUrl && s.bridgeToken));
const useGemini = s => s.provider === 'gemini' && s.apiKey;

/* ---------- agy bridge ---------- */
async function bridgeFetch(s, path, opts = {}, healed = false) {
  const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), opts.timeout || 240000);
  try {
    const r = await fetch(s.bridgeUrl.replace(/\/$/, '') + path, { ...opts, signal: ctl.signal,
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + s.bridgeToken, ...(opts.headers || {}) } });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) { const e = new Error(j.error || `brain said ${r.status}`); e.status = r.status; throw e; }
    return j;
  } catch (e) {
    // tunnel moved (VM reboot)? ask the beacon where the brain lives now, retry once
    if (!healed && s.beaconId && (e.name === 'TypeError' || e.name === 'AbortError' || e.status === 530 || e.status === 502 && !e.message.includes('agy'))) {
      const nu = await locate(s);
      if (nu && nu !== s.bridgeUrl) { s.bridgeUrl = nu; await saveSettings(s); return bridgeFetch(s, path, opts, true); }
    }
    if (e.name === 'AbortError') throw new Error('Pip took too long (VM asleep?)');
    if (e.name === 'TypeError') throw new Error('Can’t reach your brain VM');
    throw e;
  } finally { clearTimeout(t); }
}
export async function locate(s) {
  try { const r = await fetch('api/beacon?id=' + encodeURIComponent(s.beaconId), { cache: 'no-store' }); if (r.ok) return (await r.json()).url; } catch {}
  return null;
}
export const health = s => bridgeFetch(s, '/health', { timeout: 12000 });
export const agyModels = async s => (await bridgeFetch(s, '/v1/models', { timeout: 70000 })).models || [];

export async function settings() { return { ...DEFAULTS, ...(await db.kv('settings') || {}) }; }
export async function saveSettings(s) { await db.kv('settings', s); }

const today = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD local

async function call(path, body, s, retry = 2) {
  const r = await fetch(`${API}/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-goog-api-key': s.apiKey },
    body: JSON.stringify(body),
  });
  if (r.status === 429 || r.status >= 500) {
    if (retry > 0) { await new Promise(z => setTimeout(z, (3 - retry) * 4000 + 1500)); return call(path, body, s, retry - 1); }
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) { const e = new Error(j.error?.message || `Gemini said ${r.status}`); e.status = r.status; throw e; }
  return j;
}

export async function listModels(s) {
  const r = await fetch(`${API}/models?pageSize=200`, { headers: { 'x-goog-api-key': s.apiKey } });
  const j = await r.json();
  if (!r.ok) throw new Error(j.error?.message || 'Could not list models');
  return (j.models || []).map(m => ({ id: m.name.replace('models/', ''), label: m.displayName, methods: m.supportedGenerationMethods || [] }));
}

function pickFlash(models) {
  const ok = models.filter(m => m.methods.includes('generateContent') && /flash/.test(m.id) && !/(lite|image|tts|live|audio|transcribe|omni|exp)/.test(m.id));
  const ver = id => parseFloat((id.match(/gemini-(\d+(?:\.\d+)?)/) || [0, 0])[1]);
  ok.sort((a, b) => ver(b.id) - ver(a.id) || a.id.includes('preview') - b.id.includes('preview'));
  return ok[0]?.id;
}

export async function generate(s, opts) {
  if (!useGemini(s)) return agyGenerate(s, opts);
  return geminiGenerate(s, opts);
}
async function agyGenerate(s, { system, parts, json = true }) {
  const images = [], text = [];
  for (const p of parts) {
    if (p.inline_data?.mime_type?.startsWith('image/')) images.push({ mime: p.inline_data.mime_type, data: p.inline_data.data });
    else if (p.text) text.push(p.text);
  }
  const prompt = text.join('\n\n') + (json ? '\n\nRespond with ONLY the JSON object. No code fences, no commentary.' : '');
  const r = await bridgeFetch(s, '/v1/generate', { method: 'POST', body: JSON.stringify({ system, prompt, images, model: s.agyModel || undefined, effort: s.effort || undefined }) });
  const out = String(r.text || '').replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
  return json ? parseJSON(out) : out;
}
async function geminiGenerate(s, { system, parts, json = true, temperature = 0.4 }) {
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts }],
    generationConfig: { temperature, ...(json ? { responseMimeType: 'application/json' } : {}) },
  };
  let j;
  try { j = await call(`models/${s.model}:generateContent`, body, s); }
  catch (e) {
    if (e.status === 404 || /not found|not supported/i.test(e.message)) {
      const m = pickFlash(await listModels(s));
      if (!m) throw e;
      s.model = m; await saveSettings(s);
      j = await call(`models/${s.model}:generateContent`, body, s);
    } else throw e;
  }
  const text = (j.candidates?.[0]?.content?.parts || []).filter(p => !p.thought && p.text).map(p => p.text).join('');
  if (!json) return text;
  return parseJSON(text);
}

function parseJSON(t) {
  try { return JSON.parse(t); } catch {}
  const m = t.match(/\{[\s\S]*\}/);
  if (m) try { return JSON.parse(m[0]); } catch {}
  return { reply: t, ops: [] };
}

/* ---------- embeddings + memory search ---------- */
export async function embed(s, texts, task = 'RETRIEVAL_DOCUMENT') {
  const out = [];
  for (let i = 0; i < texts.length; i += 100) {
    const batch = texts.slice(i, i + 100);
    const j = await call(`models/${s.embedModel}:batchEmbedContents`, {
      requests: batch.map(t => ({ model: `models/${s.embedModel}`, content: { parts: [{ text: t.slice(0, 7000) }] }, taskType: task, outputDimensionality: 768 })),
    }, s, 4);
    for (const e of j.embeddings) out.push(normalize(new Float32Array(e.values)));
  }
  return out;
}
function normalize(v) { let n = 0; for (const x of v) n += x * x; n = Math.sqrt(n) || 1; for (let i = 0; i < v.length; i++) v[i] /= n; return v; }
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const toks = t => (t.toLowerCase().match(/[\p{L}\p{N}]{2,}/gu) || []);

let memCache = null, bm = null;
export function invalidateMem() { memCache = null; bm = null; }
async function memory() { if (!memCache) memCache = (await db.all('items')).sort((a, b) => b.ts - a.ts); return memCache; }
function bm25Index(items) {
  const df = new Map(); let total = 0;
  const docs = items.map(it => { const t = toks(it.text); total += t.length; const tf = new Map(); for (const w of t) tf.set(w, (tf.get(w) || 0) + 1); for (const w of tf.keys()) df.set(w, (df.get(w) || 0) + 1); return { tf, len: t.length }; });
  return { docs, df, avg: total / Math.max(1, items.length), n: items.length };
}

export async function searchMemory(s, query, k = 12) {
  const items = await memory();
  if (!items.length) return [];
  bm ||= bm25Index(items);
  const q = [...new Set(toks(query))];
  const kw = bm.docs.map(d => {
    let sc = 0;
    for (const w of q) { const f = d.tf.get(w); if (!f) continue; const idf = Math.log(1 + (bm.n - bm.df.get(w) + 0.5) / (bm.df.get(w) + 0.5)); sc += idf * (f * 2.2) / (f + 1.2 * (0.25 + 0.75 * d.len / bm.avg)); }
    return sc;
  });
  const maxKw = Math.max(...kw, 1e-9);
  let qv = null;
  if (useGemini(s) && items.some(i => i.vec)) { try { [qv] = await embed(s, [query], 'RETRIEVAL_QUERY'); } catch {} }
  const scored = items.map((it, i) => ({ it, score: (qv && it.vec ? dot(qv, it.vec) : 0) + (qv ? 0.35 : 1) * kw[i] / maxKw }));
  return scored.filter(x => x.score > (qv ? 0.3 : 0.08)).sort((a, b) => b.score - a.score).slice(0, k).map(x => x.it);
}

export async function embedPending(s, onProg) {
  if (!useGemini(s)) return 0;
  const items = (await db.all('items')).filter(i => !i.vec && i.text);
  for (let i = 0; i < items.length; i += 100) {
    const b = items.slice(i, i + 100);
    const vs = await embed(s, b.map(x => x.text));
    b.forEach((x, j) => (x.vec = vs[j]));
    await db.putMany('items', b);
    onProg && onProg(Math.min(i + 100, items.length), items.length);
  }
  invalidateMem();
  return items.length;
}

/* ---------- the library, as Pip sees it ---------- */
async function libraryIndex(focusPageId) {
  const [pages, spaces] = await Promise.all([db.all('pages'), db.all('spaces')]);
  const sp = Object.fromEntries(spaces.map(x => [x.id, x.name]));
  const lines = pages.sort((a, b) => b.updatedAt - a.updatedAt).map(p => {
    const full = p.id === focusPageId;
    const ents = (p.entries || []).slice(full ? -200 : -6).map(e =>
      `    - [${e.id}] ${e.text}${e.sub ? ' · ' + e.sub : ''}${e.date ? ' · ' + e.date : ''}${e.amount != null ? ' · ' + e.amount + (p.unit || '') : ''}${e.due ? ' · due ' + e.due : ''}${e.done ? ' · done' : ''}${e.group ? ' · group ' + e.group : ''}${e.birthday ? ' · bday ' + e.birthday : ''}${e.url ? ' · ' + e.url : ''}`).join('\n');
    return `- id:${p.id} | space:${sp[p.spaceId] || '?'} | ${p.icon || ''} ${p.title} | kind:${p.kind}${p.unit ? ' | unit:' + p.unit : ''} | ${p.description || ''} | ${(p.entries || []).length} entries${p.notes ? '\n    notes: ' + p.notes.slice(0, full ? 3000 : 240).replace(/\n/g, ' ') : ''}${ents ? '\n' + ents : ''}`;
  });
  return { text: lines.join('\n') || '(library is empty)', spaces: spaces.map(x => x.name) };
}

const SCHEMA = `Return ONLY JSON:
{
 "heard": "verbatim transcript if the user sent a voice note, else omit",
 "reply": "short reply to the user. Link pages as [[PAGE_ID|label]] (use the ref for new pages).",
 "ops": [
  {"op":"create_page","ref":"new1","space":"Personal","title":"Expenses","icon":"💸","kind":"log","unit":"₹","description":"one line"},
  {"op":"add_entry","page":"PAGE_ID or ref","text":"Lunch at Dhaba","sub":"Food","date":"YYYY-MM-DD","amount":190,"due":"YYYY-MM-DDTHH:MM","done":false,"group":"Family","birthday":"MM-DD","url":"https://…","image":true},
  {"op":"update_entry","page":"PAGE_ID","entry":"ENTRY_ID","set":{"done":true}},
  {"op":"delete_entry","page":"PAGE_ID","entry":"ENTRY_ID"},
  {"op":"set_notes","page":"PAGE_ID","notes":"markdown — the full, updated notes for this page"},
  {"op":"habit_check","page":"PAGE_ID","entry":"ENTRY_ID","date":"YYYY-MM-DD","done":true}
 ]
}
Omit entry fields that don't apply. Page kinds:
- log: things with numbers over time (money, calories, km, hours). Entries need amount + date. Set unit.
- people: one entry per person. text=name, sub=relation/what they are to the user, group=Family/Friends/College/Work…, birthday=MM-DD if known.
- habits: one entry per habit; sub=target ("10 min"). Use habit_check to mark a day.
- tasks: to-dos, deadlines, events, classes. due = date or datetime. done when finished.
- collection: saved stuff — links, reels, recipes, posts, photos, books. url when there is one; image:true to attach the photo the user just sent.
- notes: knowledge about a topic. Keep the important stuff in notes (markdown), facts as entries.`;

function systemPrompt(s, idx) {
  return `You are Pip, the brain inside "Dumpling" — ${s.name || 'the user'}'s private dump-everything app. They throw anything at you (thoughts, photos, screenshots, voice notes, chats, links, private stuff). Your job: file it into their Library so they never have to organise anything, and answer questions using everything they've ever given you.

Today is ${today()} (${new Date().toLocaleDateString('en-US', { weekday: 'long' })}), local time ${new Date().toTimeString().slice(0, 5)}.
Spaces: ${idx.spaces.join(', ')}. You may put a page in a new space name if nothing fits.

LIBRARY (pages and their latest entries):
${idx.text}

How to file:
- Prefer adding to an existing page. Create a page only when it's a genuinely new area. Good page titles are plain: "Expenses", "People", "Gym", "DSA prep", "Recipes", "Trip to Goa".
- One message can touch several pages (lunch photo → Expenses AND Nutrition). Update every page it affects.
- Relative dates ("tomorrow", "next Fri") → resolve to real dates. Default currency ₹ unless the user says otherwise.
- Photos: read them properly (receipts, screenshots, food, whiteboards, tickets) and extract the useful details.
- Keep notes pages current with set_notes when something durable is learned (send the full updated notes).
- If it's just a question, ops = [] and answer from the library + memories. Mention where an answer came from when it's from a chat ("from your WhatsApp with Ayaan, 3 Nov").
- Never make up facts. If you don't know, say so briefly.

Voice: casual, warm, a little playful, short. 1–3 sentences unless they ask for more. No bullet-point essays. Light markdown is ok (**bold**, lists).

${SCHEMA}`;
}

export async function think(s, { text, images = [], audio, focusPageId, history }) {
  const idx = await libraryIndex(focusPageId);
  const mems = text ? await searchMemory(s, text, 10) : [];
  const parts = [];
  if (history?.length) parts.push({ text: 'Recent chat:\n' + history.map(m => `${m.role === 'me' ? 'User' : 'Pip'}: ${m.text}`).join('\n') });
  if (mems.length) parts.push({ text: 'Possibly relevant memories (raw dumps / chat exports):\n' + mems.map(m => `• (${m.source}${m.meta?.chat ? ' · ' + m.meta.chat : ''} · ${new Date(m.ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}) ${m.text.slice(0, 1200)}`).join('\n') });
  if (focusPageId) parts.push({ text: `The user is looking at page id:${focusPageId}. Their message is about that page.` });
  for (const im of images) parts.push({ inline_data: { mime_type: im.type || 'image/jpeg', data: await b64(im) } });
  if (audio && useGemini(s)) parts.push({ inline_data: { mime_type: audio.type || 'audio/wav', data: await b64(audio) } }, { text: '(The user sent the voice note above.)' });
  parts.push({ text: 'User: ' + (text || (images.length ? '(sent a photo)' : '(voice note)')) });
  return generate(s, { system: systemPrompt(s, idx), parts });
}

export async function digest(s, chunks, label) {
  const idx = await libraryIndex();
  const me = s.chatName || s.name || 'the user';
  const sys = systemPrompt(s, idx) + `\n\nSPECIAL TASK: below are raw excerpts from ${me}'s own ${label} export. "${me}" (or "You"/"Me") is the user. Extract only durable, useful facts about their life into the library: people they talk to (relation, group, birthdays), plans/commitments/deadlines with dates, money owed or paid, important info they'd want later, things they saved or recommended. Skip small talk. reply = one line saying what you picked up.`;
  return generate(s, { system: sys, parts: [{ text: chunks.join('\n\n---\n\n') }], temperature: 0.2 });
}

export async function brief(s) {
  const idx = await libraryIndex();
  return generate(s, {
    json: false, temperature: 0.6,
    system: `You are Pip inside ${s.name || 'the user'}'s app. Today is ${today()}, ${new Date().toTimeString().slice(0, 5)}. Write a tiny brief for right now: 2–4 short lines, what's coming up, anything due or overdue, birthdays soon, one nudge if useful. Casual, a little playful, no headings, no fluff. If the library is empty, invite them to dump something.`,
    parts: [{ text: idx.text }],
  });
}

/* ---------- apply Pip's edits to the library ---------- */
export async function applyOps(ops = [], ctx = {}) {
  const pages = Object.fromEntries((await db.all('pages')).map(p => [p.id, p]));
  const spaces = await db.all('spaces');
  const refs = {}, touched = new Set();
  const spaceId = name => {
    let sp = spaces.find(x => x.name.toLowerCase() === String(name || 'Personal').toLowerCase());
    if (!sp) { sp = { id: uid('s_'), name: name || 'Personal', icon: '✦', blurb: '', order: spaces.length }; spaces.push(sp); db.put('spaces', sp); }
    return sp.id;
  };
  const findPage = key => {
    if (!key) return null;
    if (refs[key]) return pages[refs[key]];
    if (pages[key]) return pages[key];
    return Object.values(pages).find(p => p.title.toLowerCase() === String(key).toLowerCase()) || null;
  };
  for (const op of ops) {
    try {
      if (op.op === 'create_page') {
        const existing = Object.values(pages).find(p => p.title.toLowerCase() === String(op.title).toLowerCase());
        if (existing) { refs[op.ref] = existing.id; continue; }
        const p = { id: uid('p_'), spaceId: spaceId(op.space), title: op.title || 'Untitled', icon: op.icon || '📄', kind: op.kind || 'notes', unit: op.unit || '', description: op.description || '', notes: '', entries: [], createdAt: Date.now(), updatedAt: Date.now() };
        pages[p.id] = p; refs[op.ref || p.title] = p.id; touched.add(p.id);
        continue;
      }
      const p = findPage(op.page);
      if (!p) continue;
      p.entries ||= [];
      if (op.op === 'add_entry') {
        const e = { id: uid('e_') };
        for (const k of ['text', 'sub', 'date', 'amount', 'due', 'done', 'group', 'birthday', 'url']) if (op[k] != null && op[k] !== '') e[k] = op[k];
        if (e.amount != null) e.amount = Number(e.amount);
        if (op.image && ctx.imageId) e.image = ctx.imageId;
        if (!e.date && p.kind === 'log') e.date = today();
        e.src = ctx.itemId; e.at = Date.now();
        p.entries.push(e);
      } else if (op.op === 'update_entry') {
        const e = p.entries.find(x => x.id === op.entry); if (e) Object.assign(e, op.set || {});
      } else if (op.op === 'delete_entry') {
        p.entries = p.entries.filter(x => x.id !== op.entry);
      } else if (op.op === 'set_notes') {
        p.notes = op.notes || '';
      } else if (op.op === 'habit_check') {
        const e = p.entries.find(x => x.id === op.entry); if (e) { e.log ||= {}; e.log[op.date || today()] = op.done !== false; }
      }
      p.updatedAt = Date.now(); touched.add(p.id);
    } catch (err) { console.warn('op failed', op, err); }
  }
  await db.putMany('pages', [...touched].map(id => pages[id]));
  return { refs, touched: [...touched] };
}

export function b64(blob) {
  return new Promise(res => { const r = new FileReader(); r.onload = () => res(String(r.result).split(',')[1]); r.readAsDataURL(blob); });
}
