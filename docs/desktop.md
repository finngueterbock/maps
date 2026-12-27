# Desktop site

The app's page in a browser, minus the riding: rides, stats, planning, GPX in and out.

- **Phone to computer:** the site shows a QR code. Scan it, tap Send. Rides, saved places, learned taste and settings go over once.
- **Computer to phone:** plan a route, click Send to phone, scan. The route is in the code.

## Set up

Needs a domain on Cloudflare, `gh` and Node.

1. In `desktop/wrangler.jsonc`, set `routes` to your address, `FIRST_CITY` to a city's slug, and `APPS` to your app's id and signing key. To get the key's SHA-256:
   ```sh
   keytool -list -v -keystore ~/maps-release.jks | grep SHA256
   ```
2. Log in and deploy:
   ```sh
   npx wrangler login
   tools/deploy-desktop.sh
   ```
3. Tell the app where it is, then run the **Release** workflow:
   ```sh
   gh variable set MAPS_WEB -b https://maps.example.org
   ```

After later releases, or when there are newer maps, run `tools/deploy-desktop.sh` again. For changes to the page only, add `--page`. It puts every city online: for only some, `CITIES="london cardiff" tools/deploy-desktop.sh`.

## Privacy

- The snapshot is encrypted on the phone with AES-256-GCM. The key is only in the QR code, after the `#`, so it never reaches the server.
- The server holds the encrypted copy until the browser collects it, 10 minutes at most. One upload per code.
- Only the browser that made the code can collect it.
- Rides are then stored unencrypted in that browser. **Settings > Clear this browser** removes them.
- The app only uploads to the address it was built with, and asks first.
- Cloudflare can see IP addresses, upload sizes and times, and which map tiles load. Planning and search run in the browser.
- As with any web app, whoever controls the hosting could change the page. Lock down the Cloudflare account.

## Develop

```sh
tools/desktop-dev.sh          # http://localhost:8787, with out/data
python tools/serve.py &       # the phone's page, for the test
python test/desktop.py --city london
```

| File | |
|---|---|
| `desktop/worker.js` | map data, the relay, app links |
| `web/link.js` | snapshot, encryption, route codes (both sides) |
| `web/desk.js` | desktop layout and tools |
| `web/deskphone.js` | stands in for the Android bridge, stores rides |
| `Link.java` | scanned links, the upload |
