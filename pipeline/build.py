"""Builds the data the phone needs for a region, from OpenStreetMap: the routing pack, the search pack, the bike share
docks and a little file about the region. The map tiles are cut separately (tools/tiles.sh).

    python pipeline/build.py regions/london.json   # with taste.json from the top of the repo, into out/data/london
    python pipeline/build.py regions/london.json --pbf my.osm.pbf     # an extract you already have
    python pipeline/build.py regions/london.json --cut cuts           # only get its map data, cut to size, as cuts/london.osm.pbf for --pbf

Needs Python 3.10+, the packages in pipeline/requirements.txt, and osmium-tool if the region has a bbox to cut to."""
import argparse
import json
import os
import shutil
import subprocess
import sys
import time
import urllib.request

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import numpy as np  # noqa: E402

import costs  # noqa: E402
import graph  # noqa: E402
import networks  # noqa: E402
import pack  # noqa: E402
import places  # noqa: E402
from osm import Read  # noqa: E402
from region import ROOT, Region, metres, taste  # noqa: E402
from terrain import Heights  # noqa: E402

T0 = time.time()


def say(*a):
    print(f'[{time.time() - T0:6.0f} s]', *a, flush=True)


def download(url, path):
    if os.path.exists(path): return path
    say('downloading', url)
    tmp = path + '.part'
    for wait in (5, 15, 45, None):     # the network has its moments: a few goes at it
        try:
            with urllib.request.urlopen(url, timeout=120) as r, open(tmp, 'wb') as f: shutil.copyfileobj(r, f, 1 << 20)
            break
        except OSError as e:
            if wait is None or getattr(e, 'code', 0) == 404: raise
            say(f'  {e}: again in {wait} s'); time.sleep(wait)
    os.replace(tmp, path); say('got', round(os.path.getsize(path) / 1e6), 'MB'); return path


def clip(pbf, bbox, cache):
    out = os.path.join(cache, 'clipped-' + os.path.basename(pbf).split('.')[0] + '-' + '_'.join(f'{x:.4f}' for x in bbox) + '.osm.pbf')
    if os.path.exists(out) and os.path.getmtime(out) > os.path.getmtime(pbf): return out
    if not shutil.which('osmium'): raise SystemExit('the region has a bbox, so osmium-tool is needed to cut the extract to it (apt install osmium-tool)')
    say('cutting the extract to', bbox)
    subprocess.run(['osmium', 'extract', '-b', ','.join(map(str, bbox)), '--strategy', 'smart', '-O', '-f', 'pbf', '-o', out + '.part', pbf], check=True)
    os.replace(out + '.part', out); return out


def merge(pbfs, out):
    """One extract from several beside each other. What's in more than one of them is kept once."""
    say('joining', len(pbfs), 'extracts'); subprocess.run(['osmium', 'merge', '-O', '-f', 'pbf', '-o', out + '.part', *pbfs], check=True); os.replace(out + '.part', out); return out


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('region', help='a file from regions/'); ap.add_argument('--taste', default=os.path.join(ROOT, 'taste.json'))
    ap.add_argument('--cut', metavar='FOLDER', help='only download the extract and cut it to the region, into this folder')
    ap.add_argument('--out', help='default out/data/<the region\'s slug>'); ap.add_argument('--cache', default=os.path.join(ROOT, '.cache'))
    ap.add_argument('--pbf', help='use this extract instead of downloading the one the region names')
    a = ap.parse_args()
    R = Region(a.region); T = dict(taste(a.taste), drives_on=R.drives_on); a.out = a.out or os.path.join(ROOT, 'out', 'data', R.slug); os.makedirs(a.cache, exist_ok=True); os.makedirs(a.out, exist_ok=True)
    say('region', R.name)
    pbfs = [a.pbf] if a.pbf else [download(u, os.path.join(a.cache, os.path.basename(u.split('?')[0]) or 'extract.osm.pbf')) for u in R.extracts]
    if len(pbfs) > 1 and not R.bbox: raise SystemExit('a region with more than one extract needs a bbox')
    if R.bbox: pbfs = [clip(p, R.bbox, a.cache) for p in pbfs]
    pbf = pbfs[0] if len(pbfs) == 1 else merge(pbfs, os.path.join(a.cache, f'merged-{R.slug}.osm.pbf'))
    if a.cut: os.makedirs(a.cut, exist_ok=True); shutil.copyfile(pbf, os.path.join(a.cut, f'{R.slug}.osm.pbf')); return

    say('reading', os.path.basename(pbf))
    o = Read(pbf, R.official, R.drives_on)
    say(f'{len(o.ways)} streets and paths, {len(o.rows)} places, {len(o.parks)} parks, {len(o.canals)} canals, {len(o.official)} ways on signed routes, {len(o.docks)} bike share docks')
    if not o.ways: raise SystemExit('no streets found: is the extract or the bbox right?')
    lats = [la for w in o.ways for _, la, _ in w[1][::8]]; lons = [lo for w in o.ways for _, _, lo in w[1][::8]]
    bounds = R.bbox or [min(lons), min(lats), max(lons), max(lats)]

    if R.networks: say("the city's own cycle networks"); networks.add(o, R.networks, a.cache, say)
    say('heights')
    H = Heights(bounds, os.path.join(a.cache, 'terrain'))
    if H.missing: say(f'  {H.missing} of {H.tiles} height tiles missing: hills there count as flat')

    say('the street network')
    G = graph.build(o, H); print(graph.summary(G), flush=True)
    say('costs')
    C = costs.Costs(G, o, T)
    km = lambda m: round(float(G['len'][m].sum()) / 2000)
    say(f"km: gravel {km(C.X['gravel'])}, canal paths {km(C.X['canal'])}, in parks {km(C.X['park'])}, unlit {km(C.X['dark'])}, signed routes {km(C.official)}, bus lanes {km(C.bus)}")
    say('search')
    P = places.rows(o, np.array(metres(float(np.mean(G['lat'])))))
    say(len(P), 'places', places.counts(P))

    for f in os.listdir(a.out):
        if f.startswith(('route-', 'places-')) and f.endswith('.bin'): os.remove(os.path.join(a.out, f))
    info = dict(route=pack.route(a.out, G, C, T, R.name), places=pack.places(a.out, P))
    with open(os.path.join(a.out, 'pack.json'), 'w') as f: json.dump(info, f)
    with open(os.path.join(a.out, 'docks.json'), 'w') as f: json.dump(sorted(set(o.docks)), f, separators=(',', ':'))
    with open(os.path.join(a.out, 'region.json'), 'w') as f: json.dump(dict(R.for_app(bounds), built=info['route']['stamp']), f, indent=1)
    say('done:', ', '.join(f"{k} {round(v['bytes'] / 1e6, 1)} MB" for k, v in info.items()))


if __name__ == '__main__':
    main()
