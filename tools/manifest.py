"""Writes data.json, the list of data files the app downloads (each with its size and SHA-256), next to them.
    python tools/manifest.py [out/data]
The app compares it with the one it has and fetches only the files that changed."""
import hashlib
import json
import os
import sys

FILES = ('map.pmtiles', 'pack.json', 'docks.json', 'region.json')


def sha(p):
    h = hashlib.sha256()
    with open(p, 'rb') as f:
        for b in iter(lambda: f.read(1 << 20), b''): h.update(b)
    return h.hexdigest()


def main(d):
    names = sorted(f for f in os.listdir(d) if f in FILES or (f.startswith(('route-', 'places-')) and f.endswith('.bin')))
    missing = [f for f in FILES if f not in names]
    if missing: raise SystemExit(f'missing from {d}: {", ".join(missing)}')
    with open(os.path.join(d, 'region.json')) as f: region = json.load(f)
    files = [dict(name=n, bytes=os.path.getsize(os.path.join(d, n)), sha256=sha(os.path.join(d, n))) for n in names]
    m = dict(stamp=region.get('built', ''), region=region, files=files)
    with open(os.path.join(d, 'data.json'), 'w') as f: json.dump(m, f, indent=1)
    print(f"data.json: {len(files)} files, {sum(x['bytes'] for x in files) / 1e6:.0f} MB, made {m['stamp']}")


if __name__ == '__main__':
    main(sys.argv[1] if len(sys.argv) > 1 else 'out/data')
