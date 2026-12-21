<img src="web/icon.png" width="72" alt="">

# maps

Android app for cycling and walking routes. Routing, search and the map all run on the phone, so it works offline and there's no server to host.

I built it because I wanted routes that match how I ride: quiet streets, decent bike lanes, lit roads at night. It's a personal project and the defaults are my taste, but the weights are all in one file and it can be built for other cities.

<p>
<img src="docs/screenshots/plan.webp" width="240" alt="Route options">
<img src="docs/screenshots/guide.webp" width="240" alt="Navigation">
<img src="docs/screenshots/pane.webp" width="240" alt="Trip options while navigating">
<img src="docs/screenshots/you.webp" width="240" alt="Rides and stats">
<img src="docs/screenshots/dark.webp" width="240" alt="Navigation, dark">
<img src="docs/screenshots/saver.webp" width="240" alt="Navigation, battery saver mode">
</p>

## Features

- Bike, e-bike and walking routes, with stops
- Turn-by-turn navigation with voice and rerouting
- Round trips from 30 to 90 minutes
- Suggests the trip you're likely to make, from the time, where you are and your past rides (can be turned off)
- Offline search for places, streets and addresses
- Ride recording, with stats, GPX export, and maps of every ride and street you've been down
- Trips you repeat, Strava style: your times plotted by date and by when you leave, and your speed along the way against your usual
- Material You colours from your wallpaper, or pick a theme
- Battery saver mode with a black screen, on its own switch or with the phone's
- Updates itself from GitHub releases

## Install

Needs Android 13+. To try the London build, download `maps.apk` from [the latest release](../../releases/latest), then download the map when the app asks (about 210 MB).

## Build it for your city

1. Fork the repo and enable workflows in the **Actions** tab.
2. Create a signing key. This needs Java and a logged-in [`gh`](https://cli.github.com):
   ```sh
   tools/make-key.sh YOU/maps
   ```
   It saves the key to `~/maps-release.jks` and adds it to your repo's secrets. Back it up: without it, installed apps can't update.
3. Edit `region.json`. Set `name` and `extract` (a `.osm.pbf` link from [Geofabrik](https://download.geofabrik.de)), plus `bbox` if the extract is much bigger than you need. `official_routes` is set up for London, so change it or set it to `""`.
4. Run the **Release** workflow from the Actions tab. London takes about 5 minutes.
5. Install `maps.apk` from your fork's releases.

More detail in [setup](docs/setup.md) and [regions](docs/regions.md).

## Change the routing

Edit `taste.json` and run Release again. The `dials` set how much each type of road is avoided; higher means avoid it more. For example, `main` is main roads, `quiet` is residential streets and `turn` is the penalty per turn.

It also has riding speeds, traffic light waits, and penalties for hills, gravel and unlit paths. See [routing](docs/routing.md).

## Run locally

Needs Python 3.10+ and [`pmtiles`](https://github.com/protomaps/go-pmtiles/releases). If you set a `bbox`, you also need `osmium-tool`.

```sh
pip install -r pipeline/requirements.txt
python pipeline/build.py      # routing and search data
tools/tiles.sh                # map tiles
python tools/serve.py         # http://localhost:8000
```

This runs the UI and router in a browser, which is enough for most changes. For tests and APK builds, see [development](docs/development.md).

## How it works

GitHub Actions turns an OpenStreetMap extract into a routing graph, search index and map tiles, then publishes them as a release with the APK. The app downloads the data once and runs A* over the graph in a web worker.

```
pipeline/         OSM extract -> routing and search data
web/              UI
web/offline.js    router and search
web/theme.js      colour themes
android/          WebView wrapper: GPS, voice, recording, downloads, updates
tools/            tiles, dev server, signing key
test/             router and UI tests
```

[Architecture](docs/how-it-works.md) · [Data format](docs/data-format.md)

## Limitations

- Android only, one region per build.
- The UI and voice directions are in English.
- Search only handles the Latin alphabet.
- No live traffic. Road busyness is estimated from the road type.
- Route feedback is saved but doesn't change the routing.

## Licence

[MIT](LICENSE). Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), ODbL. Other credits in [NOTICE.md](NOTICE.md).
