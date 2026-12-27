<img src="web/icon.png" width="72" alt="">

# maps

Android app for cycling and walking routes. Routing, search and the map all run on the phone, so it works offline and there's no server to host. If you want one anyway, [you can add your own](docs/server.md).

I built it because I wanted routes that match how I ride: quiet streets, decent bike lanes, lit roads at night. It's a personal project and the defaults are my taste, but it learns yours as you ride, and it can be built for other cities.

<p>
<img src="docs/screenshots/plan.webp" width="15%" alt="Route options">
<img src="docs/screenshots/guide.webp" width="15%" alt="Navigation">
<img src="docs/screenshots/pane.webp" width="15%" alt="Trip options while navigating">
<img src="docs/screenshots/you.webp" width="15%" alt="Rides and stats">
<img src="docs/screenshots/dark.webp" width="15%" alt="Navigation, dark">
<img src="docs/screenshots/saver.webp" width="15%" alt="Navigation, battery saver mode">
</p>

## Features

- Bike, e-bike and walking routes, with stops
- Learns which streets and kinds of road you like, on the phone ([how](#learning))
- Turn-by-turn navigation with voice and rerouting
- Round trips from 30 to 90 minutes
- Suggests the trip you're likely to make, from the time, where you are and your past rides (can be turned off)
- Hire e-bikes: give a time to be there, and it says where to leave the bike so you can walk the rest. Knows the parks where they're slowed down
- Mark a road or junction as bad, on the ride or afterwards, and routes keep away from it
- Offline search for places, streets and addresses
- Ride recording, with stats, GPX export, and maps of every ride and street you've been down
- Trips you repeat, Strava style: your times plotted by date and by when you leave, and your speed along the way against your usual
- Material You colours from your wallpaper, or pick a theme
- [Desktop site](docs/desktop.md): your rides on a big screen, and longer routes sent to the phone by QR code. No account
- [Your own server](docs/server.md), if you want it: live sync between phone and desktop, and map data learned from all your rides
- Battery saver mode with a black screen, on its own switch or with the phone's
- 16 cities, picked by where you are or by hand. Download one before a trip, delete it after. New ones appear without updating the app
- Updates itself from GitHub releases

## Learning

After each ride it compares the way you went with the way it would have sent you. Streets you use get cheaper, streets you skip get dearer, and if you keep picking bike lanes over back streets it applies that everywhere, not just on roads you know.

I don't always ride the same way. If it's late I just want to get home. So if you pick the fastest or shortest route, that ride doesn't change your taste, only how fast it thinks you are. If you went somewhere odd for a one-off reason, tap **Just this once** and it forgets it.

I tested it by replaying 229 of my own rides in order. The share of each route it got right went from 46% to 54%, or 35% to 50% starting from settings that weren't mine. It won't get close to 100%, because I rarely go the same way twice.

It all happens on the phone. You can see what it's learned, reset it or turn it off in Settings. The details are in [routing](docs/routing.md#learning-from-rides).

## Install

Needs Android 13+. Download `maps.apk` from [the latest release](../../releases/latest), then download your city's map when the app asks. There are 16: Amsterdam, Barcelona, Berlin, Birmingham, Bristol and Bath, Cambridge, Cardiff, Copenhagen, Dublin, Edinburgh, Glasgow, Leeds and Bradford, London, Manchester, Oxford and Paris. You only download the ones you use, 25 to 250 MB each.

## Build it for your city

1. Fork the repo and enable workflows in the **Actions** tab.
2. Create a signing key. This needs Java and a logged-in [`gh`](https://cli.github.com):
   ```sh
   tools/make-key.sh YOU/maps
   ```
   It saves the key to `~/maps-release.jks` and adds it to your repo's secrets. Back it up: without it, installed apps can't update.
3. Add your city as a file in `regions/` (copy one that's there, and delete any you don't want). Set `name`, `slug` and `extract` (a `.osm.pbf` link from [Geofabrik](https://download.geofabrik.de)), plus `bbox` if the extract is much bigger than you need. Set `drives_on` to the side traffic drives on. `official_routes` is different for each city: use `""` if you're not sure.
4. From the Actions tab, run the **Cities** workflow, which makes the maps, then **Release**, which makes the app. A big city takes about 5 minutes.
5. Install `maps.apk` from your fork's releases.

More detail in [setup](docs/setup.md) and [regions](docs/regions.md).

## Change the routing

Edit `taste.json` and run Cities again. The `dials` set how much each type of road is avoided; higher means avoid it more. For example, `main` is main roads, `quiet` is residential streets and `turn` is the penalty per turn.

It also has riding speeds, traffic light waits, and penalties for hills, gravel and unlit paths. See [routing](docs/routing.md).

## Run locally

Needs Python 3.10+ and [`pmtiles`](https://github.com/protomaps/go-pmtiles/releases). If you set a `bbox`, you also need `osmium-tool`.

```sh
pip install -r pipeline/requirements.txt
python pipeline/build.py regions/barcelona.json    # routing and search data
tools/tiles.sh out/data/barcelona                  # map tiles
python tools/serve.py                              # http://localhost:8000
```

This runs the UI and router in a browser, which is enough for most changes. For tests and APK builds, see [development](docs/development.md).

## How it works

GitHub Actions turns an OpenStreetMap extract into a routing graph, search index and map tiles, then publishes them as a release with the APK. The app downloads the data once and runs A* over the graph in a web worker.

```
pipeline/         OSM extract -> routing and search data
web/              UI
web/offline.js    router and search
web/theme.js      colour themes
desktop/          server for the desktop site
android/          WebView wrapper: GPS, voice, recording, downloads, updates
tools/            tiles, dev server, signing key
test/             router and UI tests
```

[Architecture](docs/how-it-works.md) · [Data format](docs/data-format.md)

## Limitations

- Android only.
- The UI and voice directions are in English.
- Search only handles the Latin alphabet.
- No live traffic. Road busyness is estimated from the road type.
- The learning has only been tested on one person's rides, in one city.

## Licence

[MIT](LICENSE). Map data © [OpenStreetMap contributors](https://www.openstreetmap.org/copyright), ODbL. Other credits in [NOTICE.md](NOTICE.md).
