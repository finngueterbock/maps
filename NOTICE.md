# Third-party data and software

The code in this repo is under the MIT licence ([LICENSE](LICENSE)). It uses, and the app and its data contain, the following, each under its own terms.

## Data

| What | Where it's used | Terms |
|---|---|---|
| [OpenStreetMap](https://www.openstreetmap.org) data | streets, places and everything on the map | © OpenStreetMap contributors, [Open Database Licence](https://opendatacommons.org/licenses/odbl/). The app shows this credit on the map. Data built from it (the route and places packs, the tiles) is a derived database under the same licence. |
| [Protomaps](https://protomaps.com) basemap tiles | `map.pmtiles`, cut from the Protomaps daily world build | Built from OpenStreetMap and other open data: see [Protomaps' notes on sources](https://docs.protomaps.com/basemaps/layers). |
| [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) on AWS | heights for climbs | Made from several public sources, including SRTM, GMTED, NED and ETOPO1: see the [attribution list](https://github.com/tilezen/joerd/blob/master/docs/attribution.md). |
| [Transport for Greater Manchester cycle routes](https://www.data.gov.uk/dataset/gm-cycle-routes) | which streets have cycle lanes and routes, in the Manchester map | [Open Government Licence v3.0](https://www.nationalarchives.gov.uk/doc/open-government-licence/version/3/). Contains Transport for Greater Manchester data. Contains OS data © Crown copyright and database right 2026. |
| [Berlin's cycle lanes](https://gdi.berlin.de/services/wfs/radverkehrsanlagen) (Geoportal Berlin / Radverkehrsanlagen) | the same, in the Berlin map | [Datenlizenz Deutschland Zero 2.0](https://www.govdata.de/dl-de/zero-2-0) |
| [Geofabrik](https://download.geofabrik.de) extracts | the default source of OpenStreetMap data | Free downloads of OpenStreetMap data, same licence. |

## Software in `web/vendor`

| What | Licence |
|---|---|
| [MapLibre GL JS](https://github.com/maplibre/maplibre-gl-js) 5.24 | BSD 3-Clause |
| [PMTiles](https://github.com/protomaps/PMTiles) for JavaScript | BSD 3-Clause |
| [Protomaps basemaps](https://github.com/protomaps/basemaps) (the map style) and [basemaps-assets](https://github.com/protomaps/basemaps-assets) (sprites and font glyphs) | BSD 3-Clause; the assets under the licences listed in that repo |
| [QR Code Generator](https://github.com/kazuhikoarase/qrcode-generator) for JavaScript | MIT (QR Code is a trademark of DENSO WAVE) |
| [Noto Sans](https://fonts.google.com/noto) map label fonts | SIL Open Font Licence 1.1 (`fonts/OFL.txt`) |
| [Hanken Grotesk](https://github.com/marcologous/hanken-grotesk), [Unbounded](https://github.com/googlefonts/unbounded), [Martian Mono](https://github.com/evilmartians/mono) | SIL Open Font Licence 1.1 (the `*-OFL.txt` files in `ui-fonts/`) |

## Used to build

Run as tools, not included in the app: [pyosmium](https://osmcode.org/pyosmium/) (BSL-1.0), [osmium-tool](https://osmcode.org/osmium-tool/) (GPL-3.0), [go-pmtiles](https://github.com/protomaps/go-pmtiles) (BSD 3-Clause), [NumPy](https://numpy.org), [SciPy](https://scipy.org), [Shapely](https://shapely.readthedocs.io) and [Pillow](https://python-pillow.org) (each under its own permissive licence), the Android SDK and Gradle.
