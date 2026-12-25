/* Ride a hire e-bike, then walk as much of the way as still gets you there on time. Give the time to be there and the plan
   says where to leave the bike (planBy() in offline.js picks a bay, or any street where there's no bay data). While you ride it keeps an eye on the clock: running
   late moves the spot further on, running early brings it closer. */
const byLeft = () => (S.by ? Math.max(0, Math.round((S.by - Date.now()) / 1000)) : undefined);
// the next time the clock says this
function byFrom(t) { const m = /^(\d{1,2}):(\d{2})$/.exec(t || ''); if (!m) return null; const d = new Date(); const at = new Date(d.getFullYear(), d.getMonth(), d.getDate(), +m[1], +m[2]); if (at <= d) at.setDate(at.getDate() + 1); return +at; }
function showBy() {
  const on = SET.mode === 'ebike' && S.to && !S.to.loop; $('by').hidden = !on; if (!on) return; if (S.by && S.by < Date.now()) S.by = null;
  $('by-t').value = S.by ? clock(S.by) : ''; $('by-show').textContent = S.by ? clock(S.by) : 'Set time'; $('by').classList.toggle('on', !!S.by); $('by-x').hidden = !S.by; if (!S.by) $('by-say').textContent = 'Be there by a time, and walk what you can';
}
function byWords(r) {
  if (!S.by) return; const o = r.options[0]; const c = o.change; const at = clock(S.by); const spare = byLeft() - o.secs;
  $('by-say').textContent = r.by && r.by.late ? `About ${fmtMin(r.by.late)} min late, even riding` : c ? `Walk the last ${fmtMin(c.walk)}${c.walk < 3600 ? ' min' : ''}, there by ${at}` : o.onfoot ? (spare > 600 ? `Time to walk it all. Leave by ${clock(S.by - o.secs * 1000 - 180000)}` : 'Time to walk it all') : 'No time to walk. Ride all the way';
}
$('by-t').addEventListener('change', (e) => { const t = byFrom(e.target.value); if (t === (S.by || null)) return; S.by = t; log('tap', { b: 'arrive by', mins: t && Math.round((t - Date.now()) / 60000) }); showBy(); plan(); });
$('by-t').onclick = (e) => { try { e.target.showPicker(); } catch { /* it opens by itself, then */ } };
$('by-x').onclick = () => { S.by = null; log('tap', { b: 'arrive by off' }); showBy(); plan(); };

// the seconds the plan gives for the first m metres: walking goes at its own pace, and leaving the bike takes a moment
function planSecs(o, m) {
  const c = o.change; if (!c) return (o.secs * m) / o.metres;
  return m <= c.m ? (c.ride * m) / Math.max(1, c.m) : c.ride + c.park + (c.walk * (m - c.m)) / Math.max(1, o.metres - c.m);
}
// a request part way through a trip: on foot once the bike's left, else with the time there is now
function onward(body) { const n = S.nav; const b = { ...body }; if (n && n.onfoot) { b.mode = 'walk'; delete b.bike; delete b.by; b.goal = 'usual'; } else if (b.by) b.by = byLeft(); return b; }
const changeMk = new maplibregl.Marker({ element: (() => { const d = el('div', 'flag s walk'); d.append(icon('walk')); return d; })() });
function showChange(o) { if (o && o.change) changeMk.setLngLat(o.change.ll).addTo(map); else changeMk.remove(); }
// where the bike's left, by name: "Leave the bike near Acre Lane"
async function nameChange(o) {
  const c = o.change; if (!c || c.name !== undefined) return; c.name = ''; let n = ''; try { n = await nearName({ lat: c.ll[1], lon: c.ll[0] }); } catch { /* */ } if (!n || /^Point on/.test(n)) return; c.name = n.replace(/^Near /, '');
  const s = o.steps.find((x) => x.change); if (s) s.text = `Leave the bike ${c.bay ? 'in the bay ' : ''}near ${c.name}, then walk`; if (S.res && S.res.options.includes(o)) { const i = S.res.options.indexOf(o); const e = document.querySelector(`#cards .sub[data-i="${i}"]`); if (e) cardSub(e, o); }
}
const changeSub = (o) => { const c = o.change; return `Ride ${fmtMin(c.ride)}, walk ${fmtMin(c.walk)} · arrive ${clock(Date.now() + o.secs * 1000)} · ${c.name ? `${c.bay ? 'bay' : 'leave it'} near ${c.name}` : c.bay ? 'at a bay' : 'park anywhere there'}`; };
const walkWords = (o, m) => { const s = (o.change.walk * (o.metres - m)) / Math.max(1, o.metres - o.change.m); const k = Math.max(1, Math.round(s / 60)); return `${k} minute${k === 1 ? '' : 's'}`; };
// off the bike: the rest is on foot, along the same line
function footNow(why) {
  const n = S.nav; if (!n || n.onfoot) return; n.onfoot = true; n.footAt = Date.now(); n.act = 0; if ('due' in n) n.due = 0; else n.plan = 0; log('on foot', { why, m: Math.round(n.m) }); showChange(null); keepNav(); $('nm-walk').hidden = true;
  if (why === 'there') { const t = `Leave the bike here. It's a ${walkWords(n.o, n.m)} walk from here`.replace(/(\d+) minutes? walk/, '$1 minute walk'); say(t); toast(`${n.o.change.bay ? 'Leave the bike in the bay' : 'Leave the bike here'}. Then ${walkWords(n.o, n.m)} on foot`, 9000); if (SET.buzz) N.buzz('60,80,60,80,200'); }
}
$('nm-walk').onclick = () => { log('tap', { b: 'walk from here' }); navMore(false); footNow('button'); navReplan([], 'walk', 'On foot from here'); };
// is the spot still right for the time? Looked at every couple of minutes, not once it's close
let byAt = 0; let byBusy = false;
async function byCheck(p) {
  const n = S.nav; const o = n.o; if (!S.by || !o.change || n.onfoot || !n.going || byBusy || n.asking || n.offSince || Date.now() - byAt < 120000 || o.change.m - n.m < 350) return; byAt = Date.now();
  const spare = byLeft() - (o.change.ride - planSecs(o, n.m)) * paceNow(n) - o.change.park - o.change.walk; const late = spare < 45; if (!late && spare < 540) return;     // it aims to be 3 minutes early: under 45 seconds is cutting it fine, over 9 minutes is walking missed
  byBusy = true;
  try {
    const keep = navStopsAhead().map((x) => x.p).filter(Boolean); const r = await (window.planBoth || api)('/api/plan', { ...onward(S.plan.body), loop: undefined, mins: undefined, a: [p.la, p.lo], via: keep.map((x) => [x.lat, x.lon]), shape: undefined }); if (S.nav !== n || n.o !== o || n.onfoot || r.error || !r.options) return;
    const q = r.options[0]; const moved = q.change ? dist(q.change.ll, o.change.ll) : Infinity; if (moved < 200) return; nameStops(r.options, keep); n.left = keep; await nameChange(q); if (S.nav !== n || n.o !== o) return;
    Object.assign(n, { o: q, c: cumul(q.line), i: 1, m: 0, said: {}, offSince: 0, pos: n.pos ? { ...n.pos, on: false } : null }); setSrc('route', feats(q)); setSrc('turns', turnsOf(q)); showChange(q); showStep(); keepNav();
    say(!q.change ? (q.onfoot ? 'There is time to walk from here' : 'Running late. Ride all the way') : late ? `Running late, so ride on a bit. Leave the bike ${q.change.name ? `near ${q.change.name}` : 'further on'}` : `Time to walk further. Leave the bike ${q.change.name ? `near ${q.change.name}` : 'sooner'}`); log('bike spot moved', { late, metres: Math.round(moved) });
  } catch (e) { log('by check failed', { e: String(e) }); } finally { byBusy = false; }
}
