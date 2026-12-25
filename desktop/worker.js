/* The desktop site's server (Cloudflare Worker). The page itself is web/, served as plain files; this answers the rest:
     /region.js      the cities there are and the one in use, as the app's Web.java does (kept in a cookie here)
     /data/...       the map data, from R2, in pieces when asked
     /relay          a phone's snapshot on its way to a computer (see Slot below)
     /.well-known/assetlinks.json   says the Android app may open this site's /go links by itself
   It keeps no logs and no accounts. Set up in wrangler.jsonc; put online with tools/deploy-desktop.sh. */
import { DurableObject } from 'cloudflare:workers';

const MAX = 32 * 1024 * 1024;     // the biggest snapshot: some thousands of hours of riding
const LIFE = 10 * 60 * 1000;      // how long a code on the screen works, and the longest anything's kept
const CHUNK = 1024 * 1024;        // a row in the slot's own database holds 2 MB at most
const HEAD = { 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'same-origin' };
const say = (status, body = null, h = {}) => new Response(body, { status, headers: { ...HEAD, 'Cache-Control': 'no-store', ...h } });
const json = (o, status = 200) => say(status, JSON.stringify(o), { 'Content-Type': 'application/json' });
const hex = (n) => [...crypto.getRandomValues(new Uint8Array(n))].map((b) => b.toString(16).padStart(2, '0')).join('');

/* One go at sending a phone's rides to a computer. The computer opens it and shows its id, with a key, as a QR code; the phone
   sends one encrypted lump; the computer takes it, once, and it's gone. The key is never sent here, so there's nothing to read.
   `take` is the computer's own ticket: it isn't in the QR code, so a photo of the screen can't collect. */
export class Slot extends DurableObject {
  constructor(ctx, env) { super(ctx, env); this.sql = ctx.storage.sql; this.wait = new Set(); }
  async open() {
    const take = hex(16); await this.ctx.storage.put({ take, till: Date.now() + LIFE }); await this.ctx.storage.setAlarm(Date.now() + LIFE); return take;
  }
  async alive() { const till = await this.ctx.storage.get('till'); return !!till && Date.now() < till; }
  async fetch(req) {
    if (!(await this.alive())) return say(404);
    if (req.method === 'PUT') {
      if (this.busy || await this.ctx.storage.get('size')) return say(409);     // one lump per code
      this.busy = true;
      try {
        this.sql.exec('CREATE TABLE IF NOT EXISTS part (n INTEGER PRIMARY KEY, b BLOB)'); this.sql.exec('DELETE FROM part');
        let n = 0; let size = 0; let buf = new Uint8Array(CHUNK); let at = 0;
        for await (const c of req.body || []) {
          size += c.byteLength; if (size > MAX) { this.sql.exec('DELETE FROM part'); return say(413); }
          for (let i = 0; i < c.byteLength;) { const k = Math.min(CHUNK - at, c.byteLength - i); buf.set(c.subarray(i, i + k), at); at += k; i += k; if (at === CHUNK) { this.sql.exec('INSERT INTO part VALUES (?, ?)', n++, buf.buffer); buf = new Uint8Array(CHUNK); at = 0; } }
        }
        if (at) this.sql.exec('INSERT INTO part VALUES (?, ?)', n++, buf.slice(0, at).buffer);
        if (size < 32) return say(400);
        await this.ctx.storage.put('size', size); for (const go of this.wait) go(); return say(204);
      } catch { try { this.sql.exec('DELETE FROM part'); } catch { /* */ } return say(400); } finally { this.busy = false; }
    }
    if (req.method === 'GET') {
      if (req.headers.get('X-Take') !== await this.ctx.storage.get('take')) return say(404);
      if (!(await this.ctx.storage.get('size'))) {     // hold on for it a while, so it turns up the moment it's here
        await new Promise((ok) => { const go = () => { clearTimeout(t); this.wait.delete(go); ok(); }; const t = setTimeout(go, 20000); this.wait.add(go); });
        if (!(await this.ctx.storage.get('size'))) return say(204);
      }
      const size = await this.ctx.storage.get('size'); const out = new Uint8Array(size); let at = 0;
      for (const r of this.sql.exec('SELECT b FROM part ORDER BY n')) { out.set(new Uint8Array(r.b), at); at += r.b.byteLength; }
      return say(200, out, { 'Content-Type': 'application/octet-stream' });
    }
    if (req.method === 'DELETE') { if (req.headers.get('X-Take') !== await this.ctx.storage.get('take')) return say(404); await this.gone(); return say(204); }
    return say(405);
  }
  async gone() { for (const go of this.wait) go(); await this.ctx.storage.deleteAlarm(); await this.ctx.storage.deleteAll(); }
  async alarm() { await this.gone(); }
}

const cookie = (req, k) => { const m = new RegExp(`(?:^|;\\s*)${k}=([a-z0-9-]+)`).exec(req.headers.get('Cookie') || ''); return m ? m[1] : ''; };
const js = (o) => JSON.stringify(o).replace(/</g, '\\u003c');

async function region(req, env) {
  const o = await env.DATA.get('cities.json'); const all = o ? await o.json() : [];
  const slug = cookie(req, 'city'); const r = all.find((c) => c.slug === slug) || all.find((c) => c.slug === env.FIRST_CITY) || all[0] || {};
  const have = !!r.slug; const at = have ? `/data/${r.slug}/${r.built}/` : '/data/';
  return say(200, `window.DESK=true;window.REGION=${js(r)};window.CITIES=${js(all)};window.CITYAUTO=${cookie(req, 'cityauto') === '1'};window.DATAPATH=${js(at)};window.DEVDATA=${js({ have, stamp: r.built || '', bytes: r.bytes || 0 })};`, { 'Content-Type': 'application/javascript; charset=utf-8' });
}

const TYPES = { json: 'application/json', pmtiles: 'application/octet-stream', bin: 'application/octet-stream' };
async function data(req, env, path) {
  const m = /^\/data\/([a-z0-9-]+\/[a-z0-9-]+\/[a-z0-9-]+\.(json|bin|pmtiles))$/.exec(path); if (!m) return say(404);
  const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.get('Range') || ''); const part = range && { offset: +range[1], ...(range[2] ? { length: +range[2] - +range[1] + 1 } : {}) };
  if (part && part.length !== undefined && part.length <= 0) return say(416);
  let o; try { o = await env.DATA.get(m[1], part ? { range: part } : {}); } catch { return say(416); } if (!o) return say(404);
  // the address has the date the data was made in it, so what's at it never changes
  const h = { ...HEAD, 'Cache-Control': 'public, max-age=31536000, immutable', 'Content-Type': TYPES[m[2]], 'Accept-Ranges': 'bytes', ETag: o.httpEtag };
  if (!part) return new Response(o.body, { headers: { ...h, 'Content-Length': String(o.size) } });
  const n = Math.min(part.length ?? Infinity, o.size - part.offset); return new Response(o.body, { status: 206, headers: { ...h, 'Content-Range': `bytes ${part.offset}-${part.offset + n - 1}/${o.size}`, 'Content-Length': String(n) } });
}

async function relay(req, env, url) {
  if (url.pathname === '/relay') {
    if (req.method !== 'POST') return say(405);
    if (req.headers.get('Origin') !== url.origin) return say(403);     // only this site's own page
    if (env.LIMIT) { const { success } = await env.LIMIT.limit({ key: req.headers.get('CF-Connecting-IP') || 'none' }); if (!success) return say(429); }
    const id = hex(16); const take = await env.SLOT.get(env.SLOT.idFromName(id)).open(); return json({ id, take, life: LIFE });
  }
  const m = /^\/relay\/([0-9a-f]{32})$/.exec(url.pathname); if (!m) return say(404);
  if (req.method === 'PUT' && +(req.headers.get('Content-Length') || 0) > MAX) return say(413);
  return env.SLOT.get(env.SLOT.idFromName(m[1])).fetch(req);
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url); const p = url.pathname;
    if (p === '/relay' || p.startsWith('/relay/')) return relay(req, env, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') return say(405);
    if (p === '/region.js') return region(req, env);
    if (p.startsWith('/data/')) return data(req, env, p);
    if (p === '/.well-known/assetlinks.json') {
      return json((env.APPS || []).map((a) => ({ relation: ['delegate_permission/common.handle_all_urls'], target: { namespace: 'android_app', package_name: a.id, sha256_cert_fingerprints: a.certs } })));
    }
    return env.ASSETS.fetch(req);
  },
};
