"""What each street costs, in seconds that "feel like" seconds: the time it takes, plus a share more for streets you'd
rather not ride (busy, no lane, gravel, canal paths, unlit after dark). The numbers come from taste.json.

The phone plans with these costs: costs.py works out one number per edge for each case (riding by day and after
dark, walking, the plain fastest way) and pack.py stores them. See docs/routing.md for what each dial does."""
import numpy as np
import shapely
from scipy.sparse import coo_matrix
from scipy.sparse.csgraph import connected_components
from scipy.spatial import cKDTree

from osm import CLS, CI

GROUP = {'cycleway': 'cycle path', 'path': 'path', 'track': 'path', 'bridleway': 'path', 'footway': 'foot', 'pedestrian': 'foot', 'steps': 'steps',
         'living_street': 'quiet', 'service': 'service', 'residential': 'quiet', 'unclassified': 'quiet', 'tertiary': 'tertiary', 'secondary': 'main',
         'primary': 'main', 'trunk': 'main', 'busway': 'main'}
SPEEDS = ['cycle path', 'path', 'foot', 'steps', 'service', 'quiet', 'tertiary', 'main', 'main with lane']
WALK = 1.35        # walking pace, metres a second
INF = 1e18


def isin(G, *names): return np.isin(G['cls'], [CI[n] for n in names])


def scale(G):
    lat = float(np.mean(G['lat'])); return np.array([111195., 111195. * np.cos(np.radians(lat))])


def junctions(G):
    """Signals grouped into real junctions (every signal within 32 m of another), each with one wait, charged once as you
    go into it. A junction also covers the corners within 18 m. Returns (junction of each node, junction of each shape, full junction or crossing)."""
    M = scale(G)
    n = np.flatnonzero(G['nflag'] & 3); shp = np.unique(G['shape'][G['sig'] > 0]); mid = G['sxy'][(G['sp'][shp] + G['sp'][shp + 1]) // 2]
    xy = np.r_[np.c_[G['lat'][n], G['lon'][n]], mid] * M
    if not len(xy): return np.full(len(G['nid']), -1), np.full(G['shape'].max() + 1, -1), np.zeros(0, bool)
    T = cKDTree(xy); p = T.query_pairs(32, output_type='ndarray'); k = len(xy)
    c = connected_components(coo_matrix((np.ones(len(p)), (p[:, 0], p[:, 1])), shape=(k, k)), directed=False)[1]
    full = np.r_[(G['nflag'][n] & 1) > 0, np.zeros(len(shp), bool)]; big = np.zeros(c.max() + 1, bool); np.logical_or.at(big, c, full)
    d, i = T.query(np.c_[G['lat'], G['lon']] * M, distance_upper_bound=18); node = np.where(np.isfinite(d), c[np.minimum(i, k - 1)], -1)
    ms = np.full(G['shape'].max() + 1, -1); ms[shp] = c[len(n):]
    return node, ms, big


def edge_waits(G, J, w):
    """Seconds added to each edge for the lights it runs into."""
    node, ms, _ = J
    if not len(w): return np.zeros(len(G['u']))
    a, b, m = node[G['u']], node[G['v']], ms[G['shape']]
    x = np.where((b >= 0) & (b != a), w[np.maximum(b, 0)], 0.)
    return x + np.where((m >= 0) & (m != a) & (m != b), w[np.maximum(m, 0)], 0.)


def extras(G, osm):
    """Per edge: gravel, canal path, after dark unlit, through a park. Lighting not recorded: roads are lit, paths aren't."""
    M = scale(G)
    w = [osm.wtag.get(int(x), (False, False, 1)) for x in G['way']]
    gravel, tow, lit = (np.array(v) for v in zip(*w))
    mid = G['sxy'][(G['sp'][G['shape']] + G['sp'][G['shape'] + 1]) // 2]
    offroad = isin(G, 'cycleway', 'path', 'footway', 'track', 'bridleway', 'pedestrian', 'service')
    near = np.zeros(len(mid), bool)
    if osm.canals:
        lines = [shapely.transform(l, lambda c: c * M[::-1]) for l in osm.canals]
        q, _ = shapely.STRtree(lines).query(shapely.points(mid[:, 1] * M[1], mid[:, 0] * M[0]), predicate='dwithin', distance=14); near[q] = True
    tow = (tow & offroad) | (near & offroad & (G['cls'] != CI['service']) & (G['len'] > 25))
    park = np.zeros(len(mid), bool)
    if osm.parks:
        q, _ = shapely.STRtree(osm.parks).query(shapely.points(mid[:, 1], mid[:, 0]), predicate='within'); park[q] = True
    dark = np.where(lit == 0, True, np.where(lit == 2, False, offroad & (G['cls'] != CI['service'])))
    return dict(gravel=gravel.astype(bool), canal=tow.astype(bool), park=park, dark=dark.astype(bool))


class Costs:
    def __init__(s, G, osm, T):
        s.G = G; s.T = T; L = G['len']
        s.X = X = extras(G, osm)
        s.flow = np.array([float(T['traffic_per_day'].get(c, 300)) for c in CLS])[G['cls']]
        s.bus = np.isin(G['way'], list(osm.bus))
        s.official = np.isin(G['way'], list(osm.official)) & (G['bike'] == 1) & (G['cls'] != CI['service'])
        rb = np.isin(G['way'], list(osm.round))
        # one-way streets quiet enough to ride the wrong way along (when the setting allows): not main roads, not roundabouts
        s.contra = (G['dir'] == 2) & (G['bike'] == 1) & isin(G, 'residential', 'unclassified', 'living_street', 'service', 'tertiary') & (s.flow < 5000) & (G['mph'] <= 30) & ~rb
        s.J = junctions(G)
        W = T['light_wait_s']; s.waits = np.where(s.J[2], W['junction'], W['crossing']) + W['extra']
        s.t, s.ok, s.ride = s.time(s.contra)
        _, _, s.strict = s.time(None)
        tu = T['turn_s']; near, far = [tu['left'], 1.], [tu['right'], 1.2]     # taste.json is for driving on the left: turning right crosses the traffic
        if T.get('drives_on') == 'right': near, far = far, near
        s.timeTurn = np.array([near[0], far[0], 25.])
        d = T['dials']; s.routeTurn = s.timeTurn + np.array([d['turn'] * near[1], d['turn'] * far[1], 0])
        s.day, s.dark = s.bike(d, d['off'])
        zero = {k: 0. for k in d}; zero['lane'] = zero['bus'] = 1.
        s.fast, _ = s.bike(zero, 0.)
        big = isin(G, 'primary', 'trunk', 'secondary'); foot = G['foot'] == 1
        s.wt = (L / WALK + G['up'] * 2 + edge_waits(G, s.J, np.where(s.J[2], 12., 6.))).astype(float)
        base = np.where(foot, s.wt * np.where(big, 1.15, 1.) * np.where(G['cls'] == CI['steps'], 1.2, 1), INF)
        s.walkDay, s.walkDark = base, base + L * .35 * (X['park'] & X['dark']) + L * .1 * X['dark']
        s.flags = s.snap(foot)

    def time(s, also):
        """Seconds to ride each edge (or wheel the bike along it where you can't ride), from the speeds in taste.json."""
        G, T = s.G, s.T
        sp = np.array([3.6 / max(1., float(T['speeds_kmh'][k])) for k in SPEEDS]); sp = np.clip(sp, 3.6 / 25, 3.6 / 12); sp[SPEEDS.index('steps')] = 3.6 / 2.5
        gi = np.array([SPEEDS.index(GROUP[c]) for c in CLS])[G['cls']]; gi = np.where((gi == SPEEDS.index('main')) & (G['lane'] > 1), SPEEDS.index('main with lane'), gi)
        t = G['len'] * sp[gi] + G['up'] * max(float(T['climb_s_per_m']), 2) + np.where(G['surf'] > 1, G['len'] * .06, np.where(G['surf'] == 1, G['len'] * .02, 0))
        ride = (G['bike'] == 1) & (G['dir'] != 2)
        if also is not None: ride = ride | also
        walk = ~ride & ((G['foot'] == 1) | (G['dismount'] == 1) | (G['dir'] == 2)); t = np.where(ride, t, G['len'] * .85 + 8); ok = ride | walk
        f = G['nflag'][G['v']]
        t = t + edge_waits(G, s.J, s.waits) + G['xing'] * .9 + np.where(G['barrier'] & 16, 20, 0) + np.where(G['barrier'] & 8, 4, 0) + np.where(f & 16, 20, 0) + np.where(f & 8, 4, 0)
        if also is not None: t = np.where(also, t * 1.1 + 3, t)
        return t.astype(np.float32), ok, ride

    def prefs(s, dark):
        """Extra seconds a street feels like, beyond the ride itself."""
        L = s.G['len']; X = s.X; p = s.T['dislikes']
        x = s.G['up'] * p['climb_s_per_m'] + L * p['gravel'] * X['gravel'] + L * p['canal'] * X['canal']
        if dark: x = x + L * p['unlit_after_dark'] * X['dark'] + L * p['unlit_park_after_dark'] * (X['park'] & X['dark'])
        return x

    def bike(s, d, official):
        """Costs by day and after dark: each street's time times one plus how much it puts you off."""
        G = s.G; Ln = G['lane']; c = G['cls']; z = np.zeros(len(c))
        m = isin(G, 'primary', 'trunk', 'secondary'); f = np.clip(np.maximum(s.flow, 1) / 15000, .2, 3) ** .5
        z[m] = d['main'] * f[m]; z[m & s.bus] *= d['bus']; z[m & (Ln == 2)] *= d['lane']; z[m & (Ln == 3)] = d['track'] * d['main']
        t = isin(G, 'tertiary'); z[t] = d['minor'] * np.clip(np.maximum(s.flow[t], 1) / 6000, .2, 3) ** .5; z[t & (Ln > 1)] *= .5
        z[isin(G, 'residential', 'unclassified', 'living_street')] = d['quiet']; z[isin(G, 'service')] = d['quiet'] + .15; z[isin(G, 'footway', 'pedestrian', 'path')] = .15
        z = np.where(G['lcn'] == 1, z - d['lcn'], z); z = z + .5 * (G['surf'] > 1); z = np.where(s.ride, z, 1.); z = np.maximum(z, -.45)
        cut = np.where(s.official & s.ride, official, 0)
        out = []
        for dark in (False, True):
            C = np.where(s.ok, s.t * (1 + z), INF) + s.prefs(dark)
            out.append(np.where(s.ok, np.maximum(C - s.t * cut, s.t * .3), INF))
        return out

    def kind(s):
        """0 bike lane, track or signed route, 1 quiet street, 2 busy road, 3 path or footway, 4 wheel the bike, 5 against a one-way."""
        G = s.G; off = isin(G, 'path', 'footway', 'pedestrian', 'track', 'bridleway', 'steps')
        k = np.where(s.flow > 7000, 2, 1); k = np.where(off, 3, k)
        return np.where(~s.ride, 4, np.where((G['dir'] == 2) & (G['len'] > 0), 5, np.where((G['lane'] > 1) | (G['cls'] == 0) | s.official, 0, k)))

    def snap(s, foot):
        """Junctions a trip may start or end at: the biggest connected network for riding (1) and for walking (2), so a
        start on an island (a private estate, a path cut off by the edge of the map) snaps to somewhere you can leave."""
        G = s.G; n = len(G['nid']); flag = np.zeros(n, np.uint8)
        for bit, ok in ((1, s.strict), (2, foot)):
            c = connected_components(coo_matrix((np.ones(ok.sum()), (G['u'][ok], G['v'][ok])), shape=(n, n)), connection='strong')[1]
            flag[c == np.bincount(c).argmax()] |= bit
        return flag
