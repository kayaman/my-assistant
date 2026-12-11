#!/usr/bin/env bash
# Renders the PWA's PNG icons from the SVG sources in public/ (the mark: a highlighted blank between two braces, same geometry
# as app/assets/icon/*.svg). Needs ImageMagick 7 (`magick`). Run from web/: tool/make_icons.sh
set -euo pipefail
cd "$(dirname "$0")/.."
pub=public

render() { # svg size out [flat]
  if [[ ${4:-} == flat ]]; then
    magick -background '#1A2DB8' -density 1200 "$1" -resize "$2x$2" -flatten -alpha off -depth 8 "$3"
  else
    magick -background none -density 1200 "$1" -resize "$2x$2" -depth 8 "$3"
  fi
}

render $pub/icon.svg 192 $pub/pwa-192x192.png
render $pub/icon.svg 512 $pub/pwa-512x512.png
render $pub/maskable.svg 512 $pub/maskable-512x512.png
# iOS rounds the corners itself and shows transparency as black: square and opaque.
render $pub/maskable.svg 180 $pub/apple-touch-icon.png flat
echo "icons rendered"
