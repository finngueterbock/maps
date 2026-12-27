/* Trips you repeat: the same trip's rides put together, your times over the weeks and by when you leave, and your speed along
   the way against your usual. Everything's worked out on the phone from the ride summaries in maps.js. */
const BINS = 100;            // a ride's speed is kept as the time it took to reach each hundredth of the way
const middle = (l) => { const s = [...l].sort((a, b) => a - b); const k = s.length >> 1; return s.length % 2 ? s[k] : (s[k - 1] + s[k]) / 2; };
const kmh = (r) => (r.go > 30 ? (r.metres / r.go) * 3.6 : 0);
const nth = (k) => `${k}${k % 100 > 10 && k % 100 < 14 ? 'th' : ['th', 'st', 'nd', 'rd'][k % 10] || 'th'}`;
const hhmm = (m) => `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(Math.round(m) % 60).padStart(2, '0')}`;
const leftAt = (r) => { const d = new Date(r.t); return ((d.getHours() * 60 + d.getMinutes() + 1200) % 1440) + 240; };     // minutes into the day, which starts at 4 in the morning

/* ---------- from a recording ---------- */
// moving time: how far you got from 4 seconds before to 4 seconds after each moment, so neither a jumpy fix nor GPS wobble fools it
function movingSecs(pts) {
  let go = 0; let a = 0; let b = 0;
  for (let i = 1; i < pts.length; i++) {
    const [t0, t1] = [pts[i - 1].t, pts[i].t]; const dt = (t1 - t0) / 1000; if (dt <= 0 || dt >= 60) continue; const mid = (t0 + t1) / 2;
    while (a < i - 1 && pts[a].t < mid - 4000) a++;
    b = Math.max(b, i); while (b < pts.length - 1 && pts[b + 1].t <= mid + 4000) b++;
    if (dist([pts[a].lo, pts[a].la], [pts[b].lo, pts[b].la]) / ((pts[b].t - pts[a].t) / 1000) > 1) go += dt;
  }
  return go;
}
// over a minute standing about before setting off, or before remembering to stop recording, isn't part of the trip
// where in a recording riding starts, or -1: 10 km/h or more over two stretches of 6 s, one after the other, so neither walking
// nor a jump in the GPS counts. Or slower, as up a hill: 7.5 km/h kept up over four stretches of 10 s, which is quicker than a
// brisk walk. Live, it says when you've set off (navStep() in maps.js)
const RIDE_V = 2.8;
function ridingFrom(pts) {
  let i = 0; let k = 0; const slow = (p) => p.spd !== undefined && p.spd !== null && p.spd < 2;
  const quick = (a, b) => { const s = (b.t - a.t) / 1000; return s <= 15 && dist([a.lo, a.la], [b.lo, b.la]) >= RIDE_V * s; };
  for (let j = 0; j < pts.length; j++) {
    while (k + 1 < j && pts[j].t - pts[k + 1].t >= 6000) k++;
    while (i + 1 < k && pts[k].t - pts[i + 1].t >= 6000) i++;
    if (pts[j].t - pts[k].t < 6000 || pts[k].t - pts[i].t < 6000 || slow(pts[k]) || slow(pts[j])) continue;
    if (quick(pts[i], pts[k]) && quick(pts[k], pts[j]) && dist([pts[i].lo, pts[i].la], [pts[j].lo, pts[j].la]) >= RIDE_V * 0.7 * ((pts[j].t - pts[i].t) / 1000)) return i;
  }
  const at = [0, 0, 0, 0, 0]; const m = (a, b) => dist([a.lo, a.la], [b.lo, b.la]);
  for (let j = 0; j < pts.length; j++) {
    at[4] = j; let ok = true; let all = 0;
    for (let q = 3; q >= 0 && ok; q--) {
      while (at[q] + 1 < at[q + 1] && pts[at[q + 1]].t - pts[at[q] + 1].t >= 10000) at[q]++;
      const s = (pts[at[q + 1]].t - pts[at[q]].t) / 1000; const d = m(pts[at[q]], pts[at[q + 1]]); ok = s >= 10 && s <= 20 && d >= 1.7 * s && d <= 12 * s; all += d;
    }
    if (ok && all >= 2.1 * ((pts[j].t - pts[at[0]].t) / 1000)) return at[0];
  }
  return -1;
}
// a bike ride without the walk to the bike: over a minute at the start, slower than anyone rides
function rideOnly(pts, mode) {
  if (mode === 'walk') return pts; const i = ridingFrom(pts); if (i < 1) return pts; const s = (pts[i].t - pts[0].t) / 1000; if (s < 60) return pts;
  let m = 0; for (let j = 10; j <= i; j += 10) m += dist([pts[j - 10].lo, pts[j - 10].la], [pts[j].lo, pts[j].la]);     // every tenth: the wobble between fixes isn't distance
  return m / s < 2 ? pts.slice(i) : pts;
}
function trimEnds(pts) {
  const far = (p, q) => dist([p.lo, p.la], [q.lo, q.la]) > 30; const z = pts.length - 1; let a = 0; let b = z;
  while (a < z && !far(pts[0], pts[a + 1])) a++;
  while (b > 0 && !far(pts[z], pts[b - 1])) b--;
  if (a >= b) return pts;
  return pts.slice(pts[a].t - pts[0].t > 60000 ? a : 0, (pts[z].t - pts[b].t > 60000 ? b : z) + 1);
}
// seconds to each hundredth of the way. Only moves of 8 m or more count, or GPS wobble at a red light would add distance
function paceOf(pts) {
  const s = [[0, 0]]; let at = pts[0];
  for (const p of pts) { const d = dist([at.lo, at.la], [p.lo, p.la]); if (d < 8) continue; s.push([s[s.length - 1][0] + d, (p.t - pts[0].t) / 1000]); at = p; }
  const all = s[s.length - 1][0]; if (all < 300) return null; const out = []; let i = 1;
  for (let k = 0; k <= BINS; k++) { const d = (all * k) / BINS; while (i < s.length - 1 && s[i][0] < d) i++; const [d0, t0] = s[i - 1]; const [d1, t1] = s[i]; out.push(Math.round(t0 + ((t1 - t0) * Math.min(1, (d - d0) / (d1 - d0))))); }
  return out;
}
// km/h at each hundredth, over a twentieth of the way so it reads as a line and not as noise
function speeds(r) { return Array.from({ length: BINS + 1 }, (_, k) => { const a = Math.max(0, k - 2); const b = Math.min(BINS, k + 3); return ((r.metres * (b - a)) / BINS / Math.max(1, r.p[b] - r.p[a])) * 3.6; }); }

/* ---------- which rides are the same trip ---------- */
const lo = (p) => [p[1], p[0]];
const isLoop = (r) => dist(lo(r.a), lo(r.b)) < 250;
function pointAt(line, f) {     // the point a fraction of the way along
  const c = cumul(line); const d = c[c.length - 1] * f; let i = 1; while (i < c.length - 1 && c[i] < d) i++;
  const k = Math.min(1, (d - c[i - 1]) / Math.max(1e-6, c[i] - c[i - 1])); return [line[i - 1][0] + (line[i][0] - line[i - 1][0]) * k, line[i - 1][1] + (line[i][1] - line[i - 1][1]) * k];
}
// the same streets, in the same order: a tenth of one is never far from where the other was by then
function sameWay(a, b) {
  if (Math.abs(a.metres - b.metres) > 0.12 * Math.max(a.metres, b.metres)) return false;
  const tol = 80 + 0.02 * a.metres; let off = 0;
  for (let k = 1; k < 20; k++) if (dist(pointAt(a.line, k / 20), pointAt(b.line, k / 20)) > tol) off++;
  return off <= 2;
}
// rides that started and ended within 250 m of each other, the same way of going. A round trip has to take the same streets too
let TRIPS = null;
function trips(list) {
  if (TRIPS && TRIPS.list === list) return TRIPS;
  const all = []; const of = new Map(); const near = new Map(); const cell = (p) => [Math.floor(p[0] / 0.0025), Math.floor(p[1] / 0.004)];     // cells of about 280 m, by where they start: there can be thousands
  for (const r of list) {
    if (sortOf(r) === 'other') continue; const loop = isLoop(r); const [i, j] = cell(r.a); const by = []; for (let di = -1; di <= 1; di++) for (let dj = -1; dj <= 1; dj++) by.push(...(near.get(`${i + di},${j + dj}`) || []));
    let g = by.sort((x, y) => x.n - y.n).find((x) => x.loop === loop && x.walk === walkish(r.mode) && dist(lo(x.at.a), lo(r.a)) < 250 && dist(lo(x.at.b), lo(r.b)) < 250 && (!loop || sameWay(x.at, r)));
    if (!g) { all.push(g = { n: all.length, at: r, loop, walk: walkish(r.mode), rides: [] }); const k = `${i},${j}`; near.set(k, [...(near.get(k) || []), g]); }
    g.rides.push(r); of.set(r.id, g);
  }
  TRIPS = { list, of, all: all.filter((g) => g.rides.length > 1).sort((a, b) => b.rides.length - a.rides.length || b.at.t - a.at.t) }; return TRIPS;
}
function tripRank(list, r) {
  const g = r && trips(list).of.get(r.id); if (!g || g.rides.length < 2) return '';
  const o = g.rides.filter((x) => x !== r).map((x) => x.secs); const best = Math.min(...o); const k = o.filter((s) => s < r.secs).length + 1; const n = o.length + 1;
  return k === 1 ? `Your fastest of ${n} on this trip${best > r.secs ? `, ${mmss(best - r.secs)} quicker than before` : ''}` : `${nth(k)} of ${n} on this trip, ${mmss(r.secs - best)} off your best`;
}
// what to call it: your saved places, what you planned to, or the street
async function endName(g, end) {
  const p = lo(g.at[end]); const s = S.saved.map((x) => [dist([x.lon, x.lat], p), x.name]).sort((x, y) => x[0] - y[0])[0]; if (s && s[0] < 250) return s[1];
  const got = {}; for (const r of g.rides) { const n = end === 'a' ? r.from : r.to; if (n) got[n] = (got[n] || 0) + 1; }
  const n = Object.keys(got).sort((x, y) => got[y] - got[x])[0]; if (n) return n;
  if (!g[`near${end}`]) g[`near${end}`] = await nearName({ lat: p[1], lon: p[0] }); return g[`near${end}`];
}
async function tripName(g) { const a = await endName(g, 'a'); return g.loop ? `Round trip from ${a}` : `${a} to ${await endName(g, 'b')}`; }

/* ---------- charts ---------- */
function svg(tag, at, ...kids) { const e = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const k in at) e.setAttribute(k, at[k]); e.append(...kids); return e; }
const pathOf = (pts) => pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)} ${y.toFixed(1)}`).join('');
const stepFor = (span, n, steps) => steps.find((s) => span / s <= n) || steps[steps.length - 1];
// the box, the lines across and the words round it. x and y turn values into places
function frame(box, h, [x0, x1], [y0, y1], yticks, yname, xticks) {
  const w = box.clientWidth; const [L, R, T, B] = [34, 8, 12, 22]; const x = (v) => L + ((v - x0) / (x1 - x0 || 1)) * (w - L - R); const y = (v) => h - B - ((v - y0) / (y1 - y0 || 1)) * (h - T - B);
  const s = svg('svg', { width: w, height: h, viewBox: `0 0 ${w} ${h}`, 'aria-hidden': 'true' });
  for (const v of yticks) s.append(svg('line', { class: 'ax', x1: L, x2: w - R, y1: y(v), y2: y(v) }), svg('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end' }, yname(v)));
  for (const [v, name] of xticks) { const at = x(v); s.append(svg('text', { x: at, y: h - 5, 'text-anchor': at < L + 24 ? 'start' : at > w - R - 24 ? 'end' : 'middle' }, name)); }
  box.replaceChildren(s); return { s, x, y, L, right: w - R, top: T, foot: h - B };
}
// a finger anywhere on the chart, sliding too (up and down still scrolls)
function touch(box, f) { const on = (e) => { const r = box.getBoundingClientRect(); f(e.clientX - r.left, e.clientY - r.top); }; box.onpointerdown = on; box.onpointermove = (e) => { if (e.buttons || e.pointerType === 'mouse') on(e); }; }

const mins = (s) => `${Math.round(s / 60)}`;
const about = (s) => `${fmtMin(s)}${s < 3600 ? ' min' : ''}`;
// every time you've done it: by date, or by when you left
function timesChart(box, g, by, pick) {
  const rs = [...g.rides].sort((a, b) => a.t - b.t); const usual = middle(rs.map((r) => r.secs)); const cap = usual * 2;      // a stop for lunch doesn't get to squash the rest
  const secs = rs.map((r) => Math.min(r.secs, cap)); const low = Math.min(...secs); const high = Math.max(...secs); const gap = Math.max(60, (high - low) * 0.12);
  const st = stepFor(high - low + gap * 2, 6, [60, 120, 300, 600, 900, 1800, 3600, 7200]); const y0 = Math.max(0, Math.floor((low - gap) / st) * st); const y1 = Math.ceil((high + gap) / st) * st;
  const yt = []; for (let v = y0; v <= y1; v += st) yt.push(v);
  const val = by === 'left' ? leftAt : (r) => r.t; const vs = rs.map(val); let [x0, x1] = [Math.min(...vs), Math.max(...vs)]; const xt = [];
  if (by === 'left') {
    const mid = (x0 + x1) / 2; const half = Math.max(30, (x1 - x0) / 2 + 5); x0 = mid - half; x1 = mid + half; const s = stepFor(x1 - x0, 5, [15, 30, 60, 120, 240, 360]);
    for (let v = Math.ceil(x0 / s) * s; v <= x1; v += s) xt.push([v, hhmm(v)]);
  } else {
    const pad = Math.max(43200000, (x1 - x0) * 0.03); const name = (v) => new Date(v).toLocaleDateString('en-GB', x1 - x0 > 3e10 ? { month: 'short', year: 'numeric' } : { day: 'numeric', month: 'short' });
    xt.push([x0, name(x0)]); if (name(x1) !== name(x0)) xt.push([x1, name(x1)]); x0 -= pad; x1 += pad;
  }
  const f = frame(box, 190, [x0, x1], [y0, y1], yt, mins, xt);
  const pts = rs.map((r, i) => ({ r, x: f.x(vs[i]), y: f.y(secs[i]) }));
  // the curve: your usual time around each moment (rides within 20 minutes of it) or around each ride (the 3 either side, nearer ones counting more)
  const curve = [];
  if (rs.length >= 5) {
    if (by === 'left') { let run = []; for (let v = Math.min(...vs); v <= Math.max(...vs) + 0.1; v += Math.max(1, (x1 - x0) / 80)) { const l = rs.filter((r, i) => Math.abs(vs[i] - v) <= 20); if (l.length >= 3 && vs.some((x) => Math.abs(x - v) <= 8)) run.push([f.x(v), f.y(Math.min(cap, middle(l.map((r) => r.secs))))]); else if (run.length) { curve.push(run); run = []; } } if (run.length) curve.push(run); }
    else curve.push(rs.map((r, i) => { let t = 0; let w = 0; for (let j = Math.max(0, i - 3); j <= Math.min(rs.length - 1, i + 3); j++) { const k = 4 - Math.abs(i - j); t += k * secs[j]; w += k; } return [pts[i].x, f.y(t / w)]; }));
  }
  for (const c of curve) if (c.length > 1) f.s.append(svg('path', { class: 'curve', d: pathOf(c) }));
  for (const p of pts) f.s.append(p.dot = svg('circle', { class: p.r.secs > cap ? 'dot over' : 'dot', cx: p.x, cy: p.y, r: 4 }));
  touch(box, (x, y) => pick(pts.reduce((a, p) => (Math.hypot(p.x - x, (p.y - y) / 2) < Math.hypot(a.x - x, (a.y - y) / 2) ? p : a)).r));
  box.setAttribute('aria-label', `${rs.length} times, usually ${mmss(usual)}, best ${mmss(Math.min(...rs.map((r) => r.secs)))}`);
  return (r) => { for (const p of pts) { p.dot.classList.toggle('on', p.r === r); p.dot.setAttribute('r', p.r === r ? 7 : 4); if (p.r === r) f.s.append(p.dot); } };
}
// speed along one ride, with your usual behind it once you've ridden the same streets a few times. `at` hears how far along your finger is
function speedChart(box, cap, r, g, at) {
  const o = g ? g.rides.filter((x) => x !== r && x.p && sameWay(x, r)) : []; const me = speeds(r); const all = o.length >= 2 ? o.map(speeds) : null; const us = all && me.map((_, k) => middle(all.map((s) => s[k])));
  const top = Math.max(...me, ...(us || [])); const st = stepFor(top, 4, [2, 5, 10, 20, 50]); const y1 = Math.ceil(top / st) * st; const yt = []; for (let v = 0; v <= y1; v += st) yt.push(v);
  const km = r.metres / 1000; const s = stepFor(km, 5, [0.2, 0.5, 1, 2, 5, 10, 20, 50]); const xt = []; for (let v = 0; v <= km * 0.93; v += s) xt.push([v / km, v ? `${+v.toFixed(1)}` : '0 km']);
  const f = frame(box, 150, [0, 1], [0, y1], yt, String, xt); const p = (l) => pathOf(l.map((v, k) => [f.x(k / BINS), f.y(v)]));
  if (us) f.s.append(svg('path', { class: 'usual', d: p(us) })); f.s.append(svg('path', { class: 'mine', d: p(me) }));
  const hair = svg('line', { class: 'hair', y1: f.top, y2: f.foot, x1: -9, x2: -9 }); const dot = svg('circle', { class: 'dot on', r: 5, cx: -9, cy: -9 }); f.s.append(hair, dot);
  const key = (c, t) => { const e = el('span', `key ${c}`); e.append(el('i'), t); return e; }; cap.replaceChildren(key('mine', 'This one, km/h'), ...(us ? [key('usual', `Your usual, from ${o.length} others`)] : []));
  box.setAttribute('aria-label', `Speed along the way, up to ${Math.round(top)} km/h`);
  touch(box, (x) => {
    const k = Math.max(0, Math.min(BINS, Math.round(((x - f.L) / (f.right - f.L)) * BINS))); const X = f.x(k / BINS); hair.setAttribute('x1', X); hair.setAttribute('x2', X); dot.setAttribute('cx', X); dot.setAttribute('cy', f.y(me[k]));
    cap.replaceChildren(key('mine', `${Math.round(me[k])} km/h, ${fmtKm((r.metres * k) / BINS)} in`), ...(us ? [key('usual', `usually ${Math.round(us[k])}`)] : [])); if (at) at(k / BINS);
  });
}
// half hours you often leave in, and whether it makes a difference
function whenBest(g) {
  const b = {}; for (const r of g.rides) { const k = Math.floor(leftAt(r) / 30) * 30; (b[k] = b[k] || []).push(r.secs); }
  const l = Object.keys(b).filter((k) => b[k].length >= 3).map((k) => [+k, middle(b[k])]).sort((x, y) => x[1] - y[1]); if (l.length < 2) return '';
  const [q, s] = [l[0], l[l.length - 1]]; if (s[1] - q[1] < Math.max(60, q[1] * 0.05)) return 'When you leave makes little difference.';
  return `Quickest leaving ${hhmm(q[0])} to ${hhmm(q[0] + 30)}, usually ${about(q[1])}. Slowest ${hhmm(s[0])} to ${hhmm(s[0] + 30)}, ${about(s[1])}.`;
}

/* ---------- on the You page, and a trip's own page ---------- */
let allTrips = false; let tripBy = 'date'; let tripNow = 0;
function spark(g) {     // the last 20 times, as a squiggle
  const l = g.rides.slice(0, 20).map((r) => r.secs).reverse(); const u = middle(l); const v = l.map((s) => Math.min(s, u * 2)); const [a, b] = [Math.min(...v), Math.max(...v)];
  return svg('svg', { class: 'spark', width: 64, height: 28, 'aria-hidden': 'true' }, svg('path', { d: pathOf(v.map((s, i) => [2 + (60 * i) / (v.length - 1), 25 - (22 * (s - a)) / (b - a || 1)])) }));
}
function tripRow(g) {
  const li = el('li'); const b = el('button'); b.type = 'button'; const name = el('b', '', '…'); const w = el('span', 'hit-words'); w.append(name, el('small', '', `${nWay(g.rides)} · usually ${about(middle(g.rides.map((r) => r.secs)))}`)); tripName(g).then((n) => { name.textContent = n; });
  const ic = el('span', 'hit-ico'); ic.append(icon(g.walk ? 'outdoors' : 'swap')); b.append(ic, w, spark(g)); b.onclick = () => openTrip(g); li.append(b); return li;
}
function showTrips(list) {
  const t = trips(list).all; $('you-trips-sec').hidden = !list.length; $('trips-open').hidden = t.length <= 3 || allTrips;
  $('you-trips').replaceChildren(...(t.length ? (allTrips ? t : t.slice(0, 3)).map(tripRow) : [el('li', 'hint', 'Record the same trip twice and your times show up here.')]));
}
function openTrip(g, sel) {
  $('again').hidden = false; $('again').querySelector('.you-body').scrollTop = 0; log('open', { panel: 'trip', n: g.rides.length }); const me = ++tripNow;
  $('ag-title').textContent = ''; tripName(g).then((n) => { if (me === tripNow) $('ag-title').textContent = n; });
  const secs = g.rides.map((r) => r.secs); const v = g.rides.map(kmh).filter(Boolean); const still = middle(g.rides.map((r) => Math.max(0, r.secs - (r.go || r.secs))));
  $('ag-usual').textContent = fmtMin(middle(secs)); $('ag-unit').textContent = middle(secs) < 3600 ? 'min usually' : 'usually'; $('ag-n').textContent = nWay(g.rides);
  $('ag-tiles').replaceChildren(...[[mmss(Math.min(...secs)), 'best'], [v.length ? middle(v).toFixed(1) : '—', 'km/h moving'], [mmss(still), 'stopped']].map(([b, t]) => { const d = el('div'); d.append(el('b', '', b), el('small', '', t)); return d; }));
  const from = () => { $('you').hidden = false; openTrip(g, now); }; let now = sel || g.rides[0]; let mark;
  const pick = (r) => {
    now = r; mark(r); const k = secs.filter((s) => s < r.secs).length + 1;
    $('ag-when').textContent = dayTime(r.t); $('ag-how').textContent = [mmss(r.secs), kmh(r) ? `${kmh(r).toFixed(1)} km/h` : '', k === 1 ? 'your best' : `${nth(k)} of ${secs.length}`].filter(Boolean).join(' · ');
    $('ag-speed-sec').hidden = !r.p; if (r.p) speedChart($('ag-speed'), $('ag-key'), r, g);
  };
  const draw = () => { for (const b of $('ag-by').children) b.classList.toggle('on', b.dataset.v === tripBy); mark = timesChart($('ag-times'), g, tripBy, (r) => { if (r !== now) pick(r); }); const t = tripBy === 'left' ? whenBest(g) : ''; $('ag-tip').textContent = t; $('ag-tip').hidden = !t; pick(now); };
  for (const b of $('ag-by').children) b.onclick = () => { tripBy = b.dataset.v; draw(); };
  $('ag-map').onclick = () => showRide(now, tripRank(RIDES || g.rides, now), from);
  const back = g.loop ? null : trips(RIDES || []).all.find((x) => !x.loop && x.walk === g.walk && x !== g && dist(lo(x.at.a), lo(g.at.b)) < 250 && dist(lo(x.at.b), lo(g.at.a)) < 250);
  $('ag-back-sec').hidden = !back; $('ag-other').replaceChildren(...(back ? [tripRow(back)] : [])); draw();
}
// the speed of the ride that's on the map, with a dot on the map where your finger is
const alongMk = new maplibregl.Marker({ element: el('div', 'along') });
function viewSpeed(r) {
  alongMk.remove(); $('vw-speed-box').hidden = !(r && r.p); if (!r || !r.p) return;
  const g = RIDES ? trips(RIDES).of.get(r.id) : null; if (g && g.rides.length > 1 && !r.to) tripName(g).then((n) => { if (S.viewing && $('vw-speed').rideId === r.id) $('vw-title').textContent = n; });
  $('vw-speed').rideId = r.id; speedChart($('vw-speed'), $('vw-key'), r, g, (f) => alongMk.setLngLat(pointAt(r.line, f)).addTo(map));
}
$('ag-close').onclick = () => { $('again').hidden = true; };
$('trips-open').onclick = () => { allTrips = true; showTrips(RIDES || []); };
