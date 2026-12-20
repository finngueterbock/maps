"""The page in a desktop browser, for working on it: serves web/ as the app does, with the data from a build.

    python tools/serve.py                 # web/ and out/data, on http://localhost:8000
    python tools/serve.py --data some/dir --port 8080

Open it in Chrome with the device toolbar on (a phone-sized window). There's no GPS: long-press the map to plan from a
point, or pick a start in the search. Recording a ride in the browser uses the browser's location, if you allow it."""
import argparse
import json
import mimetypes
import os
import re
import urllib.parse
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
mimetypes.add_type('application/javascript', '.js')
mimetypes.add_type('application/x-protobuf', '.pbf')


def region_js(data):
    """What the app serves as /region.js: the region (from the data, or region.json before there is any) and, for the
    browser stand-in, whether the data is here."""
    p = os.path.join(data, 'region.json')
    if os.path.exists(p):
        with open(p) as f: r = json.load(f)
    else:
        with open(os.path.join(ROOT, 'region.json')) as f: r = {k: v for k, v in json.load(f).items() if not k.startswith('_')}
        b = r.get('bbox'); r = dict(name=r['name'], language=r.get('language', 'en'), centre=[(b[0] + b[2]) / 2, (b[1] + b[3]) / 2] if b else [0, 51.5])
    have = all(os.path.exists(os.path.join(data, f)) for f in ('pack.json', 'map.pmtiles'))
    size = sum(os.path.getsize(os.path.join(data, f)) for f in os.listdir(data)) if os.path.isdir(data) else 0
    dev = dict(have=have, stamp=r.get('built', ''), bytes=size)
    return f'window.REGION={json.dumps(r)};window.DEVDATA={json.dumps(dev)};'.encode()


class Handler(SimpleHTTPRequestHandler):
    data = os.path.join(ROOT, 'out', 'data')

    def translate_path(self, path):
        path = urllib.parse.unquote(path.split('?')[0])
        if path.startswith('/data/'): return os.path.join(self.data, os.path.basename(path))
        if path == '/': return os.path.join(ROOT, 'web', 'index.html')
        web = os.path.join(ROOT, 'web'); p = os.path.normpath(os.path.join(web, path.lstrip('/')))
        return p if p.startswith(web + os.sep) else os.path.join(web, 'missing')   # nothing outside web/

    def end_headers(self):
        self.send_header('Cache-Control', 'no-store'); self.send_header('Accept-Ranges', 'bytes'); super().end_headers()

    def log_message(self, *a): pass

    def do_GET(self):
        if self.path.split('?')[0] == '/region.js':
            b = region_js(self.data); self.send_response(200); self.send_header('Content-Type', 'application/javascript'); self.send_header('Content-Length', str(len(b))); self.end_headers(); self.wfile.write(b); return
        m = re.match(r'bytes=(\d+)-(\d*)', self.headers.get('Range') or '')
        p = self.translate_path(self.path)
        if not m or not os.path.isfile(p): return super().do_GET()
        n = os.path.getsize(p); a = int(m[1]); b = min(n - 1, int(m[2])) if m[2] else n - 1
        if a >= n: self.send_response(416); self.send_header('Content-Range', f'bytes */{n}'); self.end_headers(); return
        self.send_response(206); self.send_header('Content-Type', 'application/octet-stream'); self.send_header('Content-Range', f'bytes {a}-{b}/{n}')
        self.send_header('Content-Length', str(b - a + 1)); self.end_headers()
        with open(p, 'rb') as f: f.seek(a); self.wfile.write(f.read(b - a + 1))


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--data', default=Handler.data); ap.add_argument('--port', type=int, default=8000); ap.add_argument('--host', default='127.0.0.1')
    a = ap.parse_args(); Handler.data = os.path.abspath(a.data)
    print(f'http://{a.host}:{a.port}/  (data from {Handler.data})')
    ThreadingHTTPServer((a.host, a.port), Handler).serve_forever()


if __name__ == '__main__':
    main()
