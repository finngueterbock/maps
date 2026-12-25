"""A server of your own (server/), with a phone and a computer, all in headless browsers: connecting, rides and places going both ways,
history from elsewhere, map data that's learned from you, and all of it still working when the server isn't there. Made-up data only.

    python tools/serve.py &
    python test/server.py --city london          # --api: the server on its own, no browsers

Needs numpy and a city in out/data; and playwright, pillow and zxing-cpp for the pages."""
import argparse, base64, gzip, json, os, random, shutil, subprocess, sys, tempfile, time, urllib.error, urllib.request
from pathlib import Path
ROOT = Path(__file__).resolve().parent.parent; sys.path.insert(0, str(ROOT / 'server')); sys.dont_write_bytecode = True
import numpy as np
import learned
PHONE = 'http://localhost:8000'; PORT = 8093; HOST = f'localhost:{PORT}'; SITE = f'http://{HOST}'; bad = 0


def check(what, ok, extra=''):
    global bad; bad += not ok; print(f"{'ok  ' if ok else 'FAIL'} {what}" + (f'  [{extra}]' if extra != '' else ''), flush=True)
def until(g, js, timeout=60000):
    end = time.time() + timeout / 1000
    while time.time() < end:
        if g.evaluate(js): return True
        g.wait_for_timeout(100)
    raise TimeoutError(js)
def ask(method, path, token='', body=None, **h):
    """(status, body, headers) from the server."""
    r = urllib.request.Request(SITE + path, method=method, data=body if body is None or isinstance(body, bytes) else json.dumps(body).encode(), headers={**({'Authorization': f'Bearer {token}'} if token else {}), **{k.replace('_', '-'): v for k, v in h.items()}})
    try:
        with urllib.request.urlopen(r, timeout=30) as x: return x.status, x.read(), x.headers
    except urllib.error.HTTPError as e: return e.code, e.read(), e.headers
    except (urllib.error.URLError, OSError): return 0, b'', {}


class Box:
    """The server, as it would run, with a folder of its own."""
    def __init__(s, d):
        s.d = d; s.env = {**os.environ, 'MAPS_HOST': SITE, 'MAPS_LISTEN': f'127.0.0.1:{PORT}', 'MAPS_STATE': str(d / 'state'), 'MAPS_DATA': str(d / 'data'), 'MAPS_FEED': str(d / 'feed'), 'MAPS_NAME': 'Test box', 'MAPS_PLUGIN': str(d / 'plugin.py'), 'PYTHONDONTWRITEBYTECODE': '1'}; s.p = None
    def up(s):
        s.p = subprocess.Popen([sys.executable, str(ROOT / 'server/maps_server.py')], env=s.env, stdout=open(s.d / 'log', 'a'), stderr=subprocess.STDOUT)
        for _ in range(100):
            if ask('GET', '/v1/about')[0]: return
            time.sleep(.05)
        raise SystemExit((s.d / 'log').read_text())
    def down(s): s.p.terminate(); s.p.wait()
    def run(s, *a): return subprocess.run([sys.executable, str(ROOT / 'server/maps_server.py'), *a], env=s.env, capture_output=True, text=True).stdout
    def code(s): return subprocess.run([sys.executable, '-c', f"import sys; sys.path.insert(0, {str(ROOT / 'server')!r}); import maps_server as m; m.CONFIG['state'].mkdir(parents=True, exist_ok=True); print(m.Devices().code())"], env=s.env, capture_output=True, text=True, check=True).stdout.strip()


def feed(d, src, region):
    """Map data that says where you've been, a newer version of it, and a made-up few years of trips."""
    rnd = random.Random(7); [(d / x).mkdir() for x in ('feed', 'base', 'newer')]; head, A = learned.load(src / 'pack.json'); A = {k: v.copy() for k, v in A.items()}; pack = json.loads((src / 'pack.json').read_text())
    A['bits'] |= 128; A['bits'][np.isin(A['shape'], np.unique(A['shape'][:4000]))] &= 127
    def put(where, stamp):
        h = {k: v for k, v in head.items() if k != 'arrays'} | {'stamp': stamp}; z = gzip.compress(learned.blob(h, list(A.items())), 1); (where / 'route-0.bin').write_bytes(z); (where / 'pack.json').write_text(json.dumps({**pack, 'route': dict(files=['route-0.bin'], bytes=len(z), stamp=stamp)}))
    put(d / 'base', '20260101-0340')
    for f in pack['places']['files']: shutil.copy(src / f, d / 'base' / f)
    pub = lambda: subprocess.run([sys.executable, str(ROOT / 'server/publish.py'), str(d / 'base'), str(d / 'data'), '--region', str(src / 'region.json'), '--map', str(src / 'map.pmtiles'), '--docks', str(src / 'docks.json')], check=True, capture_output=True, text=True).stdout
    one, two = pub(), pub(); check('publishing: once, then nothing new', 'made 20260101-0340' in one and 'nothing new' in two, one.strip())
    c = region['centre']; T = int(time.time() * 1000) - 3 * 86400000; L = []
    for i in range(1500):
        k = rnd.random(); m = 'cycle' if k < .55 else 'walk' if k < .75 else rnd.choice(['train', 'car', 'bus']); far = m == 'train' and i % 3 == 0; a = [c[1] + rnd.uniform(-.02, .02), c[0] + rnd.uniform(-.03, .03)]; b = [a[0] + (.9 if far else rnd.uniform(-.02, .02)), a[1] + rnd.uniform(-.03, .03)]
        if i % 5 == 0: a, b = [c[1], c[0]], [c[1] + .012, c[0] + .02]
        L.append(dict(id=f't{i}', t=T - i * 40000000, secs=1200, metres=4000 + i % 900, mode=m, src='site', **{'from': f'Place {i % 9}'}, to=f'Place {i % 7}', a=a, b=b, line=[[a[1], a[0]], [(a[1] + b[1]) / 2, (a[0] + b[0]) / 2], [b[1], b[0]]], go=1100, p=None))
    (d / 'feed/history.json').write_text(json.dumps(L)); (d / 'feed/saved.json').write_text(json.dumps(dict(v=1, places=[dict(name='Example Cafe', cat='food', lat=c[1] + .01, lon=c[0]), dict(name='Old home', cat='home', lat=c[1], lon=c[0] + .0001)])))
    (d / 'feed/week.json').write_text(json.dumps(dict(v=1, places=[dict(lat=c[1] + .01, lon=c[0], name='', visits=9, week=[1.0] * 168), dict(lat=c[1] - .015, lon=c[0] + .01, name='Example Gym', visits=9, week=[.4] * 168)])))
    (d / 'plugin.py').write_text(f"def search(q, near):\n    return [dict(name='77 Example Road', detail='about here', kind='Address', lat={c[1] + .005}, lon={c[0]})] if q.startswith('77') else []\n")
    def relearn(edges, k):     # a night's learning: these streets cost less now, and one more has been ridden
        for f in ('day', 'dark'): A[f][edges] = (A[f][edges].astype(float) * k).astype('<f2')
        s = np.flatnonzero(A['bits'] & 128)[0]; A['bits'][A['shape'] == A['shape'][s]] &= 127; put(d / 'newer', '20260102-0340')
        return subprocess.run([sys.executable, str(ROOT / 'server/learned.py'), str(d / f"data/{region['slug']}-pack.json"), str(d / 'newer/pack.json'), str(d / f"feed/learned-{region['slug']}.bin")], capture_output=True, text=True).stdout.strip()
    return A, relearn


class Phone:
    """The phone's side of it (Server.java), in the test's own words: the page's requests come through here, with the token on."""
    SHIM = """(() => { const q = []; window.HEAR = q; const st = () => JSON.parse(sessionStorage.getItem('srv') || '{"on":false}'); const rec = () => JSON.parse(sessionStorage.getItem('recs') || '{}');
      window.TESTPHONE = { server: () => JSON.stringify(st()), serverJoin: (id, host, code) => q.push(['join', id, host, code]), serverLeave: (id) => q.push(['leave', id]), serverCall: (id, method, path, body, rev, ms) => q.push(['call', id, method, path, body, rev]), serverGet: (id, name) => q.push(['get', id, name]), serverFlush: () => q.push(['flush']), serverLogs() {}, dataCheck: () => q.push(['data']),
        rides: () => JSON.stringify(Object.keys(rec())), ride: (id) => JSON.stringify(rec()[id] || []), send: (kind, name, json) => q.push(['note', kind, name, json]), shareRide() {} }; })()"""
    def __init__(s, page): s.g = page; s.token = ''; s.host = ''; s.about = {}; s.files = {}; s.tags = {}; s.sent = set(); s.out = []; s.asked = 0
    def back(s, id, status, text=''): s.g.evaluate('(d) => answered(d)', dict(id=id, status=status, text=text))
    def pump(s):
        for m in s.g.evaluate('HEAR.splice(0)'):
            k, a = m[0], m[1:]; s.asked += k != 'note'
            if k == 'join':
                st, b, _ = ask('POST', '/v1/pair', body=dict(code=a[2], name='Test phone'))
                if st == 200: o = json.loads(b); s.token = o.pop('token'); s.host = a[1]; s.about = o; s.g.evaluate("(o) => sessionStorage.setItem('srv', JSON.stringify(o))", dict(o, on=True, host=s.host, waiting=0))
                s.back(a[0], st)
            elif k == 'leave': st = ask('DELETE', '/v1/devices/me', s.token)[0]; s.token = ''; s.files = {}; s.g.evaluate("sessionStorage.removeItem('srv')"); s.back(a[0], st)
            elif k == 'call': st, b, _ = ask(a[1], a[2], s.token, a[3].encode() if a[3] else None, **({'If_Match': a[4]} if a[4] else {})); s.back(a[0], st, b.decode())
            elif k == 'get':
                st, b, h = ask('GET', f'/v1/files/{a[1]}', s.token, **({'If_None_Match': s.tags[a[1]]} if a[1] in s.files else {}))
                if st == 200: s.files[a[1]] = b; s.tags[a[1]] = h['ETag']
                s.back(a[0], st)
            elif k == 'note' and s.token: s.out.append(a)
            elif k == 'flush':
                for id, r in s.g.evaluate("JSON.parse(sessionStorage.getItem('recs') || '{}')").items():
                    if id not in s.sent and ask('PUT', f'/v1/rides/{id}', s.token, r)[0] == 204: s.sent.add(id)
                s.out = [n for n in s.out if ask('PUT', f'/v1/notes/{n[0]}/{n[1]}', s.token, n[2].encode())[0] != 204]
    def serve(s, route):
        n = route.request.url.rsplit('/', 1)[1]
        if n in s.files: route.fulfill(status=200, body=s.files[n], content_type='application/octet-stream')
        else: route.fulfill(status=404, body='')
    def wait(s, ms):
        end = time.time() + ms / 1000
        while time.time() < end: s.pump(); s.g.wait_for_timeout(60)
    def until(s, js, timeout=60000):
        end = time.time() + timeout / 1000
        while time.time() < end:
            s.pump()
            if s.g.evaluate(js): return True
            s.g.wait_for_timeout(60)
        raise TimeoutError(js)
    def sync(s): s.until('!SRV.busy'); s.g.evaluate("window.SYNCED = 0; srvSync().then(() => { window.SYNCED = 1; }); 0"); s.until('window.SYNCED === 1')     # (the 0: waiting for it here would stop us answering it)


def api(box):
    """The server on its own: who gets in, and what it will and won't take."""
    pages = ('/v1/about', '/v1/rides', '/v1/doc', '/v1/devices', '/server/history.json', '/v1/files/history.json', '/region.js', '/v1/search?q=77'); check('nothing without a token', all(ask('GET', p)[0] == 401 for p in pages), [ask('GET', p)[0] for p in pages])
    check('nothing with a wrong one', ask('GET', '/v1/about', 'x' * 43)[0] == 401); c = box.code(); st, b, _ = ask('POST', '/v1/pair', body=dict(code=f'{c[:5].lower()} {c[5:]}', name='A <b>phone</b>')); t = json.loads(b)['token']; check('a code gets you in', st == 200); check('once', ask('POST', '/v1/pair', body=dict(code=c))[0] == 403)
    disk = (box.d / 'state/devices.json').read_text(); check('the token is only kept as a hash', t not in disk and '<' not in disk); check('only you can read the files', all(f.stat().st_mode & 0o77 == 0 for f in (box.d / 'state').iterdir()))
    ride = [dict(type='start', mode='fixie')] + [dict(t=1767254400000 + i * 1000, la=51.6, lo=-.4, acc=5) for i in range(30)]; put = lambda p, b, **h: ask('PUT', p, t, b, **h)[0]
    check('a ride', put('/v1/rides/20260101-080000', ride) == 204); check('part of the same one later changes nothing', put('/v1/rides/20260101-080000', ride[:9]) == 204 and len(json.loads(ask('GET', '/v1/rides/20260101-080000', t)[1])) == 31)
    check('what is not a ride', [put('/v1/rides/20260101-080001', x) for x in (b'nope', {}, [1])] == [400] * 3 and put('/v1/rides/..%2f..%2fx', ride) == 404 and put('/v1/rides/abc', ride) == 404)
    check('notes stay in their folders', put('/v1/notes/feedback/..%2f..%2fdevices', {}) == 404 and put('/v1/notes/other/x', {}) == 404 and put('/v1/notes/feedback/..x', {}) == 204 and not (box.d / 'state/notes/x.json').exists())
    check('nothing outside the page or the data', all(ask('GET', p, t)[0] in (403, 404) for p in ('/../server/maps_server.py', '/%2e%2e/server/maps_server.py', '/_headers', '/v1/data/../feed/history.json', '/v1/data/%2e%2e%2ffeed%2fhistory.json', '/server/devices.json', '/v1/files/..%2fstate%2fdevices.json')))
    d = dict(edits={}, routes=[]); check('the first change', put('/v1/doc', d, If_Match='0') == 200); check('one from an old copy is turned down', put('/v1/doc', d, If_Match='0') == 409); check('and rubbish', put('/v1/doc', dict(edits=[]), If_Match='1') == 400 and put('/v1/doc', [], If_Match='1') == 400)
    slug = json.loads(ask('GET', '/v1/about', t)[1])['cities'][0]; whole = ask('GET', f'/v1/data/{slug}-pack.json', t)[1]; st, part, h = ask('GET', f'/v1/data/{slug}-pack.json', t, Range='bytes=5-9'); check('part of a file', st == 206 and part == whole[5:10] and h['Content-Range'] == f'bytes 5-9/{len(whole)}'); check('map data by its date, or not at all', ask('GET', f'/v1/data/@20260101-0340/{slug}-pack.json', t)[0] == 200 and ask('GET', f'/v1/data/@20250101-0000/{slug}-pack.json', t)[0] == 410)
    tag = ask('GET', '/v1/files/history.json', t)[2]['ETag']; check('unchanged files are not sent again', ask('GET', '/v1/files/history.json', t, If_None_Match=tag)[0] == 304)
    check("another site's page can't ask for a code", ask('POST', '/v1/screen', body=b'{}', Origin='https://evil.example')[0] == 403 and ask('POST', '/v1/screen', body=b'{}')[0] == 403); check('nor another name for this server', ask('GET', '/', Host='evil.example')[0] == 403)
    s = json.loads(ask('POST', '/v1/screen', body=b'{}', Origin=SITE)[1]); check("a computer can't be watched without its ticket", ask('GET', f"/v1/screen/{s['id']}", X_Take='no')[0] == 404); check('a phone says yes', ask('POST', f"/v1/screen/{s['id']}", t, b'{}')[0] == 204); st, _, h = ask('GET', f"/v1/screen/{s['id']}", X_Take=s['take']); ck = h['Set-Cookie'].split(';')[0]
    check('and the browser is in', st == 200 and 'HttpOnly' in h['Set-Cookie'] and 'SameSite=Strict' in h['Set-Cookie'] and ask('GET', '/v1/about', Cookie=ck)[0] == 200); check('once', ask('GET', f"/v1/screen/{s['id']}", X_Take=s['take'])[0] == 404)
    s = json.loads(ask('POST', '/v1/screen', body=b'{}', Origin=SITE)[1]); check("a browser can't let in another, or be used by another site", ask('POST', f"/v1/screen/{s['id']}", body=b'{}', Cookie=ck, Origin=SITE)[0] == 403 and ask('PUT', '/v1/doc', body=d, Cookie=ck, If_Match='1', Origin='https://evil.example')[0] == 403 and ask('PUT', '/v1/doc', body=d, Cookie=ck, If_Match='1')[0] == 403)
    ids = {x['name']: x['id'] for x in json.loads(ask('GET', '/v1/devices', t)[1])}; browser = next(v for k, v in ids.items() if 'phone' not in k); check('taking one off', ask('DELETE', f'/v1/devices/{browser}', t)[0] == 204 and ask('GET', '/v1/about', Cookie=ck)[0] == 401); check('taking yourself off', ask('DELETE', '/v1/devices/me', t)[0] == 204 and ask('GET', '/v1/about', t)[0] == 401)
    check('guessing codes stops', [ask('POST', '/v1/pair', body=dict(code=f'WRONG{i:05d}'))[0] for i in range(11)][-1] == 429 and ask('POST', '/v1/pair', body=dict(code=box.code()))[0] == 429)


def main():
    p = argparse.ArgumentParser(); p.add_argument('--city', default='london'); p.add_argument('--shots', default=''); p.add_argument('--api', action='store_true', help='the server on its own'); a = p.parse_args()
    src = ROOT / 'out/data' / a.city; region = json.loads((src / 'region.json').read_text()); d = Path(tempfile.mkdtemp(prefix='maps-server-')); box = Box(d)
    try:
        A, relearn = feed(d, src, region); box.up(); api(box)
        if not a.api:
            box.down(); shutil.rmtree(d / 'state'); f = d / 'edits.json'; f.write_text(json.dumps(dict(added={}, marks={'m1': dict(t=1, k='road', on='cycle', name='Example Road', lines=[[[0, 51], [0, 51.001]]])}))); said = [box.run('places', str(f)) for _ in range(2)]; check('starting off with places from a file, once', '1 marked' in said[0] and 'already' in said[1], said)
            box.up(); pages(a, box, region, relearn, A)
        log = (d / 'log').read_text(); check('nothing went wrong on the server', 'Traceback' not in log, log[-600:] if 'Traceback' in log else '')
    finally:
        if box.p: box.down()
        shutil.rmtree(d, ignore_errors=True)
    print(f'{bad} failed' if bad else 'all good'); sys.exit(1 if bad else 0)


def pages(a, box, region, relearn, A):
    from playwright.sync_api import sync_playwright
    c = region['centre']; slug = region['slug']; errs = []; shot = lambda g, n: (os.makedirs(a.shots, exist_ok=True), g.screenshot(path=f'{a.shots}/{n}.png')) if a.shots else None
    with sync_playwright() as pw:
        b = pw.chromium.launch(args=['--use-gl=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'])
        cx = b.new_context(viewport=dict(width=400, height=860), device_scale_factor=2, has_touch=True, is_mobile=True); cx.add_cookies([dict(name='city', value=a.city, url=PHONE)]); g = cx.new_page(); g.on('pageerror', lambda e: errs.append(f'phone: {e}')); ph = Phone(g); g.add_init_script(ph.SHIM); g.add_init_script("localStorage.setItem('maps.help','1')"); g.route('**/server/*', ph.serve)
        def data(route):     # once the phone's on the server's map data (Data.java fetches it), it comes from there
            n = route.request.url.split('/data/')[1]
            if ph.token and n != 'map.pmtiles': st, body, _ = ask('GET', f'/v1/data/{slug}-{n}', ph.token); route.fulfill(status=st, body=body)
            else: route.continue_()
        g.route('**/data/*', data); up = lambda: (until(g, "typeof srvSync === 'function' && map.loaded()"), None)
        g.goto(PHONE); up(); ph.wait(4500)
        check('no server set: it never asks for anything', ph.asked == 0 and g.evaluate('SRV.on') is False, ph.asked); check('no filter, no suggestions from one', g.evaluate("$('you-what').hidden && $('sug-sec').hidden"))
        # already on the phone: a home (the server has an old one on the same spot), a place, a ride
        t0 = int(time.time() * 1000) - 3600000; rec = lambda id, t, k, n: [dict(type='start', id=id, mode='fixie', kind='free')] + [dict(t=t + i * 5000, la=c[1] + k * i * .00005, lo=c[0] + i * .00008, acc=5) for i in range(n)] + [dict(type='end', t=t + n * 5000)]
        g.evaluate("([r, c]) => { sessionStorage.setItem('recs', JSON.stringify({ '20260105-080000': r })); const E = EDITS.get(); E.added = { h: { name: 'Home', cat: 'home', lat: c[1], lon: c[0] }, pub: { name: 'Pub', cat: 'pub', lat: c[1] - .004, lon: c[0] } }; EDITS.put(E); S.saved = applyEdits([]); }", [rec('20260105-080000', t0, 1, 260), c])

        # connecting
        host = base64.urlsafe_b64encode(HOST.encode()).decode().rstrip('='); g.evaluate("$('gear').click()"); g.wait_for_timeout(300); g.evaluate("document.querySelector('[data-opt=server]').click()"); g.wait_for_timeout(300); shot(g, 'server-off'); g.fill('#srv-host', HOST); g.fill('#srv-code', 'AAAAA AAAAA'); g.click('#srv-go'); ph.until("!$('srv-say').hidden"); check('a wrong code says so', 'expired or used' in g.inner_text('#srv-say'), g.inner_text('#srv-say')); g.evaluate("closeOpt(); $('settings').hidden = true")
        g.evaluate(f"linked('p={host}.{box.code()}')"); g.wait_for_timeout(400); check('it asks first, and says which server', not g.is_hidden('#link') and HOST in g.inner_text('#link-body') and not ph.token); shot(g, 'server-connect'); g.click('#link-ok'); ph.until("SRV.on && $('link-title').textContent === 'Connected'"); ph.until('SRV.at > 0 && !SRV.busy'); g.click('#link-x'); ph.wait(800)
        check('a road marked elsewhere came down', g.evaluate('Object.values(EDITS.get().marks || {}).map((m) => m.name)') == ['Example Road']); doc = json.loads(ask('GET', '/v1/doc', ph.token)[1]); check('places went up', sorted(p['name'] for p in doc['edits']['added'].values()) == ['Home', 'Pub'], doc['rev']); check('and the ride', ph.sent == {'20260105-080000'} and (box.d / 'state/ride/20260105-080000.json').exists()); check("the token's not in the page", g.evaluate(f"!JSON.stringify([localStorage, sessionStorage]).includes({json.dumps(ph.token)})"))
        names = g.evaluate("S.saved.map((p) => p.name).sort().join()"); check('places from elsewhere, once each', names == 'Example Cafe,Home,Pub', names)
        ph.sync(); n = g.evaluate('rideList(true).then((l) => l.length)'); check('all of the history, and the ride', n == 1501, n); g.evaluate("$('you').hidden = false; showYou()"); ph.wait(900); check('You asks which kind', not g.is_hidden('#you-what')); shot(g, 'server-you'); g.click('#you-what [data-v=other]'); ph.wait(500); said = g.inner_text('#you-n'); check('transport on its own', 'trips' in said, said); g.click('#you-what [data-v=ride]'); ph.wait(400); check('or rides', 'rides' in g.inner_text('#you-n'), g.inner_text('#you-n'))
        g.click('#rides-open'); ph.wait(500); k = g.evaluate("document.querySelectorAll('#rides-list .ride-row').length"); check('a long list comes a bit at a time', k == 80, k); shot(g, 'server-rides'); g.evaluate("$('rides-list').scrollTop = 1e6"); ph.wait(400); check('more as you scroll', g.evaluate("document.querySelectorAll('#rides-list .ride-row').length") > 80); check('GPX only for what was recorded here', g.evaluate("document.querySelectorAll('#rides-list .ride-gpx').length") == 1)
        g.evaluate("(async () => { showRide((await rideList()).find((x) => x.mode === 'train'), '', null); })()"); ph.wait(600); g.evaluate("hideRide(); for (const id of ['you', 'rides']) $(id).hidden = true; SET.what = 'all'; save()"); check('the map keeps its edges after', g.evaluate('!!map.getMaxBounds()')); t = g.evaluate("rideList().then((l) => { const a = performance.now(); TRIPS = null; const t = trips(l); return [Math.round(performance.now() - a), t.all.length, t.all.some((x) => sortOf(x.at) === 'other')]; })"); check('trips you repeat: quick, and no trains', t[0] < 400 and t[1] > 0 and not t[2], t)

        # where you usually go, and a better search
        g.evaluate(f"fromPhone('loc', {{ la: {c[1]}, lo: {c[0]}, acc: 5, spd: 0, t: Date.now() }})"); ph.wait(300); g.evaluate("dockOpen(true)"); ph.wait(700); l = g.evaluate("[...document.querySelectorAll('#sug-list b')].map((x) => x.textContent)"); top = g.evaluate("$('sug-name').textContent"); check('where you often go about now, by your name for it', 'Example Cafe' in [*l, top], [l, top]); shot(g, 'server-dock'); g.evaluate('dockOpen(false)'); ph.wait(400)
        g.evaluate("openFind('to')"); ph.wait(400); g.keyboard.type('77 Example Road'); ph.wait(4000); check('an address only the server knows', '77 Example Road' in g.inner_text('#find')); g.evaluate("$('find-back').click()")

        # the map data that's learned from you
        g.reload(); up(); ph.until('!!OFF.loaded.route', 90000); ph.wait(1500); check('it knows the map data has your rides in it', g.evaluate('srvKnows()')); st = g.evaluate("offCall('streets').then((r) => r.out.features.length)"); check('the streets it says, are yours', st > 100, st); check("so the phone doesn't learn as well", g.evaluate("(async () => { const n = LEARN.n; LEARN.did = {}; await learnPast(); const r = await learnRide('x', [], {}, null); return LEARN.n === n && r === null; })()")); g.evaluate("openOpt('learn')"); g.wait_for_timeout(200); check('and says so', 'Test box' in g.inner_text('#opt-learn') and g.is_hidden('#learn-here')); shot(g, 'server-learn'); g.evaluate('closeOpt()')
        trip = f"{{ a: [{c[1]}, {c[0]}], b: [{c[1] + region_step(region)[1]}, {c[0] + region_step(region)[0]}], mode: 'cycle', bike: 'fixie', goal: 'usual', extra: 25, oneway: true, hills: 'normal', light: 'light' }}"; go = lambda pg: pg.evaluate(f"(async () => {{ const r = await offPlan({trip}); return r.options.map((o) => [o.name, o.metres, o.line.length]); }})()")
        was = go(g); on = g.evaluate(f"(async () => {{ const r = await offPlan({trip}); return (r.options.find((x) => !/^best/i.test(x.name)) || r.options[0]).line; }})()")
        said = relearn(np.flatnonzero(near_line(A, on)), .15); print('    ', said); ph.sync(); ph.until('!!OFF.loaded.route', 90000); ph.wait(800); now = go(g); check("a night's learning changes the way it goes", now[0] != was[0], [was[0], now[0]]); g.evaluate("(async () => { window.BUSY = 'waiting'; const n = [1, 2, 3, 4, 5, 6].map((i) => new Promise((ok) => setTimeout(ok, i * 35)).then(() => offCall('near', [REGION.centre[1], REGION.centre[0]]))); setTimeout(mapAgain, 60); setTimeout(mapAgain, 130); await Promise.all(n); window.BUSY = 'answered'; })(); 0"); ph.until("BUSY === 'answered'", 60000); check('loading it again leaves nobody waiting', go(g)[0] == now[0]); check('as a small file', len(ph.files.get(f'learned-{slug}.bin', b'x' * 10**6)) < 400000, len(ph.files.get(f'learned-{slug}.bin', b'')))

        # a computer: let in by the phone
        dx = b.new_context(viewport=dict(width=1440, height=900)); e = dx.new_page(); e.on('pageerror', lambda x: errs.append(f'desktop: {x}')); e.goto(SITE); until(e, "document.querySelector('#num').textContent.length === 4"); shot(e, 'server-door'); num = e.inner_text('#num'); link = read_qr(e)
        check('the code on the door reads', link.startswith(f'{SITE}/go#d='), link[:40]); g.evaluate(f"linked({json.dumps(link.split('#')[1])})"); g.wait_for_timeout(400); check('the same number on the phone', num in g.inner_text('#link-body'), num); shot(g, 'server-letin'); g.click('#link-ok'); ph.until("$('link-title').textContent === 'Done'"); g.click('#link-x')
        until(e, "typeof srvSync === 'function' && typeof map === 'object' && map.loaded() && SRV.at > 0", 90000); e.wait_for_timeout(1500); names = e.evaluate("S.saved.map((p) => p.name).sort().join()"); check('the computer opens, with everything', e.evaluate('rideList(true).then((l) => l.length)') == 1501 and names == 'Example Cafe,Home,Pub', names); check('routes on it are the same as the phone', go(e)[0] == now[0], go(e)[0]); e.evaluate("if (!$('link').hidden) closeLink()"); e.click('#rail button[title=You]'); e.wait_for_timeout(1200); shot(e, 'server-desk'); check('no "Get rides"', 'get rides' not in e.inner_text('#rail').lower(), e.inner_text('#rail').replace('\n', ' '))
        with e.expect_download() as dl: e.evaluate("(async () => { shareGpx((await rideList()).find((x) => x.id === '20260105-080000')); })()")
        f = box.d / 'one.gpx'; dl.value.save_as(f); check('the whole recording as GPX, not the outline', f.read_text().count('<trkpt') == 260)

        # both ways, live; and both at once
        e.evaluate(f"(async () => {{ const t = {trip}; S.from = {{ name: 'A', kind: 'Pin', lat: t.a[0], lon: t.a[1] }}; S.to = {{ name: 'The lake', kind: 'Pin', lat: t.b[0], lon: t.b[1] }}; await plan(); keepRoute(await routeNow()); }})()"); until(e, 'ROUTES.get().length === 1')
        for _ in range(60):     # it goes up by itself, a few seconds later
            if json.loads(ask('GET', '/v1/doc', ph.token)[1])['routes']: break
            e.wait_for_timeout(500)
        ph.sync(); r = g.evaluate('ROUTES.get().map((x) => x.name)'); check('a route planned there is on the phone', r == ['A to The lake'], r)
        g.evaluate("(() => { const E = EDITS.get(); E.added.pub.name = 'The local'; E.added.gym = { name: 'Gym', cat: 'sport', lat: REGION.centre[1] + .02, lon: REGION.centre[0] }; EDITS.put(E); })()"); e.evaluate("(() => { const E = EDITS.get(); delete E.added.h; E.added.shop = { name: 'Shop', cat: 'shops', lat: REGION.centre[1] + .03, lon: REGION.centre[0] }; EDITS.put(E); ROUTES.put([]); })()")
        for _ in range(2): e.evaluate('srvSync()'); ph.sync()
        e.evaluate('srvSync()'); e.wait_for_timeout(600); x, y = (q.evaluate("[Object.values(EDITS.get().added).map((p) => p.name).sort().join(), ROUTES.get().length]") for q in (g, e)); check('changes on both at once: all of them, everywhere', x == y == ['Gym,Shop,The local', 0], [x, y])
        m = g.evaluate("""() => { const p = (n, c) => ({ name: n, cat: c, lat: 1, lon: 1 }); const E = (added, hidden = []) => ({ edits: { added, hidden }, routes: [] }); const k = (m) => Object.entries(m.edits.added).map(([i, v]) => i + v.name).sort().join() + '|' + m.edits.hidden; return [
          k(merge3(E({ a: p('A') }), E({ a: p('A2') }), E({ a: p('A') }))), k(merge3(E({ a: p('A') }), E({ a: p('A') }), E({}))), k(merge3(E({ a: p('A') }), E({}), E({ a: p('A') }))), k(merge3(E({ a: p('A') }), E({}), E({ a: p('A3') }))), k(merge3(E({ a: p('A') }), E({ a: p('A2') }), E({}))), k(merge3(E({ a: p('A') }), E({ a: p('A2') }), E({ a: p('A3') }))), k(merge3(E({}, ['x', 'y']), E({}, ['x', 'y', 'z']), E({}, ['y'])))]; }"""); check('one side, the other, removals, and both', m == ['aA2|', '|', '|', 'aA3|', 'aA2|', 'aA2|', '|y,z'], m)

        # after a ride: it's there on the computer, and so's the rating on the server
        g.evaluate("(r) => { const a = JSON.parse(sessionStorage.getItem('recs')); a['20260105-100000'] = r; sessionStorage.setItem('recs', JSON.stringify(a)); N.send('feedback', '20260105-100000-after', '{\"verdict\":\"great\"}'); }", rec('20260105-100000', t0 + 2000000, -1, 200)); g.evaluate('rideList(true)'); ph.sync(); e.evaluate('srvSync()'); e.wait_for_timeout(1500); r = e.evaluate('rideList(true).then((l) => [l.length, l[0].id])'); check('a new ride, on the computer', r == [1502, '20260105-100000'], r); check('the rating too', json.loads((box.d / 'state/notes/feedback/20260105-100000-after.json').read_text()) == dict(verdict='great'))

        # the server goes away
        box.down(); t = time.time(); r = go(g); check('no server: planning is just the same', r[0] == now[0] and time.time() - t < 5, round(time.time() - t, 1)); g.evaluate("EDITS.put((() => { const E = EDITS.get(); E.added.off = { name: 'Offline', cat: 'other', lat: REGION.centre[1] + .04, lon: REGION.centre[0] }; return E; })())"); ph.sync(); check('and says so quietly', g.evaluate('SRV.up') is False and g.evaluate("$('toast').hidden || !/server/i.test($('toast').textContent)")); g.reload(); up(); ph.wait(2500); check('history and places are still there', g.evaluate('rideList(true).then((l) => l.length)') == 1502 and 'Example Cafe' in g.evaluate("S.saved.map((p) => p.name).join()"))
        g.evaluate("openFind('to')"); ph.wait(300); g.keyboard.type('77 Example Road'); ph.wait(1500); check('search too', g.evaluate("!$('find').hidden")); g.evaluate("$('find-back').click()"); box.up(); ph.sync(); check('back again: what you added goes up', 'Offline' in [p['name'] for p in json.loads(ask('GET', '/v1/doc', ph.token)[1])['edits']['added'].values()])

        # an odd day for the learned file: made for other map data
        ph.files[f'learned-{slug}.bin'] = gzip.compress(learned.blob(dict(kind='learned', stamp='x', edges=1, shapes=1, **{'for': 'nope'}), [('edge', np.array([0], '<i4')), ('day', np.array([1], '<f2')), ('dark', np.array([1], '<f2')), ('been', np.array([0], '<i4'))])); g.reload(); up(); ph.until('!!OFF.loaded.route', 90000); check('one for other map data is left alone', go(g)[0] == was[0], go(g)[0])

        # taking devices off
        g.evaluate("openOpt('server')"); ph.wait(500); shot(g, 'server-on'); g.click('#srv-devs'); ph.until("!$('link').hidden"); ph.wait(300); shot(g, 'server-devices'); said = g.inner_text('#link-body').replace('\n', ' '); check('both devices listed', 'Test phone' in said and 'Chrome' in said, said); g.click('#link-body .ride-row button'); ph.wait(800); g.click('#link-x')
        with e.expect_navigation(timeout=60000): e.evaluate('srvSync()')
        until(e, "!!document.querySelector('#num')"); check('the computer is back at the door', True)
        g.click('#srv-leave'); g.wait_for_timeout(300); g.click('#link-ok'); ph.until('!SRV.on'); ph.wait(600); left = g.evaluate("[EDITS.get().added.gym.name, S.saved.some((p) => p.name === 'Example Cafe')]"); check('disconnected: yours stay, what was from elsewhere goes', left == ['Gym', False], left); n = ph.asked; ph.wait(3000); check('and it stops asking', ph.asked == n); check('the rides recorded here are still here', g.evaluate('rideList(true).then((l) => l.length)') == 2)
        check('no errors', not errs, errs[:5]); b.close()


def region_step(r):
    """How far across to plan: a few km, or less in a small place."""
    w, s, e, n = r['bbox']; return min(.03, (e - w) / 6), min(.015, (n - s) / 6)
def near_line(A, line):
    """Edges both of whose ends are on this line."""
    P = {(round(y * 1e5), round(x * 1e5)) for x, y in line}; on = np.array([(round(a / 10), round(o / 10)) in P for a, o in zip(A['lat'].tolist(), A['lon'].tolist())]); u = np.repeat(np.arange(len(A['lat'])), np.diff(A['ptr'])); return on[u] & on[A['v']]
def read_qr(page):
    """What the code on the page says, read as a camera would."""
    import io, zxingcpp
    from PIL import Image
    r = zxingcpp.read_barcodes(Image.open(io.BytesIO(page.locator('#qr').screenshot())).convert('L')); return r[0].text if r else ''


main()
