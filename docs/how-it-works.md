# How it works

Three parts: a **pipeline** that turns OpenStreetMap into compact data files, a **page** (HTML, CSS and JavaScript) that draws the map and does the planning, and a small **Android app** around the page for the things a web page can't do well: GPS with the screen off, spoken turns, downloads and updates.

```mermaid
flowchart TB
  subgraph GitHub["GitHub Actions: Cities (the maps) and Release (the app)"]
    direction LR
    osm[OpenStreetMap extract] --> pipe[pipeline/build.py]
    dem[Terrain Tiles] --> pipe
    pipe --> packs[route pack, places pack,<br>docks.json, region.json]
    pm[Protomaps world build] --> tiles[tools/tiles.sh] --> pmt[map.pmtiles]
    packs --> man[tools/manifest.py] --> dj[data.json]
    pmt --> man
    and[android/ + web/] --> apk[maps.apk]
  end
  dj -->|a release for each city,<br>and the list of them| maps[(Map releases,<br>cities.json)]
  apk --> rel[(Latest release)]
  maps -->|cities.json, data.json, then<br>the files that changed| data
  rel -->|version.json, maps.apk| upd
  subgraph Phone
    data[Data.java<br>files/data/] --> web[Web.java<br>serves the page and data]
    web --> page[web/maps.js<br>map and panels]
    page <--> worker[web/offline.js<br>router and search,<br>in a web worker]
    page <-->|the N bridge| act[MainActivity.java<br>GPS, voice, buzz]
    act --> ride[RideService.java<br>records rides]
    upd[Updater.java]
  end
```

## The pipeline

[`pipeline/build.py`](../pipeline/build.py) runs these in order:

1. **Read** ([`osm.py`](../pipeline/osm.py)): one pass over the extract with [pyosmium](https://osmcode.org/pyosmium/), collecting every way you can ride or walk along with the tags that matter (kind, surface, lanes, speed limit, one-way rules, lighting, bus lanes), plus cycle route relations (not the ones only proposed), canals, parks, named places, addresses and bike share docks. If the city publishes its own cycle network, [`networks.py`](../pipeline/networks.py) matches it to those streets and adds the lanes and routes OpenStreetMap doesn't have.
2. **Heights** ([`terrain.py`](../pipeline/terrain.py)): [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) at zoom 12 for the region, cached in `.cache/terrain`.
3. **Graph** ([`graph.py`](../pipeline/graph.py)): ways split at junctions into directed edges, each with its length, climb, bearing in and out, and the street it belongs to. Bridges and tunnels are kept level.
4. **Costs** ([`costs.py`](../pipeline/costs.py)): the time and cost of every edge, by day and after dark, for riding and walking, from [`taste.json`](../taste.json) (see [routing.md](routing.md)). Also the junctions with traffic lights, and which junctions are on the main connected network, so a trip never starts on an island it can't leave.
5. **Search** ([`places.py`](../pipeline/places.py)): every named place, street, address and postcode, with the neighbourhood it's in, ready for prefix search.
6. **Write** ([`pack.py`](../pipeline/pack.py)): the route pack and the places pack, `docks.json`, and `region.json` (the region's name, box and language, for the app).

Then [`tools/tiles.sh`](../tools/tiles.sh) cuts the region's map tiles out of the latest [Protomaps](https://protomaps.com) world build (only the tiles inside the box are downloaded), and [`tools/manifest.py`](../tools/manifest.py) lists every file with its size and SHA-256 in `data.json`.

The formats are in [data-format.md](data-format.md).

## The page

[`web/`](../web) is an ordinary web page: [`index.html`](../web/index.html), [`maps.css`](../web/maps.css) and [`maps.js`](../web/maps.js), with [MapLibre GL JS](https://maplibre.org) for the map, [PMTiles](https://docs.protomaps.com/pmtiles/) to read the tiles straight from one file, and the [Protomaps basemap](https://docs.protomaps.com/basemaps/maplibre) style, restyled. Everything it uses comes with it (fonts, icons, libraries in `web/vendor/`); it never fetches anything from the internet.

[`offline.js`](../web/offline.js) runs in a web worker. It loads the route and places packs into typed arrays and answers:

| Message | Does |
|---|---|
| `plan` | the options between two places (with stops), for the mode and goal asked |
| `loop` | round trips of a given length from a place |
| `find` | search, nearest first |
| `near` | the name of what's at a point |
| `street` | the road and the junction at a point, for marking |
| `been`, `visit`, `streets` | which streets your rides have covered, and how much of a new ride was new |

Planning is A\* over the edges with a precomputed lower bound for each cost, and turn costs from the bearings. A trip across town takes well under a second on a phone, and one right across a city the size of London a few seconds.

In a desktop browser the page works too (with [`tools/serve.py`](../tools/serve.py) serving the data), which is how most of it is developed and tested: see [development.md](development.md).

## A server, if you want one

The app never needs one. If you connect your own ([server.md](server.md)), [`server.js`](../web/server.js) syncs places and routes, [`Server.java`](../android/app/src/main/java/maps/app/Server.java) sends rides and keeps what comes back, and `Data.java` fetches map data from it instead of the releases. Planning still happens on the phone, so nothing changes when it's off.

## The app

[`android/`](../android) is a plain Android app with no libraries beyond Android itself.

- **[`MainActivity`](../android/app/src/main/java/maps/app/MainActivity.java)** holds a full-screen WebView with the page, and the bridge object the page calls as `N`: location, compass, voice, vibration, screen brightness and keeping awake, the floating window when you switch apps, launcher shortcuts, sharing, the data and updates. During a ride the WebView isn't told when the app goes out of sight: it would stop the page's timers after a minute, and guiding needs them with the screen off. The page is told instead (`away`), and leaves the map alone until you're back.
- **[`Web`](../android/app/src/main/java/maps/app/Web.java)** serves the page to the WebView at `https://appassets.androidplatform.net/`, an address Android keeps for this that never reaches the network: the page from the app's assets, and `/data/...` from the downloaded files (with range requests, which PMTiles uses to read the tiles it needs).
- **[`Data`](../android/app/src/main/java/maps/app/Data.java)** keeps the list of cities (`cities.json`, fetched at most once every ten minutes, with a copy built into the app) and downloads their maps, each from the release the list names: `<city>-data.json` first, then only the files whose SHA-256 differs from the ones on the phone, picking up where it stopped if it's interrupted, into `files/data-next/<city>/`. Each city has its own folder, so changing back to one is quick. The new set goes into use when the app next opens. On first run it goes into use straight away.
- **[`RideService`](../android/app/src/main/java/maps/app/RideService.java)** is a foreground service that records a ride or walk with the screen off, a point a second, straight to a file in `files/rides/`.
- **[`Fetch`](../android/app/src/main/java/maps/app/Fetch.java)** runs both kinds of download, the map data and the app's own updates, as Android jobs, so they carry on when you leave the app, with how far they've got in a notification. If the connection drops, a map download carries on from the same place when it's back. An update waits for a map download to finish before it installs.
- **[`Updater`](../android/app/src/main/java/maps/app/Updater.java)** checks `version.json` in the latest release, downloads a newer `maps.apk`, checks its SHA-256, and installs it with Android's package installer when you leave the app (once you've allowed it to install apps). Never during a ride.
- **[`Store`](../android/app/src/main/java/maps/app/Store.java)** keeps the debug log and notes (feedback, crashes), and shares them when you ask. **[`Gpx`](../android/app/src/main/java/maps/app/Gpx.java)** turns a ride into a GPX file to share, and **[`Places`](../android/app/src/main/java/maps/app/Places.java)** reads places handed over by other apps ("open in maps" on an address or a pin).

At build time, the app is given where to find its releases (`MAPS_REPO`, or `MAPS_DATA_URL` for anywhere else), its id (`MAPS_APP_ID`), its build number (`MAPS_VERSION`) and the signing key, all from the environment: see [`android/app/build.gradle`](../android/app/build.gradle). The page and `cities.json`, a list of the cities with their boxes, are copied in as assets, so the app can pick a city by where you are (`autoCity()` in `web/maps.js`) and start the map there before it has any data.

## What stays on the phone

Everything you do: saved places, settings, rides, what it learns from them, the log and feedback. The app only ever downloads, from your repo's releases on GitHub, and has no analytics or accounts. What leaves the phone is what you share yourself: a GPX file or the debug log, with the app you pick, or an encrypted copy to your own computer ([desktop.md](desktop.md)).
