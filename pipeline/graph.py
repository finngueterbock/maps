"""The streets as arrays: one row per direction you can travel between two junctions (an "edge"), plus the points of each
street piece (a "shape") for drawing it. Heights come from terrain.py."""
import collections

import numpy as np

from osm import CLS, CI


def hav(la1, lo1, la2, lo2):
    la1, lo1, la2, lo2 = (np.radians(np.asarray(x, float)) for x in (la1, lo1, la2, lo2))
    a = np.sin((la2 - la1) / 2) ** 2 + np.cos(la1) * np.cos(la2) * np.sin((lo2 - lo1) / 2) ** 2
    return 6371008.8 * 2 * np.arcsin(np.sqrt(a))


def level(ways, hh, loc):
    """Bridges and tunnels don't follow the ground: their heights are smoothed between the solid ground at their ends."""
    solid = set(); nb = collections.defaultdict(list)
    for w in ways:
        r = [n for n, _, _ in w[1]]
        if w[-1]:
            for a, b in zip(r, r[1:]):
                d = 1 / max(1., float(hav(*loc[a], *loc[b]))); nb[a].append((b, d)); nb[b].append((a, d))
        else:
            solid.update(r)
    free = [n for n in nb if n not in solid and len(nb[n]) > 1]
    for _ in range(400):
        for n in free: hh[n] = sum(hh[b] * d for b, d in nb[n]) / sum(d for _, d in nb[n])


def build(osm, heights):
    ways = osm.ways; nt = osm.nodeflags; lcn = osm.cycle_route
    use = collections.Counter(); loc = {}
    for w in ways:
        for n, la, lo in w[1]: use[n] += 1; loc[n] = (la, lo)
        use[w[1][0][0]] += 1; use[w[1][-1][0]] += 1
    ids = list(loc); L = np.array([loc[n] for n in ids])
    hh = dict(zip(ids, (float(x) for x in heights(L[:, 0], L[:, 1]))))
    level(ways, hh, loc)
    node = {}; N = []; E = []; shp = []; names = {'': 0}
    def nd(n):
        if n not in node: node[n] = len(N); N.append((n, *loc[n], hh[n], nt.get(n, 0)))
        return node[n]
    for w in ways:
        wid, p, c, sf, mp, l, rr, bike, foot, dis, oneway, lit, seg, name, ref, ow, _ = w
        r = [n for n, _, _ in p]
        a = np.array([(la, lo) for _, la, lo in p]); d = hav(a[:-1, 0], a[:-1, 1], a[1:, 0], a[1:, 1]); i = 0
        nm = names.setdefault(name, len(names)); rf = names.setdefault(ref, len(names))
        for j in range(1, len(r)):
            if use[r[j]] > 1 or j == len(r) - 1:
                ln = float(d[i:j].sum()); h = [hh[x] for x in r[i:j + 1]]
                inner = r[i + 1:j]
                sg = sum(1 for x in inner if nt.get(x, 0) & 3); cx = sum(1 for x in inner if nt.get(x, 0) & 4); ba = max([nt.get(x, 0) & 24 for x in inner] or [0])
                up = dn = 0.
                # the height grid is 20-30 m apart, so climbing uses the ends and the middle only, not every wiggle
                k = [h[0]] + ([h[len(h) // 2]] if ln > 120 else []) + [h[-1]]
                for x, y in zip(k, k[1:]):
                    if np.isnan(x) or np.isnan(y): continue
                    up += max(0, y - x); dn += max(0, x - y)
                if c == CI['steps'] or ln < 1: up = dn = 0.
                u, v = nd(r[i]), nd(r[j]); s = len(shp); shp.append(a[i:j + 1].astype(np.float64))
                base = (wid, s, c, sf, mp, bike, foot, dis, lit, seg, wid in lcn, nm, rf, sg, cx, ba, ow)
                E.append((u, v, ln, up, dn, l, 0, *base))
                E.append((v, u, ln, dn, up, rr if not ow else (rr or l if not oneway else 0), 1 if not oneway else 2, *base)); i = j
    cols = 'u v len up down lane dir way shape cls surf mph bike foot dismount lit seg lcn name ref sig xing barrier oneway'.split()
    G = {k: np.array([e[i] for e in E], np.float32 if k in ('len', 'up', 'down') else np.int64 if k == 'way' else np.int32) for i, k in enumerate(cols)}
    G['nid'] = np.array([n[0] for n in N], np.int64); G['lat'] = np.array([n[1] for n in N]); G['lon'] = np.array([n[2] for n in N])
    G['h'] = np.array([n[3] for n in N], np.float32); G['nflag'] = np.array([n[4] for n in N], np.int32)
    G['sp'] = np.r_[0, np.cumsum([len(s) for s in shp])]; G['sxy'] = np.concatenate(shp); G['names'] = np.array(sorted(names, key=names.get))
    return G


def bearing(G):
    """Which way each edge leaves its first junction (out) and arrives at its last (in), in degrees."""
    a, b = G['sp'][G['shape']], G['sp'][G['shape'] + 1] - 1
    fwd = np.isclose(G['sxy'][a, 0], G['lat'][G['u']]) & np.isclose(G['sxy'][a, 1], G['lon'][G['u']])
    k = np.cos(np.radians(np.mean(G['lat'])))
    def br(p, q): return np.degrees(np.arctan2((q[:, 1] - p[:, 1]) * k, q[:, 0] - p[:, 0]))
    s = G['sxy']
    out = np.where(fwd, br(s[a], s[np.minimum(a + 1, b)]), br(s[b], s[np.maximum(b - 1, a)]))
    inn = np.where(fwd, br(s[np.maximum(b - 1, a)], s[b]), br(s[np.minimum(a + 1, b)], s[a]))
    return out, inn


def summary(G):
    km = lambda m: G['len'][m].sum() / 2000
    out = [f"junctions {len(G['nid'])}, directions {len(G['u'])}, km of street {km(np.ones(len(G['u']), bool)):.0f}"]
    for i, c in enumerate(CLS):
        k = G['cls'] == i
        if k.any(): out.append(f"  {c:14}{km(k):8.0f} km   with a lane or track {km(k & (G['lane'] > 1)):6.0f} km")
    return '\n'.join(out)
