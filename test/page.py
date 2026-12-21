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
    a.E("$('gear').click()"); a.w(800); t = a.E("$('data-text').textContent"); check('settings show the map data', a.region['name'] in t, t)
    a.shot('settings'); a.E("$('set-back').click()")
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
    h.g.click('#gear'); h.g.click('#help-open'); check('again from settings', h.vis('help'))
    check('back closes it', h.E("app.back()") is True and not h.vis('help')); check('no errors with the basics', not h.errs, h.errs[:3]); h.close()
    # day look, for the pictures
    if SHOTS:
        c = Page(p, theme='light'); c.loc(la, lo); c.E("map.jumpTo({center:[%f,%f], zoom: 14.5})" % (lo, la)); c.w(2500); c.shot('day'); c.close()
print(f'{bad} failed' if bad else 'all good'); sys.exit(1 if bad else 0)
