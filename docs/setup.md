# Setting up your own

From a fork of this repo to the app on your phone. You'll need a GitHub account and an Android phone with Android 13 or newer. Nothing runs on your own computer except, once, the command that makes the signing key (and that can be done in GitHub's own Codespaces if you'd rather).

## 1. Fork

Fork this repo on GitHub (the **Fork** button, top right). Everything below happens in your fork.

GitHub turns off workflows in new forks until you say so: open the **Actions** tab of your fork and press the green button to enable them.

## 2. A signing key

Android only installs an update over an app signed with the same key. The Release workflow signs the app with a key you keep in two of your repo's secrets.

**The quick way**, on a computer with Java (17 or newer) and the [GitHub CLI](https://cli.github.com) logged in:

```sh
git clone https://github.com/YOU/maps && cd maps
tools/make-key.sh
```

It makes `~/maps-release.jks` and `~/maps-release.jks.pass` (its password), and stores both as secrets on your fork. Keep those two files somewhere safe, outside the repo: if they're lost, you'll need a new key, and phones will have to uninstall and reinstall the app once.

**By hand**, if you'd rather:

```sh
keytool -genkeypair -keystore maps-release.jks -storetype PKCS12 -alias maps \
  -keyalg RSA -keysize 4096 -validity 10000 -dname "CN=maps"
base64 -w0 maps-release.jks     # on a Mac: base64 -i maps-release.jks
```

Then in your fork: **Settings**, **Secrets and variables**, **Actions**, **New repository secret**, twice:

| Name | Value |
|---|---|
| `MAPS_KEYSTORE_B64` | the base64 text of the key |
| `MAPS_STORE_PASS` | the password you gave keytool |

The key's alias must be `maps`, and its password the same as the keystore's (keytool's default).

## 3. Your cities

Each file in [`regions/`](../regions) is a city in the app. Add yours on GitHub or in your clone, and delete any you don't want. [docs/regions.md](regions.md) explains how to pick the extract and, if it's big, how to cut it down to a box.

You may want to look at [`taste.json`](../taste.json) too. It's set up for someone who likes quiet streets and bike lanes and doesn't mind a few extra minutes for them. [docs/routing.md](routing.md) explains each number.

## 4. The maps, then the app

**Actions**, **Cities**, **Run workflow**. It makes the map of every city in `regions/`, up to six at a time, or only the ones you name. A big city takes about 5 minutes. First it downloads the OpenStreetMap extracts. If that stops with *Geofabrik can't be reached*, choose **Re-run jobs**: it refuses some of GitHub's machines, and the next one will probably do. Then for each city it:

1. builds the routing and search data,
2. cuts the map tiles for the region out of the Protomaps world map,
3. checks that it plans and searches, and
4. publishes it as a release called *Map of (your city)*. Once they're all done it updates the list the app reads, in the release called *The list of cities*.

If one city fails, the others are still published, and the list keeps that city's last map.

Then **Release**, **Run workflow**. It builds the app, signed with your key, and publishes it as *Build N*, with `maps.apk`. If it stops at **Signing key**, the secrets from step 2 aren't there (check their names). If it stops at **The cities**, run Cities first.

Anything else: open the failed step to see why, and see [Troubleshooting](#troubleshooting).

Old releases are tidied away: the newest three of the app and two of each map are kept. Leave the one called `cities` alone.

## 5. Install it

On the phone, open your fork's **Releases** page (`https://github.com/YOU/maps/releases/latest`) and tap **maps.apk**. Android asks whether your browser may install apps: allow it, then install.

Open **maps**. It offers to download the map for your city, and asks for your location. Wi-Fi is best: it's a couple of hundred MB for a big city. You can leave the app while it downloads: a notification shows how far it's got, with a **Stop** button. Once it's done, everything works with no signal.

Android may warn that the app is from an unknown developer, or offer to scan it with Play Protect: that's because it doesn't come from the Play Store. Scanning it is fine.

## 6. Updates

**The app** updates itself from your releases. The first time there's a newer build, it asks to be allowed to install apps (Settings in the app shows this too). After that, a new build goes on when you next leave the app, never during a ride.

**The map data** is checked when the app opens. A newer one downloads in the background on Wi-Fi, only the files that changed (off Wi-Fi it waits, or tap **Download now**), and goes on the next time the app opens (or straight away from Settings, **Map data**, **Use it now**).

The maps and the app are published separately. Changed `web/` or `android/`? Run **Release**. Changed `regions/`, `pipeline/` or `taste.json`? Run **Cities**. If a change needs both, run Cities first.

**Cities** also runs by itself on the 2nd of each month. To stop that, take out the `schedule:` lines in [`.github/workflows/cities.yml`](../.github/workflows/cities.yml). (GitHub pauses schedules in a repo with no activity for 60 days, and emails you first.)

## More than one person, or more than one city

Each fork builds an app with its own id (`io.github.<owner>.maps`), so builds from two different forks can sit side by side on one phone. One app can have several cities: see [regions.md](regions.md).

## Troubleshooting

**The workflow fails at "Routing and search data" with "no streets found".** The extract or the box in the city's file doesn't cover anywhere: check the link opens, and that the box is `[west, south, east, north]`, longitude first.

**It fails at "Map tiles".** The Protomaps build server was busy or moved: run it again later. The tools need `https://build.protomaps.com` and `https://build-metadata.protomaps.dev`.

**The app says the map data didn't download.** Settings, Map data, shows the last error. A failed download picks up where it stopped when you try again.

**"App not installed" when updating by hand.** The new build was signed with a different key from the one on the phone. Uninstall the old one first (your rides are kept only on the phone, so share any you want as GPX before you do).

**Spoken turns are in the wrong language.** Set `voice` in the city's file in `regions/` (such as `es-ES` or `ca-ES`), and check the phone has that voice: Android Settings, System, Languages, Text-to-speech output.

**Something else.** In the app: Settings, Debug log, Share. The log says what the app did and why. It can include places you searched for or planned to, so look through it before sharing it with anyone.
