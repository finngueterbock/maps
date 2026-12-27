"""The list of cities the app offers: cities.json, in the "cities" release. The app fetches it, so a new city shows up without an update.

    python tools/city_list.py regions slug...                 # the build jobs for .github/workflows/cities.yml ("all": every one)
    python tools/city_list.py merge old.json made/ regions/   # old.json with the cities in made/ (a <slug>.json each) put in, printed
    python tools/city_list.py entry out/data/london TAG       # a city's entry, once its files are in the release called TAG
    python tools/city_list.py releases cities.json            # slug, a tab, the release its files are in"""
import glob
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FORMAT = 1     # what the data is laid out as (docs/data-format.md). An app leaves out cities with a higher one than it knows (Data.FORMAT)
TAG = re.compile(r'map-[a-z0-9-]+-\d{8}-\d{4}')


def load(p):
    with open(p, encoding='utf-8') as f: return json.load(f)


def slugs(folder):
    return {load(p)['slug']: p for p in sorted(glob.glob(os.path.join(folder, '*.json')))}


def entry(d, tag):
    if not TAG.fullmatch(tag): raise SystemExit(f'odd release name: {tag}')
    m = load(os.path.join(d, 'data.json')); r = m['region']
    keep = {k: r[k] for k in ('name', 'slug', 'country', 'bbox', 'centre', 'bounds', 'language', 'voice', 'tiles_maxzoom') if k in r}
    return dict(keep, built=m['stamp'], bytes=sum(f['bytes'] for f in m['files']), format=FORMAT, release=tag)


def merge(old, made, folder):
    """Cities made just now replace the ones in the list; ones whose file in regions/ has gone are dropped."""
    all_ = {c['slug']: c for c in (load(old) if os.path.exists(old) else [])}
    for p in glob.glob(os.path.join(made, '**', '*.json'), recursive=True): c = load(p); all_[c['slug']] = c
    here = slugs(folder); return sorted((c for s, c in all_.items() if s in here), key=lambda c: c['name'])


def main(a):
    if a[:1] == ['regions'] and len(a) > 1:
        here = slugs(os.path.join(ROOT, 'regions')); want = [s for x in a[1:] for s in re.split(r'[\s,]+', x) if s]; want = list(here) if 'all' in want else want
        odd = [s for s in want if s not in here]
        if odd or not want: raise SystemExit(f'no such city: {", ".join(odd) or "(none given)"}. There are: {", ".join(here)}')
        print(json.dumps([dict(slug=s, file=os.path.relpath(here[s], ROOT)) for s in dict.fromkeys(want)]))
    elif a[:1] == ['merge'] and len(a) == 4: print(json.dumps(merge(*a[1:]), ensure_ascii=False, indent=1))
    elif a[:1] == ['entry'] and len(a) == 3: print(json.dumps(entry(*a[1:]), ensure_ascii=False))
    elif a[:1] == ['releases'] and len(a) == 2: print('\n'.join(f"{c['slug']}\t{c['release']}" for c in load(a[1])))
    else: raise SystemExit(__doc__)


if __name__ == '__main__':
    main(sys.argv[1:])
