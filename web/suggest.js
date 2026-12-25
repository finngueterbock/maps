/* A trip you might be about to make, on a card above the search bar: tap it to plan it, or tap Quieter, Scenic or Fastest to
   plan it that way. It goes by where you are, the time, your saved places and the trips you repeat, all on the phone.
   Settings turns it off. */
const HERE = 400;                 // metres that still count as being at a place
let sugAt = null; let sugKey = '';
const apart = (p, q) => dist([p.lon, p.lat], [q.lon, q.lat]);
const weekend = (d) => d.getDay() % 6 === 0;
// what to suggest at a time and a place, or null. First what you usually do from here about now, then the commute, then the way home
function likely(now, me, list, saved) {
  const home = saved.find((p) => p.cat === 'home'); const work = saved.find((p) => p.cat === 'work'); const off = sugOff();
  const ok = (p) => p && apart(me, p) > HERE && apart(me, p) < 30000 && !(off.key === keyOf(p) && +now < off.until);
  const t = trips(list); const usual = (g) => about(middle(g.rides.map((r) => r.secs)));
  const from = (r) => !isLoop(r) && dist(lo(r.a), [me.lon, me.lat]) < HERE;
  const often = new Map(); const at = leftAt({ t: +now });
  for (const r of list) if (sortOf(r) !== 'other' && from(r) && now - r.t < 60 * 86400000 && r.t < +now && weekend(new Date(r.t)) === weekend(now) && Math.abs(leftAt(r) - at) <= 60) { const g = t.of.get(r.id); often.set(g, (often.get(g) || 0) + 1); }
  for (const [g, n] of [...often].sort((a, b) => b[1] - a[1])) {
    if (n < 2) break; const end = { lat: g.at.b[0], lon: g.at.b[1] };
    const p = saved.filter((x) => apart(x, end) < 250).sort((x, y) => apart(x, end) - apart(y, end))[0] || end;
    if (ok(p)) return { to: p, g, walk: g.walk, why: `You often go about now · ${usual(g)}` };
  }
  const time = (p) => { const g = t.all.find((x) => !x.walk && from(x.at) && dist(lo(x.at.b), [p.lon, p.lat]) < 250); return g ? ` · ${usual(g)}` : ''; };
  const m = now.getHours() * 60 + now.getMinutes();
  if (ok(work) && home && apart(me, home) <= HERE && !weekend(now) && m >= 390 && m < 600) return { to: work, why: `Off to work?${time(work)}` };
  const go = usually(now, me, saved, 1)[0]; if (go && go.soon >= 1 && ok(go)) return { to: go, why: go.why };
  if (ok(home)) return { to: home, why: `Heading back?${time(home)}` };
  return null;
}
// the places you go most, by the hours you're there in the next couple of hours of this day of the week. Only with a server that knows (week.json)
function usually(now, me, saved, n = 3) {
  const W = (window.srvSaved && SRV.week) || []; const h = ((now.getDay() + 6) % 7) * 24 + now.getHours(); const out = [];
  for (const p of W) {
    const w = p.week || []; if (w.length !== 168) continue; const d = apart(me, p); if (d < HERE || d > 25000) continue; const soon = w[(h + 1) % 168] + w[(h + 2) % 168] + 0.5 * w[h]; let daily = 0; for (let k = 0; k < 7; k++) for (const j of [1, 2]) daily += w[(k * 24 + now.getHours() + j) % 168];
    const score = soon + (0.3 * daily) / 7; if (score < 0.5) continue; const named = saved.filter((x) => apart(x, p) < 120).sort((x, y) => apart(x, p) - apart(y, p))[0];
    out.push({ name: (named && named.name) || p.name || 'A place you go', cat: (named && named.cat) || '', kind: 'Saved', lat: p.lat, lon: p.lon, metres: d, score, soon, why: soon >= 1 ? `${now.toLocaleDateString('en-GB', { weekday: 'long' })}s around now` : 'Often around this time' });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, n);
}
const keyOf = (p) => `${p.lat.toFixed(3)},${p.lon.toFixed(3)}`;
function sugOff() { try { return JSON.parse(localStorage.getItem('maps.sugoff') || '{}'); } catch { return {}; } }
async function suggest(now = new Date()) {
  const me = S.me && (S.me.acc || 0) < 200 ? { lat: S.me.la, lon: S.me.lo } : null; let s = null;
  if (SET.sugs && DATA.have && me && !S.nav && !S.ride) { sugAt = me; try { s = likely(now, me, await rideList(), S.saved); } catch (e) { log('suggest failed', { e: String(e) }); } }
  const key = s ? `${keyOf(s.to)} ${s.why}` : ''; if (key === sugKey) return; sugKey = key;
  if (s && !s.to.name) { const name = await endName(s.g, 'b'); if (key !== sugKey) return; s.to = { name, kind: 'Place', ...s.to }; }
  $('sug').hidden = !s; dockSize(); if (!s) return;
  $('sug-name').textContent = s.to.name; $('sug-why').textContent = `${s.why}${s.walk ? ' walk' : ''}`; $('sug-ico').replaceChildren(icon(CAT_IC[s.to.cat] || 'clock'));
  const go = (how) => async () => {
    log('tap', { b: 'suggested', how }); S.from = null; S.stops = []; S.to = s.to; SET.mode = s.walk ? 'walk' : FRESH.mode; SET.goal = STYLE[how] ? how : FRESH.goal; save(); showBays();
    await plan(); if (how !== 'fast' || !S.res || S.to !== s.to) return;
    const k = S.res.options.findIndex((o) => /fastest/i.test(o.name)); if (k > 0) choose(k, true);
  };
  $('sug-go').onclick = go('usual'); for (const b of $('sug-how').children) b.onclick = go(b.dataset.how);
  $('sug-x').onclick = () => { localStorage.setItem('maps.sugoff', JSON.stringify({ key: keyOf(s.to), until: Date.now() + 3 * 3600000 })); log('tap', { b: 'not that' }); suggest(); toast('Hidden for now', 5000, 'Stop suggesting', () => { SET.sugs = false; $('sugs').checked = false; save(); log('setting', { sugs: false }); suggest(); }); };
}
// again when you've moved, and every minute as the time goes by
function suggestMoved() { if (!sugAt || !S.me || apart(sugAt, { lat: S.me.la, lon: S.me.lo }) > 150) suggest(); }
setInterval(() => { if (!document.hidden && !S.away) suggest(); }, 60000);
$('sugs').checked = SET.sugs; $('sugs').onchange = () => { SET.sugs = $('sugs').checked; save(); log('setting', { sugs: SET.sugs }); suggest(); };
