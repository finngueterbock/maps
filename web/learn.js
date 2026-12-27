/* Learning from your rides, all on the phone. After each one the planner (learnFrom() in offline.js) compares the streets you
   took with the ones it would have said. This decides what a ride can teach:
   - one where you went for the best way, or just rode: what you like, and how fast you go
   - one where you picked the fastest or shortest, or asked for quiet, new streets or parks: how fast you go. You wanted that
     for that trip, which says nothing about what you usually like
   - a walk: how fast you walk
   You can call off the last lesson ("Just this once"), see what it's learned, turn it off or start again (Settings). */
const LKEY = 'maps.learn';
const LVER = 2;     // how streets are remembered. Another number: what was learned is worked out again from the rides
const LEARN = (() => { const l = { v: LVER, on: true, did: {}, n: 0, all: null, speed: { cycle: [], ebike: [], walk: [] }, last: null }; try { const k = JSON.parse(localStorage.getItem(LKEY) || '{}'); return Object.assign(l, k.v === LVER ? k : { on: k.on !== false }); } catch { return l; } })();
const learnSave = () => { try { localStorage.setItem(LKEY, JSON.stringify(LEARN)); } catch (e) { log('learning not kept', { e: String(e) }); } };
// how fast you go against the plan: the middle of the last twenty, pulled towards the plan's until there are a few
function speedOf(mode) { const a = [...(LEARN.speed[mode] || [])].sort((x, y) => x - y); if (!a.length) return 1; const m = a[a.length >> 1]; return Math.max(0.7, Math.min(1.5, (a.length * m + 3) / (a.length + 3))); }
const speeds3 = () => (LEARN.on ? { cycle: speedOf('cycle'), ebike: speedOf('ebike'), walk: speedOf('walk') } : null);
// what's been learned goes to the worker with the map, before anything's planned
let learnWith = null;
async function learnReady() { const w = await OFF.w; if (!w || learnWith === OFF.loaded.route) return; learnWith = OFF.loaded.route; const on = LEARN.on && !(window.srvKnows && srvKnows()); await offCall('learnt', { on, ...(LEARN.all || {}), speed: on ? speeds3() : null }); }
// seconds on the way, without the long stops (a shop, a chat): the plan has its own time for red lights
function wayTime(p) { let t = 0; let i = 0; while (i < p.length - 1) { let j = i; while (j < p.length - 1 && dist([p[i].lo, p[i].la], [p[j + 1].lo, p[j + 1].la]) < 18) j++; const s = (p[j].t - p[i].t) / 1000; if (s > 90) { t += 30; i = Math.max(j, i + 1); } else { t += (p[i + 1].t - p[i].t) / 1000; i++; } } return t; }
// what a ride can teach, from how it was started: { mode, taste, w, direct, why }
function lesson(meta, first) {
  const mode = meta.mode === 'walk' || meta.bike === 'walk' ? 'walk' : meta.mode === 'ebike' ? 'ebike' : 'cycle'; const name = (first && first.name) || (meta.option && meta.option.name) || '';
  if (mode === 'walk') return { mode, taste: false }; if (meta.kind !== 'nav') return { mode, taste: true, w: 0.5, direct: true };      // recorded without a route: no telling what you were after, so half as much
  if (/^(fastest|shortest)/i.test(name)) return { mode, taste: false, why: name.split(',')[0].toLowerCase() }; if ((meta.goal && meta.goal !== 'usual') || /^loop|^most (new|park)|^quietest/i.test(name)) return { mode, taste: false, why: 'other' };
  return { mode, taste: true, w: 1, direct: true };
}
const learningNow = new Set();     // rides being learned from this minute: the catch-up below mustn't count one twice
async function learnRide(id, pts, meta, first) {
  if (!LEARN.on || (window.srvKnows && srvKnows()) || !id || LEARN.did[id] || learningNow.has(id) || !DATA.have) return null; learningNow.add(id);
  try { return await learnOne(id, pts, meta, first); } finally { learningNow.delete(id); }
}
async function learnOne(id, pts, meta, first) {
  const how = lesson(meta || {}, first); const p = rideOnly(trimEnds(pts), how.mode); if (p.length < 20) return null; if (how.mode !== 'walk' && ridingFrom(p) < 0) { LEARN.did[id] = 1; learnSave(); log('learn', { id, error: 'never rode' }); return null; } if (!(await offLoad('route'))) return null; await offBeen(); await learnReady();
  const r = await offCall('learn', { track: trackOf(slimLine(p.map((q) => [q.lo, q.la]))), dark: sunAlt(p[0].t) < -4, ...how }); const o = r.out; LEARN.did[id] = 1;
  if (!o || o.error) { learnSave(); log('learn', { id, error: o && o.error }); return null; }
  const s = wayTime(p) / Math.max(60, o.secs); if (o.metres > 800 && s > 0.5 && s < 2) { const a = LEARN.speed[how.mode]; a.push(+s.toFixed(3)); if (a.length > 20) a.shift(); }
  if (o.all) { LEARN.all = o.all; LEARN.n++; LEARN.last = { id: String(id), undo: o.undo }; } learnSave(); await offCall('speed', speeds3()); log('learn', { id, ms: r.ms, taste: !!o.all, apart: o.apart, speed: +s.toFixed(2), why: how.why }); return { ...o, how };
}
// on the card after a ride: what it took from it, and a way to say that wasn't you
function learnCard(o) {
  const e = $('done-learn'); e.hidden = true; if (!o) return; const t = e.querySelector('span'); const b = $('learn-undo'); b.hidden = true;
  if (!o.all) { if (!o.how.why) return; t.textContent = o.how.why === 'other' ? "Not your usual kind of trip, so it won't change your taste" : `You went for the ${o.how.why}, so it won't change your taste`; }
  else if (o.apart >= 0.2 && o.took && o.notTook) { t.textContent = `Learned: ${o.took} over ${o.notTook}`; b.hidden = false; } else if (o.apart >= 0.2) { t.textContent = 'Learned from the way you went'; b.hidden = false; } else return;
  e.hidden = false;
}
$('learn-undo').onclick = async () => { const u = LEARN.last; $('done-learn').hidden = true; if (!u) return; const r = await offCall('unlearn', u.undo); if (r.out && !r.out.error) { LEARN.all = r.out; LEARN.n = Math.max(0, LEARN.n - 1); LEARN.last = null; learnSave(); toast("Forgotten. It won't change your routes"); log('unlearned', {}); } };
// how you rated it. Only where it was about what you like, and the streets only if you kept to them
async function learnRating(c, first, meta, said, why) {
  if (!LEARN.on || srvKnows() || !DATA.have) return; const how = lesson(meta || {}, first); if (how.mode === 'walk' || (!said && !why.length)) return; const streets = how.taste && first && c && c.same >= 70 && c.metres > 800;
  if (!(await offLoad('route'))) return; await learnReady(); const r = await offCall('rate', { verdict: said, why, track: streets ? trackOf(first.line) : null }); if (r.out && !r.out.error) { LEARN.all = r.out; LEARN.last = null; learnSave(); log('rated', { said, why }); }
}
// rides from before it could learn, oldest first, a few at a time while nothing else is going on
async function learnPast() {
  if (!LEARN.on || !DATA.have || S.nav || S.ride || !(await offLoad('route')) || srvKnows()) return; const todo = onFoot(await rideList()).filter((r) => !LEARN.did[r.id] && r.line && r.line.some(inside)).sort((a, b) => a.t - b.t).slice(-200); if (!todo.length) return; let n = 0;
  for (const r of todo) {
    if (S.nav || S.ride || !LEARN.on || document.hidden) break; let meta = null; let pts = null; try { const raw = JSON.parse(N.ride(r.id)); meta = raw.find((x) => x.type === 'start'); pts = raw.filter((p) => Number.isFinite(p.la) && (p.acc || 0) < 40); } catch { /* only its line is left */ }
    if (!pts || pts.length < 20) pts = r.line.map(([lo, la], i) => ({ lo, la, t: r.t + (r.secs * 1000 * i) / Math.max(1, r.line.length - 1) })); try { if (await learnRide(r.id, pts, meta || { mode: r.mode, kind: 'free' })) n++; } catch (e) { log('learn failed', { e: String(e) }); LEARN.did[r.id] = 1; } await new Promise((ok) => setTimeout(ok, 150));
  }
  LEARN.last = null; learnSave(); if (n) log('learned from past rides', { n });
}
setTimeout(() => { learnPast().catch((e) => log('learn failed', { e: String(e) })); }, 15000);

/* ---------- in Settings: what it's learned ---------- */
const TASTES = [[0, "You don't mind main roads", 'You keep off main roads'], [1, 'You use bike and bus lanes on main roads', 'Even with a lane, you keep off main roads'], [3, 'You like quiet streets', "Quiet streets don't tempt you"], [4, 'You use paths', 'You keep off paths'], [5, 'You go for bike lanes and signed routes', "You don't go out of your way for bike lanes"], [6, 'You like parks', "You don't bother with parks"], [7, "Hills don't put you off", 'You go round hills']];
function tasteWords() { const d = (LEARN.all && LEARN.all.d) || []; return TASTES.map(([i, less, more]) => [Math.abs(d[i] || 0), (d[i] || 0) < 0 ? less : more]).filter((x) => x[0] >= 0.08).sort((a, b) => b[0] - a[0]).slice(0, 4).map((x) => x[1]); }
function fillLearn() {
  const theirs = srvKnows(); $('learn-here').hidden = theirs; $('learn-there').hidden = !theirs; $('learn-there').textContent = `Your map data comes from ${SRV.name || 'your server'}, with your rides already in it. The phone doesn't learn on top, or each ride would count twice.`;
  $('learn').checked = LEARN.on; const n = LEARN.n; const w = LEARN.on ? tasteWords() : []; for (const [m, a, b] of [['cycle', 'ride', ''], ['ebike', 'ride', ' on an e-bike'], ['walk', 'walk', '']]) { const p = Math.round((1 / speedOf(m) - 1) * 100); if (LEARN.on && (LEARN.speed[m] || []).length >= 3 && Math.abs(p) >= 3) w.push(`You ${a} ${Math.abs(p)}% ${p > 0 ? 'faster' : 'slower'}${b} than it first guessed`); }
  $('learn-n').textContent = !LEARN.on ? 'Off. Routes are the same for everyone' : n ? `From ${n} ${n === 1 ? 'ride' : 'rides'}, on this phone only` : 'From your next ride. It stays on this phone';
  $('learn-list').replaceChildren(...w.map((x) => el('li', '', x))); $('learn-none').hidden = !LEARN.on || !!w.length; $('learn-none').textContent = n ? 'Which streets you like, so far. More as you ride' : 'Ride the way you like. Next time it says more of the same'; $('learn-reset').hidden = !n && !Object.values(LEARN.speed).some((a) => a.length);
}
async function learnTell() { learnSave(); fillLearn(); learnWith = null; if (OFF.loaded.route) await learnReady(); }
$('learn').onchange = (e) => { LEARN.on = e.target.checked; log('setting', { learn: LEARN.on }); learnTell(); if (LEARN.on) learnPast().catch(() => {}); };
$('learn-reset').onclick = () => { const was = JSON.stringify(LEARN); const put = (l) => { Object.assign(LEARN, l); learnTell(); }; put({ n: 0, all: null, speed: { cycle: [], ebike: [], walk: [] }, last: null }); log('learning reset', {}); toast('Started again. Your rides are still there', 6000, 'Undo', () => put(JSON.parse(was))); };
