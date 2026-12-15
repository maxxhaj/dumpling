// Tiny "where is my brain right now" registry. Stores only the tunnel URL (never your token or data).
import { put, head } from '@vercel/blob';
import crypto from 'node:crypto';

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
  const id = String(req.query.id || body.id || '').replace(/[^\w-]/g, '').slice(0, 64);
  if (id.length < 8) return res.status(400).json({ error: 'id' });
  const path = `beacons/${id}.json`;
  let cur = null;
  try { const h = await head(path); cur = await (await fetch(`${h.url}?v=${Date.now()}`, { cache: 'no-store' })).json(); } catch {}
  if (req.method === 'GET') return cur ? res.json({ url: cur.url, at: cur.at }) : res.status(404).json({ error: 'unknown' });
  if (req.method !== 'POST') return res.status(405).end();
  const { secret, url } = body;
  if (!secret || !/^https:\/\/[a-z0-9-]+\.trycloudflare\.com$/.test(url || '')) return res.status(400).json({ error: 'bad' });
  const hash = crypto.createHash('sha256').update(String(secret)).digest('hex');
  if (cur && cur.h !== hash) return res.status(403).json({ error: 'not yours' });
  await put(path, JSON.stringify({ url, h: hash, at: Date.now() }), {
    access: 'public', addRandomSuffix: false, allowOverwrite: true, contentType: 'application/json', cacheControlMaxAge: 60,
  });
  res.json({ ok: true });
}
