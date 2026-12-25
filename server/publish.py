"""Puts map data where the server gives it out, laid out like one of the project's releases, so phones fetch only what's changed.

    python server/publish.py out/data/london published/                      a city from pipeline/build.py
    python server/publish.py packs/ published/ --region regions/london.json --map london.pmtiles --docks bays.json

The folder needs pack.json and the pieces it lists, and map.pmtiles, region.json and docks.json unless you say where they are. A
region.json with only a name and slug will do (one of regions/, say): the box is worked out from the streets if it's not there.
Files are linked rather than copied where they can be."""
import argparse, array, gzip, hashlib, json, os, shutil, tempfile
from pathlib import Path


def sha(f):
    h = hashlib.sha256()
    with open(f, 'rb') as i:
        for b in iter(lambda: i.read(1 << 20), b''): h.update(b)
    return h.hexdigest()


def box(src, files):
    """The box around the streets in a route pack: west, south, east, north."""
    raw = gzip.decompress(b''.join((src / f).read_bytes() for f in files)); n = int.from_bytes(raw[:4], 'little'); at = {name: (4 + n + off, count) for name, _, off, count in json.loads(raw[4:4 + n])['arrays']}; out = []
    for k in ('lon', 'lat'):
        i, c = at[k]; a = array.array('i', raw[i:i + 4 * c]); out.append((min(a) / 1e6, max(a) / 1e6))
    return [round(x, 4) for x in (out[0][0], out[1][0], out[0][1], out[1][1])]


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter); p.add_argument('src', type=Path); p.add_argument('out', type=Path)
    for k in ('region', 'map', 'docks'): p.add_argument(f'--{k}', type=Path)
    a = p.parse_args(); pack = json.loads((a.src / 'pack.json').read_text()); r = {k: v for k, v in json.loads((a.region or a.src / 'region.json').read_text()).items() if k in ('name', 'slug', 'bbox', 'centre', 'bounds', 'language', 'voice', 'tiles_maxzoom')}; slug = r['slug']
    b = r['bbox'] = r.get('bbox') or box(a.src, pack['route']['files']); r.setdefault('centre', [round((b[0] + b[2]) / 2, 4), round((b[1] + b[3]) / 2, 4)]); r.setdefault('bounds', [round(b[0] - .13, 3), round(b[1] - .13, 3), round(b[2] + .13, 3), round(b[3] + .13, 3)]); r.setdefault('language', 'en')
    stamp = pack['route']['stamp']; r['built'] = stamp; a.out.mkdir(parents=True, exist_ok=True); tmp = Path(tempfile.mkdtemp(prefix='.new-', dir=a.out)); src = {'map.pmtiles': a.map or a.src / 'map.pmtiles', 'pack.json': a.src / 'pack.json', **{f: a.src / f for k in ('route', 'places') for f in pack[k]['files']}}
    try:
        (tmp / 'region.json').write_text(json.dumps(r)); docks = a.docks or a.src / 'docks.json'; (tmp / 'docks.json').write_text(docks.read_text() if docks.exists() else '[]')
        for n, f in src.items():
            try: os.link(f, tmp / n)
            except OSError: shutil.copyfile(f, tmp / n)
        files = [dict(name=f.name, bytes=f.stat().st_size, sha256=sha(f)) for f in sorted(tmp.iterdir())]
        try: old = json.loads((a.out / f'{slug}-data.json').read_text())
        except (OSError, ValueError): old = {}
        # when it was made says nothing about whether it's different: only the files that matter do
        key = lambda l: {x['name']: x['sha256'] for x in l if x['name'] not in ('region.json', 'pack.json')}
        if key(files) == key(old.get('files', [])): print(f'{slug}: nothing new'); return
        (tmp / 'data.json').write_text(json.dumps(dict(stamp=stamp, region=r, files=files), indent=1))
        for f in [x['name'] for x in files] + ['data.json']:     # the list goes last: what it lists is there
            os.replace(tmp / f, a.out / f'{slug}-{f}')
            if f in ('region.json', 'docks.json', 'data.json'): os.chmod(a.out / f'{slug}-{f}', 0o644)
        for x in old.get('files', []):
            if x['name'] not in {f['name'] for f in files}: (a.out / f"{slug}-{x['name']}").unlink(missing_ok=True)
        print(f"{slug}: {len(files)} files, {sum(f['bytes'] for f in files) / 1e6:.0f} MB, made {stamp}")
    finally: shutil.rmtree(tmp, ignore_errors=True)


if __name__ == '__main__': main()
