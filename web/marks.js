/* Roads and junctions you've marked as bad, and where hire e-bikes go slow. Mark one on the ride, or any time after: tap the
   line of a ride, the flag on a pin, or Add in Route options. Marks are kept with your saved places (EDITS) and go along with every
   plan, so the planner keeps away from the next one on (useMarks() in offline.js). Slow zones only count on an e-bike: a
   starter list of parks (slowzones.json), the ones you mark, and ones noticed on your rides, if you say so. */
const marksNow = () => Object.entries(EDITS.get().marks || {}).map(([id, m]) => ({ id, ...m }));
let ZONES = [];
fetch('slowzones.json').then((r) => (r.ok ? r.json() : [])).then((z) => { ZONES = z; drawMarks(); }).catch(() => {});
function putMarks(f, why) { const E = EDITS.get(); E.marks = E.marks || {}; f(E.marks); EDITS.put(E); drawMarks(); log('marks', { why, n: Object.keys(E.marks).length }); if (S.res && S.to && !S.nav && !$('sheet').hidden) plan(); }
const boxAt = (pts, m) => { let w = 180; let s = 90; let e = -180; let n = -90; for (const [x, y] of pts) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); } const d = m / 111195; return [w - d * 1.6, s - d, e + d * 1.6, n + d]; };
const ptsOf = (m) => (m.ll ? [m.ll] : m.ring || (m.lines || []).flat());
// what goes with a request: the marks near the trip, and in e-bike mode the slow zones and (to walk the end) the bays on the way
function withMarks(body) {
  const walk = body.mode === 'walk'; const eb = body.bike === 'ebike' && !walk; const ends = [body.a, ...(body.via || []), body.b].filter(Boolean).map(([la, lo]) => [lo, la]);
  const far = body.loop || (ends.length === 2 && dist(ends[0], ends[1]) < 50) ? 12000 : 3000; const B = boxAt(ends, far); const near = (m) => { const b = boxAt(ptsOf(m), 0); return b[0] < B[2] && b[2] > B[0] && b[1] < B[3] && b[3] > B[1]; };
  const all = marksNow(); const M = all.filter((m) => (m.k === 'slow' || m.k === 'fast' ? eb : (m.on === 'walk') === walk) && near(m)).sort((a, b) => a.t - b.t).map(({ k, ll, lines, v, tol }) => ({ k, ll, lines, v, tol }));
  if (eb) M.unshift(...ZONES.filter(near).map((z) => ({ k: 'zone', ring: z.ring, v: z.v || slowSpeed() })));
  const out = M.length ? { ...body, marks: M } : { ...body };
  if (body.by && BAYS) { const a = ends[ends.length - 2]; const b = ends[ends.length - 1]; const d = dist(a, b) * 1.2 + 1300; out.bays = BAYS.filter((p) => dist(a, p) + dist(p, b) <= d).map((p) => [p[0], p[1], p[2] === 'osm' ? 0 : 1]); }     // (0: a stray one on the map, not from a full list for the area)
  return out;
}
// how fast a slow zone goes: measured on the ones you've said yes to, once there are some
function slowSpeed() { const v = marksNow().filter((m) => m.k === 'slow' && m.v).map((m) => m.v).sort((a, b) => a - b); return v.length ? v[v.length >> 1] : undefined; }

/* ---------- on the map ---------- */
Object.assign(SRC, { marks: empty, markpick: empty, zones: empty });
function markLayers() {
  for (const k of ['marks', 'markpick', 'zones']) if (!map.getSource(k)) map.addSource(k, { type: 'geojson', data: SRC[k] });
  const add = (l, under) => { if (!map.getLayer(l.id)) map.addLayer(l, under && map.getLayer(under) ? under : undefined); }; const round = { 'line-cap': 'round', 'line-join': 'round' }; const eb = SET.mode === 'ebike' ? 'visible' : 'none';
  add({ id: 'zones', type: 'fill', source: 'zones', layout: { visibility: eb }, paint: { 'fill-color': '#f59e0b', 'fill-opacity': 0.13 } }, 'alts');
  add({ id: 'zones-edge', type: 'line', source: 'zones', layout: { visibility: eb }, paint: { 'line-color': '#f59e0b', 'line-width': 1.5, 'line-opacity': 0.6, 'line-dasharray': [2, 2] } }, 'alts');
  const col = ['match', ['get', 'k'], 'slow', '#f59e0b', '#e11d48'];
  add({ id: 'marks', type: 'line', source: 'marks', minzoom: 11.5, layout: round, filter: ['==', ['geometry-type'], 'LineString'], paint: { 'line-color': col, 'line-width': ['interpolate', ['linear'], ['zoom'], 12, 2, 16, 6], 'line-opacity': 0.75, 'line-dasharray': [0.1, 1.8] } });
  add({ id: 'marks-x', type: 'circle', source: 'marks', minzoom: 11.5, filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': ['interpolate', ['linear'], ['zoom'], 12, 3, 16, 10], 'circle-color': col, 'circle-opacity': 0.25, 'circle-stroke-color': col, 'circle-stroke-width': 2.5 } });
  add({ id: 'marks-hit', type: 'line', source: 'marks', minzoom: 11.5, filter: ['==', ['geometry-type'], 'LineString'], paint: { 'line-color': '#000', 'line-width': 24, 'line-opacity': 0 } });
  add({ id: 'markpick', type: 'line', source: 'markpick', layout: round, filter: ['==', ['geometry-type'], 'LineString'], paint: { 'line-color': col, 'line-width': 9, 'line-opacity': 0.85 } });
  add({ id: 'markpick-x', type: 'circle', source: 'markpick', filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': 18, 'circle-color': col, 'circle-opacity': 0.3, 'circle-stroke-color': col, 'circle-stroke-width': 4 } });
}
const geoOf = (m) => (m.ll ? [{ type: 'Feature', properties: { k: m.k, id: m.id }, geometry: { type: 'Point', coordinates: m.ll } }] : (m.lines || []).map((l) => ({ type: 'Feature', properties: { k: m.k, id: m.id }, geometry: { type: 'LineString', coordinates: l } })));
function drawMarks() {
  setSrc('marks', { type: 'FeatureCollection', features: marksNow().filter((m) => m.k !== 'fast').flatMap(geoOf) });
  setSrc('zones', { type: 'FeatureCollection', features: ZONES.map((z) => ({ type: 'Feature', properties: { name: z.name }, geometry: { type: 'Polygon', coordinates: [z.ring] } })) });
}
function showZones() { for (const id of ['zones', 'zones-edge']) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', SET.mode === 'ebike' ? 'visible' : 'none'); }

/* ---------- marking: the road or the junction at a spot ---------- */
let marking = null;     // { at, kind, got (what's there), old (a mark tapped on the map) }
const MARKNAME = { road: 'Bad road', junction: 'Bad junction', slow: 'Slow zone' };
async function openMark(ll, how = {}) {
  const me_ = marking = { at: ll, kind: how.kind || null, on: how.on || (SET.mode === 'walk' ? 'walk' : 'cycle'), got: null }; hidePin();
  document.body.classList.add('marking'); $('mark').hidden = false; $('mark-name').textContent = '…'; $('mark-ok').disabled = true; $('mark-del').hidden = true; $('mark-kinds').hidden = false; $('mark-ok').hidden = false; $('mark-what').textContent = 'What to avoid';
  setSrc('markpick', empty); log('open', { panel: 'mark' });
  let g = null; try { g = await streetHere(ll[1], ll[0]); } catch { /* */ } if (marking !== me_) return;
  if (!g || g.error) { $('mark-name').textContent = g ? 'No road there' : "Couldn't look that up"; $('mark-hint').textContent = 'Tap the map to try another spot'; return; }
  me_.got = g; if (!me_.kind) me_.kind = g.junction && g.junction.metres <= 15 ? 'junction' : 'road'; if (me_.kind === 'junction' && !g.junction) me_.kind = 'road';
  $('mark-ok').disabled = false; showMark();
}
const upper = (t) => t.replace(/^the (.)/, (_, c) => c.toUpperCase());
function showMark() {
  const { got: g, kind } = marking; const j = kind === 'junction';
  for (const b of $('mark-kinds').children) { b.classList.toggle('on', b.dataset.k === kind); b.setAttribute('aria-pressed', b.dataset.k === kind); if (b.dataset.k === 'junction') b.disabled = !g.junction; }
  $('mark-name').textContent = j ? g.junction.name : upper(g.name); $('mark-ok').textContent = kind === 'slow' ? 'Save' : 'Avoid it';
  $('mark-hint').textContent = j ? 'Routes go round this junction when they can' : kind === 'slow' ? `${fmtKm(g.metres)} of it. Only counts on an e-bike` : `${fmtKm(g.metres)} of it. Tap the map to move along`;
  setSrc('markpick', { type: 'FeatureCollection', features: geoOf(j ? { k: 'junction', ll: g.junction.ll } : { k: kind, lines: g.lines }) });
}
function closeMark() { if (!marking) return; marking = null; $('mark').hidden = true; document.body.classList.remove('marking'); setSrc('markpick', empty); }
function addMark(m, quiet) { const id = `${Date.now().toString(36)}${Math.floor(Math.random() * 1296).toString(36)}`; putMarks((M) => { M[id] = { t: Date.now(), ...m }; }, m.k); if (!quiet) toast(m.k === 'slow' ? `Slow zone saved: ${m.name}` : `Avoiding ${m.name} from now on`, 5000, 'Undo', () => putMarks((M) => { delete M[id]; }, 'undo')); return id; }
const markOf = (g, k, on) => (k === 'junction' ? { k, on, name: g.junction.name, ll: g.junction.ll } : { k, on, name: upper(g.name), lines: g.lines });
for (const b of $('mark-kinds').children) b.onclick = () => { if (!marking || !marking.got) return; marking.kind = b.dataset.k; N.buzz('8'); showMark(); };
$('mark-ok').onclick = () => { const { got, kind, on } = marking; closeMark(); addMark(markOf(got, kind, on)); N.buzz('12'); };
$('mark-x').onclick = closeMark;
$('mark-del').onclick = () => { const { old } = marking; closeMark(); putMarks((M) => { delete M[old.id]; }, 'removed'); toast(`${old.name}: no longer ${old.k === 'slow' ? 'a slow zone' : 'avoided'}`); };
function openOld(m) {
  closeMark(); hidePin(); marking = { old: m }; document.body.classList.add('marking'); $('mark').hidden = false; $('mark-what').textContent = MARKNAME[m.k]; $('mark-name').textContent = m.name; $('mark-hint').textContent = `Marked ${new Date(m.t).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' })}${m.on === 'walk' ? ', for walks' : ''}`;
  $('mark-kinds').hidden = true; $('mark-ok').hidden = true; $('mark-del').hidden = false; setSrc('markpick', { type: 'FeatureCollection', features: geoOf(m) });
}
$('pin-mark').onclick = () => { const p = pinAt; log('tap', { b: 'mark pin' }); openMark([p.lon, p.lat]); };
// taps on the map: on a ride's line, on a mark already there, or somewhere else while the card's up. True: it was for this
function markTap(e) {
  if (S.nav || S.choose || document.body.classList.contains('finding')) return false;
  const box = [[e.point.x - 14, e.point.y - 14], [e.point.x + 14, e.point.y + 14]]; const hit = (l) => map.queryRenderedFeatures(box, { layers: l.filter((x) => map.getLayer(x)) });
  const f = hit(['marks-hit', 'marks-x'])[0]; const old = f && marksNow().find((m) => m.id === f.properties.id);
  if (marking && !marking.old) { openMark([e.lngLat.lng, e.lngLat.lat], { kind: marking.kind === 'junction' ? null : marking.kind, on: marking.on }); return true; }
  if (marking) { closeMark(); return true; }
  if (old && !S.allRides) { openOld(old); return true; }
  if ((S.viewing && !S.allRides) || !$('done').hidden) { if (hit(['track']).length) { const r = S.viewing && S.viewRide; openMark([e.lngLat.lng, e.lngLat.lat], { on: (r && (r.kind === 'walk' || r.mode === 'walk')) || (!r && S.lastMode === 'walk') ? 'walk' : 'cycle' }); return true; } }
  return false;
}
// while riding: the road you're on, straight away. It's marked where you pressed, so press it on the bad bit
async function markHere() {
  const p = S.me; if (!p) return; const on = S.nav && S.nav.onfoot ? 'walk' : SET.mode === 'walk' ? 'walk' : 'cycle';
  try { const g = await streetHere(p.la, p.lo); if (!g || g.error) throw new Error(g && g.error); addMark(markOf(g, 'road', on)); } catch (e) { log('mark failed', { e: String(e) }); toast("Couldn't tell which road that is"); }
}
// the list, in Route options
function fillMarks() {
  const M = marksNow().filter((m) => m.k !== 'fast').sort((a, b) => b.t - a.t); $('marks-text').textContent = M.length ? `${M.length} marked. Routes keep away from them` : 'None yet. You can also tap the line of any ride';
  $('marks-list').replaceChildren(...M.map((m) => { const li = el('li'); const b = el('button', 'mark-row'); b.type = 'button'; b.append(el('i', m.k === 'slow' ? 'slow' : ''), el('b', '', m.name), el('small', '', MARKNAME[m.k])); b.onclick = () => { closeOpt(); for (const id of ['settings', 'you']) $(id).hidden = true; const c = ptsOf(m)[0]; map.easeTo({ center: c, zoom: 16, duration: 700 }); openOld(m); }; li.append(b); return li; }));
}

$('marks-add').onclick = () => { closeOpt(); for (const id of ['settings', 'you']) $(id).hidden = true; const c = map.getCenter(); if (map.getZoom() < 14.5) map.easeTo({ zoom: 15.5, duration: 500 }); openMark([c.lng, c.lat]); };

/* ---------- noticing slow zones: a steady crawl on an e-bike, well under how fast the rest of the ride went ---------- */
function crawls(pts) {
  const p = pts.filter((q) => (q.acc || 0) < 25); if (p.length < 60) return { slow: [], quick: [] }; const c = [0]; for (let i = 1; i < p.length; i++) c.push(c[i - 1] + dist([p[i - 1].lo, p[i - 1].la], [p[i].lo, p[i].la]));
  let a = 0; let b = 0; const v = p.map((q) => { while (p[a].t < q.t - 8000) a++; while (b < p.length - 1 && p[b + 1].t <= q.t + 8000) b++; const s = (p[b].t - p[a].t) / 1000; return s > 4 ? ((c[b] - c[a]) / s) * 3.6 : 0; });
  const going = v.filter((x) => x > 17).sort((x, y) => x - y); const usual = going.length > 40 ? going[going.length >> 1] : 21;
  const runs = (ok, secs, metres) => { const out = []; for (let i = 0; i < p.length;) { let j = i; while (j < p.length && ok(v[j]) && (j === i || p[j].t - p[j - 1].t < 15000)) j++; if (j - i > 2 && p[j - 1].t - p[i].t >= secs * 1000 && c[j - 1] - c[i] >= metres) out.push([i, j - 1]); i = Math.max(j, i + 1); } return out; };
  const cut = ([i, j]) => { const x = v.slice(i, j + 1); const m = x.reduce((s, q) => s + q, 0) / x.length; const sd = Math.sqrt(x.reduce((s, q) => s + (q - m) ** 2, 0) / x.length); const up = Number.isFinite(p[i].alt) && Number.isFinite(p[j].alt) ? (p[j].alt - p[i].alt) / Math.max(1, c[j] - c[i]) : 0; const line = []; let at = -1e9; for (let q = i; q <= j; q++) if (c[q] - at >= 12 || q === j) { line.push([+p[q].lo.toFixed(6), +p[q].la.toFixed(6)]); at = c[q]; } return { v: +m.toFixed(1), sd, up, metres: Math.round(c[j] - c[i]), line }; };
  return { slow: runs((x) => x >= 9 && x <= Math.min(17, usual - 4), 30, 130).map(cut).filter((s) => s.sd < 1.7 && s.up < 0.025), quick: runs((x) => x >= 18.5, 20, 110).map(cut) };
}
const zoneAt = ([x, y]) => ZONES.some(({ ring }) => { let on = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) if ((ring[i][1] > y) !== (ring[j][1] > y) && x < ((ring[j][0] - ring[i][0]) * (y - ring[i][1])) / (ring[j][1] - ring[i][1]) + ring[i][0]) on = !on; return on; });
const slowAt = (q) => zoneAt(q) || marksNow().some((m) => m.k === 'slow' && (m.lines || []).some((l) => l.some((z) => dist(z, q) < 25)));
// after an e-bike ride: ask about a stretch it didn't know was slow, and quietly forget one you went fast through
async function noticeSlow(pts) {
  const box = $('done-slow'); box.hidden = true; const c = crawls(pts);
  for (const q of c.quick) { const known = q.line.filter(slowAt); if (known.length > 8) { const m = Math.round(known.length * 12); putMarks((M) => { M[`f${Date.now().toString(36)}${m}`] = { t: Date.now(), k: 'fast', tol: 15, name: 'Not slow', lines: [known] }; }, 'not slow'); } }
  const s = c.slow.filter((x) => x.line.filter(slowAt).length < x.line.length / 2).sort((x, y) => y.metres - x.metres)[0]; if (!s) return;
  const mid = s.line[s.line.length >> 1]; let g = null; try { g = await streetHere(mid[1], mid[0]); } catch { /* */ } if ($('done').hidden) return;
  const name = g && !g.error ? upper(g.name) : 'Slow stretch'; box.querySelector('b').textContent = 'A slow zone?'; box.querySelector('span').textContent = `${fmtKm(s.metres)} at a steady ${Math.round(s.v)} km/h, ${name}`; box.hidden = false; setSrc('markpick', { type: 'FeatureCollection', features: geoOf({ k: 'slow', lines: [s.line] }) }); log('slow stretch', { metres: s.metres, v: s.v });
  const end = () => { box.hidden = true; setSrc('markpick', empty); }; $('slow-yes').onclick = () => { end(); addMark({ k: 'slow', tol: 15, v: s.v, name, lines: [s.line] }); }; $('slow-no').onclick = () => { end(); log('slow stretch', { no: true }); };
}
if (map.getLayer('route')) { markLayers(); showZones(); } drawMarks();     // the map can be up before this script is
