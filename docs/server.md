# Your own server

Optional. The app plans on the phone either way. A server adds:

- rides, places and planned routes synced between your devices
- the [desktop site](desktop.md) with everything on it, live, with no snapshots to send
- your own map data, with your rides already learned into it
- your history from elsewhere, where you go by the time of week, and extra address search, if you supply them

## Set up

One Python file, 3.10+, nothing to install. It needs something in front that does https and only lets your devices in. With [Tailscale](https://tailscale.com):

```sh
export MAPS_HOST=https://box.your-tailnet.ts.net:8443
python server/maps_server.py &
tailscale serve --bg --https=8443 http://127.0.0.1:8092     # never funnel: that's public
python server/maps_server.py pair
```

Scan the code, or type it in **Settings > Your own server**. For a computer, open the address and scan its code with the phone.

Tailscale's certificates put the machine's name in public logs. Rename it first if that matters.

| Setting | |
|---|---|
| `MAPS_HOST` | the https address your devices use |
| `MAPS_NAME` | what the app calls it |
| `MAPS_LISTEN` | default `127.0.0.1:8092` |
| `MAPS_STATE` | devices, places, ride summaries. Default `server/state`. Back it up |
| `MAPS_RIDES`, `MAPS_NOTES` | recordings and ratings. Default inside `MAPS_STATE` |
| `MAPS_DATA` | map data, see below |
| `MAPS_FEED` | your extras, see below |
| `MAPS_PLUGIN` | a Python file with `search(q, near)`, for addresses the phone hasn't got |

## Map data

```sh
python server/publish.py out/data/london published     # then MAPS_DATA=published
```

Phones fetch what's changed, on Wi-Fi. Cities it doesn't have still come from the releases.

If you work out costs from your own rides, set bit 7 of `bits` on every edge you haven't been down ([format](data-format.md)). That tells the app the pack has your rides in it, so the phone doesn't learn from them too. Between publishes, send only what's changed:

```sh
python server/learned.py published/london-pack.json newer/pack.json feed/learned-london.bin
```

## Extras

Put any of these in `MAPS_FEED`. They're reread when they change.

| File | |
|---|---|
| `history.json` | `[{ "id", "t" (ms), "secs", "metres", "mode", "from", "to", "a": [lat, lon], "b", "line": [[lon, lat], ...] }]`. `mode`: cycle, walk, run, train, bus, car... |
| `week.json` | `{ "places": [{ "lat", "lon", "name", "week": [168 hours, from Monday 00:00] }] }` |
| `saved.json` | `{ "places": [{ "name", "cat", "lat", "lon" }] }` |
| `learned-<city>.bin` | from `learned.py` |

## Privacy

- **The server sees everything:** rides, places and ratings are stored as plain files. Encrypt the disk.
- **Getting in** takes a one-off code, or a yes from a phone that's already in. Each device has its own token, kept as a hash.
- **Lost a device?** Take it off in **Settings > Your own server > Connected devices**, or with `maps_server.py remove`.
- **The phone** only talks to the address you connected, only over https. The page never sees the token.
- **Searches aren't logged.** Debug logs aren't sent unless you turn that on.
- **Disconnecting** leaves your rides in both places. Delete the server's folder to clear its copy.

## Develop

```sh
python tools/serve.py &
python test/server.py --city london          # --api for the server alone
```

| File | |
|---|---|
| `server/maps_server.py` | the server |
| `web/server.js` | sync, merging, settings |
| `Server.java` | the phone's connection, uploads, files it keeps |
| `server/page/` | the door: letting a computer in |
