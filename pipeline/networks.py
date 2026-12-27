"""Cycle networks a city publishes itself, matched to the streets from OpenStreetMap: a second opinion on where the lanes and
signed routes are, for the ones OpenStreetMap doesn't have yet. Listed under "networks" in a city's file in regions/ (see
docs/regions.md). A list that can't be fetched or read is left out with a warning, and the city is built without it."""
import io
import json
import os
import re
import time
import urllib.request
import zipfile
from xml.etree import ElementTree

import numpy as np
from scipy.spatial import cKDTree

GRADES = ('signed', 'lane', 'track', 'best')     # a signed route; a painted lane; a separated one; a route to prefer (official_routes)
STEP, REACH, TURN, COVER = 10., 15., .45, .6     # metres between points, how far off a line may be, radians, how much of a street must be on it
LANE, TRACK = 2, 3                               # as in osm.lanes


def fetch(url, cache):
    """The file at url, or the copy from the last day."""
    p = os.path.join(cache, 'network-' + re.sub(r'[^A-Za-z0-9]+', '-', url)[-120:])
    if not (os.path.exists(p) and time.time() - os.path.getmtime(p) < 86400):
        with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'maps-pipeline'}), timeout=180) as r: b = r.read()
        with open(p + '.part', 'wb') as f: f.write(b)
        os.replace(p + '.part', p)
    with open(p, 'rb') as f: return f.read()


def _kml(b):
    tag = lambda e: e.tag.rsplit('}', 1)[-1]
    for m in (e for e in ElementTree.fromstring(b).iter() if tag(e) == 'Placemark'):
        props = {}
        for e in m.iter():
            if tag(e) == 'SimpleData': props[e.get('name')] = (e.text or '').strip()
            elif tag(e) == 'Data': props[e.get('name')] = ''.join(x.text or '' for x in e if tag(x) == 'value').strip()
        for line in (e for e in m.iter() if tag(e) == 'LineString'):
            for c in (e for e in line if tag(e) == 'coordinates'): yield props, [tuple(float(x) for x in p.split(',')[:2]) for p in (c.text or '').split()]


def _geojson(b):
    for x in json.loads(b)['features']:
        g = x.get('geometry') or {}; c = g.get('coordinates') or []
        for line in c if g.get('type') == 'MultiLineString' else [c] if g.get('type') == 'LineString' else []: yield x.get('properties') or {}, [tuple(p[:2]) for p in line]


def lines(b):
    """(properties, [(lon, lat), ...]) for each line in a GeoJSON or KML file, or a zip with one in it."""
    if b[:2] == b'PK':
        z = zipfile.ZipFile(io.BytesIO(b)); n = next((n for e in ('.kml', '.geojson', '.json') for n in sorted(z.namelist()) if n.lower().endswith(e)), None)
        if not n: raise ValueError('no KML or GeoJSON in the zip')
        b = z.read(n)
    return _kml(b) if b.lstrip(b'\xef\xbb\xbf \r\n\t')[:1] == b'<' else _geojson(b)


def grade(net, props):
    """What a line counts as: "as" is a grade, or a grade for each value of "field" (lines with any other value are left out)."""
    a = net.get('as', 'signed'); g = a if isinstance(a, str) else a.get(str(props.get(net['field'])))
    if g is not None and g not in GRADES: raise ValueError(f'"{g}" is not one of {", ".join(GRADES)}')
    return g


def points(line, M):
    """x, y and direction (0 to pi) every STEP metres along [(lon, lat), ...]."""
    p = np.array(line, float) * M; v = np.diff(p, axis=0); d = np.hypot(v[:, 0], v[:, 1]); v = v[d > 0]; p = p[:-1][d > 0]; d = d[d > 0]
    if not len(d): return np.zeros((0, 3))
    s = np.r_[0, d.cumsum()]; n = max(1, round(s[-1] / STEP)); t = (np.arange(n) + .5) * s[-1] / n; i = np.clip(np.searchsorted(s, t, 'right') - 1, 0, len(d) - 1)
    return np.c_[p[i] + v[i] * ((t - s[i]) / d[i])[:, None], np.arctan2(v[i, 1], v[i, 0]) % np.pi]


def match(ways, found, M):
    """{index of a way: grade}, for ways you can ride with most of their length on a line. Each point of a line goes to the one nearest
    street running the same way, so a road doesn't count for the cycle track beside it. found: [(grade, [(lon, lat), ...])]."""
    on = [i for i, w in enumerate(ways) if w[7]]     # 7: bikes allowed
    P = [points([(lo, la) for _, la, lo in ways[i][1]], M) for i in on]; n = np.array([len(p) for p in P])
    if not n.sum(): return {}
    A = np.vstack(P); own = np.repeat(np.arange(len(on)), n); T = cKDTree(A[:, :2]); hit = {}
    for g in GRADES:
        L = [points(l, M) for k, l in found if k == g and len(l) > 1]; L = np.vstack(L) if L else np.zeros((0, 3))
        if not len(L): continue
        far, at = T.query(L[:, :2], k=8, distance_upper_bound=REACH); ok = at < len(A); turn = np.abs(A[np.where(ok, at, 0), 2] - L[:, 2:3])
        ok &= np.minimum(turn, np.pi - turn) < TURN; some = ok.any(1); at = at[some, ok[some].argmax(1)]
        seen = np.bincount(own[np.unique(at)], minlength=len(on))     # points of each street with a line on them
        for k in np.flatnonzero(seen >= np.maximum(1, COVER * n)): hit.setdefault(on[k], set()).add(g)
    return hit


def add(osm, nets, cache, say=print):
    """Puts the city's own networks on what was read from OpenStreetMap. Only ever adds: a lane that's there already stays."""
    if not osm.ways: return
    M = np.array([111195 * np.cos(np.radians(osm.ways[0][1][0][1])), 111195.])
    for net in nets:
        try:
            found = [(g, l) for g, l in ((grade(net, p), l) for p, l in lines(fetch(net['url'], cache))) if g]
            if not found: raise ValueError('no lines in it that count')
            got = match(osm.ways, found, M)
        except Exception as e:
            say(f"::warning title=Cycle network left out::{net['name']}: {type(e).__name__} {e}"); continue
        routes = lanes = 0
        for i, gs in got.items():
            w = osm.ways[i]; routes += w[0] not in osm.cycle_route; osm.cycle_route.add(w[0])
            if 'best' in gs: osm.official.add(w[0])
            put = TRACK if 'track' in gs else LANE if 'lane' in gs else 0
            if put and w[2] and max(w[5], w[6]) < LANE:     # 2: its kind (0 is a cycleway already); 5, 6: its lanes each way
                lanes += 1; osm.ways[i] = w[:5] + (put, w[6] if w[10] else put) + w[7:]     # 10: one way, for bikes too
        say(f"  {net['name']}: {len(found)} lines, on {len(got)} ways ({routes} not on a signed route before, {lanes} with no lane before)")
