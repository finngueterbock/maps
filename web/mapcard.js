/* A card with your trips on a real map. It's a still picture, taken once from a map made
   out of sight and then thrown away, so there's never a second live map using memory and battery. Until it's ready (or if it
   can't be made) the card shows just the lines. */
const CARDS = new Map(); let cardQueue = Promise.resolve();     // pictures already taken, by what's in them; made one at a time
const CARDPAD = { top: 18, left: 18, right: 18, bottom: 54 };     // clear of the button at the bottom
// where nearly all of them are: the few furthest out would leave the rest a dot in the middle (the big map has everything)
function cardBox(list) {
  const l = list.filter((r) => !away(r)); if (l.length < 20) return boxOf(list);
  const mid = (r) => [(r.a[1] + r.b[1]) / 2, (r.a[0] + r.b[0]) / 2]; const half = (v) => v.sort((x, y) => x - y)[Math.floor(v.length / 2)]; const m = l.map(mid); const c = [half(m.map((p) => p[0])), half(m.map((p) => p[1]))];
  const far = (r) => Math.max(...r.line.map((p) => dist(p, c))); return boxOf(l.map((r) => [far(r), r]).sort((x, y) => x[0] - y[0]).slice(0, Math.ceil(l.length * 0.93)).map((x) => x[1]));
}
function cardStyle(list) {
  const s = style(dark); s.sources.rides = { type: 'geojson', data: { type: 'FeatureCollection', features: list.map(lineOf) } };
  const names = s.layers.filter((l) => /^places_(locality|subplace)/.test(l.id));     // only the names of areas: anything more is clutter this small
  s.layers = [...s.layers.filter((l) => l.type !== 'symbol'),
    { id: 'rides', type: 'line', source: 'rides', layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': cssv('--accent'), 'line-width': 2.4, 'line-opacity': list.length > 200 ? 0.4 : 0.75 } }, ...names];
  return s;
}
function cardPicture(list, w, h) {
  return new Promise((ok) => {
    const box = el('div', 'card-stage'); box.style.width = `${w}px`; box.style.height = `${h}px`; document.body.append(box); let m = null; let over = false;
    const end = (url) => { if (over) return; over = true; clearTimeout(t); try { if (m) m.remove(); } catch { /* */ } box.remove(); ok(url); };
    const t = setTimeout(() => { log('map card', { late: true }); end(null); }, 15000);
    try {
      m = new maplibregl.Map({ container: box, style: cardStyle(list), bounds: cardBox(list), fitBoundsOptions: { padding: CARDPAD, maxZoom: 15 }, interactive: false, attributionControl: false, fadeDuration: 0, canvasContextAttributes: { preserveDrawingBuffer: true } });
      m.once('idle', () => m.getCanvas().toBlob((b) => end(b ? URL.createObjectURL(b) : null), 'image/png'));
    } catch (e) { log('map card', { e: String(e) }); end(null); }
  });
}
async function mapCard(btn, list) {
  const img = btn.querySelector('img'); const r = btn.getBoundingClientRect(); const w = Math.round(r.width); const h = Math.round(r.height); if (!w || !list.length) return;
  const key = [look, SET.palette, cssv('--accent'), w, h, list.length, list[0].id, list[list.length - 1].id, sumOf(list, 'metres')].join('|');
  btn.dataset.key = key; if (img.dataset.key === key) return;
  img.hidden = true; drawRides(btn, list); if (list.every(away)) return;     // no map there
  if (!CARDS.has(key)) {
    const t = performance.now(); const p = cardQueue.then(() => (btn.dataset.key === key ? cardPicture(list, w, h) : null)); cardQueue = p.catch(() => {}); CARDS.set(key, p);
    p.then((u) => { if (!u) CARDS.delete(key); else log('map card', { trips: list.length, ms: Math.round(performance.now() - t) }); });
    if (CARDS.size > 8) { const [k, old] = CARDS.entries().next().value; CARDS.delete(k); old.then((u) => { if (u && ![...document.querySelectorAll('.you-map img')].some((i) => i.src === u)) URL.revokeObjectURL(u); }); }
  }
  const url = await CARDS.get(key); if (!url || btn.dataset.key !== key) return;
  img.src = url; img.dataset.key = key; try { await img.decode(); } catch { return; } if (btn.dataset.key === key) img.hidden = false;
}
