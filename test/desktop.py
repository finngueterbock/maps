"""The desktop site end to end, with a pretend phone: the computer shows a code, the phone sends everything, the rides turn up;
routes are planned, pulled about, sent back in a code and opened on the phone; a GPX file goes in and out.

    python tools/serve.py &                                    # the phone's page, http://localhost:8000
    (cd desktop && npx wrangler dev --port 8787) &             # the site, with data in it: see docs/desktop.md
    python test/desktop.py [--shots dir]

Needs Playwright for Python; reading the codes back needs pillow and zxing-cpp (skipped without them)."""
import base64
import json
import os
import re
import sys
import urllib.request

from playwright.sync_api import sync_playwright

PHONE, DESK = 'http://localhost:8000', 'http://localhost:8787'
SHOTS = sys.argv[sys.argv.index('--shots') + 1] if '--shots' in sys.argv else None
CITY = sys.argv[sys.argv.index('--city') + 1] if '--city' in sys.argv else 'barcelona'
try: import io, zxingcpp; from PIL import Image
except ImportError: zxingcpp = None
bad = 0


def check(what, ok, extra=''):
    global bad
    print(('ok   ' if ok else 'FAIL ') + what + (f'  [{extra}]' if extra != '' else ''), flush=True)
    if not ok: bad += 1


# the phone around the page: rides on file, a way to send, and links handed to it
NATIVE = """(() => { const R = JSON.parse(localStorage.getItem('test.rides') || '{}'); let opened = ''; window.sent = [];
  window.Native = { info: () => '{"version":"build 99","recording":false}', perms: () => '{"location":true,"notify":true,"battery":true}', data: () => JSON.stringify(window.DEVDATA), web: () => 'http://localhost:8787', colors: () => 'null',
    rides: () => JSON.stringify(Object.keys(R)), ride: (id) => JSON.stringify(R[id] || []), take: () => { const o = opened; opened = ''; return o; }, relay: (id, b) => { window.put(id, b).then((s) => fromPhone('relay', { ok: s === 204, status: s })); } };
  for (const k of ['ask','battery','listen','lite','say','buzz','awake','dim','bright','bars','log','send','shareLog','dataGet','dataStop','dataCheck','start','stop','guide','guiding','city','shareRide']) Native[k] = () => '';
  window.scan = (link) => { opened = JSON.stringify({ link }); fromPhone('open', {}); }; })()"""


def until(g, js, timeout=30000):     # (Playwright's own wait needs eval, which the page's security policy rightly stops)
    for _ in range(timeout // 100):
        try:
            if g.evaluate(f'!!({js})'): return
        except Exception: pass     # between pages
        g.wait_for_timeout(100)
    raise TimeoutError(js)


def put(id, b):
    r = urllib.request.Request(f'{DESK}/relay/{id}', data=base64.b64decode(b), method='PUT')
    try: return urllib.request.urlopen(r).status
    except urllib.error.HTTPError as e: return e.code


def qr(page):
    """What the code on the screen says, read off a picture of it."""
    if not zxingcpp: return None
    r = zxingcpp.read_barcodes(Image.open(io.BytesIO(page.locator('.qr').screenshot(scale='css'))).convert('L')); return r[0].text if r else ''


def main():
    with sync_playwright() as p:
        b = p.chromium.launch(args=['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist']); errs = []

        def page(url, **k):
            c = b.new_context(**k); c.add_cookies([{'name': n, 'value': v, 'url': url} for n, v in (('city', CITY), ('cityauto', '0'))]); g = c.new_page(); g.on('pageerror', lambda e: errs.append(f'{e} {(e.stack or "")[:300]}')); g.on('console', lambda m: errs.append(m.text[:300]) if m.type == 'error' else None)
            g.on('request', lambda r: errs.append(f'outside: {r.url}') if not r.url.startswith((PHONE, DESK, 'data:', 'blob:')) else None); return g

        def up(g): until(g, "document.body.classList.contains('map-ready')", timeout=60000); g.wait_for_timeout(1200)
        shot = lambda g, n: g.screenshot(path=os.path.join(SHOTS, f'{n}.png')) if SHOTS else None

        ph = page(PHONE, **p.devices['Pixel 7']); ph.expose_function('put', put); ph.add_init_script(NATIVE); ph.add_init_script("localStorage.setItem('maps.help','1')"); ph.goto(PHONE); up(ph)
        # some rides along planned ways, a second a point, and two saved places
        ph.evaluate("""async () => { const c = REGION.centre; const at = (x, y) => [c[1] + y, c[0] + x]; const R = {}; let i = 0;
          for (const [a, b, n] of [[at(.01,.01), at(.05,.03), 6], [at(.05,.03), at(.01,.01), 4], [at(.02,.0), at(.07,.02), 3]]) { const o = (await api('/api/plan', { a, b, mode: 'cycle' })).options[0]; const c = cumul(o.line); const all = c[c.length - 1];
            for (let k = 0; k < n; k++) { const id = String(1764000000000 + i++ * 90000000); const t0 = Date.now() - i * 2 * 86400000; const pts = [{ type: 'start', mode: 'fixie', kind: 'nav', a: { name: 'Home', kind: 'Saved' }, b: { name: 'Work', kind: 'Saved' } }]; for (let s = 0; s * 5.5 < all; s++) { const [x, y] = pointAt(o.line, (s * 5.5) / all); pts.push({ t: t0 + s * 1000, la: y, lo: x, acc: 6, alt: 30 + (s % 40) / 10, spd: 5.5 }); } R[id] = pts; } }
          localStorage.setItem('test.rides', JSON.stringify(R)); const E = EDITS.get(); E.added = { h: { name: 'Home', cat: 'home', lat: at(.01,.01)[0], lon: at(.01,.01)[1] }, w: { name: 'Work', cat: 'work', lat: at(.05,.03)[0], lon: at(.05,.03)[1] } }; EDITS.put(E); }""")
        ph.reload(); up(ph); ph.evaluate('rideList(true)'); ph.wait_for_timeout(1500); n = ph.evaluate('rideList().then(l => l.length)'); check('the phone has rides', n == 13, n)

        d = page(DESK, viewport={'width': 1440, 'height': 900}); d.goto(DESK); up(d); d.wait_for_timeout(800)
        check('first time: says what it is', d.evaluate("!$('link').hidden && $('link-title').textContent") == 'maps on your computer'); shot(d, 'desk-first')
        d.click('#link-ok'); d.wait_for_selector('.qr'); d.wait_for_timeout(300); shot(d, 'desk-code'); said = qr(d); code = d.inner_text('.link-code')
        if said is None: said = d.evaluate('0') or ''
        check('the code reads, off the screen', bool(re.fullmatch(re.escape(DESK) + r'/go#s=[0-9a-f]{32}\.[\w-]{43}', said or '')), (said or '')[:60])
        link = said.split('#')[1]
        ph.evaluate(f"scan({json.dumps(link)})"); ph.wait_for_selector('.link-code'); check('the phone asks first, with the same number', ph.inner_text('.link-code') == code, code); shot(ph, 'phone-ask')
        with d.expect_navigation(timeout=60000): ph.click('#link-ok')
        up(d); ph.wait_for_timeout(500); check('the phone says it went', ph.inner_text('#link-title') == 'Sent'); d.wait_for_timeout(2500)
        check('every ride is on the computer', d.evaluate('rideList(true).then(l => l.length)') == n); check('and the recordings behind them', d.evaluate('JSON.parse(N.rides()).length') == n)
        same = ph.evaluate("JSON.parse(N.ride(JSON.parse(N.rides())[0]))[50]"); got = d.evaluate("JSON.parse(N.ride(JSON.parse(N.rides())[0]))[50]"); check('to the metre and the second', abs(same['la'] - got['la']) < 1e-6 and same['t'] == got['t'] and abs(same['alt'] - got['alt']) < .06, got)
        check('home and work too', d.evaluate("S.saved.map(p => p.name).sort().join()") == 'Home,Work'); check('You opens on them', d.evaluate("!$('you').hidden")); d.wait_for_timeout(2500); shot(d, 'desk-you')
        ph.evaluate("closeLink()"); ph.evaluate(f"scan({json.dumps(link)})"); ph.wait_for_selector('.link-code'); ph.click('#link-ok'); until(ph, "$('link-title').textContent.startsWith(\"That didn't\")", timeout=30000); check('the same code again: no', 'expired' in ph.inner_text('#link-body') or 'used' in ph.inner_text('#link-body'), ph.inner_text('#link-body')); ph.evaluate('closeLink()')

        # a ride: on the map, with the list still there; down to the next one
        d.click('#rail button[title=Rides]'); d.wait_for_timeout(600); d.click('#rides-list li button'); d.wait_for_timeout(1500); shot(d, 'desk-ride'); first = d.inner_text('#vw-sub'); check('a ride opens beside the list', d.evaluate("!$('rides').hidden && document.querySelectorAll('#rides-list .picked').length") == 1)
        d.keyboard.press('ArrowDown'); d.wait_for_timeout(1200); check('down: the next one', d.inner_text('#vw-sub') != first and d.evaluate("[...document.querySelectorAll('#rides-list li')].findIndex(x => x.classList.contains('picked'))") == 1)
        with d.expect_download() as dl: d.click('#vw-gpx')
        g = open(dl.value.path()).read(); check('a ride as GPX, with times and heights', g.count('<trkpt') > 300 and '<time>' in g and '<ele>' in g, dl.value.suggested_filename); d.click('#rail button[title=Plan]'); d.wait_for_timeout(400); check('Plan: back to the search', d.evaluate("$('rides').hidden && !S.viewing && document.querySelector('#rail .on').title") == 'Plan')

        # plan, from home without being asked where you are, then pull it
        d.evaluate("(async () => { S.to = { name: 'The sea', kind: 'Pin', lat: REGION.centre[1] - .003, lon: REGION.centre[0] + .066 }; await plan(); })()"); until(d, 'S.res'); d.wait_for_timeout(1800)
        check('starts from home', d.inner_text('#trip-ends').startswith('Home')); shot(d, 'desk-plan')
        before = d.evaluate('S.res.options[0].metres'); m = d.evaluate("(() => { const o = S.res.options[S.sel]; const q = map.project(pointAt(o.line, .5)); return [q.x, q.y]; })()")
        d.mouse.move(m[0] + 30, m[1] + 30); d.mouse.move(*m, steps=4); check('a handle where the mouse is on the route', d.evaluate("!!document.querySelector('.flag.via.hover') && map.getCanvas().style.cursor") == 'grab')
        d.mouse.down(); d.mouse.move(m[0] - 80, m[1] - 60, steps=8); d.mouse.up(); until(d, f"S.stops.length === 1 && S.res && S.res.options[0].pulls", timeout=20000); d.wait_for_timeout(1500)
        check('pulled: goes round by there, no stop called', d.evaluate("S.stops[0].shape && !S.res.options[0].steps.some(s => s.kind === 'stop')") and d.evaluate('S.res.options[0].metres') != before, f"{before} to {d.evaluate('S.res.options[0].metres')} m"); shot(d, 'desk-pulled')
        q = d.evaluate("(() => { const q = map.project([S.stops[0].lon, S.stops[0].lat]); return [q.x, q.y]; })()"); d.mouse.move(*q); d.mouse.down(); d.mouse.move(q[0] - 40, q[1] + 60, steps=6); d.mouse.up(); d.wait_for_timeout(2500); check('the point moves', d.evaluate('S.stops.length') == 1 and d.evaluate("(() => { const q = map.project([S.stops[0].lon, S.stops[0].lat]); return Math.round(q.y); })()") > q[1] + 40)
        d.hover('.prof-plot'); d.wait_for_timeout(200); check('point at the profile: the spot on the map', d.evaluate("!!document.querySelector('.flag.spot')") and 'm high' in d.inner_text('.prof-say'), d.inner_text('.prof-say').replace(chr(10), ' ')); shot(d, 'desk-profile')
        was = d.evaluate('[S.stops[0].lat, S.stops[0].lon]'); d.keyboard.press('Control+z'); d.wait_for_timeout(2000); check('Ctrl Z: the point goes back', d.evaluate('S.stops.length') == 1 and d.evaluate('[S.stops[0].lat, S.stops[0].lon]') != was)
        m = d.evaluate("(() => { const o = S.res.options[S.sel]; const q = map.project(pointAt(o.line, .85)); return [q.x, q.y]; })()"); d.mouse.move(*m, steps=4); d.mouse.down(); d.mouse.move(m[0] - 60, m[1] - 50, steps=6); d.mouse.up(); until(d, 'S.stops.length === 2'); d.wait_for_timeout(2500)
        check('and a second, after the first', d.evaluate("S.res.options[0].pulls.map(x => x.m)") == sorted(d.evaluate("S.res.options[0].pulls.map(x => x.m)")))

        # to the phone
        def send(what):
            km = d.evaluate('S.res.options[S.sel].metres'); d.click('#send'); d.wait_for_selector('.qr'); d.wait_for_timeout(300); s = qr(d); check(f'{what}: the code reads', bool(s) and s.startswith(f'{DESK}/go#r='), len(s or '')); shot(d, f'desk-send-{what.split()[0]}'); d.evaluate('closeLink()')
            ph.evaluate('clearPlan()'); ph.evaluate(f"scan({json.dumps(s.split('#')[1])})"); until(ph, 'S.res', timeout=30000); ph.wait_for_timeout(1500); got = ph.evaluate('S.res.options[S.sel].metres'); check(f'{what}: the same on the phone', abs(got - km) < max(100, km * .02), f'{km} m, {got} m')
        send('pulled route'); shot(ph, 'phone-route'); check('the phone keeps it', ph.evaluate('ROUTES.get().length') == 1)
        d.click('#sheet-x'); d.evaluate("(async () => { S.to = { name: 'Round trip, 1 hr', kind: 'Loop', lat: start().lat, lon: start().lon, loop: 60 }; await plan(); })()"); until(d, 'S.res'); d.wait_for_timeout(1500); send('round trip')
        with d.expect_download() as dl: d.click('#route-gpx')
        path = '/tmp/trip.gpx'; dl.value.save_as(path); km = d.evaluate('S.res.options[S.sel].metres'); d.click('#sheet-x'); d.set_input_files('#gpx-file', path); until(d, 'S.res', timeout=30000); d.wait_for_timeout(1500); got = d.evaluate('S.res.options[S.sel].metres')
        check('out as GPX and back in: the same way', abs(got - km) < km * .03, f'{km} m, {got} m'); shot(d, 'desk-gpx')
        d.evaluate("S.res.options.findIndex(o => /another/i.test(o.name)) >= 0"); d.click('#sheet-x'); d.evaluate("(async () => { S.to = S.saved.find(p => p.cat === 'work'); await plan(); choose(S.res.options.length - 1, true); })()"); d.wait_for_timeout(2500); send('another way')

        # stops: drag one to another place in the list, and none goes missing
        for g, who in ((d, 'desktop'), (ph, 'phone')):
            g.evaluate("(async () => { clearPlan(); const c = REGION.centre; const at = (n, x, y) => ({ name: n, kind: 'Pin', lat: c[1] + y, lon: c[0] + x }); S.from = at('A', 0, 0); S.stops = [at('B', .02, .004), at('C', .035, -.003)]; S.to = at('D', .05, .004); await plan(); })()"); until(g, 'S.res'); g.wait_for_timeout(1200)
            ends = "[...document.querySelectorAll('#trip-ends .trip-end > span:not(.trip-x):not(.grip)')].map(x => x.textContent).join('')"; grips = g.locator('#trip-ends .grip'); was = g.evaluate(ends)
            for i, to, want in ((1, 2, 'ACBD'), (0, 3, 'CBDA')):
                a, z = grips.nth(i).bounding_box(), grips.nth(to).bounding_box(); g.mouse.move(a['x'] + a['width'] / 2, a['y'] + a['height'] / 2); g.mouse.down(); g.mouse.move(z['x'] + z['width'] / 2, z['y'] + z['height'] / 2, steps=8); g.mouse.up(); g.wait_for_timeout(2500)
                check(f'{who}: drag row {i + 1} to {to + 1}', g.evaluate(ends) == want and g.evaluate("[S.from, ...S.stops, S.to].map(p => p.name).join('')") == want and g.evaluate('!!S.res'), f'{was} to {g.evaluate(ends)}'); was = g.evaluate(ends)
            g.evaluate('clearPlan()')

        # a place added here survives the next snapshot; one taken off the phone goes
        d.evaluate("(() => { const E = EDITS.get(); E.added.mine = { name: 'Pub', cat: 'pub', lat: REGION.centre[1], lon: REGION.centre[0] }; EDITS.put(E); })()"); ph.evaluate("(() => { const E = EDITS.get(); delete E.added.w; EDITS.put(E); clearPlan(); S.saved = applyEdits([]); })()")
        d.evaluate("$('link-open').click()"); d.wait_for_selector('.qr'); d.wait_for_timeout(300); s = qr(d); ph.evaluate(f"scan({json.dumps(s.split('#')[1])})"); ph.wait_for_selector('.link-code')
        with d.expect_navigation(timeout=60000): ph.click('#link-ok')
        up(d); check("a place you added on the computer stays, one gone from the phone goes", d.evaluate("S.saved.map(p => p.name).sort().join()") == 'Home,Pub', d.evaluate("S.saved.map(p => p.name).sort().join()"))
        d.click('#rail button[title=Settings]'); d.wait_for_timeout(500); shot(d, 'desk-settings'); d.click('#rail button[title=Places]'); d.wait_for_timeout(400); shot(d, 'desk-places')
        d.evaluate("$('desk-forget').click()")
        with d.expect_navigation(): d.click('#link-ok')
        up(d); check('remove everything: gone', d.evaluate("rideList(true).then(l => l.length)") == 0 and d.evaluate('JSON.parse(N.rides()).length') == 0 and d.evaluate('S.saved.length') == 0)
        # a round trip from here, before it knows where here is
        spot = d.evaluate('({ latitude: REGION.centre[1], longitude: REGION.centre[0] })'); fake = "(() => { window.tries = []; Geolocation.prototype.getCurrentPosition = (ok, no, o) => { tries.push(o); (%s)(ok, no, o); }; })()"; ok = f"ok({{ coords: {{ ...{json.dumps(spot)}, accuracy: 40 }} }})"
        def fresh(js, press="document.querySelector('#loop-mins [data-m=\"45\"]').click()"):
            g = page(DESK, viewport={'width': 1440, 'height': 900}); g.add_init_script(fake % js); g.goto(DESK); up(g); g.evaluate(press); return g
        g = fresh('(ok) => setTimeout(() => ' + ok + ', 1500)'); check('a slow location: it says so', 'Finding where you are' in g.inner_text('#toast')); until(g, 'S.res'); check('and the round trip plans by itself', g.evaluate('S.plan.body.mins') == 45 and g.evaluate("$('toast').hidden") and g.evaluate("Number.isFinite(S.to.lat)")); g.context.close()
        g = fresh('(ok, no, o) => o.maximumAge === Infinity ? ' + ok + ' : no({ code: 3 })'); until(g, 'S.res'); check('no fix in time: the last place it knew', g.evaluate('tries.length') == 2); g.context.close()
        g = fresh('(ok) => { window.late = () => ' + ok + '; }'); g.wait_for_timeout(15600); check("the browser's question left unanswered: says so", 'Still no location' in g.inner_text('#toast') and g.is_visible('#find')); g.evaluate('late()'); until(g, 'S.res'); check('answered after all: it plans', g.evaluate("$('find').hidden")); g.context.close()
        for js, says, n in (('(ok, no) => no({ code: 3 })', "Couldn't find where you are", 2), ('(ok, no) => no({ code: 1 })', 'This browser is blocking your location', 1)):
            g = fresh(js); g.wait_for_timeout(400); check(f'{says}: asks for a start', says in g.inner_text('#toast') and g.is_visible('#find') and g.evaluate('S.field') == 'from' and g.evaluate('tries.length') == n, g.inner_text('#toast')); shot(g, f'desk-nowhere-{n}')
            g.evaluate("pick({ name: 'A corner', kind: 'Pin', lat: REGION.centre[1], lon: REGION.centre[0] })"); until(g, 'S.res'); check('and goes round from there', g.evaluate('S.plan.body.mins') == 45 and g.evaluate('S.plan.a.name') == 'A corner')
            g.evaluate("document.querySelector('#loop-mins [data-m=\"60\"]').click()"); until(g, 'S.res && S.plan.body.mins === 60'); check('another length, same start', g.evaluate('S.plan.a.name') == 'A corner'); g.context.close()
        for w, h, name in [(1024, 700, 'small'), (420, 860, 'narrow'), (1920, 1080, 'big')]: d.set_viewport_size({'width': w, 'height': h}); d.wait_for_timeout(600); shot(d, f'desk-{name}')
        check('no errors, and nothing from anywhere else', not errs, errs[:6]); b.close()
    print(f'{bad} failed' if bad else 'all good'); sys.exit(1 if bad else 0)


main()
