"""What goes in the desktop site's bucket: a line for each file, its name there and where it is here. Each city's files are under the
date its data was made, so a browser can keep them; the list of cities goes last, so nothing points at files that aren't there yet.

    python tools/desktop_files.py out/data cities.json [live.json]     # live.json: the list that's online now; cities the same there are left out
    python tools/desktop_files.py --same region.json live.json         # is this city's data online already?"""
import json
import os
import sys


def load(p):
    with open(p) as f: return json.load(f)


def main(a):
    if a[0] == '--same':
        r = load(a[1]); sys.exit(0 if any(c['slug'] == r['slug'] and c['built'] == r['built'] for c in load(a[2])) else 1)
    data, out = a[0], a[1]; live = {c['slug']: c for c in load(a[2])} if len(a) > 2 else {}; cities = []
    for slug in sorted(os.listdir(data)):
        d = os.path.join(data, slug)
        if not os.path.exists(os.path.join(d, 'region.json')): continue
        r = load(os.path.join(d, 'region.json')); was = live.get(r['slug'])
        if was and was['built'] == r['built']: cities.append(was); continue
        files = [f for f in sorted(os.listdir(d)) if f != 'data.json']; r['bytes'] = sum(os.path.getsize(os.path.join(d, f)) for f in files); cities.append(r)
        for f in files: print(f"{r['slug']}/{r['built']}/{f}\t{os.path.abspath(os.path.join(d, f))}")
    with open(out, 'w') as f: json.dump(cities, f)
    print(f'cities.json\t{os.path.abspath(out)}')


main(sys.argv[1:])
