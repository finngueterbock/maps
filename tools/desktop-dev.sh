#!/bin/sh
# The desktop site on this computer, with the cities built in out/data (or the folder given): http://localhost:8787
set -e
cd "$(dirname "$0")/../desktop"; data=$(cd "${1:-../out/data}" 2>/dev/null || cd "../${1:-out/data}"; pwd); state=../.cache/desktop; mkdir -p ../.cache
wr() { npx --yes wrangler@4 "$@"; }
export WRANGLER_SEND_METRICS=false
python3 ../tools/desktop_files.py "$data" ../.cache/cities.json | while IFS="$(printf '\t')" read -r key file; do wr r2 object put "maps-data/$key" --file "$file" --local --jurisdiction eu --persist-to "$state" >/dev/null 2>&1 </dev/null || { echo "couldn't add $key" >&2; exit 1; }; done
wr dev --port 8787 --persist-to "$state"
