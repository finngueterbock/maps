/* The desktop site's stand-in for the phone (window.Native in the app): the same page, on a computer. Your rides are kept in this
   browser, once you've sent them from your phone (link.js, desk.js); nothing about you goes to the site. There's no riding here,
   so recording, voice and the rest do nothing. */
function deskPhone() {
  const raws = new Map(); let db = null;     // each ride's recording, packed (packRide in link.js)
  const asked = (r) => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
  const opened = (async () => {
    const q = indexedDB.open('maps-desk', 1); q.onupgradeneeded = () => q.result.createObjectStore('rides'); db = await asked(q);
    const s = db.transaction('rides').objectStore('rides'); const [keys, vals] = await Promise.all([asked(s.getAllKeys()), asked(s.getAll())]); keys.forEach((k, i) => raws.set(String(k), vals[i]));
  })().catch(() => {});
  const nothing = {}; for (const k of ['battery', 'listen', 'lite', 'say', 'buzz', 'awake', 'dim', 'bright', 'bars', 'log', 'send', 'shareLog', 'dataGet', 'dataStop', 'dataCheck', 'start', 'guide', 'guiding']) nothing[k] = () => {};
  const mine = window.SERVER; const tags = {}; const say = (id, r, text) => fromPhone('answer', { id, status: r ? r.status : 0, text });     // served by your own server (server/): it's the same site, and this browser's been let in
  const server = mine ? {
    server: () => JSON.stringify({ on: true, name: mine.name, host: location.host, has: ['history', 'week', 'saved'] }), serverFlush() {}, serverLogs() {}, serverJoin: null,
    async serverCall(id, method, path, body, rev, ms) { try { const r = await fetch(path, { method, cache: 'no-store', signal: AbortSignal.timeout(ms), ...(body ? { body } : {}), headers: { ...(body ? { 'Content-Type': 'application/json' } : {}), ...(rev !== '' ? { 'If-Match': rev } : {}) } }); say(id, r, await r.text()); } catch { say(id, null); } },
    serverSaw(name, r) { tags[name] = r.headers.get('ETag'); },
    // the browser keeps its own copy, so this only asks if there's a newer one than the page last read
    async serverGet(id, name) { try { const r = await fetch(`/server/${name}`, { cache: 'no-cache' }); const tag = r.headers.get('ETag'); const was = tags[name]; tags[name] = tag; await r.arrayBuffer(); say(id, { status: r.ok && was === tag ? 304 : r.status }); } catch { say(id, null); } },
    async serverLeave(id) { try { say(id, await fetch('/v1/devices/me', { method: 'DELETE' })); } catch { say(id, null); } },
  } : { server: () => '{"on":false}' };
  return {
    ...nothing, ...server, desk: true, opened,
    info: () => '{"version":"","recording":false}', perms: () => '{"location":true,"notify":true,"battery":true}', saver: () => false, stop: () => '', reload() { location.reload(); },
    open(u) { window.open(u, '_blank', 'noopener'); }, data: () => JSON.stringify(window.DEVDATA || { have: false }),
    city(slug, auto) { for (const [k, v] of [['city', slug], ['cityauto', auto ? 1 : 0]]) document.cookie = `${k}=${v}; path=/; max-age=31536000; samesite=lax${location.protocol === 'https:' ? '; secure' : ''}`; if (slug !== REGION.slug) location.reload(); },
    rides: () => JSON.stringify([...raws.keys()]), ride: (id) => JSON.stringify(raws.has(id) ? unpackRide(raws.get(id)) : []),
    async shareRide(id, r) { let raw = raws.has(id) ? unpackRide(raws.get(id)) : null; if (!raw && mine && r.src === 'app') raw = await fetch(`/v1/rides/${id}`).then((x) => (x.ok ? x.json() : null), () => null); const pts = raw ? raw.filter((p) => Number.isFinite(p.la)) : r.line.map(([lo, la]) => ({ lo, la })); saveFile(`ride-${id}.gpx`, gpxOf(pts, id, r && r.mode === 'walk' ? 'walking' : 'cycling')); },
    // only when asked: the browser puts its own question first
    // (a computer can take a while, or never manage it: then the last place it knew will do)
    ask() {
      const g = navigator.geolocation; const no = (e) => noPlace(e && e.code === 1); if (!g) { no(); return; }
      const got = (p) => fromPhone('loc', { la: p.coords.latitude, lo: p.coords.longitude, acc: p.coords.accuracy, t: Date.now() });
      g.getCurrentPosition(got, (e) => { if (e.code === 1) no(e); else g.getCurrentPosition(got, no, { timeout: 3000, maximumAge: Infinity }); }, { timeout: 10000, maximumAge: 60000 });
    },
    // all of your rides, in place of what was here
    async keep(rides) { await opened; if (!db) throw new Error('no storage'); const t = db.transaction('rides', 'readwrite'); const s = t.objectStore('rides'); s.clear(); for (const [id, r] of Object.entries(rides)) s.put(r, id); await new Promise((ok, no) => { t.oncomplete = ok; t.onerror = t.onabort = () => no(t.error); }); },
    async forget() { await opened; if (db) db.close(); await new Promise((ok) => { const r = indexedDB.deleteDatabase('maps-desk'); r.onsuccess = r.onerror = r.onblocked = ok; }); },
  };
}
