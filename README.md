<p align="center"><img src="web/icon.png" width="96" alt="maps icon"></p>

<h1 align="center">maps</h1>

<p align="center">A cycling and walking map for Android that plans routes the way <i>you</i> like to ride.<br>
Everything runs on the phone, with no server and no signal needed. Set it up for any city from a fork of this repo.</p>

<p align="center">
<img src="docs/screenshots/plan.webp" width="200" alt="Planning a ride: the best route for you, with others to choose from">
<img src="docs/screenshots/guide.webp" width="200" alt="Guiding, with the next turn and the street name">
<img src="docs/screenshots/loop.webp" width="200" alt="A 45 minute round trip from where you are">
<img src="docs/screenshots/light.webp" width="200" alt="The light theme">
</p>

## What it does

- **Routes that suit you.** Quiet streets, bike lanes and signed cycle routes over busy roads, by how much each one puts you off. Lit streets after dark. Hills, gravel and towpaths count against a route. Every dial is in one file, [`taste.json`](taste.json).
- **Several options every time**: the best for you, the fastest, the shortest and a few other ways, each with its time, distance and climb.
- **Bike, e-bike or walking**, with stops along the way, and **round trips** of 30 to 90 minutes from wherever you are.
- **Turn-by-turn guiding** with spoken turns in the region's language, a buzz before turns for the phone in your pocket, rerouting when you go another way, and a small floating map when you switch apps.
- **Search** for places, streets, addresses and postcodes, all on the phone.
- **Your rides**, recorded on the phone (with the record button, or whenever you're guided), with your best times on trips you repeat, and a **"new streets" goal** that leans towards streets you haven't ridden yet. Share any ride as GPX.
- **Works with no signal.** The map, routing and search come as one download (a couple of hundred MB for a big city) and stay on the phone.
- **Lite mode** for long rides: a true-black screen, as dim as it goes after dark, GPS every few seconds. It comes on by itself with battery saver.
- **Updates itself** from your repo's releases, never in the middle of a ride.

## How it works

There is no server. GitHub builds everything, and the phone does the rest.

```mermaid
flowchart LR
  OSM[OpenStreetMap extract<br>for your region] --> P
  T[Protomaps world tiles] --> P
  H[Terrain tiles<br>for heights] --> P
  P["GitHub Actions<br>(Release workflow)"] -->|map tiles, routing and<br>search packs, the app| R[A GitHub release<br>in your repo]
  R -->|first run, then<br>only what changed| A[The app on your phone]
```

1. You set your region in [`region.json`](region.json) and your taste in [`taste.json`](taste.json).
2. The **Release** workflow downloads OpenStreetMap data for the region, builds a street network with a cost for every street (how long it takes, and how much you'd rather not ride it), a search index, and map tiles. It builds the app too, and publishes all of it as a GitHub release.
3. The app downloads the data from the latest release the first time it opens. From then on, routing, search and the map all run on the phone: the router is about 450 lines of JavaScript in a web worker, and plans a typical trip across town in under a second.

More in [docs/how-it-works.md](docs/how-it-works.md).

## Make your own

You need a GitHub account and an Android phone (Android 13 or newer). It takes about 20 minutes, most of it waiting for the first build.

1. **Fork** this repo.
2. **Make a signing key** and store it as two secrets on your fork, so that phones accept updates: run [`tools/make-key.sh`](tools/make-key.sh), or follow the steps in [docs/setup.md](docs/setup.md#2-a-signing-key).
3. **Pick your region**: edit [`region.json`](region.json) with the name of your city and the [Geofabrik](https://download.geofabrik.de/) extract that covers it. Leave it as London to try it first. See [docs/regions.md](docs/regions.md).
4. **Run the Release workflow**: Actions, Release, Run workflow.
5. **Install** the app on your phone from the release page (tap `maps.apk`), open it and download the map.

[docs/setup.md](docs/setup.md) goes through each step.

## Make it yours

| To change | Edit | Read |
|---|---|---|
| The city or area | `region.json` | [docs/regions.md](docs/regions.md) |
| What kind of streets it prefers, speeds, hills, lights | `taste.json` | [docs/routing.md](docs/routing.md) |
| How it looks and works on the phone | `web/` (HTML, CSS and JavaScript) | [docs/development.md](docs/development.md) |
| The Android side: GPS, voice, downloads, updates | `android/` | [docs/how-it-works.md](docs/how-it-works.md) |
| How the data is built | `pipeline/` | [docs/data-format.md](docs/data-format.md) |

You can try changes to the page and the routing on a computer, in a browser, without building the app: see [docs/development.md](docs/development.md).

## What's here

```
region.json          the region to build: name, OpenStreetMap extract, language, voice
taste.json           how routes are chosen
pipeline/            Python: OpenStreetMap extract to routing and search packs
tools/               map tiles, the data list, a local server, the signing key
web/                 the app's page: map, planning, guiding, rides (runs in the app's WebView)
web/offline.js       the router and search, run on the phone in a web worker
android/             the Android app around the page
test/                checks for the router (Node) and the page (Playwright)
.github/workflows/   Release (publishes the data and the app) and Check (every push)
docs/                setup, regions, routing, development, data format
```

## Limits

- Android only. The page would run in any browser, but GPS in the background, spoken turns and the downloads are done by the Android app.
- One region per build. A big city is fine (Greater London is about 210 MB with the map). A whole country would be a lot to download.
- There's no live traffic. How busy a road is comes from its kind (a main road, a side street) unless you add better numbers.
- The route feedback after a ride ("too busy", "not my way") is kept on the phone and goes into the debug log you can share. Nothing learns from it by itself yet: change `taste.json` to act on it.

## Credits and licence

The code is under the [MIT licence](LICENSE). The map data is © [OpenStreetMap](https://www.openstreetmap.org/copyright) contributors, under the ODbL. The map tiles are from [Protomaps](https://protomaps.com), heights from the [Terrain Tiles](https://registry.opendata.aws/terrain-tiles/) on AWS, and the map is drawn by [MapLibre GL JS](https://maplibre.org). See [NOTICE.md](NOTICE.md) for all of them and their licences.
