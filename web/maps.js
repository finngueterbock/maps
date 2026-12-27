'use strict';
/* maps: a cycling and walking app that plans on the phone. It needs no server (you can add your own: server.js). The page runs inside the Android app
   (window.Native is the phone) and also in a browser for testing (a stand-in for the phone below). Routing and search run
   in a worker (offline.js) on the data the app downloads for its region (made by pipeline/). Everything it does goes in
   the debug log, which stays on the phone unless you share it. */
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
const cssv = (n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
const N = window.Native || (window.DESK ? deskPhone() : browserPhone());     // the phone; the desktop site's stand-in for it (deskphone.js); or the one for testing
const DESK = !!N.desk;     // on a computer: the same page without the riding
const DATAPATH = window.DATAPATH || '/data/';
const app = (window.app = {});
// the city in use: name, middle, how far the map may go; then all the cities there are, and whether it's picked by where you are (region.js)
const REGION = Object.assign({ name: 'your area', centre: [0, 51.5], bounds: null, language: 'en' }, window.REGION || {});
const CITIES = window.CITIES || []; let CITYAUTO = window.CITYAUTO !== false;
// whether the map data is on the phone yet, and from when (the app downloads it: see Data.java)
const DATA = (() => { try { return JSON.parse(N.data()); } catch { return { have: false }; } })();
const T0 = Date.now();

/* ---------- the log ---------- */
function log(what, d) { try { N.log(what, JSON.stringify(d || {})); } catch { /* never let logging break anything */ } }
window.addEventListener('error', (e) => log('error', { msg: String(e.message), src: `${e.filename}:${e.lineno}:${e.colno}`, stack: e.error && String(e.error.stack).slice(0, 1500) }));
window.addEventListener('unhandledrejection', (e) => log('rejection', { msg: String(e.reason && (e.reason.stack || e.reason)).slice(0, 1500) }));
// everything the page asks for is answered on the phone: plans and searches by the worker, the rest from what's kept here
async function api(path, body) {
  const t = performance.now(); const [p, qs] = path.split('?'); const q = new URLSearchParams(qs || '');
  try {
    const f = LOCAL[p]; if (!f) throw new Error(`nothing answers ${p}`);
    const j = await f(q, body); log('api', { path: p, ms: Math.round(performance.now() - t), error: j && j.error });
    return j;
  } catch (e) { log('api failed', { path: p, ms: Math.round(performance.now() - t), e: String(e) }); throw e; }
}
const ll = (q, k) => (q.get(k) || '').split(',').map(Number);
const LOCAL = {
  '/api/plan': (q, b) => offPlan(withMarks(b)),
  '/api/loop': (q, b) => offLoop(withMarks(b)),
  '/api/near': async (q) => { const [la, lo] = ll(q, 'll'); return (await offNear(la, lo)) || { name: '' }; },
  '/api/rides': () => rideList(true),
  '/api/new': (q, b) => offVisit(b.pts, b.id),
};

/* ---------- settings ---------- */
const SET = Object.assign({ theme: 'auto', palette: 'system', span: 'all', what: 'all', lite: false, saver: true, voice: true, buzz: true, oneway: true, d3: true, streets: true, float: true, sugs: true, mode: 'fixie', goal: 'usual', hills: 'normal', extra: 25, mins: 10, night: 'auto' },
  JSON.parse(localStorage.getItem('maps.set') || '{}'));
const save = () => localStorage.setItem('maps.set', JSON.stringify(SET));
// lite mode: on in Settings, or on by itself while the phone's battery saver is (unless turned off for this go of it)
const SAVER = { on: false, skip: false };
try { SAVER.on = !!(N.saver && N.saver()); } catch { /* old app */ }
SAVER.skip = SAVER.on && localStorage.getItem('maps.saver') === 'skip'; if (!SAVER.on) localStorage.removeItem('maps.saver');
const lite = () => SET.lite || (SET.saver && SAVER.on && !SAVER.skip);
// turned off by hand while battery saver's on: it stays off, even if the app's closed, until battery saver goes off
function saverSkip(on) { SAVER.skip = on; if (on) localStorage.setItem('maps.saver', 'skip'); else localStorage.removeItem('maps.saver'); }
function liteOff() { SET.lite = false; if (SAVER.on) saverSkip(true); save(); }
// every trip starts on your own bike, the usual way: a change of bike or route style is for that trip only ('fixie' is the bike's name inside)
const FRESH = { mode: 'fixie', goal: 'usual' };
Object.assign(SET, FRESH);
const CATS = { home: 'Home', work: 'Work', family: 'Family', friends: 'Friends', pub: 'Pub & bar', food: 'Food & coffee', sport: 'Sport', outdoors: 'Parks & outdoors', culture: 'Culture & gigs', shops: 'Shops & errands', travel: 'Stations & travel', other: 'Other' };
// your saved places: kept here on the phone (added, renamed, removed)
const EDITS = {
  get: () => Object.assign({ t: 0, added: {}, changed: {}, hidden: [] }, JSON.parse(localStorage.getItem('maps.edits') || '{}')),
  put(e) { e.t = Date.now(); localStorage.setItem('maps.edits', JSON.stringify(e)); if (window.srvSoon) srvSoon(); },
};
function applyEdits(list) {
  const E = EDITS.get(); const as = (key, v, base) => { const cat = v.cat !== undefined ? v.cat : base.cat; return { ...base, name: v.name || base.name, cat, detail: CATS[cat] || '', kind: 'Saved', key }; };
  const out = list.filter((p) => !E.hidden.includes(p.key) && !String(p.key).startsWith('a:')).map((p) => (E.changed[p.key] ? as(p.key, E.changed[p.key], p) : p));
  for (const [id, v] of Object.entries(E.added)) out.push(as(`a:${id}`, v, { lat: v.lat, lon: v.lon, app: true }));
  return out;
}
const recent = { get: () => JSON.parse(localStorage.getItem('maps.recent') || '[]'), add: (p) => { if (p.kind === 'Me' || p.kind === 'Pin') return; localStorage.setItem('maps.recent', JSON.stringify([p, ...recent.get().filter((x) => x.name !== p.name)].slice(0, 10))); } };

/* ---------- state ---------- */
const S = { me: null, heading: null, from: null, to: null, res: null, sel: 0, plan: null, nav: null, follow: false, ride: null, field: 'to', saved: [], ver: '', planN: 0, stops: [], stopAt: 0 };

/* ---------- light or dark: the sun over the middle of the map ---------- */
function sunAlt(ms) {
  const r = Math.PI / 180; const d = ms / 86400000 - 10957.5; const g = (357.529 + 0.98560028 * d) * r; const q = 280.459 + 0.98564736 * d;
  const L = (q + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * r; const e = (23.439 - 0.00000036 * d) * r;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)); const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const lst = (((18.697374558 + 24.06570982441908 * d) % 24) * 15 + REGION.centre[0]) * r; const lat = REGION.centre[1] * r;
  return Math.asin(Math.sin(lat) * Math.sin(dec) + Math.cos(lat) * Math.cos(dec) * Math.cos(lst - ra)) / r;
}
const isDark = () => (SET.theme === 'auto' ? sunAlt(Date.now()) < -3 : SET.theme === 'dark') || lite();
// the phone's own Material You tones, if it gives them (theme.js has the rest)
let PHONE = null; function phoneColours() { try { PHONE = N.colors ? JSON.parse(N.colors()) : null; } catch { PHONE = null; } } phoneColours();
const palette = () => (THEMES[SET.palette] && (SET.palette !== 'system' || PHONE) ? SET.palette : DESK ? 'gradient' : 'violet');
let MAPC = null;     // the map's colours in this theme
let varsOn = window.bootVars || [];     // the variables set on the page now (boot.js sets the last visit's)
function applyTheme() {
  const dark = isDark(); const d = document.documentElement; d.dataset.theme = dark ? 'dark' : 'light'; d.classList.toggle('lite', lite());
  const t = themeFor(palette(), dark, lite(), PHONE); MAPC = t.map;
  for (const k of varsOn) d.style.removeProperty(k);
  varsOn = Object.keys(t.vars); for (const k of varsOn) d.style.setProperty(k, t.vars[k]);
  try { localStorage.setItem('maps.look', JSON.stringify(lite() ? 'lite' : dark ? 'dark' : 'light')); localStorage.setItem('maps.vars', JSON.stringify(t.vars)); } catch { /* */ }
  document.querySelector('meta[name=theme-color]').content = lite() ? '#000000' : MAPC.bg;
  try { N.bars(!dark); } catch { /* old app */ }
  document.body.classList.toggle('lite', lite());
  return dark;
}

/* ---------- the map, in the theme's colours ---------- */
function tintFlavour(f, lo, span, greenK, fixed) {
  const tint = (c) => {
    let r; let g; let b; let a = 1; const m = /^#([0-9a-f]{6})$/i.exec(c); const ma = /^rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)$/.exec(c);
    if (m) { const n = parseInt(m[1], 16); r = n >> 16; g = (n >> 8) & 255; b = n & 255; } else if (ma) { [r, g, b] = [+ma[1], +ma[2], +ma[3]]; a = ma[4] === undefined ? 1 : +ma[4]; } else return c;
    const l = (0.3 * r + 0.59 * g + 0.11 * b) / 255; const green = g - (r + b) / 2;
    const o = [lo[0] + l * span[0], lo[1] + l * span[1] + Math.max(0, green) * greenK, lo[2] + l * span[2]].map((v) => Math.round(Math.min(255, v)));
    return a === 1 ? `#${o.map((v) => v.toString(16).padStart(2, '0')).join('')}` : `rgba(${o.join(', ')}, ${a})`;
  };
  const out = {};
  for (const [k, v] of Object.entries(f)) {
    if (k === 'pois') out[k] = v;
    else if (v && typeof v === 'object') out[k] = Object.fromEntries(Object.entries(v).map(([kk, vv]) => [kk, tint(vv)]));
    else out[k] = typeof v === 'string' ? tint(v) : v;
  }
  return { ...out, ...fixed };
}
function flavour(dark) {
  if (black) {     // lite: true black for the OLED screen (black pixels are off), streets in soft greys, the bigger the lighter
    const g = (c, ks) => Object.fromEntries(ks.map((k) => [k, c]));
    return tintFlavour(basemaps.namedFlavor('dark'), [0, 0, 0], [60, 58, 72], 0, {
      background: '#000000', earth: '#000000', water: '#04040b', buildings: '#060609', railway: '#1c1b24', boundaries: '#2a2933', pier: '#2c2b35', runway: '#1c1b24',
      ...g('#000000', ['park_a', 'park_b', 'wood_a', 'wood_b', 'scrub_a', 'scrub_b', 'hospital', 'industrial', 'school', 'pedestrian', 'beach', 'sand', 'zoo', 'military', 'aerodrome', 'glacier']),
      ...g('#000000', ['minor_service_casing', 'minor_casing', 'link_casing', 'major_casing_late', 'highway_casing_late', 'major_casing_early', 'highway_casing_early', 'bridges_other_casing', 'bridges_minor_casing', 'bridges_link_casing', 'bridges_major_casing', 'bridges_highway_casing', 'tunnel_other_casing', 'tunnel_minor_casing', 'tunnel_link_casing', 'tunnel_major_casing', 'tunnel_highway_casing']),
      ...g('#2e2d38', ['other', 'minor_service', 'bridges_other']), ...g('#3c3b48', ['minor_a', 'minor_b', 'link', 'bridges_minor', 'bridges_link']),
      ...g('#4c4a5c', ['major', 'bridges_major']), ...g('#5a5870', ['highway', 'bridges_highway']), ...g('#22212a', ['tunnel_other', 'tunnel_minor', 'tunnel_link', 'tunnel_major', 'tunnel_highway']),
    });
  }
  return tintFlavour(basemaps.namedFlavor(dark ? 'dark' : 'light'), MAPC.lo, MAPC.span, MAPC.greens, MAPC.fixed);
}
function style(dark) {
  const s = { version: 8, glyphs: 'here://vendor/fonts/{fontstack}/{range}.pbf', sprite: `here://vendor/sprites/${dark ? 'dark' : 'light'}`, sources: {}, layers: [] };
  // before the map data is on the phone there's nothing to draw but the background
  if (!DATA.have) return { ...s, layers: [{ id: 'background', type: 'background', paint: { 'background-color': black ? '#000000' : MAPC.fixed.background } }] };
  return { ...s, sources: { base: { type: 'vector', url: `pmtiles://${location.origin}${DATAPATH}map.pmtiles`, attribution: '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors, <a href="https://protomaps.com">Protomaps</a>' } },
    layers: basemaps.layers('base', flavour(dark), { lang: REGION.language || 'en' }).map(roadNames).map(dimmed) };
}
// lite: shops and cafes faded right back so the streets and the route are what show
function dimmed(l) {
  if (!black) return l;
  if (l.id === 'pois') return { ...l, paint: { ...l.paint, 'icon-opacity': 0.4, 'text-opacity': 0.55 } };
  if (l.type === 'fill' && /^landcover|^landuse/.test(l.id)) return { ...l, paint: { ...l.paint, 'fill-color': '#000000' } };
  return l;
}
// street names you can read at a glance, Google style: bolder, darker, a clean halo, and Rd / St / Ln
let black = false;     // the map is in lite's black
const SHORT = [['Road', 'Rd'], ['Street', 'St'], ['Lane', 'Ln'], ['Place', 'Pl'], ['Avenue', 'Ave'], ['Gardens', 'Gdns'], ['Square', 'Sq'], ['Terrace', 'Terr'], ['Crescent', 'Cres'], ['Close', 'Cl'], ['Grove', 'Gr'], ['Court', 'Ct'], ['Drive', 'Dr'], ['Park', 'Pk'], ['Hill', 'Hill']];
function shortName() {
  const n = ['var', 'n']; const ends = (w) => ['==', ['slice', n, ['max', 0, ['-', ['length', n], w.length + 1]]], ` ${w}`];
  const c = ['case']; for (const [w, a] of SHORT) if (w !== a) c.push(ends(w), ['concat', ['slice', n, 0, ['-', ['length', n], w.length]], a]);
  c.push(n); const lang = REGION.language || 'en';
  return ['let', 'n', ['coalesce', ['get', `name:${lang}`], ['get', 'name'], ''], lang === 'en' ? c : n];     // Rd, St and so on are for English names only
}
// streets close in are drawn as wide as the gap between the buildings (pavements and all), and keep growing to the last zoom like real life; zoomed out stays as it was
const WIDE = (z) => (z < 13 ? 1 : z < 15 ? 1 + 0.4 * (z - 13) : z < 16 ? 1.8 + (z - 15) : z < 17 ? 2.8 + 0.4 * (z - 16) : 3.2);
function widen(w) {
  if (!Array.isArray(w) || w[0] !== 'interpolate' || JSON.stringify(w[2]) !== '["zoom"]') return w;
  const o = w.slice(0, 3); for (let i = 3; i < w.length; i += 2) { const z = w[i]; o.push(z, typeof w[i + 1] === 'number' ? w[i + 1] * WIDE(z) : w[i + 1]); }
  const z = o[o.length - 2]; const v = o[o.length - 1];
  if (typeof v === 'number' && v > 2 && z >= 17 && z < 19) o.push(19, v * 2 ** (19 - z));     // each zoom in doubles the real width
  return o;
}
function roadNames(l) {
  if (l.type === 'line' && /^(roads|tunnels|bridges)_/.test(l.id) && l.paint) {
    const p = { ...l.paint }; const casing = /casing/.test(l.id);
    if (p['line-width'] && !casing) p['line-width'] = widen(p['line-width']);
    if (p['line-gap-width']) p['line-gap-width'] = widen(p['line-gap-width']);
    l = { ...l, paint: p };
  }
  if (l.id !== 'roads_labels_minor' && l.id !== 'roads_labels_major') return l;
  const major = l.id === 'roads_labels_major';
  return { ...l, minzoom: major ? 11 : 14,
    layout: { ...l.layout, 'text-field': shortName(), 'text-font': ['Noto Sans Medium'], 'text-letter-spacing': 0.02, 'text-padding': 3,
      'text-size': ['interpolate', ['linear'], ['zoom'], 13, major ? 11.5 : 10.5, 15, major ? 13.5 : 12.5, 17, 15.5, 19, 17] },
    paint: { 'text-color': black ? (major ? '#b9b4cc' : '#8f8aa6') : (major ? MAPC.label : MAPC.label2), 'text-halo-color': black ? '#000000' : MAPC.halo, 'text-halo-width': 2, 'text-halo-blur': 0.3 } };
}
maplibregl.addProtocol('pmtiles', new pmtiles.Protocol().tile);
// fonts and map symbols are fetched here on the page, not in the map's workers, so the phone sees them and keeps a copy for offline
maplibregl.addProtocol('here', async (p) => {
  const r = await fetch(location.origin + '/' + p.url.slice(7));
  if (!r.ok) throw new Error(`${r.status} ${p.url}`);
  return { data: p.type === 'json' ? await r.json() : await r.arrayBuffer() };
});
let dark = applyTheme(); black = lite();
const LAST = (() => { try { return JSON.parse(localStorage.getItem('maps.last')); } catch { return null; } })();     // open where you were last, so the map doesn't jump when the GPS answers
const B = REGION.bounds; const inside = (c) => !B || (c[0] > B[0] && c[0] < B[2] && c[1] > B[1] && c[1] < B[3]);
const map = new maplibregl.Map({ container: 'map', style: style(dark), center: LAST && inside(LAST) ? LAST : REGION.centre, zoom: LAST && inside(LAST) ? 15 : 12, maxZoom: 19, minZoom: 8, attributionControl: false,
  maxBounds: B ? [[B[0], B[1]], [B[2], B[3]]] : undefined, pitchWithRotate: true, dragRotate: true, fadeDuration: 150 });
map.addControl(new maplibregl.AttributionControl({ compact: true }), 'top-right');     // up top, clear of the dock and sheets
map.once('load', () => { document.querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show'); document.body.classList.add('map-ready'); });   // folded into the (i) until tapped
const empty = { type: 'FeatureCollection', features: [] };
const SRC = { turnblk: empty, sel: empty, streets: empty, alts: empty, route: empty, done: empty, track: empty, plan: empty, turns: empty, fresh: empty, rides: empty, bays: empty };
// guiding: wide roads, like Waze, and a fat route line, so the way ahead reads at a glance on the bars
const NAVK = 1.6; let BASEW = {};
const scaleW = (w, k) => (typeof w === 'number' ? w * k : Array.isArray(w) && w[0] === 'interpolate' ? w.map((v, i) => (i > 3 && i % 2 === 0 && typeof v === 'number' ? v * k : v)) : w);
function navRoads(on) {
  if (!map.isStyleLoaded() && !map.getLayer('route')) return;
  if (!Object.keys(BASEW).length) for (const l of map.getStyle().layers) if (l.type === 'line' && /^(roads|tunnels|bridges)_/.test(l.id)) BASEW[l.id] = { w: map.getPaintProperty(l.id, 'line-width'), g: map.getPaintProperty(l.id, 'line-gap-width'), c: /casing/.test(l.id) };
  for (const [id, b] of Object.entries(BASEW)) {
    if (!map.getLayer(id)) continue;
    if (b.w !== undefined && !b.c) map.setPaintProperty(id, 'line-width', on ? scaleW(b.w, NAVK) : b.w);
    if (b.g !== undefined) map.setPaintProperty(id, 'line-gap-width', on ? scaleW(b.g, NAVK) : b.g);
  }
  const W = (a) => ['interpolate', ['exponential', 1.5], ['zoom'], 13, a[0], 16, a[1], 18, a[2], 19, a[3]];
  const set = (id, a, plain) => { if (map.getLayer(id)) map.setPaintProperty(id, 'line-width', on ? W(a) : plain); };
  set('route', [6, 13, 24, 34], 7); set('route-case', [9, 18, 31, 43], 11); set('route-glow', [16, 26, 40, 54], 18); set('done', [6, 13, 24, 34], 7);
}
// the floating window is tiny: no turn tags on the map (the card has the next turn)
function pipLayers() { for (const id of ['turn-big', 'turn-all', 'turn-arrow-big', 'turn-arrow-all']) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', S.pip ? 'none' : 'visible'); }
function layers() {
  BASEW = {};
  const line = { 'line-join': 'round', 'line-cap': 'round' };
  for (const k of Object.keys(SRC)) if (!map.getSource(k)) map.addSource(k, { type: 'geojson', data: SRC[k] });
  const add = (l, before) => { if (!map.getLayer(l.id)) map.addLayer(l, before && map.getLayer(before) ? before : undefined); };
  const under = map.getStyle().layers.find((l) => l.type === 'symbol')?.id;     // your streets sit under the map's names
  // the roads you've been down, coloured in at the width the map draws them; paths stay as thin lines. Solid colours,
  // so the ends don't pile up where streets meet.
  const roadCol = flavour(dark); const fade = planningNow();
  for (const [k, base, c] of [['service', 'roads_minor_service', roadCol.minor_service], ['minor', 'roads_minor', roadCol.minor_a], ['major', 'roads_major', roadCol.major]]) {
    const l = map.getStyle().layers.find((x) => x.id === base); const w = l && l.paint ? l.paint['line-width'] : 2;
    add({ id: `streets-${k}`, type: 'line', source: 'streets', filter: ['==', ['get', 'k'], k], layout: { ...line, visibility: streetsOn() ? 'visible' : 'none' },
      paint: { 'line-color': mix(cssv('--accent'), typeof c === 'string' ? c : MAPC.road, black ? 0.45 : dark ? 0.56 : 0.5), 'line-width': streetW(w), 'line-opacity': fade ? 0.3 : 1 } }, under);
  }
  add({ id: 'streets', type: 'line', source: 'streets', filter: ['match', ['get', 'k'], ['major', 'minor', 'service'], false, true], layout: { ...line, visibility: streetsOn() ? 'visible' : 'none' }, paint: { 'line-color': cssv('--accent'), 'line-width': ['interpolate', ['exponential', 1.5], ['zoom'], 11, 0.8, 14, 1.6, 16, 2.6, 18, 4, 19, 5], 'line-opacity': fade ? 0.22 : STREETS_OP } }, under);
  add({ id: 'alts', type: 'line', source: 'alts', layout: line, paint: { 'line-color': MAPC.alts, 'line-width': 5, 'line-opacity': 0.6 } });
  add({ id: 'alts-hit', type: 'line', source: 'alts', paint: { 'line-color': '#000', 'line-width': 26, 'line-opacity': 0 } });
  add({ id: 'plan', type: 'line', source: 'plan', layout: line, paint: { 'line-color': cssv('--accent'), 'line-width': 4, 'line-opacity': 0.5, 'line-dasharray': [1, 2] } });
  add({ id: 'route-glow', type: 'line', source: 'route', layout: line, paint: { 'line-color': cssv('--accent'), 'line-width': 18, 'line-opacity': dark ? 0.35 : 0.22, 'line-blur': 10 } });
  add({ id: 'route-case', type: 'line', source: 'route', layout: line, paint: { 'line-color': black ? '#000000' : MAPC.halo, 'line-width': 11 } });
  add({ id: 'route', type: 'line', source: 'route', layout: line, paint: { 'line-color': cssv('--accent'), 'line-width': 7 } });
  add({ id: 'done', type: 'line', source: 'done', layout: line, paint: { 'line-color': MAPC.done, 'line-width': 7 } });     // the way you've come, greyed out
  // bike share docks, only in e-bike mode: blue like a parking sign, with a P once you're close in
  const bay = SET.mode === 'ebike' ? 'visible' : 'none';
  add({ id: 'bays', type: 'circle', source: 'bays', minzoom: 12, layout: { visibility: bay }, paint: { 'circle-color': '#2f6bff', 'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, 2.5, 15, 7, 17, 10], 'circle-stroke-color': '#ffffff', 'circle-stroke-width': ['interpolate', ['linear'], ['zoom'], 12, 0.8, 15, 1.8] } });
  add({ id: 'bays-p', type: 'symbol', source: 'bays', minzoom: 14.5, layout: { visibility: bay, 'text-field': 'P', 'text-font': ['Noto Sans Medium'], 'text-size': ['interpolate', ['linear'], ['zoom'], 14.5, 9, 17, 13], 'text-allow-overlap': true, 'text-ignore-placement': true }, paint: { 'text-color': '#ffffff' } });
  for (let a = -150; a <= 150; a += 10) if (!map.hasImage(`tx${a}`)) map.addImage(`tx${a}`, roadArrow(a), { pixelRatio: 2 });
  if (!map.hasImage('tag')) map.addImage('tag', tagIcon(), { pixelRatio: 2, stretchX: [[26, 30]], stretchY: [[25, 29]], content: [18, 11, 38, 43] });
  // each turn: a round arrow badge on the route at the junction, and the street you turn onto in a slim pill beside it,
  // on whichever side is clear. From about a borough across, turns onto long stretches first; the overview of a whole trip stays clean.
  const ARROW_Z = ['interpolate', ['exponential', 1.6], ['zoom'], 13.2, 0.7, 15, 1.05, 16, 1.45, 17, 1.9, 18, 2.5];     // grows with the roads
  const arrow = (id, minzoom, filter) => add({ id, type: 'symbol', source: 'turns', minzoom, filter, layout: {
    'icon-image': ['concat', 'tx', ['to-string', ['coalesce', ['get', 'a'], 0]]], 'icon-size': ARROW_Z, 'icon-rotate': ['coalesce', ['get', 'b'], 0],
    'icon-rotation-alignment': 'map', 'icon-pitch-alignment': 'map', 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'symbol-sort-key': ['-', 0, ['get', 'leg']] } });
  const tag = (id, minzoom, filter) => add({ id, type: 'symbol', source: 'turns', minzoom, filter: ['all', filter, ['!=', ['get', 'n'], '']], layout: {
    'text-field': ['get', 'n'], 'text-font': ['Noto Sans Medium'], 'text-size': ['interpolate', ['linear'], ['zoom'], 11, 12.5, 14, 13.5, 16, 15, 18, 16], 'text-max-width': 11, 'text-line-height': 1.15,
    'text-variable-anchor': ['left', 'right', 'top', 'bottom'], 'text-radial-offset': ['interpolate', ['linear'], ['zoom'], 13.2, 1.6, 15, 2, 16, 2.5, 17, 3, 18, 3.6], 'text-justify': 'auto', 'text-padding': 6,
    'icon-image': 'tag', 'icon-text-fit': 'both', 'icon-text-fit-padding': [1, 4, 1, 4], 'symbol-sort-key': ['-', 0, ['get', 'leg']] },
    paint: { 'text-color': MAPC.label } });
  arrow('turn-arrow-big', 13.2, ['>=', ['get', 'leg'], 350]); arrow('turn-arrow-all', 14.75, ['<', ['get', 'leg'], 350]);
  tag('turn-big', 13.2, ['>=', ['get', 'leg'], 350]);
  tag('turn-all', 14.75, ['<', ['get', 'leg'], 350]);
  if (!map.hasImage('blk')) map.addImage('blk', { width: 22, height: 22, data: new Uint8Array(22 * 22 * 4) });
  add({ id: 'turn-block', type: 'symbol', source: 'turnblk', minzoom: 13.2, layout: { 'icon-image': 'blk', 'icon-allow-overlap': true } });     // unseen, placed first: the pills go round them
  if (!map.hasImage('sel-pin')) map.addImage('sel-pin', selPin(), { pixelRatio: 2 });
  const ico = map.getLayer('pois') ? map.getLayoutProperty('pois', 'icon-image') : null;
  add({ id: 'sel-pin', type: 'symbol', source: 'sel', layout: { 'icon-image': 'sel-pin', 'icon-anchor': 'bottom', 'icon-allow-overlap': true, 'icon-ignore-placement': true } });
  if (ico) add({ id: 'sel-ico', type: 'symbol', source: 'sel', filter: ['has', 'kind'], layout: { 'icon-image': ico, 'icon-size': 0.85, 'icon-offset': [0, -28], 'icon-allow-overlap': true, 'icon-ignore-placement': true } });
  add({ id: 'sel-name', type: 'symbol', source: 'sel', layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Medium'], 'text-size': 15, 'text-anchor': 'left', 'text-offset': [1.2, -1.45], 'text-max-width': 11, 'text-allow-overlap': true, 'text-ignore-placement': true },
    paint: { 'text-color': cssv('--accent'), 'text-halo-color': black ? '#000000' : MAPC.halo, 'text-halo-width': 2.2 } });
  if (selId !== null) hideOnMap(selId);
  add({ id: 'fresh', type: 'line', source: 'fresh', layout: line, paint: { 'line-color': '#ff3d8b', 'line-width': 9, 'line-opacity': 0.9, 'line-blur': 1 } });
  // all your rides at once: see-through, so the ways you go most stand out
  add({ id: 'rides', type: 'line', source: 'rides', layout: line, paint: { 'line-color': cssv('--accent'), 'line-width': ['interpolate', ['linear'], ['zoom'], 9, 1.5, 13, 3, 16, 5], 'line-opacity': 0.7 } });
  add({ id: 'rides-hit', type: 'line', source: 'rides', paint: { 'line-color': '#000', 'line-width': 24, 'line-opacity': 0 } });
  add({ id: 'track', type: 'line', source: 'track', layout: line, paint: { 'line-color': cssv('--track'), 'line-width': 5, 'line-opacity': 0.95 } });
  pipLayers(); if (S.nav) navRoads(true);     // the look changed mid-trip (day to night): the guiding widths again
  if (window.markLayers) markLayers();
}
// a small white dot with an arrow, pointing the way you leave each turn
// the arrow inside a turn tag: which way you go
const TURNROT = { straight: 0, left: -90, right: 90, 'slight left': -45, 'slight right': 45, 'sharp left': -135, 'sharp right': 135, uturn: 180 };
// a white arrow with a deep edge in the theme's colour, drawn for a turn of `a` degrees (right is positive) coming in from below:
// the junction is the image's middle, so it sits on the route there and is turned to the road's direction on the map
function roadArrow(a) {
  const n = 160; const c = document.createElement('canvas'); c.width = n; c.height = n; const x = c.getContext('2d'); const m = n / 2;
  const t = (a * Math.PI) / 180; const L = 50; const H = 15; const end = [m + Math.sin(t) * (L - 4), m - Math.cos(t) * (L - 4)]; const tip = [m + Math.sin(t) * (L + 14), m - Math.cos(t) * (L + 14)];
  const side = (k) => [end[0] + Math.cos(t) * H * k, end[1] + Math.sin(t) * H * k];
  const path = () => { x.beginPath(); x.moveTo(m, m + L); x.arcTo(m, m, end[0], end[1], Math.abs(a) > 100 ? 7 : 20); x.lineTo(end[0], end[1]); };     // round the corner, not a point
  const head = () => { const l = side(-1); const r = side(1); x.beginPath(); x.moveTo(l[0], l[1]); x.lineTo(tip[0], tip[1]); x.lineTo(r[0], r[1]); x.closePath(); };
  x.lineCap = 'butt'; x.lineJoin = 'round'; x.strokeStyle = x.fillStyle = MAPC.arrow;
  path(); x.lineWidth = 17; x.stroke(); head(); x.lineWidth = 6; x.stroke(); x.fill();
  x.strokeStyle = x.fillStyle = '#ffffff'; path(); x.lineWidth = 10; x.stroke(); head(); x.lineWidth = 0.01; x.fill();
  return x.getImageData(0, 0, n, n);
}
// the pin for a place you tap: the place's own icon sits in its round head
function selPin() {
  const w = 60; const h = 76; const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d'); const r = 24; const cy = r + 4;
  x.shadowColor = 'rgba(30,20,80,.35)'; x.shadowBlur = 6; x.shadowOffsetY = 2;
  x.beginPath(); x.arc(w / 2, cy, r, Math.PI * 0.8, Math.PI * 0.2); x.lineTo(w / 2, h - 3); x.closePath(); x.fillStyle = cssv('--accent'); x.fill();
  x.shadowColor = 'transparent'; x.beginPath(); x.arc(w / 2, cy, r - 5, 0, 2 * Math.PI); x.fillStyle = '#ffffff'; x.fill();
  return x.getImageData(0, 0, w, h);
}
// the little tag behind a street name
function tagIcon() {
  // a slim pill (fully round ends), a hairline edge and a soft shadow; the name is fitted into its middle
  const w = 56; const h = 56; const c = document.createElement('canvas'); c.width = w; c.height = h; const x = c.getContext('2d');
  x.shadowColor = dark ? 'rgba(0,0,0,.6)' : 'rgba(40,25,110,.22)'; x.shadowBlur = 6; x.shadowOffsetY = 1.5;
  x.beginPath(); x.roundRect(4, 3, 48, 48, 24); x.fillStyle = MAPC.tag; x.fill();
  x.shadowColor = 'transparent'; x.lineWidth = 1.5; x.strokeStyle = MAPC.tagEdge; x.beginPath(); x.roundRect(4.75, 3.75, 46.5, 46.5, 23.25); x.stroke();
  return x.getImageData(0, 0, w, h);
}
// the arrow at a turn lies on the map: in along the road you're on (b), out along the road you turn into (a, the angle
// between them, to the nearest 10 degrees and no sharper than 150), straight legs rather than every bend of the road
function turnShape(bin, bout) { let a = (((bout - bin) % 360) + 540) % 360 - 180; a = Math.max(-150, Math.min(150, Math.round(a / 10) * 10)); return { b: Math.round(bin), a }; }
function turnsOf(o) {
  const c = cumul(o.line); const at = (m) => { let i = 1; while (i < c.length - 1 && c[i] < m) i++; const f = (m - c[i - 1]) / Math.max(c[i] - c[i - 1], 1e-6); const a = o.line[i - 1]; const b = o.line[i]; return [a[0] + (b[0] - a[0]) * Math.min(1, Math.max(0, f)), a[1] + (b[1] - a[1]) * Math.min(1, Math.max(0, f))]; };
  const brg = (a, b) => (Math.atan2((b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180), b[1] - a[1]) * 180) / Math.PI;
  let last = '';     // name each street once, where you turn onto it; paths get a plain name
  const nm = (s) => { let n = s.onto || ''; if (/^the /.test(n)) n = n.slice(4, 5).toUpperCase() + n.slice(5); if (s.same || n === last) return ''; last = n; return n; };
  const st = o.steps; const out = [];
  st.forEach((s, i) => { if (s.kind === 'turn') out.push({ type: 'Feature', properties: { d: TURNROT[s.mod] !== undefined ? s.mod : 'straight', t: s.text, n: nm(s), leg: Math.round((st[i + 1] ? st[i + 1].m : s.m) - s.m), r: brg(at(s.m + 4), at(s.m + 22)), m: s.m, ...turnShape(brg(at(s.m - 22), at(s.m - 3)), brg(at(s.m + 3), at(s.m + 22))) }, geometry: { type: 'Point', coordinates: at(s.m) } }); });
  // where the arrow lies (the route just before and after each turn): the street-name pills keep clear of these
  const blk = []; for (const f of out) { const m = f.properties.m; for (const d of [-24, -12, 0, 9, 18, 28]) blk.push({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: at(m + d) } }); }
  return { type: 'FeatureCollection', features: out, blk };
}
for (const l of ['turn-big', 'turn-all', 'turn-arrow-big', 'turn-arrow-all']) map.on('click', l, (e) => { const f = e.features && e.features[0]; if (f) { toast(f.properties.t); log('tap', { b: 'turn' }); } });
const setSrc = (k, d) => { SRC[k] = d; const s = map.getSource(k); if (s) s.setData(d); if (k === 'turns') setSrc('turnblk', { type: 'FeatureCollection', features: d.blk || [] }); };
map.on('style.load', layers);
// day or night, lite, or another theme: drawn afresh (never as a diff, which would drop the layers added here)
const lookNow = () => JSON.stringify([isDark(), lite(), palette(), palette() === 'system' && PHONE]); let look = lookNow();
function restyle() { const was = look; look = lookNow(); if (look === was) return; dark = applyTheme(); black = lite(); map.setStyle(style(dark), { diff: false }); showPals(); if (!$('you').hidden) showYou(); log('theme', { dark, lite: black, palette: palette() }); }
setInterval(restyle, 60000);

/* ---------- where you are ---------- */
const meEl = el('div', 'me'); meEl.append(el('div', 'cone'), el('i'));
// while guiding: an arrow on the route line, pointing along it
const navEl = el('div', 'nav-arrow'); navEl.innerHTML = '<svg viewBox="0 0 48 48"><path d="M24 4 41 43 24 34 7 43Z"/></svg>'; meEl.append(navEl);
const me = new maplibregl.Marker({ element: meEl, rotationAlignment: 'map', pitchAlignment: 'map' });
let meShown = false;
function moved(p) {
  if (!p || !Number.isFinite(p.la)) return;
  S.me = p; S.meAt = Date.now(); if (!S.lastKept || S.meAt - S.lastKept > 15000) { S.lastKept = S.meAt; localStorage.setItem('maps.last', JSON.stringify([+p.lo.toFixed(4), +p.la.toFixed(4)])); }
  if (!S.nav) { glideStop(); me.setLngLat([p.lo, p.la]); }
  if (!meShown) { me.setLngLat([p.lo, p.la]); me.addTo(map); meShown = true; if (!S.to && !S.ride && inside([p.lo, p.la])) map.jumpTo({ center: [p.lo, p.la], zoom: 15 }); }
  const h = p.spd > 1.5 && Number.isFinite(p.brg) ? p.brg : S.heading;
  if (h !== null && h !== undefined) meEl.querySelector('.cone').style.transform = `rotate(${h}deg)`;
  if (CITYAUTO) autoCity();
  if (S.nav) navStep(p);
  else if (S.follow) map.easeTo({ center: [p.lo, p.la], duration: 600 });
  if (S.ride) recTick();
  if (S.waiting) { const w = S.waiting; S.waiting = null; $('toast').hidden = true; if (w === S.to && !S.from) { closeFind(); plan(); } }
  if (window.suggestMoved) suggestMoved();
}
// lite turned on or off (by hand or by battery saver): GPS rate, the black map and the screen
function liteNow() {
  try { N.lite(lite()); } catch { /* */ } restyle();
  if (S.nav) { N.awake(!lite()); shine(); if (S.me) camera(S.me, true); } if (!$('settings').hidden) showSettings(); if (optNow) fillOpts();
  if (navOpen()) navFill();
}
// the screen in lite while guiding: after dark as dim as the phone goes, a little brighter as a turn comes up so the junction
// is easy to read, then back down. In daylight (or not in lite) the phone's own brightness.
let shineAt = null;
// Android's brightness slider isn't the screen's level: the slider is curved so its low end has room (10% on the slider is
// about 0.3% of full). A window's brightness is the screen's level, so 0.14 was about 60% on the slider. This turns a slider
// position into the screen's level, the same way Android does (BrightnessUtils.convertGammaToLinear).
const slider = (v) => { const r = v <= 0.5 ? (v / 0.5) ** 2 : Math.exp((v - 0.55991073) / 0.17883277) + 0.28466892; return Math.min(1, r / 12); };
function shine() {
  let lv = -1;
  if (S.nav && lite() && sunAlt(Date.now()) < -3) { const t = nextStep(); const to = t.m - S.nav.m; lv = t.kind === 'turn' && to < 90 && to > -15 ? slider(0.2) : 0; }
  if (lv === shineAt) return; shineAt = lv;
  try { if (N.bright) N.bright(lv); else N.dim(lv >= 0); } catch { /* */ }
  if (S.nav) log('brightness', { level: lv });
}
window.fromPhone = (what, d) => {
  if (what === 'loc') moved(d);
  else if (what === 'heading') { S.heading = d; if (!(S.me && S.me.spd > 1.5)) meEl.querySelector('.cone').style.transform = `rotate(${d}deg)`; if (S.nav && !(S.nav.pos && S.nav.pos.on) && !(S.me && S.me.spd > 1.5)) navEl.style.transform = `rotate(${d}deg)`; }
  else if (what === 'ride') { if (d.type === 'end') rideEnded(d); else { if (S.ride) { S.ride.metres = d.metres; S.ride.secs = d.secs; } if (!S.meAt || Date.now() - S.meAt > 1500) moved(d); } }
  else if (what === 'insets') { const r = document.documentElement.style; r.setProperty('--top', `${d.top}px`); r.setProperty('--bottom', `${d.bottom}px`); r.setProperty('--kb', `${d.keyboard}px`); localStorage.setItem('maps.insets', JSON.stringify({ top: d.top, bottom: d.bottom })); booted(); }
  else if (what === 'resume') { if (Date.now() - SRV.at > 20000) srvSoon(1500); loadStreets(); phoneColours(); restyle(); checkRide(); showUpdate(); suggest(); if (!$('settings').hidden) showUpdSet(); }
  else if (what === 'saver') { if (!!d.on !== SAVER.on) { SAVER.on = !!d.on; saverSkip(false); log('battery saver', { on: SAVER.on }); liteNow(); saverTold(); } }
  else if (what === 'perms') showPerms();
  else if (what === 'colors') { phoneColours(); restyle(); }
  else if (what === 'pip') { S.pip = !!d.on; document.body.classList.toggle('pip', S.pip); log('floating', { on: S.pip, w: innerWidth, h: innerHeight }); pipLayers(); if (S.nav && S.me) setTimeout(() => camera(S.me, true), 300); }
  else if (what === 'open') opened();
  else if (what === 'answer') answered(d);
  else if (what === 'relay') { if (window.relayed) relayed(d); }
  else if (what === 'away') { S.away = !!d.on; if (!S.away && S.nav && S.me && S.nav.follow) camera(S.me, true); }     // off the screen altogether, not in the floating window
};
$('locate').onclick = () => {
  if (!S.me) { toast('Finding you…', DESK ? 15000 : 2600); N.ask(); return; }
  S.follow = !S.follow; $('locate').classList.toggle('follow', S.follow);
  if (S.follow) map.easeTo({ center: [S.me.lo, S.me.la], zoom: Math.max(map.getZoom(), 15.5), duration: 700 });
  if (S.nav) { S.nav.follow = true; $('recentre').hidden = true; }
  log('tap', { b: 'locate', follow: S.follow });
};
// the compass: shows once the map is turned or tilted, points north, and a tap puts it back north up and flat
function compass() {
  const b = map.getBearing(); const off = Math.abs(b) > 0.5 || map.getPitch() > 0.5;
  $('north').hidden = !off; $('north').querySelector('svg').style.transform = `rotate(${-b}deg)`;
}
map.on('rotate', compass); map.on('pitch', compass); map.on('moveend', compass);
$('north').onclick = () => { log('tap', { b: 'north' }); map.easeTo({ bearing: 0, pitch: 0, duration: 500 }); };
map.on('dragstart', () => { if (S.follow) { S.follow = false; $('locate').classList.remove('follow'); } if (S.nav) { S.nav.follow = false; $('recentre').hidden = false; } });

/* ---------- your streets ---------- */
let streetsAt = '';
// every street a recording of yours went along, matched on the phone from your rides (see offline.js); redrawn after each ride
let streetsBusy = false;
async function loadStreets() {
  if (!SET.streets || streetsBusy || !DATA.have) return; streetsBusy = true; const t = performance.now();
  try {
    if (!(await offBeen())) return;
    const tag = String(OFF.beenAt); if (tag === streetsAt) return;     // the same set: nothing to redraw
    const r = await offCall('streets'); if (r.out) { setSrc('streets', r.out); streetsAt = tag; }
    log('streets', { ms: Math.round(performance.now() - t), lines: (SRC.streets.features || []).length });
  } catch (e) { log('streets failed', { e: String(e) }); } finally { streetsBusy = false; }
}
$('layers').classList.toggle('on', SET.streets);
$('layers').onclick = () => openOpt('look');
function flipStreets() { SET.streets = !SET.streets; save(); $('layers').classList.toggle('on', SET.streets); $('streets').checked = SET.streets; streetsVis(); loadStreets(); toast(SET.streets ? 'Showing your streets' : 'Your streets hidden'); log('tap', { b: 'streets', on: SET.streets }); };

/* ---------- search ---------- */
const ICON = { Saved: '★', Home: '⌂', Station: 'Ⓡ', Street: '—', Address: '#', Postcode: 'PC', Area: '◎', Park: '❦', Me: '◉', Pin: '⚑' };
const CAT_IC = { home: 'home', work: 'work', family: 'family', friends: 'friends', pub: 'pub', food: 'food', sport: 'sport', outdoors: 'outdoors', culture: 'culture', shops: 'shops', travel: 'travel', other: 'other' };
const CAT_TINT = { home: '#8b5cf6', work: '#3b82f6', family: '#ec4899', friends: '#f97316', pub: '#d97706', food: '#b45309', sport: '#10b981', outdoors: '#16a34a', culture: '#d946ef', shops: '#0ea5e9', travel: '#2563eb', other: '#64748b' };
const KIND_IC = { Station: 'travel', Street: 'street', Address: 'pin', Postcode: 'mail', Area: 'area', Park: 'outdoors', Me: 'me', Pin: 'pin', Home: 'home' };
const LABEL_CAT = Object.fromEntries(Object.entries({ home: 'Home', work: 'Work', family: 'Family', friends: 'Friends', pub: 'Pub & bar', food: 'Food & coffee', sport: 'Sport', outdoors: 'Parks & outdoors', culture: 'Culture & gigs', shops: 'Shops & errands', travel: 'Stations & travel', other: 'Other' }).map(([k, v]) => [v, k]));
function icon(name) { const NS = 'http://www.w3.org/2000/svg'; const s = document.createElementNS(NS, 'svg'); s.setAttribute('class', 'ic'); const u = document.createElementNS(NS, 'use'); u.setAttribute('href', `#i-${name}`); s.append(u); return s; }
// the round icon by a place in a list: saved places by category, each its own colour; recents a clock; the rest by kind
function placeIcon(p, recentOne) {
  const box = el('span', 'hit-ico');
  if (p.kind === 'Saved') { const c = p.cat || LABEL_CAT[p.detail] || ''; box.classList.add('saved'); box.style.setProperty('--tint', CAT_TINT[c] || 'var(--accent)'); box.append(icon(CAT_IC[c] || 'star')); }
  else box.append(icon(recentOne ? 'clock' : KIND_IC[p.kind] || 'pin'));
  return box;
}
const CATICON = { Home: '⌂', Family: '♥', Friends: '☺', Work: '▣', 'Pub & bar': '♪', 'Food & coffee': '☕', Sport: '⚑', 'Parks & outdoors': '❦', 'Culture & gigs': '♫', 'Shops & errands': '◈', 'Stations & travel': 'Ⓡ' };
const MYLOC = { name: 'My location', kind: 'Me' };
function openFind(field, saving) {
  $('you').hidden = true;
  S.field = field || 'to'; if (!saving) S.saving = null; $('to').placeholder = saving ? 'Find a place to save' : S.field === 'stop' ? 'Add a stop' : 'Where to?'; $('find').hidden = false; document.body.classList.add('finding');
  if (DATA.have) offLoad('route').then((ok) => ok && offBeen()).then((ok) => ok && learnReady()).catch(() => {});     // the map for planning, ready by the time you've picked somewhere
  $('find').classList.toggle('stop', S.field === 'stop');
  $('from').value = S.from && S.from.kind !== 'Me' ? S.from.name : ''; $('to').value = S.field === 'stop' ? (S.stops[S.stopAt] ? S.stops[S.stopAt].name : '') : S.to ? S.to.name : '';
  const inp = $(S.field === 'from' ? 'from' : 'to'); setTimeout(() => inp.focus(), 60); hits(handy(), true); log('open', { panel: 'find', field: S.field });
}
// a place handed over by another app (a geo: or Google navigation link): plan to it, or search for it
async function opened() {
  let d = null; try { d = N.take ? JSON.parse(N.take() || 'null') : null; } catch { return; }
  if (!d) return;
  log('opened from another app', { coords: Number.isFinite(d.lat), words: !!d.q });
  if (S.nav) { toast('Finish this trip first'); return; }
  if (d.link) { linked(d.link); return; }     // a code on a computer's screen (link.js)
  for (const id of ['places', 'place-edit', 'settings', 'pin', 'you', 'rides', 'again', 'cities']) $(id).hidden = true;
  if (!$('done').hidden) closeDone();
  if (d.go) { shortcut(d.go); return; }
  if (Number.isFinite(d.lat)) {
    const p = { name: d.label || 'Shared place', kind: 'Pin', lat: d.lat, lon: d.lon }; if (!d.label) p.name = await nearName(p);
    S.field = 'to'; S.from = null; S.stops = []; pick(p);
  } else if (d.q) { openFind('to'); $('to').value = d.q; $('to').dispatchEvent(new Event('input')); }
}
// a shortcut on the app icon (hold it): home, work, or a round trip from wherever you are
async function shortcut(go) {
  log('shortcut', { go }); closeFind(); if (dockIsOpen()) dockOpen(false);
  if (go === 'home' || go === 'work') {
    const p = S.saved.find((x) => x.cat === go);
    if (!p) { toast(`Set your ${go} first`); S.saving = { cat: go }; openFind('to', true); $('find').classList.add('saving'); return; }
    S.from = null; S.stops = []; S.to = p; plan(); return;
  }
  if (go === 'loop') {
    for (let k = 0; k < 30 && !S.me; k++) { if (k === 0) toast('Finding where you are…'); await new Promise((r) => setTimeout(r, 500)); }
    if (!S.me) { toast("Can't tell where you are yet"); return; }
    S.from = null; S.stops = []; S.to = { name: 'Round trip, 45 min', kind: 'Loop', lat: S.me.la, lon: S.me.lo, loop: 45 }; plan();
  }
}
function closeFind() { enterWaits = false; $('find').hidden = true; $('find').classList.remove('saving', 'stop'); document.body.classList.remove('finding'); document.activeElement.blur(); }
function handy() {
  const r = recent.get(); const seen = new Set(r.map((p) => p.name)); const home = S.saved.filter((p) => p.cat === 'home');
  return [...(S.field === 'from' ? [MYLOC] : []), ...home, ...r.filter((p) => !home.some((h) => h.name === p.name)), ...S.saved.filter((p) => !seen.has(p.name) && p.cat !== 'home')].slice(0, 16);
}
function hits(list, start) {
  const u = $('hits'); u.replaceChildren(); const recentNames = new Set(recent.get().map((p) => p.name));
  if (start && S.saved.length) { /* saved first, then recent */ }
  for (const p of list) {
    const li = el('li'); const b = el('button'); b.type = 'button';
    const ic = placeIcon(p, start && recentNames.has(p.name) && p.kind !== 'Saved');
    const w = el('span', 'hit-words'); w.append(el('b', '', p.name)); const sub = [p.kind === 'Saved' ? p.detail || 'Saved' : p.kind, p.kind === 'Saved' ? '' : p.detail].filter(Boolean).join(' · '); if (sub && p.kind !== 'Me') w.append(el('small', '', sub));
    b.append(ic, w); b.onclick = () => pick(p); li.append(b); if (start && p.kind !== 'Saved' && recentNames.has(p.name)) li.dataset.recent = 1; u.append(li);
  }
  if (start && recent.get().length) { const li = el('li'); const b = el('button', 'hits-clear', 'Clear recent searches'); b.type = 'button'; b.onclick = () => { localStorage.removeItem('maps.recent'); quick(); toast('Recent searches cleared'); li.remove(); for (const x of [...u.children]) if (x.dataset.recent) x.remove(); }; li.append(b); u.append(li); }
  if (!list.length && !start) u.append(el('li', 'hint', "Nothing found. Try a house number and street, a postcode, or long-press the map."));
}
let typing; let searchN = 0; let searching = false; let enterWaits = false;
for (const f of ['from', 'to']) {
  const field = () => { if (!(f === 'to' && S.field === 'stop')) S.field = f; };
  $(f).addEventListener('focus', () => { field(); if (!$(f).value) hits(handy(), true); });
  $(f).addEventListener('input', () => {
    clearTimeout(typing); const q = $(f).value.trim(); field();
    if (q.length < 2) { searching = false; hits(handy(), true); return; }
    const n = ++searchN; searching = true;
    typing = setTimeout(async () => {
      const c = S.me && inside([S.me.lo, S.me.la]) ? [S.me.la, S.me.lo] : [map.getCenter().lat, map.getCenter().lng];     // looking at another city: near the middle of the map
      const done = (list) => { searching = false; hits(list); if (enterWaits) { enterWaits = false; const b = $('hits').querySelector('button'); if (b) b.click(); } };
      // your own places first, then the phone's search
      const w = q.toLowerCase(); const mine = [...S.saved, ...recent.get()].filter((x, k, a) => x.name.toLowerCase().includes(w) && a.findIndex((y) => y.name === x.name) === k).slice(0, 4);
      let more = DATA.have ? await offFind(q, c).catch(() => null) : null; if (n !== searchN) return;
      const show = () => done([...mine, ...(more || []).filter((x) => !mine.some((y) => y.name === x.name))].slice(0, 8)); show();
      const was = more; more = await srvFind(q, c, more); if (n === searchN && more !== was) show();     // an address only your own server knows
      if (!more && !DATA.have) toast('Search needs the map data: see Settings', 3500);
    }, 160);
  });
  $(f).addEventListener('keydown', (e) => { if (e.key !== 'Enter') return; if (searching) { enterWaits = true; return; } const b = $('hits').querySelector('button'); if (b) b.click(); });
}
function pick(p) {
  setTimeout(quick, 0);
  if (S.saving) { closeFind(); editPlace(p, true); return; }
  log('pick place', { field: S.field, kind: p.kind, name: p.kind === 'Saved' || p.kind === 'Me' ? p.kind : p.name });
  if (S.field === 'stop') { if (p.kind !== 'Me') { S.stops[S.stopAt] = p; recent.add(p); } closeFind(); plan(); return; }
  if (S.field === 'from') S.from = p.kind === 'Me' ? null : p; else { S.to = p; }
  if (DESK && p.kind === 'Me' && S.field === 'from' && !S.me && S.to) { closeFind(); planFromMe(); return; }
  noPulls(); S.want = null;     // somewhere else: the points it was pulled through were on the old way
  recent.add(p);
  if (S.field === 'from' && !S.to) { S.field = 'to'; $('to').focus(); hits(handy(), true); $('from').value = p.kind === 'Me' ? '' : p.name; return; }
  closeFind(); plan();
}
$('where').onclick = () => openFind('to');
$('find-back').onclick = () => { closeFind(); if ($('sheet').hidden) { clearPlan(); S.to = null; } };
function swapEnds() {
  const a = S.from || (S.me ? { name: 'My location', kind: 'Pin', lat: S.me.la, lon: S.me.lo } : null); if (!a || !S.to) return false;
  S.from = S.to; S.to = a; S.stops.reverse(); S.want = null; $('from').value = S.from ? S.from.name : ''; $('to').value = S.to ? S.to.name : ''; log('tap', { b: 'swap' }); N.buzz('12'); return true;
}
$('swap').onclick = () => { if (swapEnds() && S.to && S.from) { closeFind(); plan(); } };
$('trip-swap').onclick = () => { if (swapEnds() && S.to) { const t = $('trip'); t.classList.remove('flip'); void t.offsetWidth; t.classList.add('flip'); plan(); } };
function grip(g, row, i) {
  g.addEventListener('click', (e) => e.stopPropagation());
  g.addEventListener('pointerdown', (e) => {
    e.preventDefault(); e.stopPropagation(); g.setPointerCapture(e.pointerId);
    const rows = [...$('trip-ends').querySelectorAll('.trip-end')]; const h = row.getBoundingClientRect().height; const y0 = e.clientY; let to = i;
    row.classList.add('dragging'); N.buzz('12');
    const move = (ev) => {
      const dy = ev.clientY - y0; row.style.transform = `translateY(${dy}px)`; to = Math.max(0, Math.min(rows.length - 1, i + Math.round(dy / h)));
      rows.forEach((r, j) => { if (j !== i) r.style.transform = j > i && j <= to ? `translateY(${-h}px)` : j < i && j >= to ? `translateY(${h}px)` : ''; });
    };
    const up = () => {
      g.removeEventListener('pointermove', move); g.removeEventListener('pointerup', up); g.removeEventListener('pointercancel', up);
      rows.forEach((r) => { r.style.transform = ''; }); row.classList.remove('dragging');
      if (to !== i) reorder(i, to);
    };
    g.addEventListener('pointermove', move); g.addEventListener('pointerup', up); g.addEventListener('pointercancel', up);
  });
}
function reorder(i, to) {
  const list = [start(), ...realStops(), S.to]; const [x] = list.splice(i, 1); list.splice(to, 0, x);     // a new order: the pulled points belonged to the old one
  const pin = (p) => (p.kind === 'Me' ? { name: 'My location', kind: 'Pin', lat: p.lat, lon: p.lon } : p);
  S.from = list[0].kind === 'Me' ? null : list[0]; S.to = pin(list[list.length - 1]); S.stops = list.slice(1, -1).map(pin);
  log('tap', { b: 'reorder', from: i, to }); plan();
}
const savedAt = (p) => p && S.saved.find((x) => Math.abs(x.lat - p.lat) < 1e-4 && Math.abs(x.lon - p.lon) < 1e-4);
// the trip: start, any stops, end. Tap one to change it; drag the handle to reorder; add a stop at the bottom
function showTrip(a, b) {
  const box = $('trip-ends'); box.replaceChildren(); const real = realStops(); const list = [a, ...real, b];
  list.forEach((p, i) => {
    const kind = i === 0 ? 'from' : i === list.length - 1 ? 'to' : 'stop';
    const r = el('button', 'trip-end'); r.type = 'button';
    const dot = el('i', `dot ${kind === 'from' ? 'a' : kind === 'to' ? 'b' : 's'}`, kind === 'stop' ? String(i) : '');
    r.append(dot, el('span', '', p.name), el('small', '', kind === 'stop' ? `Stop ${i}` : kind === 'from' ? 'From' : 'To'));
    if (kind === 'stop') {
      const x = el('span', 'trip-x'); x.setAttribute('role', 'button'); x.setAttribute('aria-label', `Remove stop ${i}`); x.append(icon('close'));
      x.onclick = (e) => { e.stopPropagation(); S.stops.splice(S.stops.indexOf(real[i - 1]), 1); log('tap', { b: 'remove stop' }); plan(); }; r.append(x);
    }
    if (list.length > 2) { const g = el('span', 'grip'); g.setAttribute('aria-label', 'Drag to reorder'); g.append(icon('grip')); grip(g, r, i); r.append(g); }
    r.onclick = () => { S.stopAt = S.stops.indexOf(real[i - 1]); openFind(kind); };
    box.append(r);
  });
  const pulls = S.stops.length - real.length;
  if (pulls) { const r = el('div', 'trip-pulls'); const x = el('button', '', 'Clear'); x.type = 'button'; x.onclick = () => { log('tap', { b: 'clear pulls' }); noPulls(); S.want = null; plan(); }; r.append(el('i', 'dot via'), el('span', '', `Shaped by ${pulls} ${pulls === 1 ? 'point' : 'points'}`), x); box.append(r); }
  if (real.length < (DESK ? 25 : 5)) {
    const add = el('button', 'trip-add'); add.type = 'button'; add.append(icon('plus'), 'Add stop');
    add.onclick = () => { log('tap', { b: 'add stop' }); S.stopAt = S.stops.length; openFind('stop'); }; box.append(add);
  }
  $('trip-save').classList.toggle('on', !!savedAt(b)); $('trip-save').setAttribute('aria-label', savedAt(b) ? 'Edit saved place' : 'Save this place');
}
$('trip-save').onclick = () => { const s = savedAt(S.to); if (s) editPlace(s, false); else editPlace(S.to, true); };

/* choose a spot by tapping the map */
const CHOOSE = { to: ["Where you're going", 'Go here'], from: ['Where you start', 'Start here'], stop: ['A stop on the way', 'Add stop'], save: ['A place to save', 'Save place'] };
$('on-map').onclick = () => {
  S.choose = S.saving ? 'save' : S.field; closeFind(); document.body.classList.add('choosing'); $('choosing').hidden = false; $('crosshair').hidden = false;
  const [what, ok] = CHOOSE[S.choose] || CHOOSE.to; $('choosing-what').textContent = what; $('choosing-ok').textContent = ok;
  chooseName(); log('tap', { b: 'choose on map', for: S.choose });
};
let chooseN = 0;
async function chooseName() {
  const c = map.getCenter(); const n = ++chooseN; S.chooseName = null; $('choosing-name').textContent = '…';
  const name = await nearName({ lat: c.lat, lon: c.lng }); if (n === chooseN && S.choose) { S.chooseName = name; $('choosing-name').textContent = name; }
}
map.on('movestart', () => { if (S.choose) { chooseN++; S.chooseName = null; $('crosshair').classList.add('lift'); $('choosing-name').textContent = '…'; } });
map.on('moveend', () => { if (S.choose) { $('crosshair').classList.remove('lift'); chooseName(); } });
$('choosing-ok').onclick = () => chose(map.getCenter(), S.chooseName);
function endChoose() { S.choose = null; document.body.classList.remove('choosing'); $('choosing').hidden = true; $('crosshair').hidden = true; }
$('choosing-x').onclick = () => { const c = S.choose; endChoose(); if (c === 'save') S.saving = null; if ($('sheet').hidden) openFind(c === 'save' ? 'to' : c); };
async function nearName(p) { try { const r = await api(`/api/near?ll=${p.lat.toFixed(6)},${p.lon.toFixed(6)}`); if (r.name) return r.name; } catch { /* */ } return mapName(p) || 'Point on the map'; }
// the nearest named street drawn on the map, for when the search index has nothing close
function mapName(p) {
  const q = map.project([p.lon, p.lat]); let best = null; let bd = Infinity;
  for (const f of map.queryRenderedFeatures([[q.x - 40, q.y - 40], [q.x + 40, q.y + 40]])) {
    const n = f.properties[`name:${REGION.language || 'en'}`] || f.properties.name; if (!n || !/^roads_/.test(f.layer.id) || f.geometry.type === 'Point') continue;
    const cs = f.geometry.type === 'LineString' ? f.geometry.coordinates : f.geometry.coordinates.flat();
    for (const c of cs) { const d = dist(c, [p.lon, p.lat]); if (d < bd) { bd = d; best = n; } }
  }
  return best && bd < 150 ? `Near ${best}` : null;
}
async function chose(ll, name) {
  const c = S.choose; endChoose(); const p = { name: 'Point on the map', kind: 'Pin', lat: ll.lat, lon: ll.lng }; p.name = name || await nearName(p);
  if (c === 'save') { editPlace(p, true); return; }
  if (c === 'stop') { S.stops[S.stopAt] = p; plan(); return; }
  if (c === 'from') S.from = p; else S.to = p;
  if (S.to) plan(); else openFind('to');
}
$('find-saved').onclick = () => { openPlaces(); };

/* long-press the map: a pin */
let pinAt = null;
// hold on the map: from the main screen that spot becomes where you're going; with a route up, it can be a stop, the end or the start
let heldAt = 0;
function held(ll) {
  if (Date.now() - heldAt < 1200 || S.nav || S.choose || S.viewing || ['find', 'settings', 'places', 'place-edit', 'done'].some((id) => !$(id).hidden)) return;
  heldAt = Date.now(); N.buzz('25'); log('long press', { planning: !!S.to });
  const p = { name: 'Dropped pin', kind: 'Pin', lat: ll.lat, lon: ll.lng }; hidePin(); setSrc('sel', { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [ll.lng, ll.lat] } }] });
  if (!S.to) { nearName(p).then((n) => { p.name = n; setSrc('sel', empty); S.from = null; S.stops = []; S.to = p; plan(); }); return; }
  showPin(p, false);
}
let selId = null; let poisFilter = null;
// your streets and a route are both purple: with a route up, your streets step back
const STREETS = ['streets-service', 'streets-minor', 'streets-major', 'streets'];
const planningNow = () => document.body.classList.contains('planning');
// a road's width at a zoom, read from the map's own width (an interpolate on zoom), so yours can match it
function wAt(w, z) {
  if (typeof w === 'number') return w; if (!Array.isArray(w) || w[0] !== 'interpolate') return 2;
  const b = w[1][0] === 'exponential' ? w[1][1] : 1; const st = []; for (let i = 3; i < w.length; i += 2) st.push([w[i], typeof w[i + 1] === 'number' ? w[i + 1] : 2]);
  if (z <= st[0][0]) return st[0][1];
  for (let i = 1; i < st.length; i++) if (z <= st[i][0]) { const [z0, v0] = st[i - 1]; const [z1, v1] = st[i]; const t = b === 1 ? (z - z0) / (z1 - z0) : (b ** (z - z0) - 1) / (b ** (z1 - z0) - 1); return v0 + (v1 - v0) * t; }
  return st[st.length - 1][1];
}
// the map's width for that road, but never thinner than the old thin lines, so they still show zoomed out
const THIN = (z) => (z < 14 ? 0.8 + (z - 11) * 0.27 : z < 16 ? 1.6 + (z - 14) * 0.5 : z < 18 ? 2.6 + (z - 16) * 0.7 : 4 + (z - 18));
const streetW = (w) => ['interpolate', ['exponential', 1.5], ['zoom'], ...[11, 12, 13, 14, 15, 16, 17, 18, 19].flatMap((z) => [z, +Math.max(THIN(z), wAt(w, z)).toFixed(2)])];
const mix = (a, b, t) => { const h = (c) => { const m = /^#([0-9a-f]{6})$/i.exec(c.trim()); const n = m ? parseInt(m[1], 16) : 0; return [n >> 16, (n >> 8) & 255, n & 255]; }; const x = h(a); const y = h(b); return `#${x.map((v, i) => Math.round(v * t + y[i] * (1 - t)).toString(16).padStart(2, '0')).join('')}`; };
const STREETS_OP = ['interpolate', ['linear'], ['zoom'], 11, 0.5, 15, 0.75];
function streetsFade(on) { for (const id of STREETS) if (map.getLayer(id)) map.setPaintProperty(id, 'line-opacity', id === 'streets' ? (on ? 0.22 : STREETS_OP) : on ? 0.3 : 1); }
const streetsOn = () => SET.streets && !S.nav && !S.allRides;
function streetsVis() { for (const id of STREETS) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', streetsOn() ? 'visible' : 'none'); }
function hideOnMap(id) { if (!map.getLayer('pois')) return; if (!poisFilter) poisFilter = map.getFilter('pois'); map.setFilter('pois', ['all', poisFilter, ['!=', ['id'], id]]); }
function hidePin() {
  $('pin').hidden = true; pinMk.remove(); setSrc('sel', empty);
  if (selId !== null && map.getLayer('pois') && poisFilter) map.setFilter('pois', poisFilter); selId = null;
}
const KINDS = { station: 'Station', bus_stop: 'Bus stop', ferry_terminal: 'Pier', fast_food: 'Takeaway', cafe: 'Café', bar: 'Bar', restaurant: 'Restaurant', supermarket: 'Supermarket', convenience: 'Shop', park: 'Park', garden: 'Garden', museum: 'Museum', theatre: 'Theatre', library: 'Library', school: 'School', university: 'University', stadium: 'Stadium', attraction: 'Attraction', toilets: 'Toilets', drinking_water: 'Drinking water', post_office: 'Post office', books: 'Bookshop', clothes: 'Clothes shop', townhall: 'Town hall', zoo: 'Zoo', artwork: 'Artwork', beauty: 'Beauty', electronics: 'Electronics', marina: 'Marina', forest: 'Woods' };
// a place on the map you tapped: it becomes the pin, with what it is and how far
function showPlace(f, c) {
  const name = f.properties['name:en'] || f.properties.name; const kind = f.properties.kind;
  if (selId !== null || !$('pin').hidden) hidePin();
  selId = f.id ?? null; if (selId !== null) hideOnMap(selId);
  setSrc('sel', { type: 'FeatureCollection', features: [{ type: 'Feature', properties: { name, kind }, geometry: { type: 'Point', coordinates: c } }] });
  showPin({ name, kind: 'Pin', lat: c[1], lon: c[0] }, true, true);
  const km = S.me ? dist([S.me.lo, S.me.la], c) / 1000 : null;
  $('pin-sub').textContent = [KINDS[kind] || (kind ? kind[0].toUpperCase() + kind.slice(1).replace(/_/g, ' ') : ''), km !== null ? `${km < 10 ? km.toFixed(1) : Math.round(km)} km away` : ''].filter(Boolean).join(' · ');
}
$('pin-x').onclick = () => { hidePin(); };
function showPin(p, named, onMap) {
  pinAt = p; if (!onMap) { setSrc('sel', { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } }] }); $('pin-sub').textContent = ''; }
  $('pin').hidden = false; $('pin-name').textContent = named ? p.name : 'Dropped pin'; $('pin-from').hidden = !S.to; $('pin-stop').hidden = realStops().length >= (DESK ? 25 : 5); $('pin-to').className = `pill ${$('pin-stop').hidden ? 'go' : 'ghost'}`;     // with a route up, adding a stop is the likely one
  $('pin-stop').hidden = $('pin-stop').hidden || !S.to; $('pin-to').className = `pill ${$('pin-stop').hidden ? 'go' : 'ghost'}`;
  if (!named) nearName(p).then((n) => { if (pinAt === p) { p.name = n; $('pin-name').textContent = n; } });
}
map.on('contextmenu', (e) => held(e.lngLat));
(() => {
  // the phone doesn't always send a long press to the map, so time it here
  const c = map.getCanvasContainer(); let t = null; let at = null;
  const stop = () => { clearTimeout(t); t = null; };
  c.addEventListener('touchstart', (e) => {
    stop(); if (e.touches.length !== 1) return;
    const r = c.getBoundingClientRect(); const x = e.touches[0]; at = { x: x.clientX, y: x.clientY, p: [x.clientX - r.left, x.clientY - r.top] };
    t = setTimeout(() => { t = null; held(map.unproject(at.p)); }, 450);
  }, { passive: true });
  c.addEventListener('touchmove', (e) => { const x = e.touches[0]; if (t && (e.touches.length > 1 || Math.hypot(x.clientX - at.x, x.clientY - at.y) > 10)) stop(); }, { passive: true });
  c.addEventListener('touchend', stop, { passive: true }); c.addEventListener('touchcancel', stop, { passive: true });
})();
$('pin-stop').onclick = () => { S.stops.push(pinAt); hidePin(); log('tap', { b: 'pin stop' }); plan(); };
const pinMk = new maplibregl.Marker({ element: (() => { const w = el('div', 'pin-mk'); w.append(el('i', 'flag p')); return w; })(), anchor: 'bottom' });
$('pin-save').onclick = () => { hidePin(); editPlace(pinAt, true); };
$('pin-to').onclick = () => { S.to = pinAt; hidePin(); plan(); };
$('pin-from').onclick = () => { S.from = pinAt; hidePin(); if (S.to) plan(); else openFind('to'); };
map.on('click', (e) => {
  if (Date.now() - heldAt >= 800 && markTap(e)) return;
  if (S.viewing) return;     // a ride is up: taps are for that
  if (Date.now() - heldAt < 800) return;     // the end of a hold, not a tap
  if (dockIsOpen()) { dockOpen(false); return; }
  if (S.choose) { map.easeTo({ center: e.lngLat, duration: 400 }); return; }
  if (!$('pin').hidden) { hidePin(); return; }
  if (!S.nav && $('done').hidden) {
    const f = map.queryRenderedFeatures([[e.point.x - 10, e.point.y - 10], [e.point.x + 10, e.point.y + 10]]).find((x) => /^pois/.test(x.layer.id) && (x.properties['name:en'] || x.properties.name));
    if (f) { const c = f.geometry.type === 'Point' ? f.geometry.coordinates : [e.lngLat.lng, e.lngLat.lat]; showPlace(f, c); log('tap', { b: 'map place' }); return; }
  }
  if (S.res && map.getLayer('alts-hit')) { const h = map.queryRenderedFeatures(e.point, { layers: ['alts-hit'] })[0]; if (h) choose(h.properties.i, true); }
});

// a computer's screen: everything in a column on the left, the map clear beside it (desk.js, and the end of maps.css)
const wide = () => DESK && innerWidth >= 900;

/* ---------- planning ---------- */
const MODE = { fixie: 'cycle', ebike: 'cycle', walk: 'walk' };
const aMk = new maplibregl.Marker({ element: el('div', 'flag a') }); const bMk = new maplibregl.Marker({ element: el('div', 'flag b') });
// on a computer that doesn't know where it is, trips start from home
function start() { return S.from || (S.me ? { name: 'My location', kind: 'Me', lat: S.me.la, lon: S.me.lo } : DESK ? S.saved.find((p) => p.cat === 'home' && inside([p.lon, p.lat]) && S.to !== p) || null : null); }
// your stops; among them S.stops may have points the route's been pulled through (`shape`), which nobody stops at
const realStops = () => S.stops.filter((p) => !p.shape);
const noPulls = () => { S.stops = realStops(); };
// on a computer: ask where it is, and plan once it says. If it won't, pick a start
// (a browser's own question left unanswered never times out, so it's said here; answer it later and it still plans)
function planFromMe() {
  const w = S.waiting = S.to; toast('Finding where you are…', 15000); N.ask();
  setTimeout(() => { if (w && S.waiting === w && S.to === w && !S.from && $('find').hidden) { toast('Still no location. Allow it in the browser, or pick a start', 6000); openFind('from'); } }, 15000);
}
function noPlace(blocked) {
  const w = S.waiting; S.waiting = null; const why = blocked ? 'This browser is blocking your location' : "Couldn't find where you are"; log('no location', { blocked });
  if (w && w === S.to && !S.from) { toast(`${why}. Pick a start`, 6000); openFind('from'); } else toast(why, 4000);
}
async function plan() {
  if (S.viewing) hideRide();
  const a = start(); const b = S.to;
  if (!b) return;
  if (!a) { toast(DESK ? 'Where from?' : 'Waiting for your location… or pick a start'); if (!DESK) N.ask(); openFind('from'); return; }
  S.waiting = null; if (b.loop && !Number.isFinite(b.lat)) { b.lat = a.lat; b.lon = a.lon; }
  S.fitted = false; document.body.classList.add('planning'); streetsFade(true); $('sheet').hidden = false; setSheet(false);
  showTrip(a, b);
  for (const x of $('modes').children) x.classList.toggle('on', x.dataset.mode === SET.mode);
  showStyle();
  S.res = null; $('cards').replaceChildren(el('div', 'card', 'Working it out…')); $('go').disabled = true; $('nope').disabled = true; $('budget-gain').textContent = '';
  aMk.setLngLat([a.lon, a.lat]).addTo(map); if (b.loop) bMk.remove(); else bMk.setLngLat([b.lon, b.lat]).addTo(map); stopMarks();
  if (dockIsOpen()) dockOpen(false);
  if (S.by && S.by < Date.now()) S.by = null; const by = S.by && SET.mode === 'ebike' && !b.loop; showBy();
  const n = ++S.planN; if (by) await bays(); if (n !== S.planN) return;
  const body = { by: by ? byLeft() : undefined, a: [a.lat, a.lon], b: [b.lat, b.lon], loop: b.loop || undefined, mode: MODE[SET.mode], bike: SET.mode === 'ebike' ? 'ebike' : 'fixie', goal: SET.goal, oneway: SET.oneway, hills: SET.hills, extra: SET.extra, mins: LEANS.includes(SET.goal) ? SET.mins : undefined, light: { on: 'dark', off: 'light' }[SET.night] };
  if (S.stops.length) { body.via = S.stops.map((p) => [p.lat, p.lon]); body.shape = S.stops.map((p) => (p.shape ? 1 : 0)); }
  let r;
  const failed = (t) => { $('cards').replaceChildren(el('div', 'card', t)); setSrc('route', empty); setSrc('alts', empty); setSrc('turns', empty); };
  if (b.loop) { body.a = [a.lat, a.lon]; body.b = body.a; body.mins = b.loop; delete body.via; delete body.shape; }     // a round trip: back to where you are now
  try { r = await api(b.loop ? '/api/loop' : '/api/plan', body); } catch { if (n === S.planN) failed(DATA.have ? "The map data on the phone didn't load. Try again, or download it again in Settings" : 'Planning needs the map data. Download it in Settings'); return; }
  if (n !== S.planN) return;
  if (r.error) { failed(r.error); log('plan error', { error: r.error }); return; }
  $('nope').disabled = false;
  nameStops(r.options, realStops());
  { const pulled = S.stops.filter((p) => p.shape); const got = r.options[0].pulls || []; if (pulled.length && pulled.length === got.length) { pulled.forEach((p, i) => { [p.lon, p.lat] = got[i].ll; }); stopMarks(); } }     // a pulled point sits at the junction it went through
  S.res = r; S.plan = { id: `${new Date().toISOString().replace(/[:.]/g, '-')}`, body, a: { name: a.kind === 'Me' ? 'My location' : a.name, kind: a.kind }, b: { name: b.name, kind: b.kind }, stops: realStops().length };
  log('planned', { options: r.options.length, took: r.took });
  cards(); bayNote(); budgetGain(); byWords(r); choose(wanted(r.options), false); if (S.keepView) S.keepView = false; else fit(); r.options.forEach(nameChange); if (window.planned) planned(r);
}
// which option to open on: the kind asked for (a route sent from a computer, or the one you're pulling about), else the first
function wanted(os) { const w = S.want; if (!w) return 0; const i = os.findIndex((o) => o.name.toLowerCase().includes(w)); return i < 0 ? 0 : i; }
const stopMks = [];
function stopMarks() {
  stopMks.forEach((m) => m.remove()); stopMks.length = 0;
  let n = 0; S.stops.forEach((p) => { if (p.shape && S.nav) return; const m = new maplibregl.Marker({ element: p.shape ? el('div', S.stops.length > 12 ? 'flag via tiny' : 'flag via') : el('div', 'flag s', String(++n)) }).setLngLat([p.lon, p.lat]).addTo(map); stopMks.push(m); if (window.pullMark) pullMark(m, p); });
}
// the planner marks where each stop is; it's said and shown with the stop's name
function nameStops(os, list) { for (const o of os) for (const s of o.steps) if (s.kind === 'stop' && !s.change) { const p = list[s.stop]; if (p) s.onto = p.name; s.onto = s.onto || 'your stop'; s.text = /^Near /.test(s.onto) ? `Stop near ${s.onto.slice(5)}` : `Stop at ${s.onto}`; } }
const slim = (o) => ({ name: o.name, match: o.match, metres: o.metres, secs: o.secs, climb: o.climb, lanes: o.lanes, quiet: o.quiet, busy: o.busy, push: o.push, against: o.against, park: o.park, new: o.new, lights: o.lights, via: o.via, routes: o.routes, steps: o.steps.length });
const fmtMin = (s) => (s < 3600 ? `${Math.max(1, Math.round(s / 60))}` : `${Math.floor(s / 3600)}h${String(Math.round((s % 3600) / 60)).padStart(2, '0')}`);
const fmtKm = (m) => (m < 950 ? `${Math.round(m / 10) * 10} m` : `${(m / 1000).toFixed(1)} km`);
const clock = (ms) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
function cards() {
  const c = $('cards'); c.replaceChildren(); const scale = hillScale(S.res.options);
  S.res.options.forEach((o, i) => {
    const d = el('button', 'card'); d.type = 'button';
    d.append(el('div', 'nm', o.name));
    const big = el('div', 'big', fmtMin(o.secs)); big.append(el('small', '', o.secs < 3600 ? 'min' : '')); d.append(big);
    const sub = el('div', 'sub'); sub.dataset.i = i; d.append(sub); cardSub(sub, o);
    d.append(hills(o, scale)); d.onclick = () => choose(i, true); c.append(d);
  });
}
function cardSub(e, o) { e.textContent = o.change ? changeSub(o) : `${o.slow > 80 ? `${fmtKm(o.slow)} slow zone · ` : ''}${fmtKm(o.metres)} · arrive ${clock(Date.now() + o.secs * 1000)}${o.via.length ? ` · ${o.via.slice(0, 2).join(', ')}` : ''}`; }
setInterval(() => { if (S.res && !$('sheet').hidden) for (const e of document.querySelectorAll('#cards .sub')) if (S.res.options[e.dataset.i]) cardSub(e, S.res.options[e.dataset.i]); }, 30000);
// the height along each way, all cards on the same scale so they compare at a glance
function hillScale(os) {
  const hs = os.flatMap((o) => (o.prof || []).map((p) => p[1])); if (!hs.length) hs.push(0);
  return { lo: Math.min(...hs), hi: Math.max(Math.min(...hs) + 20, ...hs), far: Math.max(...os.map((o) => o.metres)) };
}
function hills(o, k) {
  const w = el('div', 'hills'); const p = o.prof || []; const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '0 0 100 30'); svg.setAttribute('preserveAspectRatio', 'none');
  if (p.length > 1) {
    const x = (m) => (100 * m / k.far).toFixed(2); const y = (h) => (28 - 24 * (h - k.lo) / (k.hi - k.lo)).toFixed(2);
    const top = p.map(([m, h]) => `${x(m)},${y(h)}`).join(' L');
    const area = document.createElementNS(NS, 'path'); area.setAttribute('d', `M${x(p[0][0])},30 L${top} L${x(p[p.length - 1][0])},30 Z`); area.setAttribute('class', 'hill-fill');
    const ln = document.createElementNS(NS, 'path'); ln.setAttribute('d', `M${top}`); ln.setAttribute('class', 'hill-line'); ln.setAttribute('vector-effect', 'non-scaling-stroke');
    svg.append(area, ln);
  }
  const lab = el('div', 'hill-words'); lab.append(el('b', '', `${o.climb} m`), ' up');
  w.append(svg, lab); return w;
}
// swiping the cards picks the one that lands in the middle, and shows it on the map
let swipeT;
function swiped() {
  const c = $('cards'); if (!S.res || !c.children.length || wide()) return;
  const mid = c.getBoundingClientRect().left + c.clientWidth / 2; let best = 0; let d = Infinity;
  [...c.children].forEach((x, j) => { const r = x.getBoundingClientRect(); const e = Math.abs(r.left + r.width / 2 - mid); if (e < d) { d = e; best = j; } });
  if (best !== S.sel && S.res.options[best]) choose(best, 'swipe');
}
$('cards').addEventListener('scroll', () => { clearTimeout(swipeT); swipeT = setTimeout(swiped, 120); }, { passive: true });
$('cards').addEventListener('scrollend', () => { clearTimeout(swipeT); swiped(); });
const feats = (o, c = o.line) => ({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: c } }] });
let drawAnim = 0;
function choose(i, tapped) {
  S.sel = i; const o = S.res.options[i]; showChange(o);
  [...$('cards').children].forEach((c, j) => c.classList.toggle('on', j === i));
  if (tapped) { if (tapped !== 'swipe') $('cards').children[i].scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' }); N.buzz('12'); log('choose', { i, name: o.name, by: tapped === 'swipe' ? 'swipe' : 'tap' }); }
  if (window.deskChose) deskChose(o);
  setSrc('alts', { type: 'FeatureCollection', features: S.res.options.flatMap((x, j) => (j === i ? [] : [{ type: 'Feature', properties: { i: j }, geometry: { type: 'LineString', coordinates: x.line } }])) });
  // draw the chosen route in, start to end
  const full = feats(o); const total = o.line.length; const t0 = performance.now(); const id = ++drawAnim;
  setSrc('turns', empty); $('go').disabled = false;
  if (lite()) { setSrc('route', full); setSrc('turns', turnsOf(o)); return; }
  const step = (t) => {
    if (id !== drawAnim) return;
    const f = Math.min(1, (t - t0) / 650); const upto = Math.max(2, Math.round(total * (1 - Math.pow(1 - f, 3))));
    setSrc('route', feats(o, o.line.slice(0, upto)));
    if (f < 1) requestAnimationFrame(step); else { setSrc('route', full); setSrc('turns', turnsOf(o)); }
  };
  requestAnimationFrame(step);
}
function fit() {
  const o = S.res.options; const xs = o.flatMap((x) => x.line); let w = 180; let s = 90; let e = -180; let n = -90;
  for (const [x, y] of xs) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
  // into the space the sheet leaves, however tall it is (its real height, not where its slide-in animation has got to)
  const sh = $('sheet'); const vis = sh.hidden ? 0 : sh.offsetHeight - (sheetSmall ? Math.max(0, sh.scrollHeight - 210) : 0);
  const inset = parseInt(cssv('--top') || 0, 10); let top = inset + 56; let bottom = vis + 18;
  if (innerHeight - top - bottom < 160) top = inset + 16;
  bottom = Math.min(bottom, innerHeight - top - 120);
  S.fitted = true; if (vis) document.body.style.setProperty('--sheet', `${vis}px`);     // the side buttons sit just above it
  map.fitBounds([[w, s], [e, n]], { padding: wide() ? { top: 60, bottom: 60, left: 60, right: 100 } : { top, bottom, left: 36, right: 64 }, duration: 700, bearing: 0, pitch: 0 });
}
// moving the map yourself stops it refitting when the sheet changes size
map.on('movestart', (e) => { if (e.originalEvent) S.fitted = false; });
for (const b of $('modes').children) b.onclick = () => { SET.mode = b.dataset.mode; save(); log('tap', { b: 'mode', mode: SET.mode }); showBays(); plan(); };
/* the kind of route: a small menu beside the bike, showing the one you're on */
const STYLE = { usual: 'Usual', quiet: 'Quieter', new: 'New streets', parks: 'Scenic' };
const LEANS = ['quiet', 'new', 'parks'];     // these take a longer way for it, up to the minutes on the slider
function showStyle() {
  $('style-name').textContent = STYLE[SET.goal] || 'Usual'; showBudget();
  for (const x of $('goals').querySelectorAll('[data-goal]')) { const on = x.dataset.goal === SET.goal; x.classList.toggle('on', on); x.setAttribute('aria-checked', on); }
}
function styleMenu(open) {
  const m = $('goals'); const b = $('style'); m.hidden = !open; b.setAttribute('aria-expanded', open);
  if (!open) return;
  const r = b.getBoundingClientRect(); const h = m.offsetHeight;
  m.style.right = `${Math.max(8, innerWidth - r.right)}px`;
  m.style.top = `${r.bottom + 8 + h < innerHeight - 8 ? r.bottom + 8 : Math.max(8, r.top - 8 - h)}px`;     // below if it fits, else above
  m.querySelector('.on')?.focus();
}
$('style').onclick = (e) => { e.stopPropagation(); styleMenu($('goals').hidden); };
document.addEventListener('pointerdown', (e) => { if (!$('goals').hidden && !$('goals').contains(e.target) && !$('style').contains(e.target)) styleMenu(false); }, true);
$('sheet').addEventListener('scroll', () => styleMenu(false));
$('goals').querySelector('.style-more').addEventListener('click', () => styleMenu(false));
for (const b of $('goals').querySelectorAll('[data-goal]')) b.onclick = () => {
  styleMenu(false); if (b.dataset.goal === SET.goal) return;
  SET.goal = b.dataset.goal; save(); showStyle(); log('tap', { b: 'goal', goal: SET.goal }); if (SET.goal === 'new' && !SET.streets) flipStreets(); plan();
};
/* quieter, new streets and scenic: how much longer the trip can be, as a slider in minutes, and what that time bought */
const MINS = [2, 5, 10, 15, 20, 30, 45, 60];
const minsAt = (i) => MINS[Math.max(0, Math.min(MINS.length - 1, i))];
const minWords = (m) => (m >= 60 ? '1 hour' : `${m} min`);
function budgetText(m) { const t = $('budget-text'); t.replaceChildren('Up to ', el('b', '', minWords(m)), ' longer'); }
function showBudget() {
  const on = LEANS.includes(SET.goal) && !(S.to && S.to.loop); $('budget').hidden = !on; if (!on) return;     // a round trip's time is its own
  let i = MINS.indexOf(SET.mins); if (i < 0) { i = MINS.findIndex((m) => m >= SET.mins); if (i < 0) i = MINS.length - 1; }
  const r = $('budget-r'); r.value = i; r.style.setProperty('--fill', `${(100 * i) / (MINS.length - 1)}%`); budgetText(MINS[i]);
  r.setAttribute('aria-valuetext', `up to ${minWords(MINS[i])} longer`);
}
$('budget-r').addEventListener('input', (e) => {
  const i = Number(e.target.value); budgetText(minsAt(i)); e.target.style.setProperty('--fill', `${(100 * i) / (MINS.length - 1)}%`); N.buzz('6');
});
$('budget-r').addEventListener('change', (e) => {
  const m = minsAt(Number(e.target.value)); if (m === SET.mins) return;
  SET.mins = m; save(); showBudget(); log('tap', { b: 'budget', mins: m }); $('budget-gain').textContent = ''; plan();
});
// under the slider: what the extra time gets you on the new-streets (or park) route, against the quickest way
function budgetGain() {
  const g = $('budget-gain'); g.textContent = ''; g.classList.remove('none');
  if (!S.res || !LEANS.includes(SET.goal)) return;
  const os = S.res.options; const quick = Math.min(...os.map((o) => o.secs));
  const o = os.find((x) => /^(Most (new|park)|Quietest)/.test(x.name));
  if (!o) { g.textContent = SET.goal === 'new' ? 'Nothing new that close. Try more time' : SET.goal === 'quiet' ? 'Nothing quieter that close. Try more time' : 'No greener way that close. Try more time'; g.classList.add('none'); return; }
  const more = Math.round((o.secs - quick) / 60);
  const what = SET.goal === 'new' ? (o.new >= 50 ? `${fmtKm(o.new)} new` : 'Little new') : SET.goal === 'quiet' ? `${o.busy ? `${o.busy}%` : 'None'} on busy roads` : `${o.park}% green`;
  g.textContent = `${what} · ${more > 0 ? `+${more} min` : 'no slower'}`;
}
/* bike share docks, from OpenStreetMap (amenity=bicycle_rental), made with the rest of the map data */
let BAYS = null;
async function bays() {
  if (BAYS) return BAYS;
  try { const r = await fetch(`${DATAPATH}docks.json`); if (r.ok) { BAYS = await r.json(); try { localStorage.setItem('maps.bays', JSON.stringify(BAYS)); } catch { /* */ } } } catch { /* */ }
  if (!BAYS) try { BAYS = JSON.parse(localStorage.getItem('maps.bays') || 'null'); } catch { /* */ }
  if (BAYS) setSrc('bays', { type: 'FeatureCollection', features: BAYS.map(([x, y]) => ({ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [x, y] } })) });
  return BAYS;
}
function showBays() {
  const on = SET.mode === 'ebike'; if (on) bays(); if (window.showZones) showZones();
  for (const id of ['bays', 'bays-p']) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
}
// in e-bike mode: how far the nearest bay is from where you're going
async function bayNote() {
  const n = $('bay-note'); n.hidden = true;
  if (SET.mode !== 'ebike' || !S.to || S.by) return;
  const all = await bays(); if (!all || SET.mode !== 'ebike' || !S.to) return;
  const b = [S.to.lon, S.to.lat]; let best = Infinity; let at = null;
  for (const p of all) { if (Math.abs(p[1] - b[1]) > 0.02) continue; const d = dist(b, p); if (d < best) { best = d; at = p; } }
  n.querySelector('span').textContent = best <= 500 ? `Nearest known bay ${fmtKm(best)} from there` : 'No bay data there, so park anywhere';
  n.querySelector('.bay-go')?.remove();
  if (at && best > 30 && best <= 500 && !S.to.bay) {
    const g = el('button', 'pill ghost bay-go', 'End there'); g.type = 'button';
    g.onclick = async () => { log('tap', { b: 'end at bay', m: Math.round(best) }); const p = { name: 'Bay', kind: 'Pin', lat: at[1], lon: at[0], bay: true }; p.name = `Bay ${(await nearName(p)).replace(/^Near /, 'near ')}`; toast(`Then ${fmtKm(best)} on foot to ${S.to.name}`, 4000); S.to = p; plan(); };
    n.append(g);
  }
  n.hidden = false;
}
function clearPlan() {
  if (SET.mode !== FRESH.mode || SET.goal !== FRESH.goal) { Object.assign(SET, FRESH); save(); showBays(); }
  S.by = null; S.want = null; S.sent = null; showChange(null); S.res = null; S.planN++; S.stops = []; stopMarks(); $('sheet').hidden = true; document.body.classList.remove('planning'); streetsFade(false); setSrc('route', empty); setSrc('turns', empty); setSrc('alts', empty); aMk.remove(); bMk.remove();
  $('where-text').textContent = 'Where to?'; suggest();
}
$('sheet-x').onclick = () => { log('tap', { b: 'close plan' }); clearPlan(); S.to = null; S.from = null; };
// the side buttons sit just above the dock, however tall it is
function dockSize() { requestAnimationFrame(() => { const h = $('dock').getBoundingClientRect().height; if (!h) return; document.documentElement.style.setProperty('--dock', `${h}px`); if (!document.body.classList.contains('dock-open')) localStorage.setItem('maps.dock', JSON.stringify(Math.round(h))); }); }
window.addEventListener('resize', dockSize);
// none of these: what's wrong, and which way you'd go. Kept, but nothing reads it yet
const nopeWhy = new Set();
$('nope').onclick = () => {
  if (!S.res) return;
  nopeWhy.clear(); for (const b of $('nope-why').children) b.classList.remove('on'); $('nope-note').value = '';
  $('nope-card').hidden = false; log('open', { panel: 'none of these' });
};
for (const b of $('nope-why').children) b.onclick = () => { const r = b.dataset.r; if (nopeWhy.has(r)) nopeWhy.delete(r); else nopeWhy.add(r); b.classList.toggle('on', nopeWhy.has(r)); N.buzz('8'); };
const closeNope = () => { $('nope-card').hidden = true; document.activeElement.blur(); };
$('nope-x').onclick = closeNope;
$('nope-send').onclick = () => {
  const note = $('nope-note').value.trim(); closeNope(); if (!S.res || !S.plan) return;
  N.send('pick', S.plan.id, JSON.stringify({ plan: S.plan.id, picked: -1, why: [...nopeWhy], note, options: S.res.options.map(slim) }));
  if (SET.mode !== 'walk' && nopeWhy.size) learnRating(null, null, { kind: 'nav', mode: SET.mode }, null, [...nopeWhy]).catch(() => {});
  log('none of these', { why: [...nopeWhy], note: note.length }); toast('Noted on the phone. Share the log in Settings to pass it on');
};

/* the sheet: drag down to see the map, up to see it all */
let sheetSmall = false;
function setSheet(small) { sheetSmall = small; const s = $('sheet'); s.style.setProperty('--drag', small ? `${Math.max(0, s.scrollHeight - 210)}px` : '0px'); setTimeout(() => { document.body.style.setProperty('--sheet', `${s.getBoundingClientRect().height - (small ? Math.max(0, s.scrollHeight - 210) : 0)}px`); if (S.res && S.fitted && !S.nav && !s.hidden) fit(); }, 400); }
(() => {
  // anywhere on the sheet: up or down moves the sheet, sideways is left to the cards
  let x0 = null; let y0 = null; let d0 = 0; let on = false; let id = 0; const s = $('sheet'); const g = $('grab');
  s.addEventListener('pointerdown', (e) => { if (e.target.closest('input[type=range]')) return; x0 = e.clientX; y0 = e.clientY; on = false; id = e.pointerId; d0 = sheetSmall ? Math.max(0, s.scrollHeight - 210) : 0; });
  window.addEventListener('pointermove', (e) => {
    if (y0 === null || e.pointerId !== id) return; const dx = e.clientX - x0; const dy = e.clientY - y0;
    if (!on) { if (Math.abs(dy) < 10 || Math.abs(dy) < Math.abs(dx) * 1.2) return; on = true; s.classList.add('dragging'); try { s.setPointerCapture(id); } catch { /* */ } }
    s.style.setProperty('--drag', `${Math.max(0, d0 + dy)}px`);
  });
  const end = (e) => {
    if (y0 === null) return; const dy = e.clientY - y0; const was = on; const tap = !on && Math.abs(dy) < 6 && Math.abs(e.clientX - x0) < 6 && g.contains(e.target); y0 = null; on = false; s.classList.remove('dragging');
    if (was) { setSheet(dy > 60 ? true : dy < -40 ? false : sheetSmall); log('sheet', { small: sheetSmall }); s.addEventListener('click', (c) => { c.stopPropagation(); c.preventDefault(); }, { capture: true, once: true }); setTimeout(() => s.dispatchEvent(new Event('click')), 0); } else if (tap) setSheet(!sheetSmall);
  };
  window.addEventListener('pointerup', end); window.addEventListener('pointercancel', (e) => { if (on) end(e); else { y0 = null; } });
})();

/* ---------- navigating ---------- */
function cumul(line) { const c = [0]; for (let i = 1; i < line.length; i++) c.push(c[i - 1] + dist(line[i - 1], line[i])); return c; }
function dist(a, b) { const k = Math.cos((a[1] * Math.PI) / 180); const dx = (b[0] - a[0]) * 111195 * k; const dy = (b[1] - a[1]) * 111195; return Math.hypot(dx, dy); }
function project(line, c, p, from, to) {
  let best = { d: 1e9, m: 0, i: 0 }; const k = Math.cos((p[1] * Math.PI) / 180);
  for (let i = Math.max(1, from); i < Math.min(line.length, to); i++) {
    const a = line[i - 1]; const b = line[i]; const ax = (a[0] - p[0]) * 111195 * k; const ay = (a[1] - p[1]) * 111195; const bx = (b[0] - p[0]) * 111195 * k; const by = (b[1] - p[1]) * 111195;
    const dx = bx - ax; const dy = by - ay; const L = dx * dx + dy * dy; const t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0;
    const d = Math.hypot(ax + dx * t, ay + dy * t); if (d < best.d) best = { d, m: c[i - 1] + (c[i] - c[i - 1]) * t, i };
  }
  return best;
}
// the point m metres along a line, and which way the line runs there
function posAt(line, c, m) {
  m = Math.max(0, Math.min(m, c[c.length - 1])); let lo = 1; let hi = c.length - 1;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (c[mid] < m) lo = mid + 1; else hi = mid; }
  const a = line[lo - 1]; const b = line[lo]; const f = (m - c[lo - 1]) / Math.max(c[lo] - c[lo - 1], 1e-6); return [a[0] + (b[0] - a[0]) * f, a[1] + (b[1] - a[1]) * f];
}
const bearingOf = (a, b) => ((Math.atan2((b[0] - a[0]) * Math.cos((a[1] * Math.PI) / 180), b[1] - a[1]) * 180) / Math.PI + 360) % 360;
const lineBrg = (n, m) => bearingOf(posAt(n.o.line, n.c, m - 6), posAt(n.o.line, n.c, m + 18));
// the arrow slides to each new place over about a second, along the line when it's on it, so it moves smoothly between GPS fixes
let glideId = 0;
function glideStop() { cancelAnimationFrame(glideId); glideId = 0; }
function glide(to) {
  const n = S.nav; const from = n.pos; n.pos = to; glideStop();
  const put = (q) => { me.setLngLat(q.ll); navEl.style.transform = `rotate(${q.brg}deg)`; };
  if (!from || lite() || document.hidden || S.away) { put(to); return; }
  const t0 = performance.now(); const T = 900; const turn = ((to.brg - from.brg + 540) % 360) - 180;
  const step = (t) => {
    const f = Math.min(1, (t - t0) / T); const e = f * (2 - f);
    if (from.on && to.on && to.m >= from.m && to.m - from.m < 120) { const m = from.m + (to.m - from.m) * e; put({ ll: posAt(n.o.line, n.c, m), brg: from.brg + turn * e }); }
    else put({ ll: [from.ll[0] + (to.ll[0] - from.ll[0]) * e, from.ll[1] + (to.ll[1] - from.ll[1]) * e], brg: from.brg + turn * e });
    if (f < 1 && S.nav === n) glideId = requestAnimationFrame(step); else glideId = 0;
  };
  glideId = requestAnimationFrame(step);
}
const ROT = { left: -90, right: 90, 'slight left': -45, 'slight right': 45, 'sharp left': -135, 'sharp right': 135, uturn: 180 };
// the trip being guided is kept on the phone too, so it carries on if the page has to start again mid-ride
const NAVKEY = 'maps.nav';
function keepNav() { const n = S.nav; if (!n) { localStorage.removeItem(NAVKEY); return; } try { localStorage.setItem(NAVKEY, JSON.stringify({ o: n.o, first: n.first, started: n.started, reroutes: n.reroutes, left: n.left, act: n.act, due: n.due, going: n.going, onfoot: n.onfoot, by: S.by, to: S.to, plan: S.plan })); } catch { /* too big: no matter */ } }
function go() {
  const o = S.res.options[S.sel]; const p = S.plan;
  if (o.onfoot) { SET.mode = 'walk'; Object.assign(p.body, { mode: 'walk', bike: undefined, by: undefined }); showBays(); } else if (!o.change) p.body.by = undefined;     // walking it all, or riding it all after all
  S.nav = { o, first: o, c: cumul(o.line), i: 1, m: 0, said: {}, off: 0, offSince: 0, lastReroute: 0, follow: true, started: Date.now(), reroutes: 0, left: realStops(), act: 0, due: 0, going: false };
  const meta = { kind: 'nav', plan: p.id, mode: SET.mode, goal: SET.goal, oneway: SET.oneway, lite: lite(), saver: SAVER.on, a: p.a, b: p.b, to: [S.to.lat, S.to.lon], option: { name: o.name, match: o.match, secs: o.secs, metres: o.metres, line: o.line, steps: o.steps, via: o.via } };
  guideScreen(o); startRecording(meta); keepNav();
  log('go', { option: o.name, secs: o.secs, metres: o.metres });
  showStep(); if (SET.voice) N.say(`${o.steps[0].text}. ${fmtMin(o.secs)} minutes.`);
  if (S.me) navStep(S.me);
}
// back into a trip after the page started again (the ride itself never stopped)
function resumeNav(k, info) {
  S.to = k.to; S.plan = k.plan; S.res = null; S.by = k.by || null; if (k.o.change && !k.onfoot) showChange(k.o);
  S.nav = { o: k.o, first: k.first || k.o, c: cumul(k.o.line), i: 1, m: 0, said: {}, off: 0, offSince: 0, lastReroute: 0, follow: true, started: k.started, reroutes: k.reroutes || 0, left: k.left || [], act: k.act || 0, due: k.due || 0, going: !!k.going, onfoot: !!k.onfoot };
  S.ride = { started: info.started, metres: info.metres || 0, secs: 0, meta: { kind: 'nav' } }; $('rec').hidden = false; $('record').classList.add('on');
  guideScreen(k.o); log('nav resumed', { option: k.o.name, ago: Math.round((Date.now() - k.started) / 1000) });
  showStep(); if (S.me) navStep(S.me);
}
function guideScreen(o) {
  closeFind(); $('sheet').hidden = true; document.body.classList.remove('planning'); document.body.classList.add('navigating'); streetsVis();
  $('hud').hidden = false; $('set-off').hidden = true; navPut(navShut(), true); navRoads(true); setSrc('alts', empty); setSrc('route', feats(o)); setSrc('turns', turnsOf(o));
  N.awake(!lite()); shine(); phoneGuide(true);
}
$('go').onclick = go;
function nextStep() { const n = S.nav; return n.o.steps.find((s) => s.m > n.m + 4) || n.o.steps[n.o.steps.length - 1]; }
// the next turn to speak: a road that only changes its name shows on screen, but there's nothing to do about it
function nextTurn() { const n = S.nav; return n.o.steps.find((s) => s.m > n.m + 4 && s.kind !== 'continue') || n.o.steps[n.o.steps.length - 1]; }
// after a new route: the next turn, with how far it is unless you're on it
function sayNext() {
  const n = S.nav; const s = nextTurn(); const g = s.m - n.m; const near = g <= 60;
  if (g < 260) { n.said[`${s.m}f`] = 1; if (near) n.said[`${s.m}n`] = 1; }     // not again a second later
  if (s.kind === 'arrive') say('Straight on to the end');
  else say(near ? s.text : `In ${g >= 1050 ? `${(g / 1000).toFixed(1).replace('.0', '')} kilometres` : roundM(g)}, ${lower(s.text)}`);
}
function showStep() {
  const n = S.nav; const s = nextStep(); const togo = Math.max(0, s.m - n.m);
  $('turn-dist').textContent = s.kind === 'arrive' && togo < 30 ? 'Here' : fmtKm(togo).replace(' ', ' ');
  $('turn-name').textContent = s.kind === 'arrive' ? (S.to ? S.to.name : 'Arrive') : s.onto;
  $('turn-then').textContent = s.then || (s.kind === 'turn' ? s.text.split(' onto')[0] : '');
  drawBend($('arrow'), s); $('arrow2').toggleAttribute('hidden', !s.then); if (s.then) drawBend($('arrow2'), n.o.steps[n.o.steps.indexOf(s) + 1] || s);
  $('turn').classList.toggle('soon', togo < 60 && s.kind !== 'arrive');
  const left = Math.max(0, n.o.secs - planSecs(n.o, n.m)) * paceNow(n);
  $('nav-left').textContent = fmtMin(left); $('nav-min').hidden = left >= 3600; $('nav-eta').textContent = clock(Date.now() + left * 1000); $('nav-km').textContent = ((n.o.metres - n.m) / 1000).toFixed(1);
  n.late = Math.round(n.act - n.due);
  guideNote(s, togo, left);
}
/* the phone's side of guiding: the app shows over the lock screen, the next turn sits in the notification (and on the lock screen),
   and leaving the app turns the map into a small floating window */
let lastGuide = ''; let guideAt = 0;
function phoneGuide(on) { lastGuide = ''; try { if (N.guiding) N.guiding(on, !!SET.float); } catch (e) { log('guiding failed', { e: String(e) }); } }
function guideNote(s, togo, left) {
  if (!N.guide) return;
  const arrive = s.kind === 'arrive';
  const dist = arrive && togo < 30 ? 'Here' : fmtKm(togo);
  const text = arrive ? `Arrive at ${S.to ? S.to.name : 'the end'}` : s.text;
  const sub = `${S.nav.going || !byBike(S.nav) ? '' : 'Starts when you ride · '}${fmtMin(left)}${left < 3600 ? ' min' : ''} · arrive ${clock(Date.now() + left * 1000)}`;
  const k = `${dist}|${text}|${sub}`; const now = Date.now();
  if (k === lastGuide || (lastGuide.split('|')[1] === text && now - guideAt < 2500)) return;     // a new turn at once, the distance every few seconds
  lastGuide = k; guideAt = now;
  N.guide(JSON.stringify({ dist, text, sub, mod: arrive ? '' : s.mod || '', a: bendOf(s), arrive: arrive || s.kind === 'stop', frac: Math.min(1, S.nav.m / S.nav.o.metres) }));
}
// your pace against the plan, for the arrival time: the seconds you've taken (act) and the seconds the plan gave for the same
// stretch (due), added up over the whole trip, so a new route part way doesn't upset it. Not counted: waiting before you set off,
// more than 90 s of any stop, and time off the route. Early on the plan is the better guess, so it starts from there: PACE_LEAN is
// how strongly, in seconds. 600 did best over a couple of hundred recorded rides, played back as riders from 20% faster to 20% slower
const PACE_LEAN = 600;
const paceNow = (n) => Math.min(1.4, Math.max(0.7, (n.act + PACE_LEAN) / (n.due + PACE_LEAN)));
function countPace(n, on) {
  const now = Date.now(); const dt = n.at ? Math.min(60, (now - n.at) / 1000) : 0; n.at = now;
  const was = n.paceAt && n.paceAt.o === n.o ? n.paceAt.m : null; n.paceAt = { o: n.o, m: n.m };
  if (!n.going || !on || was === null) return;
  const dm = n.m - was; n.halt = dm > 1 ? 0 : (n.halt || 0) + dt; if (n.halt > 90) return;
  if (dm > 60 + 15 * dt) return;     // a jump along the line (a short cut), not riding
  n.act += dt; n.due += planSecs(n.o, n.m) - planSecs(n.o, was);
}
// not going yet. On foot, 40 m is setting off. With a bike you may hang around first, or walk to one: the trip waits until you
// ride (ridingFrom() in repeats.js) or say so, with no new routes or turns meanwhile, and starts from where the bike was
const byBike = (n) => !n.onfoot && !!S.plan && (S.plan.body || {}).mode !== 'walk';
function waiting(n, p, at) {
  const away = dist(n.from, at) > 40; if (!byBike(n)) { if (away) setOff('walking'); return; }
  if ((p.acc || 10) < 35) { const t = p.t || Date.now(); n.fixes = (n.fixes || []).filter((q) => t - q.t < 75000 && q.t < t); n.fixes.push({ la: p.la, lo: p.lo, spd: p.spd, t }); }
  if (n.fixes && ridingFrom(n.fixes) >= 0) setOff('riding'); else $('set-off').hidden = !(away || Date.now() - n.started > 20000);
}
function setOff(why) {
  const n = S.nav; if (!n || n.going) return; n.going = true; n.fixes = null; n.fresh = byBike(n); $('set-off').hidden = true; log('set off', { why, waited: Math.round((Date.now() - n.started) / 1000) }); keepNav();
}
$('set-off').onclick = () => { log('tap', { b: 'set off' }); setOff('button'); if (S.nav && S.me) navStep(S.me); };
function navStep(p) {
  const n = S.nav; const at = [p.lo, p.la];
  if (!n.from) n.from = at;
  if (!n.going) waiting(n, p, at);
  // until you've set off, only the start of the line counts: standing still, GPS wobble could match a later bit that passes close by
  if (!n.step) n.step = at; if (!n.going && dist(n.step, at) > 15) { n.gone = (n.gone || 0) + dist(n.step, at); n.step = at; }
  const upTo = Math.max(80, (n.gone || 0) * 1.1 + 40);     // further along if you've walked that way
  let pr = n.going ? project(n.o.line, n.c, at, n.i - 30, n.i + 400) : project(n.o.line, n.c, at, 1, Math.max(2, n.c.findIndex((x) => x > upTo) + 1 || n.c.length));
  if (n.going && pr.d > 60) pr = project(n.o.line, n.c, at, 1, n.o.line.length);
  const good = (p.acc || 10) < 35;
  if (pr.d < 30 || !good) { n.i = pr.i; n.m = Math.max(n.m, pr.m); n.offSince = 0; }
  else if (!n.offSince) n.offSince = Date.now();
  if (!n.going && byBike(n) && !n.offSince && n.m > 500) setOff('along the route');     // very slow, but on the way
  if (n.fresh && !n.offSince) n.fresh = false;     // set off along the line after all
  countPace(n, !n.offSince);
  if (n.o.change && !n.onfoot && !n.offSince && n.m >= n.o.change.m - 15) footNow('there');
  shine();
  $('nav-speed').textContent = p.spd >= 0 ? Math.round(p.spd * 3.6) : '—';
  { const k = p.spd >= 0 ? p.spd * 3.6 : -1; const c = k < 0 ? '' : k < 15 ? 's0' : k < 20 ? 's1' : k < 25 ? 's2' : 's3'; const e = $('speed'); if (!e.classList.contains(c)) { e.classList.remove('s0', 's1', 's2', 's3'); if (c) e.classList.add(c); } }
  // on the route: the arrow sits on the line (the GPS wanders a few metres either side), pointing along it. Off it: where the GPS says
  const on = !n.offSince; const ll = on ? posAt(n.o.line, n.c, n.m) : at;
  const brg = on ? lineBrg(n, n.m) : p.spd > 1.5 && Number.isFinite(p.brg) ? p.brg : S.heading !== null && S.heading !== undefined ? S.heading : n.pos ? n.pos.brg : 0;
  glide({ ll, brg, m: n.m, on });
  setSrc('done', { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: [...n.o.line.slice(0, n.i), ll] } }] });
  showStep();
  // speak and buzz ahead of turns: further out when moving fast
  const s = nextTurn(); const togo = s.m - n.m; const v = Math.max(3, p.spd || 4); const far = Math.min(250, Math.max(90, v * 18)); const near = Math.max(25, v * 6);
  const key = `${s.m}`;
  if (!n.going && n.offSince) { /* off getting the bike: no turns yet */ } else if (s.kind !== 'arrive') {
    if (togo < far && togo > near * 1.6 && !n.said[`${key}f`]) { n.said[`${key}f`] = 1; say(`In ${roundM(togo)}, ${lower(s.text)}`); }
    if (togo < near && !n.said[`${key}n`] && !s.change) { n.said[`${key}n`] = 1; n.said[`${key}f`] = 1; say(s.text + (s.then ? `, ${s.then}` : '')); if (buzzy()) N.buzz(/left/.test(s.mod) ? '90,120,90' : /right/.test(s.mod) ? '90,120,90,120,90' : '200'); }
  } else if (togo < 25) { arrive(); return; }
  // a new route once you've been off this one for 7 s, and only if you've moved since you set off or since the last one: standing
  // in a building or a park, the line can start further away than that
  if (n.going && n.offSince && Date.now() - n.offSince > (n.fresh ? 0 : 7000) && Date.now() - n.lastReroute > 15000 && !n.asking && (n.fresh || dist(n.turnedAt || n.from, at) > 40)) reroute(p);
  else byCheck(p);
  if (n.follow) camera(on ? { ...p, lo: ll[0], la: ll[1], brg, spd: Math.max(p.spd || 0, 2), snap: true } : p);
}
const roundM = (m) => (m > 150 ? `${Math.round(m / 50) * 50} metres` : `${Math.round(m / 10) * 10} metres`);
const lower = (t) => t.charAt(0).toLowerCase() + t.slice(1);
// turn buzzes are for walks, with the phone in a pocket; on the bike it's on the bars and you see and hear the turns
const buzzy = () => SET.buzz && SET.mode === 'walk';
function say(t) { if (SET.voice) N.say(t); log('said', { t }); }
let camAt = 0;
function camera(p, now_) {
  if (S.away && !now_) return;     // nobody's looking
  const now = Date.now(); if (lite() && !now_ && now - camAt < 4000) return; camAt = now;
  const brg = p.snap || (p.spd > 1.8 && Number.isFinite(p.brg)) ? p.brg : S.heading !== null ? S.heading : map.getBearing();
  map.easeTo({ center: [p.lo, p.la], bearing: brg, pitch: SET.d3 && !lite() ? 55 : 0, zoom: ((p.spd || 0) > 7 ? 16.4 : 17) - (S.pip ? 0.8 : 0) - (S.nav && (() => { const t = nextStep(); const g = t.m - S.nav.m; return t.kind !== 'arrive' && g < 150 && g > 10; })() ? 0.6 : 0), duration: lite() ? 0 : 900, offset: [0, innerHeight * (S.pip ? 0.12 : 0.18)] });
}
$('recentre').onclick = () => { const n = S.nav; n.follow = true; $('recentre').hidden = true; if (n.pos && n.pos.on && S.me) camera({ ...S.me, lo: n.pos.ll[0], la: n.pos.ll[1], brg: n.pos.brg, snap: true }); else if (S.me) camera(S.me); };
// the points a route was pulled through that are still ahead, put back among the stops still ahead for a new plan from p. One
// you've already got round another way (it's no nearer to what follows than you are) is let go
function onVia(n, keep, p) {
  const all = keep.map((x) => ({ x, m: ((n.o.stops || [])[n.left.indexOf(x)] || { m: Infinity }).m })); const pulls = (n.o.pulls || []).filter((q) => q.m > n.m + 25).map((q) => ({ x: { lat: q.ll[1], lon: q.ll[0] }, m: q.m, pull: 1 }));
  const list = [...all, ...pulls].sort((u, v) => u.m - v.m); const end = { x: S.to };
  while (list.length && list[0].pull) { const next = (list[1] || end).x; if (dist([p.lo, p.la], [next.lon, next.lat]) > dist([list[0].x.lon, list[0].x.lat], [next.lon, next.lat]) + 40) break; list.shift(); }
  return { via: list.map((q) => [q.x.lat, q.x.lon]), shape: list.map((q) => (q.pull ? 1 : 0)) };
}
// the option that carries on with the trip you chose. "Another way" only says it was different, so that one's found by its streets:
// the most of what was left of it, or the best way when none has much of it
function sameKind(options, n) {
  const name = n.o.name.split(',')[0]; if (name !== 'Another way') return options.find((x) => x.name.startsWith(name)) || options[0];
  const left = n.o.line.slice(Math.max(0, n.i - 1)); const c = cumul(left); const all = c[c.length - 1]; if (left.length < 2 || !all) return options[0];
  const kept = options.map((o) => { const oc = cumul(o.line); let k = 0; for (let i = 0; i <= 60; i++) if (project(o.line, oc, posAt(left, c, (all * i) / 60), 1, o.line.length).d < 20) k++; return k / 61; });
  const most = Math.max(...kept); return most < 0.4 ? options[0] : options[kept.findIndex((k) => k >= most - 0.03)];     // near enough the same: the one listed first
}
async function reroute(p) {
  const n = S.nav; n.lastReroute = Date.now(); const { fresh } = n; if (!fresh) n.reroutes++;     // fresh: setting off from where the bike was, which isn't leaving the route
  log('reroute', { fresh: !!fresh, off: Math.round(project(n.o.line, n.c, [p.lo, p.la], 1, n.o.line.length).d), m: Math.round(n.m), away: !!S.away }); if (n.told !== n.offSince) { n.told = n.offSince; if (!fresh) say('Rerouting'); }
  const mine = n.asking = {}; const old = n.o;
  if (!fresh) N.send('feedback', `${S.ride ? S.ride.id || S.plan.id : S.plan.id}-off-${n.reroutes}`, JSON.stringify({ plan: S.plan.id, kind: 'left route', at: [p.la, p.lo], m: Math.round(n.m), option: n.o.name }));
  try {
    const keep = n.left.filter((x, i) => ((n.o.stops || [])[i] ? n.o.stops[i].m : Infinity) > n.m + 25);     // stops still ahead
    let { via, shape } = onVia(n, keep, p);
    if (S.plan.body.loop) {     // a round trip: back onto the loop a little way on, and round the rest of it
      const tot = n.c[n.c.length - 1]; via = []; shape = undefined;
      for (let k = 1; k <= 4; k++) { const m = n.m + 300 + ((tot - n.m - 300) * k) / 5; if (m < tot - 200) { const j = n.c.findIndex((x) => x >= m); if (j > 0) via.push([n.o.line[j][1], n.o.line[j][0]]); } }
    }
    const r = await api('/api/plan', { ...onward(S.plan.body), loop: undefined, mins: S.plan.body.loop ? undefined : S.plan.body.mins, a: [p.la, p.lo], via, shape });
    if (S.nav !== n || n.o !== old || r.error || !r.options) return;     // ended, or you've asked for another way meanwhile
    if (!n.offSince) { log('reroute not needed'); return; }     // back on the line before it came
    if (S.plan.body.loop) for (const o of r.options) o.steps = o.steps.filter((x) => x.kind !== 'stop');
    nameStops(r.options, keep); n.left = keep;
    const o = sameKind(r.options, n);
    Object.assign(n, { o, c: cumul(o.line), i: 1, m: 0, said: {}, offSince: 0, pos: n.pos ? { ...n.pos, on: false } : null }); setSrc('route', feats(o)); setSrc('turns', turnsOf(o)); n.turnedAt = [p.lo, p.la]; if (fresh) { n.first = o; n.fresh = false; } showChange(o); nameChange(o); showStep(); keepNav(); sayNext();
    log('rerouted', { ms: Date.now() - n.lastReroute, away: !!S.away });
  } catch (e) { log('reroute failed', { e: String(e) }); /* keep the old line; try again in a bit */ } finally { if (n.asking === mine) n.asking = null; }
}
/* the trip bar is the top of a sheet: drag it up for the trip so far and the options, down to put them away (or tap it) */
const navShut = () => Math.max(0, $('navsheet').offsetHeight - $('navbar').offsetHeight);
let navAt = null;     // how far down the sheet is: 0 open, navShut() shut
function navPut(y, drag) { const sh = $('navsheet'); sh.classList.toggle('drag', !!drag); navAt = Math.max(0, Math.min(navShut(), y)); sh.style.transform = `translateY(${navAt}px)`; document.body.classList.toggle('nav-open', navAt < navShut() - 30); }
const navOpen = () => navAt !== null && navAt < navShut() - 2;
function navMore(on) {
  if (on === undefined) on = !navOpen(); if (on && !S.nav) return;
  if (on) { navTouch = Date.now(); navFill(); }
  navPut(on ? 0 : navShut()); if (on) log('open', { panel: 'nav options' });
}
let navTick = 0; let navTouch = 0;
$('navsheet').addEventListener('pointerdown', () => { navTouch = Date.now(); }, true);
function navFill() {
  const n = S.nav; if (!n) return; const loop = !!(S.plan && S.plan.body && S.plan.body.loop);
  for (const [id, on] of [['nm-theme', dark], ['nm-lite', lite()], ['nm-voice', SET.voice], ['nm-3d', SET.d3 && !lite()]]) { $(id).classList.toggle('on', on); $(id).setAttribute('aria-pressed', on); }
  $('nm-voice').querySelector('use').setAttribute('href', SET.voice ? '#i-voice' : '#i-mute');
  $('nm-fast').classList.toggle('on', /fastest/i.test(n.o.name)); $('nm-best').classList.toggle('on', /^best/i.test(n.o.name));
  const part = !!n.o.change && !n.onfoot; for (const id of ['nm-fast', 'nm-best']) { $(id).disabled = loop; $(id).hidden = part; } $('nm-walk').hidden = !part;     // riding, with a walk to come
  $('nm-skip').hidden = !navStopsAhead().length;
  navSoFar(); clearInterval(navTick); navTick = setInterval(() => { if (!navOpen()) { clearInterval(navTick); return; } navSoFar(); if (Date.now() - navTouch > 12000 && S.me && S.me.spd > 2) navMore(false); }, 1000);     // left open while riding: the map comes back by itself
}
// the trip so far: time riding, distance done (as the phone records it) and the average
function navSoFar() {
  const n = S.nav; if (!n) return; const secs = (Date.now() - n.started) / 1000; const m = S.ride && S.ride.metres ? S.ride.metres : n.m;
  $('nm-time').textContent = secs < 3600 ? `${Math.floor(secs / 60)}:${String(Math.floor(secs % 60)).padStart(2, '0')}` : `${Math.floor(secs / 3600)}h${String(Math.floor((secs % 3600) / 60)).padStart(2, '0')}`;
  $('nm-dist').textContent = (m / 1000).toFixed(1); $('nm-avg').textContent = secs > 60 && m > 100 ? Math.round((m / secs) * 3.6) : '—';
}
(() => {
  const bar = $('navbar'); let y0 = null; let at0 = 0; let moved = false; let last = []; 
  bar.addEventListener('pointerdown', (e) => { if (!S.nav) return; y0 = e.clientY; at0 = navAt === null ? navShut() : navAt; moved = false; last = [[e.clientY, performance.now()]]; bar.setPointerCapture(e.pointerId); navFill(); });
  bar.addEventListener('pointermove', (e) => { if (y0 === null) return; const dy = e.clientY - y0; if (Math.abs(dy) > 6) moved = true; if (moved) navPut(at0 + dy, true); last.push([e.clientY, performance.now()]); if (last.length > 5) last.shift(); });
  const up = () => {
    if (y0 === null) return; y0 = null;
    if (!moved) { navMore(); return; }
    const [a, b] = [last[0], last[last.length - 1]]; const v = performance.now() - b[1] > 120 ? 0 : (b[0] - a[0]) / Math.max(1, b[1] - a[1]);     // px per ms, down is positive; held still before letting go, no flick
    const open = v < -0.3 ? true : v > 0.3 ? false : navAt < navShut() / 2; navMore(open); log('drag', { panel: 'nav options', open });
  };
  bar.addEventListener('pointerup', up); bar.addEventListener('pointercancel', up);
  // pulled down from the top of the options: the sheet goes down with it
  const more = $('navmore'); let t0 = null;
  more.addEventListener('touchstart', (e) => { t0 = more.scrollTop <= 0 ? e.touches[0].clientY : null; }, { passive: true });
  more.addEventListener('touchmove', (e) => { if (t0 === null) return; const dy = e.touches[0].clientY - t0; if (dy > 0 && more.scrollTop <= 0) navPut(dy, true); }, { passive: true });
  more.addEventListener('touchend', () => { if (t0 === null) return; t0 = null; navMore(navAt < 60); });
  new ResizeObserver(() => { if (S.nav && !navOpen()) navPut(navShut()); }).observe($('navsheet'));
})();
map.on('click', () => { if (navOpen()) navMore(false); });
$('nm-theme').onclick = () => { pickTheme(dark ? 'light' : 'dark'); navFill(); };
$('nm-lite').onclick = () => {
  if (lite()) liteOff(); else if (SAVER.on && SET.saver) saverSkip(false); else { SET.lite = true; save(); }
  log('setting', { lite: SET.lite, saver: SAVER.on, from: 'nav' }); liteNow(); navFill(); toast(lite() ? 'Battery saver mode on' : 'Battery saver mode off');
};
$('nm-voice').onclick = () => { SET.voice = !SET.voice; save(); log('setting', { voice: SET.voice, from: 'nav' }); navFill(); if (SET.voice) say('Voice on'); };
$('nm-3d').onclick = () => {
  if (lite()) { toast('The map stays flat in battery saver mode'); return; }
  SET.d3 = !SET.d3; save(); log('setting', { d3: SET.d3, from: 'nav' }); navFill(); if (S.me) camera(S.me, true);
};
// the stops still ahead, and where each is along the route now
function navStopsAhead() { const n = S.nav; if (!n) return []; return (n.left || []).map((x, i) => ({ p: x, m: (n.o.stops || [])[i] ? n.o.stops[i].m : Infinity })).filter((x) => x.m > n.m + 25); }
$('nm-fast').onclick = () => { log('tap', { b: 'quickest from here' }); navMore(false); navReplan(navStopsAhead().map((x) => x.p), 'fast', 'Finding the fastest way'); };
$('nm-best').onclick = () => { log('tap', { b: 'best from here' }); navMore(false); navReplan(navStopsAhead().map((x) => x.p), 'best', 'Finding the best way for you'); };
$('nm-skip').onclick = () => { const a = navStopsAhead(); log('tap', { b: 'skip stop' }); navMore(false); navReplan(a.slice(1).map((x) => x.p), null, `Skipping ${a[0].p.name}`); };
$('nm-bad').onclick = () => { log('tap', { b: 'bad road' }); navMore(false); markHere(); };
// plan again from where you are: with the stops given, keeping to the same kind of way unless asked for another
async function navReplan(left, want, words) {
  const n = S.nav; if (!n || !S.me) { toast('Waiting for your location'); return; }
  say(words); toast(`${words}…`, 2500);
  try {
    const r = await api('/api/plan', { ...onward(S.plan.body), loop: undefined, mins: S.plan.body.mins, a: [S.me.la, S.me.lo], b: [S.to.lat, S.to.lon], ...(want === 'fast' || want === 'walk' ? { via: left.map((x) => [x.lat, x.lon]), shape: undefined } : onVia(n, left, S.me)) });
    if (S.nav !== n) return;
    if (r.error || !r.options) { toast(r.error || "Couldn't plan that", 3500); return; }
    nameStops(r.options, left); n.left = left;
    const pick = want === 'fast' ? r.options.find((x) => /fastest/i.test(x.name)) || r.options.reduce((x, y) => (y.secs < x.secs ? y : x)) : want === 'best' ? r.options.find((x) => /^best/i.test(x.name)) : r.options.find((x) => x.name.startsWith(n.o.name.split(',')[0]));
    const o = pick || r.options[0];
    Object.assign(n, { o, c: cumul(o.line), i: 1, m: 0, said: {}, offSince: 0, pos: n.pos ? { ...n.pos, on: false } : null }); setSrc('route', feats(o)); setSrc('turns', turnsOf(o)); showChange(o); nameChange(o); showStep(); keepNav();
    log('nav replanned', { want, stops: left.length, option: o.name, secs: o.secs, offline: !!r.offline }); say(`${fmtMin(o.secs)} minutes`);
    if (S.me) navStep(S.me);
  } catch { toast("Couldn't plan that", 3500); }
}
function arrive() {
  say(`You've arrived${S.to ? ` at ${S.to.name}` : ''}`); if (buzzy()) N.buzz('60,80,60,80,200');
  log('arrived', { secs: Math.round((Date.now() - S.nav.started) / 1000), planned: S.nav.first.secs, reroutes: S.nav.reroutes });
  endNav('arrived');
}
$('nav-end').onclick = () => { log('tap', { b: 'end nav' }); endNav('ended'); };
function endNav(why) {
  const n = S.nav; if (!n) return; S.nav = null; keepNav(); glideStop(); navRoads(false); clearInterval(navTick); navAt = null; $('navsheet').style.transform = ''; document.body.classList.remove('nav-open'); if (S.me) me.setLngLat([S.me.lo, S.me.la]); $('hud').hidden = true; document.body.classList.remove('navigating'); showChange(null); N.awake(false); shine(); phoneGuide(false);
  map.easeTo({ pitch: 0, bearing: 0, duration: 600 }); setSrc('done', empty); streetsVis();
  stopRecording(why, n);
}

/* ---------- recording ---------- */
// rides this page stopped itself: the phone's word that they've ended comes a moment later and must not end the next one
const stoppedHere = new Set();
function stopRide(why) { const id = N.stop(why); if (id) stoppedHere.add(String(id)); return id; }
function startRecording(meta) {
  if (JSON.parse(N.info()).recording) { stopRide('new ride'); if (S.ride) toast('Your ride so far is saved. Recording this trip now'); }
  N.lite(lite()); N.start(JSON.stringify({ ...meta, app: S.ver, bike: SET.mode }));
  S.ride = { started: Date.now(), metres: 0, secs: 0, meta }; $('rec').hidden = false; $('record').classList.add('on'); recTick(); log('record', { kind: meta.kind });
}
function recTick() {
  if (!S.ride) return; const s = Math.round((Date.now() - S.ride.started) / 1000);
  $('rec-text').textContent = `REC ${(S.ride.metres / 1000 || 0).toFixed(1)} KM · ${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
setInterval(recTick, 1000);
function stopRecording(why, nav) {
  const id = stopRide(why); const r = S.ride; S.ride = null; $('rec').hidden = true; $('record').classList.remove('on');
  if (r) finished(id, r, nav);
}
function rideEnded(d) { if (d.id && stoppedHere.has(String(d.id))) return; if (S.ride) { log('ride ended elsewhere', { why: d.why }); const r = S.ride; S.ride = null; $('rec').hidden = true; $('record').classList.remove('on'); if (S.nav) { S.nav = null; keepNav(); $('hud').hidden = true; document.body.classList.remove('navigating'); phoneGuide(false); map.easeTo({ pitch: 0, bearing: 0, duration: 600 }); } finished(d.id, r, null); } }
$('rec-stop').onclick = () => { log('tap', { b: 'stop rec' }); if (S.nav) endNav('stopped'); else stopRecording('stopped', null); };
$('record').onclick = () => {
  if (S.ride) { $('rec-stop').click(); return; }
  startRecording({ kind: 'free', mode: SET.mode }); toast('Recording. Ride, and stop when you\'re done'); S.follow = true; $('locate').classList.add('follow');
};
function checkRide() {
  try {
    const i = JSON.parse(N.info());
    if (!i.recording) { if (!S.nav) localStorage.removeItem(NAVKEY); return; }
    if (S.ride) return;
    N.listen();
    let k = null; try { k = JSON.parse(localStorage.getItem(NAVKEY) || 'null'); } catch { /* */ }
    if (k && k.o && Math.abs(k.started - i.started) < 120000) { resumeNav(k, i); return; }
    S.ride = { started: i.started, metres: i.metres, secs: 0, meta: {} }; $('rec').hidden = false; $('record').classList.add('on');
  } catch { /* */ }
}

/* ---------- after: how it went ---------- */
let verdict = null; const reasons = new Set(); let doneCtx = null; let doneRide = null;
function finished(id, r, nav) {
  let pts = []; try { pts = JSON.parse(N.ride(String(id || ''))).filter((p) => Number.isFinite(p.la) && (p.acc || 0) < 40); } catch { /* */ }
  const whole = pts.length; pts = rideOnly(pts, nav && nav.onfoot && !nav.footAt ? 'walk' : (r.meta || {}).mode);     // the walk to the bike isn't the ride
  let m = 0; const moving = movingSecs(pts); let top = 0;
  for (let i = 1; i < pts.length; i++) {
    m += dist([pts[i - 1].lo, pts[i - 1].la], [pts[i].lo, pts[i].la]); if (pts[i].spd) top = Math.max(top, pts[i].spd);
  }
  // from setting off to getting there: standing about at either end isn't the trip (the same as in your rides)
  const trip = pts.length > 1 ? trimEnds(pts) : pts; const all = Math.round(r.started ? (Date.now() - r.started) / 1000 : pts.length > 1 ? (pts[pts.length - 1].t - pts[0].t) / 1000 : 0);
  const secs = trip.length > 1 && trip.length < whole ? Math.round((trip[trip.length - 1].t - trip[0].t) / 1000) : all;
  S.lastMode = nav && nav.onfoot && !nav.footAt ? 'walk' : (r.meta || {}).mode; $('done-slow').hidden = true; $('done-tip').hidden = pts.length < 2;
  hideRide(); setSrc('track', { type: 'FeatureCollection', features: pts.length > 1 ? [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: pts.map((p) => [p.lo, p.la]) } }] : [] });
  let same = null;
  if (nav) {
    const L = nav.first.line; setSrc('plan', { type: 'FeatureCollection', features: [{ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: L } }] }); setSrc('route', empty); setSrc('turns', empty);
    const c = cumul(L); const near = pts.filter((p) => project(L, c, [p.lo, p.la], 1, L.length).d < 25).length; same = pts.length ? Math.round((100 * near) / pts.length) : null;
  }
  const st = $('done-stats'); st.replaceChildren();
  const box = (b, s) => { const d = el('div'); d.append(el('b', '', b), el('small', '', s)); st.append(d); };
  box((m / 1000).toFixed(1), 'km'); box(fmtMin(secs), secs < 3600 ? 'min' : 'time'); box(moving > 30 ? (m / moving * 3.6).toFixed(1) : '—', 'km/h moving');
  $('done-match').textContent = nav ? `${same === null ? '' : `${same}% on the planned route. `}Planned ${fmtMin(nav.first.secs)}${nav.first.secs < 3600 ? ' min' : ''}, took ${fmtMin(secs)}.` : `${pts.length} points recorded.`;
  $('ask-route').hidden = !nav; verdict = null; reasons.clear(); $('note').value = '';
  [...$('verdict').children, ...$('reasons').children].forEach((b) => b.classList.remove('on'));
  doneCtx = { id, nav: nav ? { plan: S.plan && S.plan.id, option: nav.first.name, planned: nav.first.secs, metres: nav.first.metres, reroutes: nav.reroutes, late: nav.late } : null, metres: Math.round(m), secs, waited: all - secs, moving: Math.round(moving), top: Math.round(top * 36) / 10, same };
  $('done-title').textContent = m < 150 ? 'Ended early' : nav && nav.o && m > nav.first.metres * 0.8 ? 'Nice one' : nav ? 'Ended' : 'Nice one';
  $('done').hidden = false; document.body.classList.add('finished');
  if (pts.length > 1) { let w = 180; let s = 90; let e = -180; let n = -90; for (const p of pts) { w = Math.min(w, p.lo); e = Math.max(e, p.lo); s = Math.min(s, p.la); n = Math.max(n, p.la); } map.fitBounds([[w, s], [e, n]], { padding: { top: 80, bottom: $('done').getBoundingClientRect().height + 30, left: 40, right: 40 }, duration: 700, maxZoom: 16, bearing: 0, pitch: 0 }); }
  log('finished', doneCtx);
  $('done-new').hidden = true; setSrc('fresh', empty);
  if (S.lastMode === 'ebike') noticeSlow(nav && nav.footAt ? pts.filter((p) => p.t < nav.footAt) : pts).catch((e) => log('slow zones failed', { e: String(e) }));
  $('done-learn').hidden = true; doneRide = { first: nav && nav.first, meta: r.meta || {} };
  if (pts.length > 5) {
    learnRide(String(id || ''), nav && nav.footAt ? pts.filter((p) => p.t < nav.footAt) : pts, r.meta, nav && nav.first).then((o) => { if (!$('done').hidden && doneCtx && doneCtx.id === id) learnCard(o); }).catch((e) => log('learn failed', { e: String(e) }));
    keepRide(id, pts, r && r.meta);
    if (m > 300) rideList(true).then((list) => { const t = tripRank(list, list.find((x) => x.id === String(id))); if (t && !$('done').hidden) { $('done-match').textContent += ` ${t}.`; doneCtx.rank = t; } }).catch(() => {});
    api('/api/new', { id: String(id), pts: pts.map((p) => [p.la, p.lo]) }).then((r) => {
      if (!r || !r.metres || $('done').hidden) return; doneCtx.fresh = r.metres;
      $('new-m').textContent = `${fmtKm(r.metres)} of new streets`; $('new-names').textContent = r.names.length ? r.names.slice(0, 6).join(', ') + (r.names.length > 6 ? ` and ${r.names.length - 6} more` : '') : 'Paths with no name';
      $('done-new').hidden = false; N.buzz('20,60,20');
      setSrc('fresh', { type: 'FeatureCollection', features: r.lines.map((c) => ({ type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: c } })) }); loadStreets();
    }).catch(() => {});
  }
}
for (const b of $('verdict').children) b.onclick = () => { verdict = b.dataset.v; [...$('verdict').children].forEach((x) => x.classList.toggle('on', x === b)); N.buzz('10'); };
for (const b of $('reasons').children) b.onclick = () => { const r = b.dataset.r; if (reasons.has(r)) reasons.delete(r); else reasons.add(r); b.classList.toggle('on', reasons.has(r)); };
function closeDone() { closeMark(); setSrc('markpick', empty); $('done').hidden = true; document.body.classList.remove('finished'); setSrc('track', empty); setSrc('fresh', empty); setSrc('plan', empty); clearPlan(); S.to = null; S.from = null; }
$('done-send').onclick = () => {
  if (!doneCtx) { closeDone(); return; }
  N.send('feedback', `${doneCtx.id || Date.now()}-after`, JSON.stringify({ ...doneCtx, verdict, reasons: [...reasons], note: $('note').value.trim() }));
  if (doneRide && doneRide.first) learnRating(doneCtx, doneRide.first, doneRide.meta, verdict, [...reasons]).catch(() => {});
  log('feedback', { verdict, reasons: [...reasons], note: $('note').value.trim().length }); toast('Saved'); closeDone();
};
$('done-skip').onclick = () => { if (!doneCtx) { closeDone(); return; } N.send('feedback', `${doneCtx.id || Date.now()}-after`, JSON.stringify({ ...doneCtx, verdict: null })); closeDone(); };

/* ---------- your rides: the list, one on the map, and how a trip compares with the times you've done it in ---------- */
let RIDES = null; S.viewing = false;
// each ride's summary and a slimmed line, worked out once from the phone's recording and kept (the recordings stay too)
const RIDEKEY = 'maps.rides';
const rideSums = () => { try { return JSON.parse(localStorage.getItem(RIDEKEY) || '{}'); } catch { return {}; } };
function slimLine(pts, tol = 4) {     // Douglas-Peucker in metres: a ride's line in a few hundred points
  if (pts.length < 3) return pts; const k = Math.cos((pts[0][1] * Math.PI) / 180) * 111195; const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1; const st = [[0, pts.length - 1]];
  while (st.length) {
    const [a, b] = st.pop(); const [ax, ay] = [pts[a][0] * k, pts[a][1] * 111195]; const [bx, by] = [pts[b][0] * k, pts[b][1] * 111195]; const L = Math.hypot(bx - ax, by - ay) || 1e-9; let best = 0; let at = -1;
    for (let i = a + 1; i < b; i++) { const x = pts[i][0] * k; const y = pts[i][1] * 111195; const d = Math.abs((bx - ax) * (ay - y) - (ax - x) * (by - ay)) / L; if (d > best) { best = d; at = i; } }
    if (best > tol) { keep[at] = 1; st.push([a, at], [at, b]); }
  }
  return pts.filter((_, i) => keep[i]).map(([x, y]) => [+x.toFixed(6), +y.toFixed(6)]);
}
function rideSummary(id, raw) {
  const meta = raw.find((x) => x.type === 'start') || {}; const pts = rideOnly(trimEnds(raw.filter((p) => Number.isFinite(p.la) && (p.acc || 0) < 40)), meta.mode === 'walk' || meta.bike === 'walk' ? 'walk' : 'cycle');
  if (pts.length < 5) return null;
  let m = 0; for (let i = 1; i < pts.length; i++) m += dist([pts[i - 1].lo, pts[i - 1].la], [pts[i].lo, pts[i].la]);
  if (m < 200) return null;     // a tap on Go that went nowhere isn't a trip
  const name = (e) => (e && e.name && e.kind !== 'Me' ? e.name : '');
  return { id, t: pts[0].t, secs: Math.round((pts[pts.length - 1].t - pts[0].t) / 1000), metres: Math.round(m), mode: meta.mode === 'walk' || meta.bike === 'walk' ? 'walk' : 'cycle',
    from: name(meta.a), to: name(meta.b), a: [pts[0].la, pts[0].lo], b: [pts[pts.length - 1].la, pts[pts.length - 1].lo], line: slimLine(pts.map((p) => [p.lo, p.la])), go: Math.round(movingSecs(pts)), p: paceOf(pts) };
}
function keepRide(id, pts, meta) {
  if (!id) return; const sums = rideSums(); const raw = [{ type: 'start', ...(meta || {}) }, ...pts]; const r = rideSummary(String(id), raw); if (!r) return;
  sums[r.id] = r; try { localStorage.setItem(RIDEKEY, JSON.stringify(sums)); } catch (e) { log('rides not kept', { e: String(e) }); } RIDES = null;
}
async function rideList(fresh) {
  if (RIDES && !fresh) return RIDES;
  const sums = rideSums(); let ids = []; try { ids = JSON.parse(N.rides()); } catch { /* */ } let changed = false;
  const now = JSON.parse(N.info()).ride;
  for (const id of Object.keys(sums)) if (sums[id] && sums[id].metres < 200) { sums[id] = 0; changed = true; }     // kept before that rule
  for (const id of ids) {
    if ((sums[id] !== undefined && (!sums[id] || sums[id].go !== undefined)) || id === now) continue;     // no `go`: kept by a version before speeds
    let raw = []; try { raw = JSON.parse(N.ride(id)); } catch { /* */ }
    sums[id] = rideSummary(id, raw) || sums[id] || 0; changed = true;     // 0: too short to keep, don't look again
  }
  if (changed) try { localStorage.setItem(RIDEKEY, JSON.stringify(sums)); } catch (e) { log('rides not kept', { e: String(e) }); }
  const mine = Object.values(sums).filter(Boolean).sort((a, b) => b.t - a.t); RIDES = window.withHistory ? withHistory(mine) : mine; return RIDES;     // (these scripts load one at a time, and this can be asked for early)
}
const walkish = (m) => m === 'walk' || m === 'run';
// what it was: a ride, a walk (or a run), or transport. The app only records the first two; a history from elsewhere (server.js) can have them all
const sortOf = (r) => (walkish(r.mode) ? 'walk' : ['cycle', 'fixie', 'ebike', undefined, ''].includes(r.mode) ? 'ride' : 'other');
const onFoot = (l) => l.filter((r) => sortOf(r) !== 'other');
const WHAT = { run: 'A run', walk: 'A walk', train: 'Train', tube: 'Tube', bus: 'Bus', car: 'Drive', drive: 'Drive', boat: 'Boat', ferry: 'Ferry', flight: 'Flight', tram: 'Tram' };
const rideTitle = (r) => (r.from && r.to ? `${r.from} to ${r.to}` : r.to ? `To ${r.to}` : r.from ? `From ${r.from}` : WHAT[r.mode] || (sortOf(r) === 'other' ? 'A trip' : 'A ride'));
// which of them the lists show: only a question once there's transport among them
function ofWhat(l) { const any = l.some((r) => sortOf(r) === 'other'); for (const id of ['you-what', 'rides-what']) { $(id).hidden = !any; for (const b of $(id).children) b.classList.toggle('on', b.dataset.v === SET.what); } return !any || SET.what === 'all' ? l : l.filter((r) => sortOf(r) === SET.what); }
const mmss = (s) => `${s < 3600 ? Math.floor(s / 60) : `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}`}:${String(Math.round(s % 60)).padStart(2, '0')}`;
const dayTime = (t) => new Date(t).toLocaleString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
const nWay = (list) => { const w = list.filter((r) => sortOf(r) === 'walk').length; const o = list.filter((r) => sortOf(r) === 'other').length; const c = list.length - w - o; const n = (k, one, many) => (k ? `${k.toLocaleString('en-GB')} ${k === 1 ? one : many}` : ''); if (o && w + c) return `${list.length.toLocaleString('en-GB')} trips`; return [n(c, 'ride', 'rides'), n(w, 'walk', 'walks'), n(o, 'trip', 'trips')].filter(Boolean).join(', '); };
const rideBits = (r, rank) => [dayTime(r.t), fmtKm(r.metres), `${fmtMin(r.secs)}${r.secs < 3600 ? ' min' : ''}`, rank.startsWith('Your fastest') ? 'your fastest' : ''].filter(Boolean).join(' · ');
function rideRow(list, r, from) {
  const li = el('li'); li.dataset.ride = r.id; const b = el('button'); b.type = 'button'; const rank = tripRank(list, r); const w = el('span', 'hit-words'); w.append(el('b', '', rideTitle(r)), el('small', '', rideBits(r, rank)));
  const ic = el('span', 'hit-ico'); ic.append(icon({ walk: 'outdoors', other: 'travel' }[sortOf(r)] || 'clock')); b.append(ic, w); b.onclick = () => showRide(r, rank, from); li.append(b); return li;
}
async function openRides() {
  $('rides').hidden = false; const u = $('rides-list'); u.replaceChildren(el('li', 'hint', 'Getting your rides…'));
  const all = await rideList(true); const list = ofWhat(all); u.replaceChildren(); u.scrollTop = 0; log('open', { panel: 'rides', n: list.length }); const many = list.length > 150; let n = 0; let month = '';
  const more = () => {     // a screenful or two at a time: a history from elsewhere can run to thousands, and then it's by month
    for (const r of list.slice(n, n + 80)) {
      if (many) { const m = new Date(r.t).toLocaleDateString('en-GB', { month: 'long', year: 'numeric' }); if (m !== month) { month = m; u.append(el('li', 'month', m)); } }
      const li = rideRow(all, r, () => { $('you').hidden = false; $('rides').hidden = false; }); li.className = 'ride-row';
      if (hasGpx(r)) { const g = el('button', 'ride-gpx pill ghost small', 'GPX'); g.type = 'button'; g.setAttribute('aria-label', 'Share this ride as GPX'); g.onclick = () => shareGpx(r); li.append(g); }
      u.append(li);
    }
    n += 80;
  };
  more(); u.onscroll = () => { if (n < list.length && u.scrollTop + u.clientHeight > u.scrollHeight - 900) more(); };
  if (!list.length) u.append(el('li', 'hint', NORIDES));
}
const NORIDES = window.SERVER ? 'No rides here yet.' : DESK ? 'No rides here yet. Get them from your phone.' : 'No rides yet. Record one with the red button, or go somewhere with Go.';
const hasGpx = (r) => { if (DESK) return true; try { return !!N.shareRide && JSON.parse(N.rides()).includes(r.id); } catch { return false; } };     // on the phone, the ones recorded here
for (const [id, f] of [['you-what', () => showYou()], ['rides-what', () => openRides()]]) for (const b of $(id).children) b.onclick = () => { SET.what = b.dataset.v; save(); f(); };
function shareGpx(r) { log('tap', { b: 'gpx' }); if (N.shareRide) N.shareRide(r.id, r); }
/* a ride on the map, or all of them, with a card at the bottom in place of the dock. `from` puts back what you came from. */
const lineOf = (r) => ({ type: 'Feature', properties: { id: r.id }, geometry: { type: 'LineString', coordinates: r.line } });
const away = (r) => !r.line.some(inside);
function boxOf(list) { const here = list.filter((r) => !away(r)); if (here.length) list = here; let w = 180; let s = 90; let e = -180; let n = -90; for (const r of list) for (const [x, y] of r.line) { if (here.length > 1 && !inside([x, y])) continue; w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); } return [[w, s], [e, n]]; }
// (on a wide screen the list stays, and the map shows what you pick)
function viewOn(title, sub, list, from) {
  if (!wide()) for (const id of ['you', 'rides', 'again']) $(id).hidden = true; S.viewing = true; S.viewFrom = from; S.follow = false; $('locate').classList.remove('follow'); document.body.classList.add('viewing');
  $('vw-title').textContent = title; $('vw-sub').textContent = sub; $('viewing').hidden = false; streetsVis();
  map.fitBounds(boxOf(list), { padding: wide() ? { top: 60, bottom: 60, left: 60, right: 100 } : { top: 90, bottom: $('viewing').getBoundingClientRect().height + 60, left: 40, right: 40 }, duration: 700, maxZoom: 16, bearing: 0, pitch: 0 });
}
function showRide(r, rank, from) {
  hideRide(); for (const e of document.querySelectorAll('[data-ride]')) e.classList.toggle('picked', e.dataset.ride === r.id); S.viewRide = r; $('vw-tip').hidden = false; setSrc('track', { type: 'FeatureCollection', features: [lineOf(r)] }); $('vw-gpx').hidden = !hasGpx(r); $('vw-gpx').onclick = () => shareGpx(r); if (away(r)) map.setMaxBounds(null); $('viewing').hidden = false; viewSpeed(r);
  viewOn(rideTitle(r), `${rideBits(r, '')}${kmh(r) ? ` · ${kmh(r).toFixed(1)} km/h` : ''}${rank ? `. ${rank}` : ''}`, [r], from); log('ride shown', {});
}
function showRides(list, what, from) {
  hideRide(); S.allRides = list; $('vw-tip').hidden = true; setSrc('rides', { type: 'FeatureCollection', features: list.map(lineOf) }); $('vw-gpx').hidden = true;
  viewOn(nWay(list), `${what}. Tap one to see it`, list, from); log('rides shown', { n: list.length });
}
map.on('click', 'rides-hit', (e) => {
  const list = S.allRides; const r = list && e.features[0] && list.find((x) => x.id === e.features[0].properties.id); if (!r) return;
  const [what, from] = [$('vw-sub').textContent.replace(/\. Tap.*/, ''), S.viewFrom]; showRide(r, tripRank(RIDES || list, r), () => showRides(list, what, from));
});
function hideRide() { if (B && !map.getMaxBounds()) map.setMaxBounds([[B[0], B[1]], [B[2], B[3]]]); for (const e of document.querySelectorAll('.picked')) e.classList.remove('picked'); closeMark(); viewSpeed(null); S.viewing = false; S.allRides = null; S.viewFrom = null; $('viewing').hidden = true; document.body.classList.remove('viewing'); setSrc('track', empty); setSrc('rides', empty); streetsVis(); }
function viewBack() { const f = S.viewFrom; hideRide(); if (f) f(); }
$('vw-x').onclick = viewBack;
$('rides-open').onclick = openRides;
$('rides-back').onclick = () => { $('rides').hidden = true; };

/* ---------- you: how far you've been, your rides and your saved places ---------- */
const SPANS = { week: 'This week', month: 'This month', year: 'This year', all: 'All time' };
const mon = (d, o) => d.toLocaleDateString('en-GB', { month: 'short', ...o });
// a span cut into bars: [from, to, name], with the times in ms
function barsOf(span, list) {
  const n = new Date(); const y = n.getFullYear(); const m = n.getMonth(); const out = []; const add = (a, b, name) => out.push([+a, +b, name]);
  if (span === 'week') { const d = n.getDate() - ((n.getDay() + 6) % 7); for (let i = 0; i < 7; i++) { const a = new Date(y, m, d + i); add(a, new Date(y, m, d + i + 1), a.toLocaleDateString('en-GB', { weekday: 'short' })); } }
  else if (span === 'month') { const k = new Date(y, m + 1, 0).getDate(); for (let i = 1; i <= k; i++) { const a = new Date(y, m, i); add(a, new Date(y, m, i + 1), `${i} ${mon(a)}`); } }
  else if (span === 'year') for (let i = 0; i < 12; i++) { const a = new Date(y, i, 1); add(a, new Date(y, i + 1, 1), mon(a)); }
  else {
    const f = new Date(Math.min(...list.map((r) => r.t))); const k = (y - f.getFullYear()) * 12 + m - f.getMonth();
    if (k < 24) for (let i = 0; i <= k; i++) { const a = new Date(f.getFullYear(), f.getMonth() + i, 1); add(a, new Date(f.getFullYear(), f.getMonth() + i + 1, 1), mon(a, { year: 'numeric' })); }
    else for (let i = f.getFullYear(); i <= y; i++) add(new Date(i, 0, 1), new Date(i + 1, 0, 1), String(i));
  }
  return out;
}
const sumOf = (list, k) => list.reduce((a, r) => a + r[k], 0);
const kmOf = (m) => { const k = m / 1000; return k < 100 ? k.toFixed(1) : Math.round(k).toLocaleString('en-GB'); };
function openYou() { allTrips = false; hidePin(); dockOpen(false); $('you').hidden = false; $('you').querySelector('.you-body').scrollTop = 0; log('open', { panel: 'you' }); showYou(); }
async function showYou() {
  const every = await rideList(true); const all = ofWhat(every); const from = () => { $('you').hidden = false; };
  $('you-stats').hidden = !every.length; $('you-stats').classList.toggle('none', !all.length); $('rides-open').hidden = !every.length;
  $('you-rides').replaceChildren(...(all.length ? all.slice(0, 3).map((r) => rideRow(every, r, from)) : [el('li', 'hint', every.length ? 'None of these yet.' : NORIDES)]));
  showTrips(every); if (window.showRoutes) showRoutes();
  $('you-places').replaceChildren(...(S.saved.length ? [...S.saved].sort(order).slice(0, 4).map(placeRow) : [el('li', 'hint', 'Home, work and anywhere else you go a lot.')])); $('saved-open').textContent = S.saved.length ? 'See all' : 'Add';
  if (!all.length) return;
  for (const b of $('you-span').children) b.classList.toggle('on', b.dataset.v === SET.span);
  const bars = barsOf(SET.span, all); const list = all.filter((r) => r.t >= bars[0][0] && r.t < bars[bars.length - 1][1]);
  $('you-km').textContent = kmOf(sumOf(list, 'metres')); $('you-n').textContent = nWay(list) || 'No rides';
  const box = $('you-bars'); const cap = $('you-cap'); const got = bars.map(([a, b, name]) => { const l = list.filter((r) => r.t >= a && r.t < b); return { name, l, m: sumOf(l, 'metres') }; }); const top = Math.max(1, ...got.map((g) => g.m));
  const ends = () => { for (const x of box.children) x.classList.remove('off'); cap.replaceChildren(el('span', '', got[0].name), el('span', '', got[got.length - 1].name)); };
  let at = -1; box.hidden = got.length < 2 || !list.length; box.setAttribute('aria-label', `Distance: ${got.filter((g) => g.m).map((g) => `${g.name} ${fmtKm(g.m)}`).join(', ')}`);
  box.replaceChildren(...got.map((g, i) => {
    const d = el('div'); const b = el('i'); b.style.height = g.m ? `max(3px, ${(100 * g.m) / top}%)` : '0'; d.append(b);
    d.onclick = () => { if (at === i) { at = -1; ends(); return; } at = i; [...box.children].forEach((x, k) => x.classList.toggle('off', k !== i)); cap.replaceChildren(el('span', '', g.name), el('span', '', g.m ? `${fmtKm(g.m)}, ${nWay(g.l)}` : 'Nothing')); };
    return d;
  })); ends();
  const far = Math.max(0, ...list.map((r) => r.metres)); const days = new Set(list.map((r) => new Date(r.t).toDateString())).size; const secs = sumOf(list, 'secs');
  $('you-tiles').replaceChildren(...[[secs < 3600 ? `${Math.round(secs / 60)}` : `${Math.round(secs / 360) / 10}`, secs < 3600 ? 'minutes' : 'hours'], [kmOf(far), 'longest, km'], [days, days === 1 ? 'day out' : 'days out']].map(([b, t]) => { const d = el('div'); d.append(el('b', '', String(b)), el('small', '', t)); return d; }));
  $('you-map').hidden = !list.length; if (!list.length) return;
  $('you-map-text').textContent = list.length === 1 ? 'See it on the map' : `See all ${list.length.toLocaleString('en-GB')} on the map`; $('you-map').onclick = () => showRides(list, SPANS[SET.span], from); mapCard($('you-map'), list);
}
// the shape of everywhere you've been, until the picture with the map under it is ready (mapcard.js)
function drawRides(btn, list) {
  const c = btn.querySelector('canvas'); const r = c.getBoundingClientRect(); const k = devicePixelRatio || 1; c.width = r.width * k; c.height = r.height * k; if (!r.width) return;
  const [[w, s], [e, n]] = cardBox(list); const sq = Math.cos((((s + n) / 2) * Math.PI) / 180); const pad = 18 * k; const z = Math.min((c.width - pad * 2) / Math.max(1e-5, (e - w) * sq), (c.height - pad * 4) / Math.max(1e-5, n - s));
  const x = c.getContext('2d'); x.strokeStyle = cssv('--accent'); x.lineWidth = 2 * k; x.lineJoin = x.lineCap = 'round'; x.globalAlpha = list.length > 200 ? 0.25 : list.length > 5 ? 0.55 : 0.9;
  for (const q of list) { x.beginPath(); q.line.forEach(([lo, la], i) => { const p = [c.width / 2 + (lo - (w + e) / 2) * sq * z, c.height / 2 - pad - (la - (s + n) / 2) * z]; if (i) x.lineTo(...p); else x.moveTo(...p); }); x.stroke(); }
}
$('you-open').onclick = openYou;
$('you-back').onclick = () => { $('you').hidden = true; };
for (const b of $('you-span').children) b.onclick = () => { SET.span = b.dataset.v; save(); showYou(); };

/* ---------- the dock, swiped up: where you might be going, round trips, your saved places ---------- */
const dockIsOpen = () => document.body.classList.contains('dock-open');
// the list under the search bar opens by growing (the dock is pinned at the bottom, so it rises), and follows your finger
let dockEndT = 0;
const dockMoving = () => !$('more').hidden && $('more').style.height !== '';
function dockFull() { const m = $('more'); m.hidden = false; const was = m.style.height; m.style.height = ''; const h = m.offsetHeight; m.style.height = was; return h; }
function dockPut(h, drag) { const m = $('more'); m.hidden = false; m.classList.toggle('drag', !!drag); m.style.height = `${Math.max(0, h)}px`; document.body.classList.toggle('dock-open', h > 30); }
function dockOpen(on) {
  const m = $('more'); if (on === dockIsOpen() && !dockMoving()) return;
  clearTimeout(dockEndT);
  if (on && m.hidden) { m.scrollTop = 0; fillMore(); }
  if (on && !dockIsOpen()) log('dock', { open: true });
  const cur = m.hidden ? 0 : m.offsetHeight; const to = on ? dockFull() : 0;
  m.classList.remove('drag'); m.style.height = `${cur}px`; void m.offsetHeight; m.style.height = `${to}px`;
  document.body.classList.toggle('dock-open', on);
  dockEndT = setTimeout(() => { if (on) m.style.height = ''; else { m.hidden = true; m.style.height = ''; } dockSize(); }, 330);
}
function fillMore() {
  $('loop-sub').textContent = `Back where you started · ${{ fixie: 'Bike', ebike: 'E-bike', walk: 'Walking' }[SET.mode]}, ${STYLE[SET.goal].toLowerCase()}`;
  // where you usually go about now, if your own server knows (suggest.js), less the one already on the card
  const me = S.me && SET.sugs && { lat: S.me.la, lon: S.me.lo }; const l = (me ? usually(new Date(), me, S.saved) : []).filter((p) => $('sug').hidden || $('sug-name').textContent !== p.name); $('sug-sec').hidden = !l.length;
  $('sug-list').replaceChildren(...l.map((p) => { const li = el('li'); const b = el('button'); b.type = 'button'; const i = el('span', 'hit-ico saved'); i.append(icon(CAT_IC[p.cat] || 'star')); const w = el('span', 'hit-words'); w.append(el('b', '', p.name), el('small', '', `${p.why} · ${fmtKm(p.metres)}`)); b.append(i, w); b.onclick = () => { log('tap', { b: 'usually' }); dockOpen(false); S.from = null; S.stops = []; S.to = { name: p.name, kind: 'Saved', cat: p.cat, lat: p.lat, lon: p.lon }; plan(); }; li.append(b); return li; }));
}
for (const b of $('loop-mins').children) b.onclick = () => {
  const a = start(); if (!a && !DESK) { toast('Waiting for your location'); N.ask(); return; }
  const m = Number(b.dataset.m); log('tap', { b: 'round trip', mins: m }); dockOpen(false);
  if (!DESK) S.from = null; S.stops = []; S.to = { name: `Round trip, ${b.textContent}`, kind: 'Loop', lat: a ? a.lat : undefined, lon: a ? a.lon : undefined, loop: m };
  if (a) plan(); else planFromMe();
};
$('more-places').onclick = () => { dockOpen(false); openPlaces(); };
$('dock-grip').onclick = () => dockOpen(!dockIsOpen());
(() => {
  // drag the dock up and down: it follows the finger, and lets go open or shut by where it is and how fast it was going.
  // In the open list, a drag down from the top of it pulls the dock down; otherwise the list just scrolls.
  const d = $('dock'); const m = $('more'); let y0 = null; let x0 = 0; let h0 = 0; let full = 0; let drag = false; let inList = false; let last = [];
  d.addEventListener('touchstart', (e) => {
    const t = e.touches[0]; inList = m.contains(e.target); y0 = null;
    if (e.touches.length > 1 || (inList && m.scrollTop > 0)) return;
    y0 = t.clientY; x0 = t.clientX; drag = false; h0 = m.hidden ? 0 : m.offsetHeight; last = [[t.clientY, performance.now()]];
  }, { passive: true });
  d.addEventListener('touchmove', (e) => {
    if (y0 === null) return; const t = e.touches[0]; const dy = t.clientY - y0;
    if (!drag) {
      if (Math.abs(dy) < 8) return;
      if (Math.abs(t.clientX - x0) > Math.abs(dy) || (inList && dy < 0)) { y0 = null; return; }     // sideways (the quick places) or scrolling the list
      drag = true; clearTimeout(dockEndT); if (m.hidden) { m.scrollTop = 0; fillMore(); } full = dockFull(); y0 = t.clientY + (dy > 0 ? -8 : 8);
    }
    dockPut(Math.min(full, h0 - (t.clientY - y0)), true); last.push([t.clientY, performance.now()]); if (last.length > 5) last.shift();
  }, { passive: true });
  const up = () => {
    if (y0 === null) return; y0 = null; if (!drag) return; drag = false;
    const [a, b] = [last[0], last[last.length - 1]]; const v = performance.now() - b[1] > 120 ? 0 : (b[0] - a[0]) / Math.max(1, b[1] - a[1]);     // px per ms, down is positive; held still before letting go, no flick
    const open = v < -0.3 ? true : v > 0.3 ? false : m.offsetHeight > full / 2;
    dockOpen(open); log('drag', { panel: 'dock', open });
  };
  d.addEventListener('touchend', up); d.addEventListener('touchcancel', up);
})();

/* ---------- saved places: one tap, a list, and changing them ---------- */
function quick() {
  const q = $('quick'); q.replaceChildren(); const home = S.saved.find((p) => p.cat === 'home'); const work = S.saved.find((p) => p.cat === 'work');
  const chip = (ic, label, fn, cls) => { const b = el('button', cls || ''); b.type = 'button'; b.append(icon(ic), el('span', '', label)); b.onclick = fn; q.append(b); };
  const go = (p, what) => () => { S.from = null; S.to = p; log('tap', { b: 'quick', what }); plan(); };
  if (home) chip('home', 'Home', go(home, 'home')); else chip('plus', 'Set home', () => { S.saving = { cat: 'home' }; openFind('to', true); $('find').classList.add('saving'); }, 'add');
  if (work) chip('work', 'Work', go(work, 'work')); else chip('plus', 'Set work', () => { S.saving = { cat: 'work' }; openFind('to', true); $('find').classList.add('saving'); }, 'add');
  const skip = new Set([home, work].filter(Boolean).map((p) => p.name));
  for (const p of recent.get().filter((x) => !skip.has(x.name) && inside([x.lon, x.lat])).slice(0, 4)) chip(p.kind === 'Saved' ? CAT_IC[p.cat || LABEL_CAT[p.detail]] || 'star' : 'clock', p.name, go(p, 'recent'));
  dockSize();
}
const order = (a, b) => (['home', 'work'].indexOf(a.cat) + 1 || 9) - (['home', 'work'].indexOf(b.cat) + 1 || 9) || a.name.localeCompare(b.name);
function placeRow(p) {
  const li = el('li'); const b = el('button'); b.type = 'button'; const w = el('span', 'hit-words'); w.append(el('b', '', p.name), el('small', '', p.detail || 'No category'));
  b.append(placeIcon(p), w); b.onclick = () => editPlace(p, false); li.append(b); return li;
}
function openPlaces() {
  closeFind(); $('places').hidden = false; const u = $('places-list'); u.replaceChildren(); log('open', { panel: 'places', n: S.saved.length });
  for (const p of [...S.saved].sort(order)) u.append(placeRow(p));
  if (!S.saved.length) u.append(el('li', 'hint', 'Nothing saved yet. Tap Add, or the star when you plan a trip.'));
}
$('places-back').onclick = () => { $('places').hidden = true; };
$('saved-open').onclick = () => { if (S.saved.length) openPlaces(); else $('places-add').click(); };
$('places-add').onclick = () => { S.saving = {}; $('places').hidden = true; openFind('to', true); $('find').classList.add('saving'); };
let editing = null; let peCat = '';
function editPlace(p, isNew) {
  const preset = (S.saving && S.saving.cat) || ''; S.saving = null;
  editing = { p, isNew }; peCat = isNew ? preset : p.cat || '';
  $('place-edit').hidden = false; $('pe-title').textContent = isNew ? 'Save place' : 'Edit place';
  $('pe-name').value = isNew ? (preset ? CATS[preset] : p.kind === 'Pin' || p.kind === 'Me' ? '' : p.name) : p.name;
  $('pe-where').textContent = isNew ? (p.kind === 'Pin' ? p.name : [p.name, p.detail].filter(Boolean).join(', ')) : 'Saved on this phone';
  const c = $('pe-cats'); c.replaceChildren();
  for (const [k, v] of Object.entries(CATS)) { const b = el('button', k === peCat ? 'on' : '', v); b.type = 'button'; b.onclick = () => { peCat = peCat === k ? '' : k; [...c.children].forEach((x) => x.classList.toggle('on', x === b && peCat === k)); }; c.append(b); }
  $('pe-del').hidden = isNew; $('pe-go').hidden = isNew; log('open', { panel: 'place', isNew });
  if (isNew && !$('pe-name').value) setTimeout(() => $('pe-name').focus(), 80);
}
function closeEdit() { $('place-edit').hidden = true; editing = null; document.activeElement.blur(); }
function savedChanged() { quick(); suggest(); if (!$('places').hidden) openPlaces(); if (!$('you').hidden) showYou(); if (S.to && !$('sheet').hidden) showTrip(start() || S.to, S.to); }
$('pe-back').onclick = closeEdit;
$('pe-save').onclick = () => {
  const name = $('pe-name').value.trim(); if (!name) { toast('Give it a name'); $('pe-name').focus(); return; }
  const E = EDITS.get(); const { p, isNew } = editing;
  if (isNew) E.added[Date.now().toString(36)] = { name, cat: peCat, lat: +p.lat.toFixed(6), lon: +p.lon.toFixed(6) };
  else if (String(p.key).startsWith('a:')) E.added[p.key.slice(2)] = { ...E.added[p.key.slice(2)], name, cat: peCat };
  else E.changed[p.key] = { name, cat: peCat };
  EDITS.put(E); S.saved = applyEdits(S.saved); log('place saved', { isNew, cat: peCat }); closeEdit(); savedChanged(); toast(isNew ? `Saved ${name}` : 'Changed'); N.buzz('12');
};
$('pe-del').onclick = () => {
  const { p } = editing; const E = EDITS.get();
  if (String(p.key).startsWith('a:')) delete E.added[p.key.slice(2)]; else if (!E.hidden.includes(p.key)) E.hidden.push(p.key);
  EDITS.put(E); S.saved = applyEdits(S.saved); log('place removed', {}); closeEdit(); savedChanged(); toast(`Removed ${p.name}`);
};
$('pe-go').onclick = () => { const { p } = editing; closeEdit(); for (const id of ['places', 'you']) $(id).hidden = true; S.from = null; S.stops = []; S.to = p; plan(); };

/* ---------- settings ---------- */
// the Colours picker: a circle of each theme's background and main colour
function showPals() {
  const now = palette(); $('pal-text').textContent = now === 'system' ? "From your phone's wallpaper and style" : '';
  $('pals').replaceChildren(...Object.entries(THEMES).filter(([id]) => id !== 'system' || PHONE).map(([id, t]) => {
    const b = el('button', id === now ? 'on' : ''); b.type = 'button'; b.setAttribute('role', 'radio'); b.setAttribute('aria-checked', String(id === now)); const { vars, map: m } = themeFor(id, isDark(), false, PHONE); const i = el('i');
    i.style.background = id === 'gradient' ? 'linear-gradient(120deg, #6a43ff, #a35cff 55%, #ff6a3d)' : `linear-gradient(135deg, ${m.bg} 50%, ${vars['--accent']} 50%)`;
    b.append(i, el('span', '', t.name)); b.onclick = () => { SET.palette = id; save(); log('setting', { palette: id }); restyle(); }; return b;
  }));
}
const SEGS = { hills: 'hills', night: 'night' };
function showSegs() { for (const k of Object.keys(SEGS)) for (const b of $(k).children) b.classList.toggle('on', String(SET[k]) === b.dataset.v); }
for (const k of Object.keys(SEGS)) for (const b of $(k).children) b.onclick = () => { SET[k] = k === 'extra' ? Number(b.dataset.v) : b.dataset.v; save(); showSegs(); log('setting', { [k]: SET[k] }); if (S.to && !$('sheet').hidden) plan(); };
/* the map data: tiles, routing and search for the region, downloaded by the app from the project's releases (see
   Data.java) and served to the page under /data/. Planning and search run in a worker (offline.js). */
const OFF = { w: null, n: 0, wait: {}, loaded: {}, loading: {}, beenAt: 0 };
function offWorker() {     // one worker, however many ask for it at once
  if (!OFF.w) OFF.w = (async () => {
    const src = await (await fetch('/offline.js')).text();
    const w = new Worker(URL.createObjectURL(new Blob([src], { type: 'text/javascript' })));
    w.onmessage = (m) => { const f = OFF.wait[m.data.id]; delete OFF.wait[m.data.id]; if (f) f(m.data); };
    w.onerror = (e) => log('worker', { msg: String(e.message) });
    return w;
  })().catch((e) => { OFF.w = null; throw e; });
  return OFF.w;
}
function offCall(op, args, give) {
  OFF.used = Date.now(); return offWorker().then((w) => new Promise((ok) => { const id = ++OFF.n; OFF.wait[id] = ok; w.postMessage({ id, op, args }, give || []); }));
}
let PACK = null;
async function pack() { if (!PACK) PACK = await (await fetch(`${DATAPATH}pack.json`, DESK ? {} : { cache: 'no-store' })).json(); return PACK; }
// the pieces, joined: the worker unzips them (a mixed-up set fails the gzip check rather than giving wrong routes)
function offLoad(k) {
  if (OFF.loaded[k]) return Promise.resolve(true);
  if (OFF.loading[k]) return OFF.loading[k];
  if (!DATA.have) return Promise.resolve(false);
  const t = performance.now();
  OFF.loading[k] = (async () => {
    try {
      const kept = (await pack())[k];
      const parts = await Promise.all(kept.files.map(async (f) => { const r = await fetch(`${DATAPATH}${f}`); if (!r.ok) throw new Error(`${f}: ${r.status}`); return r.blob(); }));
      const r = await offCall(k === 'route' ? 'loadRoute' : 'loadPlaces', new Blob(parts));
      if (r.out.error) throw new Error(r.out.error);
      OFF.loaded[k] = r.out; log('data loaded', { k, ms: Math.round(performance.now() - t), stamp: r.out.stamp, knows: r.out.knows }); if (k === 'route' && window.srvLearned) await srvLearned(); return true;
    } catch (e) { log('data load failed', { k, e: String(e) }); return false; } finally { OFF.loading[k] = null; }
  })();
  return OFF.loading[k];
}
async function offPlan(body) {
  if (!(await offLoad('route'))) throw new Error('no route data');
  await offBeen(); await learnReady(); const r = await offCall('plan', body); log('plan', { ms: r.ms, error: r.out.error, options: r.out.options && r.out.options.length }); return r.out;
}
// the road and junction at a spot, for marking (marks.js)
async function streetHere(la, lo) { if (!(await offLoad('route'))) return null; return (await offCall('street', [la, lo])).out; }
async function offLoop(body) {
  if (!(await offLoad('route'))) throw new Error('no route data');
  await offBeen(); await learnReady(); const r = await offCall('loop', body); log('round trip', { ms: r.ms, error: r.out.error, options: r.out.options && r.out.options.length }); return r.out;
}
async function offFind(q, near) {
  if (!(await offLoad('places'))) return null;
  const r = await offCall('find', { q, near, n: 8 }); return Array.isArray(r.out) ? r.out : null;
}
async function offNear(la, lo) {
  await Promise.all([offLoad('places'), offLoad('route')]); const r = await offCall('near', [la, lo]); return r.out;
}
// your rides as tracks, a point every 10 m, for the worker to match to streets
function trackOf(line) {
  const out = []; for (let i = 0; i < line.length; i++) {
    const [o, a] = line[i]; if (!i) { out.push(Math.round(a * 1e6), Math.round(o * 1e6)); continue; }
    const [o0, a0] = line[i - 1]; const n = Math.ceil(dist([o0, a0], [o, a]) / 10);
    for (let k = 1; k <= n; k++) out.push(Math.round((a0 + ((a - a0) * k) / n) * 1e6), Math.round((o0 + ((o - o0) * k) / n) * 1e6));
  }
  return new Int32Array(out);
}
// the streets you've been down: matched once per route pack from all your rides, then kept up to date ride by ride
async function offBeen() {
  if (OFF.beenAt) return true;
  if (!(await offLoad('route'))) return false;
  if (!OFF.beenBusy) OFF.beenBusy = (async () => {
    const list = beenFrom(await rideList()); const r = await offCall('been', { tracks: list.map((x) => trackOf(x.line)), ways: [...WAYS.on].join(','), rough: list.filter((x) => !WAYS.did[x.id]).map((x) => trackOf(x.line)) }); waysPast();
    OFF.beenAt = Date.now(); log('your streets', { rides: list.length, streets: r.out && r.out.streets, ms: r.ms }); return true;
  })().finally(() => { OFF.beenBusy = null; });
  return OFF.beenBusy;
}
// the rides to match: all of them, or if the map data already has your rides in it, only the ones since
function beenFrom(l) { l = onFoot(l); if (!window.srvKnows || !srvKnows()) return l; const d = /^(\d{4})(\d\d)(\d\d)/.exec(OFF.loaded.route.stamp || ''); const since = d ? Date.UTC(+d[1], d[2] - 1, +d[3]) - 2 * 86400000 : 0; return l.filter((r) => r.t > since); }
async function offVisit(pts, id) {
  if (!(await offBeen())) return null;
  const line = slimLine(pts.map(([la, lo]) => [lo, la])); const r = await offCall('visit', trackOf(line)); OFF.beenAt = Date.now(); if (id && r.out && r.out.way !== undefined) wayKeep(id, r.out.way); return r.out;
}
// the streets on the way of each ride, worked out once and kept, so your streets are the ones you went along and nothing beside them
const WAYKEY = 'maps.ways';
const WAYS = (() => { let k = {}; try { k = JSON.parse(localStorage.getItem(WAYKEY) || '{}'); } catch { /* */ } return { did: k.did || {}, on: new Set((k.on || '').split(',').filter(Boolean)) }; })();
function wayKeep(id, keys) { WAYS.did[id] = 1; for (const k of (keys || '').split(',')) if (k) WAYS.on.add(k); clearTimeout(WAYS.t); WAYS.t = setTimeout(() => { try { localStorage.setItem(WAYKEY, JSON.stringify({ did: WAYS.did, on: [...WAYS.on].join(',') })); } catch (e) { log('ways not kept', { e: String(e) }); } }, 400); }
async function waysPast() {
  if (WAYS.busy) return; WAYS.busy = true; let n = 0;
  try { for (const x of beenFrom(await rideList())) { if (WAYS.did[x.id] || !x.line.some(inside)) continue; if (S.nav) break; const r = await offCall('way', trackOf(x.line)); if (typeof r.out !== 'string') break; wayKeep(x.id, r.out); n++; await new Promise((ok) => setTimeout(ok, 60)); } } finally { WAYS.busy = false; }
  if (n) { log('ways', { rides: n, streets: WAYS.on.size }); OFF.beenAt = 0; loadStreets(); }     // draw them again, now it knows
}
// free the worker's memory after ten minutes of not being used (it reloads in a second or two)
setInterval(() => { if (OFF.w && Date.now() - (OFF.used || Date.now()) > 600000 && !Object.values(OFF.loading).some(Boolean)) { OFF.w.then((w) => w.terminate()).catch(() => {}); OFF.w = null; OFF.loaded = {}; OFF.beenAt = 0; log('worker', { freed: true }); } }, 120000);

/* the map data in Settings, and the first time the app opens: download it, see when it was made, update it */
const mb = (b) => `${Math.round(b / 1e6)} MB`;
const dateOf = (stamp) => { const m = /^(\d{4})(\d{2})(\d{2})/.exec(stamp || ''); return m ? new Date(+m[1], +m[2] - 1, +m[3]).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : ''; };
// the city: Auto goes by where you are, or pick one. Each city's data is a download of its own and stays on the phone, so
// changing between ones you have is quick: the page just opens again on the other one.
function cityAt(p) {     // the city a place is in (null: none of them). Where two overlap: the one in use, else the nearest middle
  const at = CITIES.filter((c) => c.bbox && p.lo > c.bbox[0] && p.lo < c.bbox[2] && p.la > c.bbox[1] && p.la < c.bbox[3]);
  const far = (c) => dist([p.lo, p.la], c.centre);
  return at.find((c) => c.slug === REGION.slug) || at.sort((a, b) => far(a) - far(b))[0] || null;
}
let changing = false;
function setCity(slug, auto) {
  if (changing) return; CITYAUTO = auto; log('city', { slug, auto, from: REGION.slug });
  changing = slug !== REGION.slug; N.city(slug, auto); if (!changing) showCity();
}
// what the phone says about each city: whether its map is here, how big it is, any download. (An app or a browser that doesn't say: they're all here.)
function citiesNow() { try { if (N.cities) { const l = JSON.parse(N.cities()); if (l.length) { CITIES.splice(0, CITIES.length, ...l); return l; } } } catch { /* */ } return CITIES.map((c) => ({ ...c, have: true, inUse: c.slug === REGION.slug })); }
// Auto, as you move: only when nothing's going on that opening the page again would lose (a trip, a ride, a search, a download).
// A city whose map isn't here is asked about, unless there's no map to lose
let autoAt = 0;
function autoCity() {
  const c = cityAt(S.me); if (!c || c.slug === REGION.slug || changing || (S.me.acc || 0) > 5000) return;
  if (S.nav || S.ride || S.to || S.viewing || S.saving || S.choose || ['find', 'done', 'settings', 'you', 'places', 'place-edit', 'rides', 'pin', 'opt', 'again', 'cities', 'arrive', 'help', 'link'].some((id) => !$(id).hidden)) return;
  if (Date.now() - autoAt < 5000) return; autoAt = Date.now();     // the rest asks the phone
  if (dataNow().busy) return;
  try { if (JSON.parse(N.info()).recording) return; } catch { /* */ }     // a ride the page hasn't picked up yet
  const x = citiesNow().find((y) => y.slug === c.slug); if (!x || x.busy) return;
  if (x.have || !DATA.have) setCity(c.slug, true); else arrived(x);
}
// somewhere new: offer its map, and if not now, not again for two weeks
const LATERKEY = 'maps.notnow';
function later() { try { return JSON.parse(localStorage.getItem(LATERKEY)) || {}; } catch { return {}; } }
function arrived(c) {
  if (Date.now() - (later()[c.slug] || 0) < 14 * 86400000) return;
  $('arrive-title').textContent = `You're in ${c.name}`; $('arrive-text').textContent = `Download its map${c.bytes ? `? It's ${mb(c.bytes)}, and Wi-Fi is best` : '?'}. The ${REGION.name} one stays on the phone.`; $('arrive').hidden = false; log('arrived', { city: c.slug });
  $('arrive-yes').onclick = () => { log('tap', { b: 'arrive download' }); $('arrive').hidden = true; setCity(c.slug, true); N.dataGet(); };
}
function notNow() { const c = S.me && cityAt(S.me); if (c) localStorage.setItem(LATERKEY, JSON.stringify({ ...later(), [c.slug]: Date.now() })); $('arrive').hidden = true; log('tap', { b: 'arrive not now' }); }
$('arrive-no').onclick = notNow;
function pickCity(slug) {     // '' is Auto
  if (S.nav || S.ride) { toast('After this ride'); return; }
  if (slug) { setCity(slug, false); return; }
  const c = S.me && cityAt(S.me); const x = c && citiesNow().find((y) => y.slug === c.slug); setCity(x && (x.have || !DATA.have) ? c.slug : REGION.slug, true);
}
function showCity() {
  const c = S.me && cityAt(S.me);
  $('city-text').textContent = !CITYAUTO ? `Always ${REGION.name}` : !c ? `${REGION.name}. ${S.me ? "You're not in any of the cities, so it stays on the last one" : 'Changes when it knows where you are'}` : c.slug === REGION.slug ? `${REGION.name}, from where you are` : `${REGION.name}. You're in ${c.name}, but its map isn't on the phone`;
}
// the Cities page: the maps you have, the nearest others, then all of them by name
const LANDS = (() => { try { return new Intl.DisplayNames(['en-GB'], { type: 'region' }); } catch { return null; } })();
const land = (c) => { try { return (c.country && LANDS && LANDS.of(c.country)) || ''; } catch { return ''; } };
const plain = (t) => t.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '');
let citiesT; let citySure = ''; let cityDrawn = '';
function openCities() { if (S.nav || S.ride) { toast('After this ride'); return; } $('city-find').value = ''; citySure = ''; cityDrawn = ''; $('cities').hidden = false; log('open', { panel: 'cities', n: CITIES.length }); if (N.citiesCheck) N.citiesCheck(); drawCities(); }
function closeCities() { clearTimeout(citiesT); $('cities').hidden = true; showCity(); if (!DATA.have) welcome(); else if (optNow === 'data') showData(); }
function cityRow(c) {
  const li = el('li', 'ride-row city-row'); li.dataset.city = c.slug; const go = el('button', c.inUse ? 'on' : ''); go.type = 'button'; const w = el('span', 'hit-words');
  const pc = c.size ? `${Math.round((100 * c.got) / c.size)}%` : '';
  const what = c.busy ? (c.paused ? `Waiting for a connection${pc ? `, ${pc} done` : ''}` : `Downloading${pc ? ` ${pc}` : ''}`) : c.error ? `Didn't download: ${c.error}` : DESK ? land(c) : c.have ? [c.inUse && 'In use', c.here && mb(c.here), c.stamp && `made ${dateOf(c.stamp)}`].filter(Boolean).join(' · ') : [land(c), c.bytes && mb(c.bytes)].filter(Boolean).join(' · ');
  w.append(el('b', '', c.name), el('small', '', what)); go.append(w); if (c.inUse) go.setAttribute('aria-current', 'true'); li.append(go);
  const get = () => { log('tap', { b: 'city download', city: c.slug }); N.cityGet(c.slug); setTimeout(drawCities, 300); };
  go.onclick = () => { if (c.busy) return; if (c.inUse) { closeCities(); return; } if (c.have || !DATA.have || !N.cityGet) pickCity(c.slug); else get(); };
  const act = (t, f, label) => { const b = el('button', 'ride-gpx', t); b.type = 'button'; b.setAttribute('aria-label', `${label || t} ${c.name}`); b.onclick = f; li.append(b); };
  if (!N.cityGet) return li;
  if (c.busy) act('Stop', () => { N.dataStop(); setTimeout(drawCities, 300); });
  else if (!c.have) act('Download', get);
  else {
    if (c.newer) act('Update', get);
    if (!c.inUse) act(citySure === c.slug ? 'Sure?' : 'Delete', () => { if (citySure !== c.slug) { citySure = c.slug; drawCities(); return; } citySure = ''; const ok = N.cityDelete(c.slug); log('city deleted', { city: c.slug, ok }); toast(ok ? `The ${c.name} map is off the phone. Your rides stay` : 'Try again in a moment'); drawCities(); }, citySure === c.slug ? 'Yes, delete' : 'Delete');
  }
  return li;
}
function drawCities() {
  clearTimeout(citiesT); if ($('cities').hidden) return; const all = citiesNow(); $('city-auto').checked = CITYAUTO; citiesT = setTimeout(drawCities, all.some((c) => c.busy) ? 800 : 3000);
  const q = plain($('city-find').value.trim()); const now = JSON.stringify([q, citySure, S.me ? [Math.round(S.me.lo * 10), Math.round(S.me.la * 10)] : 0, all]); if (now === cityDrawn) return; cityDrawn = now;     // only when something's changed, so a tap isn't lost
  const byName = (a, b) => a.name.localeCompare(b.name); const far = (c) => dist([S.me.lo, S.me.la], c.centre); const u = $('city-list'); const at = u.scrollTop; u.replaceChildren();
  const part = (name, l) => { if (l.length) u.append(el('li', 'month', name), ...l.map(cityRow)); };
  if (q) { const l = all.filter((c) => ` ${plain(`${c.name} ${land(c)}`)}`.includes(` ${q}`)).sort(byName); u.append(...l.map(cityRow)); if (!l.length) u.append(el('li', 'hint', 'No city by that name yet')); return; }
  const here = all.filter((c) => c.have || c.busy).sort((a, b) => !!b.inUse - !!a.inUse || byName(a, b)); const rest = all.filter((c) => !here.includes(c)); const near = S.me ? rest.filter((c) => c.centre && far(c) < 150000).sort((a, b) => far(a) - far(b)).slice(0, 3) : [];
  part(DESK || !N.cityGet ? 'All cities' : 'On this phone', here); part('Near you', near); part('More cities', rest.filter((c) => !near.includes(c)).sort(byName)); u.scrollTop = at;
}
$('city-open').onclick = $('wel-city').onclick = openCities; $('cities-back').onclick = closeCities; $('city-find').oninput = drawCities;
$('city-auto').onchange = () => { log('setting', { cityauto: $('city-auto').checked }); pickCity($('city-auto').checked ? '' : REGION.slug); };
function dataNow() { try { return JSON.parse(N.data()); } catch { return { have: false }; } }
function showData() {
  const d = dataNow(); const t = $('data-text'); const b = $('data-get');
  if (DESK) { t.textContent = `${REGION.name}, made ${dateOf(d.stamp)}`; b.hidden = true; return; }
  if (d.wifi) { t.textContent = `A newer version${d.size ? ` (${mb(d.size)})` : ''} downloads by itself next time you're on Wi-Fi.`; b.textContent = 'Download now'; }
  else if (d.busy) { t.textContent = d.paused ? `Waiting for a connection${d.size ? `. ${Math.round((100 * d.got) / d.size)}% done` : ''}` : d.size ? `Downloading… ${Math.round((100 * d.got) / Math.max(1, d.size))}% of ${mb(d.size)}` : 'Checking…'; b.textContent = 'Stop'; setTimeout(() => { if (optNow === 'data') showData(); }, 800); }
  else if (d.ready) { t.textContent = `Newer map data is downloaded. It goes on next time maps opens.`; b.textContent = 'Use it now'; }
  else if (d.have) { t.textContent = `${REGION.name}, made ${dateOf(d.stamp)}. ${mb(d.bytes)} on the phone.${(REGION.credits || []).length ? ` ${REGION.credits.join('. ')}.` : ''}${d.newer ? ` A newer version is out${d.newerBytes ? ` (${mb(d.newerBytes)} to get)` : ''}.` : ''}${d.error ? ` Last check: ${d.error}` : ''}`; b.textContent = d.newer ? 'Update' : 'Check'; }
  else { t.textContent = `${REGION.name}: the map, routing and search, about ${d.size ? mb(d.size) : 'a few hundred MB'}.${d.error ? ` Last try: ${d.error}` : ''}`; b.textContent = 'Download'; }
  b.onclick = () => {
    log('tap', { b: 'map data', what: b.textContent });
    if (b.textContent === 'Stop') N.dataStop(); else if (b.textContent === 'Use it now') N.dataApply(); else if (b.textContent === 'Check') N.dataCheck(); else N.dataGet();
    setTimeout(showData, 400);
  };
}
// the first time (or after the data was removed): a welcome card over the empty map, with the download
let welcomeT;
function welcome() {
  clearTimeout(welcomeT); if (changing) return; const d = dataNow(); const w = $('welcome'); w.hidden = !!DATA.have; if (DATA.have) return;
  $('wel-name').textContent = REGION.name; showCity();
  const t = $('wel-text'); const b = $('wel-get'); const bar = $('wel-bar');
  if (d.have) { t.textContent = 'Ready. Opening the map…'; b.hidden = true; bar.style.width = '100%'; setTimeout(() => N.reload(), 600); return; }
  b.hidden = false; bar.parentElement.hidden = !d.busy;
  if (d.busy) { bar.style.width = `${d.size ? Math.round((100 * d.got) / d.size) : 2}%`; t.textContent = d.paused ? `Waiting for a connection${d.size ? `. ${mb(d.got)} of ${mb(d.size)} done` : ''}` : d.size ? `Downloading… ${mb(d.got)} of ${mb(d.size)}. You can leave the app, it carries on` : 'Starting…'; b.textContent = 'Stop'; }
  else { t.textContent = `The map, routing and search for ${REGION.name} come as one download${d.size || REGION.bytes ? ` of ${mb(d.size || REGION.bytes)}` : ''}. Wi-Fi is best. After that, everything works with no signal.${d.error ? ` Last try: ${d.error}` : ''}`; b.textContent = 'Download the map'; }
  b.onclick = () => { log('tap', { b: 'welcome download', what: b.textContent }); if (b.textContent === 'Stop') N.dataStop(); else N.dataGet(); clearTimeout(welcomeT); welcomeT = setTimeout(welcome, 300); };
  welcomeT = setTimeout(welcome, d.busy ? 700 : 3000);
}
/* the basics: shown once, when there's a map and nothing else is going on */
const HELPKEY = 'maps.help';
function showHelp() { $('help').hidden = false; }
function closeHelp() { $('help').hidden = true; localStorage.setItem(HELPKEY, '1'); log('basics', { seen: true }); }
function firstHelp() { if (!DESK && DATA.have && !localStorage.getItem(HELPKEY) && !S.to && !S.ride && !S.nav && !S.viewing && $('find').hidden) showHelp(); }
$('help-ok').onclick = closeHelp;
$('help-open').onclick = () => { closeOpt(); $('settings').hidden = true; $('you').hidden = true; showHelp(); };
/* updates: the app updates itself from the project's releases when you leave it (never during a ride). It needs a one-off permission first. */
function upd() { try { return N.updates ? JSON.parse(N.updates()) : null; } catch { return null; } }
async function showUpdate() {
  const u = upd(); const b = $('update');
  if (u) {
    b.hidden = u.allowed || !(u.latest > u.have); b.textContent = 'Let maps update itself · tap to allow';
    b.onclick = () => { log('tap', { b: 'allow updates' }); N.allowUpdates(); };
  }
}
function showUpdSet() {
  const u = upd(); const t = $('upd-text'); const b = $('upd-btn');
  if (!u) { t.textContent = 'Not in a browser'; b.hidden = true; return; }
  b.hidden = false; const v = (n) => `build ${n}`;
  if (!u.allowed) { t.textContent = `You have ${v(u.have)}. To update by itself, maps needs to be allowed to install apps, once`; b.textContent = 'Allow'; b.onclick = () => { log('tap', { b: 'allow updates' }); N.allowUpdates(); }; return; }
  if (u.latest > u.have) {
    t.textContent = u.ready ? `${v(u.latest)} is ready. It goes on when you next leave the app` : `Getting ${v(u.latest)}…${u.error ? ` (last try: ${u.error})` : ''}`;
    b.textContent = 'Update now';
    b.onclick = () => { if (S.ride) { toast('After this ride'); return; } log('tap', { b: 'update now' }); toast('Updating. maps closes, then tells you when it\'s done'); N.update(true); };
    if (!u.ready) setTimeout(() => { if (!$('settings').hidden) showUpdSet(); }, 1500);
    return;
  }
  t.textContent = `Automatic. You have the latest, ${v(u.have)}${u.checked ? ` (checked ${clock(u.checked)})` : ''}${u.error ? `. Last check: ${u.error}` : ''}`;
  b.textContent = 'Check'; b.onclick = () => { t.textContent = 'Checking…'; N.update(false); setTimeout(showUpdSet, 2000); };
}
$('set-back').onclick = () => { $('settings').hidden = true; };
// picking day is asking for a light map, so lite mode's black one goes, whoever turned it on
function pickTheme(t) { SET.theme = t; save(); log('setting', { theme: t }); if (t === 'light' && lite()) { liteOff(); liteNow(); toast('Battery saver mode off'); } else restyle(); }
for (const b of $('theme').children) b.onclick = () => { pickTheme(b.dataset.t); fillOpts(); };
for (const k of ['voice', 'buzz', 'oneway', 'd3', 'streets', 'float']) $(k).onchange = () => {
  SET[k] = $(k).checked; save(); log('setting', { [k]: SET[k] });
  if (k === 'float' && S.nav) phoneGuide(true);
  if (k === 'streets') { $('layers').classList.toggle('on', SET.streets); streetsVis(); loadStreets(); }
  if (k === 'oneway' && S.to && !$('sheet').hidden) plan();
};
function showPerms() {
  let p = {}; try { p = JSON.parse(N.perms()); } catch { /* */ }
  const miss = [!p.location && 'location', !p.notify && 'notifications', !p.battery && 'battery (recording may stop)'].filter(Boolean);
  $('perm-card').hidden = !miss.length; $('perm-text').textContent = `Needs: ${miss.join(', ')}`; $('perm').textContent = 'Fix';
  $('perm').onclick = () => { if (!p.location || !p.notify) N.ask(); else if (!p.battery) N.battery(); };
}
$('send-log').onclick = () => { log('tap', { b: 'share log' }); N.shareLog(); };

/* ---------- small things ---------- */
let toastT;
// with `what`, a button on it that does `f`
function toast(t, ms = 2600, what, f) { const e = $('toast'); e.textContent = t; if (what) { const b = el('button', '', what); b.type = 'button'; b.onclick = () => { e.hidden = true; log('tap', { b: 'toast', what }); f(); }; e.append(b); } e.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => { e.hidden = true; }, ms); }
app.back = () => {
  if (!$('link').hidden) { closeLink(); return true; }
  if (marking) { closeMark(); return true; }
  if (!$('arrive').hidden) { notNow(); return true; }
  if (!$('cities').hidden) { closeCities(); return true; }
  if (!$('opt').hidden) { closeOpt(); return true; }
  if (!$('place-edit').hidden) { closeEdit(); return true; }
  if (!$('places').hidden) { $('places').hidden = true; return true; }
  if (!$('help').hidden) { closeHelp(); return true; }
  if (!$('again').hidden) { $('again').hidden = true; return true; }
  if (!$('rides').hidden) { $('rides').hidden = true; return true; }
  if (!$('settings').hidden) { $('settings').hidden = true; return true; }
  if (!$('you').hidden) { $('you').hidden = true; return true; }
  if (dockIsOpen()) { dockOpen(false); return true; }
  if (S.viewing) { viewBack(); return true; }
  if (S.choose) { $('choosing-x').click(); return true; }
  if (S.nav && navOpen()) { navMore(false); return true; }
  if (!$('find').hidden) { $('find-back').click(); return true; }
  if (!$('pin').hidden) { hidePin(); return true; }
  if (!$('nope-card').hidden) { closeNope(); return true; }
  if (!$('goals').hidden) { styleMenu(false); return true; }
  if (!$('done').hidden) { $('done-skip').click(); return true; }
  if (S.nav) return false;     // guiding carries on in the background
  if (!$('sheet').hidden && sheetSmall) { setSheet(false); return true; }
  if (!$('sheet').hidden) { clearPlan(); S.to = null; S.from = null; return true; }
  return false;
};
async function boot() {
  const info = JSON.parse(N.info()); S.ver = info.version || 'browser';
  $('version').textContent = `${DESK ? '' : `maps ${S.ver} · `}${REGION.name}${DATA.stamp ? `, map data from ${dateOf(DATA.stamp)}` : ''}`;
  log('boot', { version: S.ver, ms: Date.now() - T0, dark, lite: lite(), saver: SAVER.on, ua: navigator.userAgent.slice(-60) });
  S.saved = applyEdits(window.srvSaved ? srvSaved() : []); quick(); welcome();
  if (DATA.have) setTimeout(() => { offLoad('route'); offLoad('places'); }, 1500);     // ready before the first plan or search
  opened();
  const was = localStorage.getItem('maps.ver'); if (info.version) { if (was && was !== info.version) toast(`Updated to ${info.version}`, 5000); localStorage.setItem('maps.ver', info.version); }
  showUpdate();
  const p = JSON.parse(N.perms()); if (!p.location) setTimeout(() => N.ask(), 600);
  checkRide(); saverTold(); setTimeout(firstHelp, 1000);
}
// (on a busy phone the map can be ready before the scripts after this one are)
map.on('load', () => { const start = () => { boot(); loadStreets(); showBays(); }; if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start(); });

/* ---------- not on the phone: a stand-in for testing in a browser ---------- */
function browserPhone() {
  const rides = {}; let cur = null; let started = 0;
  const shim = {
    info: () => JSON.stringify({ version: '', recording: !!cur, ride: cur, metres: 0, started }),
    perms: () => JSON.stringify({ location: true, notify: true, battery: true }), ask() {}, battery() {}, listen() {}, lite() {}, say(t) { console.info('say:', t); }, buzz() {}, awake() {}, dim() {}, bright(l) { console.info('bright:', l); }, saver: () => localStorage.getItem('dev.saver') === '1', bars() {},
    log() {}, send(k, n) { console.info('send', k, n); }, shareLog() { console.info('share log'); }, reload() { location.reload(); }, open(u) { window.open(u); },
    // the data is whatever the dev server has in out/data (tools/serve.py)
    data: () => JSON.stringify(window.DEVDATA || { have: false }), dataGet() {}, dataStop() {}, dataCheck() {},     // (no cities(): every one there is is here)
    city(slug, auto) { document.cookie = `city=${slug}; path=/`; document.cookie = `cityauto=${auto ? 1 : 0}; path=/`; if (slug !== REGION.slug) location.reload(); },
    start() { cur = `sim-${Date.now()}`; started = Date.now(); rides[cur] = []; },
    stop() { const id = cur; cur = null; return id || ''; },
    ride: (id) => JSON.stringify(rides[id] || []), rides: () => JSON.stringify(Object.keys(rides)),
  };
  window.addEventListener('load', () => {
    const f = window.fromPhone; window.fromPhone = (w, d) => { if (w === 'loc' && cur) rides[cur].push({ ...d, t: d.t || Date.now() }); f(w, d); };
    // somewhere to be: ?at=lat,lon in the address, else the middle of the region (fromPhone('loc', {...}) in the console moves you)
    const at = (new URLSearchParams(location.search).get('at') || '').split(',').map(Number); const c = REGION.centre;
    const [la, lo] = at.length === 2 && at.every(Number.isFinite) ? at : c ? [c[1], c[0]] : [NaN, NaN];
    if (Number.isFinite(la)) setTimeout(() => { if (!S.me) window.fromPhone('loc', { la, lo, acc: 10, spd: 0, t: Date.now() }); }, 500);
  });
  return Object.assign(shim, window.TESTPHONE);     // (what a test wants to answer for itself: test/server.py)
}
// opening: your quick places straight away, then show the dock and buttons, already in place
function booted() { if (!document.documentElement.classList.contains('boot')) return; requestAnimationFrame(() => requestAnimationFrame(() => document.documentElement.classList.remove('boot'))); }
try { S.saved = applyEdits([]); quick(); } catch (e) { log('early quick failed', { e: String(e) }); }
if (window.bootInsets || !window.Native) booted(); else setTimeout(booted, 1500);     // the very first time: wait for the app to say where the bars are
