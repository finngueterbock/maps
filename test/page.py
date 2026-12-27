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


def two_places(a):
    # whatever these words find from the north of the region and from the south, 2 km apart or more
    (x, y), box = a.region['centre'], a.region['bbox']; dy = (box[3] - box[1]) / 5; got = []; far = 0
    for q in STATION + ('park', 'kirche', 'church', 'schule', 'school', 'hotel', 'bar'):
        got += [r for at in (y + dy, y - dy) for r in a.E(f"offFind({json.dumps(q)}, [{at}, {x}])")[:3]]
        far, h, to = max(((a.E(f"dist([{m['lon']}, {m['lat']}], [{n['lon']}, {n['lat']}])"), m, n) for m in got[:3] for n in got), key=lambda t: t[0], default=(0, None, None))
        if far > 2000: break
    return far, h, to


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
    far, h, to = two_places(a)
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


# a clock to wind on, what's been said, and a rider: put(m, off, secs, spd) and ride(to, pace) along the route
CLOCK = """(() => { const real = Date.now.bind(Date); let ahead = 0; Date.now = () => real() + ahead; window.spoken = []; const was = window.say; window.say = (t) => { spoken.push(t); was(t); };
      // you're m metres along the route and `off` to the right of it, `secs` after the last time
      window.put = (m, off = 0, secs = 1, spd = 5) => { const { o, c } = S.nav || { o: S.res.options[S.sel], c: cumul(S.res.options[S.sel].line) }; const [x, y] = posAt(o.line, c, m); const b = ((bearingOf([x, y], posAt(o.line, c, m + 20)) + 90) * Math.PI) / 180;
        ahead += secs * 1000; fromPhone('loc', { la: y + (off * Math.cos(b)) / 111320, lo: x + (off * Math.sin(b)) / (111320 * Math.cos((y * Math.PI) / 180)), acc: 5, spd, t: Date.now() }); };
      // which side of the route (1 right, -1 left) leads away from it at m, all the way out to `far` metres: a road may double back
      window.awaySide = (m, far) => { const { o, c } = S.nav; const [x, y] = posAt(o.line, c, m); const b = ((bearingOf([x, y], posAt(o.line, c, m + 20)) + 90) * Math.PI) / 180; const d = (k, off) => project(o.line, c, [x + (k * off * Math.sin(b)) / (111320 * Math.cos((y * Math.PI) / 180)), y + (k * off * Math.cos(b)) / 111320], 1, o.line.length).d;
        const least = (k) => { let q = 1e9; for (let off = 45; off <= far; off += 9) q = Math.min(q, d(k, off)); return q; }; const [x1, x2] = [least(1), least(-1)]; window.awayBy = Math.max(x1, x2); return x1 >= x2 ? 1 : -1; };
      // the first place from m on where leaving the route really does: walking off it doesn't come near another bit of it
      window.clearOf = (m, far) => { for (let q = m; q < S.nav.o.metres - 400; q += 40) { awaySide(q, far); if (awayBy > 42) return q; } return m; };
      window.ride = (to, pace = 1) => { const n = S.nav; const c = n.onfoot ? null : n.o.change; const v = (c ? c.m / c.ride : n.o.metres / n.o.secs) / pace; for (let m = n.m; m < to; m += v * 2) put(m, 0, 2, v); }; })()"""


def guiding(p):
    """a trip with the clock wound on: waiting, stops and new routes don't upset the arrival time, and it only speaks up when it should"""
    a = Page(p); _, h, to = two_places(a)
    a.loc(h['lat'], h['lon']); a.E("S.to = %s; plan()" % json.dumps(dict(name='There', kind='Pin', lat=to['lat'], lon=to['lon']))); a.g.wait_for_function("S.res && S.res.options", timeout=30000)
    a.E(CLOCK)
    # standing 60 m from where the line starts, as in a big building
    a.E("put(5, 60, 1, 0); $('go').click()"); a.w(500); a.E("for (let i = 0; i < 60; i++) put(5, 60 + (i % 5), 1, 0)"); a.w(300)
    check('standing away from the line before setting off: no new route', a.E("S.nav.reroutes === 0 && !S.nav.going && !spoken.includes('Rerouting')"))
    a.E("ride(700)"); check('riding as planned: the wait and the pace leave the arrival time alone', a.E("S.nav.going && Math.abs(paceNow(S.nav) - 1) < 0.03"), a.E("[S.nav.act, S.nav.due].map(Math.round)"))
    t = a.E("S.nav.act"); a.E("for (let i = 0; i < 300; i++) put(S.nav.m, 0, 1, 0)"); check('five minutes at a level crossing: 90 s of it counts', 60 <= a.E("S.nav.act") - t <= 95, a.E("S.nav.act") - t)
    # a road that changes its name shows, but isn't spoken
    a.E("S.nav.o.steps = [{ m: S.nav.m + 60, kind: 'continue', mod: '', a: 0, onto: 'Somewhere Else', text: 'Carry on onto Somewhere Else' }, ...S.nav.o.steps.filter((s) => s.m > S.nav.m + 200)]; put(S.nav.m + 8)")
    shown = a.E("$('turn-name').textContent"); a.E("ride(S.nav.m + 100)"); check('a new name on the same road: on screen, not spoken', shown == 'Somewhere Else' and not a.E("spoken.some((t) => /carry on/i.test(t))"), shown)
    # off the route with the screen off
    a.E("fromPhone('away', { on: true })"); a.w(1000); a.E("window.was = { o: S.nav.o, act: S.nav.act, at: map.getCenter().toArray().join(), m: S.nav.m }; { const k = awaySide(was.m, 168); for (let i = 1; i <= 14; i++) put(was.m, k * i * 12, 1); }")
    a.g.wait_for_function("S.nav.o !== was.o", timeout=30000); a.w(300)
    check('off the route with the screen off: one new route, said once', a.E("S.nav.reroutes") == 1 and a.E("spoken.filter((t) => t === 'Rerouting').length") == 1, a.E("spoken.slice(-2)"))
    check('the map is left alone meanwhile', a.E("map.getCenter().toArray().join() === was.at")); check('and the pace so far is kept', a.E("S.nav.act >= was.act"))
    a.E("fromPhone('away', { on: false })"); a.w(1200); check('back on screen: the map is on you', a.E("dist(map.getCenter().toArray(), [S.me.lo, S.me.la])") < 400 and a.E("map.getCenter().toArray().join() !== was.at"))
    a.E("ride(S.nav.m + 200, 1.5); keepNav()"); check('riding slower than planned: later, but not by all of it', 1.02 < a.E("paceNow(S.nav)") < 1.3, a.E("paceNow(S.nav)")); a.shot('guiding-late')
    k = a.E("(() => { const k = JSON.parse(localStorage.getItem('maps.nav')); return [k.act === S.nav.act, k.due === S.nav.due, k.going]; })()"); check('kept, in case the page starts again', k == [True, True, True], k)
    a.E("$('nav-end').click()"); a.w(1500); check('guiding: no errors', not a.errs, a.errs[:3]); a.close()


def to_the_bike(p):
    """a bike trip started early: hanging about and walking to the bike don't count, and it sets off from where you ride"""
    a = Page(p); _, h, to = two_places(a); a.E('LEARN.on = false')
    def start():
        a.loc(h['lat'], h['lon']); a.E("S.to = %s; SET.mode = 'ebike'; plan()" % json.dumps(dict(name='There', kind='Pin', lat=to['lat'], lon=to['lon']))); a.g.wait_for_function("S.res && S.res.options", timeout=30000); a.E("$('go').click()"); a.w(500)
    a.E(CLOCK); start(); a.E("spoken.length = 0; window.was = S.nav.o; window.t0 = Date.now()")
    # about for five minutes, then 300 m away from the line on foot, with a few metres of GPS wobble
    a.E("window.side = awaySide(20, 320); for (let i = 0; i < 300; i++) put(5, (i % 7) - 3, 1, 0.2)"); check('hanging about: still waiting, and says so', a.E("!S.nav.going") and a.vis('set-off')); a.shot('waiting-to-ride')
    a.E("for (let i = 0; i < 215; i++) put(20, side * (i * 1.4 + (i % 3) * 3), 1, 1.4)"); a.w(500)
    check('walking to a bike: no new route, nothing said', a.E("!S.nav.going && S.nav.o === was && S.nav.reroutes === 0 && !spoken.length"), a.E("spoken"))
    check('and the pace is left alone', a.E("S.nav.act === 0 && S.nav.due === 0"))
    a.E("put(20, side * 420, 1, 0.3); for (let i = 0; i < 20; i++) put(20, side * 420, 1, 0.3)"); check("a jump in the GPS isn't riding", a.E("!S.nav.going"))
    a.E("for (let i = 0; i < 60; i++) put(20, side * 300, 1, 0)"); a.E("for (let i = 1; i <= 18; i++) put(20, side * (300 + i * 5), 1, 5)"); a.g.wait_for_function("S.nav.o !== was", timeout=30000); a.w(300)
    check('riding: a route from there, not as leaving the last one', a.E("S.nav.going && S.nav.reroutes === 0 && S.nav.first === S.nav.o && !spoken.includes('Rerouting') && spoken.length > 0") and not a.vis('set-off'), a.E("spoken"))
    a.E("ride(S.nav.m + 400)"); check('the arrival time goes by the ride', a.E("Math.abs(paceNow(S.nav) - 1) < 0.05"), a.E("paceNow(S.nav)"))
    a.E("$('nav-end').click()"); a.w(1500); a.E("$('done-skip').click()"); a.w(300)
    # a new route part way along "Another way" is the one most like it, not whichever else has that name
    a.loc(h['lat'], h['lon']); a.E("S.to = %s; SET.mode = 'fixie'; plan()" % json.dumps(dict(name='There', kind='Pin', lat=to['lat'], lon=to['lon']))); a.g.wait_for_function("S.res && S.res.options", timeout=30000)
    x = a.E("(() => { const os = S.res.options.map((o) => ({ ...o, name: 'Another way' })); const on = (o, i = 1) => sameKind(os, { o: { ...o, name: 'Another way' }, i }); const far = { line: os[0].line.map(([x, y]) => [x + 0.2, y]) }; const named = S.res.options; return [os.length, os.every((o) => on(o) === o || same2(on(o), o)), on(far) === os[0], sameKind(named, { o: named[named.length - 1], i: 1 }).name === named[named.length - 1].name]; function same2(p, q) { return Math.abs(p.metres - q.metres) < 0.1 * q.metres; } })()")
    check('Another way: a new route carries on with it', x[0] > 1 and all(x[1:]), x)
    # start now, by hand; and resuming keeps it
    start(); a.E("window.was = S.nav.o; for (let i = 0; i < 120; i++) put(20, awaySide(20, 200) * i * 1.4, 1, 1.4)"); check('Start now is there', a.vis('set-off') and a.E("!S.nav.going")); a.E("$('set-off').click()"); a.g.wait_for_function("S.nav.o !== was", timeout=30000); check('Start now: a route from here', a.E("S.nav.going") and not a.vis('set-off'))
    a.E("$('nav-end').click()"); a.w(1200)
    # what's kept of a recording: the ride, not the walk to it; and a slow start by bike stays, a hill counting as riding
    t = a.E("""(() => { const mk = (parts) => { let t = 1e12; let y = 0; const l = []; for (const [secs, v] of parts) for (let i = 0; i < secs; i++) { t += 1000; y += v; l.push({ t, la: REGION.centre[1] + y / 111195, lo: REGION.centre[0], acc: 5, spd: v }); } return l; };
      const s = (l, m) => { const r = rideOnly(l, m); return Math.round((r[r.length - 1].t - r[0].t) / 1000); };
      return [s(mk([[240, 1.4], [60, 0], [600, 5]]), 'ebike'), s(mk([[240, 1.4], [600, 5]]), 'walk'), s(mk([[180, 2.4], [600, 5]]), 'fixie'), s(mk([[600, 5], [100, 0], [300, 1.4]]), 'fixie'), ridingFrom(mk([[900, 1.9]])), ridingFrom(mk([[60, 0], [120, 2.4]]))]; })()""")
    check('kept: the ride without the walk to it, and no less', 595 <= t[0] <= 612 and t[1] == 839 and t[2] == 779 and t[3] == 999 and t[4] == -1 and 45 <= t[5] <= 62, t)
    check('to the bike: no errors', not a.errs, a.errs[:3]); a.close()


def walks_and_marks(p):
    """an e-bike there with the end on foot, bad roads and junctions kept away from, and slow zones"""
    a = Page(p); _, h, to = two_places(a); a.loc(h['lat'], h['lon']); a.E('LEARN.on = false')      # or the rides made here would change the routes under it
    a.E("S.to = %s; SET.mode = 'ebike'; plan()" % json.dumps(dict(name='There', kind='Pin', lat=to['lat'], lon=to['lon']))); a.g.wait_for_function("S.res && S.res.options", timeout=30000); a.w(500)
    check('e-bike: a time to be there can be set', a.vis('by') and a.E("$('by-t').value") == '')
    ride_ = a.E("S.res.options[0].secs"); walk_ = a.E("offPlan({ ...S.plan.body, mode: 'walk', bike: undefined, one: true }).then((r) => r.options[0].secs)")
    # half way between riding it and walking it
    t = a.E(f"clock(Date.now() + {(ride_ + walk_) / 2 + 300} * 1000)"); a.g.fill('#by-t', t); a.g.wait_for_function("S.by && S.res && S.res.by", timeout=60000); a.w(1500)
    o = a.E("(({ name, secs, metres, change, steps }) => ({ name, secs, metres, change, n: steps.filter((s) => s.change).length }))(S.res.options[0])"); c = o['change']; print('     ', a.E("$('by-say').textContent"), '|', a.E("document.querySelector('#cards .sub').textContent"))
    check('ride, then walk, and there in time', c and o['n'] == 1 and o['secs'] <= a.E('byLeft()') and c['walk'] > 240 and c['ride'] < ride_, [o['name'], round(o['secs'] / 60), round(c['ride'] / 60), round(c['walk'] / 60)]); a.shot('walk-the-end')
    check('riding it all is there to compare', a.E("S.res.options.some((x) => x.name === 'Ride all the way')"))
    a.E(CLOCK); a.E("$('go').click()"); a.w(500); m = c['m']
    check('the time to walk is in the arrival time', abs(a.E("planSecs(S.nav.o, S.nav.o.metres) - S.nav.o.secs")) < 2 and abs(a.E(f"planSecs(S.nav.o, {m})") - c['ride']) < 2)
    a.E("byAt = Date.now(); navMore(true)"); a.w(400); check('Walk now, in place of Fastest and Best', a.vis('nm-walk') and not a.vis('nm-fast')); a.shot('walk-pane'); a.E("navMore(false); byAt = Date.now() + 9e9")
    a.E(f"ride({m} - 100)"); check('still riding just before the spot', a.E("!S.nav.onfoot")); a.E(f"ride({m} + 30)"); a.w(200)
    check('told to leave the bike, once', a.E("S.nav.onfoot && spoken.filter((t) => /^Leave the bike here/.test(t)).length === 1"), a.E("spoken.filter((t) => /bike/.test(t))"))
    a.E("ride(clearOf(S.nav.m, 144)); window.was = S.nav.o; { const m = S.nav.m; const k = awaySide(m, 144); for (let i = 1; i <= 16; i++) put(m, k * i * 9, 2, 1.4); window.still = () => { if (S.nav.o === was) put(m, k * 144, 2, 0); }; }")
    for _ in range(60):     # the phone keeps saying where it is, so a try that comes to nothing is followed by another
        if a.E("S.nav.o !== was"): break
        a.w(500); a.E("still()")
    check('off the route on foot: a walking route', a.E("!S.nav.o.change && S.nav.o.name.startsWith('Best walk')"), a.E("S.nav.o.name"))
    a.E("$('nav-end').click()"); a.w(1200); a.E("$('done-skip').click()"); a.w(400); check('the time is forgotten after the trip', a.E("S.by") is None)
    # running late: the spot moves on
    a.loc(h['lat'], h['lon']); a.w(300)
    a.E("Object.assign(S, { to: %s }); SET.mode = 'ebike'; S.by = Date.now() + %d; plan()" % (json.dumps(dict(name='There', kind='Pin', lat=to['lat'], lon=to['lon'])), ((ride_ + walk_) / 2 + 300) * 1000)); a.g.wait_for_function("S.res && S.res.by && S.res.options[0].change", timeout=60000); a.w(800)
    a.E("spoken.length = 0; $('go').click()"); a.w(300); a.E("ride(150); window.was = S.nav.o; S.by -= Math.min(600, was.change.walk * 0.5) * 1000; byAt = 0; put(S.nav.m + 8, 0, 2)"); a.g.wait_for_function("S.nav.o !== was", timeout=60000); a.w(300)
    check('running late: ride further before walking', a.E("!S.nav.o.change || S.nav.o.change.walk < was.change.walk") and a.E("spoken.some((t) => /^Running late/.test(t))"), a.E("spoken.slice(-1)")); a.E("$('nav-end').click()"); a.w(1200)
    a.E("$('done-skip').click()"); a.w(400)
    # a bad road, marked afterwards by tapping the line of a ride
    a.E("S.to = %s; SET.mode = 'fixie'; plan()" % json.dumps(dict(name='There', kind='Pin', lat=to['lat'], lon=to['lon']))); a.g.wait_for_function("S.res && S.res.options", timeout=30000); a.w(300)
    a.E("window.old = S.res.options[0]; window.mid = posAt(old.line, cumul(old.line), old.metres / 2); $('sheet-x').click(); showRide({ id: 'x', t: Date.now(), mode: 'cycle', metres: old.metres, secs: old.secs, moving: old.secs, line: old.line, a: old.line[0], b: old.line[old.line.length - 1] })"); a.w(1200)
    a.E("map.jumpTo({ center: mid, zoom: 16 })"); a.w(1200); check('a ride says it can be marked', a.vis('vw-tip')); x, y = a.E("(() => { const q = map.project(mid); return [q.x, q.y]; })()"); a.g.mouse.click(x, y); a.g.wait_for_function("marking && marking.got", timeout=20000); a.w(400)
    a.g.click('#mark-kinds [data-k="road"]'); a.w(300); check('tapped: the road there', a.vis('mark') and a.E("SRC.markpick.features.length") > 0, a.E("$('mark-name').textContent + ', ' + $('mark-hint').textContent")); a.shot('mark'); a.g.click('#mark-ok'); a.w(500); check('marked, with a way back', a.E("marksNow().length") == 1 and a.vis('toast') and not a.vis('mark'), a.E("$('toast').textContent")); a.E("hideRide()")
    on = "((o) => { const S_ = new Set(marksNow()[0].lines.flat().map(String)); return o.line.filter((q) => S_.has(String(q))).length; })"
    a.E("S.res = null; S.to = %s; plan()" % json.dumps(dict(name='There', kind='Pin', lat=to['lat'], lon=to['lon']))); a.g.wait_for_function("S.res && S.res.options", timeout=30000); b4, af = a.E(f"[{on}(old), {on}(S.res.options[0])]"); more = a.E("offPlan(withMarks({ ...S.plan.body, one: true })).then((r) => r.options[0].secs)") - a.E("offPlan({ ...S.plan.body, one: true }).then((r) => r.options[0].secs)")
    check('the next plan goes another way', b4 > 0 and af < b4, f'{b4} points on it, then {af}, {more} s longer')
    a.E("$('sheet-x').click(); openOpt('routes')"); a.w(300); check('listed in Route options', a.E("$('marks-list').children.length") == 1, a.E("$('marks-text').textContent")); a.shot('marks-list'); a.g.click('#marks-list button'); a.w(1200); check('from there: shown, and removable', a.vis('mark-del') and a.vis('mark')); a.g.click('#mark-del'); a.w(300); check('removed', a.E("marksNow().length") == 0)
    a.E("openOpt('routes')"); a.g.click('#marks-add'); a.g.wait_for_function("marking && ($('mark-name').textContent !== '…')", timeout=20000); check('Add: a road picked on the map', a.vis('mark') and not a.vis('opt'), a.E("$('mark-name').textContent")); a.E('app.back()'); check('back puts it away', not a.vis('mark'))
    # a pin's flag: a junction
    a.E("(async () => { const n = old.steps.find((s) => s.kind === 'turn' && s.m > 200); $('sheet-x').click(); showPin({ name: 'x', kind: 'Pin', lat: n.ll[1], lon: n.ll[0] }); })()"); a.w(700); check('a pin has a flag', a.vis('pin-mark')); a.g.click('#pin-mark'); a.g.wait_for_function("marking && marking.got", timeout=20000); a.w(200)
    if a.E("!!marking.got.junction"): a.g.click('#mark-kinds [data-k="junction"]'); a.w(200); a.shot('mark-junction'); a.g.click('#mark-ok'); a.w(200); check('a junction marked', a.E("marksNow().some((m) => m.k === 'junction')"), a.E("marksNow()[0].name")); a.E("putMarks((M) => { for (const k of Object.keys(M)) delete M[k]; }, 'test')")
    else: a.E('closeMark()')
    # an e-bike ride with a steady crawl in the middle: asked about, remembered, then planned for; a later quick ride through clears it
    a.E("""window.track = (v) => { const c = cumul(old.line); const pts = []; let t = Date.now() - 3e6; for (let m = 0; m < old.metres;) { const k = v(m / old.metres); const q = posAt(old.line, c, m); pts.push({ t, la: q[1], lo: q[0], acc: 5, spd: k / 3.6 }); m += k / 3.6; t += 1000; } return pts; }; 0""")
    got = a.E("(() => { const c = crawls(track((f) => (f > 0.4 && f < 0.6 ? 13 : 21))); return [c.slow.length, c.slow[0] && c.slow[0].v, c.slow[0] && c.slow[0].metres / old.metres, crawls(track(() => 21)).slow.length, crawls(track((f) => (f > 0.4 && f < 0.6 ? 13 + 6 * Math.sin(f * 400) : 21))).slow.length]; })()")
    check('a steady crawl is noticed, a steady ride or a stop-start one is not', got[0] == 1 and 12 < got[1] < 14 and 0.15 < got[2] < 0.25 and got[3] == 0 and got[4] == 0, got)
    a.E("$('done').hidden = false; noticeSlow(track((f) => (f > 0.4 && f < 0.6 ? 13 : 21)))"); a.w(800); check('and asked about', a.vis('done-slow'), a.E("$('done-slow').textContent")); a.shot('slow-zone'); a.g.click('#slow-yes'); a.w(300)
    slow = "offPlan(withMarks({ a: [old.line[0][1], old.line[0][0]], b: [old.line[old.line.length - 1][1], old.line[old.line.length - 1][0]], mode: 'cycle', bike: '%s' })).then((r) => Math.max(...r.options.map((o) => o.slow || 0)))"
    check('then it counts on an e-bike, and only there', a.E(slow % 'ebike') > 100 and a.E(slow % 'fixie') == 0, a.E(slow % 'ebike'))
    a.E("noticeSlow(track(() => 21))"); a.w(500); check('ridden quickly later: not slow after all', a.E(slow % 'ebike') < 60, a.E(slow % 'ebike'))
    check('walks and marks: no errors', not a.errs, a.errs[:3]); a.close()


def learning(p):
    """it learns from the way you went: not when you asked for the fastest, not when you say so, and never the fastest or shortest themselves"""
    a = Page(p); _, h, to = two_places(a); dest = json.dumps(dict(name='There', kind='Pin', lat=to['lat'], lon=to['lon']))
    a.E("window.raws = {}; const N0 = N.ride; N.ride = (id) => (raws[id] ? JSON.stringify(raws[id]) : N0.call(N, id)); 0"); a.loc(h['lat'], h['lon'])
    plan = lambda: (a.E("S.res = null; S.to = %s; SET.mode = 'fixie'; plan()" % dest), a.g.wait_for_function("S.res && S.res.options", timeout=30000), a.w(300))
    # a ride along an option, as the phone would have recorded it: finished() is what runs when a trip ends
    a.E("""window.rode = (id, along, picked, mode = 'fixie', pace = 1) => { const c = cumul(along.line); const pts = []; const v = along.metres / along.secs / pace; let t = Date.now() - along.secs * pace * 1000; for (let m = 0; m <= along.metres; m += v * 2, t += 2000) { const q = posAt(along.line, c, m); pts.push({ t, la: q[1], lo: q[0], acc: 5, spd: v }); }
      raws[id] = [{ type: 'start', kind: 'nav', mode, goal: 'usual', option: { name: picked.name } }, ...pts]; finished(id, { started: pts[0].t, meta: raws[id][0] }, { first: picked, o: picked, reroutes: 0, late: 0 }); }; 0""")
    plan(); a.E("window.os = S.res.options; window.best = os[0]; window.other = os.find((o) => !/^best|fastest|shortest/i.test(o.name)) || os[os.length - 1]; $('sheet-x').click()"); share = "((o) => { const s = new Set(other.line.map(String)); return o.line.filter((q) => s.has(String(q))).length / o.line.length; })"
    a.E("rode('one', other, best)"); a.g.wait_for_function("LEARN.did.one", timeout=30000); a.w(600); check('learned from going another way, and says what', a.vis('done-learn') and a.E('LEARN.n') == 1, a.E("$('done-learn').textContent")); a.shot('learned')
    a.g.click('#learn-undo'); a.w(500); check('just this once: forgotten', a.E('LEARN.n') == 0 and a.E("!LEARN.all.y && LEARN.all.d.every((x) => Math.abs(x) < 1e-6)"), a.E("$('toast').textContent")); a.E("$('done-skip').click()"); a.w(300)
    a.E("rode('two', other, { ...other, name: 'Fastest' })"); a.g.wait_for_function("LEARN.did.two", timeout=30000); a.w(400); check('a trip for the fastest teaches no taste, only speed', a.E('LEARN.n') == 0 and a.E('LEARN.speed.cycle.length') == 2 and a.vis('done-learn'), a.E("$('done-learn').querySelector('span').textContent")); a.E("$('done-skip').click()"); a.w(300)
    for k in range(5): a.E(f"rode('r{k}', other, best, 'fixie', 1.2)"); a.g.wait_for_function(f"LEARN.did.r{k}", timeout=30000); a.w(200); a.E("$('done-skip').click()"); a.w(150)
    was = a.E(f"{share}(best)"); plan(); now = a.E(f"{share}(S.res.options[0])"); check('five rides that way: best for you leans to it', now > was, f'{was:.0%} of it before, {now:.0%} now'); secs = a.E("[os, S.res.options].map((x) => x.find((o) => /fastest/i.test(o.name)).metres)"); check('the fastest is the same way as before', abs(secs[0] - secs[1]) < 120, secs)
    check('and it knows how fast you go', 1.02 < a.E("speedOf('cycle')") < 1.25, a.E("speedOf('cycle')")); a.E("$('sheet-x').click(); $('you-open').click(); $('gear').click()"); a.w(400); a.g.click('#settings [data-opt="learn"]'); a.w(400); a.shot('learning'); check('Settings says what it has learned', a.E("$('learn-list').children.length") > 0, a.E("[...$('learn-list').children].map((x) => x.textContent).join(' | ')"))
    a.g.click('#learn'); a.w(500); plan(); a.w(200); check('turned off: as it was at the start', a.E("S.res.options[0].metres === best.metres && S.res.options[0].secs === best.secs")); a.E("$('sheet-x').click()"); a.E("$('learn').click()"); a.w(400); a.E("$('learn-reset').click()"); a.w(400); check('start again: nothing learned', a.E('LEARN.n') == 0 and a.E('LEARN.all') is None)
    a.g.click('#toast button'); a.w(400); check('and undone', a.E('LEARN.n') == 5)
    # the ratings, and it all still there after the app's closed
    d = a.E('LEARN.all.d[7]'); a.E("(() => { app.back(); app.back(); app.back(); })()"); a.E("rode('six', best, best)"); a.g.wait_for_function("LEARN.did.six", timeout=30000); a.E("$('verdict').children[2].click(); [...$('reasons').children].find((b) => b.dataset.r === 'hills').click(); $('done-send').click()"); a.w(900); check('too hilly: climbs count for more', a.E('LEARN.all.d[7]') > d + 0.05)
    n = a.E('[LEARN.n, LEARN.all.y.length]'); a.g.reload(); a.g.wait_for_function("document.body.classList.contains('map-ready')", timeout=30000); a.w(800); check('kept when the app opens again', a.E('[LEARN.n, LEARN.all.y.length]') == n, n)
    check('learning: no errors', not a.errs, a.errs[:3]); a.close()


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
    a.g.click('#sug-x'); a.w(400); check('not that: gone', not a.vis('sug')); a.g.click('#toast button'); a.w(200); check('and a way to stop them for good', a.E('SET.sugs') is False)



def pictures(p, a_, b_):
    """the README's pictures, between two places anyone might go: light first, then dark and battery saver"""
    def ready(theme='light', lite=False):
        a = Page(p, theme=theme); a.g.set_viewport_size({'width': 412, 'height': 915}); a.E(f"SET.palette = 'violet'; SET.lite = {json.dumps(lite)}; save(); liteNow(); restyle()"); a.w(600)
        at = a.region['centre'][::-1]; h, to = (a.E(f"offFind({json.dumps(q)}, {at})")[0] for q in (a_, b_)); a.loc(h['lat'], h['lon']); a.w(400)
        a.E('S.to = %s; plan()' % json.dumps(dict(name=to['name'], kind=to['kind'], lat=to['lat'], lon=to['lon']))); a.g.wait_for_function('S.res && S.res.options', timeout=30000); a.w(2500); return a, h, to
    def ride(a, on=0.3):     # along the route to a little before a turn
        a.E("$('go').click()"); a.w(1200); m = a.E(f"(() => {{ const l = S.nav.o.steps.filter(s => s.kind === 'turn' && s.m > S.nav.o.metres * {on} && Math.abs(s.a) > 60 && !/^the /.test(s.onto)); return l[0].m; }})()")
        for back in (160, 150, 140, 130, 120): x, y, b = a.E(f"[...posAt(S.nav.o.line, S.nav.c, {m - back}), lineBrg(S.nav, {m - back})]"); a.E('S.nav.m = 0; S.nav.i = 1'); a.loc(y, x, spd=5.3, brg=b); a.w(700)
        a.w(2500)
    a, h, to = ready(); a.shot('plan')
    ride(a); a.shot('guide'); a.E('navMore(true)'); a.w(800); a.shot('pane'); a.close()
    a, h, to = ready(); a.g.evaluate(MADE, [h, to]); a.E("$('sheet-x').click(); openYou()"); a.w(1500); a.shot('you'); a.E("document.querySelector('#you-trips li button').click()"); a.w(1200); a.shot('trip'); a.close()
    a, h, to = ready('dark'); ride(a); a.shot('dark'); a.close()
    a, h, to = ready('dark', True); ride(a); a.shot('saver'); check('pictures taken', not a.errs, a.errs[:3]); a.close()

def cities(p):
    # changing city, by hand and by where you are (with more than one city built)
    c = Page(p); names = c.E('CITIES.map(x => x.name)')
    if len(names) > 1:
        ready = "document.body.classList.contains('map-ready') && REGION.slug === '%s'"
        def become(slug): c.g.wait_for_function(ready % slug, timeout=30000); c.w(2000)
        one, two = c.E('CITIES.slice(0, 2)')
        rows = "[...document.querySelectorAll('#city-list [data-city]')].map(b => b.dataset.city)"
        c.E("$('gear').click(); openOpt('data')"); c.w(400); c.g.click('#city-open'); c.w(300)
        check('Cities: every one of them', sorted(c.E(rows)) == sorted(c.E('CITIES.map(x => x.slug)')) and c.vis('cities'), c.E(rows))
        check('starts on Auto', c.E("$('city-auto').checked") is True); c.shot('cities')
        c.g.fill('#city-find', two['name'][:5].lower()); check('Cities: finds one by name', two['slug'] in c.E(rows) and one['slug'] not in c.E(rows), c.E(rows))
        c.g.fill('#city-find', 'zzzz'); check('Cities: says when there is none', c.E(rows) == [] and 'No city' in c.E("$('city-list').textContent")); c.g.fill('#city-find', '')
        check('back: Cities, then settings', c.E('app.back()') is True and not c.vis('cities') and c.vis('opt')); c.g.click('#city-open'); c.w(300)
        c.g.click(f'#city-list [data-city="{two["slug"]}"] > button'); become(two['slug'])
        check('picked by hand: the other city', c.E('CITYAUTO') is False and two['name'] in c.E("$('version').textContent"))
        check('its search and streets load', c.E("Promise.all([offLoad('route'), offLoad('places')]).then(r => r.every(Boolean))"))
        c.loc(*one['centre'][::-1]); c.w(1500); check('by hand: stays put when you are somewhere else', c.E('REGION.slug') == two['slug'])
        c.g.goto(f"{URL}/?at={one['centre'][1]},{one['centre'][0]}"); become(two['slug'])     # opened again, still in the other city
        c.E("history.replaceState(null, '', '/')")     # the place in the address would put you back there after each change of city
        mid = c.E('map.getCenter().toArray()'); check('by hand: the map opens on the city, not its edge nearest you', all(abs(x - y) < 0.001 for x, y in zip(mid, two['centre'])), mid)
        c.E("$('gear').click(); openOpt('data')"); c.w(300); c.g.click('#city-open'); c.g.click('#cities .set'); become(one['slug'])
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
    b.g.click('#wel-city'); b.w(300); check('another city, from the welcome card, on top of it', b.vis('cities') and b.E("!!document.elementFromPoint(innerWidth / 2, innerHeight / 2).closest('#cities')")); b.E('app.back()'); check('back to the welcome card', b.vis('welcome') and not b.vis('cities')); b.close()
    # maps that aren't on the phone yet, with a phone that says so
    f = Page(p); f.E("""(() => { const at = REGION.centre; const far = [at[0] + 20, at[1]]; const more = (slug, name, centre, o) => ({ slug, name, country: 'GB', centre, bbox: [centre[0] - .2, centre[1] - .1, centre[0] + .2, centre[1] + .1], bytes: 42e6, built: '20270102-0000', ...o });
      window.L = [{ ...REGION, bbox: [at[0] - .1, at[1] - .1, at[0] + .1, at[1] + .1], have: true, inUse: true, here: 90e6, stamp: '20270101-0000' }, more('neartown', 'Neartown', [at[0] + .9, at[1]]), more('fartown', 'Fårtown', far), more('oldtown', 'Oldtown', [far[0], far[1] - 1], { have: true, here: 40e6, stamp: '20260101-0000', newer: true })]; window.did = [];
      const set = (s, o) => Object.assign(L.find((c) => c.slug === s), o);
      N.cities = () => JSON.stringify(L); N.citiesCheck = () => did.push('check'); N.cityGet = (s) => { did.push('get ' + s); set(s, { busy: true, got: 21e6, size: 42e6 }); }; N.dataStop = () => { did.push('stop'); L.forEach((c) => { c.busy = false; }); };
      N.cityDelete = (s) => { did.push('delete ' + s); set(s, { have: false }); return true; }; N.city = (s, a) => did.push(`city ${s} ${a}`); N.dataGet = () => did.push('dataGet'); citiesNow(); })()""")
    row = lambda s: f.E("document.querySelector('#city-list [data-city=%s]').textContent" % s); heads = lambda: f.E("[...document.querySelectorAll('#city-list .month')].map(x => x.textContent)")
    f.loc(f.region['centre'][1], f.region['centre'][0]); f.w(300); f.E('openCities()'); f.w(300); check('Cities: asks for the latest list', f.E('did') == ['check'])
    check('Cities: here, near you, and the rest', heads() == ['On this phone', 'Near you', 'More cities'], heads()); check('Cities: how big each is', '42 MB' in row('neartown') and 'United Kingdom' in row('neartown'), row('neartown')); f.shot('cities-get')
    f.g.fill('#city-find', 'fartown'); check('Cities: accents or not', f.E("document.querySelectorAll('#city-list [data-city]').length") == 1); f.g.fill('#city-find', '')
    f.g.click('#city-list [data-city=neartown] .ride-gpx'); f.w(500); check('Cities: downloads one to have ready, staying where you are', f.E('did').count('get neartown') == 1 and not any(x.startswith('city ') for x in f.E('did')) and '50%' in row('neartown'), (f.E('did'), row('neartown')))
    f.g.click('#city-list [data-city=neartown] .ride-gpx'); f.w(500); check('Cities: and stops', 'stop' in f.E('did') and 'Downloading' not in row('neartown'))
    check('Cities: the one in use has no Delete', 'Delete' not in row(f.region['slug']) and 'In use' in row(f.region['slug']), row(f.region['slug'])); check('Cities: a newer map', 'Update' in row('oldtown'))
    f.g.click('#city-list [data-city=oldtown] .ride-gpx:last-child'); f.w(200); check('Cities: Delete asks first', 'Sure?' in row('oldtown') and 'delete oldtown' not in f.E('did')); f.g.click('#city-list [data-city=oldtown] .ride-gpx:last-child'); f.w(300)
    check('Cities: deleted, and still on offer', 'delete oldtown' in f.E('did') and 'Download' in row('oldtown'), row('oldtown')); f.E('app.back()'); check('Cities: back', not f.vis('cities'))
    to = lambda s: f.loc(*f.E("L.find((c) => c.slug === '%s').centre" % s)[::-1])
    f.E('did.length = 0; autoAt = 0'); to('neartown'); f.w(500); check('somewhere new: offers its map', f.vis('arrive') and 'Neartown' in f.E("$('arrive').textContent") and '42 MB' in f.E("$('arrive').textContent") and not f.E('did')); f.shot('arrive')
    f.E('app.back()'); f.E('autoAt = 0'); to('neartown'); f.w(500); check('somewhere new: not now, and it leaves it', not f.vis('arrive') and not f.E('did'), f.E('did'))
    f.E("S.to = {name: 'x', lat: 0, lon: 0}; autoAt = 0"); to('fartown'); f.w(500); check('somewhere new: not in the middle of a trip', not f.vis('arrive')); f.E('S.to = null; autoAt = 0'); to('fartown'); f.w(500)
    f.g.click('#arrive-yes'); f.w(200); check('somewhere new: download it and change to it', f.E('did') == ['city fartown true', 'dataGet'], f.E('did')); check('no errors with cities', not f.errs, f.errs[:3]); f.close()


def options(p):
    """settings where they're used, and lite mode with battery saver: on by itself, and off when you say so"""
    a = Page(p, theme='auto'); row = lambda k: a.E(f"document.querySelector('#settings [data-opt=\"{k}\"] em').textContent")
    _, h, to = two_places(a); la, lo = h['lat'], h['lon']; a.E("SET.theme = 'light'; save(); restyle()"); a.w(500)
    a.g.click('#you-open'); a.g.click('#gear'); a.w(500); check('settings: every row says what it is', all(row(k) for k in ('look', 'lite', 'routes', 'nav', 'data')), [row(k) for k in ('look', 'lite', 'routes', 'nav', 'data', 'app')])
    check('settings fit on one screen', a.E("(() => { const e = document.querySelector('.set-list'); return e.scrollHeight <= e.clientHeight + 1; })()")); check('nothing to fix: no permissions row', not a.vis('perm-card')); a.shot('settings-day')
    for k in ('lite', 'routes', 'nav', 'data', 'app'):
        a.g.click(f'#settings [data-opt="{k}"]'); a.w(450); check(f'its sheet: {k}', a.vis('opt') and a.E("[...document.querySelectorAll('.opt-part')].filter(e => !e.hidden).map(e => e.id)") == [f'opt-{k}']); a.shot(f'sheet-{k}')
        if k == 'nav': a.g.click('#voice')
        a.g.mouse.click(200, 60); a.w(250); check('a tap outside closes it', not a.vis('opt'))
    check('the row follows the change', 'oice' not in row('nav'), row('nav')); a.E("SET.voice = true; save(); app.back(); app.back()")
    a.g.click('#layers'); a.w(300); check('layers button: map and colours', a.vis('opt-look') and a.vis('opt')); a.g.click('#streets'); check('your streets off', a.E('SET.streets') is False); a.g.click('#streets'); a.E('app.back()')
    # battery saver
    lite = lambda: a.E("[lite(), document.documentElement.dataset.theme]")
    a.E("fromPhone('saver', {on: true})"); a.w(500); check('battery saver brings lite mode, and says so', lite() == [True, 'dark'] and a.vis('toast'), a.E("$('toast').textContent")); a.shot('saver')
    a.g.click('#toast button'); a.w(400); check('turned off from there: day again', lite() == [False, 'light'])
    a.E("localStorage.setItem('dev.saver', '1')"); a.g.add_init_script("localStorage.setItem('maps.set', JSON.stringify({theme: 'light'}))"); a.g.reload(); a.g.wait_for_function("document.body.classList.contains('map-ready')", timeout=30000); a.w(1500)
    check('opened again with battery saver still on: stays off', a.E('SAVER.on') is True and lite() == [False, 'light'])
    a.E("fromPhone('saver', {on: false})"); a.E("fromPhone('saver', {on: true})"); a.w(300); check('the next time battery saver comes on: lite again', lite() == [True, 'dark'])
    # while riding, with battery saver on: day with one tap
    for i in range(3): a.loc(la, lo); a.w(200)
    a.E("$('toast').hidden = true; S.to = %s; plan()" % json.dumps(dict(name='There', kind='Pin', lat=to['lat'], lon=to['lon']))); a.g.wait_for_function("S.res && S.res.options", timeout=30000); a.w(900)
    a.g.click('#style'); a.w(200); a.shot('route-menu'); a.g.click('.style-more'); a.w(400); check('route options from the kind of route', a.vis('opt-routes') and a.vis('opt') and not a.vis('goals')); n = a.E('S.planN'); a.g.click('#hills button[data-v="avoid"]'); a.w(300); check('a change there plans again', a.E('S.planN') > n); a.g.wait_for_function("S.res && S.res.options"); a.E("app.back(); SET.hills = 'normal'; save()")
    a.E("$('go').click()"); a.w(1200); a.E('navMore(true)'); a.w(600); check('guiding in battery saver mode, a turn close by readable', lite()[0] is True and a.E("(() => { const t = $('turn'); t.classList.add('soon'); const c = getComputedStyle(t); return c.color !== c.backgroundColor && c.color === getComputedStyle($('arrow')).color; })()") and a.E("$('nm-theme').disabled") is False); a.shot('nav-lite')
    check('over an hour reads 1h23, not 1h23 min', a.E("$('nav-min').hidden === $('nav-left').textContent.includes('h')"), a.E("$('nav-left').textContent"))
    a.g.click('#nm-theme'); a.w(800); check('Day while guiding turns lite off', lite() == [False, 'light']); a.shot('nav-day')
    sw = lambda i: a.E(f"$('{i}').getAttribute('aria-pressed')") == 'true'
    check('the switches show how things are', [sw(i) for i in ('nm-theme', 'nm-lite', 'nm-voice', 'nm-3d')] == [False, False, True, True])
    a.g.click('#nm-voice'); a.g.click('#nm-3d'); a.w(200); check('voice and 3D off in a tap, the pane still up', a.E('[SET.voice, SET.d3]') == [False, False] and not sw('nm-voice') and not sw('nm-3d') and a.E('navOpen()')); a.shot('nav-off')
    a.g.click('#nm-voice'); a.g.click('#nm-3d'); a.g.click('#nm-theme'); a.w(500); a.shot('nav-night')
    small = a.E("[...document.querySelectorAll('#navmore button')].filter(b => !b.hidden).map(b => [b.id, b.getBoundingClientRect(), b.scrollWidth > b.clientWidth]).filter(([, r, o]) => r.height < 48 || r.width < 48 || o).map(([i]) => i)"); check('every button is big enough for a thumb, and its words fit', not small, small)
    a.E('S.me.spd = 5; navTouch = Date.now() - 13000'); a.w(2500); check('left open while riding: it puts itself away', a.E('navOpen()') is False); a.E('S.me.spd = 0; navMore(true)'); a.w(400)
    a.g.click('#nm-fast'); a.g.wait_for_function("/fastest/i.test(S.nav.o.name)", timeout=30000); a.w(300); check('Fastest: planned again, and marked', a.vis('hud') and a.E("S.nav.o.name").lower().find('fastest') >= 0 and a.E('navOpen()') is False, a.E('S.nav.o.name'))
    # the turn arrow: each turn's own bend, ending the way the turn goes
    bad_ = a.E("""(() => { const out = []; for (const x of S.res.options) for (const s of x.steps) if (s.kind === 'turn' && s.mod !== 'uturn' && (Math.sign(bendOf(s)) !== (/left/.test(s.mod) ? -1 : 1) || Math.abs(Math.abs(bendOf(s)) - Math.abs(s.a)) > 8)) out.push([s.mod, s.a, bendOf(s)]); return out; })()"""); check('arrows bend as far as the turn', not bad_, bad_[:3])
    out_ = a.E("""[0, 30, 45, 60, 90, 120, 150, 180].flatMap(d => [d, -d]).filter(d => { const b = bend(d); const n = (b.line + ' ' + b.head).match(/-?[0-9.]+/g).map(Number); return n.some(v => v < 0 || v > 48); })"""); check('and fit their box', not out_, out_)
    a.E("""(() => { const w = document.createElement('div'); w.id = 'gallery'; w.className = 'turn glass'; w.style.cssText = 'position:fixed;inset:0;z-index:99;display:grid;grid-template-columns:repeat(3,1fr);place-items:center;background:var(--bg);animation:none'; document.body.append(w);
      for (const s of [{ a: -30 }, {}, { a: 30 }, { a: -45 }, 0, { a: 60 }, { a: -90 }, 0, { a: 90 }, { a: -135 }, 0, { a: 120 }, { a: -175, mod: 'uturn' }, 0, { a: 175, mod: 'uturn' }]) { const g = $('arrow').cloneNode(true); g.removeAttribute('id'); g.removeAttribute('data-k'); drawBend(g, s ? { kind: s.a ? 'turn' : 'continue', mod: '', ...s } : { kind: 'arrive' }); w.append(g); } })()"""); a.w(200); a.shot('arrows'); a.E("$('gallery').remove()")
    a.E("$('nav-end').click()"); a.w(1500); a.E("$('done-skip').click()"); a.w(500)
    # lite with battery saver, turned off for good
    a.E("openOpt('lite')"); a.g.click('#lite button[data-v="off"]'); a.E("fromPhone('saver', {on: false})"); a.E("fromPhone('saver', {on: true})"); a.w(200); check('set to Off: battery saver changes nothing', a.E('lite()') is False)
    a.g.click('#lite button[data-v="on"]'); check('and On is on', a.E('lite()') is True); a.g.click('#theme button[data-t="light"]', force=True) if a.vis('opt-look') else a.E("pickTheme('light')"); check('Day turns that off too', lite() == [False, 'light'] and a.E('SET.lite') is False); a.E('app.back()')
    a.E("recent.add({name: 'A place', kind: 'Place', lat: S.me.la, lon: S.me.lo}); openFind('to')"); a.w(500); a.g.click('.hits-clear'); a.w(300); check('recent searches cleared from the search', a.E('recent.get().length') == 0)
    check('options: no errors', not a.errs, a.errs[:3]); a.close()


with sync_playwright() as p:
    if '--pictures' in sys.argv: k = sys.argv.index('--pictures'); pictures(p, *sys.argv[k + 1:k + 3]); sys.exit(1 if bad else 0)
    if '--learning' in sys.argv: learning(p); print(f'{bad} failed' if bad else 'all good'); sys.exit(1 if bad else 0)
    if '--marks' in sys.argv: walks_and_marks(p); print(f'{bad} failed' if bad else 'all good'); sys.exit(1 if bad else 0)
    if '--guiding' in sys.argv: guiding(p); print(f'{bad} failed' if bad else 'all good'); sys.exit(1 if bad else 0)
    if '--cities' in sys.argv: cities(p); print(f'{bad} failed' if bad else 'all good'); sys.exit(1 if bad else 0)
    if '--options' in sys.argv: options(p); print(f'{bad} failed' if bad else 'all good'); sys.exit(1 if bad else 0)
    repeats(p)
    if not ONLY: options(p); guiding(p); to_the_bike(p); walks_and_marks(p); learning(p)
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
    if a.E('S.res.options[0].metres') < 900:      # next door: somewhere further, so there's a ride to speak of
        _, h, to_ = two_places(a); la, lo = h['lat'], h['lon']; a.loc(la, lo); a.w(400); a.E('S.res = null; S.to = %s; plan()' % json.dumps(dict(name='There', kind='Pin', lat=to_['lat'], lon=to_['lon']))); a.g.wait_for_function('S.res && S.res.options', timeout=30000); a.w(1200)
    opts = a.E("S.res.options.map(o => o.name)"); check('plans a trip with options', len(opts) >= 2, opts)
    check('route on the map', a.E("SRC.route.features.length") > 0)
    a.shot('plan')
    # guide along the start of it
    a.E("$('go').click()"); a.w(1500); check('guiding', a.vis('hud'))
    first = "((o, far) => { const c = cumul(o.line); return Array.from({ length: 24 }, (_, i) => posAt(o.line, c, (Math.min(far, o.metres * 0.9) * i) / 23)); })"      # the first stretch of a route, over the 200 m a trip needs to count
    for x, y in a.E(f"{first}(S.nav.o, 600)"): a.loc(y, x, spd=5); a.w(220)
    a.w(1000); a.shot('guiding')
    a.E("$('nav-end').click()"); a.w(2500); check('after the trip: the done card', a.vis('done'))
    a.E("$('done-skip').click()"); a.w(800)
    rides = a.E("rideList(true).then(l => l.length)"); check('the ride is kept on the phone', rides >= 1, rides)
    a.w(2000); s = a.E("SRC.streets.features ? SRC.streets.features.length : 0"); check('your streets drawn from it', s > 0, s)
    # and they're the ones the ride went along: no side streets sticking out of it
    a.E("waysPast()"); a.w(1500); far_ = a.E("""(async () => { const l = (await rideList())[0].line; const c = cumul(l); let d = 0; for (const f of SRC.streets.features) for (const q of f.geometry.coordinates) { const p = project(l, c, q, 1, l.length); if (p.m > 1 && p.m < c[c.length - 1] - 1) d = Math.max(d, p.d); } return Math.round(d); })()"""); check('and nothing sticks out sideways', far_ < 60, f'{far_} m at most'); check('kept, so it needn\'t be worked out again', a.E("Object.keys(WAYS.did).length") >= 1 and a.E("WAYS.on.size") > 0, a.E("WAYS.on.size"))
    # round trip from the dock
    a.E("dockOpen(true)"); a.w(800); a.shot('dock')
    a.E("document.querySelector('#loop-mins button[data-m=\"30\"]').click()"); a.g.wait_for_function("S.res && S.res.loop", timeout=60000); a.w(1200)
    check('round trip', len(a.E("S.res.options")) >= 1, a.E("S.res.options.map(o => o.name + ' ' + Math.round(o.secs/60) + ' min')"))
    a.shot('round-trip')
    line = a.E(f"{first}(S.res.options[0], 500)")
    a.E("$('sheet-x').click()"); a.w(500)
    # recording a ride with the red button, no route
    before = a.E("rideList(true).then(l => l.length)")
    a.E("$('record').click()"); a.w(500); check('recording', a.vis('rec'))
    for x, y in line: a.loc(y, x, spd=5); a.w(200)
    a.E("$('record').click()"); a.w(2500); check('stopping: the done card', a.vis('done'))
    a.E("$('done-skip').click()"); a.w(800)
    after = a.E("rideList(true).then(l => l.length)"); check('the recorded ride is kept', after == before + 1, f'{before} then {after}')
    # you: totals, all the rides on the map, one of them, and back again
    a.g.click('#you-open'); a.w(800); check('you: the rides counted', '2 ' in a.E("$('you-n').textContent"), a.E("$('you-km').textContent + ' km, ' + $('you-n').textContent"))
    km = a.E("RIDES.reduce((t, r) => t + r.metres, 0) / 1000"); check('you: the distance adds up', abs(float(a.E("$('you-km').textContent")) - km) < 0.06, km)
    a.g.wait_for_function("!document.querySelector('#you-map img').hidden", timeout=25000) if a.E("!!document.querySelector('#you-map img')") else None
    # a real map behind the rides, not just their lines on a blank card: roads, water and parks make for plenty of colours, all over it
    look_ = a.E("""(async () => { const i = document.querySelector('#you-map img'); if (!i || i.hidden) return [0, 0]; const c = document.createElement('canvas'); c.width = i.naturalWidth; c.height = i.naturalHeight; const x = c.getContext('2d'); x.drawImage(i, 0, 0); const d = x.getImageData(0, 0, c.width, c.height).data; const n = new Set(); const parts = new Set(); let was = '';
      for (let y = 0; y < c.height; y += 2) for (let q = 0; q < c.width; q += 2) { const p = (y * c.width + q) * 4; const k = `${d[p] >> 2},${d[p + 1] >> 2},${d[p + 2] >> 2}`; n.add(k); if (q && k !== was) parts.add(`${Math.floor((4 * q) / c.width)}${Math.floor((4 * y) / c.height)}`); was = k; } return [n.size, parts.size]; })()""")
    check('you: the rides are on a map, not a blank card', look_[0] >= 12 and look_[1] >= 10, f'{look_[0]} colours, detail in {look_[1]} of 16 parts')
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
    a.g.click('#settings [data-opt="look"]'); a.w(500); a.shot('settings-look')
    a.g.click('#pals button:has-text("Green")'); a.g.wait_for_function("map.isStyleLoaded() && map.getLayer('rides')", timeout=15000)
    acc = a.E("cssv('--accent')"); check('a theme recolours the page and the map', acc == a.E("themeFor('green', true, false).vars['--accent']") and a.E("map.getPaintProperty('route', 'line-color')") == acc, acc)
    a.g.click('#pals button:has-text("Gradient")'); a.w(1500); check('back to the gradient', a.E("cssv('--go')").startswith('linear-gradient') and a.E("cssv('--bg')") == '#0f0c1d')
    a.E("SET.palette = 'system'; save(); restyle()"); a.w(800)
    t = a.E("$('data-text').textContent"); check('settings show the map data', a.region['name'] in t, t)
    a.E('app.back()'); a.w(300); check('back: the sheet, then settings', a.vis('settings') and not a.vis('opt')); a.shot('settings')
    a.E("app.back()"); check('back: settings, then you, then the map', a.vis('you') and not a.vis('settings')); a.E("app.back()"); check('and the map', not a.vis('you'))
    check('no errors along the way', not a.errs, a.errs[:3]); check('nothing fetched from anywhere else', not a.outside, a.outside[:3])
    a.close()
    cities(p)
    # with a map, the first time: the basics, once
    h = Page(p, helped=False); h.w(1000); check('first time with a map: the basics', h.vis('help')); h.shot('basics')
    h.g.click('#help-ok'); h.g.reload(); h.g.wait_for_function("document.body.classList.contains('map-ready')"); h.w(2500)
    check('only once', not h.vis('help'))
    h.g.click('#you-open'); check('you with no rides yet', not h.vis('you-stats')); h.g.click('#gear'); h.g.click('#settings [data-opt="app"]'); h.g.click('#help-open'); check('again from settings', h.vis('help'))
    check('back closes it', h.E("app.back()") is True and not h.vis('help')); check('no errors with the basics', not h.errs, h.errs[:3]); h.close()
    # day look, for the pictures
    if SHOTS:
        c = Page(p, theme='light'); c.loc(la, lo); c.E("map.jumpTo({center:[%f,%f], zoom: 14.5})" % (lo, la)); c.w(2500); c.shot('day'); c.close()
print(f'{bad} failed' if bad else 'all good'); sys.exit(1 if bad else 0)
