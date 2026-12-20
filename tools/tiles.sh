#!/bin/sh
# Cuts the map tiles for the region out of the latest Protomaps world build, into out/data/map.pmtiles.
#   tools/tiles.sh [data dir]
# Needs the pmtiles tool (https://github.com/protomaps/go-pmtiles/releases) on the PATH, and the data built first
# (pipeline/build.py writes the region's box to region.json). Only the tiles inside the box are downloaded.
set -eu
DATA=${1:-out/data}
command -v pmtiles >/dev/null || { echo "pmtiles not found: get it from https://github.com/protomaps/go-pmtiles/releases" >&2; exit 1; }
BBOX=$(python3 -c "import json,sys; b=json.load(open(sys.argv[1]))['bbox']; print(','.join(str(x) for x in b))" "$DATA/region.json")
ZOOM=$(python3 -c "import json,sys; print(json.load(open(sys.argv[1])).get('tiles_maxzoom', 15))" "$DATA/region.json")
# the newest daily build Protomaps lists (they keep the last few)
BUILD=$(curl -fsS https://build-metadata.protomaps.dev/builds.json | python3 -c "import json,sys; print(sorted(b['key'] for b in json.load(sys.stdin))[-1])")
echo "tiles from $BUILD for $BBOX, zoom 0 to $ZOOM"
pmtiles extract "https://build.protomaps.com/$BUILD" "$DATA/map.pmtiles" --bbox="$BBOX" --maxzoom="$ZOOM" --download-threads=4
ls -la "$DATA/map.pmtiles"
