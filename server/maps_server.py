#!/usr/bin/env python3
"""An optional server of your own for the maps app. The app plans on the phone with or without it; this adds:

  - your map data in place of the project's (MAPS_DATA): your own traffic counts, or costs learned from your rides
  - your rides, saved places and planned routes on every device, and the desktop site with all of them, live
  - your whole history from elsewhere, places you go by the time of week, and a better address search, if you supply them

Python's standard library only. Put it behind something that does https and only lets your own devices in (docs/server.md).

  python server/maps_server.py               run it
  python server/maps_server.py pair          a code to connect a phone with (or to type into a computer)
  python server/maps_server.py devices       what's connected
  python server/maps_server.py remove ID     take one off
  python server/maps_server.py places FILE   start off with places and marked roads from a file, before anything's connected:
                                             { "added": { id: { name, cat, lat, lon } }, "changed", "hidden", "marks" }

Settings are environment variables: see CONFIG."""
import base64, gzip, hashlib, hmac, importlib.util, json, mimetypes, os, re, secrets, sys, threading, time, traceback
from http.cookies import SimpleCookie
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlsplit

HERE = Path(__file__).resolve().parent
env = lambda k, d='': os.environ.get(k) or d
CONFIG = dict(
    host=env('MAPS_HOST').rstrip('/'),                       # the address devices use, https://...
    name=env('MAPS_NAME', 'My server'),                      # what the app calls it
    listen=env('MAPS_LISTEN', '127.0.0.1:8092'),
    state=Path(env('MAPS_STATE', str(HERE / 'state'))),      # devices, places and routes, ride summaries. Private
    rides=env('MAPS_RIDES'),                                 # recordings, a file each (state/ride)
    notes=env('MAPS_NOTES'),                                 # ratings and so on, a folder for each kind (state/notes)
    data=env('MAPS_DATA'),                                   # map data, laid out like a release: london-data.json, london-map.pmtiles...
    feed=env('MAPS_FEED'),                                   # history.json, week.json, saved.json, learned-london.bin: whichever you have
    plugin=env('MAPS_PLUGIN'),                               # a Python file with search(q, near) in it
    web=Path(env('MAPS_WEB', str(HERE.parent / 'web'))))
API = 1
LIFE = 600                    # how long a code works, in seconds
BIG = 32 << 20                # the most one upload can be
NOTES = ('plan', 'pick', 'feedback', 'crash', 'log')
FEEDS = re.compile(r'history\.json|week\.json|saved\.json|learned-[a-z0-9-]{1,40}\.bin')
CSP = "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src blob: 'self'; connect-src 'self' data: blob:; frame-ancestors 'none'; base-uri 'none'"
LOCK = threading.RLock()
for t, e in (('application/javascript', '.js'), ('font/woff2', '.woff2'), ('application/x-protobuf', '.pbf'), ('application/octet-stream', '.pmtiles')): mimetypes.add_type(t, e)


def folder(k, d): p = Path(CONFIG[k]) if CONFIG[k] else CONFIG['state'] / d; p.mkdir(mode=0o700, parents=True, exist_ok=True); return p
def read(f, d=None):
    try: return json.loads(Path(f).read_text())
    except (OSError, ValueError): return d
def write(f, o):
    """All of it or none of it, and only you can read it."""
    f = Path(f); f.parent.mkdir(mode=0o700, parents=True, exist_ok=True); tmp = f.with_name(f'.{f.name}.{secrets.token_hex(4)}')
    with os.fdopen(os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'wb') as w: w.write(o if isinstance(o, bytes) else json.dumps(o, separators=(',', ':')).encode())
    os.replace(tmp, f)
sha = lambda t: hashlib.sha256(t.encode()).hexdigest()


# ---------- who's connected ----------
class Devices:
    """Tokens are kept as hashes, so the file can't be used to get in. It's read each time: `pair` and `remove` are other processes."""
    def __init__(s): s.f = CONFIG['state'] / 'devices.json'; s.codes = CONFIG['state'] / 'codes.json'; s.tries = []; s.seen = {}
    def all(s): return read(s.f, {})
    def add(s, name, kind):
        with LOCK:
            t = secrets.token_urlsafe(32); id = secrets.token_hex(4); d = s.all(); d[id] = dict(hash=sha(t), name=re.sub(r"[^\w .()'-]", '', str(name))[:40] or 'Device', kind=kind, since=int(time.time())); write(s.f, d); return id, t
    def who(s, token):
        if not token: return None
        h = sha(token)
        for id, d in s.all().items():
            if hmac.compare_digest(d['hash'], h): s.seen[id] = int(time.time()); return id
        return None
    def remove(s, id):
        with LOCK:
            d = s.all(); had = d.pop(id, None)
            if had: write(s.f, d)
            return bool(had)
    def code(s):
        with LOCK:
            c = ''.join(secrets.choice('ABCDEFGHJKMNPQRSTVWXYZ23456789') for _ in range(10)); now = time.time()
            write(s.codes, {**{k: v for k, v in read(s.codes, {}).items() if v > now}, sha(c): now + LIFE}); return c
    def use(s, code):
        """A code works once. Ten wrong ones in ten minutes and nobody can try for a while (None)."""
        with LOCK:
            now = time.time(); s.tries = [t for t in s.tries if now - t < LIFE]
            if len(s.tries) >= 10: return None
            d = read(s.codes, {}); k = sha(re.sub(r'[\s-]', '', str(code)).upper()); ok = d.pop(k, 0) > now
            if ok: write(s.codes, d)
            else: s.tries.append(now)
            return ok
DEV = None


# ---------- a computer asking to be let in: it shows a code, a phone that's already connected says yes ----------
class Screens:
    def __init__(s): s.d = {}; s.c = threading.Condition()
    def open(s):
        with s.c:
            now = time.time(); s.d = {k: v for k, v in s.d.items() if v['till'] > now}
            if len(s.d) >= 20: return None
            id = secrets.token_hex(16); s.d[id] = dict(take=secrets.token_hex(16), till=now + LIFE, ok=False); return dict(id=id, take=s.d[id]['take'], life=LIFE * 1000)
    def yes(s, id):
        with s.c:
            v = s.d.get(id)
            if not v or v['till'] < time.time() or v['ok']: return False
            v['ok'] = True; s.c.notify_all(); return True
    def wait(s, id, take, secs=20):
        """'yes', 'wait' or 'gone'."""
        end = time.time() + secs
        with s.c:
            while True:
                v = s.d.get(id)
                if not v or not hmac.compare_digest(v['take'], take or '') or v['till'] < time.time(): return 'gone'
                if v['ok']: del s.d[id]; return 'yes'
                if time.time() >= end: return 'wait'
                s.c.wait(end - time.time())
SCREENS = Screens()


# ---------- the map data: a folder laid out like one of the project's releases ----------
def cities():
    out = []; d = Path(CONFIG['data']) if CONFIG['data'] else None
    for f in sorted(d.glob('*-data.json')) if d and d.is_dir() else []:
        m = read(f) or {}; slug = f.name[:-10]; r = m.get('region') or read(d / f'{slug}-region.json') or {}
        if m.get('files') and re.fullmatch(r'[a-z0-9-]+', slug): out.append(dict(r, slug=slug, name=r.get('name') or slug.title(), built=m.get('stamp', ''), bytes=sum(x['bytes'] for x in m['files'])))
    return out


# ---------- rides: the recording as the app made it, and the app's own summary of it ----------
RIDE = re.compile(r'[0-9][0-9-]{7,31}')
def sums(): return read(CONFIG['state'] / 'sums.json', {})
class History:
    """What you've supplied (feed/history.json), with rides from the app that aren't in it yet."""
    def __init__(s): s.key = None; s.v = None
    def get(s):
        f = Path(CONFIG['feed'] or '/nonexistent') / 'history.json'; g = CONFIG['state'] / 'sums.json'; key = tuple(x.stat().st_mtime_ns if x.exists() else 0 for x in (f, g))
        with LOCK:
            if key != s.key:
                L = read(f, []); have = {str(r.get('id')) for r in L}; new = [r for i, r in sums().items() if r and i not in have]
                if new:     # the same trip from somewhere else (a tracker, say): the app's own recording wins
                    end = lambda r: r['t'] + r['secs'] * 1000; same = lambda a, b: min(end(a), end(b)) - max(a['t'], b['t']) > 500 * max(1, min(a['secs'], b['secs']))
                    lo, hi = min(r['t'] for r in new), max(map(end, new)); L = [r for r in L if end(r) < lo or r['t'] > hi or r.get('src') == 'app' or not any(same(r, n) for n in new)] + [dict(r, src='app') for r in new]
                L.sort(key=lambda r: -r['t']); b = json.dumps(L, separators=(',', ':')).encode(); s.key, s.v = key, (b, gzip.compress(b, 6), '"%s"' % hashlib.sha1(b).hexdigest()[:16])
            return s.v
HISTORY = History()


# ---------- places, marked roads and planned routes, shared by your devices ----------
class Doc:
    """One small document with a number that goes up. A device sends its version with the number it started from; if another got
    there first it's told, and puts the two together itself (merge3 in web/server.js)."""
    f = property(lambda s: CONFIG['state'] / 'doc.json')
    def get(s): return read(s.f, dict(rev=0, edits={}, routes=[]))
    def put(s, d, rev):
        if not isinstance(d, dict) or not isinstance(d.get('edits'), dict) or not isinstance(d.get('routes'), list): raise ValueError
        with LOCK:
            was = s.get()
            if was['rev'] != rev: return None
            if was['rev']: write(CONFIG['state'] / 'doc-before.json', was)
            now = dict(rev=rev + 1, edits=d['edits'], routes=d['routes'][:200]); write(s.f, now); return now
DOC = Doc()

PLUG = None
def plugin():
    if not CONFIG['plugin']: return None
    spec = importlib.util.spec_from_file_location('maps_plugin', CONFIG['plugin']); m = importlib.util.module_from_spec(spec); spec.loader.exec_module(m); return m


def about():
    f = Path(CONFIG['feed'] or '/nonexistent'); has = ['rides', 'notes', 'doc', 'history'] + [k for k in ('week', 'saved') if (f / f'{k}.json').exists()] + (['search'] if hasattr(PLUG, 'search') else [])
    return dict(maps=API, name=CONFIG['name'], has=has, cities=[c['slug'] for c in cities()], learned=[x.name[8:-4] for x in f.glob('learned-*.bin')])


class Handler(BaseHTTPRequestHandler):
    protocol_version = 'HTTP/1.1'; server_version = 'maps'; sys_version = ''; timeout = 60
    def log_message(s, *a): pass     # no record of where anyone looked

    # ---- answers
    def head(s, code, kind, n, **h):
        s.send_response(code); s.send_header('Content-Type', kind); s.send_header('Content-Length', str(n))
        for k, v in {'Content-Security-Policy': CSP, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cross-Origin-Resource-Policy': 'same-origin', **({'Strict-Transport-Security': 'max-age=31536000'} if s.https() else {}), **{k.replace('_', '-'): v for k, v in h.items()}}.items(): s.send_header(k, v)
        if s.close_connection: s.send_header('Connection', 'close')
        s.end_headers()
    def js(s, o, code=200, **h):
        b = json.dumps(o, separators=(',', ':')).encode(); s.head(code, 'application/json', len(b), Cache_Control='no-store', **h)
        if s.command != 'HEAD': s.wfile.write(b)
    def no(s, code, why=''): s.js(dict(error=why or {401: 'not connected', 403: 'not allowed', 404: 'not found'}.get(code, 'no')), code)
    def none(s, code=204, **h): s.head(code, 'text/plain', 0, Cache_Control='no-store', **h)
    def bytes(s, b, kind, tag, gz=None, keep='private, no-cache'):
        h = dict(ETag=tag, Cache_Control=keep, Vary='Accept-Encoding')
        if s.headers.get('If-None-Match') == tag: return s.head(304, kind, 0, **h)
        if gz is not None and 'gzip' in s.headers.get('Accept-Encoding', ''): b = gz; h['Content_Encoding'] = 'gzip'
        s.head(200, kind, len(b), **h)
        if s.command != 'HEAD': s.wfile.write(b)
    def file(s, f, keep='no-cache'):
        """A file or part of one (the map's read a piece at a time, and downloads carry on where they stopped)."""
        st = f.stat(); n = st.st_size; tag = f'"{st.st_mtime_ns:x}-{n:x}"'; kind = mimetypes.guess_type(f.name)[0] or 'application/octet-stream'; h = dict(ETag=tag, Cache_Control=keep, Accept_Ranges='bytes')
        if s.headers.get('If-None-Match') == tag: return s.head(304, kind, 0, **h)
        m = re.fullmatch(r'bytes=(\d+)-(\d*)', s.headers.get('Range', '')); a, b = (int(m[1]), min(int(m[2] or n - 1), n - 1)) if m else (0, n - 1)
        if m and a > b: return s.head(416, kind, 0, Content_Range=f'bytes */{n}')
        if m: h['Content_Range'] = f'bytes {a}-{b}/{n}'
        s.head(206 if m else 200, kind, b - a + 1, **h)
        if s.command == 'HEAD': return
        with open(f, 'rb') as i:
            i.seek(a); left = b - a + 1
            while left > 0:
                c = i.read(min(left, 1 << 18))
                if not c: s.close_connection = True; break
                s.wfile.write(c); left -= len(c)

    # ---- who's asking
    def https(s): return CONFIG['host'].startswith('https://')
    def cookie(s): return '__Host-maps' if s.https() else 'maps'
    def jar(s):
        try: return {k: v.value for k, v in SimpleCookie(s.headers.get('Cookie', '')).items()}
        except Exception: return {}
    def me(s):
        a = s.headers.get('Authorization', '')
        if a.startswith('Bearer '): s.by = 'token'; return DEV.who(a[7:])
        s.by = 'cookie'; return DEV.who(s.jar().get(s.cookie()))
    def ours(s):
        """From one of this site's own pages: a browser always says where a request that changes something came from."""
        o = s.headers.get('Origin'); return bool(o) and urlsplit(o).netloc == s.headers.get('Host')
    def let_in(s, name):
        _, t = DEV.add(name, 'computer'); s.js(dict(ok=True), Set_Cookie=f'{s.cookie()}={t}; Path=/; Max-Age=31536000; HttpOnly; SameSite=Strict' + ('; Secure' if s.https() else ''))
    def browser(s):
        u = s.headers.get('User-Agent', ''); return next((n for k, n in (('Firefox', 'Firefox'), ('Edg/', 'Edge'), ('Chrome', 'Chrome'), ('Safari', 'Safari')) if k in u), 'Browser') + next((f' on {n}' for k, n in (('Mac OS', 'Mac'), ('Windows', 'Windows'), ('Linux', 'Linux')) if k in u), '')
    def body(s, most=1 << 20):
        try: n = int(s.headers.get('Content-Length') or 0)
        except ValueError: n = -1
        if not 0 <= n <= most: s.close_connection = True; s.no(413, 'too big'); return None
        return s.rfile.read(n)

    def do_GET(s): s.go()
    do_HEAD = do_POST = do_PUT = do_DELETE = do_GET
    def go(s):
        try:
            if CONFIG['host'] and s.headers.get('Host') not in (urlsplit(CONFIG['host']).netloc, f'127.0.0.1:{s.server.server_port}', f'localhost:{s.server.server_port}'): s.close_connection = True; return s.no(403)
            u = urlsplit(s.path); p = unquote(u.path); s.q = parse_qs(u.query); get = s.command in ('GET', 'HEAD')
            if p.startswith('/v1/') or p.startswith('/server/'): return s.api(p, get)
            if not get: s.close_connection = True; return s.no(405)
            return s.page(p)
        except (BrokenPipeError, ConnectionResetError, TimeoutError): s.close_connection = True
        except (ValueError, KeyError, TypeError, IndexError): s.close_connection = True; s.no(400, "didn't make sense")
        except Exception: traceback.print_exc(); s.close_connection = True; s.no(500, 'something went wrong')

    # ---- the desktop site: the app's own page (web/), once this browser's been let in
    def page(s, p):
        web = CONFIG['web'].resolve(); door = HERE / 'page'
        if p in ('/', '/index.html'): return s.file(web / 'index.html' if s.me() else door / 'door.html')
        if p in ('/door.js', '/door.css'): return s.file(door / p[1:])
        if p == '/go': return s.file(web / 'go.html')
        if p == '/region.js':
            if not s.me(): return s.no(401)
            L = cities(); j = s.jar(); r = next((c for c in L if c['slug'] == j.get('city')), L[0] if L else {}); o = lambda x: json.dumps(x, separators=(',', ':')).replace('<', '\\u003c')
            b = (f"window.DESK=true;window.SERVER={o(dict(name=CONFIG['name']))};window.REGION={o(r)};window.CITIES={o(L)};window.CITYAUTO=false;window.DATAPATH={o('/v1/data/@%s/%s-' % (r.get('built') or '0', r.get('slug', '')))};"
                 f"window.DEVDATA={o(dict(have=bool(r), stamp=r.get('built', ''), bytes=r.get('bytes', 0)))};").encode(); s.head(200, 'application/javascript; charset=utf-8', len(b), Cache_Control='no-store'); return s.command == 'HEAD' or s.wfile.write(b)
        f = (web / p.lstrip('/')).resolve()
        if not f.is_relative_to(web) or not f.is_file() or f.name.startswith(('_', '.')): return s.no(404)
        s.file(f, 'max-age=604800' if p.startswith('/vendor/') else 'no-cache')

    def api(s, p, get):
        # before anyone's connected: only a code gets you further
        if p == '/v1/pair' and s.command == 'POST':
            b = s.body(4096)
            if b is None: return
            d = json.loads(b); screen = d.get('screen') is True
            if screen and not s.ours(): return s.no(403)
            ok = DEV.use(d.get('code', ''))
            if ok is None: return s.no(429, 'too many tries')
            if not ok: return s.no(403, 'that code has run out or been used')
            if screen: return s.let_in(s.browser())
            id, t = DEV.add(d.get('name', ''), 'phone'); return s.js(dict(token=t, id=id, **about()))
        if p == '/v1/screen' and s.command == 'POST':
            if s.body(1024) is None: return
            if not s.ours(): return s.no(403)
            r = SCREENS.open(); return s.js(r) if r else s.no(429, 'too many tries')
        screen = re.fullmatch(r'/v1/screen/([0-9a-f]{32})', p)
        if screen and s.command == 'GET':
            w = SCREENS.wait(screen[1], s.headers.get('X-Take')); return s.let_in(s.browser()) if w == 'yes' else s.none() if w == 'wait' else s.no(404)
        me = s.me()
        if not me: s.close_connection = True; return s.no(401)
        if not get and s.by == 'cookie' and not s.ours(): s.close_connection = True; return s.no(403)
        if screen and s.command == 'POST':     # a phone lets a computer in. A computer can't let in another
            if s.body(1024) is None: return
            if s.by != 'token': return s.no(403)
            return s.none() if SCREENS.yes(screen[1]) else s.no(404)
        if p == '/v1/about' and get: return s.js(dict(about(), id=me))
        if p == '/v1/devices' and get: return s.js([dict(id=i, name=d['name'], kind=d['kind'], since=d['since'], seen=DEV.seen.get(i), me=i == me) for i, d in DEV.all().items()])
        m = re.fullmatch(r'/v1/devices/([0-9a-f]{8}|me)', p)
        if m and s.command == 'DELETE': return s.none() if DEV.remove(me if m[1] == 'me' else m[1]) else s.no(404)
        if p.startswith('/v1/data/') and get: return s.data(p[9:])
        if get and p.startswith('/server/'): return s.feed(p[8:])
        if get and p.startswith('/v1/files/'): return s.feed(p[10:])
        if p == '/v1/rides' and get: return s.js(sorted(f.stem for f in folder('rides', 'ride').glob('*.json')))
        if p == '/v1/sums' and s.command == 'POST': return s.sums()
        m = re.fullmatch(r'/v1/rides/([0-9-]+)', p)
        if m and RIDE.fullmatch(m[1]):
            f = folder('rides', 'ride') / f'{m[1]}.json'
            if get: return s.file(f) if f.exists() else s.no(404)
            if s.command == 'PUT': return s.ride(f)
        m = re.fullmatch(r'/v1/notes/([a-z]+)/([\w.-]{1,80})', p, re.A)
        if m and m[1] in NOTES and s.command == 'PUT':
            b = s.body(BIG)
            if b is None: return
            json.loads(b); write(folder('notes', 'notes') / m[1] / f"{m[2].lstrip('.')}.json", b); return s.none()
        if p == '/v1/doc':
            if get: return s.js(DOC.get())
            if s.command == 'PUT':
                b = s.body(8 << 20)
                if b is None: return
                r = DOC.put(json.loads(b), int(s.headers.get('If-Match', '-1'))); return s.js(dict(rev=r['rev'])) if r else s.js(DOC.get(), 409)
        if p == '/v1/search' and get and hasattr(PLUG, 'search'):
            near = [float(x) for x in s.q['near'][0].split(',')] if 'near' in s.q else None; return s.js(PLUG.search(s.q.get('q', [''])[0][:80], near)[:8])
        s.close_connection = not get; s.no(404)

    def data(s, p):
        d = Path(CONFIG['data'] or '/nonexistent'); stamp, name = p[1:].split('/', 1) if p.startswith('@') and '/' in p else (None, p)
        if not re.fullmatch(r'[a-z0-9][A-Za-z0-9._-]+', name) or '..' in name or not (d / name).is_file(): return s.no(404)
        if stamp:     # the desktop asks by when the data was made, so the pieces of one set never mix with another's
            c = next((c for c in cities() if name.startswith(c['slug'] + '-')), None)
            if not c or (c['built'] or '0') != stamp: return s.no(410, 'newer data is out')
        s.file(d / name, 'private, max-age=31536000, immutable' if stamp else 'private, no-cache')
    def feed(s, name):
        if name == 'history.json': b, gz, tag = HISTORY.get(); return s.bytes(b, 'application/json', tag, gz)
        f = Path(CONFIG['feed'] or '/nonexistent') / name
        if not FEEDS.fullmatch(name) or not f.is_file(): return s.no(404)
        s.file(f, 'private, no-cache')
    def ride(s, f):
        """Once is enough: the same recording again changes nothing, and a shorter one never takes the place of a longer one."""
        b = s.body(BIG)
        if b is None: return
        L = json.loads(b)
        if not isinstance(L, list) or not all(isinstance(x, dict) for x in L): raise ValueError
        with LOCK:
            if not f.exists() or len(read(f, [])) < len(L): write(f, L)
        s.none()
    def sums(s):
        b = s.body(BIG)
        if b is None: return
        d = json.loads(b); keep = ('id', 't', 'secs', 'metres', 'mode', 'from', 'to', 'a', 'b', 'line', 'go', 'p'); ok = {}
        for i, r in d.items():
            if not RIDE.fullmatch(i): raise ValueError
            if r: float(r['t']), float(r['secs']), float(r['metres']), r['line'][0][1]
            ok[i] = {k: r[k] for k in keep if k in r} | {'id': i} if r else 0
        with LOCK: write(CONFIG['state'] / 'sums.json', {**sums(), **ok})
        s.none()


class Server(ThreadingHTTPServer):
    daemon_threads = True
    def handle_error(s, request, who):     # a phone going out of signal half way isn't news
        if not isinstance(sys.exc_info()[1], (ConnectionError, TimeoutError)): super().handle_error(request, who)


def show(text):
    """A QR code in the terminal, if the qrcode package is there (pip install qrcode)."""
    try: import qrcode
    except ImportError: return False
    q = qrcode.QRCode(border=2); q.add_data(text); q.print_ascii(invert=True); return True


def main():
    global DEV, PLUG
    CONFIG['state'].mkdir(mode=0o700, parents=True, exist_ok=True); DEV = Devices(); a = sys.argv[1:]
    if a[:1] == ['pair']:
        if not CONFIG['host'].startswith('https://'): sys.exit('Set MAPS_HOST to the https:// address your phone uses.')
        c = DEV.code(); h = urlsplit(CONFIG['host']).netloc; link = f"{CONFIG['host']}/go#p={base64.urlsafe_b64encode(h.encode()).decode().rstrip('=')}.{c}"
        if not show(link): print('(pip install qrcode to get a code to scan here)\n')
        print(f'Scan it with your phone, or in the app: Settings > Your own server\n\n  Address  {h}\n  Code     {c[:5]} {c[5:]}\n\nWorks once, for 10 minutes.'); return
    if a[:1] == ['devices']:
        for i, d in DEV.all().items(): print(i, time.strftime('%d %b %Y', time.localtime(d['since'])), d['kind'], d['name'])
        return
    if a[:1] == ['remove'] and len(a) == 2: print('Removed.' if DEV.remove(a[1]) else 'No such device.'); return
    if a[:1] == ['places'] and len(a) == 2:
        e = read(a[1]) or {}; e = {k: e.get(k) or ([] if k == 'hidden' else {}) for k in ('added', 'changed', 'hidden', 'marks')} | {'t': e.get('t', 0)}
        print(f"{len(e['added'])} places, {len(e['marks'])} marked roads." if DOC.put(dict(edits=e, routes=[]), 0) else 'There are places here already: left as they are.'); return
    if a: sys.exit(__doc__)
    PLUG = plugin(); host, port = CONFIG['listen'].rsplit(':', 1); print(f"{CONFIG['name']}: {CONFIG['listen']}, for {CONFIG['host'] or 'this computer only'}. Cities: {', '.join(c['name'] for c in cities()) or 'none'}", flush=True)
    Server((host, int(port)), Handler).serve_forever()


if __name__ == '__main__': main()
