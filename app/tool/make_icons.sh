#!/usr/bin/env bash
# Renders the launcher icons from the SVG sources in assets/icon/ (same {{ }} mark as the
# web PWA, web/tool/make_icons.sh). Needs ImageMagick 7 (`magick`). Run from app/: tool/make_icons.sh
set -euo pipefail
cd "$(dirname "$0")/.."
src=assets/icon
res=android/app/src/main/res
ios=ios/Runner/Assets.xcassets/AppIcon.appiconset

render() { # svg size out [flatten]
  if [[ ${4:-} == flat ]]; then
    magick -background '#2545D3' -density 1200 "$1" -resize "$2x$2" -flatten -alpha off -depth 8 "$3"
  else
    magick -background none -density 1200 "$1" -resize "$2x$2" -depth 8 "$3"
  fi
}

# Android: legacy icon (pre-8.0) and adaptive layers (108dp canvas) per density.
for d in mdpi:1 hdpi:1.5 xhdpi:2 xxhdpi:3 xxxhdpi:4; do
  name=${d%%:*}; f=${d##*:}
  mkdir -p "$res/mipmap-$name"
  render $src/legacy.svg "$(awk "BEGIN{print int(48*$f)}")" "$res/mipmap-$name/ic_launcher.png"
  render $src/foreground.svg "$(awk "BEGIN{print int(108*$f)}")" "$res/mipmap-$name/ic_launcher_foreground.png"
  render $src/monochrome.svg "$(awk "BEGIN{print int(108*$f)}")" "$res/mipmap-$name/ic_launcher_monochrome.png"
done

# iOS: square, opaque (the system applies its own mask).
for f in "$ios"/Icon-App-*.png; do
  base=$(basename "$f" .png); spec=${base#Icon-App-}           # e.g. 83.5x83.5@2x
  pt=${spec%%x*}; scale=${spec##*@}; scale=${scale%x}
  render $src/ios.svg "$(awk "BEGIN{print int($pt*$scale+0.5)}")" "$f" flat
done
echo "icons rendered"
