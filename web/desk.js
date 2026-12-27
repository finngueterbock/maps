/* The desktop site: what a computer has that the phone doesn't. Getting your rides from the phone (a QR code), sending a route
   back (another), pulling a route about with the mouse, and GPX files in and out. The layout is at the end of maps.css. */
// a GPX file's points, or a route's: [{ la, lo, t, alt }]
function gpxOf(pts, name, kind) {
  const x = (t) => String(t).replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`); const row = (p) => `<trkpt lat="${p.la.toFixed(6)}" lon="${p.lo.toFixed(6)}">${Number.isFinite(p.alt) ? `<ele>${p.alt.toFixed(1)}</ele>` : ''}${p.t ? `<time>${new Date(p.t).toISOString()}</time>` : ''}</trkpt>`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="maps" xmlns="http://www.topografix.com/GPX/1/1">\n<trk><name>${x(name)}</name><type>${kind}</type><trkseg>\n${pts.map(row).join('\n')}\n</trkseg></trk>\n</gpx>\n`;
}
function saveFile(name, text) { const a = el('a'); a.href = URL.createObjectURL(new Blob([text], { type: 'application/gpx+xml' })); a.download = name.replace(/[^\w .-]+/g, ' ').trim(); a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000); }
// the line in a GPX file: its track, or its route if that's all there is
function gpxLine(text) {
  const d = new DOMParser().parseFromString(text, 'application/xml'); if (d.querySelector('parsererror')) return null; const all = (n) => [...d.getElementsByTagNameNS('*', n)]; let l = all('trkpt'); if (l.length < 2) l = all('rtept'); if (l.length < 2) return null;
  const line = []; for (const p of l) { const c = [Number(p.getAttribute('lon')), Number(p.getAttribute('lat'))]; if (p.hasAttribute('lat') && c.every(Number.isFinite) && Math.abs(c[1]) <= 90 && Math.abs(c[0]) <= 180 && !(line.length && dist(line[line.length - 1], c) < 1)) line.push(c); }
  const n = all('trk')[0] || all('rte')[0]; const name = n && [...n.children].find((c) => c.localName === 'name'); return line.length > 1 ? { line, name: name ? name.textContent.trim().slice(0, 40) : '' } : null;
}
function qrOf(text) {     // drawn as one path: dark squares on white, whatever the theme, so any camera reads it
  const q = qrcode(0, 'L'); q.addData(text); q.make(); const n = q.getModuleCount(); let d = ''; for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) d += `M${c + 4} ${r + 4}h1v1h-1z`;
  const NS = 'http://www.w3.org/2000/svg'; const s = document.createElementNS(NS, 'svg'); s.setAttribute('viewBox', `0 0 ${n + 8} ${n + 8}`); s.setAttribute('class', 'qr'); s.setAttribute('role', 'img'); s.setAttribute('aria-label', 'QR code to scan with your phone'); s.setAttribute('shape-rendering', 'crispEdges'); const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); s.append(p); return s;
}

if (DESK) (() => {
  document.body.classList.add('desk'); document.title = 'maps on your computer';
  const SYNC = 'maps.synced'; const synced = () => { try { return JSON.parse(localStorage.getItem(SYNC) || 'null'); } catch { return null; } };
  /* ---------- the rail: what there is, down the left ---------- */
  const PANELS = ['cities', 'you', 'rides', 'places', 'place-edit', 'again', 'settings', 'find']; const shut = () => { for (const id of PANELS) $(id).hidden = true; document.body.classList.remove('finding'); if (S.viewing) hideRide(); closeMark(); if (S.choose) $('choosing-x').click(); };
  const rail = el('nav', 'rail'); rail.id = 'rail'; rail.setAttribute('aria-label', 'maps'); const mark = el('b', 'rail-mark', 'maps'); const facts = el('p', 'rail-say'); const top = el('div', 'rail-top'); const nav = el('div', 'rail-nav');
  const item = (box, ic, name, f) => { const b = el('button'); b.type = 'button'; b.title = name; b.append(icon(ic), el('span', '', name)); b.onclick = f; box.append(b); return b; };
  const phone = item(top, 'phone', 'Get rides', () => getRides()); const look = item(top, 'moon', 'Dark', () => { pickTheme(isDark() ? 'light' : 'dark'); setTimeout(looks, 50); });
  const NAV = { plan: item(nav, 'route', 'Plan', shut), you: item(nav, 'you', 'You', () => { shut(); $('you-open').click(); }), rides: item(nav, 'clock', 'Rides', () => { shut(); openRides(); }), places: item(nav, 'star', 'Places', () => { shut(); openPlaces(); }), settings: item(nav, 'tune', 'Settings', () => { shut(); $('gear').click(); }) };
  rail.append(mark, facts, top, nav); document.body.append(rail);
  $('rides').querySelector('.lede').textContent = 'Pick one to see it on the map. Up and down to go through them.'; $('places').querySelector('.lede').textContent = 'Kept in this browser.';
  new MutationObserver(() => { if (!$('find').hidden) $('from').placeholder = S.me ? 'My location' : S.saved.some((p) => p.cat === 'home') ? 'Home' : 'Where from?'; }).observe($('find'), { attributes: true, attributeFilter: ['hidden'] });
  const MINE = window.SERVER; if (MINE) $('places').querySelector('.lede').textContent = `Synced with ${SRV.name} and your phone.`;     // served by a server of your own: it's all here, live, and there's nothing to fetch from the phone
  const looks = () => { look.querySelector('span').textContent = look.title = isDark() ? 'Light' : 'Dark'; }; looks();
  const here = () => { const on = !$('settings').hidden ? 'settings' : !$('places').hidden || !$('place-edit').hidden ? 'places' : !$('rides').hidden ? 'rides' : !$('you').hidden || !$('again').hidden ? 'you' : 'plan'; for (const [k, b] of Object.entries(NAV)) { b.classList.toggle('on', k === on); if (k === on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); } }; here();
  { const o = new MutationObserver(here); for (const id of PANELS) o.observe($(id), { attributes: true, attributeFilter: ['hidden'] }); }
  const tally = window.deskTally = async () => { const l = onFoot(await rideList()); facts.textContent = l.length ? `// ${nWay(l).replace(', ', '.\n')}.\n${kmOf(sumOf(l, 'metres'))} km.\n${REGION.name}.` : `// ${REGION.name}.`; }; tally();

  const steps = (l, tag = 'ol') => { const o = el(tag, 'link-steps'); for (const t of l) o.append(el('li', '', t)); return o; };

  /* ---------- your rides, from the phone ---------- */
  // saved places, bad roads and routes you've added here since the last time are kept; for everything else the phone's word goes
  function merged(local) {
    const was = synced() || { added: [], marks: [], routes: [] }; const read = (t) => { try { return JSON.parse(t || '{}') || {}; } catch { return {}; } }; const mine = read(localStorage.getItem('maps.edits')); const E = Object.assign({ t: 0, added: {}, changed: {}, hidden: [] }, read(local['maps.edits'])); const keys = { added: Object.keys(E.added || {}), marks: Object.keys(E.marks || {}) };
    for (const k of ['added', 'marks']) { E[k] = E[k] || {}; for (const [id, v] of Object.entries(mine[k] || {})) if (!E[k][id] && !(was[k] || []).includes(id)) E[k][id] = v; }
    let theirs = []; try { theirs = JSON.parse(local['maps.routes'] || '[]'); } catch { /* */ } const codes = theirs.map((x) => x.code); const routes = [...theirs, ...ROUTES.get().filter((x) => !codes.includes(x.code) && !(was.routes || []).includes(x.code))].sort((a, b) => b.t - a.t);
    return { edits: E, routes, keys: { ...keys, routes: codes } };
  }
  async function takeIn(o) {
    if (!o || o.v !== 1 || typeof o.local !== 'object' || typeof o.rides !== 'object') throw new Error('not a snapshot');
    const m = merged(o.local); const set = Object.assign(JSON.parse(o.local['maps.set'] || '{}'), { lite: false, saver: false }); await N.keep(o.rides);
    for (const k of KEPT) { const v = o.local[k]; if (typeof v === 'string' && !['maps.set', 'maps.edits', 'maps.routes'].includes(k)) { JSON.parse(v); localStorage.setItem(k, v); } else localStorage.removeItem(k); }
    localStorage.setItem('maps.set', JSON.stringify(set)); localStorage.setItem('maps.edits', JSON.stringify(m.edits)); localStorage.setItem('maps.routes', JSON.stringify(m.routes));
    let n = 0; try { n = Object.values(JSON.parse(o.local['maps.rides'] || '{}')).filter(Boolean).length; } catch { /* */ } localStorage.setItem(SYNC, JSON.stringify({ t: Date.now(), n, fresh: true, ...m.keys }));
    if (CITIES.some((c) => c.slug === o.city) && o.city !== REGION.slug) N.city(o.city, false); else location.reload();
  }
  async function getRides() {
    if (linkEnd) closeLink(); let over = false; let slot = null; linkEnd = () => { over = true; if (slot) fetch(`/relay/${slot.id}`, { method: 'DELETE', headers: { 'X-Take': slot.take } }).catch(() => {}); };
    const failed = (t) => { if (!over) { linkEnd = null; openLink("That didn't work", [para(t)], 'Try again', getRides); } };
    openLink('Get rides from phone', [para('Making a code…')]);
    try { const r = await fetch('/relay', { method: 'POST' }); if (r.status === 429) { failed('Too many tries. Wait a minute.'); return; } if (!r.ok) throw new Error(r.status); slot = await r.json(); } catch { failed("Couldn't make a code. Check you're online."); return; }
    if (over) return; const key = crypto.getRandomValues(new Uint8Array(32)); const code = await digits(key); const till = Date.now() + slot.life; const note = para('End-to-end encrypted. Stored in this browser only, so not on a shared computer.', 'link-note');
    openLink('Get rides from phone', [qrOf(`${location.origin}/go#s=${slot.id}.${b64url(key)}`), steps(["Scan with your phone's camera", 'Check the number matches, tap Send']), el('p', 'link-code', code), note]);
    while (!over && Date.now() < till) {
      let r; try { r = await fetch(`/relay/${slot.id}`, { headers: { 'X-Take': slot.take }, cache: 'no-store' }); } catch { await new Promise((ok) => setTimeout(ok, 2000)); continue; }
      if (over) return; if (r.status === 204) { await new Promise((ok) => setTimeout(ok, 300)); continue; } if (!r.ok) break;
      try { const u = new Uint8Array(await r.arrayBuffer()); if (over) return; $('link-body').replaceChildren(para('Got it. Opening your rides…')); await takeIn(await unlock(u, slot.id, key)); linkEnd = null; fetch(`/relay/${slot.id}`, { method: 'DELETE', headers: { 'X-Take': slot.take } }).catch(() => {}); } catch { failed("Couldn't read what arrived."); }
      return;
    }
    failed('Code expired. They last 10 minutes.');
  }
  const row = () => { const s = synced(); phone.querySelector('span').textContent = phone.title = s ? 'Update rides' : 'Get rides'; $('link-row').textContent = s ? 'Update from phone' : 'Get rides from phone'; $('link-open').querySelector('em').textContent = s ? new Date(s.t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }) : ''; $('desk-forget').hidden = !s; $('phone-open').textContent = $('link-row').textContent; };
  $('link-open').onclick = $('phone-open').onclick = getRides; $('srv-set').hidden = true;
  if (MINE) {
    const state = window.deskSynced = () => { phone.querySelector('span').textContent = phone.title = SRV.out ? 'Signed out' : SRV.up === false ? 'Offline' : SRV.at ? `Synced ${new Date(SRV.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}` : 'Syncing'; if (SRV.out) location.reload(); };
    phone.onclick = async () => { await srvSync(); if (SRV.up) toast('Synced'); }; $('phone-open').hidden = true; $('link-row').textContent = 'Connected devices'; $('link-open').querySelector('em').textContent = ''; $('link-open').onclick = srvDevices; state();
    $('desk-forget').hidden = false; $('desk-forget').querySelector('span').textContent = 'Sign out of this browser';
    $('desk-forget').onclick = () => openLink('Sign out?', [para('Clears this browser. Your rides stay on the server and your phone.')], 'Sign out', async () => { await asked((id) => N.serverLeave(id), 8000); await N.forget(); for (const k of Object.keys(localStorage)) if (k.startsWith('maps.')) localStorage.removeItem(k); location.reload(); });
  }
  $('desk-forget').onclick = () => openLink('Remove everything?', [para('Clears this browser. Your phone is untouched.')], 'Remove', async () => { await N.forget(); for (const k of Object.keys(localStorage)) if (k.startsWith('maps.')) localStorage.removeItem(k); location.reload(); });
  if (!MINE) row();
  N.opened.then(() => { if (JSON.parse(N.rides()).length) RIDES = null; });
  const s = synced(); if (s && s.fresh) { localStorage.setItem(SYNC, JSON.stringify({ ...s, fresh: undefined })); setTimeout(() => { toast(s.n ? `${s.n} rides and walks from your phone` : 'Your places and settings are here', 4000); $('you-open').click(); }, 900); }
  else if (!s && !localStorage.getItem(HELPKEY)) { localStorage.setItem(HELPKEY, '1'); setTimeout(() => { if (S.to) return; openLink('maps on your computer', [steps(['Search or right-click to plan a route', 'Drag the route to change it', 'Drop in a GPX to open it'], 'ul')], MINE ? '' : 'Get my rides', getRides); $('link-x').textContent = MINE ? 'Got it' : 'Just plan'; }, 700); }

  /* ---------- a route, to the phone ---------- */
  $('send').onclick = async () => {
    if (!S.res) return; $('send').disabled = true;
    try { const r = await routeNow(); const code = keepRoute(r); openLink('Send to your phone', [qrOf(`${location.origin}/go#r=${code}`), para("Scan with your phone's camera.", 'link-say'), para(MINE ? 'Or open it in the app: You > Planned routes. It syncs there by itself.' : 'Saved in You > Planned routes. The route is in the code, nothing is uploaded.', 'link-note')]); }
    catch (e) { toast("Couldn't make a code for that route", 4000); } finally { $('send').disabled = false; }
  };
  $('keep-route').onclick = async () => { if (!S.res) return; try { keepRoute(await routeNow()); toast('Saved'); } catch { toast("Couldn't save that route"); } };
  $('route-gpx').onclick = () => { if (!S.res) return; const o = S.res.options[S.sel]; const a = start(); const name = S.to.loop ? 'Round trip' : `${a ? a.name : 'Start'} to ${S.to.name}`; saveFile(`${name}.gpx`, gpxOf(o.line.map(([lo, la]) => ({ lo, la })), name, SET.mode === 'walk' ? 'walking' : 'cycling')); };

  /* ---------- a GPX file, as a route to change or send ---------- */
  async function openGpx(file) {
    if (!file) return; if (file.size > 3e7) { toast("That file's too big"); return; } const g = gpxLine(await file.text()); if (!g) { toast("There's no route in that file"); return; } toast('Finding the way along it…', 8000);
    if (!(await offLoad('route'))) { toast("The map data didn't load. Try again"); return; } await offBeen(); await learnReady();
    const f = (await offCall('follow', { line: g.line, mode: MODE[SET.mode] })).out; if (f.error) { toast(f.error, 7000); return; }
    const [la, lo] = f.a; const [lb, ob] = f.b; const A = { lat: la, lon: lo, kind: 'Pin' }; const Z = { lat: lb, lon: ob, kind: 'Pin' }; [A.name, Z.name] = await Promise.all([nearName(A), nearName(Z)]);
    await useRoute({ mode: SET.mode, goal: 'usual', want: 'best', points: [A, ...f.through.map(([lat, lon]) => ({ lat, lon, shape: true })), Z] });
    toast(f.on > 0.97 ? `${g.name || 'Your route'}, along the same streets` : `${g.name || 'Your route'}. About ${Math.max(1, Math.round((1 - f.on) * 100))}% goes another way, where this map has no street to ride`, 6000);
  }
  $('gpx-open').onclick = () => $('gpx-file').click(); $('gpx-file').onchange = (e) => { openGpx(e.target.files[0]); e.target.value = ''; };
  window.addEventListener('dragover', (e) => { if (e.dataTransfer && [...e.dataTransfer.types].includes('Files')) e.preventDefault(); }); window.addEventListener('drop', (e) => { if (e.dataTransfer && e.dataTransfer.files.length) { e.preventDefault(); openGpx(e.dataTransfer.files[0]); } });

  /* ---------- pulling the route about ---------- */
  const pinned = async (p) => ({ ...p, name: await nearName(p), kind: 'Pin' });
  const dot = new maplibregl.Marker({ element: el('div', 'flag via hover') }); let over = false; let pull = null;
  const onRoute = (pt) => { if (!S.res || $('sheet').hidden || !map.getLayer('route')) return null; const o = S.res.options[S.sel]; if (o.change) return null; const at = map.unproject(pt); const q = project(o.line, cumul(o.line), [at.lng, at.lat], 1, o.line.length); const near = pointAt(o.line, q.m / cumul(o.line).at(-1)); const s = map.project(near); return Math.hypot(s.x - pt.x, s.y - pt.y) < 10 ? { m: q.m, ll: near } : null; };
  const hide = () => { if (over) { over = false; dot.remove(); map.getCanvas().style.cursor = ''; } };
  map.on('mousemove', (e) => {
    if (pull) { pull.moved = pull.moved || Math.hypot(e.point.x - pull.x, e.point.y - pull.y) > 4; dot.setLngLat(e.lngLat); return; }
    if (e.originalEvent.buttons) return; const r = onRoute(e.point); if (!r) { if (over && P) rest(); hide(); return; } if (P) point(r.m); dot.setLngLat(r.ll); if (!over) { over = true; dot.addTo(map); map.getCanvas().style.cursor = 'grab'; }
  });
  map.getCanvasContainer().addEventListener('mouseleave', () => { if (!pull) hide(); });
  map.on('mousedown', (e) => { if (e.originalEvent.button) return; const r = onRoute(e.point); if (!r) return; e.preventDefault(); pull = { m: r.m, x: e.point.x, y: e.point.y }; map.getCanvas().style.cursor = 'grabbing'; });
  // where in S.stops something m metres along goes: in among the points already there, by how far along each is
  function slot_(o, m) { const line = cumul(o.line); let was = 0; return S.stops.filter((q) => (was = Math.max(was, project(o.line, line, [q.lon, q.lat], Math.max(1, line.findIndex((x) => x >= was)), o.line.length).m)) < m).length; }
  window.addEventListener('mouseup', async (e) => {
    if (!pull) return; setSrc('plan', empty); const p = pull; pull = null; if (!S.res) { hide(); return; } const c = map.getContainer().getBoundingClientRect(); const ll = map.unproject([e.clientX - c.left, e.clientY - c.top]); hide(); if (!p.moved) return;
    const o = S.res.options[S.sel]; const res = S.res; let want = kindOf(o.name) || 'best';
    if (S.to.loop || kindOf(o.name) === null) {     // a round trip or another way: hold the rest of it where it is, then pull
      let r; try { r = await routeNow(); } catch { toast("Couldn't change that one"); return; } if (S.res !== res) return; S.from = r.points[0]; S.to = r.points[r.points.length - 1]; S.stops = r.points.slice(1, -1); want = 'best';
    }
    S.stops.splice(slot_(o, p.m), 0, { lat: ll.lat, lon: ll.lng, shape: true }); S.want = want; S.keepView = true; plan();
  });
  // while it's being pulled: the best way through there, as you go
  let trying = false; map.on('mousemove', async (e) => {
    if (!pull || !pull.moved || trying || !S.plan) return; const mine = pull; const o = S.res && S.res.options[S.sel]; if (!o || S.to.loop || !/^best|fastest|shortest/i.test(o.name)) return; trying = true;
    try { const via = S.stops.map((p) => [p.lat, p.lon]); const shape = S.stops.map((p) => (p.shape ? 1 : 0)); const i = slot_(o, mine.m); via.splice(i, 0, [e.lngLat.lat, e.lngLat.lng]); shape.splice(i, 0, 1); const r = await offPlan(withMarks({ ...S.plan.body, by: undefined, goal: 'usual', one: true, via, shape })); if (pull === mine && r && r.options) setSrc('plan', feats(r.options[0])); } catch { /* the next move tries again */ } finally { trying = false; if (pull !== mine) setSrc('plan', empty); }
  });
  // the points already there, and the ends: drag to move one, click a small one to take it away
  window.pullMark = (m, p) => {
    const e = m.getElement(); let dragged = 0; m.setDraggable(true); if (p.shape) e.title = 'Drag to move, click to remove'; m.on('dragend', async () => { dragged = Date.now(); const { lat, lng } = m.getLngLat(); const i = S.stops.indexOf(p); if (i < 0) return; const q = p.shape ? { lat, lon: lng, shape: true } : await pinned({ lat, lon: lng }); S.stops[i] = q; S.want = S.want || kindOf((S.res && S.res.options[S.sel].name) || ''); S.keepView = true; plan(); });
    if (p.shape) e.addEventListener('click', (ev) => { ev.stopPropagation(); if (Date.now() - dragged < 300) return; const i = S.stops.indexOf(p); if (i >= 0) { S.stops.splice(i, 1); S.keepView = true; plan(); } });
  };
  for (const [mk, k] of [[aMk, 'from'], [bMk, 'to']]) { mk.setDraggable(true); mk.on('dragend', async () => { const { lat, lng } = mk.getLngLat(); if (S.to && S.to.loop) { S.from = await pinned({ lat, lon: lng }); S.to = { ...S.to, lat, lon: lng }; } else S[k] = await pinned({ lat, lon: lng }); S.keepView = true; plan(); }); }

  /* ---------- the screen ---------- */
  // one step back: Ctrl or Cmd Z
  const past = []; const now = () => (S.to && !S.viewing ? { from: S.from, to: S.to, stops: S.stops.slice(), want: S.want } : null); const sig = (x) => JSON.stringify([x.from, x.to, ...x.stops].map((p) => p && [p.lat, p.lon, p.loop]));
  function undo() { if (past.length < 2 || !S.to) return; past.pop(); const x = past[past.length - 1]; Object.assign(S, { from: x.from, to: x.to, stops: x.stops.slice(), want: x.want, keepView: true }); plan(); }
  // the height along the way, across the bottom; point at it and the spot shows on the map, and the other way round
  const prof = el('section', 'glass prof'); prof.id = 'prof'; prof.hidden = true; const NS = 'http://www.w3.org/2000/svg'; const say = el('p', 'prof-say'); const svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '0 0 1000 100'); svg.setAttribute('preserveAspectRatio', 'none'); const area = document.createElementNS(NS, 'path'); area.setAttribute('class', 'hill-fill'); const line_ = document.createElementNS(NS, 'path'); line_.setAttribute('class', 'hill-line'); line_.setAttribute('vector-effect', 'non-scaling-stroke'); svg.append(area, line_); const tick = el('i', 'prof-at'); tick.hidden = true; const plot_ = el('div', 'prof-plot'); plot_.append(svg, tick); prof.append(say, plot_); document.body.append(prof); const spot = new maplibregl.Marker({ element: el('div', 'flag spot') });
  let P = null; const heightAt = (m) => { const q = P.o.prof; let i = 1; while (i < q.length - 1 && q[i][0] < m) i++; const f = (m - q[i - 1][0]) / Math.max(1e-6, q[i][0] - q[i - 1][0]); return q[i - 1][1] + (q[i][1] - q[i - 1][1]) * Math.min(1, Math.max(0, f)); };
  const rest = () => { if (!P) return; tick.hidden = true; spot.remove(); say.replaceChildren(el('b', '', fmtKm(P.o.metres)), el('span', '', `${P.o.climb} m up`), el('span', '', `highest ${Math.round(P.hi)} m`), ...(P.o.busy ? [el('span', '', `${P.o.busy}% busy roads`)] : []), ...(P.o.lanes ? [el('span', '', `${P.o.lanes}% lanes and tracks`)] : []), ...(P.o.new > 200 && synced() ? [el('span', '', `${fmtKm(P.o.new)} new to you`)] : [])); };
  const point = (m, onMap) => { const h = heightAt(m); tick.hidden = false; tick.style.left = `${(100 * m) / P.far}%`; say.replaceChildren(el('b', '', fmtKm(Math.max(10, m))), el('span', '', `${Math.round(h)} m high`), el('span', '', `about ${clock(Date.now() + (P.o.secs * m * 1000) / P.o.metres)} if you left now`)); if (onMap) spot.setLngLat(pointAt(P.o.line, m / P.far)).addTo(map); };
  window.deskChose = (o) => {
    const q = o.prof || []; if (q.length < 2) { prof.hidden = true; P = null; return; } const far = q[q.length - 1][0]; const hs = q.map((x) => x[1]); const lo = Math.min(...hs); const hi = Math.max(...hs); P = { o, far, hi }; const top = Math.max(hi, lo + 20);
    const d = q.map(([m, h]) => `${((1000 * m) / far).toFixed(1)},${(94 - (86 * (h - lo)) / (top - lo)).toFixed(1)}`).join(' L'); area.setAttribute('d', `M0,100 L${d} L1000,100 Z`); line_.setAttribute('d', `M${d}`); prof.hidden = false; rest();
  };
  plot_.addEventListener('mousemove', (e) => { if (!P) return; const r = plot_.getBoundingClientRect(); point(P.far * Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), true); }); plot_.addEventListener('mouseleave', rest);
  window.deskPlanned = () => { const x = now(); if (x && (!past.length || sig(past[past.length - 1]) !== sig(x))) { past.push(x); if (past.length > 60) past.shift(); } };
  new MutationObserver(() => { if ($('sheet').hidden) { prof.hidden = true; P = null; spot.remove(); past.length = 0; } }).observe($('sheet'), { attributes: true, attributeFilter: ['hidden'] });
  // zooming, for a mouse with no wheel
  for (const [t, name, f] of [['+', 'Zoom in', () => map.zoomIn()], ['\u2212', 'Zoom out', () => map.zoomOut()]]) { const b = el('button', 'glass round zoom', t); b.type = 'button'; b.setAttribute('aria-label', name); b.onclick = f; $('side').append(b); }

  const lay = () => { const w = wide(); const px = (n) => parseFloat(getComputedStyle(document.body).getPropertyValue(n)) || 0; map.setPadding({ left: w ? px('--rail') + px('--col') + 24 : 0, top: 0, right: 0, bottom: w && P ? 130 : 0 }); }; lay(); window.addEventListener('resize', lay); fillMore(); { const was = window.deskChose; window.deskChose = (o) => { was(o); lay(); }; }
  if (window.matchMedia('(pointer: fine)').matches) window.addEventListener('keydown', (e) => { if (e.key === 'Escape') { if (!app.back()) shut(); } else if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'z' && !/^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) { e.preventDefault(); undo(); } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && S.viewing && S.viewRide && !/^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) { const l = [...document.querySelectorAll('.panel:not([hidden]) [data-ride]')].filter((x) => x.offsetParent); const i = l.findIndex((x) => x.classList.contains('picked')); const x = l[i + (e.key === 'ArrowDown' ? 1 : -1)]; if (i >= 0 && x) { e.preventDefault(); x.scrollIntoView({ block: 'nearest' }); x.querySelector('button').click(); } } else if (e.key === '/' && !/^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName)) { e.preventDefault(); if ($('sheet').hidden) openFind('to'); } });
})();
