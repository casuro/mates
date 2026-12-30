#!/bin/bash
# Builds MatesMac.app, Wingmate's engine: the Swift helper and its Python brain.
#   native/mac/build.sh [folder]     default: native/mac/out
# Needs the Command Line Tools (Swift 6.2) and uv. Downloads only FluidAudio by its commit, the packages in brain/requirements.txt, each by its hash
# (and Python itself through uv, when this Mac does not have that version).
# SIGN_ID="Developer ID Application: ..." picks the signature; without it the only Developer ID here, else ad hoc.
# TIMESTAMP=1 makes a release: with Apple's timestamp, and heard only by the app it belongs to, signed by the same team (Owner.swift).
# APP_ID is that app's identifier, by default the one in package.json.
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
OUT="${1:-$HERE/out}"
WORK="${WORK:-$HERE/.build}"
PYTHON=3.12.13
mkdir -p "$OUT" "$WORK"
APP="$OUT/MatesMac.app"

echo "helper"
FOR=()
if [ "${TIMESTAMP:-}" = 1 ]; then
  plutil -extract build.appId raw -o "$WORK/app-id" "$HERE/../../package.json"
  if [ -n "${APP_ID:-}" ]; then printf '%s' "$APP_ID" > "$WORK/app-id"; fi
  FOR=(-Xlinker -sectcreate -Xlinker __TEXT -Xlinker __mates_app -Xlinker "$WORK/app-id")
fi
rm -f "$WORK"/swift/*/release/MatesMac  # linked anew: a changed app-id alone would not do it
swift build --package-path "$HERE" --scratch-path "$WORK/swift" -c release --product MatesMac -j 4 -q ${FOR[@]+"${FOR[@]}"}
BIN="$(swift build --package-path "$HERE" --scratch-path "$WORK/swift" -c release --show-bin-path)"
rm -rf "${OUT:?}/MatesMac.app"
mkdir -p "$APP/Contents/MacOS" "$APP/Contents/Resources"
cp "$BIN/MatesMac" "$APP/Contents/MacOS/MatesMac"
strip -x "$APP/Contents/MacOS/MatesMac"
cp "$HERE/Info.plist" "$APP/Contents/Info.plist"
cp "${ICON:-$HERE/../../build/icon.icns}" "$APP/Contents/Resources/icon.icns"
cp "$HERE/LICENSE.freefall" "$APP/Contents/Resources/"
cp "$WORK/swift/checkouts/FluidAudio/LICENSE" "$APP/Contents/Resources/LICENSE.FluidAudio"
cp "$WORK/swift/checkouts/FluidAudio/ThirdPartyLicenses/fastcluster-LICENSE.md" "$APP/Contents/Resources/LICENSE.fastcluster"

echo "brain"
BRAIN="$APP/Contents/Resources/brain"
FROM="$(uv python find --managed-python "$PYTHON" 2>/dev/null || { uv python install "$PYTHON" >&2; uv python find --managed-python "$PYTHON"; })"
FROM="$(dirname "$(dirname "$(realpath "$FROM")")")"
mkdir -p "$BRAIN/bin" "$BRAIN/lib"
cp "$FROM/bin/python3.12" "$BRAIN/bin/python3"
rsync -a --exclude __pycache__ --exclude site-packages --exclude test --exclude idlelib --exclude tkinter --exclude turtledemo \
  --exclude ensurepip --exclude lib2to3 --exclude pydoc_data --exclude 'config-*' --exclude 'turtle.py' --exclude '_tkinter*' \
  --exclude curses --exclude '_curses*' --exclude dbm --exclude venv --exclude unittest \
  --exclude '_test*' --exclude 'xxlimited*' "$FROM/lib/python3.12" "$BRAIN/lib/"
SITE="$BRAIN/lib/python3.12/site-packages"
mkdir -p "$SITE"
uv pip install -q --python "$FROM/bin/python3.12" --target "$SITE" --no-deps --require-hashes --only-binary :all: -r "$HERE/brain/requirements.txt"
rm -rf "${SITE:?}/bin" "${SITE:?}/.lock"
rsync -a --exclude __pycache__ "$HERE/brain/freefall" "$SITE/"
# Pillow: pictures are JPEG and PNG, nothing else.
for part in avif webp imagingft imagingcms imagingtk; do rm -f "${SITE:?}"/PIL/_$part.*so; done
for lib in avif webp sharpyuv freetype harfbuzz lcms2 brotli png16; do rm -f "${SITE:?}"/PIL/.dylibs/lib$lib*.dylib; done
find "${SITE:?}" \( -name '*.pyi' -o -name '*.h' \) -delete
strip -x "$BRAIN/bin/python3" 2>/dev/null
codesign --force --sign - "$BRAIN/bin/python3" 2>/dev/null
# Compiled now: a signed app must not change when it runs.
"$BRAIN/bin/python3" -I -m compileall -q --invalidation-mode unchecked-hash "$BRAIN/lib/python3.12"

echo "signature"
if [ -z "${SIGN_ID:-}" ]; then
  SIGN_ID="$(security find-identity -v -p codesigning | sed -n 's/.*\([0-9A-F]\{40\}\) "Developer ID Application.*/\1/p' | head -1)"
fi
SIGN_ID="${SIGN_ID:--}"
HOW=(--force --sign "$SIGN_ID" --timestamp=none)
if [ "${TIMESTAMP:-}" = 1 ]; then HOW=(--force --sign "$SIGN_ID" --timestamp); fi
if [ "$SIGN_ID" != - ]; then HOW+=(--options runtime); fi  # ad hoc, Python could not load its own parts under it
find "$BRAIN" -type f \( -name '*.so' -o -name '*.dylib' -o -name python3 \) -print0 \
  | xargs -0 codesign "${HOW[@]}" 2>/dev/null
codesign "${HOW[@]}" --entitlements "$HERE/entitlements.plist" "$APP" 2>/dev/null
codesign --verify --strict --deep "$APP"
codesign -dv "$APP" 2>&1 | grep -E '^(Identifier|TeamIdentifier)'
du -sh "$APP"
# macOS lists it under Accessibility only when it knows of it, and nobody opens it in the Finder.
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP" || true
