"""The parts of the pipeline that don't need a city: search letters, cycle routes, a city's own networks, long straights, the list of cities.

    python test/pipeline.py"""
import io
import json
import os
import re
import sys
import tempfile
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__))); sys.path[:0] = [os.path.join(ROOT, 'pipeline'), os.path.join(ROOT, 'tools')]
import city_list  # noqa: E402
import networks  # noqa: E402
from osm import CI, Read, is_route  # noqa: E402
from places import LETTERS, norm  # noqa: E402
from region import Region  # noqa: E402

bad = 0


def check(what, ok, more=''):
    global bad
    print('ok  ' if ok else 'FAIL', what, '' if ok else more); bad += not ok


# search: as people type it, and the phone's list of letters is the same as this one
for a, b in (('Karl-Marx-Straße', 'karl marx strasse'), ('Nørrebrogade', 'norrebrogade'), ('Łódź', 'lodz'), ('Plaça de Catalunya', 'placa de catalunya'), ("St Mary's", 'st marys')): check(f'search: {a}', norm(a) == b, norm(a))
js = open(os.path.join(ROOT, 'web', 'offline.js'), encoding='utf-8').read(); line = re.search(r'const LETTERS = \{(.*?)\};', js)[1]
check('search: the phone has the same letters', dict(re.findall(r"(\w): '(\w+)'", line)) == {chr(k): v for k, v in LETTERS.items()}, line)
check('search: and looks for each of them', set(re.search(r'replace\(/\[(.*?)\]/g, \(c\) => LETTERS', js)[1]) == {chr(k) for k in LETTERS})

# routes that are only planned don't count
R = dict(type='route', route='bicycle')
check('a signed route', is_route(dict(R, name='Ely Trail', ref='ET')))
for t in (dict(state='proposed'), dict(name='Cycleway 2 (proposed)'), dict(name='[PROPOSED]Starley Network'), dict(name='Cotswold Line (under development)'), dict(route='hiking')): check(f'not a route: {t}', not is_route({**R, **t}))


# a city's own network: a road and a cycle track 12 m apart, a side street, and lines along the road, the track and across the lot
def way(i, kind, pts, lanes=(0, 0), bike=True): return (i, [(100 * i + k, la, lo) for k, (la, lo) in enumerate(pts)], CI[kind], 0, 0, *lanes, bike, True, False, False, True, False, '', '', False, False)


class Osm: pass


def city():
    o = Osm(); o.cycle_route = set(); o.official = set(); d = 1 / 111195
    o.ways = [way(1, 'primary', [(51.5, 0), (51.5, .01)]), way(2, 'cycleway', [(51.5 + 12 * d, 0), (51.5 + 12 * d, .01)]), way(3, 'residential', [(51.5, .005), (51.504, .005)]), way(4, 'primary', [(51.51, 0), (51.51, .01)], bike=False), way(5, 'tertiary', [(51.52, 0), (51.52, .01)], (3, 0))]
    return o


def feature(kind, *pts): return dict(type='Feature', properties=dict(kind=kind), geometry=dict(type='LineString', coordinates=[list(p) for p in pts]))


d = 1 / 111195; files = {}; networks.fetch = lambda url, cache: files[url]; said = []
files['a'] = json.dumps(dict(type='FeatureCollection', features=[feature('lane', (0, 51.5 - 3 * d), (.01, 51.5 - 3 * d)), feature('plan', (.005, 51.5), (.005, 51.504)), feature('lane', (0, 51.51), (.01, 51.51)), feature('lane', (0, 51.52), (.01, 51.52))])).encode()
o = city(); networks.add(o, [dict(name='a', url='a', field='kind', **{'as': {'lane': 'lane'}})], '', said.append)
check('a lane goes on the road it follows, not the track beside it', o.ways[0][5:7] == (2, 2) and o.cycle_route == {1, 5}, (o.ways[0][5:7], o.cycle_route))
check('kinds that are not listed are left out, and streets with no bikes', 3 not in o.cycle_route and 4 not in o.cycle_route)
check('a better lane that is there already stays', o.ways[4][5:7] == (3, 0), o.ways[4][5:7])
kml = '<?xml version="1.0"?><kml xmlns="http://www.opengis.net/kml/2.2"><Document><Placemark><ExtendedData><SchemaData><SimpleData name="kind">quiet</SimpleData></SchemaData></ExtendedData><MultiGeometry><LineString><coordinates>0.005,51.5,0 0.005,51.504,0</coordinates></LineString></MultiGeometry></Placemark></Document></kml>'
z = io.BytesIO()
with zipfile.ZipFile(z, 'w') as f: f.writestr('KML/routes.kml', kml)
files['b'] = z.getvalue(); o = city(); networks.add(o, [dict(name='b', url='b', field='kind', **{'as': {'quiet': 'best'}})], '', said.append)
check('KML in a zip, as a route to prefer', o.official == {3} and o.cycle_route == {3} and o.ways[2][5:7] == (0, 0), (o.official, o.cycle_route))
files['c'] = b'<html>Down for maintenance'; o = city(); said.clear(); networks.add(o, [dict(name='c', url='c')], '', said.append)
check('one that is broken is left out, and says so', not o.cycle_route and said and said[0].startswith('::warning'), said)

# long straights
r = Read.__new__(Read); r.made = 0; p = r.filled([(1, 51.5, 0.), (2, 51.5, .05), (3, 51.501, .05)])
check('a long straight gets points along it', len(p) == 5 and all(max(abs(a[1] - b[1]), abs(a[2] - b[2])) < .0327 for a, b in zip(p, p[1:])) and len({x[0] for x in p}) == 5, p)

# the cities: every file is sound, and the list keeps the ones that weren't made this time
here = city_list.slugs(os.path.join(ROOT, 'regions'))
for s, f in here.items():
    c = Region(f); b = c.bbox; ok = re.fullmatch('[a-z0-9][a-z0-9-]{0,39}', s) and os.path.basename(f) == s + '.json' and re.fullmatch('[A-Z]{2}', c.country) and c.drives_on in ('left', 'right') and all(u.startswith('https://') and u.endswith('.osm.pbf') for u in c.extracts)
    ok = ok and (b is None and len(c.extracts) == 1 or b and b[0] < b[2] and b[1] < b[3]) and all(n.get('credit') and n.get('licence') for n in c.networks); re.compile(c.official)
    check(f'regions/{s}.json', bool(ok))
with tempfile.TemporaryDirectory() as t:
    os.makedirs(f'{t}/made'); old = [dict(slug='london', name='London', release='map-london-20260101-0000'), dict(slug='cardiff', name='Cardiff', release='map-cardiff-20260101-0000'), dict(slug='atlantis', name='Atlantis')]
    with open(f'{t}/old.json', 'w') as f: json.dump(old, f)
    with open(f'{t}/made/cardiff.json', 'w') as f: json.dump(dict(slug='cardiff', name='Cardiff', release='map-cardiff-20270101-0000'), f)
    got = {c['slug']: c['release'] for c in city_list.merge(f'{t}/old.json', f'{t}/made', os.path.join(ROOT, 'regions'))}
    check('the list: new ones in, the others kept, dropped ones gone', got == dict(cardiff='map-cardiff-20270101-0000', london='map-london-20260101-0000'), got)
print(f'{bad} failed' if bad else 'all good'); sys.exit(1 if bad else 0)
