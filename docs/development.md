# Development

Most of the app is a web page, so most changes can be tried in a desktop browser, against data built on your own computer, in a few seconds. The Android app only needs building for the phone side (GPS, voice, downloads).

## What you need

- **Python 3.10 or newer**, and **osmium-tool** if your region has a `bbox` (`apt install osmium-tool`, `brew install osmium-tool`).
- The **[pmtiles](https://github.com/protomaps/go-pmtiles/releases)** tool on your PATH, for the map tiles.
- **Node 18 or newer**, for the router checks.
- For the app: **JDK 17 or newer** and the **Android SDK** (Android Studio has both), with `ANDROID_HOME` set.

Or use Docker for the pipeline: `docker build -t maps-pipeline pipeline` and run the commands below with `docker run --rm -v "$PWD:/repo" -w /repo maps-pipeline ...`.

## Build the data

```sh
python -m venv .venv && . .venv/bin/activate
pip install -r pipeline/requirements.txt

python pipeline/build.py regions/london.json     # with taste.json, into out/data/london
tools/tiles.sh out/data/london                   # the map tiles, into its map.pmtiles
python tools/manifest.py out/data/london         # its data.json, the list the app downloads from
```

Do the same for each city you want. `build.py` takes `--taste other.json`, `--out dir` and `--pbf extract.osm.pbf` (an extract you already have). Downloads and terrain tiles are cached in `.cache/`. Greater London takes about two minutes and 3 GB of memory; the small test region, `python pipeline/build.py test/liechtenstein.json`, about 15 seconds.

After changing only `taste.json`, run `build.py` again (the tiles don't change).

## Try it in a browser

```sh
python tools/serve.py             # http://localhost:8000
```

It serves `web/` and every city in `out/data` (`--data` for another folder, `--port` for another port). Open it in a phone-sized window (your browser's device toolbar). A stand-in for the phone takes the place of the Android side: spoken turns go to the console, rides are kept until you reload.

To try battery saver mode (`lite` in the code) as the phone turns it on, run `localStorage.setItem('dev.saver', '1')` in the console and reload.

You start in the middle of the region. To be somewhere else, add `?at=51.5074,-0.1278` to the address, or move in the console:

```js
fromPhone('loc', { la: 51.5074, lo: -0.1278, acc: 5, spd: 4, t: Date.now() })
```

Call it a few times along a route to guide along it.

## Checks

```sh
node test/router.mjs out/data/london                 # the router and search, in Node, on the built data
python tools/serve.py &                       # then, with Playwright for Python:
pip install playwright && python -m playwright install chromium
python test/page.py http://localhost:8000     # the page end to end in a headless phone-sized browser
python test/page.py http://localhost:8000 --shots shots/    # and screenshots
python test/page.py http://localhost:8000 --repeats          # just the trips you repeat, on made-up rides (20 seconds)
python test/page.py http://localhost:8000 --cities           # just changing, downloading and deleting cities
python test/page.py --shots shots/ --pictures "Camden Town" "Tate Modern"    # the pictures for the README, between two places
```

The [Check workflow](../.github/workflows/check.yml) runs all of these on every push, on two small test regions (Liechtenstein and Monaco), and builds the app.

## Build the app

```sh
cd android
./gradlew assembleRelease
# app/build/outputs/apk/release/app-release.apk
```

With nothing set, it's signed with your Android debug key, has the id `local.maps.app` (so it sits alongside a release build), and doesn't know where to download data from. Set these to change that:

| Variable | Default | What |
|---|---|---|
| `MAPS_REPO` | none | `owner/name` on GitHub: maps and updates from its releases |
| `MAPS_DATA_URL` | from `MAPS_REPO` | one other place to download everything from: the maps, `version.json` and `maps.apk` (ending in `/`). The cities are then the ones built into the app |
| `MAPS_RELEASES_URL` | from `MAPS_REPO` | the folder the map releases are in, to try the list of cities: `cities/cities.json`, and a folder for each release |
| `MAPS_APP_ID` | `local.maps.app` | the Android application id |
| `MAPS_VERSION` | `1` | the build number (updates go to higher numbers only) |
| `MAPS_KEYSTORE`, `MAPS_STORE_PASS` | debug key | the signing key file and its password (alias `maps`, or set `MAPS_KEY_ALIAS` and `MAPS_KEY_PASS`) |

The build copies `web/` into the app, and a list of cities: `out/cities.json` if there is one (the Release workflow downloads it), or the ones built in `out/data`, or the ones in `regions/`.

### On the emulator, with data from your computer

The Android emulator reaches your computer at `10.0.2.2`, and the app allows plain `http` there:

```sh
python tools/serve.py --host 0.0.0.0 &
cd android && MAPS_DATA_URL=http://10.0.2.2:8000/data/ ./gradlew installRelease
```

### On your phone, with data from your computer

Connect the phone by USB with USB debugging on, and forward the port, so the phone's `localhost:8000` is your computer's:

```sh
adb reverse tcp:8000 tcp:8000
cd android && MAPS_DATA_URL=http://localhost:8000/data/ ./gradlew installRelease
```

To see the page's console and inspect it, open `chrome://inspect` in Chrome on the computer while the app is open.

## Where things are

| | |
|---|---|
| The map style | `style()` in `web/maps.js`, built on the Protomaps basemap layers, then restyled |
| Colours, for the page and the map | `web/theme.js`: add a line to `THEMES` with a name, a hue (0 to 360, OKLCH) and a chroma, and it shows up in Settings |
| Rides, stats, all rides on the map | `showYou()` and `showRides()` in `web/maps.js` |
| Trips you repeat, their charts, speed along a ride | `web/repeats.js` |
| Settings and the sheets that change them | `web/options.js`, `#settings` and `#opt` in `web/index.html` |
| Suggested trips | `likely()` in `web/suggest.js` |
| Planning, options, turns | `plan1()`, `steps()` in `web/offline.js` |
| Round trips | `loop()` in `web/offline.js` |
| Search | `find()` in `web/offline.js`, and the index in `pipeline/places.py` |
| The plan sheet, guiding, the done card | `web/maps.js`, `web/index.html` |
| The arrival time and new routes on the way | `countPace()`, `navStep()` and `reroute()` in `web/maps.js`; `python test/page.py --guiding` checks them |
| Waiting to ride: a bike trip starts when you ride, not while you stand about or walk to the bike | `waiting()` and `setOff()` in `web/maps.js`, `ridingFrom()` and `rideOnly()` in `web/repeats.js`; `to_the_bike()` in `test/page.py` checks them |
| Learning from rides | `web/learn.js` for which rides count, `learnFrom()` in `web/offline.js` for what they teach; `python test/page.py --learning` checks it |
| Bad roads, junctions and slow zones | `web/marks.js`, and `useMarks()` in `web/offline.js` for what they do to a plan |
| Ride, then walk | `web/walkon.js`, and `planBy()` in `web/offline.js`; `python test/page.py --marks` checks both |
| The turn arrow | `web/turns.js`, and `arrow()` in `RideService.java` for the notification |
| Spoken turns | `say()` calls in `web/maps.js`, spoken by `MainActivity` |
| Costs | `pipeline/costs.py` (see [routing.md](routing.md)) |
| GPS and recording | `MainActivity.java`, `RideService.java` |
| Downloads and updates | `Data.java`, `Updater.java`, `Fetch.java` (the background jobs and their notifications) |

## Style

British English in everything the app says. Code is kept compact, with a comment on anything that isn't obvious. Each file starts by saying what it's for.
