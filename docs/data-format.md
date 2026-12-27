# Data format

What the pipeline writes to `out/data/<city>`, and the app downloads into `files/data/<city>` on the phone. In a release, each file has its city in front: `london-data.json`.

| File | What |
|---|---|
| `data.json` | the list of everything below, with sizes and SHA-256 (made by `tools/manifest.py`) |
| `region.json` | the region: name, box, where to start the map, language, voice |
| `pack.json` | which pieces make up each pack |
| `route-0.bin`, `route-1.bin`... | the route pack: the street network and its costs |
| `places-0.bin`... | the places pack: the search index |
| `docks.json` | bike share docks, `[[lon, lat], ...]` |
| `map.pmtiles` | the map tiles ([PMTiles](https://github.com/protomaps/PMTiles) v3, Protomaps basemap layers) |

## `data.json`

```json
{
  "stamp": "20261220-2153",
  "region": { "name": "London", ... },
  "files": [ { "name": "map.pmtiles", "bytes": 147722184, "sha256": "..." }, ... ]
}
```

The app downloads `data.json` from the city's release, then each file whose `sha256` differs from the one it has. `stamp` (UTC, `YYYYMMDD-HHMM`) tells it whether the data is newer.

## `cities.json`

The list of cities, in the release called `cities` (made by `tools/city_list.py`). For each: what's in its `region.json`, and

- `built`, `bytes`: when the map was made and how big it is
- `release`: the release its files are in, `map-<slug>-<built>`
- `format`: how the data is laid out, 1 now. The app leaves out cities with a higher one than it knows (`FORMAT` in `Data.java`), so if a change would break older apps, raise both.

## `region.json`

```json
{
  "name": "London", "slug": "london",
  "bbox": [-0.51, 51.28, 0.34, 51.69],      // west, south, east, north: the data
  "centre": [-0.08, 51.49],                 // lon, lat: where the map starts
  "bounds": [-0.64, 51.15, 0.47, 51.82],    // how far the map can be panned
  "language": "en", "voice": "en-GB", "tiles_maxzoom": 15,
  "built": "20261220-2153"
}
```

## The packs

Each pack is one binary blob, gzipped and cut into pieces of up to 8 MB (so no single download is huge). `pack.json` lists the pieces in order:

```json
{ "route": { "files": ["route-0.bin", ...], "bytes": 59200000, "stamp": "..." }, "places": { ... } }
```

Joined and gunzipped, a blob is:

1. 4 bytes, little-endian: the length of the header,
2. the header, JSON (padded with spaces to a multiple of 8 bytes), with an `arrays` list of `[name, dtype, offset, count]`,
3. the arrays, little-endian, each starting at its `offset` (counted from the end of the header), on an 8-byte boundary.

dtypes are numpy's: `<i4` 32-bit int, `<u2` 16-bit unsigned, `<f2` half-precision float, `|u1` byte, and so on. In JavaScript each is a typed array straight over the buffer (half floats are read as 16-bit integers through a lookup table). [`web/offline.js`](../web/offline.js), `unpack()`, reads them.

### The route pack

The street network as a directed graph in compressed sparse row form: the edges leaving node `i` are `ptr[i]` to `ptr[i + 1] - 1`.

Header: `nodes`, `edges`, `shapes`, `lat0`/`lon0` (the middle, for flat-earth sums), `region`, `routeTurn` and `timeTurn` (seconds for a left, right and U turn, as cost and as time), `start` (seconds to set off and arrive), `ebike` (`[time_factor, climb_s_per_m]`), `bands` and `tod` (time-of-day factors), `names` (street names, indexed by `name`), `cls` (OpenStreetMap highway kinds, indexed by `cls`) and `paths` (what to call an unnamed path of each kind in directions).

Per node:

| Array | Type | What |
|---|---|---|
| `lat`, `lon` | i4 | degrees × 10⁶ |
| `h` | i2 | height in decimetres (−32768: unknown) |
| `flag` | u1 | bit 0: on the main network for riding, bit 1: for walking (where trips may start and end) |
| `ptr` | i4 | first edge leaving it (`nodes + 1` long) |

Per edge:

| Array | Type | What |
|---|---|---|
| `v` | i4 | the node it goes to |
| `shape` | i4 | the street piece it runs along (two edges, one each way, share one) |
| `day`, `dark` | f2 | cost riding, by day and after dark (Infinity: can't go this way) |
| `walkDay`, `walkDark` | f2 | cost walking |
| `fast` | f2 | cost for the fastest option |
| `t`, `wt` | f2 | seconds riding, walking |
| `up` | u2 | climb in centimetres |
| `bo`, `bi` | u1 | bearing leaving the start and arriving at the end, 0 to 255 for 0 to 360° |
| `bits` | u1 | bits 0 to 2: kind (0 lane, track or signed route, 1 quiet, 2 busy, 3 path, 4 walk the bike, 5 against a one-way); 3: in a park; 4: unlit; 5: unpaved; 6: towpath |

Per street piece (shape):

| Array | Type | What |
|---|---|---|
| `snode` | i4 | the node its points start from |
| `len` | f4 | metres |
| `name` | u4 | index into `names` (0: no name) |
| `cls` | u1 | index into `cls` |
| `sp` | i4 | where its points start in `pts` (`shapes + 1` long) |

`pts` (i2) holds the points of every piece as pairs of differences in degrees × 10⁶, each from the point before (the first from `snode`).

### The places pack

Header: `rows`, `kinds` (Station, Street, Address, Postcode, Area, ...), `details` (the second line of a search result: what it is and where) and `detailsN` (the same, normalised for matching).

| Array | Type | What |
|---|---|---|
| `name` | u1 | names, UTF-8, one per row, separated by `\n` |
| `n` | u1 | the names normalised for search (lower case, accents and punctuation taken off), the same way |
| `kind` | u2 | index into `kinds` |
| `detail` | u4 | index into `details` |
| `lat`, `lon` | i4 | degrees × 10⁶ |
| `w` | i1 | weight: how far up the results it should come |

Search matches the start of words in `n`, then sorts by weight and distance.

## Changing the format

The pack writer is [`pipeline/pack.py`](../pipeline/pack.py) and the reader [`web/offline.js`](../web/offline.js). They go together: a release always has data and app built from the same commit, but a phone can have new data and an old app for a moment (until it updates), so add new arrays and header fields rather than changing old ones where you can.
