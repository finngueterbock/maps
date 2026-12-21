"""The page in a phone-sized browser, end to end, on whatever data tools/serve.py is serving: opens, finds, plans, makes a
round trip, guides a short way, records it, shows your streets. Needs Playwright for Python (pip install playwright;
playwright install chromium).

    python tools/serve.py --data out/data &      # in one terminal
    python test/page.py [http://localhost:8000] [--shots docs/screenshots]
"""
import json
import os
import sys

from playwright.sync_api import sync_playwright

URL = next((a for a in sys.argv[1:] if a.startswith('http')), 'http://localhost:8000')
SHOTS = sys.argv[sys.argv.index('--shots') + 1] if '--shots' in sys.argv else None
ONLY = '--repeats' in sys.argv      # just the part about trips you repeat, which is the quickest
STATION = ('station', 'bahnhof', 'gare', 'estación', 'estació', 'stazione', 'estação')     # in a few languages
bad = 0


def check(what, ok, extra=''):
    global bad
    print(('ok   ' if ok else 'FAIL ') + what + (f'  [{extra}]' if extra != '' else ''), flush=True)
    if not ok: bad += 1


class Page:
    def __init__(self, p, theme='dark', fresh=False, helped=True):
        self.b = p.chromium.launch(args=['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
        dev = dict(p.devices['Pixel 7']); dev['device_scale_factor'] = 2 if SHOTS else 1
        self.c = self.b.new_context(**dev, bypass_csp=True); g = self.g = self.c.new_page(); self.errs = []; self.outside = []
        g.on('pageerror', lambda e: self.errs.append(f'{e} @ {(e.stack or "")[:300]}'))
        g.on('console', lambda m: self.errs.append(m.text) if m.type == 'error' and 'Failed to load resource' not in m.text else None)
        g.on('response', lambda r: self.errs.append(f'{r.status} {r.url}') if r.status >= 400 else None)
        g.on('request', lambda r: self.outside.append(r.url) if not r.url.startswith((URL, 'data:', 'blob:')) else None)
        g.add_init_script(f"localStorage.setItem('maps.set', JSON.stringify({{theme:'{theme}'}}))")
        if helped: g.add_init_script("localStorage.setItem('maps.help', '1')")
        if fresh:     # as the very first time: no data on the phone yet
            g.route('**/region.js', lambda r: r.fulfill(body=r.fetch().text().replace('"have": true', '"have": false'), content_type='application/javascript'))
        g.goto(URL); g.wait_for_function("document.body.classList.contains('map-ready')", timeout=30000); self.w(1500)
        self.region = self.E('REGION')

    def E(self, js): return self.g.evaluate(js)
    def w(self, ms): self.g.wait_for_timeout(ms)
    def loc(self, la, lo, spd=0, brg=None):
        self.E(f"fromPhone('loc',{{la:{la},lo:{lo},acc:5,spd:{spd},{f'brg:{brg},' if brg is not None else ''}t:Date.now()}})")
    def vis(self, id): return self.E(f"!!document.getElementById('{id}') && !document.getElementById('{id}').hidden")
    def shot(self, name):
        if SHOTS: self.g.screenshot(path=os.path.join(SHOTS, f'{name}.png'))
    def close(self): self.b.close()


# made-up rides along a planned route, in place of the phone's: 24 mornings there (slower after half past eight; the last one
# crawls through the middle; one waits ten minutes before setting off and one is left recording at the end), 6 evenings back,
# and two different round trips from the same door, three times each
MADE = """async ([a, b]) => {
  const line = (await api('/api/plan', { a: [a.lat, a.lon], b: [b.lat, b.lon], mode: 'cycle' })).options[0].line; const c = cumul(line);
  // the first 5 km of it: a commute
  const there = line.filter((_, i) => c[i] < 5000); const back = [...there].reverse(); const raw = {}; let seed = 7; const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
  const ride = (line, at, v, o = {}) => {
    const c = cumul(line); const all = c[c.length - 1]; const id = `made-${String(Object.keys(raw).length).padStart(2, '0')}`; const pts = []; let t = +at; const put = (f, spd) => { const [x, y] = pointAt(line, f); pts.push({ t, la: y + rnd() * 3e-5, lo: x + rnd() * 3e-5, acc: 5, spd }); t += 2000; };
    for (let i = 0; i < (o.wait || 0); i += 2) put(0, 0);
    for (let d = 0; d < all;) { const f = d / all; const s = v * (o.crawl && f > 0.4 && f < 0.6 ? 0.4 : 1); put(f, s); d += s * 2; if (f < 0.3 && (d / all) >= 0.3) for (let i = 0; i < 40; i += 2) put(d / all, 0); }
    put(1, 0); for (let i = 0; i < (o.after || 0); i += 2) put(1, 0); raw[id] = [{ type: 'start', kind: 'free', mode: 'cycle' }, ...pts]; };
  const day = (k, h, m) => { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate() - k, h, m); };
  for (let i = 0; i < 24; i++) { const late = i % 2; ride(there, day(60 - i * 2, late ? 8 : 7, late ? 35 + (i % 8) * 2 : 40 + (i % 7) * 2), (late ? 4.4 : 5.4) + rnd() * 0.5, i === 23 ? { crawl: 1 } : i === 5 ? { wait: 600 } : i === 8 ? { after: 900 } : {}); }
  for (let i = 0; i < 6; i++) ride(back, day(59 - i * 5, 17, 30 + i * 3), 5 + rnd() * 0.4);
  const cut = (l, f) => { const k = Math.max(2, Math.floor(l.length * f)); return [...l.slice(0, k), ...l.slice(0, k - 1).reverse()]; };
  for (let i = 0; i < 3; i++) { ride(cut(there, 0.5), day(50 - i, 12, 0), 5); ride(cut(there, 0.9), day(40 - i, 12, 0), 5); }
  N.rides = () => JSON.stringify(Object.keys(raw)); N.ride = (id) => JSON.stringify(raw[id] || []); return cumul(there).pop();
}"""


def repeats(p):
    """trips you repeat: grouped, timed and charted, on rides whose answers are known"""
    a = Page(p)
    # two places for a commute: whatever these words find from the north of the region and from the south, 2 km apart or more
    (x, y), box = a.region['centre'], a.region['bbox']; dy = (box[3] - box[1]) / 5; got = []; far = 0
    for q in STATION + ('park', 'kirche', 'church', 'schule', 'school', 'hotel', 'bar'):
        got += [r for at in (y + dy, y - dy) for r in a.E(f"offFind({json.dumps(q)}, [{at}, {x}])")[:3]]
        far, h, to = max(((a.E(f"dist([{m['lon']}, {m['lat']}], [{n['lon']}, {n['lat']}])"), m, n) for m in got[:3] for n in got), key=lambda t: t[0], default=(0, None, None))
        if far > 2000: break
    check('two places for a commute', far > 2000, f'{far:.0f} m apart')
    if far <= 2000: a.close(); return
    metres = a.g.evaluate(MADE, [h, to]); a.E("openYou()"); a.w(1200)
    n = a.E("trips(RIDES).all.map(g => [g.loop, g.rides.length])"); check('repeats: there, back and two round trips', sorted(n) == sorted([[False, 24], [False, 6], [True, 3], [True, 3]]), n)
    check('repeats: on the You page', a.E("document.querySelectorAll('#you-trips li button').length") == 3 and a.vis('trips-open')); a.E("document.querySelector('#you-trips-sec').scrollIntoView()"); a.w(400); a.shot('repeats')
    s = a.E("trips(RIDES).all[0].rides.map(r => [r.secs, r.go, r.metres, kmh(r)])"); long = max(x[0] for x in s)
    check('waiting at either end is left out', long < metres / 4.0 * 1.02 + metres * 0.2 / 4.0 * 1.6 + 60, f'longest {long} s over {metres:.0f} m')
    check('a 40 second red light is not moving time', all(30 <= x[0] - x[1] <= 46 for x in s), sorted(x[0] - x[1] for x in s))
    a.g.click('#you-trips li button'); a.w(1500); check('its own page', a.vis('again') and a.E("document.querySelectorAll('#ag-times circle').length") == 24, a.E("$('ag-title').textContent"))
    check('its name has both ends', ' to ' in a.E("$('ag-title').textContent")); a.shot('repeat')
    check('the charts fill the width', a.E("['ag-times', 'ag-speed'].every((i) => $(i).firstChild.getBoundingClientRect().width > innerWidth * 0.85)"))
    a.g.click('#ag-by button[data-v="left"]'); a.w(500); t = a.E("$('ag-tip').textContent"); check('when to leave', t.startswith('Quickest leaving 07:30 to 08:00') and '08:30 to 09:00' in t, t); a.shot('repeat-left')
    v = a.E("speeds(trips(RIDES).all[0].rides[0])"); check('the slow stretch shows in the middle', v[50] < 0.55 * v[80], f'{v[50]:.1f} against {v[80]:.1f} km/h')
    check('against the usual', a.E("!!document.querySelector('#ag-speed .usual')"))
    x = a.E("(() => { const r = $('ag-times').getBoundingClientRect(); const c = document.querySelector('#ag-times circle').getBoundingClientRect(); return [c.x + c.width / 2, c.y + c.height / 2]; })()"); was = a.E("$('ag-when').textContent"); a.g.mouse.click(*x); a.w(300)
    check('tapping a dot picks that ride', a.E("$('ag-when').textContent") != was, a.E("$('ag-when').textContent + ', ' + $('ag-how').textContent"))
    check('the other way', a.E("document.querySelectorAll('#ag-other li').length") == 1); a.E("$('ag-back-sec').scrollIntoView()"); a.w(300); a.shot('repeat-speed')
    a.g.click('#ag-map'); a.w(1500); check('on the map, with its speed', a.vis('viewing') and a.vis('vw-speed-box') and not a.vis('again'))
    b = a.g.locator('#vw-speed').bounding_box(); a.g.mouse.click(b['x'] + b['width'] / 2, b['y'] + 60); a.w(400); check('a finger on the chart marks the place on the map', a.E("document.querySelectorAll('.along').length") == 1, a.E("$('vw-key').textContent")); a.shot('ride-speed')
    a.E("app.back()"); a.w(500); check('back: the trip', a.vis('again') and a.E("document.querySelectorAll('.along').length") == 0); a.E("app.back()"); check('back: you', a.vis('you') and not a.vis('again'))
    ms = a.E("(() => { const l = []; for (let i = 0; i < 1000; i++) l.push({ ...RIDES[i % RIDES.length], id: 'x' + i }); const t = performance.now(); trips(l); for (const r of l) tripRank(l, r); return performance.now() - t; })()"); check('a thousand rides sort quickly', ms < 1500, f'{ms:.0f} ms')
    suggestions(a)
    check('repeats: no errors', not a.errs, a.errs[:3]); check('repeats: nothing fetched from anywhere else', not a.outside, a.outside[:3]); a.close()


def suggestions(a):
    """the trip you're likely to make, on the made-up rides: at a few times and places, then the card itself"""
    a.E("""(() => { const g = trips(RIDES).all[0].at; const p = (x, name, cat) => ({ name, cat, lat: x[0], lon: x[1], kind: 'Saved' });
      window.HOME = p(g.a, 'Home', 'home'); window.WORK = p(g.b, 'Work', 'work'); const d = new Date(); while (d.getDay() !== 3) d.setDate(d.getDate() - 1); window.on = (h, m, k = 0) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + k, h, m);
      window.ask = (when, me, list, saved) => { const s = likely(when, me, list, saved); return s && `${s.to.name || 'a place'}: ${s.why}`; }; })()""")
    for what, js, want in (
        ('a weekday morning at home: work', 'ask(on(8, 10), HOME, RIDES, [HOME, WORK])', 'Work: You often'),
        ('no saved places: still where you usually go', 'ask(on(8, 10), HOME, RIDES, [])', 'a place: You often'),
        ('no rides yet: the commute', 'ask(on(8, 10), HOME, [], [HOME, WORK])', 'Work: Off to work?'),
        ('no rides, at work at two: home', 'ask(on(14, 0), WORK, [], [HOME, WORK])', 'Home: Heading back?'),
        ('at home in the evening: nothing', 'ask(on(21, 0), HOME, RIDES, [HOME, WORK])', None),
        ('at home on a Saturday, no rides: nothing', 'ask(on(8, 10, 3), HOME, [], [HOME, WORK])', None),
        ('nothing known: nothing', 'ask(on(8, 10), HOME, [], [])', None),
    ):
        got = a.E(js); check(f'suggests, {what}', got is None if want is None else bool(got) and got.startswith(want), got)
    while a.E("app.back()"): a.w(100)
    a.E("S.saved = [HOME, WORK]"); la, lo = a.E("[WORK.lat, WORK.lon]"); a.loc(la, lo); a.w(800)
    check('away from home: the card', a.vis('sug') and a.E("$('sug-name').textContent") == 'Home', a.E("$('sug-why').textContent")); a.shot('suggest')
    for how, goal, name in (('quiet', 'quiet', 'Quietest'), ('parks', 'parks', ''), ('fast', 'usual', 'astest')):
        a.g.click(f'#sug-how button[data-how="{how}"]'); a.g.wait_for_function("S.res && S.res.options", timeout=30000); a.w(900)
        check(f'planned {how}', a.E("SET.goal") == goal and name in a.E("S.res.options[S.sel].name") and a.E("S.to.name") == 'Home', a.E("S.res.options[S.sel].name + ', ' + $('budget-gain').textContent"))
        if how == 'quiet': a.shot('suggest-quiet')
        a.E("$('sheet-x').click()"); a.w(500)
    check('the next trip starts as usual', a.E("SET.goal") == 'usual' and a.vis('sug'))
    a.g.click('#sug-go'); a.g.wait_for_function("S.res && S.res.options", timeout=30000); check('a tap on it: the usual way', a.E("SET.goal") == 'usual' and a.E("S.sel") == 0); a.E("$('sheet-x').click()"); a.w(500)
    a.E("$('gear').click()"); a.w(400); a.E("$('sugs').click()"); a.w(300); check('turned off in settings', not a.vis('sug')); a.E("$('sugs').click()"); a.w(300); check('and on again', a.vis('sug')); a.E("$('set-back').click()"); a.w(400)
    a.g.click('#sug-x'); a.w(400); check('not that: gone', not a.vis('sug'))


with sync_playwright() as p:
    repeats(p)
    if ONLY: print(f'{bad} failed' if bad else 'all good'); sys.exit(1 if bad else 0)
    a = Page(p)
    check('opens with no errors', not a.errs, a.errs[:3])
    lo, la = a.region['centre']; check('knows its region', bool(a.region.get('name')), a.region.get('name'))
    a.loc(la, lo); a.w(800)
    a.E("$('where').click()"); a.w(300)
    for q in STATION:
        a.g.fill('#to', q); a.w(6000); n = a.E("document.querySelectorAll('#hits li button').length")
        if n: break
    check('search finds places', n > 0, f'{n} for "{q}"')
    if not n: sys.exit(1)
    # start from the hit furthest from the first one, rather than the middle of the box (which may be up a mountain or out at sea)
    rows = a.E(f"offFind({json.dumps(q)}, [{la}, {lo}])"); h = rows[0]
    st = max(rows, key=lambda x: (x['lat'] - h['lat']) ** 2 + (x['lon'] - h['lon']) ** 2); la, lo = st['lat'], st['lon']; a.loc(la, lo); a.w(800)
    a.E("document.querySelector('#hits li button').click()"); a.g.wait_for_function("S.res && S.res.options", timeout=30000); a.w(1500)
    opts = a.E("S.res.options.map(o => o.name)"); check('plans a trip with options', len(opts) >= 2, opts)
    check('route on the map', a.E("SRC.route.features.length") > 0)
    a.shot('plan')
    # guide along the start of it
    a.E("$('go').click()"); a.w(1500); check('guiding', a.vis('hud'))
    line = a.E("S.nav.o.line.slice(0, 60)")
    for x, y in line[::3]: a.loc(y, x, spd=5); a.w(250)
    a.w(1000); a.shot('guiding')
    a.E("$('nav-end').click()"); a.w(2500); check('after the trip: the done card', a.vis('done'))
    a.E("$('done-skip').click()"); a.w(800)
    rides = a.E("rideList(true).then(l => l.length)"); check('the ride is kept on the phone', rides >= 1, rides)
    a.w(2000); s = a.E("SRC.streets.features ? SRC.streets.features.length : 0"); check('your streets drawn from it', s > 0, s)
    # round trip from the dock
    a.E("dockOpen(true)"); a.w(800); a.shot('dock')
    a.E("document.querySelector('#loop-mins button[data-m=\"30\"]').click()"); a.g.wait_for_function("S.res && S.res.loop", timeout=60000); a.w(1200)
    check('round trip', len(a.E("S.res.options")) >= 1, a.E("S.res.options.map(o => o.name + ' ' + Math.round(o.secs/60) + ' min')"))
    a.shot('round-trip')
    line = a.E("S.res.options[0].line.slice(0, 40)")
    a.E("$('sheet-x').click()"); a.w(500)
    # recording a ride with the red button, no route
    before = a.E("rideList(true).then(l => l.length)")
    a.E("$('record').click()"); a.w(500); check('recording', a.vis('rec'))
    for x, y in line[::2]: a.loc(y, x, spd=5); a.w(200)
    a.E("$('record').click()"); a.w(2500); check('stopping: the done card', a.vis('done'))
    a.E("$('done-skip').click()"); a.w(800)
    after = a.E("rideList(true).then(l => l.length)"); check('the recorded ride is kept', after == before + 1, f'{before} then {after}')
    # you: totals, all the rides on the map, one of them, and back again
    a.g.click('#you-open'); a.w(800); check('you: the rides counted', '2 ' in a.E("$('you-n').textContent"), a.E("$('you-km').textContent + ' km, ' + $('you-n').textContent"))
    km = a.E("RIDES.reduce((t, r) => t + r.metres, 0) / 1000"); check('you: the distance adds up', abs(float(a.E("$('you-km').textContent")) - km) < 0.06, km)
    check('you: the picture is drawn', a.E("(() => { const c = document.querySelector('#you-map canvas'); return c.getContext('2d').getImageData(0, 0, c.width, c.height).data.some((v) => v); })()"))
    a.shot('you')
    a.g.click('#you-map'); a.w(1500); check('all rides on the map', a.vis('viewing') and a.E("SRC.rides.features.length") == 2 and not a.vis('you'))
    pt = a.E("(() => { const l = RIDES[0].line; const p = map.project(l[l.length >> 1]); return [p.x, p.y]; })()"); a.g.mouse.click(*pt); a.w(1200)
    check('a tap shows that ride', a.E("SRC.track.features.length") == 1 and a.E("SRC.rides.features.length") == 0, a.E("$('vw-title').textContent"))
    a.E("app.back()"); a.w(300); check('back: all of them', a.E("SRC.rides.features.length") == 2)
    a.g.click('#vw-x'); a.w(300); check('closed: you again', a.vis('you') and not a.vis('viewing') and a.E("SRC.rides.features.length") == 0)
    # every theme, day and night: text you can read, and the route and streets still drawn after the change
    a.E("$('gear').click()"); a.w(500)
    low = a.E("""(() => { const lum = (h) => { const v = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2]; };
      const con = (x, y) => { const [p, q] = [lum(x), lum(y)].sort((m, n) => n - m); return (p + 0.05) / (q + 0.05); }; const bad = [];
      for (const id of Object.keys(THEMES)) for (const d of [true, false]) { const v = themeFor(id, d, false, null).vars; if (!v['--bg']) continue;
        for (const [f, b, n] of [['--text', '--bg', 7], ['--muted', '--bg', 4.5], ['--muted', '--solid', 4.5], ['--accent', '--solid', 4.5], ['--on-go', '--go', 4.5], ['--on-ink', '--ink', 7]]) if (con(v[f], v[b]) < n) bad.push(`${id} ${d ? 'night' : 'day'} ${f} on ${b} ${con(v[f], v[b]).toFixed(1)}`); }
      return bad; })()"""); check('themes: contrast', not low, low)
    a.g.click('#pals button:has-text("Green")'); a.g.wait_for_function("map.isStyleLoaded() && map.getLayer('rides')", timeout=15000)
    acc = a.E("cssv('--accent')"); check('a theme recolours the page and the map', acc == a.E("themeFor('green', true, false).vars['--accent']") and a.E("map.getPaintProperty('route', 'line-color')") == acc, acc)
    a.g.click('#pals button:has-text("Gradient")'); a.w(1500); check('back to the gradient', a.E("cssv('--go')").startswith('linear-gradient') and a.E("cssv('--bg')") == '#0f0c1d')
    a.E("SET.palette = 'system'; save(); restyle()"); a.w(800)
    t = a.E("$('data-text').textContent"); check('settings show the map data', a.region['name'] in t, t)
    a.shot('settings')
    a.E("app.back()"); check('back: settings, then you, then the map', a.vis('you') and not a.vis('settings')); a.E("app.back()"); check('and the map', not a.vis('you'))
    check('no errors along the way', not a.errs, a.errs[:3]); check('nothing fetched from anywhere else', not a.outside, a.outside[:3])
    a.close()
    # the very first time: the welcome card
    b = Page(p, theme='dark', fresh=True); b.w(500)
    check('first time: asks to download the map', b.vis('welcome') and b.region['name'] in b.E("$('welcome').textContent"))
    check('no tips before there is a map', not b.vis('help')); b.shot('welcome'); b.close()
    # with a map, the first time: the basics, once
    h = Page(p, helped=False); h.w(1000); check('first time with a map: the basics', h.vis('help')); h.shot('basics')
    h.g.click('#help-ok'); h.g.reload(); h.g.wait_for_function("document.body.classList.contains('map-ready')"); h.w(2500)
    check('only once', not h.vis('help'))
    h.g.click('#you-open'); check('you with no rides yet', not h.vis('you-stats')); h.g.click('#gear'); h.g.click('#help-open'); check('again from settings', h.vis('help'))
    check('back closes it', h.E("app.back()") is True and not h.vis('help')); check('no errors with the basics', not h.errs, h.errs[:3]); h.close()
    # day look, for the pictures
    if SHOTS:
        c = Page(p, theme='light'); c.loc(la, lo); c.E("map.jumpTo({center:[%f,%f], zoom: 14.5})" % (lo, la)); c.w(2500); c.shot('day'); c.close()
print(f'{bad} failed' if bad else 'all good'); sys.exit(1 if bad else 0)
