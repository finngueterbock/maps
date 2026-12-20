"""Ground height anywhere in the world, from the open Terrain Tiles on AWS (Mapzen's Terrarium format, about 20-30 m apart
at zoom 12). Sources and licences: https://github.com/tilezen/joerd/blob/master/docs/attribution.md"""
import io
import math
import os
import urllib.request
from concurrent.futures import ThreadPoolExecutor

import numpy as np
from PIL import Image

URL = 'https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png'
Z = 12


def tile_xy(lat, lon, z=Z):
    n = 2 ** z
    x = (np.asarray(lon, float) + 180) / 360 * n
    la = np.radians(np.asarray(lat, float))
    y = (1 - np.log(np.tan(la) + 1 / np.cos(la)) / math.pi) / 2 * n
    return x, y


def _get(z, x, y, cache):
    p = os.path.join(cache, f'{z}-{x}-{y}.png')
    if not os.path.exists(p):
        for attempt in range(4):
            try:
                with urllib.request.urlopen(URL.format(z=z, x=x, y=y), timeout=60) as r:
                    data = r.read()
                break
            except Exception:
                if attempt == 3:
                    return None
        with open(p + '.part', 'wb') as f:
            f.write(data)
        os.replace(p + '.part', p)
    a = np.asarray(Image.open(p).convert('RGB'), np.float32)
    return a[:, :, 0] * 256 + a[:, :, 1] + a[:, :, 2] / 256 - 32768


class Heights:
    """Fetches the tiles covering a box once, then answers heights for any points inside it."""

    def __init__(self, bbox, cache, z=Z):
        os.makedirs(cache, exist_ok=True)
        w, s, e, n = bbox
        x0, y1 = (int(v) for v in tile_xy(s, w, z))
        x1, y0 = (int(v) for v in tile_xy(n, e, z))
        self.z, self.x0, self.y0 = z, x0, y0
        tiles = [(x, y) for y in range(y0, y1 + 1) for x in range(x0, x1 + 1)]
        with ThreadPoolExecutor(8) as ex:
            got = list(ex.map(lambda t: _get(z, t[0], t[1], cache), tiles))
        self.grid = np.full(((y1 - y0 + 1) * 256, (x1 - x0 + 1) * 256), np.nan, np.float32)
        missing = 0
        for (x, y), a in zip(tiles, got):
            if a is None:
                missing += 1
                continue
            self.grid[(y - y0) * 256:(y - y0 + 1) * 256, (x - x0) * 256:(x - x0 + 1) * 256] = a
        self.tiles, self.missing = len(tiles), missing

    def __call__(self, lat, lon):
        x, y = tile_xy(lat, lon, self.z)
        px = (x - self.x0) * 256 - 0.5
        py = (y - self.y0) * 256 - 0.5
        h, w = self.grid.shape
        px = np.clip(px, 0, w - 1.001)
        py = np.clip(py, 0, h - 1.001)
        i, j = py.astype(int), px.astype(int)
        fy, fx = py - i, px - j
        g = self.grid
        top = g[i, j] * (1 - fx) + g[i, j + 1] * fx
        bot = g[i + 1, j] * (1 - fx) + g[i + 1, j + 1] * fx
        return top * (1 - fy) + bot * fy
