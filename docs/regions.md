# Choosing your cities

Each city the app covers has a file in [`regions/`](../regions), and the app offers all of them. To add one, copy a file and change it; to drop one, delete its file. Then run the **Cities** workflow, for all of them or just the ones you name. Each map is published as a release of its own (`map-cardiff-20270102-0423`), and the list of them, `cities.json`, in the release called `cities`. The app fetches the list, so a new city shows up without a new app. The workflow also runs once a month, so the maps stay fresh.

The first in the list, by name, is the one the app starts on before it knows where you are.

In the app, Settings, **City and map data**, **Change** lists the maps on the phone, the nearest others and all the rest. Each is a download of its own: get one before a trip, or delete one you're done with. With **Pick by where I am** on, it changes to the city whose box you're in (never during a trip or a ride), and offers to download it if it isn't there. In none of them, it stays on the last one.

[`london.json`](../regions/london.json):

```json
{
  "name": "London",
  "slug": "london",
  "country": "GB",
  "extract": "https://download.geofabrik.de/europe/united-kingdom/england/greater-london-latest.osm.pbf",
  "bbox": null,
  "language": "en",
  "voice": "en-GB",
  "drives_on": "left",
  "official_routes": "^(C|Q|CS)\\d+[A-Z]?$|Cycleway|Quietway|Superhighway",
  "tiles_maxzoom": 15
}
```

Keys starting with `_` are notes for people and are ignored.

## `name`

What the app calls the region: "maps for London", "That is outside London, where this map stops", and the release titles.

## `slug`

A short name for file names: lower case letters, digits and dashes. It goes in front of the city's files in a release (`london-map.pmtiles`), so don't change it later: phones would download the city again.

## `country`

Two letters ([ISO 3166](https://en.wikipedia.org/wiki/ISO_3166-1_alpha-2)): `GB`, `DE`. The app shows the country beside the city.

## `extract`

A link to an OpenStreetMap extract in `.osm.pbf` form that covers your area. [Geofabrik](https://download.geofabrik.de/) has them for every country and, in many countries, for regions and cities: click down to the smallest one that covers everywhere you'd ride, and copy the link to its `.osm.pbf` file.

Extracts of a county or a state stop at its border, which can be closer than you'd think: Bristol's leaves out half of what most people would call Bristol. Use a bigger one with a `bbox`, or a list of several beside each other, `["...", "..."]`, also with a `bbox`.

Other sources work too, such as [BBBike](https://extract.bbbike.org/) (cut to any box, by email) or your own file: `python pipeline/build.py regions/my-area.json --pbf my-area.osm.pbf` uses a file you already have instead of downloading one.

## `bbox`

Optional. `[west, south, east, north]` in degrees (longitude first), to cut the extract down to a box. Use it when the smallest extract is much bigger than your city: a whole province, say, when you only ride in and around one city.

To find a box: draw one on [bboxfinder.com](http://bboxfinder.com) and copy the numbers it shows, or read them off any map that shows coordinates (right-click in OpenStreetMap, "Show address"). Give it a few kilometres of margin around where you'd go.

`null` uses the whole extract. The map can't be panned much beyond the region, and planning outside it says so.

## How big?

The download is what the phone keeps. Rough sizes:

| Area | Streets and paths | Download |
|---|---|---|
| Liechtenstein (the test region) | 53,000 street segments | 8 MB |
| Bristol and Bath, Cardiff | | 25 to 60 MB |
| Berlin | 1.9 million | 140 MB |
| Greater London | 2 million street segments | 210 MB |

About two thirds of it is the map tiles, and the rest the routing and search data. Cities of a million or two people come in at around 50 to 150 MB. A whole country would work in principle, but would take a long time to download and a lot of space; and the pipeline needs about 3 GB of memory for London, so something ten times bigger wouldn't build on GitHub's free runners.

## `tiles_maxzoom`

How far in the map tiles go: 15 (the default) has every building and footpath; 14 is about half the size and still fine for riding (the map draws closer zooms from the zoom 14 tiles, just with less detail). Routing and search are the same either way.

## `language`

The language of the map's labels: places and streets are labelled with their `name:xx` in this language where OpenStreetMap has one, and their local name otherwise. Use a two-letter code: `en`, `es`, `ca`, `de`, `fr`, `it`, `nl`, `pt` and so on.

Search always uses local names, the ones on the street signs. It matches letters a to z and digits, with accents taken off (so "cafe" finds "Café", and "strasse" finds "Straße"), which means it works for languages written in the Latin alphabet; for other alphabets, `norm()` in `pipeline/places.py` and its twin in `web/offline.js` would need to keep those letters.

The map's fonts cover the Latin, Greek and Cyrillic alphabets, and Devanagari. For a region that uses another script (Arabic, Hebrew, Chinese, Japanese, Korean, Thai...), labels in that script won't show: you'd need to add those glyphs to `web/vendor/fonts` (see [Protomaps basemaps-assets](https://github.com/protomaps/basemaps-assets)).

The app's own words (buttons, directions on screen) are in English. To change them, edit `web/index.html` and the strings in `web/maps.js`.

## `voice`

The voice for spoken turns, as a language and country: `en-GB`, `es-ES`, `ca-ES`, `de-DE`, `fr-FR`. The phone needs that voice installed (Android Settings, System, Languages, Text-to-speech output). The spoken words come from the same strings as the ones on screen, so they're English unless you change those too.

## `drives_on`

The side traffic drives on, `left` or `right`. Turning across the traffic takes longer: that's a right turn in London and a left turn in Barcelona. It also says which way a bike lane tagged on one side of a street goes.

## `official_routes`

Optional. Routes OpenStreetMap has as proposed never count. A [regular expression](https://regex101.com) for the signed cycle routes you'd most like to be on: ones that are well built and kept that way, like London's numbered Cycleways. A street on a route it matches costs less (the `off` dial in [routing.md](routing.md)), on top of the small bonus every signed cycle route gets anyway.

It's matched against each cycle route relation's `ref`, `name`, `network`, `cycle_network` and `network:name` tags. To see what your city's routes are called, look at them on [OpenCycleMap](https://www.opencyclemap.org) or click one in [OpenStreetMap](https://www.openstreetmap.org) with the map data layer on, and read the route relation's tags. Some ideas:

| To prefer | Pattern |
|---|---|
| EuroVelo routes | `^EV\d+$` |
| A national network | `^NCN` (or whatever `network` tag the routes share) |
| Routes with a word in the name | `Greenway\|Ciclovía` |
| None in particular | `""` |

## `networks`

Optional. Cycle lanes and routes published by the city itself, for the ones OpenStreetMap doesn't have. Each line is matched to the street it follows. It only ever adds: a lane that's in OpenStreetMap stays.

```json
"networks": [{
  "name": "Berlin's cycle lanes",
  "url": "https://...",
  "licence": "Datenlizenz Deutschland Zero 2.0",
  "credit": "Geoportal Berlin / Radverkehrsanlagen",
  "field": "rva_typ",
  "as": { "Radwege": "track", "Radfahrstreifen": "lane", "Schutzstreifen": "lane" }
}]
```

- `url`: GeoJSON or KML, or a zip with one in it, in plain longitude and latitude (add `srsName=EPSG:4326` to a WFS address).
- `as`: what each value of `field` counts as. `track` is separated from traffic, `lane` is painted, `signed` is a signed route, `best` is the same as `official_routes`. Values you don't list are left out. Without a `field`, use one word for the lot.
- `credit`: shown in the app. Add the licence to [NOTICE.md](../NOTICE.md) too.

If it can't be fetched, the map is built without it and the workflow shows a warning.

Check three things before adding one:

- **The licence.** The maps are under OpenStreetMap's licence (ODbL), so the data has to be free to mix with it. Public domain, ODbL and the UK's Open Government Licence are fine. Creative Commons Attribution isn't clear-cut: ask the owner. Wales's active travel maps are only for the public sector.
- **That it's there now.** Many cities publish a plan. Berlin's *Radverkehrsnetz* is one: most of it is ordinary streets.
- **That it's new to OpenStreetMap.** Paris's lanes are taken from OpenStreetMap in the first place.

## Things that work best in some places

- **Bike share docks** come from `amenity=bicycle_rental` points. They show on the map in e-bike mode (for hire e-bikes), with a P once you're close.
- **Postcodes** in search come from addresses' `addr:postcode`. They work wherever addresses have them.
- **Towpaths** are found from `towpath=yes`, paths within 14 m of a canal, and the English words "towpath" and "canal" in names.
- **Bus lanes** come from `busway`, `lanes:bus`, `bus:lanes` (and the `psv` versions) and `cycleway=share_busway` tags.
- **Lit streets** come from `lit=yes/no`. Where it isn't tagged, streets count as lit and paths away from roads count as unlit.
- **Traffic**: how busy each kind of road is comes from `traffic_per_day` in `taste.json`, the same for every road of a kind. The numbers there are London's; see [routing.md](routing.md#traffic_per_day) if your city is very different.

## Trying it before publishing

Build the data on your computer and try it in a browser (see [development.md](development.md)), or run the Cities workflow for just that one. It checks that routes and search work before it publishes.

## Slow zones

Hire e-bikes are slowed down in some places, often parks. `web/slowzones.json` lists the ones we know of, for every city together: a name, an outline as `[lon, lat]` points (from OpenStreetMap) and, if it's known, the top speed there in km/h (`v`; without it, 13). They only count for e-bike trips, main roads through them are left out, and a route goes round when that's quicker or nearly as quick.

```json
[{"name": "Some Park", "v": 16, "ring": [[2.18, 41.38], [2.19, 41.38], [2.19, 41.39]]}]
```

Some operators publish theirs as `geofencing_zones` in a GBFS feed ([list of feeds](https://github.com/MobilityData/gbfs/blob/master/systems.csv)). In London none do, so that list was made by looking (December 2026). The app adds to it: it asks about a long steady crawl on an e-bike ride, and drops a zone you've ridden through quickly.
