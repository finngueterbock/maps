/* A phone and a computer, by QR code. Two ways:
     phone to computer: the desktop site shows a code; scan it with the phone's camera, say yes, and everything the app has goes
       over once: rides, saved places, what it's learned, settings. It's locked with a key that's only in the code on the
       screen, so the site it passes through (desktop/worker.js) can't read it. It's a snapshot: do it again for newer rides.
     computer to phone: a planned route fits in the code itself, so it goes nowhere else.
   Codes are https links to the site's /go page, with the part that matters after the #, which browsers don't send to the site.
   This file is on both sides; desk.js is the computer's. */
const b64 = (u) => { let s = ''; for (let i = 0; i < u.length; i += 32768) s += String.fromCharCode(...u.subarray(i, i + 32768)); return btoa(s); };
const b64url = (u) => b64(u).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const unb64url = (t) => Uint8Array.from(atob(t.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
const squeeze = async (u, how) => new Uint8Array(await new Response(new Blob([u]).stream().pipeThrough(how)).arrayBuffer());

/* ---------- a ride's recording, packed: the differences between points, as whole numbers ---------- */
function packRide(raw) {
  const start = raw.find((x) => x.type === 'start') || null; const end = raw.find((x) => x.type === 'end') || null; const P = raw.filter((p) => Number.isFinite(p.la) && Number.isFinite(p.lo)); const run = (f) => { let was = 0; return P.map((p) => { const v = Math.round(f(p)); const d = v - was; was = v; return d; }); };
  const o = { t: run((p) => p.t || 0), la: run((p) => p.la * 1e6), lo: run((p) => p.lo * 1e6), ac: run((p) => p.acc || 0) }; if (P.some((p) => Number.isFinite(p.alt))) o.al = run((p) => (p.alt || 0) * 10);
  if (start) o.start = start; if (end) o.end = end; return o;
}
function unpackRide(o) {
  const run = (a) => { let v = 0; return (a || []).map((d) => (v += d)); }; const [t, la, lo, ac, al] = [o.t, o.la, o.lo, o.ac, o.al].map(run);
  return [...(o.start ? [o.start] : []), ...t.map((x, i) => ({ t: x, la: la[i] / 1e6, lo: lo[i] / 1e6, acc: ac[i] || 0, ...(o.al ? { alt: al[i] / 10 } : {}) })), ...(o.end ? [o.end] : [])];
}

/* ---------- the snapshot ---------- */
const KEPT = ['maps.set', 'maps.edits', 'maps.recent', 'maps.rides', 'maps.learn', 'maps.ways', 'maps.routes'];     // what goes: not where you are now, or how this screen's set out
async function snapshot(tell) {
  await rideList(true); const local = {}; for (const k of KEPT) { const v = localStorage.getItem(k); if (v) local[k] = v; }
  let ids = []; try { ids = JSON.parse(N.rides()); } catch { /* */ } const now = JSON.parse(N.info()).ride; const rides = {}; let n = 0;
  for (const id of ids) { if (id === now) continue; try { const r = packRide(JSON.parse(N.ride(id))); if (r.t.length > 4) rides[id] = r; } catch { /* that one can't be read */ } if (++n % 4 === 0) { tell(n / ids.length); await new Promise((ok) => setTimeout(ok)); } }
  return { v: 1, t: Date.now(), city: REGION.slug, local, rides };
}
const aesKey = (u, use) => crypto.subtle.importKey('raw', u, 'AES-GCM', false, [use]);
const forId = (id) => new TextEncoder().encode(`maps snapshot ${id}`);     // ties it to this one code
async function lock(o, id, key) { const iv = crypto.getRandomValues(new Uint8Array(12)); const z = await squeeze(new TextEncoder().encode(JSON.stringify(o)), new CompressionStream('gzip')); const c = new Uint8Array(await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: forId(id) }, await aesKey(key, 'encrypt'), z)); const out = new Uint8Array(12 + c.length); out.set(iv); out.set(c, 12); return out; }
async function unlock(u, id, key) { const z = new Uint8Array(await crypto.subtle.decrypt({ name: 'AES-GCM', iv: u.subarray(0, 12), additionalData: forId(id) }, await aesKey(key, 'decrypt'), u.subarray(12))); return JSON.parse(new TextDecoder().decode(await squeeze(z, new DecompressionStream('gzip')))); }
// four digits off the key, shown on both screens, so you can see it's this computer you're sending to
async function digits(key) { const h = new Uint8Array(await crypto.subtle.digest('SHA-256', key)); return String(((h[0] << 16) | (h[1] << 8) | h[2]) % 10000).padStart(4, '0'); }

/* ---------- a planned route, small enough for a code ---------- */
const RMODES = ['fixie', 'ebike', 'walk']; const RGOALS = ['usual', 'new', 'parks', 'quiet']; const RWANT = ['', 'best', 'fastest', 'shortest'];
function routeCode(r) {     // r: { mode, goal, want, mins, metres, city, points: [{ lat, lon, name, shape }] }
  const out = [1, RMODES.indexOf(r.mode) | (RGOALS.indexOf(r.goal) << 2) | (RWANT.indexOf(r.want || '') << 4)]; const num = (v) => { let x = Math.round(v); while (x > 127) { out.push((x % 128) | 128); x = Math.floor(x / 128); } out.push(x); }; const signed = (v) => num(v < 0 ? -v * 2 - 1 : v * 2);
  const words = (t) => { let u = new TextEncoder().encode([...String(t || '')].slice(0, 40).join('')); if (u.length > 120) u = u.subarray(0, 0); num(u.length); out.push(...u); };
  num(r.mins || 0); num(r.metres); words(r.city); num(r.points.length); let a = 0; let o = 0;
  for (const p of r.points) { const [x, y] = [Math.round(p.lat * 1e5), Math.round(p.lon * 1e5)]; signed(x - a); signed(y - o); a = x; o = y; if (p.shape) num(0); else { num(1); words(p.name); } }
  return b64url(new Uint8Array(out));
}
function readRoute(code) {     // the same back, or null if it isn't one
  try {
    const u = unb64url(code); let i = 0; const byte = () => { if (i >= u.length) throw new Error('short'); return u[i++]; }; const num = () => { let v = 0; let k = 1; for (;;) { const b = byte(); v += (b & 127) * k; if (b < 128) return v; k *= 128; if (k > 2 ** 42) throw new Error('long'); } }; const signed = () => { const v = num(); return v % 2 ? -(v + 1) / 2 : v / 2; };
    const words = () => { const n = num(); if (n > 160 || i + n > u.length) throw new Error('words'); i += n; return new TextDecoder().decode(u.subarray(i - n, i)); };
    if (byte() !== 1) return null; const f = byte(); const r = { mode: RMODES[f & 3], goal: RGOALS[(f >> 2) & 3], want: RWANT[(f >> 4) & 3], mins: num(), metres: num(), city: words(), points: [] }; const n = num(); if (!r.mode || n < 2 || n > 120) return null; let a = 0; let o = 0;
    for (let k = 0; k < n; k++) { a += signed(); o += signed(); const p = { lat: a / 1e5, lon: o / 1e5 }; if (num()) { p.name = words() || 'Point on the map'; p.kind = 'Pin'; } else p.shape = true; if (Math.abs(p.lat) > 90 || Math.abs(p.lon) > 180) return null; r.points.push(p); }
    return r.points[0].shape || r.points[n - 1].shape ? null : r;
  } catch { return null; }
}
const kindOf = (name) => (/^best/i.test(name) ? 'best' : /fastest/i.test(name) ? 'fastest' : /shortest/i.test(name) ? 'shortest' : null);
// the route that's showing, as points to plan it again from. One that's only "another way", or a round trip, is held in place by a
// few points along it; the rest come out the same by themselves
async function routeNow() {
  const o = S.res.options[S.sel]; const a = start(); const loop = !!S.to.loop; const pin = (p, name) => ({ lat: p.lat, lon: p.lon, name: name || (p.kind === 'Me' ? 'Where you were' : p.name), kind: 'Pin' });
  const base = { mode: SET.mode, goal: loop ? 'usual' : SET.goal, mins: LEANS.includes(SET.goal) && !loop ? SET.mins : 0, metres: o.metres, city: REGION.slug, want: S.sel === 0 && !loop ? '' : kindOf(o.name) };
  if (!loop && base.want !== null) return { ...base, points: [pin(a), ...S.stops.map((p) => (p.shape ? { lat: p.lat, lon: p.lon, shape: true } : pin(p))), pin(S.to)] };
  const f = (await offCall('follow', { line: o.line, mode: MODE[SET.mode], bike: SET.mode === 'ebike' ? 'ebike' : 'fixie' })).out; if (f.error) throw new Error(f.error);
  const mids = f.through.map(([lat, lon], i) => ({ lat, lon, shape: true, m: f.at[i] })); realStops().forEach((p, i) => { if (!loop && o.stops && o.stops[i]) mids.push({ ...pin(p), m: o.stops[i].m }); }); mids.sort((x, y) => x.m - y.m);
  return { ...base, goal: 'usual', mins: 0, want: 'best', points: [pin(a, loop ? 'Round trip' : ''), ...mids.map(({ m, ...p }) => p), loop ? pin(a, 'Back to the start') : pin(S.to)] };
}
// put one up: plans it
function useRoute(r) {
  for (const id of ['you', 'rides', 'again', 'places', 'settings', 'place-edit', 'find', 'link']) $(id).hidden = true; document.body.classList.remove('finding'); if (S.viewing) hideRide(); clearPlan();
  SET.mode = r.mode; SET.goal = r.goal; if (r.mins) SET.mins = r.mins; save(); showBays(); S.from = r.points[0]; S.to = r.points[r.points.length - 1]; S.stops = r.points.slice(1, -1); S.want = r.want; S.sent = r.metres; return plan();
}
const routeName = (r) => { const p = r.points; const real = p.filter((x) => !x.shape); return p[0].name === 'Round trip' ? 'Round trip' : `${real[0].name} to ${real[real.length - 1].name}`; };
// planned routes, kept until you take them off: on the phone, the ones sent to it
const ROUTES = { get: () => { try { return JSON.parse(localStorage.getItem('maps.routes') || '[]'); } catch { return []; } }, put: (l) => { localStorage.setItem('maps.routes', JSON.stringify(l.slice(0, 60))); srvSoon(); } };
function keepRoute(r) { const code = routeCode(r); ROUTES.put([{ t: Date.now(), code, name: routeName(r), metres: r.metres, city: r.city }, ...ROUTES.get().filter((x) => x.code !== code)]); return code; }
function showRoutes() {
  const l = ROUTES.get(); $('you-routes-sec').hidden = !l.length;
  $('you-routes').replaceChildren(...l.map((x) => {
    const li = el('li', 'ride-row'); const b = el('button'); b.type = 'button'; const ic = el('span', 'hit-ico'); ic.append(icon('route')); const w = el('span', 'hit-words'); w.append(el('b', '', x.name), el('small', '', `${fmtKm(x.metres)} · ${x.city !== REGION.slug ? `${(CITIES.find((c) => c.slug === x.city) || { name: x.city }).name} · ` : ''}planned ${new Date(x.t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`));
    b.append(ic, w); b.onclick = () => { const r = readRoute(x.code); if (r) gotRoute(r, true); }; const d = el('button', 'ride-gpx round flat'); d.type = 'button'; d.setAttribute('aria-label', `Remove ${x.name}`); d.append(icon('close'));
    d.onclick = () => { const was = ROUTES.get(); ROUTES.put(was.filter((y) => y.code !== x.code)); showRoutes(); toast('Removed', 5000, 'Undo', () => { ROUTES.put(was); showRoutes(); }); }; li.append(b, d); return li;
  }));
}
function gotRoute(r, again) {
  if (r.city !== REGION.slug) { const c = CITIES.find((x) => x.slug === r.city); toast(c ? `That route's in ${c.name}. Change city to use it${again ? '' : '. Saved in You'}` : "This app doesn't have that route's city", 6000); return; }
  useRoute(r).then(() => { if (DESK || !S.me || !S.res || S.nav) return; const far = dist([S.me.lo, S.me.la], [r.points[0].lon, r.points[0].lat]); if (far > 300) toast(`It starts ${fmtKm(far)} from here`, 9000, 'Go there first', () => { S.stops = [r.points[0], ...S.stops]; S.from = null; S.sent = null; plan(); }); });
}
// after every plan: a route that was sent may come out a little different here (newer map, or it's learned something since)
function planned(r) {
  if (S.sent && r.options[S.sel]) { const m = r.options[S.sel].metres; if (Math.abs(m - S.sent) > Math.max(300, S.sent * 0.03)) toast(`Planned as ${fmtKm(S.sent)}. Here it comes out at ${fmtKm(m)}`, 6000); S.sent = null; }
  if (window.deskPlanned) deskPlanned(r);
}

/* ---------- the card both sides use ---------- */
let linkEnd = null;
function openLink(title, body, ok, go) { $('link-title').textContent = title; $('link-body').replaceChildren(...body); $('link-ok').hidden = !ok; $('link-ok').disabled = false; $('link-ok').textContent = ok || ''; $('link-ok').onclick = go || null; $('link-x').textContent = ok ? 'Cancel' : 'Close'; $('link').hidden = false; }
function closeLink() { $('link').hidden = true; $('link-body').replaceChildren(); if (linkEnd) { const f = linkEnd; linkEnd = null; f(); } }
$('link-x').onclick = closeLink;
const para = (t, c = 'lede') => el('p', c, t);

/* ---------- on the phone ---------- */
const SITE = (() => { try { return N.web ? new URL(N.web()).host : ''; } catch { return ''; } })();     // the desktop site this build goes with, if it has one
if (!DESK) { $('link-card').hidden = !SITE; $('desk-forget').remove(); }
if (!DESK) $('link-open').onclick = () => { log('open', { panel: 'link' }); openLink('On a computer', [(() => { const o = el('ol', 'link-steps'); for (const t of [`Open ${SITE}`, 'Click "Get rides from phone"', "Scan the code with your phone's camera"]) o.append(el('li', '', t)); return o; })(), para('This is a one-off copy. Repeat for newer rides.', 'link-note')]); };
let sending = null;
async function linked(link) {
  const m = /^([srpd])=([\w-]+)(?:\.([\w-]+))?$/.exec(link); log('scanned', { kind: m && m[1] }); if (!m) { toast("That code doesn't work here"); return; }
  if (m[1] === 'r') { const r = readRoute(m[2]); if (!r) { toast("That route can't be read"); return; } keepRoute(r); gotRoute(r); return; }
  if (m[1] === 'p' || m[1] === 'd') { srvScanned(m[1], m[2], m[3] || ''); return; }
  let key; try { key = unb64url(m[3]); } catch { key = null; } if (DESK || !N.relay || !/^[0-9a-f]{32}$/.test(m[2]) || !key || key.length !== 32) { toast("That code doesn't work here"); return; }
  if (S.ride || JSON.parse(N.info()).recording) { toast('After this ride'); return; }
  const id = m[2]; const list = await rideList(true); const count = (n, one, many) => (n ? `${n} ${n === 1 ? one : many}` : ''); const code = el('p', 'link-code', await digits(key)); const home = S.saved.some((p) => p.cat === 'home');
  const go = async () => {
    const b = $('link-ok'); b.disabled = true; b.textContent = 'Getting it ready…'; $('link-x').textContent = 'Close';
    try { const u = await lock(await snapshot((f) => { b.textContent = `Getting it ready… ${Math.round(f * 100)}%`; }), id, key); if ($('link').hidden) return; b.textContent = `Sending ${u.length > 1e6 ? `${(u.length / 1e6).toFixed(1)} MB` : ''}…`; sending = id; log('sending', { bytes: u.length, rides: list.length }); N.relay(id, b64(u)); } catch (e) { log('snapshot failed', { e: String(e) }); relayed({ ok: false, status: -1 }); }
  };
  openLink('Send to this computer?', [para('Number on its screen:'), code, para(`${[count(list.length, 'ride or walk', 'rides and walks'), count(S.saved.length, 'saved place', 'saved places')].filter(Boolean).join(', ') || 'Your settings'}${home ? ' (including home)' : ''}, learned preferences.`), para(`Only send if you opened ${SITE} yourself, on a computer you trust.`, 'lede warn')], 'Send', go);
}
function relayed(d) {
  const mine = sending || d.status === -1; sending = null; log('sent', { ok: d.ok, status: d.status }); if (!mine || $('link').hidden) { if (d.ok) toast('Sent to your computer'); return; }
  if (d.ok) { openLink('Sent', [para('Check your computer.')]); return; }
  openLink("That didn't send", [para({ 404: 'Code expired. Make a new one.', 409: 'Code already used. Make a new one.', 413: 'Too much to send.', '-1': "Couldn't read your rides." }[d.status] || 'No connection. Scan again.')]);
}
