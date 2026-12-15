// Turn exports (WhatsApp .txt/.zip, Instagram "Download your information" JSON/.zip, plain files) into memory items.
import { uid } from './db.js';

// Instagram JSON stores UTF-8 bytes as latin1 escapes ("Ã°Å¸Ëœâ€š" → 😂). Undo that.
const fixIG = s => { try { return decodeURIComponent(escape(s)); } catch { return s; } };

/* WhatsApp: Android  "12/11/24, 9:41 pm - Ayaan: hey"
             iOS      "[12/11/24, 9:41:22 PM] Ayaan: hey"  */
const WA = /^‎?\[?(\d{1,4})[\/.\-](\d{1,2})[\/.\-](\d{1,4}),?\s+(\d{1,2}):(\d{2})(?::(\d{2}))?\s*([apAP]\.?\s?[mM]\.?)?\]?\s*[-–]?\s*([^:]{1,60}?):\s([\s\S]*)$/;
const WA_SYS = /^‎?\[?(\d{1,4})[\/.\-](\d{1,2})[\/.\-](\d{1,4}),?\s+(\d{1,2}):(\d{2})/;

export function parseWhatsApp(txt, fileName = '') {
  const lines = txt.replace(/\r/g, '').split('\n');
  const raw = [];
  for (const line of lines) {
    const m = line.match(WA);
    if (m) raw.push({ m, text: m[9] });
    else if (WA_SYS.test(line)) continue; // "Messages are end-to-end encrypted" etc.
    else if (raw.length) raw[raw.length - 1].text += '\n' + line;
  }
  // day-first or month-first? If any first number > 12 it's day-first; default day-first (India).
  const monthFirst = raw.some(r => +r.m[2] > 12) && !raw.some(r => +r.m[1] > 12 && +r.m[1] < 32);
  const msgs = raw.map(({ m, text }) => {
    let [a, b, c] = [+m[1], +m[2], +m[3]];
    let y, mo, d;
    if (m[1].length === 4) [y, mo, d] = [a, b, c]; else { y = c < 100 ? 2000 + c : c; [d, mo] = monthFirst ? [b, a] : [a, b]; }
    let h = +m[4]; const ap = (m[7] || '').toLowerCase().replace(/[.\s]/g, '');
    if (ap === 'pm' && h < 12) h += 12; if (ap === 'am' && h === 12) h = 0;
    const t = text.replace(/‎/g, '').trim();
    return { ts: new Date(y, mo - 1, d, h, +m[5]).getTime(), sender: m[8].replace(/‎/g, '').trim(), text: t };
  }).filter(x => x.text && !/^<(Media omitted|attached:)|^(image|video|sticker|audio|GIF) omitted$|^This message was deleted$|^You deleted this message$/i.test(x.text));
  const name = (fileName.match(/WhatsApp Chat (?:with|-)\s*(.+?)(?:\.txt|\.zip)?$/i) || [])[1] || guessName(msgs) || 'WhatsApp chat';
  return [{ name: name.trim(), messages: msgs }];
}
const guessName = msgs => { const c = {}; msgs.forEach(m => (c[m.sender] = (c[m.sender] || 0) + 1)); return Object.keys(c).slice(0, 3).join(', '); };

export function parseInstagramThread(json) {
  const j = typeof json === 'string' ? JSON.parse(json) : json;
  if (!j.messages) return null;
  const name = fixIG(j.title || (j.participants || []).map(p => p.name).join(', ') || 'Instagram DM');
  const messages = j.messages.map(m => {
    let text = m.content ? fixIG(m.content) : '';
    if (!text && m.share?.link) text = `[shared] ${m.share.link}${m.share.share_text ? ' — ' + fixIG(m.share.share_text) : ''}`;
    if (!text && m.share?.original_content_owner) text = `[shared a post by ${fixIG(m.share.original_content_owner)}]`;
    return { ts: m.timestamp_ms, sender: fixIG(m.sender_name || '?'), text };
  }).filter(m => m.text && !/^(Liked a message|Reacted .* to your message)$/i.test(m.text)).sort((a, b) => a.ts - b.ts);
  return { name, messages };
}

// Saved posts / liked posts / comments in IG export → a flat list of "things I saved"
function parseInstagramOther(path, j) {
  const out = [];
  const walk = (o, depth = 0) => {
    if (!o || depth > 6) return;
    if (Array.isArray(o)) return o.forEach(x => walk(x, depth + 1));
    if (typeof o === 'object') {
      const href = o.href || o.string_map_data?.['Saved on']?.href || o.string_list_data?.[0]?.href;
      const title = o.title || o.value;
      const ts = (o.timestamp || o.string_map_data?.['Saved on']?.timestamp || o.string_list_data?.[0]?.timestamp || 0) * 1000;
      if (href || (title && typeof title === 'string' && title.length > 3)) out.push({ ts: ts || Date.now(), sender: 'me', text: `${title ? fixIG(String(title)) + ' ' : ''}${href || ''}`.trim() });
      Object.values(o).forEach(v => typeof v === 'object' && walk(v, depth + 1));
    }
  };
  walk(j);
  return out.length ? { name: 'Instagram · ' + path.split('/').pop().replace('.json', '').replace(/_/g, ' '), messages: out } : null;
}

export async function readFiles(files, onStatus) {
  const result = { whatsapp: [], instagram: [], files: [] };
  for (const f of files) {
    const name = f.name || 'shared';
    if (/\.zip$/i.test(name) || f.type === 'application/zip') {
      if (!window.JSZip) throw new Error('Zip support is still loading — try again in a sec.');
      onStatus && onStatus(`Unzipping ${name}…`);
      const zip = await window.JSZip.loadAsync(f);
      const entries = Object.values(zip.files).filter(e => !e.dir);
      const isIG = entries.some(e => /messages\/inbox\/.+\/message_\d+\.json$/.test(e.name));
      if (isIG) {
        const threads = {};
        for (const e of entries) {
          if (/messages\/(inbox|message_requests)\/.+\/message_\d+\.json$/.test(e.name)) {
            const t = parseInstagramThread(await e.async('string'));
            if (t) { const k = e.name.split('/').slice(-2, -1)[0]; (threads[k] ||= { name: t.name, messages: [] }).messages.push(...t.messages); }
          } else if (/(saved_posts|saved_collections|liked_posts|post_comments)[^/]*\.json$/.test(e.name)) {
            const o = parseInstagramOther(e.name, JSON.parse(await e.async('string'))); if (o) result.instagram.push(o);
          }
        }
        Object.values(threads).forEach(t => { t.messages.sort((a, b) => a.ts - b.ts); result.instagram.push(t); });
        continue;
      }
      const chatTxt = entries.find(e => /\.txt$/i.test(e.name) && /chat/i.test(e.name)) || entries.find(e => /\.txt$/i.test(e.name));
      if (chatTxt) result.whatsapp.push(...parseWhatsApp(await chatTxt.async('string'), name));
      continue;
    }
    const text = await f.text();
    if (/\.json$/i.test(name) || f.type === 'application/json') {
      try {
        const j = JSON.parse(text);
        const t = parseInstagramThread(j);
        if (t) { result.instagram.push(t); continue; }
        const o = parseInstagramOther(name, j); if (o) { result.instagram.push(o); continue; }
      } catch {}
    }
    if (WA.test(text.split('\n').find(l => l.trim()) || '') || /WhatsApp/i.test(name)) { result.whatsapp.push(...parseWhatsApp(text, name)); continue; }
    result.files.push({ name, messages: [{ ts: f.lastModified || Date.now(), sender: 'me', text }] });
  }
  return result;
}

// Group messages into searchable chunks (~1.4k chars, never across a 6h silence).
export function toItems(parsed) {
  const items = [];
  const push = (source, chat, buf) => {
    if (!buf.length) return;
    const d = new Date(buf[0].ts).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' });
    const body = buf.map(m => `${m.sender}: ${m.text}`).join('\n');
    items.push({ id: uid('i_'), type: 'import', source, meta: { chat }, ts: buf[0].ts, text: `${source === 'whatsapp' ? 'WhatsApp' : source === 'instagram' ? 'Instagram' : 'File'} · ${chat} · ${d}\n${body}` });
  };
  for (const [source, list] of [['whatsapp', parsed.whatsapp], ['instagram', parsed.instagram], ['file', parsed.files]]) {
    for (const c of list) {
      if (source === 'file') {
        const t = c.messages[0].text;
        for (let i = 0; i < t.length; i += 1500) items.push({ id: uid('i_'), type: 'import', source, meta: { chat: c.name }, ts: c.messages[0].ts, text: `File · ${c.name}\n${t.slice(i, i + 1600)}` });
        continue;
      }
      let buf = [], len = 0;
      for (const m of c.messages) {
        if (buf.length && (len > 1400 || m.ts - buf[buf.length - 1].ts > 6 * 3600e3)) { push(source, c.name, buf); buf = []; len = 0; }
        buf.push(m); len += m.text.length + m.sender.length + 3;
      }
      push(source, c.name, buf);
    }
  }
  return items;
}
