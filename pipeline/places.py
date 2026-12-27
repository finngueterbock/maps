"""The search index: places, streets, addresses, postcodes and areas from OpenStreetMap, each with a short "where" (its
address or the area it's in) and a weight (stations and areas first, buildings last)."""
import collections
import re
import unicodedata

import numpy as np
from scipy.spatial import cKDTree


# letters that aren't an a to z with an accent on, as people type them without (the same list is in web/offline.js)
LETTERS = str.maketrans({'ß': 'ss', 'æ': 'ae', 'œ': 'oe', 'ø': 'o', 'ł': 'l', 'đ': 'd', 'ð': 'd', 'þ': 'th', 'ı': 'i'})


def norm(t):
    t = unicodedata.normalize('NFKD', t.lower().translate(LETTERS)); t = re.sub(r"[’'`.]", '', ''.join(c for c in t if not unicodedata.combining(c)))
    return re.sub(r'[^a-z0-9]+', ' ', t).strip()


def rows(osm, M):
    """[(name, where, kind, lat, lon, weight, normalised name)], one per place, nearest area as the "where"."""
    rows = list(osm.rows)
    # a street is one row per stretch of about a kilometre, so a long road can be found near you, not just at one end
    for n, ps in osm.streets.items():
        left = list(ps)
        while left:
            c = left[0]; near = [q for q in left if abs(q[0] - c[0]) < .009 and abs(q[1] - c[1]) < .014]
            left = [q for q in left if q not in near]; m = near[len(near) // 2]; rows.append((n, '', 'Street', m[0], m[1], 5))
    for pc, ps in osm.postcodes.items():
        if len(ps) >= 1:
            la, lo = np.median(np.array(ps), 0); rows.append((pc, '', 'Postcode', float(la), float(lo), 8 if len(ps) > 2 else 6))
    if not rows: return []
    xy = np.array([(r[3], r[4]) for r in rows]) * M
    hood = None
    if osm.hoods:
        H = cKDTree(np.array([(a, b) for _, a, b in osm.hoods]) * M); hood = H.query(xy)[1]
    out = []; seen = set()
    for k, r in enumerate(rows):
        h = osm.hoods[hood[k]][0] if hood is not None else ''
        where = ', '.join(dict.fromkeys(x for x in (r[1], h) if x and x != r[0]))
        key = (norm(r[0]), r[2] if r[2] in ('Address', 'Street') else '', round(r[3], 3), round(r[4], 3))
        if key in seen or not key[0]: continue
        seen.add(key); out.append((r[0].replace('\n', ' '), where, r[2], round(float(r[3]), 6), round(float(r[4]), 6), int(r[5]), norm(r[0])))
    return out


def counts(R):
    return dict(collections.Counter(r[2] if r[2] in ('Address', 'Street', 'Postcode', 'Station', 'Area') else 'Other' for r in R))
