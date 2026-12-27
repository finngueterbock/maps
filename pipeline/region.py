"""The region being built, from a file in regions/, and the routing taste, from taste.json."""
import json
import math
import os

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _strip(d):
    """Drop the "_about" notes that explain each file to people."""
    if isinstance(d, dict):
        return {k: _strip(v) for k, v in d.items() if not k.startswith('_')}
    return d


class Region:
    def __init__(self, path):
        with open(path) as f:
            r = _strip(json.load(f))
        self.raw = r
        self.name = r['name']
        self.extracts = [r['extract']] if isinstance(r['extract'], str) else r['extract']     # more than one: for a city across a border
        self.bbox = r.get('bbox')            # [west, south, east, north], or None for the whole extract
        self.language = r.get('language', 'en')
        self.voice = r.get('voice', 'en-GB')
        self.country = r.get('country', '')
        self.networks = r.get('networks') or []     # cycle networks the city publishes itself (networks.py)
        self.official = r.get('official_routes') or ''
        self.drives_on = r.get('drives_on', 'left')
        self.maxzoom = int(r.get('tiles_maxzoom', 15))
        self.slug = r.get('slug') or ''.join(c if c.isalnum() else '-' for c in self.name.lower()).strip('-')

    def centre(self, fallback=None):
        b = self.bbox or fallback
        return [(b[0] + b[2]) / 2, (b[1] + b[3]) / 2]

    def for_app(self, bounds):
        """What the app needs to know about the region before it has any data: its name, where to start the map, how far to let it pan."""
        b = self.bbox or bounds
        pad = 0.15 * max(b[2] - b[0], b[3] - b[1])
        extra = dict(credits=[n['credit'] for n in self.networks if n.get('credit')]) if self.networks else {}
        return dict(name=self.name, slug=self.slug, country=self.country, bbox=[round(x, 5) for x in b], centre=[round(x, 5) for x in self.centre(b)],
                    bounds=[round(b[0] - pad, 4), round(b[1] - pad, 4), round(b[2] + pad, 4), round(b[3] + pad, 4)],
                    language=self.language, voice=self.voice, tiles_maxzoom=self.maxzoom, **extra)


def taste(path=None):
    with open(path or os.path.join(ROOT, 'taste.json')) as f:
        return _strip(json.load(f))


def metres(lat):
    """Metres per degree of latitude and of longitude around a latitude, for the quick flat sums used everywhere here."""
    return 111195.0, 111195.0 * math.cos(math.radians(lat))
