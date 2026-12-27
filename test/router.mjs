// Runs the phone's router (web/offline.js) in Node on a built data folder, and checks it plans, searches and makes loops.
//   node test/router.mjs out/data/london [lat,lon lat,lon]
//   node test/router.mjs out/data/london --basics          only that it plans, searches and makes a loop: before a city's published
// With no points it picks two places from the search index, so it works for any region.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = process.argv[2] || 'out/data/london';
const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const pack = JSON.parse(readFileSync(join(dir, 'pack.json')));
let last = null;
globalThis.postMessage = (m) => { last = m; };
globalThis.onmessage = null;
// the worker script, run here as if it were the worker
new Function(`${readFileSync(join(root, 'web', 'offline.js'), 'utf8')}; globalThis.marksOn = (ls) => ls.filter((l) => streetsOn(l, 5, 3).length).length;
globalThis.dodge = (a, b) => { const r = RT; const { base, turn } = costs(false, false, 0, false); const s = snap(a[0], a[1], 1).node; const t = snap(b[0], b[1], 1).node; const best = search(s, t, base, turn); const len = (p) => p.reduce((x, e) => x + r.len[r.shape[e]], 0);
  const total = (p) => { const T = turns(turn); let c = 0; p.forEach((e, i) => { c += base(e) + (i ? T[(r.bo[e] - r.bi[p[i - 1]]) & 255] : 0); }); return c; }; const all = len(best); let at = 0; const worn = new Set(best.filter((e) => { at += r.len[r.shape[e]]; return at > all * 0.45 && at < all * 0.5; }));
  const dear = (e) => base(e) * (worn.has(e) ? 30 : 1); dear.floor = base.floor; const odd = search(s, t, dear, turn); const got = tidied(odd, base, turn, total, all); return { best: total(best), odd: total(odd), got: total(got), whole: got.every((e, i) => !i || edgeU(e) === r.v[got[i - 1]]) }; };`)();
let n = 0;
async function call(op, args) { last = null; await globalThis.onmessage({ data: { id: ++n, op, args } }); return last; }
const blob = (k) => new Blob(pack[k].files.map((f) => readFileSync(join(dir, f))));
let bad = 0;
const check = (ok, what) => { console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}`); if (!ok) bad++; };

let r = await call('loadRoute', blob('route')); check(r.out.edges > 0, `route pack: ${r.out.nodes} junctions, ${r.out.edges} edges, ${r.ms} ms`);
r = await call('loadPlaces', blob('places')); check(r.out.rows > 0, `places pack: ${r.out.rows} rows, ${r.ms} ms`);

let a; let b;
if (process.argv[3] && !process.argv[3].startsWith('--')) { a = process.argv[3].split(',').map(Number); b = process.argv[4].split(',').map(Number); }
else {
  const region = JSON.parse(readFileSync(join(dir, 'region.json'))); const [lo, la] = region.centre;
  // "station" in a few languages, so it finds something wherever the region is
  let st = []; let q = '';
  for (q of ['station', 'bahnhof', 'gare', 'estación', 'estació', 'stazione', 'estação', 'dworzec', 'station']) {
    r = await call('find', { q, near: [la, lo], n: 8 }); st = r.out.filter((x) => x.kind === 'Station'); if (r.out.length) break;
  }
  check(r.out.length > 0, `search "${q}" near the middle: ${r.out.map((x) => x.name).slice(0, 4).join(', ')}`);
  const pool = st.length >= 2 ? st : r.out;
  if (pool.length >= 2) { a = [pool[0].lat, pool[0].lon]; b = [pool[pool.length - 1].lat, pool[pool.length - 1].lon]; }
  else { const [w, s, e, n] = region.bbox; a = [s + 0.4 * (n - s), w + 0.4 * (e - w)]; b = [s + 0.6 * (n - s), w + 0.6 * (e - w)]; }     // a small place: two points either side of the middle
}
for (const o of [{ mode: 'cycle' }, { mode: 'cycle', light: 'dark' }, { mode: 'cycle', bike: 'ebike', hills: 'avoid' }, { mode: 'walk' }, { mode: 'cycle', goal: 'parks', mins: 10 }]) {
  r = await call('plan', { a, b, ...o });
  const ok = r.out.options && r.out.options.length > 0 && r.out.options.every((x) => x.line.length > 1 && x.steps.length >= 2 && x.secs > 0);
  check(ok, `plan ${JSON.stringify(o)}: ${r.ms} ms, ${ok ? r.out.options.map((x) => `${x.name} ${(x.metres / 1000).toFixed(1)} km ${Math.round(x.secs / 60)} min`).join(' | ') : JSON.stringify(r.out).slice(0, 200)}`);
}
r = await call('plan', { a, b, via: [[(a[0] + b[0]) / 2 + 0.003, (a[1] + b[1]) / 2]], mode: 'cycle' });
check(r.out.options && r.out.options[0].stops.length === 1, `plan with a stop: ${r.ms} ms`);
r = await call('loop', { a, mins: 30, mode: 'cycle' });
check(r.out.options && r.out.options.length > 0, `round trip 30 min: ${r.ms} ms, ${r.out.options ? r.out.options.map((x) => `${x.name} ${Math.round(x.secs / 60)} min`).join(' | ') : r.out.error}`);
r = await call('near', a); check(typeof r.out.name === 'string' && r.out.name.length > 0, `what's here: "${r.out.name}" (${r.ms} ms)`);
if (process.argv.includes('--basics')) { console.log(bad ? `${bad} failed` : 'all good'); process.exit(bad ? 1 : 0); }     // enough to know a city's map works; the rest looks closely at one trip
{ const d = globalThis.dodge(a, b); check(d.odd >= d.best && d.got <= d.best + 2 && d.whole, `a pointless dodge is taken out: ${Math.round(d.odd)} down to ${Math.round(d.got)}, the best is ${Math.round(d.best)}`); }
const plan = (await call('plan', { a, b, mode: 'cycle' })).out.options[0];
const track = new Int32Array(plan.line.flatMap(([lo, la]) => [Math.round(la * 1e6), Math.round(lo * 1e6)]));
r = await call('visit', track); check(r.out.metres > 0, `a ride along it: ${(r.out.metres / 1000).toFixed(1)} km of new streets, ${r.ms} ms`);
r = await call('streets'); check(r.out.features.length > 0, `your streets: ${r.out.features.length} lines`);
r = await call('been', { tracks: [track], ways: '', rough: [track] }); check(r.out.streets > 0, `matched again from the tracks: ${r.out.streets} streets, ${r.ms} ms`);
// your streets are the ones you went along: nothing sticking out sideways, and no gaps. With the way worked out, and before it is
{
  const kx = 111195 * Math.cos((a[0] * Math.PI) / 180); const seg = (p, q, u) => { const ax = (q[0] - p[0]) * kx; const ay = (q[1] - p[1]) * 111195; const bx = (u[0] - p[0]) * kx; const by = (u[1] - p[1]) * 111195; const L = ax * ax + ay * ay; const t = L ? Math.max(0, Math.min(1, (bx * ax + by * ay) / L)) : 0; return Math.hypot(bx - ax * t, by - ay * t); };
  const off = (u, l) => { let d = Infinity; for (let i = 1; i < l.length; i++) d = Math.min(d, seg(l[i - 1], l[i], u)); return d; }; const fine = []; for (let i = 0; i + 1 < track.length; i += 2) fine.push([track[i + 1] / 1e6, track[i] / 1e6]);
  const way = (await call('way', track)).out; for (const [what, args] of [['the way itself', { tracks: [track], ways: way }], ['matched roughly', { tracks: [track], ways: '', rough: [track] }]]) {
    await call('been', args); const ls = (await call('streets')).out.features.map((f) => f.geometry.coordinates); const out = Math.max(...ls.flatMap((l) => l.map((u) => off(u, plan.line)))); const gaps = fine.filter((u) => !ls.some((l) => off(u, l) < 20)).length / fine.length;
    check(out < (what === 'the way itself' ? 20 : 60) && gaps < 0.06, `your streets, ${what}: ${ls.length} drawn, none further out than ${Math.round(out)} m, ${Math.round(100 * gaps)}% of the ride missing`);
  }
}
// quieter: never more on busy roads than the usual way
r = await call('plan', { a, b, mode: 'cycle' }); const usual = r.out.options[0]; r = await call('plan', { a, b, mode: 'cycle', goal: 'quiet', mins: 10 });
const qt = r.out.options && r.out.options.find((x) => x.name.startsWith('Quietest')); check(qt && (qt.metres * qt.busy) <= usual.metres * usual.busy + 100 * 50, `quieter: ${qt && `${qt.busy}% busy, ${Math.round(qt.secs / 60)} min`}, usually ${usual.busy}%, ${Math.round(usual.secs / 60)} min (${r.ms} ms)`);
// leaning towards new streets: a "Most new streets" option when one fits in the extra 10 minutes (in hills it may not)
r = await call('plan', { a, b, mode: 'cycle', goal: 'new', mins: 10 }); check(r.out.options && r.out.options.length > 0, `new streets: ${r.out.options && r.out.options.map((x) => `${x.name} new ${x.new} m`).join(' | ')}`);
// the fastest and the shortest are facts: nothing else on offer beats them, and marking their roads as bad changes neither
{
  let off = 0; let n = 0; const has = (os, w) => os.find((x) => x.name.toLowerCase().includes(w));
  for (const o of [{ mode: 'cycle' }, { mode: 'cycle', light: 'dark', hills: 'avoid' }, { mode: 'cycle', bike: 'ebike' }, { mode: 'walk' }]) {
    const os = (await call('plan', { a, b, ...o })).out.options; const f = has(os, 'fastest'); const s = has(os, 'shortest'); n++;
    if (!f || !s || Math.min(...os.map((x) => x.secs)) < f.secs - 46 || Math.min(...os.filter((x) => x.push <= s.push).map((x) => x.metres)) < s.metres - 61) { off++; console.log('     beaten:', JSON.stringify(o), JSON.stringify(os.map((x) => [x.name, x.secs, x.metres, x.push]))); }
    const again = (await call('plan', { a, b, ...o, marks: [{ k: 'road', lines: [f.line, s.line] }, ...[f, s].map((x) => ({ k: 'junction', ll: x.line[x.line.length >> 1] }))] })).out.options;
    if (Math.min(...again.map((x) => x.secs)) > f.secs + 46 || Math.min(...again.map((x) => x.metres)) > s.metres + 61) { off++; console.log('     changed by marks:', JSON.stringify(o), JSON.stringify(again.map((x) => [x.name, x.secs, x.metres]))); }
  }
  check(!off, `fastest and shortest, ${n} ways of going: nothing beats them, and marks don't change them`);
}
// an e-bike there with the end on foot: at a bay where bays are known, anywhere where they aren't
{
  const ride = (await call('plan', { a, b, mode: 'cycle', bike: 'ebike', one: true })).out.options[0].secs; const walk = (await call('plan', { a, b, mode: 'walk', one: true })).out.options[0].secs; const by = Math.round((ride + walk) / 2 + 300);
  const go = async (bays) => (await call('plan', { a, b, mode: 'cycle', bike: 'ebike', by, bays })).out.options[0]; const m = (p, q) => Math.hypot((p[1] - q[1]) * 111195, (p[0] - q[0]) * 111195 * Math.cos((p[1] * Math.PI) / 180));
  const free = await go([]);
  if (walk < 900 || !free.change) check(walk < 900 || free.onfoot || /^Ride all/.test(free.name), `walking the end: too short a trip to try (${free.name})`);
  else {
    const at = free.change.ll; const far = await go([[at[0], at[1] + 0.02, 1]]); const line = plan.line.filter((_, i) => i % 6 === 0).map(([x, y]) => [x, y, 1]); const near = await go([[at[0] + 0.0004, at[1] + 0.0003, 1], ...line]);
    check(free.change.bay === false && free.secs <= by, `no bays known: anywhere, ride ${Math.round(free.change.ride / 60)} walk ${Math.round(free.change.walk / 60)} min`); check(far.change && far.change.bay === false, 'one bay, two kilometres off: still anywhere');
    check(near.change && (near.change.bay ? Math.min(...[...line, at].map((q) => m(q, near.change.ll))) < 130 : Math.min(...line.map((q) => m(q, near.change.ll))) > 400), `bays all along: at ${near.change && near.change.bay ? 'one of them' : 'a street well away from them'}`);
  }
}
// learning: someone who always goes the shortest way. It comes round to it, the fastest and shortest stay put, and it can be undone
{
  const at = (l) => new Int32Array(l.flatMap(([x, y], i) => { const [x0, y0] = i ? l[i - 1] : [x, y]; const n = i ? Math.max(1, Math.ceil(Math.hypot((y - y0) * 111195, (x - x0) * 75000) / 10)) : 1; return Array.from({ length: n }, (_, k) => [Math.round((y0 + ((y - y0) * (k + 1)) / n) * 1e6), Math.round((x0 + ((x - x0) * (k + 1)) / n) * 1e6)]).flat(); }));
  const ask = async () => (await call('plan', { a: from, b: to_, mode: 'cycle', light: 'light' })).out.options; const find = (os, w) => os.find((x) => x.name.toLowerCase().includes(w)); const pts = (l) => new Set(l.map(String)); const share = (x, s) => x.line.filter((q) => s.has(String(q))).length / x.line.length;
  // a trip long enough to say something: the two places searched for may be next door
  let [from, to_] = [a, b]; const apart = (p, q) => Math.hypot((p[0] - q[0]) * 111195, (p[1] - q[1]) * 75000);
  if (apart(a, b) < 2500) for (const q of ['kirche', 'church', 'schule', 'school', 'bahnhof', 'station', 'hotel', 'park']) for (const x of (await call('find', { q, near: a, n: 8 })).out) if (apart(a, [x.lat, x.lon]) > apart(a, to_) && apart(a, [x.lat, x.lon]) < 8000 && (await call('plan', { a, b: [x.lat, x.lon], mode: 'cycle', one: true })).out.options) to_ = [x.lat, x.lon];
  await call('learnt', {}); const was = await ask(); const mine = find(was, 'shortest'); const S = pts(mine.line); let last = null; let ms = 0; let seen = [];
  for (let k = 0; k < 6; k++) { last = await call('learn', { track: at(mine.line), mode: 'cycle', dark: false, w: 1 }); ms = Math.max(ms, last.ms); seen.push(share((await ask())[0], S)); }
  check(!last.out.error && seen[5] > Math.min(0.85, share(was[0], S) + 0.1), `learning: best for you was ${Math.round(100 * share(was[0], S))}% your way, after six rides ${seen.map((x) => Math.round(100 * x)).join(', ')}% (${ms} ms a ride)`);
  const now = await ask(); check(Math.abs(find(now, 'fastest').secs - find(was, 'fastest').secs) <= 46 && Math.abs(find(now, 'shortest').metres - mine.metres) <= 61, 'and the fastest and shortest are as they were');
  const keep = (await call('unlearn', { ys: [], ns: [], d: [], w: 0 })).out; await call('learnt', {}); await call('learnt', keep); check(JSON.stringify((await ask()).map((x) => x.metres)) === JSON.stringify(now.map((x) => x.metres)), `kept and put back: the same routes, ${JSON.stringify(keep).length} letters`);
  await call('learnt', {}); const one = await call('learn', { track: at(mine.line), mode: 'cycle', dark: false, w: 1 }); await call('unlearn', one.out.undo); check(JSON.stringify((await ask()).map((x) => x.metres)) === JSON.stringify(was.map((x) => x.metres)), 'one ride called off: as if it never was');
  await call('speed', { cycle: 1.25, walk: 1, ebike: 1 }); const slow = (await ask())[0]; check(Math.abs(slow.secs / was[0].secs - 1.25) < 0.01 && slow.metres === was[0].metres, 'a slower rider: longer times, the same way'); const f = (await call('learn', { track: at(mine.line), mode: 'cycle', taste: false })).out; check(f.secs > 0 && !f.all, 'a ride for speed only teaches no taste'); await call('learnt', {});
}
// marks: every piece of a marked road is found again (however it bends), it costs more to use, and nothing's left behind after
{
  const L = plan.line; const spots = [0.2, 0.4, 0.5, 0.6, 0.8].map((f) => L[Math.floor(f * (L.length - 1))]); let found = 0; let lost = 0;
  for (const [lo, la] of spots) {
    const s = (await call('street', [la, lo])).out; if (s.error) { lost++; continue; }
    const len = (o) => { const S = new Set(s.lines.flat().map(String)); return o.line.filter((p) => S.has(String(p))).length; };
    const kept = (await call('plan', { a, b, mode: 'cycle', marks: [{ k: 'road', lines: s.lines }] })).out.options;
    found++; if (len(kept[0]) > len(plan)) lost++;
    const m = globalThis.marksOn(s.lines); if (m < s.lines.length) { lost++; console.log(`     ${s.name}: ${m} of ${s.lines.length} pieces`); }
  }
  check(found >= 4 && !lost, `bad roads: ${found} of ${spots.length} spots, every piece matched`);
  r = await call('plan', { a, b, mode: 'cycle' }); check(r.out.options[0].secs === plan.secs && r.out.options[0].metres === plan.metres, 'and gone again: the same plan as before');
}
r = await call('plan', { a: [0, 0], b, mode: 'cycle' }); check(!!r.out.error, `outside the map: "${r.out.error}"`);
// a route pulled through a point on another way: goes there, keeps its turns, and doesn't call it a stop
{
  await call('learnt', null); const os = (await call('plan', { a, b, mode: 'cycle' })).out.options; const alt = os[os.length - 1]; const mid = alt.line[alt.line.length >> 1]; const via = [[mid[1], mid[0]]];
  const o = (await call('plan', { a, b, via, shape: [1], mode: 'cycle' })).out; const x = o.options && o.options[0]; const hyp = (p, q) => Math.hypot((p[0] - q[0]) * 111195 * Math.cos((q[1] * Math.PI) / 180), (p[1] - q[1]) * 111195);
  check(x && x.pulls.length === 1 && !x.steps.some((s) => s.kind === 'stop') && x.line.some((q) => hyp(q, x.pulls[0].ll) < 2) && hyp(x.pulls[0].ll, mid) < 120, `pulled through a point: ${x ? `${(x.metres / 1000).toFixed(1)} km, ${x.steps.length} steps, ${o.options.map((y) => y.name).join(' | ')}` : o.error}`);
  const two = (await call('plan', { a, b, via: [via[0], [(a[0] + b[0]) / 2 + 0.003, (a[1] + b[1]) / 2]], shape: [1, 0], mode: 'cycle' })).out.options[0]; check(two.pulls.length === 1 && two.stops.length === 1 && two.pulls[0].m < two.stops[0].m, 'and with a stop after it: one of each, in order');
  // each way it offers, drawn and handed back as a line from somewhere else, comes out as the same route
  const off = (l, m) => { const c = Math.cos((a[0] * Math.PI) / 180) * 111195; let far = 0; let n = 0; for (const u of l) { let d = Infinity; for (let i = 1; i < m.length; i++) { const [p, q] = [m[i - 1], m[i]]; const ax = (q[0] - p[0]) * c; const ay = (q[1] - p[1]) * 111195; const bx = (u[0] - p[0]) * c; const by = (u[1] - p[1]) * 111195; const L = ax * ax + ay * ay; const t = L ? Math.max(0, Math.min(1, (bx * ax + by * ay) / L)) : 0; d = Math.min(d, Math.hypot(bx - ax * t, by - ay * t)); } if (d > 45) n++; far = Math.max(far, d); } return [Math.round(far), n / l.length]; };
  const loops = (await call('loop', { a, mins: 90, mode: 'cycle' })).out.options; let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  for (const [what, l] of [...os.slice(0, 5).map((y) => [y.name, y.line]), ...loops.map((y) => [`round trip: ${y.name}`, y.line]), ['Best for you, with GPS wobble', os[0].line.map(([x_, y_]) => [x_ + rnd() * 1.2e-4, y_ + rnd() * 1e-4])]]) {
    const f = (await call('follow', { line: l, mode: 'cycle' })); const g = f.out; if (g.error) { check(false, `follow ${what}: ${g.error}`); continue; }
    const r2 = (await call('plan', { a: g.a, b: g.b, via: g.through, shape: g.through.map(() => 1), mode: 'cycle' })).out; const y = r2.options && r2.options[0]; const [far, share] = y ? off(y.line, l) : [0, 1]; const [, back] = y ? off(l, y.line) : [0, 1];
    check(y && share < 0.04 && back < 0.04, `follow "${what}": ${g.through.length} points, ${f.ms} ms, ${y ? `${Math.round(100 * share)}% and ${Math.round(100 * back)}% apart, ${far} m at most` : r2.error}`);
  }
  check(!!(await call('follow', { line: [[0, 0], [0.01, 0.01]], mode: 'cycle' })).out.error, 'a line from another part of the world: says so');
}
{ // slow zones: the list is sound, and one with its own speed goes by that, not by 13 km/h
  const z = JSON.parse(readFileSync(join(root, 'web', 'slowzones.json'))); check(z.every((q) => q.name && q.ring.length > 2 && (q.v === undefined || (q.v >= 8 && q.v <= 25))), `slow zones: ${z.length} outlines, all sound`);
  const w = 0.3; const ring = [[a[1] - w, a[0] - w], [a[1] + w, a[0] - w], [a[1] + w, a[0] + w], [a[1] - w, a[0] + w]]; const secs = async (v) => (await call('plan', { a, b, mode: 'cycle', bike: 'ebike', one: true, marks: v ? [{ k: 'zone', ring, v: v === 1 ? undefined : v }] : [] })).out.options[0].secs;
  const [unset, v13, v21] = [await secs(1), await secs(13), await secs(21)]; check(unset === v13 && v21 !== v13, `everywhere slow: ${unset} s with no speed given, ${v13} s at 13 km/h, ${v21} s at 21`);
}
console.log(bad ? `${bad} failed` : 'all good'); process.exit(bad ? 1 : 0);
