"""One read through the OpenStreetMap extract, keeping everything the later steps need: the streets and paths, what's
on them (signals, crossings, barriers), signed cycle routes, bus lanes, canals, parks, places to search for and bike
share docks. Nothing here is specific to one city."""
import collections
import re

import numpy as np
import osmium

# kinds of way, in the order the packs number them (the app relies on this order)
CLS = ['cycleway', 'path', 'footway', 'pedestrian', 'steps', 'living_street', 'service', 'residential', 'unclassified',
       'tertiary', 'secondary', 'primary', 'trunk', 'track', 'bridleway', 'busway']
CI = {c: i for i, c in enumerate(CLS)}
GOOD = {'asphalt', 'paved', 'concrete', 'paving_stones', 'concrete:plates', 'chipseal', 'metal', 'wood', 'rubber', 'concrete:lanes'}
MID = {'compacted', 'fine_gravel', 'sett', 'bricks', 'brick', 'unhewn_cobblestone', 'cobblestone', 'paving_stones:30', 'grass_paver'}
GRAVEL = {'gravel', 'fine_gravel', 'compacted', 'pebblestone', 'dirt', 'ground', 'earth', 'mud', 'sand', 'grass', 'unpaved',
          'woodchips', 'grass_paver', 'dirt/sand'}
PARK = (('leisure', ('park', 'common', 'nature_reserve', 'garden', 'recreation_ground')), ('natural', ('heath', 'wood')),
        ('landuse', ('forest', 'recreation_ground', 'cemetery')))

# what goes in search, and how much it counts for: (tag, values or None for any, weight, label or None for the value)
KIND = [('railway', ('station', 'halt', 'tram_stop'), 9, 'Station'), ('public_transport', ('station',), 9, 'Station'),
        ('tourism', None, 6, None),
        ('leisure', ('park', 'sports_centre', 'stadium', 'common', 'nature_reserve', 'fitness_centre', 'swimming_pool', 'track', 'garden'), 6, None),
        ('amenity', None, 5, None), ('shop', None, 4, None), ('office', None, 3, None), ('historic', None, 3, None), ('craft', None, 3, None),
        ('natural', ('peak', 'beach', 'bay', 'wood', 'heath'), 5, None), ('building', None, 2, 'Building'),
        ('place', ('city', 'borough', 'suburb', 'neighbourhood', 'quarter', 'town', 'village', 'hamlet', 'locality', 'square'), 8, 'Area')]
SKIP = {'bench', 'waste_basket', 'parking', 'parking_space', 'bicycle_parking', 'post_box', 'telephone', 'recycling', 'vending_machine',
        'parking_entrance', 'information', 'artwork', 'motorcycle_parking', 'grit_bin', 'charging_station', 'waste_disposal', 'drinking_water'}
HOODS = ('suburb', 'neighbourhood', 'quarter', 'town', 'village', 'borough', 'city')


def kind(t):
    h = t.get('highway', '')
    h = h[:-5] if h.endswith('_link') else h
    return h if h in CI else ('busway' if h == 'bus_guideway' else None)


def surface(t, c):
    s = t.get('surface'); q = t.get('smoothness')
    if q in ('bad', 'very_bad', 'horrible', 'very_horrible', 'impassable'): return 2
    if s in GOOD or (s is None and c not in ('track', 'bridleway', 'path')): return 0
    if s in MID or (s is None and c == 'path'): return 1
    return 2 if s or c in ('track', 'bridleway') else 1


def lanes(t, side):
    """Cycle provision on one side: 0 none, 1 with buses or shared, 2 painted lane, 3 separated track."""
    best = 0
    for k in ('cycleway', 'cycleway:both', 'cycleway:' + side):
        v = t.get(k)
        if not v: continue
        sep = t.get(k + ':separation') or t.get(k + ':lane')
        x = {'track': 3, 'lane': 2, 'share_busway': 1, 'shared_lane': 1, 'opposite_lane': 2, 'opposite_track': 3}.get(v, 0)
        if v == 'lane' and sep and any(w in sep for w in ('kerb', 'flex', 'bollard', 'planter', 'separation')): x = 3
        best = max(best, x)
    return best


def maxspeed(v):
    """In mph, as the costs were first tuned in mph (km/h limits are converted)."""
    m = re.match(r'(\d+)\s*(mph)?', v or '')
    return (int(m[1]) if m[2] else round(int(m[1]) / 1.609)) if m else 0


def node_flags(t):
    f = 0
    if t.get('highway') == 'traffic_signals': f |= 1
    if t.get('highway') == 'crossing' or 'crossing' in t:
        f |= 2 if t.get('crossing') == 'traffic_signals' or t.get('crossing:signals') == 'yes' else 4
    b = t.get('barrier')
    if b:
        f |= 16 if b in ('gate', 'kissing_gate', 'stile', 'lift_gate', 'swing_gate') and t.get('bicycle') not in ('yes', 'designated') \
            else 8 if b in ('cycle_barrier', 'bollard', 'block') else 0
    return f


def is_bus(t):
    for k, v in t.items():
        if (k.startswith('busway') and v in ('lane', 'yes', 'opposite_lane')) or (k.startswith(('lanes:bus', 'lanes:psv')) and v not in ('0', 'no')) \
                or (k.startswith(('bus:lanes', 'psv:lanes')) and ('designated' in v or 'yes' in v)) or (k.startswith('cycleway') and v == 'share_busway'):
            return True
    return False


# a route that's only planned, or gone, isn't one to send anyone along
NOT_YET = re.compile(r'\b(proposed|under (construction|development)|disused|removed)\b', re.I)


def is_route(t):
    if t.get('type') != 'route' or t.get('route') != 'bicycle' or t.get('state') in ('proposed', 'disused', 'abandoned', 'removed', 'construction'): return False
    return not any(NOT_YET.search(t.get(k) or '') for k in ('name', 'ref'))


def centre(pts):
    p = pts[:-1] if len(pts) > 3 and pts[0] == pts[-1] else pts
    return tuple(np.mean(p, 0))


class Read:
    """Everything kept from the extract. ways: (id, node ids, [(lat, lon)], what the way is like...)."""

    def __init__(self, pbf, official='', drives_on='left'):
        self.drives_on = drives_on; self.made = 0     # the number of the last point put in (they count down from 0)
        import shapely
        self.ways = []; self.nodeflags = {}; self.cycle_route = set(); self.official = set(); self.bus = set(); self.round = set()
        self.wtag = {}; self.canals = []; self.parks = []; self.rows = []; self.streets = collections.defaultdict(list); self.hoods = []
        self.postcodes = collections.defaultdict(list); self.docks = []
        off = re.compile(official) if official else None
        wkb = osmium.geom.WKBFactory()
        for o in osmium.FileProcessor(pbf).with_locations().with_areas():
            if o.is_node():
                if not len(o.tags): continue
                t = dict(o.tags)
                f = node_flags(t)
                if f: self.nodeflags[o.id] = f
                if o.location.valid(): self.place(t, o.location.lat, o.location.lon)
            elif o.is_way():
                t = dict(o.tags)
                if not t: continue
                if t.get('highway'): self.highway(o, t)
                if t.get('waterway') == 'canal':
                    p = [(n.lat, n.lon) for n in o.nodes if n.location.valid()]
                    if len(p) > 1: self.canals.append(shapely.LineString([(b, a) for a, b in p]))
                if t.get('name') or t.get('addr:housenumber') or t.get('amenity') == 'bicycle_rental':
                    p = [(n.location.lat, n.location.lon) for n in o.nodes if n.location.valid()]
                    if p:
                        la, lo = p[len(p) // 2] if t.get('highway') else centre(p)
                        if t.get('highway') and t.get('name'): self.streets[t['name']].append((la, lo))
                        else: self.place(t, la, lo)
            elif o.is_area():
                t = o.tags
                if any(t.get(k) in v for k, v in PARK):
                    try: self.parks.append(shapely.from_wkb(wkb.create_multipolygon(o)))
                    except Exception: pass
                if not o.from_way() and t.get('name') and not t.get('highway'):
                    p = [(n.lat, n.lon) for ring in o.outer_rings() for n in ring if n.location.valid()]
                    if p: self.place(dict(t), *np.mean(p, 0))
            elif o.is_relation():
                t = o.tags
                if is_route(t):
                    ids = [m.ref for m in o.members if m.type == 'w']
                    self.cycle_route.update(ids)
                    text = ' '.join(t.get(k) or '' for k in ('ref', 'name', 'network', 'cycle_network', 'network:name'))
                    if off and (off.search(t.get('ref') or '') or off.search(text)): self.official.update(ids)

    def highway(self, o, t):
        p = [(n.ref, n.lat, n.lon) for n in o.nodes if n.location.valid()]
        if t.get('junction') in ('roundabout', 'circular'): self.round.add(o.id)
        if is_bus(t): self.bus.add(o.id)
        self.wtag[o.id] = (t.get('surface') in GRAVEL,
                           t.get('towpath') == 'yes' or 'towpath' in (t.get('name') or '').lower() or 'canal' in (t.get('name') or '').lower(),
                           {'no': 0, 'yes': 2, '24/7': 2, 'automatic': 2}.get(t.get('lit'), 1))
        c = kind(t)
        if not c or t.get('area') == 'yes' or len(p) < 2: return
        acc = t.get('access'); bi = t.get('bicycle'); ft = t.get('foot'); no = ('no', 'private', 'emergency')
        bike = (bi in ('yes', 'designated', 'permissive', 'destination')) or (bi not in ('no', 'private', 'dismount', 'use_sidepath') and acc not in no
                and c not in ('footway', 'steps', 'pedestrian', 'busway') and not (c == 'path' and bi is None and ft == 'designated'))
        foot = (ft in ('yes', 'designated', 'permissive', 'destination')) or (ft not in no and acc not in no and not (c in ('trunk', 'busway') and ft is None and t.get('motorroad') == 'yes'))
        if t.get('highway') in ('motorway', 'motorway_link') or not (bike or foot): return
        dis = bi == 'dismount' or (not bike and c in ('footway', 'pedestrian') and bi != 'no')
        ow = t.get('oneway') in ('yes', '1', 'true') or t.get('junction') == 'roundabout'; rev = t.get('oneway') == '-1'
        obi = t.get('oneway:bicycle')
        contra = obi == 'no' or any(str(t.get(k, '')).startswith('opposite') for k in ('cycleway', 'cycleway:left', 'cycleway:right'))
        if obi == 'yes': ow, contra = True, False
        if rev: p = p[::-1]; ow = True
        p = self.filled(p)
        L, R = lanes(t, 'left'), lanes(t, 'right')     # the lane going the way's own way, and the one coming back: here for driving on the left
        if self.drives_on == 'right': L, R = max(L, R) if ow and not contra else R, L     # on a one-way street both sides go the same way
        self.ways.append((o.id, p, CI[c], surface(t, c), maxspeed(t.get('maxspeed')), L, R if not ow or contra else 0, bike, foot, dis,
                          ow and not contra, t.get('lit') != 'no', t.get('segregated') == 'yes', t.get('name') or t.get('ref') or '', t.get('ref') or '', ow,
                          t.get('bridge', 'no') != 'no' or t.get('tunnel', 'no') != 'no'))

    def filled(self, p):
        """With points put in along any very long straight, as the pack only has room for about 2 km between one and the next."""
        out = p[:1]
        for (n0, a, b), (n, c, d) in zip(p, p[1:]):
            k = int(max(abs(c - a), abs(d - b)) / .02) + 1
            for i in range(1, k): self.made -= 1; out.append((self.made, a + (c - a) * i / k, b + (d - b) * i / k))
            out.append((n, c, d))
        return out

    def place(self, t, la, lo):
        if t.get('amenity') == 'bicycle_rental': self.docks.append((round(float(lo), 6), round(float(la), 6)))
        pc = t.get('addr:postcode') or (t.get('postal_code') if t.get('boundary') == 'postal_code' else None)
        if pc and len(pc) <= 10: self.postcodes[pc.strip().upper()].append((la, lo))
        nm = t.get('name'); st = t.get('addr:street') or t.get('addr:place'); hn = t.get('addr:housenumber')
        ad = f'{hn} {st}' if hn and st else st or ''
        if nm:
            for k, vals, w, lab in KIND:
                v = t.get(k)
                if not v or v in SKIP or (vals and v not in vals): continue
                self.rows.append((nm, ad, lab or v.replace('_', ' ').capitalize(), float(la), float(lo), 1 if v == 'bicycle_rental' else w + (2 if t.get('wikidata') else 0)))
                if k == 'place' and v in HOODS: self.hoods.append((nm, float(la), float(lo)))
                break
        if hn and st: self.rows.append((ad, '', 'Address', float(la), float(lo), 2))
