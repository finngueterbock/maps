"""The packs the phone loads: one for routing, one for search. Each is one blob: 4 bytes (the header's length), a JSON
header, then typed arrays, each starting on an 8-byte boundary; the header lists them as [name, dtype, offset, count].
Stored gzipped, in pieces of up to 8 MB. web/offline.js reads them. Format details: docs/data-format.md."""
import datetime
import gzip
import os

import numpy as np

from osm import CLS
from places import norm

PIECE = 8 << 20
PATHS = {'cycleway': 'the cycle track', 'path': 'the path', 'footway': 'the path', 'pedestrian': 'the square', 'track': 'the track',
         'bridleway': 'the path', 'steps': 'the steps', 'service': 'the lane', 'living_street': 'the street'}
BANDS = ((6, 10), (10, 16), (16, 20), (20, 24), (0, 6))     # morning, day, rush hour, evening, night (the phone's own time)


def f16(x):
    return np.where(np.asarray(x) >= 1e15, np.inf, np.minimum(np.asarray(x, float), 65000)).astype('<f2')


def blob(head, arrays):
    out = []; off = 0; meta = []
    for name, a in arrays:
        a = np.ascontiguousarray(a); meta.append([name, a.dtype.str, off, int(a.size)]); out.append(a.tobytes()); pad = (-len(out[-1])) % 8
        out.append(b'\0' * pad); off += len(out[-2]) + pad
    import json
    h = json.dumps(dict(head, arrays=meta), separators=(',', ':')).encode(); h += b' ' * ((-len(h) - 4) % 8)
    return len(h).to_bytes(4, 'little') + h + b''.join(out)


def write(out, kind, raw):
    z = gzip.compress(raw, 6); os.makedirs(out, exist_ok=True); files = []
    for k in range(0, len(z), PIECE):
        f = f'{kind}-{k // PIECE}.bin'
        with open(os.path.join(out, f), 'wb') as o: o.write(z[k:k + PIECE])
        files.append(f)
    return dict(files=files, bytes=len(z))


def stamp(): return datetime.datetime.now(datetime.timezone.utc).strftime('%Y%m%d-%H%M')


def nearby(lat, lon):
    """The junctions in an order that keeps neighbours together (a Z-order curve), so the phone's searches stay in its cache."""
    def spread(x):
        x = np.minimum(x, 65535).astype(np.uint64)
        for s, m in ((8, 0x00ff00ff), (4, 0x0f0f0f0f), (2, 0x33333333), (1, 0x55555555)): x = (x | (x << np.uint64(s))) & np.uint64(m)
        return x
    y = (lat - lat.min()) * 111195; x = (lon - lon.min()) * 111195 * np.cos(np.radians(lat.mean())); cell = max(4.5, y.max() / 65535, x.max() / 65535)
    return np.argsort(spread(y / cell) | (spread(x / cell) << np.uint64(1)), kind='stable')


def route(out, G, C, T, region=''):
    E = len(G['u']); N = len(G['nid']); S = int(G['shape'].max()) + 1
    no = nearby(G['lat'], G['lon']); new = np.empty(N, np.int64); new[no] = np.arange(N); U = new[G['u']]
    o = np.argsort(U, kind='stable'); ptr = np.searchsorted(U[o], np.arange(N + 1)).astype('<i4')
    X = C.X; kind = C.kind().astype(np.uint8)
    # bit 7 would mark streets you haven't been down: nothing is known about that here, so it's left clear
    bits = (kind.astype(np.int64) | (X['park'] << 3) | (X['dark'] << 4) | (X['gravel'] << 5) | (X['canal'] << 6)).astype(np.uint8)
    deg = lambda b: (np.round((np.asarray(b) % 360) / 360 * 256) % 256).astype(np.uint8)
    from graph import bearing
    bo, bi = bearing(G)
    # each street piece once: which end its points start from, its length, name and kind of road, and its points
    _, rep = np.unique(G['shape'], return_index=True); sp = G['sp'].astype(np.int64); first = G['sxy'][sp[:-1]]
    u, v = G['u'][rep], G['v'][rep]; at_u = np.abs(first[:, 0] - G['lat'][u]) + np.abs(first[:, 1] - G['lon'][u]) < 1e-9; snode = np.where(at_u, u, v)
    q = np.round(G['sxy'] * 1e6).astype(np.int64); prev = np.empty_like(q); prev[1:] = q[:-1]
    prev[sp[:-1]] = np.c_[np.round(G['lat'][snode] * 1e6), np.round(G['lon'][snode] * 1e6)].astype(np.int64); d = q - prev
    if np.abs(d).max() >= 32767: raise SystemExit(f'a street point is too far from the one before: {np.abs(d).max()}')
    h = G['h'].astype(float); h = np.where(np.isnan(h), -32768, np.round(h * 10)).astype('<i2')
    head = dict(kind='route', stamp=stamp(), region=region, nodes=N, edges=E, shapes=S, lat0=float(np.mean(G['lat'])), lon0=float(np.mean(G['lon'])),
                routeTurn=[float(x) for x in C.routeTurn], timeTurn=[float(x) for x in C.timeTurn], start=float(T['start_s']),
                ebike=[float(T['ebike']['time_factor']), float(T['ebike']['climb_s_per_m'])], bands=BANDS,
                tod=[float(T['time_of_day'][k]) for k in ('morning', 'day', 'rush_hour', 'evening', 'night')],
                names=[str(x) for x in G['names']], cls=list(CLS), paths=PATHS)
    arrays = [('lat', np.round(G['lat'][no] * 1e6).astype('<i4')), ('lon', np.round(G['lon'][no] * 1e6).astype('<i4')), ('h', h[no]), ('flag', C.flags[no]), ('ptr', ptr),
              ('v', new[G['v'][o]].astype('<i4')), ('shape', G['shape'][o].astype('<i4')),
              ('day', f16(C.day[o])), ('dark', f16(C.dark[o])), ('walkDay', f16(C.walkDay[o])), ('walkDark', f16(C.walkDark[o])),
              ('fast', f16(C.fast[o])), ('t', f16(C.t[o])), ('wt', f16(C.wt[o])), ('up', np.clip(np.round(G['up'][o] * 100), 0, 65535).astype('<u2')),
              ('bo', deg(bo[o])), ('bi', deg(bi[o])), ('bits', bits[o]),
              ('snode', new[snode].astype('<i4')), ('len', G['len'][rep].astype('<f4')), ('name', G['name'][rep].astype('<u4')), ('cls', G['cls'][rep].astype(np.uint8)),
              ('sp', sp.astype('<i4')), ('pts', d.astype('<i2').ravel())]
    return dict(write(out, 'route', blob(head, arrays)), stamp=head['stamp'])


def places(out, R):
    kinds = sorted({r[2] for r in R}); ki = {k: i for i, k in enumerate(kinds)}
    details = sorted({r[1] for r in R}); di = {d: i for i, d in enumerate(details)}
    enc = lambda xs: np.frombuffer('\n'.join(xs).encode(), np.uint8)
    head = dict(kind='places', stamp=stamp(), rows=len(R), kinds=kinds, details=details, detailsN=[norm(d) for d in details])
    arrays = [('name', enc([r[0] for r in R])), ('n', enc([r[6] for r in R])), ('kind', np.array([ki[r[2]] for r in R], '<u2')),
              ('detail', np.array([di[r[1]] for r in R], '<u4')), ('lat', np.round(np.array([r[3] for r in R]) * 1e6).astype('<i4')),
              ('lon', np.round(np.array([r[4] for r in R]) * 1e6).astype('<i4')), ('w', np.array([r[5] for r in R], np.int8))]
    return dict(write(out, 'places', blob(head, arrays)), stamp=head['stamp'])
