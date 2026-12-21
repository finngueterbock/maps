"""The page in a phone-sized browser, end to end, on whatever data tools/serve.py is serving: opens, finds, plans, makes a
round trip, guides a short way, records it, shows your streets. Needs Playwright for Python (pip install playwright;
playwright install chromium).

    python tools/serve.py &      # in one terminal
    python test/page.py [http://localhost:8000] [--shots docs/screenshots]
"""
import json
import os
import sys

from playwright.sync_api import sync_playwright

URL = next((a for a in sys.argv[1:] if a.startswith('http')), 'http://localhost:8000')
SHOTS = sys.argv[sys.argv.index('--shots') + 1] if '--shots' in sys.argv else None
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


with sync_playwright() as p:
    a = Page(p)
    check('opens with no errors', not a.errs, a.errs[:3])
    lo, la = a.region['centre']; check('knows its region', bool(a.region.get('name')), a.region.get('name'))
    a.loc(la, lo); a.w(800)
    a.E("$('where').click()"); a.w(300)
    for q in ('station', 'bahnhof', 'gare', 'estación', 'estació', 'stazione', 'estação'):     # "station" in a few languages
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
    # changing city, by hand and by where you are (with more than one city built)
    c = Page(p); names = c.E('CITIES.map(x => x.name)')
    if len(names) > 1:
        ready = "document.body.classList.contains('map-ready') && REGION.slug === '%s'"
        def become(slug): c.g.wait_for_function(ready % slug, timeout=30000); c.w(2000)
        one, two = c.E('CITIES.slice(0, 2)')
        c.E("$('gear').click()"); c.w(400)
        check('settings: Auto and every city', c.E("[...$('city').children].map(b => b.textContent)") == ['Auto'] + names, c.E("$('city-text').textContent"))
        check('starts on Auto', c.E("$('city').querySelector('.on').textContent") == 'Auto')
        c.E("$('city').scrollIntoView({block: 'center'})"); c.shot('city')
        c.g.click(f'#city button:has-text("{two["name"]}")'); become(two['slug'])
        check('picked by hand: the other city', c.E('CITYAUTO') is False and two['name'] in c.E("$('version').textContent"))
        check('its search and streets load', c.E("Promise.all([offLoad('route'), offLoad('places')]).then(r => r.every(Boolean))"))
        c.loc(*one['centre'][::-1]); c.w(1500); check('by hand: stays put when you are somewhere else', c.E('REGION.slug') == two['slug'])
        c.g.goto(f"{URL}/?at={one['centre'][1]},{one['centre'][0]}"); become(two['slug'])     # opened again, still in the other city
        mid = c.E('map.getCenter().toArray()'); check('by hand: the map opens on the city, not its edge nearest you', all(abs(x - y) < 0.001 for x, y in zip(mid, two['centre'])), mid)
        c.E("$('gear').click()"); c.w(300); c.g.click('#city button:has-text("Auto")'); become(one['slug'])
        check('back to Auto: the city you are in', c.E('CITYAUTO') is True)
        la1, lo1 = one['centre'][::-1]; c.loc(la1, lo1); c.w(300)
        c.E("S.to = {name: 'x', lat: 0, lon: 0}"); c.loc(*two['centre'][::-1]); c.w(1500); check('Auto: not in the middle of a trip', c.E('REGION.slug') == one['slug'])
        c.E('S.to = null'); c.loc(0, 0); c.w(1000); check('Auto: in none of them, stays on the last one', c.E('REGION.slug') == one['slug'])
        c.loc(*two['centre'][::-1]); become(two['slug']); check('Auto: changes when you are in another city', c.E('CITYAUTO') is True)
        check('no errors changing city', not c.errs, c.errs[:3])
    c.close()
    # the very first time: the welcome card
    b = Page(p, theme='dark', fresh=True); b.w(500)
    check('first time: asks to download the map', b.vis('welcome') and b.region['name'] in b.E("$('welcome').textContent"))
    check('no tips before there is a map', not b.vis('help')); b.shot('welcome')
    b.E("window.chip = $('wel-city').children[0]"); b.w(3500); check('the city buttons stay as the card refreshes', b.E("chip.isConnected && chip === $('wel-city').children[0]")); b.close()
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
