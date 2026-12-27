/* maps: routing and search on the phone. Runs in a worker, on the packs made by pipeline/ (see docs/data-format.md):
   the street network with a cost for every street in each direction, and the search index. Plans "Best for you",
   Fastest, Shortest and another way or two, round trips, and the streets you've been down; search covers streets,
   places, postcodes and the addresses OpenStreetMap has. */
'use strict';
const D2R = Math.PI / 180;
const F16 = (() => { const t = new Float32Array(65536); for (let i = 0; i < 65536; i++) { const s = i >> 15 ? -1 : 1; const e = (i >> 10) & 31; const f = i & 1023; t[i] = e === 0 ? s * (f / 1024) * 2 ** -14 : e === 31 ? (f ? NaN : s * Infinity) : s * (1 + f / 1024) * 2 ** (e - 15); } return t; })();
const TYPES = { '<i4': Int32Array, '<u4': Uint32Array, '<i2': Int16Array, '<u2': Uint16Array, '|u1': Uint8Array, '|i1': Int8Array, '<f4': Float32Array, '<f2': Uint16Array };
function unpack(buf) {
  const n = new DataView(buf).getUint32(0, true); const head = JSON.parse(new TextDecoder().decode(new Uint8Array(buf, 4, n))); const base = 4 + n; const A = {};
  for (const [name, dt, off, cnt] of head.arrays) A[name] = new TYPES[dt](buf, base + off, cnt);
  return { head, A };
}
let RT = null; let PL = null;
let KX = 0.0692; let KY = 0.111195;     // metres per millionth of a degree of longitude and latitude, set from the pack

/* ---------- the street map ---------- */
function loadRoute(buf) {
  const { head, A } = unpack(buf); const N = head.nodes; const E = head.edges;
  const r = { head, ...A, N, E, dist: new Float64Array(E), prev: new Int32Array(E), seen: new Uint32Array(E), kept: [], next: new Int32Array(E), from: new Int32Array(E), inPtr: new Int32Array(N + 1), inE: new Int32Array(E), gen: 0, low: {} };
  // where each edge starts, and the edges into each junction, for searching backwards
  for (let i = 0; i < N; i++) for (let e = r.ptr[i]; e < r.ptr[i + 1]; e++) r.from[e] = i;
  for (let e = 0; e < E; e++) r.inPtr[r.v[e] + 1]++; for (let i = 0; i < N; i++) r.inPtr[i + 1] += r.inPtr[i];
  { const at = r.inPtr.slice(); for (let e = 0; e < E; e++) r.inE[at[r.v[e]]++] = e; }
  // where to start and end: the nearest junction on the main network, found through a grid of cells about 450 m across
  r.grid = new Map(); const cell = (la, lo) => `${Math.floor(la / 4000)},${Math.floor(lo / 6000)}`;
  for (let i = 0; i < N; i++) { if (!r.flag[i]) continue; const k = cell(r.lat[i], r.lon[i]); let c = r.grid.get(k); if (!c) r.grid.set(k, (c = [])); c.push(i); }
  r.cell = cell; RT = r; KX = (111195 * Math.cos((head.lat0 || 51.5) * D2R)) / 1e6; KY = 0.111195;
  r.mul = new Float32Array(E).fill(1);     // a multiplier on each edge's cost, for "another way" and round trips
  // the streets you've been down: none until the page sends your tracks, unless the map data was made from your rides (a server of your
  // own can do that): then it says which you hadn't been down, and its costs already have what they teach in them
  r.base = null; if (r.bits.some((b) => b & 128)) { r.base = new Uint8Array(head.shapes).fill(1); for (let e = 0; e < E; e++) if (r.bits[e] & 128) r.base[r.shape[e]] = 0; }
  r.been = r.base ? r.base.slice() : new Uint8Array(head.shapes);
  costs(false, isDark(), 0);     // ready for the first plan
  return { nodes: N, edges: E, stamp: head.stamp, knows: !!r.base };
}
// what's been learned since that map data was made: new costs for some of its edges, and streets been down (server/learned.py)
function learnedOn(buf) {
  const r = RT; const { head, A } = unpack(buf); if (head.for !== r.head.stamp || head.edges !== r.E) return { error: 'for other map data', for: head.for, here: r.head.stamp };
  for (let j = 0; j < A.edge.length; j++) { const e = A.edge[j]; r.day[e] = A.day[j]; r.dark[e] = A.dark[j]; }
  if (!r.base) r.base = new Uint8Array(head.shapes); for (const k of A.been) r.base[k] = 1; r.been.set(r.base); r.drawn = null; r.low = {}; costs(false, isDark(), 0); return { edges: A.edge.length, been: A.been.length, stamp: head.stamp };
}
const lat = (i) => RT.lat[i] / 1e6; const lon = (i) => RT.lon[i] / 1e6;
const edgeU = (e) => RT.from[e];
function snap(la, lo, bit) {
  const r = RT; const a = Math.round(la * 1e6); const o = Math.round(lo * 1e6); const ci = Math.floor(a / 4000); const cj = Math.floor(o / 6000); let best = -1; let bd = Infinity;
  for (let di = -2; di <= 2; di++) for (let dj = -2; dj <= 2; dj++) {
    const c = r.grid.get(`${ci + di},${cj + dj}`); if (!c) continue;
    for (const i of c) { if (!(r.flag[i] & bit)) continue; const dy = (r.lat[i] - a) * KY; const dx = (r.lon[i] - o) * KX; const d = dy * dy + dx * dx; if (d < bd) { bd = d; best = i; } }
  }
  return { node: best, metres: Math.sqrt(bd) };
}
// the queue: the cheapest next, four to a branch (fewer steps down than two)
const HEAP = { f: new Float64Array(1 << 16), e: new Int32Array(1 << 16), n: 0 };
function hpush(f, e) {
  if (HEAP.n === HEAP.f.length) for (const k of ['f', 'e']) { const x = new HEAP[k].constructor(HEAP.n * 2); x.set(HEAP[k]); HEAP[k] = x; }
  const F = HEAP.f; const X = HEAP.e; let i = HEAP.n++; while (i > 0) { const p = (i - 1) >> 2; if (F[p] <= f) break; F[i] = F[p]; X[i] = X[p]; i = p; }
  F[i] = f; X[i] = e;
}
function hpop() {     // takes the first off; read HEAP.f[0] before if you want its cost
  const F = HEAP.f; const X = HEAP.e; const top = X[0]; const n = --HEAP.n; const f = F[n]; const e = X[n]; let i = 0;
  while (true) {
    let c = 4 * i + 1; if (c >= n) break; const end = Math.min(c + 4, n); let m = F[c]; for (let k = c + 1; k < end; k++) if (F[k] < m) { m = F[k]; c = k; }
    if (m >= f) break; F[i] = m; X[i] = X[c]; i = c;
  }
  F[i] = f; X[i] = e; return top;
}
const deg = (b) => (b * 360) / 256;
// what a turn costs, by the difference between the two bearings (256 to the circle)
function turns(turn) { const t = new Float64Array(256); for (let i = 0; i < 256; i++) { const a = ((deg(i) + 540) % 360) - 180; t[i] = Math.abs(a) > 150 ? turn[2] : a > 50 ? turn[1] : a < -50 ? turn[0] : 0; } return t; }
// metres in a straight line to a junction, times the least a metre can cost
function crow(to, low) { const { lat: A, lon: O } = RT; const a = A[to]; const o = O[to]; const kx = 0.111195 * Math.cos((a / 1e6) * D2R); return (x) => { const dy = (A[x] - a) * KY; const dx = (O[x] - o) * kx; return Math.sqrt(dy * dy + dx * dx) * low; }; }
// The cheapest way from junction src to junction dst, by edges (so turns can be charged). `rest(e)` is a guess at what's left
// after edge e, never too high; without one it's the straight line. The better the guess, the fewer streets it looks at.
function search(src, dst, cost, turn, rest, into = -1) {     // (into: the edge you arrive on, so the first turn counts too)
  const { ptr, v, bo, bi, seen, dist, prev } = RT; const gen = ++RT.gen; HEAP.n = 0; const T = turns(turn); const far = crow(dst, cost.floor * 0.995); const F = HEAP;
  const h = rest || ((e) => far(v[e]));
  for (let q = ptr[src]; q < ptr[src + 1]; q++) { const c = cost(q) + (into >= 0 ? T[(bo[q] - bi[into]) & 255] : 0); if (c < Infinity) { seen[q] = gen; dist[q] = c; prev[q] = -1; hpush(c + h(q), q); } }
  while (F.n) {
    const f = F.f[0]; const e = hpop(); const d = dist[e]; const x = v[e]; if (f > d + h(e) + 1e-9) continue;     // reached more cheaply since
    if (x === dst) { const out = [e]; while (prev[out[out.length - 1]] >= 0) out.push(prev[out[out.length - 1]]); return out.reverse(); }
    const b = bi[e];
    for (let g = ptr[x], end = ptr[x + 1]; g < end; g++) {
      const cg = cost(g); if (!(cg < Infinity)) continue; const c = d + cg + T[(bo[g] - b) & 255];
      if (seen[g] !== gen || c < dist[g]) { seen[g] = gen; dist[g] = c; prev[g] = e; hpush(c + h(g), g); }
    }
  }
  return [];
}
// The same way, found backwards from the end. What it learns on the way (exactly what's left from every street it settled) is
// the best guess there is for the next searches to the same place, for any cost that's never less than this one: { p, rest }.
function searchBack(src, dst, cost, turn, slot = 0) {
  const r = RT; const { from, bo, bi, inPtr, inE, next } = r; const { left, leftGen } = r.kept[slot] || (r.kept[slot] = { left: new Float64Array(r.E), leftGen: new Uint32Array(r.E) }); const gen = ++r.gen; const set = gen; const sure = ++r.gen; HEAP.n = 0; const T = turns(turn);
  const near = crow(src, cost.floor * 0.995); const far = crow(dst, cost.floor * 0.995); const v = r.v; let best = Infinity; let p = [];
  for (let q = inPtr[dst]; q < inPtr[dst + 1]; q++) { const e = inE[q]; const c = cost(e); if (c < Infinity) { leftGen[e] = set; left[e] = 0; next[e] = -1; hpush(c + near(from[e]), e); } }
  while (HEAP.n) {
    const f = HEAP.f[0]; const g = hpop(); if (leftGen[g] === sure) continue; leftGen[g] = sure; const u = from[g];
    if (u === src) { best = f; for (let e = g; e >= 0; e = next[e]) p.push(e); break; }
    const d = left[g] + cost(g); const b = bo[g];
    for (let q = inPtr[u], end = inPtr[u + 1]; q < end; q++) {
      const e = inE[q]; if (leftGen[e] === sure) continue; const ce = cost(e); if (!(ce < Infinity)) continue; const c = d + T[(b - bi[e]) & 255];
      if (leftGen[e] !== set || c < left[e]) { leftGen[e] = set; left[e] = c; next[e] = g; hpush(c + ce + near(from[e]), e); }
    }
  }
  // settled: what's left, to the penny. Not settled: at least what's left of the best way's cost, or the straight line
  const rest = (e) => (leftGen[e] === sure ? left[e] : Math.max(far(v[e]), best - cost(e) - near(from[e]))) - 1e-6;
  return { p, rest };
}
// the floor for the guess at what's left: nothing costs less a metre than this (worked out once per kind of cost)
function floorOf(key, cost) {
  if (RT.low[key] !== undefined) return RT.low[key];
  let low = Infinity; for (let e = 0; e < RT.E; e++) { const c = cost(e); if (c < Infinity) { const l = Math.max(RT.len[RT.shape[e]], 3); if (c / l < low) low = c / l; } }
  return (RT.low[key] = low);
}

/* ---------- a route, described: line, turns, time, height ---------- */
const PATHS = () => RT.head.paths;
function what(e) { const k = RT.shape[e]; return RT.head.names[RT.name[k]] || PATHS()[RT.head.cls[RT.cls[k]]] || 'the road'; }
function shapePts(k) {
  const r = RT; const out = []; let a = r.lat[r.snode[k]]; let o = r.lon[r.snode[k]];
  for (let i = r.sp[k]; i < r.sp[k + 1]; i++) { a += r.pts[2 * i]; o += r.pts[2 * i + 1]; out.push([Math.round(o) / 1e6, Math.round(a) / 1e6]); }
  out[0] = [r.lon[r.snode[k]] / 1e6, r.lat[r.snode[k]] / 1e6]; return out;
}
function words(kind, mod, onto, same) {
  if (kind === 'depart') return `Head off along ${onto}`;
  if (kind === 'arrive') return 'You have arrived';
  if (kind === 'continue') return `Carry on onto ${onto}`;
  const v = { left: 'Turn left', right: 'Turn right', 'slight left': 'Bear left', 'slight right': 'Bear right', 'sharp left': 'Sharp left', 'sharp right': 'Sharp right', uturn: 'Turn around' }[mod];
  return same ? `${v} to stay on ${onto}` : `${v} onto ${onto}`;
}
function steps(p) {
  const r = RT; const line = []; const cum = [0]; const at = [];
  for (const e of p) {
    const k = r.shape[e]; let x = shapePts(k); if (edgeU(e) !== r.snode[k]) x = x.reverse();
    at.push(line.length ? cum[cum.length - 1] : 0);
    x.forEach(([o, a], i) => {
      if (line.length && i === 0) return;
      if (line.length) { const [po, pa] = line[line.length - 1]; cum.push(cum[cum.length - 1] + Math.hypot((a - pa) * 111195, (o - po) * 111195 * Math.cos(a * D2R))); }
      line.push([o, a]);
    });
  }
  const C = cum; const total = C[C.length - 1];
  const pos = (m) => { m = Math.min(Math.max(m, 0), total); let k = 1; let lo = 1; let hi = C.length - 1; while (lo < hi) { const mid = (lo + hi) >> 1; if (C[mid] < m) lo = mid + 1; else hi = mid; } k = Math.max(1, Math.min(lo, C.length - 1)); const f = (m - C[k - 1]) / Math.max(C[k] - C[k - 1], 1e-9); return [line[k - 1][0] + (line[k][0] - line[k - 1][0]) * f, line[k - 1][1] + (line[k][1] - line[k - 1][1]) * f]; };
  const brg = (m0, m1) => { const x = pos(m0); const y = pos(m1); return ((Math.atan2((y[0] - x[0]) * Math.cos(x[1] * D2R), y[1] - x[1]) / D2R) + 360) % 360; };
  const nameAt = (m0, m1) => {
    let i0 = 0; while (i0 + 1 < at.length && at[i0 + 1] <= m0) i0++;
    const w = new Map();
    for (let i = i0; i < at.length && at[i] < m1; i++) { if (i !== i0 && at[i] < m0 - 1) continue; const seg = Math.min(at[i] + r.len[r.shape[p[i]]], m1) - Math.max(at[i], m0); if (seg > 0) { const n = what(p[i]); w.set(n, (w.get(n) || 0) + seg); } }
    let best = null; let bw = -1; for (const [n, v] of w) if (v > bw) { bw = v; best = n; } return best || what(p[i0]);
  };
  const cand = [];
  for (let i = 1; i < p.length; i++) { const a = Math.abs(((deg(r.bo[p[i]]) - deg(r.bi[p[i - 1]]) + 540) % 360) - 180); if (a >= 25 || what(p[i - 1]) !== what(p[i])) cand.push(at[i]); }
  const out = [{ m: 0, ll: line[0], kind: 'depart', mod: '', onto: nameAt(0, 60) }]; let cur = out[0].onto; let k = 0;
  while (k < cand.length) {
    const m0 = cand[k]; let m1 = cand[k];
    while (k + 1 < cand.length && cand[k + 1] - m1 < 20) { k++; m1 = cand[k]; }     // a cluster of little bends is one turn
    k++;
    if (m0 < 15 || total - m1 < 15) continue;
    const a = ((brg(m1 + 3, m1 + 25) - brg(m0 - 25, m0 - 3) + 540) % 360) - 180; const onto = nameAt(m1, m1 + 70);
    const mod = Math.abs(a) >= 150 ? 'uturn' : a >= 105 ? 'sharp right' : a <= -105 ? 'sharp left' : a >= 50 ? 'right' : a <= -50 ? 'left' : a >= 25 ? 'slight right' : a <= -25 ? 'slight left' : '';
    if (onto === cur && Math.abs(a) < 60) continue;
    if (!mod && onto === cur) continue;
    if (!mod && (onto.startsWith('the ') || cur.startsWith('the '))) { cur = onto; continue; }
    if (mod === 'uturn' && out.length > 1 && m0 - out[out.length - 1].m < 45) continue;
    const ll = pos((m0 + m1) / 2); out.push({ m: Math.round((m0 + m1) / 2), ll: [+ll[0].toFixed(6), +ll[1].toFixed(6)], kind: mod ? 'turn' : 'continue', mod, a: Math.round(a), onto, same: onto === cur }); cur = onto;
  }
  out.push({ m: Math.round(total), ll: line[line.length - 1], kind: 'arrive', mod: '', onto: '' });
  for (const s of out) { s.text = words(s.kind, s.mod, s.onto, s.same); delete s.same; }
  const st = out.filter((s, j) => !(s.kind === 'continue' && j + 1 < out.length && out[j + 1].m - s.m < 60));
  for (let j = 0; j < st.length - 1; j++) { const nx = st[j + 1]; if (st[j].kind !== 'depart' && nx.kind === 'turn' && nx.m - st[j].m < 70) st[j].then = `then ${nx.mod.replace('slight ', 'bear ')}${nx.onto !== st[j].onto ? ` onto ${nx.onto}` : ''}`; }
  return { line, steps: st };
}
function profile(p) {
  const r = RT; const d = [0]; const h = [];
  const hu = r.h[edgeU(p[0])]; h.push(hu === -32768 ? NaN : hu / 10);
  for (const e of p) { d.push(d[d.length - 1] + r.len[r.shape[e]]); const x = r.h[r.v[e]]; h.push(x === -32768 ? NaN : x / 10); }
  const ok = h.map((x, i) => [d[i], x]).filter((q) => !Number.isNaN(q[1])); if (ok.length < 2) return [];
  const n = Math.min(80, d.length + 1); const out = []; let j = 0;
  for (let i = 0; i < n; i++) { const x = (d[d.length - 1] * i) / (n - 1); while (j < ok.length - 2 && ok[j + 1][0] < x) j++; const [x0, y0] = ok[j]; const [x1, y1] = ok[j + 1]; const y = x1 > x0 ? y0 + ((y1 - y0) * Math.min(1, Math.max(0, x - x0))) / (x1 - x0) : y0; out.push([Math.round(x), Math.round(y * 10) / 10]); }
  return out;
}
const hourNow = () => new Date().getHours();     // the phone's own clock: rush hour is rush hour wherever you are
// after dark: the sun more than 4 degrees below the horizon, at the middle of the map
function isDark(ts = Date.now() / 1000, la0 = RT ? RT.head.lat0 : 51.5, lo0 = RT ? RT.head.lon0 : 0) {
  const d = ts / 86400 + 2440587.5 - 2451545; const g = (((357.529 + 0.98560028 * d) % 360) * D2R); const L = ((280.459 + 0.98564736 * d + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) % 360) * D2R; const e = 23.439 * D2R;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L)); const de = Math.asin(Math.sin(e) * Math.sin(L)); const ha = ((280.46061837 + 360.98564736629 * d + lo0) % 360) * D2R - ra; const la = la0 * D2R;
  return Math.asin(Math.sin(la) * Math.sin(de) + Math.cos(la) * Math.cos(de) * Math.cos(ha)) / D2R < -4;
}
// seconds for a path as the times are worked out (before the e-bike and time of day), to compare options
function secsOf(p, walk) { let t = 0; for (const e of p) t += F16[walk ? RT.wt[e] : RT.t[e]]; if (!walk && RT.marked && RT.marked.length) for (const e of p) t += RT.slow[e] / RT.head.ebike[0]; return t; }
const notBusy = (e) => (RT.bits[e] & 7) !== 2;     // kind 2: main and other busy roads
function describe(p, walk, ebike, dark) {
  const r = RT; let metres = 0; let climb = 0; let t = 0; let fresh = 0; const L = (e) => r.len[r.shape[e]]; const kinds = [0, 0, 0, 0, 0, 0]; let park = 0; let unlit = 0;
  for (const e of p) {
    const l = L(e); metres += l; climb += r.up[e] / 100; t += F16[walk ? r.wt[e] : r.t[e]]; if (!r.been[r.shape[e]]) fresh += l; if (r.bits[e] & 8) park += l; if (r.bits[e] & 16) unlit += l;
    let k = r.bits[e] & 7; if (walk) { k = k === 0 || k === 5 ? 1 : k === 4 ? 3 : k; if (k === 3 && r.bits[e] & 8) k = 0; } kinds[k] += l;
  }
  if (!walk) { const T = r.head.timeTurn; for (let i = 1; i < p.length; i++) { const a = ((deg(r.bo[p[i]]) - deg(r.bi[p[i - 1]]) + 540) % 360) - 180; if (a < -50) t += T[0]; else if (a > 50) t += T[1]; } t += r.head.start; }
  if (ebike && !walk) t = t * r.head.ebike[0] - climb * r.head.ebike[1];
  let slow = 0; if (ebike && !walk && r.marked && r.marked.length) for (const e of p) if (r.slow[e]) { t += r.slow[e]; slow += L(e); }     // slow zones
  t *= r.speed ? (walk ? r.speed.walk : ebike ? r.speed.ebike : r.speed.cycle) || 1 : 1;     // how fast you go, from your rides
  if (!walk) { const h = hourNow(); const b = r.head.bands.findIndex(([lo, hi]) => lo <= h && h < hi); if (b >= 0) t *= r.head.tod[b]; }
  const via = []; for (const e of p) { const n = r.head.names[r.name[r.shape[e]]]; if (!n) continue; if (via.length && via[via.length - 1][0] === n) via[via.length - 1][1] += L(e); else via.push([n, L(e)]); }
  const ls = via.map((x) => x[1]).sort((a, b) => b - a); const cut = Math.max(120, ls.length ? ls[Math.min(6, ls.length - 1)] : 0);
  const sh = (m) => Math.round((100 * m) / Math.max(metres, 1));
  return { metres: Math.round(metres), secs: Math.round(t), climb: Math.round(climb), lanes: walk ? 0 : sh(kinds[0]), quiet: sh(kinds[1] + kinds[3]), busy: sh(kinds[2]), push: Math.round(kinds[4]), against: walk ? 0 : Math.round(kinds[5]), park: sh(park), new: Math.round(fresh), slow: Math.round(slow), unlit: dark ? Math.round(unlit) : 0, lights: 0,
    via: via.filter((x) => x[1] >= cut).map((x) => x[0]).slice(0, 7), routes: [], offline: true };
}
// an extra option without its pointless bits. It's found by making the streets already used dearer, and a stretch every option
// needs gets dearer each time, until a busy road beside it looks better. So each short piece of it (up to `most` metres) has to be
// the best way between its own two ends, by the plain costs. Longer partings from the best way are the point of it: they stay
function tidied(p, cost, turn, total, most) {
  const r = RT; const len = (e) => r.len[r.shape[e]]; let i = 0;
  while (i < p.length - 1) {
    let j = i; let m = len(p[i]); while (j + 1 < p.length && m + len(p[j + 1]) <= most) m += len(p[++j]);
    const q = j > i ? search(edgeU(p[i]), r.v[p[j]], cost, turn, undefined, i ? p[i - 1] : -1) : [];
    if (q.length) {
      const was = [...p.slice(Math.max(0, i - 1), i), ...p.slice(i, j + 1), ...p.slice(j + 1, j + 2)]; const now = [...p.slice(Math.max(0, i - 1), i), ...q, ...p.slice(j + 1, j + 2)];
      if (total(now) < total(was) - 1) { const all = [...p.slice(0, i), ...q, ...p.slice(j + 1)]; if (new Set(all.map((e) => r.v[e])).size === all.length) p = all; }     // (never past the same place twice)
    }
    if (j >= p.length - 1) break; let step = 0; while (i < p.length - 1 && step < most / 4) step += len(p[i++]);
  }
  return p;
}
// two ways count as the same when most of each runs within 18 m of the other, sampled every 20 m
function samp(line, step = 20) {
  const out = []; let c = 0; let next = 0;
  for (let i = 0; i < line.length; i++) {
    if (i) { const [o0, a0] = line[i - 1]; const [o1, a1] = line[i]; const d = Math.hypot((a1 - a0) * 111195, (o1 - o0) * 111195 * Math.cos(a0 * D2R)); while (next <= c + d && d > 0) { const f = (next - c) / d; out.push([(a0 + (a1 - a0) * f) * 111195, (o0 + (o1 - o0) * f) * KX * 1e6]); next += step; } c += d; } else { out.push([line[0][1] * 111195, line[0][0] * KX * 1e6]); next = step; }
  }
  return out;
}
function near(a, b, r) {
  const g = new Map(); const k = (x) => `${Math.floor(x[0] / r)},${Math.floor(x[1] / r)}`; for (const q of b) { const c = k(q); if (!g.has(c)) g.set(c, []); g.get(c).push(q); }
  let n = 0;
  for (const q of a) {
    const i = Math.floor(q[0] / r); const j = Math.floor(q[1] / r); let hit = false;
    for (let di = -1; di <= 1 && !hit; di++) for (let dj = -1; dj <= 1 && !hit; dj++) for (const z of g.get(`${i + di},${j + dj}`) || []) if (Math.hypot(z[0] - q[0], z[1] - q[1]) < r) { hit = true; break; }
    if (hit) n++;
  }
  return n / a.length;
}
function same(a, b, r = 18) { return a.length < 5 || b.length < 5 ? 0 : Math.min(near(a, b, r), near(b, a, r)); }
// what every edge costs, three ways, each with the least a metre can cost (worked out the first time)
function costs(walk, dark, climbW, ebike) {
  const r = RT;
  const B = walk ? (dark ? r.walkDark : r.walkDay) : (dark ? r.dark : r.day);
  const mine = !walk && learning() ? learntCost(dark) : null;     // with what your rides have taught it on top
  const base = mine ? (e) => mine[e] + (climbW ? (r.up[e] / 100) * climbW : 0) : (e) => F16[B[e]] + (climbW ? (r.up[e] / 100) * climbW : 0);
  const extra = !walk && r.learnt ? r.learnt.turn : 0; const turn = extra ? [r.head.routeTurn[0] + extra, r.head.routeTurn[1] + extra, r.head.routeTurn[2]] : r.head.routeTurn; const eb = r.head.ebike; const can = walk ? r.walkDay : r.fast;     // can: Infinity where there's no going
  // the quickest and the shortest are facts, not taste: only the time it takes, or the metres. No likes, no habits, no roads marked bad
  const fast = (e) => (F16[can[e]] < Infinity ? F16[walk ? r.wt[e] : r.t[e]] - (ebike ? ((r.up[e] / 100) * eb[1]) / eb[0] : 0) : Infinity);
  const short = (e) => { if (!(F16[B[e]] < Infinity)) return Infinity; return r.len[r.shape[e]] * (!walk && (r.bits[e] & 7) === 4 ? 2 : 1); };     // (metres you'd have to push the bike count double)
  const key = `${walk}${dark}${climbW}`; base.floor = floorOf(mine ? `L${key}` : `b${key}`, base); fast.floor = floorOf(`f${walk}${!!ebike}`, fast); short.floor = floorOf(`s${key}`, short);
  const quickTurn = walk ? [0, 0, 0] : r.head.timeTurn; const all = { base, fast, short, turn, quickTurn };
  if (!r.marked || !r.marked.length) return all;
  const w = (f, g) => { g.floor = f.floor; return g; };     // marks only ever add, so the floors still hold
  return { ...all, base: w(base, (e) => withMark(e, base(e))), fast: w(fast, (e) => fast(e) + r.slow[e] / eb[0]) };     // (a slow zone does take longer)
}
// from one pulled point to the next: the best way, unless they're either end of one street and the best way goes well round it (a
// tunnel you'd sooner not ride, say). Putting a point at both ends of it means that street
function leg(a, b, cost, turn, into) {
  const r = RT; const p = search(a, b, cost, turn, null, into); let one = -1; for (let e = r.ptr[a]; e < r.ptr[a + 1]; e++) if (r.v[e] === b && cost(e) < Infinity && (one < 0 || r.len[r.shape[e]] < r.len[r.shape[one]])) one = e;
  if (one < 0 || (p.length === 1 && p[0] === one)) return p; return !p.length || p.reduce((s, e) => s + r.len[r.shape[e]], 0) > 1.4 * r.len[r.shape[one]] + 40 ? [one] : p;
}
// where along a way its pulled points are: { m, ll }
function pullsOn(p, mid) { const r = RT; const out = []; let m = 0; let i = 0; for (const e of p) { m += r.len[r.shape[e]]; if (i < mid.length && r.v[e] === mid[i]) { out.push({ m: Math.round(m), ll: [lon(mid[i]), lat(mid[i])] }); i++; } } return out; }
function plan1(a, b, o) {
  const r = RT; const walk = o.mode === 'walk'; const bit = walk ? 2 : 1; const sa = snap(a[0], a[1], bit); const sb = snap(b[0], b[1], bit);
  if (sa.node < 0 || sb.node < 0 || Math.max(sa.metres, sb.metres) > 600) return { error: `That is outside ${r.head.region || 'the area this map covers'}, where this map stops.` };
  // points the route's been pulled through: junctions on the way, not stops, so it's one route with its turns
  const mid = (o.through || []).map((x) => snap(x[0], x[1], bit)).filter((x) => x.node >= 0 && x.metres <= 600).map((x) => x.node).filter((n, i, l) => n !== (i ? l[i - 1] : sa.node)); if (mid.length && mid[mid.length - 1] === sb.node) mid.pop();
  if (sa.node === sb.node && !mid.length) return { error: 'Those two places are almost the same spot.' };
  const dark = o.light === 'dark' ? true : o.light === 'light' ? false : isDark(); const climbW = o.hills === 'avoid' ? (walk ? 5 : 10) : 0;
  const { base, fast, short, turn, quickTurn } = costs(walk, dark, climbW, o.bike === 'ebike' && !walk);
  const got = []; const took = (p) => describe(p, walk, o.bike === 'ebike', dark).secs; const long = (p) => p.reduce((s, e) => s + r.len[r.shape[e]], 0);
  const add = (p, name) => {
    if (!p.length) return;
    const s = steps(p); const q = samp(s.line);
    for (const g of got) {
      if (same(q, g.q) <= 0.8) continue;
      // nearly the same way only counts as the fastest or shortest if it's as good as
      if (name === 'Fastest' && took(g.p) > took(p) + 45) continue; if (name === 'Shortest' && long(g.p) > long(p) + 60) continue;
      if (name === 'Fastest' && g.name.startsWith('Best')) g.name += ', and fastest';
      else if (name === 'Shortest' && g.name !== 'Another way') g.name = g.name.includes(', and ') ? `${g.name.replace(', and ', ', ')} and shortest` : `${g.name}, and shortest`;
      else if (name === 'Shortest') g.name = 'Shortest';
      else if (name.startsWith('Best') && !g.name.startsWith('Best')) g.name += ', and best for you';
      return;
    }
    got.push({ p, name, q, s });
  };
  // the cheapest way through them all, leg by leg, each setting off the way the last one came in
  const way = (cost, t) => { const ns = [sa.node, ...mid, sb.node]; const out = []; for (let i = 1; i < ns.length; i++) { const p = leg(ns[i - 1], ns[i], cost, t, out.length ? out[out.length - 1] : -1); if (!p.length) return []; for (const e of p) out.push(e); } return out; };
  const main = mid.length ? { p: way(base, turn) } : searchBack(sa.node, sb.node, base, turn); if (!main.p.length) return { error: "Couldn't find a way between those two places." };
  if (o.one) {     // just the best way, for trying out places to change from riding to walking
    const s = steps(main.p); return { dark, mode: walk ? 'walk' : 'cycle', bike: walk ? null : o.bike || 'fixie', offline: true, options: [{ ...describe(main.p, walk, o.bike === 'ebike', dark), name: walk ? 'Best walk' : 'Best for you', match: 100, line: s.line, steps: s.steps, prof: profile(main.p) }] };
  }
  const quick = mid.length ? way(fast, quickTurn) : search(sa.node, sb.node, fast, quickTurn); if (!quick.length) return { error: "Couldn't find a way between those two places." };
  const tq = secsOf(quick, walk);
  // new streets, green ones or away from busy roads: lean towards them as far as the time allows (the minutes from the page, else a share longer)
  if (['new', 'parks', 'quiet'].includes(o.goal)) {
    const calm = o.goal === 'quiet';     // a quiet street isn't worth going round in circles for, so only the busy ones change much
    const good = calm ? notBusy : o.goal === 'new' ? (e) => !r.been[r.shape[e]] : dark ? (e) => (r.bits[e] & 8) && !(r.bits[e] & 16) : (e) => r.bits[e] & 8;
    const lim = o.mins != null ? tq + (o.mins * 60) / (o.bike === 'ebike' && !walk ? r.head.ebike[0] : 1) : tq * (1 + (o.extra || 25) / 100);
    let lo = 0; let hi = 0.97; let best = null; let most = null;
    for (let z = 0; z < 5; z++) {
      const m = z === 0 ? hi : (lo + hi) / 2; const lean = (e) => base(e) * (good(e) ? 1 - m * (calm ? 0.2 : 1) : 1 + m * (calm ? 12 : 5)); lean.floor = base.floor * (1 - m * (calm ? 0.2 : 1));
      // what's left at a lean of m is never less than in between what's left with no lean and with the most, in proportion
      const k = m / 0.97; if (z === 0 && !calm && !mid.length) most = searchBack(sa.node, sb.node, lean, turn, 1);
      const p = mid.length ? way(lean, turn) : most && z === 0 ? most.p : search(sa.node, sb.node, lean, turn, calm ? (e) => main.rest(e) * (1 - m * 0.2) : (e) => main.rest(e) * (1 - k) + most.rest(e) * k); if (!p.length) break; const t = secsOf(p, walk);
      if (t <= lim) { let sc = 0; for (const e of p) if (calm ? !good(e) : good(e)) sc += (calm ? -1 : 1) * r.len[r.shape[e]]; if (!best || sc > best[0]) best = [sc, p]; lo = m; if (z === 0) break; } else hi = m;
    }
    if (best) add(best[1], o.goal === 'new' ? 'Most new streets' : calm ? 'Quietest' : 'Most park');
  }
  add(main.p, walk ? 'Best walk' : 'Best for you');
  add(quick, 'Fastest');
  add(mid.length ? way(short, [1, 1, 1]) : search(sa.node, sb.node, short, [1, 1, 1]), 'Shortest');
  const tcost = (p) => { let c = 0; for (const e of p) c += base(e); for (let i = 1; i < p.length; i++) { const a = ((deg(r.bo[p[i]]) - deg(r.bi[p[i - 1]]) + 540) % 360) - 180; c += Math.abs(a) > 150 ? turn[2] : a > 50 ? turn[1] : a < -50 ? turn[0] : 0; } return c; };
  // another way or two: the streets already used cost a little more each time round
  const mul = r.mul; const touched = [];
  const other = (e) => base(e) * mul[e]; other.floor = base.floor;
  for (let k = 0; k < 4 && got.length < 5 && !mid.length; k++) {     // (you've said which way you want, if you've pulled it)
    for (const g of got) for (const e of g.p) { if (mul[e] === 1) touched.push(e); mul[e] *= 1.18; }
    let p = search(sa.node, sb.node, other, turn, main.rest); if (p.length) p = tidied(p, base, turn, tcost, Math.min(1500, Math.max(400, long(p) * 0.15)));
    if (p.length && secsOf(p, walk) <= Math.max(tq * 1.45, tq + 240)) add(p, 'Another way');
  }
  for (const e of touched) mul[e] = 1;
  const c0 = Math.min(...got.map((g) => tcost(g.p)));
  const options = got.map((g) => { const d = describe(g.p, walk, o.bike === 'ebike', dark); const { s } = g; return { ...d, name: g.name, match: Math.round((100 * c0) / tcost(g.p)), line: s.line, steps: s.steps, prof: profile(g.p), ...(mid.length ? { pulls: pullsOn(g.p, mid) } : {}) }; });
  return { dark, mode: walk ? 'walk' : 'cycle', bike: walk ? null : o.bike || 'fixie', options, offline: true };
}
// stops: each leg on its own, then joined option by option
function plan(o) {
  const via = o.via || []; const real = via.filter((_, i) => !(o.shape || [])[i]);
  if (o.by && o.bike === 'ebike' && o.mode !== 'walk') return planBy({ ...o, via: real.length ? real : undefined });
  const pts = [o.a, ...real, o.b]; const pulled = [[]]; via.forEach((x, i) => { if ((o.shape || [])[i]) pulled[pulled.length - 1].push(x); else pulled.push([]); });     // the points it's been pulled through, by leg
  if (pts.length === 2) return plan1(o.a, o.b, { ...o, through: pulled[0] });
  const legs = []; const where = (k, n) => (k === 0 ? 'the start' : k === n ? 'the end' : `stop ${k}`);
  for (let k = 0; k < pts.length - 1; k++) { const r = plan1(pts[k], pts[k + 1], { ...o, through: pulled[k] }); if (r.error) return { error: `From ${where(k, pts.length - 1)} to ${where(k + 1, pts.length - 1)}: ${r.error[0].toLowerCase()}${r.error.slice(1)}` }; legs.push(r); }
  const out = []; const seen = new Set();
  legs[0].options.forEach((op, j) => {
    const nth = legs[0].options.slice(0, j).filter((x) => x.name === op.name).length; const pick = [j];
    for (const r of legs.slice(1)) { const same = r.options.map((x, i) => [x, i]).filter(([x]) => x.name === op.name).map(([, i]) => i); pick.push(nth < same.length ? same[nth] : 0); }
    const key = pick.join(','); if (seen.has(key)) return; seen.add(key); out.push(join(pick.map((i, k) => legs[k].options[i])));
  });
  return { dark: legs[0].dark, mode: legs[0].mode, bike: legs[0].bike, options: out, offline: true };
}
function join(os) {
  const tot = os.reduce((s, x) => s + x.metres, 0) || 1; const o = {};
  for (const k of ['metres', 'secs', 'climb', 'push', 'against', 'new', 'slow', 'unlit', 'lights']) o[k] = os.reduce((s, x) => s + (x[k] || 0), 0);
  for (const k of ['lanes', 'quiet', 'busy', 'park', 'match']) o[k] = Math.round(os.reduce((s, x) => s + (x[k] || 0) * x.metres, 0) / tot);
  o.name = os[0].name; o.via = [...new Set(os.flatMap((x) => x.via))]; o.routes = []; o.line = []; o.steps = []; o.prof = []; o.stops = []; o.pulls = []; o.offline = true; let off = 0;
  os.forEach((x, k) => {
    const last = k === os.length - 1; const l0 = x.line[0]; const lp = o.line[o.line.length - 1];
    o.line.push(...(lp && l0[0] === lp[0] && l0[1] === lp[1] ? x.line.slice(1) : x.line));
    for (const s0 of x.steps) { const s = { ...s0, m: s0.m + off }; if (s.kind === 'arrive' && !last) { Object.assign(s, { kind: 'stop', stop: k, onto: `stop ${k + 1}`, text: `Stop ${k + 1}` }); delete s.then; o.stops.push({ m: s.m, ll: s.ll }); } o.steps.push(s); }
    o.pulls.push(...(x.pulls || []).map((q) => ({ ...q, m: q.m + off }))); o.prof.push(...x.prof.map(([m, h]) => [m + off, h])); off += x.metres;
  });
  return o;
}

/* ---------- follow a line drawn somewhere else (a GPX file): the few junctions to pull a route through so it goes the same way ---------- */
const FOLLOW = 30;      // metres off the line that still count as on it
const FOLLOWMAX = 100;  // points at most
function followLine(o) {
  const r = RT; const walk = o.mode === 'walk'; const bit = walk ? 2 : 1; const L0 = o.line; if (!L0 || L0.length < 2) return { error: "There's no route in that." };
  const at = [0]; for (let i = 1; i < L0.length; i++) at.push(at[i - 1] + Math.hypot((L0[i][1] - L0[i - 1][1]) * 111195, (L0[i][0] - L0[i - 1][0]) * KX * 1e6)); const all = at[at.length - 1]; if (all < 100) return { error: 'That route is too short.' };
  const Q = []; for (let m = 0, i = 1; m <= all; m += 25) { while (i < at.length - 1 && at[i] < m) i++; const f = (m - at[i - 1]) / Math.max(at[i] - at[i - 1], 1e-9); const lo = L0[i - 1][0] + (L0[i][0] - L0[i - 1][0]) * f; const la = L0[i - 1][1] + (L0[i][1] - L0[i - 1][1]) * f; const s = snap(la, lo, bit); Q.push({ la, lo, m, node: s.node, off: s.metres }); }
  for (let i = 1; i < L0.length - 1; i++) { const [lo, la] = L0[i]; const s = snap(la, lo, bit); if (s.metres < 1.5) Q.push({ la, lo, m: at[i], node: s.node, off: s.metres }); } Q.sort((x, y) => x.m - y.m);     // a line made here has the junctions themselves in it
  const out = Q.filter((q) => q.node < 0 || q.off > 400).length / Q.length; if (out > 0.03) return { error: out > 0.9 ? `That route isn't in ${r.head.region || 'this city'}.` : `${Math.round(out * 100) || 1}% of that route is outside ${r.head.region || 'this city'}, where this map stops.`, outside: out };
  const { base, turn } = costs(walk, isDark(), 0, o.bike === 'ebike' && !walk); const xy = (la, lo) => [la * 111195, lo * KX * 1e6];
  // how far a point is from a line, looking only at the bits near it
  const field = (line) => { const s = 60; const g = new Map(); const P = line.map(([lo, la]) => xy(la, lo)); for (let i = 1; i < P.length; i++) { const [a, b] = [P[i - 1], P[i]]; const n = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / 30)); for (let k = 0; k <= n; k++) { const c = `${Math.floor((a[0] + ((b[0] - a[0]) * k) / n) / s)},${Math.floor((a[1] + ((b[1] - a[1]) * k) / n) / s)}`; let l = g.get(c); if (!l) g.set(c, (l = new Set())); l.add(i); } }
    return ([x, y]) => { let best = 120; const ci = Math.floor(x / s); const cj = Math.floor(y / s); for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) for (const i of g.get(`${ci + di},${cj + dj}`) || []) { const [a, b] = [P[i - 1], P[i]]; const dx = b[0] - a[0]; const dy = b[1] - a[1]; const l = dx * dx + dy * dy; const t = l ? Math.max(0, Math.min(1, ((x - a[0]) * dx + (y - a[1]) * dy) / l)) : 0; const d = Math.hypot(a[0] + dx * t - x, a[1] + dy * t - y); if (d < best) best = d; } return best; }; };
  // is the best way from one point on it to another the line itself? { ok, into: the edge it gets there on }
  const goes = (i, j, into) => {
    if (Q[i].node === Q[j].node) return { ok: Q[j].m - Q[i].m < 150, into }; const p = leg(Q[i].node, Q[j].node, base, turn, into); if (!p.length) return { ok: false, into: -1 };
    const end = p[p.length - 1]; const line = steps(p).line; const f = field(line); for (let q = i; q <= j; q++) if (f(xy(Q[q].la, Q[q].lo)) > FOLLOW) return { ok: false, into: end };
    const g = field(Q.slice(i, j + 1).map((q) => [q.lo, q.la])); for (const x of samp(line, 25)) if (g(x) > FOLLOW * 1.5) return { ok: false, into: end };     // and the other way round: it may wander off and come back
    return { ok: true, into: end };
  };
  // along it from the start, each point as far on as the best way still follows it: so there are as few as can be
  const C = []; for (let q = 1; q < Q.length - 1; q++) if (Q[q].node >= 0 && Q[q].off <= 15 && Q[q].node !== (C.length ? Q[C[C.length - 1]].node : Q[0].node)) C.push(q); const Z = Q.length - 1; C.push(Z);
  const through = []; let bad = 0; let i = goes(0, Z, -1).ok ? Z : 0; let into = -1; let c = 0;
  while (i < Z) {
    if (through.length >= FOLLOWMAX) { bad += all - Q[i].m; break; }
    let good = -1; let best = null; let lo = c; let step = 8; let hi = C.length;
    while (lo < C.length) { const r = goes(i, C[lo], into); if (!r.ok) { hi = lo; break; } good = lo; best = r; lo += step; step *= 2; } let l = good + 1; if (good < 0) l = c;
    while (l < hi) { const m = (l + hi) >> 1; const r = goes(i, C[m], into); if (r.ok) { good = m; best = r; l = m + 1; } else hi = m; }
    for (let q = c; good < 0 && q < C.length && Q[C[q]].m - Q[i].m < 4000; q++) { const r = goes(i, C[q], into); if (r.ok) { good = q; best = r; } }     // the next few may be on streets that only cross it (over a tunnel, under a bridge): the first past them that's on the way
    if (good < 0) { good = c; best = goes(i, C[c], into); bad += Q[C[c]].m - Q[i].m; }     // no street there: on to the next place there is one
    const k = C[good]; if (k === Z) break; through.push([k, lat(Q[k].node), lon(Q[k].node)]); i = k; into = best.into; c = good + 1;
  }
  return { a: [Q[0].la, Q[0].lo], b: [Q[Q.length - 1].la, Q[Q.length - 1].lo], through: through.map((x) => [x[1], x[2]]), at: through.map((x) => Q[x[0]].m), on: 1 - bad / all, metres: Math.round(all) };
}

/* ---------- ride a hire e-bike, then walk as much of the way as still gets you there on time ---------- */
const PARK = 120;      // seconds to leave the bike and end the hire
const EARLY = 180;     // aim to be there this much before the time you gave
const NOBAYS = 500;    // metres: with no bay this near, it's somewhere without bay data, and you can park anywhere
// how long it takes to every junction from one (or to it, backwards), in seconds, no further than `max`
function spread(src, time, max, back) {
  const { ptr, v, from, inPtr, inE, N } = RT; const T = new Float64Array(N).fill(Infinity); HEAP.n = 0; T[src] = 0; hpush(0, src);
  while (HEAP.n) {
    const f = HEAP.f[0]; const x = hpop(); if (f > T[x]) continue; if (f > max) break;
    const a = back ? inPtr[x] : ptr[x]; const b = back ? inPtr[x + 1] : ptr[x + 1];
    for (let q = a; q < b; q++) { const e = back ? inE[q] : q; const c = f + time(e); const y = back ? from[e] : v[e]; if (c < T[y]) { T[y] = c; hpush(c, y); } }
  }
  return T;
}
function planBy(o) {
  const r = RT; const pts = [o.a, ...(o.via || []), o.b]; const one = (a, b, walk) => plan1(a, b, { ...o, by: undefined, via: undefined, goal: 'usual', mode: walk ? 'walk' : 'cycle', bike: walk ? undefined : 'ebike', one: true });
  // any stops come first, on the bike: the walk is out of the last leg
  const first = []; for (let k = 0; k < pts.length - 2; k++) { const x = one(pts[k], pts[k + 1]); if (x.error) return x; first.push(x.options[0]); }
  const a = pts[pts.length - 2]; const b = o.b; const left = o.by - EARLY - first.reduce((s, x) => s + x.secs, 0);
  const all = one(a, b); if (all.error) return all; const ride = all.options[0]; const foot = one(a, b, true); const walk = foot.error ? null : foot.options[0];
  const done = (legs, name, change) => {
    const x = legs.length > 1 ? join(legs) : { ...legs[0] }; x.name = name; if (!change) return x;
    x.secs += PARK; const m = legs.slice(0, -1).reduce((s, q) => s + q.metres, 0); const rs = legs.slice(0, -1).reduce((s, q) => s + q.secs, 0);
    x.change = { ...change, m, ride: rs, walk: legs[legs.length - 1].secs, park: PARK, ll: x.stops[x.stops.length - 1].ll };
    const s = x.steps.filter((q) => q.kind === 'stop').pop(); Object.assign(s, { change: true, onto: 'Leave the bike, then walk', text: 'Leave the bike here, then walk' }); return x;
  };
  const say = (options, by) => ({ dark: all.dark, mode: 'cycle', bike: 'ebike', options, by, offline: true });
  const rideAll = done([...first, ride], 'Ride all the way');
  if (walk && walk.secs + (first.length ? PARK : 0) <= left) {     // time to walk it all (from the last stop, if there is one)
    const w = done([...first, walk], first.length ? 'Ride, then walk' : 'Walk all the way', first.length ? { bay: false } : null); if (!first.length) w.onfoot = true;
    return say([w, rideAll], { ok: true });
  }
  if (!walk || ride.secs > left) return say([rideAll], { ok: ride.secs <= left, late: Math.max(0, Math.round(ride.secs - left - EARLY)) });
  const A = snap(a[0], a[1], 1).node; const Z = snap(b[0], b[1], 2).node; const eb = r.head.ebike;
  const tr = spread(A, (e) => { const t = F16[r.t[e]]; return t < Infinity ? Math.max(0, t * eb[0] - (r.up[e] / 100) * eb[1]) + (r.slow ? r.slow[e] : 0) : Infinity; }, left * 1.5); const wt = spread(Z, (e) => (F16[r.walkDay[e]] < Infinity ? F16[r.wt[e]] : Infinity), left * 1.5, true);
  const nb = snap(b[0], b[1], 1).node; const na = snap(a[0], a[1], 2).node; const kr = tr[nb] < Infinity && tr[nb] > 0 ? Math.max(0.7, Math.min(1.8, ride.secs / tr[nb])) : 1.2; const kw = wt[na] < Infinity && wt[na] > 0 ? Math.max(0.9, Math.min(1.5, walk.secs / wt[na])) : 1.1;
  const flat = (p, q) => Math.hypot((p[0] - q[0]) * 111195, (p[1] - q[1]) * 111195 * Math.cos(p[0] * D2R)); const direct = flat(a, b);
  const onWay = (p) => flat(a, p) + flat(p, b) <= direct * 1.2 + 200;     // not off to one side just to walk further
  const pool = (list, bay) => list.filter(onWay).map((p) => { const x = snap(p[0], p[1], 1); const y = snap(p[0], p[1], 2); return x.node < 0 || y.node < 0 || x.metres > 90 || y.metres > 90 ? null : { p, bay, ride: tr[x.node] * kr, walk: wt[y.node] * kw }; }).filter((x) => x && x.ride < Infinity && x.walk < Infinity);
  // the longest walk that fits. The quick sums choose where to try; the real plan has the last word
  const pick = (list) => {
    list.sort((x, y) => y.walk - x.walk); let lim = left; let best = null; const tried = new Set();
    for (let k = 0; k < 6; k++) {
      const c = list.find((x) => !tried.has(x) && x.ride < ride.secs * 0.93 && x.ride + PARK + x.walk <= lim); if (!c) break; tried.add(c);
      const x = one(a, c.p); const y = one(c.p, b, true); if (x.error || y.error || x.options[0].secs > ride.secs * 0.95) continue; const t = x.options[0].secs + PARK + y.options[0].secs; const over = t - left;
      if (over <= 0) { if (!best || y.options[0].secs > best.legs[1].secs) best = { legs: [x.options[0], y.options[0]], bay: c.bay }; if (over > -120) break; lim += -over * 0.7; } else lim -= over * 1.1;
    }
    return best && best.legs[1].secs >= 240 ? best : null;
  };
  // the bays we know of; and where none is known for a way around, nobody's told us about bays there, so anywhere on the streets
  const bays = (o.bays || []).map(([x, y, sure]) => ({ p: [y, x], sure: sure !== 0 })); const sure = bays.filter((q) => q.sure); const told = (p) => sure.some((q) => Math.abs(q.p[0] - p[0]) < 0.0046 && flat(q.p, p) < NOBAYS);
  const cells = new Set(); const spots = []; for (let i = 0; i < r.N; i++) { if ((r.flag[i] & 3) !== 3 || !(tr[i] < Infinity) || !(wt[i] < Infinity)) continue; const c = `${Math.floor(r.lat[i] / 1100)},${Math.floor(r.lon[i] / 1700)}`; if (cells.has(c)) continue; cells.add(c); const p = [lat(i), lon(i)]; if (onWay(p) && !told(p)) spots.push(p); }
  const got = pick([...pool(bays.map((q) => q.p), true), ...pool(spots, false)]); const out = got ? [done([...first, ...got.legs], 'Ride, then walk', { bay: got.bay })] : [];
  out.push(rideAll); return say(out, { ok: true });
}

/* ---------- your marks: roads and junctions to keep away from, and where hire e-bikes go slow ---------- */
const BAD = 1.5;         // seconds a metre on top for a road marked bad: a couple of minutes' way round for 400 m of it. Not on the fastest or shortest way (see costs). By the metre, so a road you ride a lot isn't let off
const CROSS = 120;        // seconds it feels like to go through a junction marked bad
const SLOW = 13;         // km/h in a slow zone whose speed isn't known (8 mph), until you've ridden one and it's been measured
const withMark = (e, c) => c + RT.pen[e] + RT.slow[e] * 2.5;     // slow is worse than the clock says
const segD = (la, lo, a, b, kx) => { const ax = (a[0] - lo) * kx; const ay = (a[1] - la) * 111195; const bx = (b[0] - lo) * kx; const by = (b[1] - la) * 111195; const dx = bx - ax; const dy = by - ay; const L = dx * dx + dy * dy; const t = L ? Math.max(0, Math.min(1, -(ax * dx + ay * dy) / L)) : 0; return Math.hypot(ax + dx * t, ay + dy * t); };
const lineD = (la, lo, l, kx) => { let d = Infinity; for (let i = 1; i < l.length; i++) d = Math.min(d, segD(la, lo, l[i - 1], l[i], kx)); return d; };
function cellsNear(box, add) { const S = new Set(); const la0 = Math.floor((box[1] * 111195) / 100) - add; const la1 = Math.floor((box[3] * 111195) / 100) + add; const k = 111195 * Math.cos(RT.head.lat0 * D2R); const lo0 = Math.floor((box[0] * k) / 100) - add; const lo1 = Math.floor((box[2] * k) / 100) + add; for (let i = la0; i <= la1; i++) for (let j = lo0; j <= lo1; j++) for (const s of RT.tg.get(i * 100003 + j) || []) S.add(s); return S; }
const boxOfLine = (l) => { const b = [180, 90, -180, -90]; for (const [x, y] of l) { b[0] = Math.min(b[0], x); b[1] = Math.min(b[1], y); b[2] = Math.max(b[2], x); b[3] = Math.max(b[3], y); } return b; };
// a quarter, half and three quarters of the way along a street, on the street itself however much it bends
function along(k, kx) {
  const p = shapePts(k); const c = [0]; for (let i = 1; i < p.length; i++) c.push(c[i - 1] + Math.hypot((p[i][1] - p[i - 1][1]) * 111195, (p[i][0] - p[i - 1][0]) * kx)); const all = c[c.length - 1];
  return [0.25, 0.5, 0.75].map((f) => { let i = 1; while (i < p.length - 1 && c[i] < f * all) i++; const g = Math.min(1, Math.max(0, (f * all - c[i - 1]) / Math.max(c[i] - c[i - 1], 1e-9))); return [p[i - 1][0] + (p[i][0] - p[i - 1][0]) * g, p[i - 1][1] + (p[i][1] - p[i - 1][1]) * g]; });
}
// the streets along a line: `need` of those three points within `tol` metres of it
function streetsOn(l, tol, need) { testPoints(); const kx = 111195 * Math.cos(l[0][1] * D2R); const out = []; for (const k of cellsNear(boxOfLine(l), 1)) { let n = 0; for (const [x, y] of along(k, kx)) if (lineD(y, x, l, kx) <= tol) n++; if (n >= need) out.push(k); } return out; }
function streetsIn(ring) { const tp = testPoints(); const out = []; for (const k of cellsNear(boxOfLine(ring), 0)) { const y = tp[k * 6 + 2]; const x = tp[k * 6 + 3]; let on = false; for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) if ((ring[i][1] > y) !== (ring[j][1] > y) && x < ((ring[j][0] - ring[i][0]) * (y - ring[i][1])) / (ring[j][1] - ring[i][1]) + ring[i][0]) on = !on; if (on) out.push(k); } return out; }
const BUSY = new Set(['trunk', 'primary', 'secondary', 'tertiary']);     // the main roads round and through a park aren't part of its slow zone
// set out what the marks that came with a request do to each street. Only what the last request touched is put back
function edgesOf() { const r = RT; if (!r.of) { r.of = new Int32Array(r.head.shapes * 2).fill(-1); for (let e = 0; e < r.E; e++) { const k = r.shape[e] * 2; r.of[r.of[k] < 0 ? k : k + 1] = e; } } }     // the edges of each street, one each way
function useMarks(o) {
  const r = RT; if (!r.pen) { r.pen = new Float32Array(r.E); r.slow = new Float32Array(r.E); r.marked = []; }
  for (const e of r.marked) { r.pen[e] = 0; r.slow[e] = 0; } r.marked = []; const M = o.marks || []; if (!M.length) return;
  edgesOf();
  const each = (ks, f) => { for (const k of ks) for (const e of [r.of[k * 2], r.of[k * 2 + 1]]) if (e >= 0) { f(e); r.marked.push(e); } };
  for (const m of M) if (m.k === 'road') for (const l of m.lines || []) if (l.length > 1) each(streetsOn(l, 5, 3), (e) => { r.pen[e] = r.len[r.shape[e]] * BAD; });
  for (const m of M) if (m.k === 'junction') {
    const kx = 111195 * Math.cos(m.ll[1] * D2R); const here = (i) => Math.hypot((lat(i) - m.ll[1]) * 111195, (lon(i) - m.ll[0]) * kx) <= 22;
    for (const i of nodesNear(m.ll[1], m.ll[0])) if (here(i)) for (let q = r.inPtr[i]; q < r.inPtr[i + 1]; q++) { const e = r.inE[q]; if (!here(edgeU(e))) { r.pen[e] += CROSS; r.marked.push(e); } }     // charged on the way in
  }
  if (o.bike !== 'ebike' || o.mode === 'walk') return; const eb = r.head.ebike;
  const slow = (v, all) => (e) => { if (!all && BUSY.has(r.head.cls[r.cls[r.shape[e]]])) return; const t = F16[r.t[e]]; if (t < Infinity) r.slow[e] = Math.max(0, r.len[r.shape[e]] / (v / 3.6) - Math.max(0, t * eb[0] - (r.up[e] / 100) * eb[1])); };
  for (const m of M) if (m.k === 'zone' && m.ring.length > 2) each(streetsIn(m.ring), slow(m.v || SLOW));
  for (const m of M) if (m.k === 'fast' || m.k === 'slow') for (const l of m.lines || []) if (l.length > 1) each(streetsOn(l, m.tol || 5, m.tol ? 2 : 3), m.k === 'fast' ? (e) => { r.slow[e] = 0; } : slow(m.v || SLOW, true));     // what you've ridden beats the list, the newest last
}
// streets are found by their middles, so a long one can be under your finger with its middle well away
function cellsHere(lo, la) { testPoints(); return cellsNear([lo, la, lo, la], 8); }
function* nodesNear(la, lo, bit) { const ci = Math.floor((la * 1e6) / 4000); const cj = Math.floor((lo * 1e6) / 6000); for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const n of RT.grid.get(`${ci + i},${cj + j}`) || []) if (!bit || RT.flag[n] & bit) yield n; }
// the street at a spot, for marking: its name, the stretch around there (about 200 m each way, while it keeps the name) and the nearest junction
function streetAt(la, lo) {
  const r = RT; const kx = 111195 * Math.cos(la * D2R); const side = new Set(['footway', 'pedestrian', 'path', 'steps', 'service']); const minor = (k) => !r.head.names[r.name[k]] && side.has(r.head.cls[r.cls[k]]);
  let best = -1; let bd = 45; for (const k of cellsHere(lo, la)) { const d = lineD(la, lo, shapePts(k), kx) + (minor(k) ? 8 : 0); if (d < bd) { bd = d; best = k; } }
  if (best < 0) return { error: 'No road there' };
  edgesOf();
  // the same road: its other carriageway too, but not the bike track or the pavement beside it
  const sort = (k) => { const c = r.head.cls[r.cls[k]]; return c === 'cycleway' ? 1 : side.has(c) && c !== 'service' ? 2 : 0; }; const same = (k) => r.name[k] === r.name[best] && (r.name[k] && r.head.names[r.name[k]] ? sort(k) === sort(best) : r.cls[k] === r.cls[best]); const e0 = r.of[best * 2]; const got = new Map([[best, 0]]);
  // out both ways from the tap, in order of how far
  const p0 = shapePts(best); const c = [0]; for (let i = 1; i < p0.length; i++) c.push(c[i - 1] + Math.hypot((p0[i][1] - p0[i - 1][1]) * 111195, (p0[i][0] - p0[i - 1][0]) * kx)); let at = 0; { let d = Infinity; for (let i = 0; i < p0.length; i++) { const q = Math.hypot((p0[i][1] - la) * 111195, (p0[i][0] - lo) * kx); if (q < d) { d = q; at = c[i]; } } }
  const s = r.snode[best]; const t = edgeU(e0) === s ? r.v[e0] : edgeU(e0); const q = [[at, s], [c[c.length - 1] - at, t]]; const seen = new Set();
  while (q.length) {
    q.sort((x, y) => x[0] - y[0]); const [d, n] = q.shift(); if (seen.has(n) || d > 200) continue; seen.add(n);
    for (const [k, y] of [...function* () { for (let e = r.ptr[n]; e < r.ptr[n + 1]; e++) yield [r.shape[e], r.v[e]]; for (let i = r.inPtr[n]; i < r.inPtr[n + 1]; i++) yield [r.shape[r.inE[i]], edgeU(r.inE[i])]; }()]) if (!got.has(k) && same(k)) { got.set(k, d); q.push([d + r.len[k], y]); }
  }
  // the nearest place where three or more proper streets meet
  let jn = -1; let jd = 45;
  const meets = (n) => { const m = new Set(); for (let e = r.ptr[n]; e < r.ptr[n + 1]; e++) if (!minor(r.shape[e])) m.add(r.shape[e]); for (let i = r.inPtr[n]; i < r.inPtr[n + 1]; i++) if (!minor(r.shape[r.inE[i]])) m.add(r.shape[r.inE[i]]); return m; };
  for (const n of nodesNear(la, lo)) { const d = Math.hypot((lat(n) - la) * 111195, (lon(n) - lo) * kx); if (d < jd && meets(n).size >= 3) { jd = d; jn = n; } }
  const names = jn < 0 ? [] : [...new Set([...meets(jn)].map((k) => r.head.names[r.name[k]]).filter(Boolean))]; const ks = [...got.keys()];
  const lines = ks.map(shapePts); const w = boxOfLine(lines.flat());
  return { name: what(e0), metres: Math.round(Math.hypot((w[2] - w[0]) * kx, (w[3] - w[1]) * 111195)), lines, junction: jn < 0 ? null : { ll: [lon(jn), lat(jn)], metres: Math.round(jd), name: names.length > 1 ? `${names[0]} and ${names[1]}` : names[0] || 'Junction' } };
}

/* ---------- learning from your rides ----------
   Two things come of each ride, against the way that would have been said for the same trip: the streets you took get a bit
   cheaper and the ones you passed over a bit dearer; and kinds of road you use more than expected get a touch cheaper
   everywhere, so it carries over to places you haven't been. Which rides count is up to the page (web/learn.js): one where you
   asked for the fastest says nothing about what you like. Tried out by replaying 229 real rides: guessing the next one from
   those before it went from 46% of the way to 54%, and from 35% to 50% starting with somebody else's settings. */
const HABIT = 0.9;      // how far streets can shift: down to about 0.4 of the cost, up to about 2.5 times
const SURE = 4;         // rides' worth of doubt: one ride moves a street a little, a habit moves it a lot
const RATE = 0.03;      // how fast kinds of road shift. Quicker is better for a stranger, worse once the settings fit
const FEATS = ['main', 'mainLane', 'medium', 'quiet', 'path', 'lane', 'park', 'hill'];      // lane: a bike lane, track or signed route; the last is climbing, not a kind of road
const LEAST = -0.4; const MOST = 1.2;      // how far a kind of road can shift, as a share of its time
const KIND_OF = { trunk: 1, primary: 1, secondary: 1, tertiary: 2, residential: 3, unclassified: 3, living_street: 3, service: 5, path: 4, footway: 4, pedestrian: 4, track: 4, bridleway: 4 };
const newLearnt = () => ({ y: new Map(), n: new Map(), d: new Float64Array(FEATS.length), turn: 0, ver: 0 });
// a street is known by where its middle is, not its number, so what's learnt outlives new map data
const midKey = (k) => { const r = RT; if (!r.mk) { testPoints(); r.mk = new Float64Array(r.head.shapes); for (let s = 0; s < r.head.shapes; s++) r.mk[s] = Math.round(r.tp[s * 6 + 2] * 1e5) * 4e7 + Math.round((r.tp[s * 6 + 3] + 180) * 1e5); } return r.mk[k]; };
// seconds of each kind of road in an edge
function feats(e, t, f) { const r = RT; const c = KIND_OF[r.head.cls[r.cls[r.shape[e]]]] || 0; const lane = (r.bits[e] & 7) === 0; if (c === 1) f(lane ? 1 : 0, t); else if (c === 2) f(2, t); else if (c === 3) f(3, t); else if (c === 4) f(4, t); if (lane) f(5, t); if (r.bits[e] & 8) f(6, t); f(7, (r.up[e] / 100) * 2.5); }
// what each edge costs with what's been learnt on top, worked out once after each change
function learntCost(dark) {
  const r = RT; const l = r.learnt; const key = dark ? 'costDark' : 'costDay'; if (l[key]) return l[key];
  const B = dark ? r.dark : r.day; const out = new Float32Array(r.E); const f = new Float32Array(r.head.shapes).fill(1); const any = l.d.some((x) => x);
  if (l.y.size || l.n.size) for (let k = 0; k < r.head.shapes; k++) { const m = midKey(k); const y = l.y.get(m) || 0; const n = l.n.get(m) || 0; if (y || n) f[k] = Math.exp((-HABIT * (y - n)) / (y + n + SURE)); }
  for (let e = 0; e < r.E; e++) {
    let c = F16[B[e]]; if (!(c < Infinity)) { out[e] = Infinity; continue; } const t = F16[r.t[e]];
    if (any) { let x = 0; feats(e, t, (i, v) => { x += l.d[i] * v; }); c = Math.max(c + Math.min(x, 3 * t), t * 0.3); }
    const h = f[r.shape[e]]; out[e] = c * (h < 1 && (r.bits[e] & 7) === 2 ? h ** 0.7 : h);      // habit counts for less on a busy road with no lane
  }
  return (l[key] = out);
}
const learning = () => !!(RT.learnt && (RT.learnt.y.size || RT.learnt.n.size || RT.learnt.d.some((x) => x)));
function learntChanged() { const l = RT.learnt; l.ver++; l.costDay = l.costDark = null; for (const k of Object.keys(RT.low)) if (k[0] === 'L') delete RT.low[k]; learntSoon(); }
// what every street costs now is worked out in a quiet moment, so the next plan doesn't have to wait for it
let soonT = 0; function learntSoon() { clearTimeout(soonT); soonT = setTimeout(() => { if (RT && learning()) { useMarks({}); costs(false, isDark(), 0); } }, 250); }
// a recorded track as the streets it went along, in order: from junction to junction beside it, by the way that stays closest
function follow(track) {
  const r = RT; testPoints(); const pts = []; const near10 = 10 / 111195;
  for (let i = 0; i + 1 < track.length; i += 2) { const q = [track[i + 1] / 1e6, track[i] / 1e6]; const p = pts[pts.length - 1]; if (p) { const n = Math.min(400, Math.floor(Math.hypot(q[1] - p[1], (q[0] - p[0]) * Math.cos(q[1] * D2R)) / near10)); for (let k = 1; k < n; k++) pts.push([p[0] + ((q[0] - p[0]) * k) / n, p[1] + ((q[1] - p[1]) * k) / n]); } pts.push(q); }      // a point every 10 m or so, whatever it came with
  if (pts.length < 12) return null;
  const kx = 111195 * Math.cos(pts[0][1] * D2R); const cum = [0]; for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot((pts[i][1] - pts[i - 1][1]) * 111195, (pts[i][0] - pts[i - 1][0]) * kx)); const all = cum[cum.length - 1]; if (all < 150) return null;
  // the track in cells 40 m across, to find quickly how far a point is from it
  const cell = new Map(); const ck = (x, y) => Math.floor(x / 40) * 1e6 + Math.floor(y / 40); pts.forEach(([o, a], i) => { const c = ck(o * kx, a * 111195); let l = cell.get(c); if (!l) cell.set(c, (l = [])); l.push(i); });
  const off = (o, a) => { let d = 60; const X = o * kx; const Y = a * 111195; for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const p of cell.get(ck(X + i * 40, Y + j * 40)) || []) d = Math.min(d, Math.hypot(pts[p][0] * kx - X, pts[p][1] * 111195 - Y)); return d; };
  const memo = new Map(); const side = (e) => { const k = r.shape[e]; let v = memo.get(k); if (v === undefined) { const q = along(k, kx); v = (off(q[0][0], q[0][1]) + off(q[1][0], q[1][1]) + off(q[2][0], q[2][1])) / 3; memo.set(k, v); } return v; };
  const cost = (e) => { const d = side(e); return Math.max(r.len[r.shape[e]], 0.1) * (d > 45 ? 30 : 1 + (d / 6) ** 2) + ((r.bits[e] & 7) >= 4 ? 5 : 0); }; cost.floor = 1; const turn = [3, 3, 60];
  // junctions close beside the track, one every so often. One can land just off it (the far side of a big road), which shows as
  // too long a way: then again with them somewhere else
  let best = null; for (const gap of [350, 520, 230, 900]) { const q = between(gap); if (q && (!best || Math.abs(q.long - 1) < Math.abs(best.long - 1))) best = q; if (best && Math.abs(best.long - 1) < 0.06) break; }
  return best && best.p;
  function between(gap) {
  const at = []; const stops = Math.max(2, Math.round(all / gap) + 1);
  for (let k = 0; k < stops; k++) {
    const m = (all * k) / (stops - 1); let best = -1; let bd = 40; let i0 = cum.findIndex((c) => c >= m); if (i0 < 0) i0 = pts.length - 1;
    for (let i = i0; i >= 0 && m - cum[i] <= 80; i -= 1) for (const n of nodesNear(pts[i][1], pts[i][0], 1)) { const d = Math.hypot((lat(n) - pts[i][1]) * 111195, (lon(n) - pts[i][0]) * kx) + Math.abs(cum[i] - m) * 0.05; if (d < bd) { bd = d; best = n; } }
    for (let i = i0 + 1; i < pts.length && cum[i] - m <= 80; i += 1) for (const n of nodesNear(pts[i][1], pts[i][0], 1)) { const d = Math.hypot((lat(n) - pts[i][1]) * 111195, (lon(n) - pts[i][0]) * kx) + Math.abs(cum[i] - m) * 0.05; if (d < bd) { bd = d; best = n; } }
    if (best >= 0 && best !== at[at.length - 1]) at.push(best);
  }
  if (at.length < 2) return null; const p = []; for (let k = 0; k + 1 < at.length; k++) { const q = search(at[k], at[k + 1], cost, turn); if (!q.length) return null; p.push(...q); }
  trimDarts(p);
  // believed only if nearly all of it is beside the track, and it's about as long
  let near = 0; let len = 0; for (const e of p) { const l = r.len[r.shape[e]]; len += l; if (side(e) < 25) near += l; } return near / Math.max(len, 1) > 0.85 && len / all > 0.8 && len / all < 1.25 ? { p, long: len / all } : null;
  }
}
// out along a street and straight back, under 120 m: only to touch a junction the ride didn't go to
function trimDarts(p) {
  const r = RT; for (let i = 0; i + 1 < p.length; i++) {
    let k = 0; let l = 0; while (i - k >= 0 && i + 1 + k < p.length && r.shape[p[i - k]] === r.shape[p[i + 1 + k]] && p[i - k] !== p[i + 1 + k] && l + r.len[r.shape[p[i - k]]] <= 120) { l += r.len[r.shape[p[i - k]]]; k++; }
    if (k) { p.splice(i + 1 - k, 2 * k); i = Math.max(-1, i - k - 1); }
  }
}
const lineOfPath = (p) => steps(p).line;
// one ride: { track, mode (cycle, ebike or walk), dark, w (how much it counts), taste (false: only how fast it was), direct (only if it went somewhere) }
function learnFrom(o) {
  const r = RT; if (!r.learnt) r.learnt = newLearnt(); const l = r.learnt; const p = follow(o.track); if (!p) return { error: 'not matched' }; if (p.reduce((s, e) => s + r.len[r.shape[e]], 0) < 400) return { error: 'too short' };
  const own = r.speed; r.speed = null; const walk = o.mode === 'walk'; const d = describe(p, walk, o.mode === 'ebike', false); r.speed = own; const h = hourNow(); const b = r.head.bands.findIndex(([lo, hi]) => lo <= h && h < hi); const out = { secs: Math.round(d.secs / (b >= 0 && !walk ? r.head.tod[b] : 1)), metres: d.metres };      // what the plan gives for the streets you took, at any time of day
  if (o.taste === false || walk) return out;
  const { base, turn } = costs(false, !!o.dark, 0); const said = search(edgeU(p[0]), r.v[p[p.length - 1]], base, turn); if (!said.length) return out;
  const L = lineOfPath(p); const S = lineOfPath(said); const kx = 111195 * Math.cos(L[0][1] * D2R); const len = (q) => q.reduce((s, e) => s + r.len[r.shape[e]], 0);
  out.said = Math.round(len(said)); if (o.direct && out.metres > out.said * 1.6) return { ...out, round: true };      // a ride round the houses isn't a choice of way
  const mine = new Set(p.map((e) => r.shape[e])); const a = samp(L, 8); const g = new Set(a.map((q) => `${Math.floor(q[0] / 22)},${Math.floor(q[1] / 22)}`));
  const close = (k) => { const m = along(k, kx)[1]; const y = m[1] * 111195; const z = m[0] * KX * 1e6; const i = Math.floor(y / 22); const j = Math.floor(z / 22); let near = false; for (let u = -1; u <= 1 && !near; u++) for (let v = -1; v <= 1; v++) if (g.has(`${i + u},${j + v}`)) { near = true; break; } return near && lineD(m[1], m[0], L, kx) <= 22; };
  const passed = new Set(said.map((e) => r.shape[e]).filter((k) => !mine.has(k) && !close(k)));
  const w = o.w || 1; const ys = [...mine].map(midKey); const ns = [...passed].map(midKey); for (const k of ys) l.y.set(k, (l.y.get(k) || 0) + w); for (const k of ns) l.n.set(k, (l.n.get(k) || 0) + w);
  const sum = (q) => { const f = new Float64Array(FEATS.length); for (const e of q) feats(e, F16[r.t[e]], (i, v) => { f[i] += v; }); return f; }; const A = sum(p); const Z = sum(said); const T = Math.max(60, secsOf(p, false)); const was = [...l.d];
  for (let i = 0; i < FEATS.length; i++) l.d[i] = Math.max(LEAST, Math.min(MOST, l.d[i] - RATE * w * Math.max(-0.5, Math.min(0.5, (A[i] - Z[i]) / T)))); learntChanged();
  // the longest stretch of each that the other missed, by name, to say what was learnt
  const top = (q, not) => { const m = new Map(); for (const e of q) { const k = r.shape[e]; const n = r.head.names[r.name[k]]; if (n && not(k)) m.set(n, (m.get(n) || 0) + r.len[k]); } return [...m].sort((x, y) => y[1] - x[1]).filter((x) => x[1] > 120).map((x) => x[0])[0] || ''; };
  const both = new Set(said.map((e) => r.shape[e])); const apart = [...passed].reduce((s, k) => s + r.len[k], 0) / Math.max(out.said, 1);
  return { ...out, apart: +apart.toFixed(2), took: top(p, (k) => !both.has(k)), notTook: top(said, (k) => passed.has(k)), undo: { ys, ns, d: [...l.d].map((x, i) => x - was[i]), w } };
}
function unlearn(u) { const l = RT.learnt; if (!l) return false; for (const [m, ks] of [[l.y, u.ys], [l.n, u.ns]]) for (const k of ks) { const v = (m.get(k) || 0) - u.w; if (v > 1e-6) m.set(k, v); else m.delete(k); } u.d.forEach((x, i) => { l.d[i] -= x; }); learntChanged(); return true; }
// how a ride was rated: the streets it was about, and a nudge to the taste behind the reason
function rate(o) {
  const r = RT; if (!r.learnt) r.learnt = newLearnt(); const l = r.learnt; const why = new Set(o.why || []); const bump = (i, v) => { l.d[i] = Math.max(LEAST, Math.min(MOST, l.d[i] + v)); };
  if (why.has('busy')) { bump(0, 0.06); bump(2, 0.03); } if (why.has('hills')) bump(7, 0.12); if (why.has('turns')) l.turn = Math.min(12, l.turn + 1.5);
  if (o.track && (o.verdict === 'great' || o.verdict === 'not')) {
    const p = follow(o.track); if (p) for (const k of new Set(p.map((e) => r.shape[e]))) {
      if (o.verdict === 'great') { l.y.set(midKey(k), (l.y.get(midKey(k)) || 0) + 1); continue; } edgesOf(); const e = r.of[k * 2]; const x = r.bits[e];
      const about = !why.size || (why.has('busy') && (x & 7) === 2) || (why.has('dark') && x & 16) || (why.has('hills') && r.up[e] / 100 > 0.03 * Math.max(r.len[k], 1)); if (about) l.n.set(midKey(k), (l.n.get(midKey(k)) || 0) + (why.size ? 1.5 : 0.6));
    }
  }
  learntChanged(); return true;
}
// to keep: each street as its key and its count, both short
const learntOut = () => { const l = RT.learnt || newLearnt(); const pack = (m) => [...m].map(([k, v]) => `${k.toString(36)}:${+v.toFixed(2)}`).join(','); return { y: pack(l.y), n: pack(l.n), d: [...l.d].map((x) => +x.toFixed(4)), turn: l.turn }; };
function learntIn(x) { const l = newLearnt(); const pairs = (m, a) => { for (const x of (a || '').split(',')) { const [k, v] = x.split(':'); const q = parseInt(k, 36); if (q && +v > 0) m.set(q, +v); } }; if (x) { pairs(l.y, x.y); pairs(l.n, x.n); (x.d || []).forEach((v, i) => { if (i < FEATS.length && Number.isFinite(v)) l.d[i] = v; }); l.turn = x.turn || 0; } RT.learnt = l; learntChanged(); return { streets: l.y.size }; }

/* ---------- search ---------- */
const ABBR = { rd: 'road', st: 'street', ave: 'avenue', av: 'avenue', ln: 'lane', gdns: 'gardens', gdn: 'gardens', pl: 'place', sq: 'square', cres: 'crescent', ct: 'court', dr: 'drive', gr: 'grove', gro: 'grove', tce: 'terrace', ter: 'terrace', pk: 'park', cl: 'close', hl: 'hill', mt: 'mount', est: 'estate', wy: 'way', bdwy: 'broadway', stn: 'station' };
const CARS = new Set(['Fuel', 'Car wash', 'Car repair', 'Car parts', 'Car dealer', 'Parking', 'Car rental', 'Motorcycle dealer', 'Charging station']);
// letters that aren't an a to z with an accent on, as people type them without (the same list is in pipeline/places.py)
const LETTERS = { ß: 'ss', æ: 'ae', œ: 'oe', ø: 'o', ł: 'l', đ: 'd', ð: 'd', þ: 'th', ı: 'i' };
const norm = (t) => t.toLowerCase().replace(/[ßæœøłđðþı]/g, (c) => LETTERS[c]).normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[’'`.]/g, '').replace(/[^a-z0-9]+/g, ' ').trim();
function loadPlaces(buf) {
  const { head, A } = unpack(buf); const dec = new TextDecoder();
  PL = { head, ...A, names: dec.decode(A.name).split('\n'), n: dec.decode(A.n).split('\n'), dn: head.detailsN, post: head.kinds.indexOf('Postcode') };
  return { rows: head.rows, stamp: head.stamp };
}
function find(q, near, n = 8) {
  const w = norm(q).split(' ').filter(Boolean); if (!w.length || !PL) return [];
  const nq = w.join(' '); const full = w.map((x) => ABBR[x] || x).join(' '); const last = w.length - 1;
  const hit = (toks) => w.every((x, i) => toks.some((y) => (i === last ? y.startsWith(x) || (ABBR[x] && y === ABBR[x]) : y === x || y === ABBR[x])));
  const key = w.reduce((a, b) => (b.length > a.length ? b : a)); const keyAlt = ABBR[key];
  const dOk = new Uint8Array(PL.dn.length); PL.dn.forEach((d, i) => { if (d.includes(key) || (keyAlt && d.includes(keyAlt))) dOk[i] = 1; });
  const rows = [];
  for (let i = 0; i < PL.head.rows; i++) {
    const nm = PL.n[i]; if (!(nm.includes(key) || (keyAlt && nm.includes(keyAlt)) || dOk[PL.detail[i]] || (PL.kind[i] === PL.post && nm.replace(' ', '').includes(key)))) continue;
    const toks = `${nm} ${PL.dn[PL.detail[i]]}${PL.kind[i] === PL.post ? ` ${nm.replace(/ /g, '')}` : ''}`.split(' ');
    if (!hit(toks)) continue;
    rows.push(i);
  }
  const ex = (i) => (PL.n[i] === nq || PL.n[i] === full ? 2 : PL.n[i].startsWith(nq) || PL.n[i].startsWith(full) ? 1 : 0);
  rows.sort((a, b) => ex(b) - ex(a) || PL.w[b] - PL.w[a]); const top = rows.slice(0, 400);
  const [la, lo] = near || (RT ? [RT.head.lat0, RT.head.lon0] : [0, 0]); const kx = 111.2 * Math.cos(la * D2R);
  const score = (i) => { const kind = PL.head.kinds[PL.kind[i]]; return PL.w[i] - (CARS.has(kind) ? 3 : 0) + (ex(i) === 2 ? 8 : ex(i) === 1 ? 4 : 0) - 2.4 * Math.log1p(Math.hypot((PL.lat[i] / 1e6 - la) * 111.2, (PL.lon[i] / 1e6 - lo) * kx)); };
  return top.map((i) => [i, score(i)]).sort((a, b) => b[1] - a[1]).slice(0, n).map(([i]) => ({ name: PL.names[i], detail: PL.head.details[PL.detail[i]], kind: PL.head.kinds[PL.kind[i]], lat: PL.lat[i] / 1e6, lon: PL.lon[i] / 1e6, offline: true }));
}

/* ---------- what's here: the nearest named street or place to a point ---------- */
function nearName(la, lo) {
  let best = null; let bd = 70;     // metres
  if (PL) {
    const kx = 111195 * Math.cos(la * D2R);
    for (let i = 0; i < PL.head.rows; i++) {
      const dy = (PL.lat[i] / 1e6 - la) * 111195; if (Math.abs(dy) > bd) continue; const dx = (PL.lon[i] / 1e6 - lo) * kx; if (Math.abs(dx) > bd) continue;
      const d = Math.hypot(dx, dy) * (PL.head.kinds[PL.kind[i]] === 'Street' ? 1.3 : 1); if (d < bd) { bd = d; best = PL.names[i]; }
    }
  }
  if (!best && RT) { const s = snap(la, lo, 3); if (s.node >= 0 && s.metres < 80) for (let q = RT.ptr[s.node]; q < RT.ptr[s.node + 1]; q++) { const n = RT.head.names[RT.name[RT.shape[q]]]; if (n) { best = n; break; } } }
  return { name: best || '' };
}

/* ---------- round trips: triangles out and back, resized until they fit the minutes ---------- */
const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
function loop(o) {
  const r = RT; const walk = o.mode === 'walk'; const bit = walk ? 2 : 1; const a = o.a; const s0 = snap(a[0], a[1], bit);
  if (s0.node < 0 || s0.metres > 600) return { error: `That is outside ${r.head.region || 'the area this map covers'}, where this map stops.` };
  const dark = o.light === 'dark' ? true : o.light === 'light' ? false : isDark(); const climbW = o.hills === 'avoid' ? (walk ? 5 : 10) : 0;
  const B = walk ? (dark ? r.walkDark : r.walkDay) : (dark ? r.dark : r.day);
  const good = o.goal === 'quiet' ? notBusy : o.goal === 'new' ? (e) => !r.been[r.shape[e]] : o.goal === 'parks' ? (dark ? (e) => (r.bits[e] & 8) && !(r.bits[e] & 16) : (e) => r.bits[e] & 8) : null;
  const mine = !walk && learning() ? learntCost(dark) : null; const plain = (e) => (mine ? mine[e] : F16[B[e]]) + (climbW ? (r.up[e] / 100) * climbW : 0); const base = r.marked && r.marked.length ? (e) => withMark(e, plain(e)) : (e) => plain(e);
  const mul = r.mul; const cost = (e) => base(e) * (good && good(e) ? 0.55 : 1) * mul[e]; base.floor = floorOf(`${mine ? 'L' : 'b'}${walk}${dark}${climbW}`, plain); cost.floor = base.floor * 0.55;
  const eb = o.bike === 'ebike' && !walk; const target = Math.min(180, Math.max(10, o.mins || 45)) * 60;
  const own = r.speed ? (walk ? r.speed.walk : eb ? r.speed.ebike : r.speed.cycle) || 1 : 1; const secs = (p) => { let t = secsOf(p, walk); if (eb) { let c = 0; for (const e of p) c += r.up[e] / 100; t = t * r.head.ebike[0] - c * r.head.ebike[1]; } return t * own; };
  const dest = (brg, m) => { const b = brg * D2R; return [a[0] + (m * Math.cos(b)) / 111195, a[1] + (m * Math.sin(b)) / (111195 * Math.cos(a[0] * D2R))]; };
  const tri = (brg, rad) => {
    const nodes = [s0.node];
    for (const q of [dest(brg - 45, rad), dest(brg + 45, rad)]) { const s = snap(q[0], q[1], bit); if (s.node < 0 || s.metres > 400) return null; nodes.push(s.node); }
    nodes.push(s0.node); const path = []; const touched = [];
    try {
      for (let k = 0; k < 3; k++) {
        if (nodes[k] === nodes[k + 1]) return null;
        const p = search(nodes[k], nodes[k + 1], cost, r.head.routeTurn); if (!p.length) return null;
        path.push(...p); for (const e of p) { if (mul[e] === 1) touched.push(e); mul[e] = 4; }     // don't come back the same way
      }
    } finally { for (const e of touched) mul[e] = 1; }
    return path;
  };
  const score = (p, t) => {
    const seen = new Set(); let again = 0; let tot = 0; let nice = 0; let c = 0;
    for (const e of p) { const l = r.len[r.shape[e]]; tot += l; c += base(e); if (seen.has(r.shape[e])) again += l; else { seen.add(r.shape[e]); if (good && good(e)) nice += l; } }
    return good ? nice - 0.6 * again : (-c / Math.max(t, 1)) * (1 + again / Math.max(tot, 1));
  };
  const speed = walk ? 1.25 : 4.3 / (eb ? r.head.ebike[0] : 1); const cands = [];
  for (let brg = 0; brg < 360; brg += 45) {
    let rad = (target * speed) / 3.41 / 1.3; let best = null;
    for (let k = 0; k < 3; k++) {
      const p = tri(brg, rad); if (!p) break; const t = secs(p);
      if (t >= 0.85 * target && t <= 1.08 * target) { best = [p, t]; break; }
      if (t <= 1.08 * target && (!best || t > best[1])) best = [p, t];
      rad *= Math.max(0.6, Math.min(1.6, target / t));
    }
    if (best && best[1] >= 0.6 * target) cands.push([score(best[0], best[1]), brg, best[0], best[1]]);
  }
  cands.sort((x, y) => y[0] - x[0]); const pick = [];
  for (const c of cands) { if (pick.every((q) => Math.abs(((c[1] - q[1] + 540) % 360) - 180) >= 60)) pick.push(c); if (pick.length === 3) break; }
  if (!pick.length) return { error: "Couldn't find a loop that fits from here. Try more minutes." };
  const tc = (p) => p.reduce((x, e) => x + base(e), 0); const c0 = Math.min(...pick.map((q) => tc(q[2])));
  const options = pick.map(([, brg, p], k) => {
    const d = describe(p, walk, eb, dark); const st = steps(p);
    return { ...d, name: k === 0 ? (o.goal === 'new' ? 'Most new streets' : o.goal === 'parks' ? 'Most park' : o.goal === 'quiet' ? 'Quietest' : 'Best for you') : `Loop ${COMPASS[Math.round(brg / 45) % 8]}`, match: Math.round((100 * c0) / tc(p)), line: st.line, steps: st.steps, prof: profile(p) };
  });
  return { dark, mode: walk ? 'walk' : 'cycle', bike: walk ? null : o.bike || 'fixie', loop: true, options, offline: true };
}

/* ---------- your streets: the ones a recording went along (a track within 18 m of most of the street), kept as tracks
   on the phone and matched again whenever the street map changes ---------- */
function testPoints() {
  if (RT.tp) return RT.tp;
  // a quarter, half and three quarters of the way along each street, on the street itself. (Taking its middle point in the list
  // instead gave one of its ends when it's a single straight piece, and side streets off a ride counted as ridden)
  const S = RT.head.shapes; const tp = new Float64Array(S * 6); const kx = KX * 1e6;
  for (let k = 0; k < S; k++) { const q = along(k, kx); for (let i = 0; i < 3; i++) { tp[k * 6 + i * 2] = q[i][1]; tp[k * 6 + i * 2 + 1] = q[i][0]; } }
  // a grid of street middles, 100 m across, to find the streets near a track quickly
  const g = new Map(); for (let k = 0; k < S; k++) { const c = cellOf(tp[k * 6 + 2], tp[k * 6 + 3], 100); let l = g.get(c); if (!l) g.set(c, (l = [])); l.push(k); }
  RT.tp = tp; RT.tg = g; return tp;
}
const cellOf = (la, lo, m) => Math.floor((la * 111195) / m) * 100003 + Math.floor((lo * 111195 * Math.cos((RT ? RT.head.lat0 : 0) * D2R)) / m);
// the streets a set of tracks went along: each track is [lat, lon, lat, lon...] in millionths of a degree, a point every 10 m or
// so. Most of the street has the track within 18 m and going the same way, so a side street you went past isn't one of them
function matchTracks(tracks) {
  const tp = testPoints(); const pg = new Map(); const near = new Set(); const R2 = 18 * 18; const kx = 111195 * Math.cos(RT.head.lat0 * D2R); const way = (dx, dy) => (Math.atan2(dy, dx) + Math.PI) % Math.PI;
  for (const t of tracks) { const n = t.length >> 1; for (let i = 0; i < n; i++) {
    const la = t[2 * i] / 1e6; const lo = t[2 * i + 1] / 1e6; const a = Math.max(0, i - 1); const b = Math.min(n - 1, i + 1); const w = way(((t[2 * b + 1] - t[2 * a + 1]) / 1e6) * kx, ((t[2 * b] - t[2 * a]) / 1e6) * 111195);
    const c = cellOf(la, lo, 20); let l = pg.get(c); if (!l) pg.set(c, (l = [])); l.push(la, lo, w);
    const big = cellOf(la, lo, 100); for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) { const s = RT.tg.get(big + di * 100003 + dj); if (s) for (const k of s) near.add(k); }
  } }
  const hit = (la, lo, w) => {
    const ci = Math.floor((la * 111195) / 20); const cj = Math.floor((lo * kx) / 20);
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) { const l = pg.get((ci + di) * 100003 + cj + dj); if (!l) continue; for (let j = 0; j < l.length; j += 3) { const dy = (l[j] - la) * 111195; const dx = (l[j + 1] - lo) * kx; if (dx * dx + dy * dy < R2) { const a = Math.abs(l[j + 2] - w); if (Math.min(a, Math.PI - a) < 0.7) return true; } } }
    return false;
  };
  const out = [];
  for (const k of near) {
    const q = (i) => [tp[k * 6 + i * 2], tp[k * 6 + i * 2 + 1]]; const [a, b, c] = [q(0), q(1), q(2)]; const w = (u, v) => way((v[1] - u[1]) * kx, (v[0] - u[0]) * 111195); let n = 0;
    if (hit(a[0], a[1], w(a, b))) n++; if (hit(b[0], b[1], w(a, c))) n++; if (n && hit(c[0], c[1], w(b, c))) n++; if (n >= 2) out.push(k);
  }
  return out;
}
const STREETK = { primary: 'major', trunk: 'major', secondary: 'major', tertiary: 'minor', residential: 'minor', unclassified: 'minor', living_street: 'minor', busway: 'minor', service: 'service' };
function streetsGeo(ks) { return { type: 'FeatureCollection', features: ks.map((k) => ({ type: 'Feature', properties: { k: STREETK[RT.head.cls[RT.cls[k]]] || 'path' }, geometry: { type: 'LineString', coordinates: shapePts(k) } })) }; }
// Two things are kept: the streets that count as been down (for new streets: the pavement and the bike track beside a road you
// rode aren't new), and the ones to draw, which are only those on the way itself. Working out the way takes a moment for each
// ride, so the page keeps the answers; a ride it has none for yet is drawn from the plain matching above.
const keysOf = (ks) => [...ks].map((k) => midKey(k).toString(36)).join(',');
function beenSet(o) {
  const r = RT; const ks = matchTracks(o.tracks); if (r.base) r.been.set(r.base); else r.been.fill(0); for (const k of ks) r.been[k] = 1; r.drawn = r.base ? r.base.slice() : new Uint8Array(r.head.shapes);
  if (o.ways) { const K = new Set(o.ways.split(',').map((x) => parseInt(x, 36))); for (let k = 0; k < r.head.shapes; k++) if (K.has(midKey(k))) r.drawn[k] = r.been[k] = 1; }
  if (o.rough && o.rough.length) for (const k of matchTracks(o.rough)) r.drawn[k] = 1; return ks.length;
}
// the streets on a ride's own way, in order; or if that can't be told (too short, or off the map's paths), the ones beside it
const wayOf = (track) => { const p = follow(track); return new Set(p ? p.map((e) => RT.shape[e]) : matchTracks([track])); };
// a new recording: what was new on it (for the screen after a ride), then it counts as been
function visit(track) {
  const on = wayOf(track); const ks = [...on].filter((k) => !RT.been[k] && RT.len[k] > 0); for (const k of matchTracks([track])) RT.been[k] = 1; if (!RT.drawn) RT.drawn = new Uint8Array(RT.head.shapes); for (const k of on) RT.been[k] = RT.drawn[k] = 1;
  // how much of the ride was new: the stretches of the track near a street it newly went along (never more than the ride itself)
  const tp = RT.tp; const g = new Map(); const kx = 111195 * Math.cos(RT.head.lat0 * D2R); const side = new Set(['footway', 'pedestrian', 'path', 'steps']);
  for (const k of ks) { if (!RT.head.names[RT.name[k]] && side.has(RT.head.cls[RT.cls[k]])) continue; for (let q = 0; q < 3; q++) { const c = cellOf(tp[k * 6 + q * 2], tp[k * 6 + q * 2 + 1], 25); let l = g.get(c); if (!l) g.set(c, (l = [])); l.push(k, q); } }
  const nearNew = (la, lo) => {
    const ci = Math.floor((la * 111195) / 25); const cj = Math.floor((lo * kx) / 25); let best = -1; let bd = 25;
    for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) { const l = g.get((ci + di) * 100003 + cj + dj); if (!l) continue; for (let j = 0; j < l.length; j += 2) { const k = l[j]; const q = l[j + 1]; const d = Math.hypot((tp[k * 6 + q * 2] - la) * 111195, (tp[k * 6 + q * 2 + 1] - lo) * kx); if (d < bd) { bd = d; best = k; } } }
    return best;
  };
  let metres = 0; const names = new Map();
  for (let i = 2; i + 1 < track.length; i += 2) {
    const la = track[i] / 1e6; const lo = track[i + 1] / 1e6; const k = nearNew(la, lo); if (k < 0) continue;
    const d = Math.hypot((la - track[i - 2] / 1e6) * 111195, (lo - track[i - 1] / 1e6) * kx); if (d > 200) continue; metres += d;
    const n = RT.head.names[RT.name[k]]; if (n) names.set(n, (names.get(n) || 0) + d);
  }
  return { metres: Math.round(metres), names: [...names].filter((x) => x[1] > 60).sort((x, y) => y[1] - x[1]).map((x) => x[0]), lines: ks.map(shapePts), way: keysOf(on) };
}
function streets() { const ks = []; const on = RT.drawn || RT.been; for (let k = 0; k < RT.head.shapes; k++) if (on[k]) ks.push(k); return streetsGeo(ks); }

/* ---------- talking to the page ---------- */
onmessage = async (m) => {
  const { id, op, args } = m.data; let out; const t = performance.now();
  try {
    // the pieces arrive as one gzip file; unzipped here, away from the map
    const raw = async () => (args instanceof Blob ? new Response(args.stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer() : args);
    if (op === 'loadRoute') { RT = null; out = loadRoute(await raw()); }
    else if (op === 'learned') out = RT ? learnedOn(await raw()) : { error: 'no route pack' };
    else if (op === 'loadPlaces') { PL = null; out = loadPlaces(await raw()); }
    else if (op === 'plan' || op === 'loop') { if (RT) useMarks(args); out = !RT ? { error: 'no route pack' } : op === 'plan' ? plan(args) : loop(args); }
    else if (op === 'follow') { if (RT) useMarks({}); out = RT ? followLine(args) : { error: 'no route pack' }; }
    else if (op === 'street') out = RT ? streetAt(args[0], args[1]) : { error: 'no route pack' };
    else if (op === 'learn') { if (RT) useMarks({}); out = RT ? learnFrom(args) : { error: 'no route pack' }; if (out.undo) out.all = learntOut(); }
    else if (op === 'unlearn') out = RT && unlearn(args) ? learntOut() : { error: 'nothing to forget' };
    else if (op === 'rate') { if (RT) testPoints(); out = RT && rate(args) ? learntOut() : { error: 'no route pack' }; }
    else if (op === 'learnt') { if (RT) { RT.speed = args && args.speed; out = learntIn(args && args.on !== false ? args : null); } else out = { error: 'no route pack' }; }
    else if (op === 'speed') { if (RT) RT.speed = args; out = true; }
    else if (op === 'near') out = nearName(args[0], args[1]);
    else if (op === 'been') out = RT ? { streets: beenSet(args) } : { error: 'no route pack' };
    else if (op === 'visit') out = RT ? visit(args) : null;
    else if (op === 'way') out = RT ? keysOf(wayOf(args)) : null;
    else if (op === 'streets') out = RT ? streets() : null;
    else if (op === 'find') out = find(args.q, args.near, args.n);
    else if (op === 'has') out = { route: !!RT, places: !!PL };
    else out = { error: `no ${op}` };
  } catch (e) { out = { error: String((e && e.message) || e), crash: true }; }
  postMessage({ id, out, ms: Math.round(performance.now() - t) });
};
