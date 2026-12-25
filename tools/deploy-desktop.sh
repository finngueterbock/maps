#!/bin/sh
# Puts the desktop site online, with the map data from the latest release. Run it again after a release. See docs/desktop.md.
#   tools/deploy-desktop.sh           the site, and any map data that's newer
#   tools/deploy-desktop.sh --page    just the site
set -e; export WRANGLER_HIDE_BANNER=true
cd "$(dirname "$0")/.."; repo=${MAPS_REPO:-$(gh repo view --json nameWithOwner -q .nameWithOwner)}; tmp=.cache/desktop-deploy; mkdir -p "$tmp"
wr() { (cd desktop && npx --yes wrangler@4 "$@"); }
if [ "$1" != --page ]; then
  wr r2 bucket info maps-data --jurisdiction eu >/dev/null 2>&1 || wr r2 bucket create maps-data --jurisdiction eu --update-config=false
  wr r2 object get maps-data/cities.json --file "../$tmp/live.json" --remote --jurisdiction eu >/dev/null 2>&1 || echo '[]' > "$tmp/live.json"
  for slug in $(gh release view -R "$repo" --json assets -q '.assets[].name' | sed -n 's/-region\.json$//p'); do
    mkdir -p "$tmp/$slug"; gh release download -R "$repo" -p "$slug-region.json" -O "$tmp/$slug/region.json" --clobber
    if python3 tools/desktop_files.py --same "$tmp/$slug/region.json" "$tmp/live.json"; then echo "$slug: up to date"; continue; fi
    echo "$slug: downloading"; for f in $(gh release view -R "$repo" --json assets -q '.assets[].name' | grep "^$slug-"); do gh release download -R "$repo" -p "$f" -O "$tmp/$slug/${f#"$slug"-}" --clobber; done
  done
  python3 tools/desktop_files.py "$tmp" "$tmp/cities.json" "$tmp/live.json" > "$tmp/list"
  while IFS="$(printf '\t')" read -r key file; do echo "  $key"; wr r2 object put "maps-data/$key" --file "$file" --remote --jurisdiction eu >/dev/null </dev/null; done < "$tmp/list"
fi
wr deploy
