/* A server of your own (server/ in the repo, docs/server.md), if you have one. Without one none of this does anything, and nothing
   here is needed to plan or ride: that's always done on the phone.
   With one: your rides go up when they're done, places and planned routes match on every device, and it can send down map data that's
   learned from you, your history from elsewhere, and where you usually go by the time of week. What it sends is kept on the phone, so
   it's there with no signal. The app itself does the talking (Server.java), and only to the address you connected; on the desktop
   site it's the site's own server. */
const SRV = { on: false, name: '', host: '', up: null, has: [], hist: null, week: null, saved: [], learned: [], at: 0, waiting: 0, busy: null, again: false };
const srvNow = () => { try { return N.server ? JSON.parse(N.server()) : { on: false }; } catch { return { on: false }; } };
{ const s = srvNow(); Object.assign(SRV, { on: !!s.on, name: s.name || 'your server', host: s.host || '', has: s.has || [], waiting: s.waiting || 0, logs: !!s.logs }); }
const srvHas = (k) => SRV.on && SRV.has.includes(k);

/* ---------- asking it something. The answer comes back through fromPhone ---------- */
const CALLS = { n: 0, wait: {} };
function asked(send, ms) { return new Promise((ok) => { const id = ++CALLS.n; const t = setTimeout(() => { delete CALLS.wait[id]; ok({ status: 0 }); }, ms + 1500); CALLS.wait[id] = (d) => { clearTimeout(t); let json = null; try { json = d.text ? JSON.parse(d.text) : null; } catch { /* */ } ok({ status: d.status, json }); }; send(id); }); }
window.answered = (d) => { const f = CALLS.wait[d.id]; delete CALLS.wait[d.id]; if (f) f(d); };
const srvCall = (method, path, body, ms = 15000, rev = '') => asked((id) => N.serverCall(id, method, path, body === undefined ? '' : JSON.stringify(body), String(rev), ms), ms);
// a file it has for you, fetched if it's changed: 200 a new one, 304 the one here is the latest, 404 none, 0 no answer
const srvGet = async (name) => (await asked((id) => N.serverGet(id, name), 120000)).status;
async function srvFile(name) { const r = await fetch(`/server/${name}`, { cache: DESK ? 'no-cache' : 'no-store' }); if (N.serverSaw) N.serverSaw(name, r); return r.ok ? r : null; }

/* ---------- places, marked roads and planned routes: the same everywhere ---------- */
const BASE = 'maps.base';     // how they were when this device and the server last agreed
const same3 = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// each thing on its own: whoever changed it wins; if both did, this device; a change beats a removal
function mergeMap(base = {}, mine = {}, theirs = {}) {
  const out = {}; for (const k of new Set([...Object.keys(theirs), ...Object.keys(mine)])) { const [b, m, t] = [base[k], mine[k], theirs[k]]; const v = same3(m, t) ? m : same3(m, b) ? t : same3(t, b) ? m : m === undefined ? t : m; if (v !== undefined) out[k] = v; }
  return out;
}
const setOf = (l) => Object.fromEntries((l || []).map((k) => [k, 1]));
function merge3(base, mine, theirs) {
  const [b, m, t] = [base, mine, theirs].map((d) => ({ edits: (d && d.edits) || {}, routes: (d && d.routes) || [] })); const E = {}; for (const k of ['added', 'changed', 'marks']) E[k] = mergeMap(b.edits[k], m.edits[k], t.edits[k]); E.hidden = Object.keys(mergeMap(setOf(b.edits.hidden), setOf(m.edits.hidden), setOf(t.edits.hidden)));
  // the first time, the same place may be on both under different names inside: keep the server's
  if (!base) for (const [k, p] of Object.entries(E.added)) if (!(t.edits.added || {})[k] && Object.values(t.edits.added || {}).some((q) => dist([p.lon, p.lat], [q.lon, q.lat]) < 60 && (p.cat === q.cat || p.name === q.name))) delete E.added[k];
  const by = (l) => Object.fromEntries(l.map((r) => [r.code, r])); const routes = Object.values(mergeMap(by(b.routes), by(m.routes), by(t.routes))).sort((x, y) => y.t - x.t);
  E.t = Math.max(m.edits.t || 0, t.edits.t || 0); return { edits: E, routes };
}
// to compare: the same things in the same order
const docOf = (d) => ({ edits: { added: d.edits.added || {}, changed: d.edits.changed || {}, hidden: [...(d.edits.hidden || [])].sort(), marks: d.edits.marks || {} }, routes: [...d.routes].sort((x, y) => (x.code < y.code ? -1 : 1)) });
const sorted = (o) => JSON.stringify(o, (k, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));
const sameDoc = (a, b) => sorted(docOf(a)) === sorted(docOf(b));
async function srvDoc() {
  for (let tries = 0; tries < 4; tries++) {
    const r = await srvCall('GET', '/v1/doc'); if (r.status !== 200 || !r.json) return false; const theirs = r.json; let base = null; try { base = JSON.parse(localStorage.getItem(BASE) || 'null'); } catch { /* */ }
    const mine = { edits: EDITS.get(), routes: ROUTES.get() }; const m = merge3(base, mine, theirs);
    if (!sameDoc(m, theirs)) { const w = await srvCall('PUT', '/v1/doc', m, 15000, theirs.rev); if (w.status === 409) continue; if (w.status !== 200) return false; m.rev = w.json.rev; } else m.rev = theirs.rev;
    // something changed here while that was on its way: keep it, and go round again
    const now = { edits: EDITS.get(), routes: ROUTES.get() }; const kept = sameDoc(now, mine) ? m : merge3(mine, now, m); const changed = !sameDoc(kept, now);
    localStorage.setItem(BASE, JSON.stringify({ rev: m.rev, edits: m.edits, routes: m.routes })); if (changed) { localStorage.setItem('maps.edits', JSON.stringify(kept.edits)); localStorage.setItem('maps.routes', JSON.stringify(kept.routes)); srvPlaces(); }
    if (kept !== m) srvSoon(500); return true;
  }
  return false;
}
// places named elsewhere (a tracker, say): shown with yours, and yours to rename or hide. One you've added here on the same spot wins
function srvSaved() { if (!SRV.saved.length) return []; const own = Object.values(EDITS.get().added); return SRV.saved.filter((p) => !own.some((q) => dist([p.lon, p.lat], [q.lon, q.lat]) < 60)); }
function srvPlaces() { S.saved = applyEdits(srvSaved()); quick(); drawMarks(); if (!$('places').hidden) showPlaces(); if (!$('you').hidden) showYou(); }

/* ---------- your rides, and your whole history if it has it ---------- */
const overlaps = (a, b) => Math.min(a.t + a.secs * 1000, b.t + b.secs * 1000) - Math.max(a.t, b.t) > 500 * Math.max(1, Math.min(a.secs, b.secs));
// the app's own recording wins over the same trip from anywhere else
function withHistory(mine) {
  if (!SRV.hist) return mine; const have = new Set(SRV.hist.map((r) => r.id)); const extra = mine.filter((r) => !have.has(r.id)); if (!extra.length) return SRV.hist;
  return [...extra, ...SRV.hist.filter((r) => r.src === 'app' || !extra.some((x) => overlaps(x, r)))].sort((a, b) => b.t - a.t);
}
async function srvSums() {     // a short summary of each ride goes up with it, so other devices don't have to work it out
  const all = rideSums(); let sent = {}; try { sent = JSON.parse(localStorage.getItem('maps.sumsent') || '{}'); } catch { /* */ } const out = {}; for (const [id, r] of Object.entries(all)) if (r && !sent[id]) out[id] = r; if (!Object.keys(out).length) return;
  if ((await srvCall('POST', '/v1/sums', out, 30000)).status === 204) { for (const id of Object.keys(out)) sent[id] = 1; localStorage.setItem('maps.sumsent', JSON.stringify(sent)); }
}
const srvRead = {     // what to do with each file once it's here
  'history.json': async (r) => { SRV.hist = await r.json(); RIDES = null; if (!$('you').hidden) showYou(); if (window.deskTally) deskTally(); if (OFF.loaded.route && !S.nav) { OFF.beenAt = 0; loadStreets(); } },
  'week.json': async (r) => { SRV.week = (await r.json()).places || []; suggest(); },
  'saved.json': async (r) => { SRV.saved = ((await r.json()).places || []).filter((p) => Number.isFinite(p.lat) && Number.isFinite(p.lon)).map((p) => ({ name: String(p.name || CATS[p.cat] || 'Saved'), cat: CATS[p.cat] ? p.cat : 'other', detail: CATS[p.cat] || '', kind: 'Saved', key: `s:${p.lat.toFixed(5)},${p.lon.toFixed(5)}`, lat: p.lat, lon: p.lon })); srvPlaces(); },
};
async function srvLoad(name) { try { const r = await srvFile(name); if (r) await srvRead[name](r); } catch (e) { log('server file', { name, e: String(e) }); } }
// what's been learned since the map data was made (a night's worth, say): put on top of it once it's loaded
const learnedFile = () => `learned-${REGION.slug}.bin`;
async function srvLearned() {
  if (!SRV.on) return; try { const r = await srvFile(learnedFile()); if (!r) return; const x = await offCall('learned', await r.blob()); log('learned', x.out); if (x.out && !x.out.error) OFF.loaded.route.knows = true; } catch (e) { log('learned failed', { e: String(e) }); }
}
// whether the routes already have your rides in them. Then the phone doesn't learn from them as well: each would count twice
function srvKnows() { return !!(OFF.loaded.route && OFF.loaded.route.knows); }
// the map data loads again, with whatever's changed. Not while the planner's in the middle of anything: whoever asked would wait for ever
let againT = 0;
function mapAgain() {
  clearTimeout(againT); if (S.nav || !$('sheet').hidden || OFF.beenBusy || Object.values(OFF.loading).some(Boolean) || Object.keys(OFF.wait).length) { againT = setTimeout(mapAgain, 40); return; }
  if (OFF.w) OFF.w.then((w) => w.terminate()).catch(() => {}); OFF.w = null; OFF.loaded = {}; OFF.beenAt = 0; loadStreets();
}

/* ---------- a better address search, if it has one: only for what the phone hasn't got ---------- */
async function srvFind(q, c, got) {
  if (!srvHas('search') || !/\d/.test(q) || q.length < 4 || (got || []).some((x) => x.kind === 'Address' && q.toLowerCase().includes(x.name.toLowerCase()))) return got;
  const r = await srvCall('GET', `/v1/search?q=${encodeURIComponent(q)}&near=${c[0].toFixed(3)},${c[1].toFixed(3)}`, undefined, 2500); if (r.status !== 200 || !Array.isArray(r.json)) return got;
  const more = r.json.filter((x) => x && Number.isFinite(x.lat) && x.kind !== 'Saved' && !(got || []).some((y) => y.name === x.name && dist([x.lon, x.lat], [y.lon, y.lat]) < 80)); return more.length ? [...more.slice(0, 4), ...(got || [])] : got;
}

/* ---------- all of it, in turn ---------- */
let srvT = 0;
function srvSoon(ms = 2500) { if (!SRV.on) return; clearTimeout(srvT); srvT = setTimeout(srvSync, ms); }
async function srvSync() {
  if (!SRV.on) return; if (SRV.busy) { SRV.again = true; return SRV.busy; }
  SRV.busy = (async () => {
    let a = await srvCall('GET', '/v1/about', undefined, 6000); if (!a.status) a = await srvCall('GET', '/v1/about', undefined, 6000);     // once more: the network may only just be waking
    if (a.status === 401) { SRV.up = false; SRV.out = true; return; }     // taken off, at the server's end
    SRV.up = a.status === 200; SRV.out = false; if (!SRV.up) return; Object.assign(SRV, { has: a.json.has || [], name: a.json.name || SRV.name, learned: a.json.learned || [] });
    if (S.nav || S.ride) return;     // the rest can wait till you're there
    N.serverFlush(); const ok = await srvDoc(); if (!DESK) await srvSums();
    for (const f of Object.keys(srvRead)) { if (!SRV.has.includes(f.slice(0, -5))) continue; const s = await srvGet(f); if (s === 200) await srvLoad(f); }
    if (SRV.learned.includes(REGION.slug) && (await srvGet(learnedFile())) === 200 && (OFF.loaded.route || OFF.loading.route)) mapAgain();
    if (ok) { SRV.at = Date.now(); localStorage.setItem('maps.srvat', String(SRV.at)); }
  })().catch((e) => log('sync failed', { e: String(e) })).finally(() => { SRV.busy = null; srvShow(); if (SRV.again) { SRV.again = false; srvSoon(300); } });
  return SRV.busy;
}

/* ---------- Settings ---------- */
const srvState = () => (!SRV.on ? 'Off' : SRV.out ? 'Disconnected' : SRV.up === false ? 'No connection' : SRV.name);
const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : m < 1440 ? `${Math.round(m / 60)} hr ago` : new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }); };
function srvShow() {
  const row = $('srv-row'); if (row) row.textContent = srvState(); if (window.deskSynced) deskSynced();
  SRV.waiting = srvNow().waiting || 0; $('srv-off').hidden = SRV.on; $('srv-on').hidden = !SRV.on; if (!SRV.on) return;
  $('srv-name').textContent = SRV.name; const bits = [SRV.host];
  if (SRV.out) bits.push("It doesn't know this phone any more. Disconnect, then connect again"); else if (SRV.up === false) bits.push('No answer. Everything still works on the phone'); else if (SRV.at) bits.push(`Synced ${ago(SRV.at)}`);
  if (SRV.waiting) bits.push(`${SRV.waiting} waiting to go up`); $('srv-text').textContent = bits.filter(Boolean).join('. '); $('srv-logs').checked = !!SRV.logs;
}
const srvForget = () => { for (const k of [BASE, 'maps.sumsent', 'maps.srvat']) localStorage.removeItem(k); };
async function srvJoin(host, code) {
  host = host.trim().toLowerCase().replace(/^https:\/\//, '').replace(/\/.*$/, ''); code = code.replace(/[\s-]/g, '').toUpperCase();
  if (!/^[a-z0-9.-]+(:\d{1,5})?$/.test(host) || !/^[A-Z0-9]{10}$/.test(code)) return 'Check the address and code.';
  const r = await asked((id) => N.serverJoin(id, host, code), 20000); log('server join', { status: r.status });
  if (r.status !== 200) return { 0: "Couldn't reach it. If it's on a private network, is that on?", 403: 'Code expired or used. Make a new one.', 429: 'Too many tries. Wait ten minutes.' }[r.status] || `It answered ${r.status}. Is that the right address?`;
  srvForget(); const s = srvNow(); Object.assign(SRV, { on: !!s.on, name: s.name || host, host: s.host || host, has: s.has || [], up: true, out: false, hist: null, week: null, saved: [], learned: [], at: 0 });
  toast(`Connected to ${SRV.name}`, 4000); srvShow(); showSettings(); await srvSync(); N.dataCheck(); return '';
}
function srvLeave() {
  openLink(`Disconnect from ${SRV.name}?`, [para('Your rides and places stay on this phone, and on the server.')], 'Disconnect', async () => {
    $('link-ok').disabled = true; await asked((id) => N.serverLeave(id), 8000); srvForget(); Object.assign(SRV, { on: false, up: null, out: false, has: [], hist: null, week: null, saved: [], learned: [], at: 0 });
    RIDES = null; closeLink(); srvPlaces(); srvShow(); showSettings(); toast('Disconnected'); N.dataCheck(); mapAgain();
  });
}
// a scanned code: p=<address>.<code> connects this phone, d=<address>.<id> lets a computer in
const unhost = (t) => { try { const h = new TextDecoder().decode(unb64url(t)); return /^[a-z0-9.-]+(:\d{1,5})?$/i.test(h) ? h.toLowerCase() : ''; } catch { return ''; } };
async function srvScanned(kind, a, b) {
  const host = unhost(a); if (!host || DESK || !N.serverJoin) { toast("That code doesn't work here"); return; }
  if (kind === 'p') {
    const go = async () => { const k = $('link-ok'); k.disabled = true; k.textContent = 'Connecting…'; const no = await srvJoin(host, b); if ($('link').hidden) return; if (no) openLink("That didn't connect", [para(no)]); else openLink('Connected', [para(`Rides, places and routes now sync with ${SRV.name}.`)]); };
    openLink('Connect to this server?', [el('p', 'link-host', host), para('It gets your rides, saved places, planned routes and ratings, and can replace the map data.'), para("Only connect to one you run, or trust with where you've been.", 'lede warn')], SRV.on ? 'Switch to it' : 'Connect', go); return;
  }
  if (!SRV.on || SRV.host !== host) { openLink('Not connected to that server', [el('p', 'link-host', host), para('Connect this phone to it first.')]); return; }
  if (!/^[0-9a-f]{32}$/.test(b)) { toast("That code doesn't work here"); return; }
  openLink('Let this computer in?', [para('Number on its screen:'), el('p', 'link-code', await digits(new TextEncoder().encode(b))), para('It can see all your rides and places until you remove it.')], 'Let it in', async () => {
    $('link-ok').disabled = true; const r = await srvCall('POST', `/v1/screen/${b}`, {}); openLink(r.status === 204 ? 'Done' : "That didn't work", [para(r.status === 204 ? 'Check your computer.' : r.status === 404 ? 'Code expired. Reload the page on the computer.' : 'No connection. Scan it again.')]);
  });
}
async function srvDevices() {
  const r = await srvCall('GET', '/v1/devices'); if (r.status !== 200) { toast("Couldn't reach the server"); return; }
  const list = el('ul', 'plist'); for (const d of r.json.sort((x, y) => y.me - x.me)) { const li = el('li', 'ride-row'); const w = el('div', 'dev'); w.append(el('b', '', d.name), el('small', '', d.me ? 'This one' : `Added ${new Date(d.since * 1000).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })}`)); li.append(w); if (!d.me) { const b = el('button', 'pill ghost small', 'Remove'); b.type = 'button'; b.onclick = async () => { b.disabled = true; if ((await srvCall('DELETE', `/v1/devices/${d.id}`)).status === 204) li.remove(); else b.disabled = false; }; li.append(b); } list.append(li); }
  openLink('Connected devices', [list]);
}
$('srv-go').onclick = async () => { const b = $('srv-go'); b.disabled = true; const no = await srvJoin($('srv-host').value, $('srv-code').value); b.disabled = false; $('srv-say').textContent = no; $('srv-say').hidden = !no; if (!no) $('srv-code').value = ''; };
$('srv-sync').onclick = async () => { const b = $('srv-sync'); b.disabled = true; await srvSync(); b.disabled = false; if (SRV.up) toast('Synced'); };
$('srv-leave').onclick = srvLeave; $('srv-devs').onclick = srvDevices; $('srv-logs').onchange = () => { SRV.logs = $('srv-logs').checked; N.serverLogs(SRV.logs); };

/* ---------- when ---------- */
if (SRV.on) { SRV.at = Number(localStorage.getItem('maps.srvat') || 0); (async () => { for (const f of Object.keys(srvRead)) await srvLoad(f); })().then(() => srvSoon(DESK ? 0 : 1500)); }     // what's already here first
document.addEventListener('visibilitychange', () => { if (SRV.on && document.visibilityState === 'visible' && Date.now() - SRV.at > 20000) srvSoon(500); });
setInterval(() => { if (SRV.on && !document.hidden) srvSoon(0); }, DESK ? 45000 : 300000);
