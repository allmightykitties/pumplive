#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT_DIR"

if ! command -v java >/dev/null 2>&1; then
  echo "Error: Java (JDK 17+) not found in PATH." >&2
  exit 1
fi

SDK_DIR="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/Library/Android/sdk}}"
if [[ ! -d "$SDK_DIR" && ! -f "$ROOT_DIR/local.properties" ]]; then
  echo "Error: Android SDK not found. Set ANDROID_HOME or create local.properties (sdk.dir=...)." >&2
  exit 1
fi

if [[ ! -f "$ROOT_DIR/local.properties" && -d "$SDK_DIR" ]]; then
  echo "sdk.dir=$SDK_DIR" > "$ROOT_DIR/local.properties"
fi

GRADLE_CMD="./gradlew"
if [[ ! -x "$GRADLE_CMD" ]]; then
  if command -v gradle >/dev/null 2>&1; then
    GRADLE_CMD="gradle"
  else
    echo "Error: ./gradlew wrapper not found and system gradle is unavailable." >&2
    exit 1
  fi
fi

EXTRA_PROPS=()
if [[ -n "${WIDGET_API_KEY:-}" ]]; then
  EXTRA_PROPS+=("-PwidgetApiKey=${WIDGET_API_KEY}")
fi

echo "[1/3] Running JVM unit tests..."
"$GRADLE_CMD" testDebugUnitTest "${EXTRA_PROPS[@]}"

mkdir -p "$ROOT_DIR/dist"
OUT_APK="$ROOT_DIR/dist/PumpLive-Android.apk"

if [[ -n "${KEYSTORE_PATH:-}" && -f "${KEYSTORE_PATH}" ]]; then
  echo "[2/3] Building signed release APK..."
  "$GRADLE_CMD" assembleRelease "${EXTRA_PROPS[@]}" \
    "-Pandroid.injected.signing.store.file=${KEYSTORE_PATH}" \
    "-Pandroid.injected.signing.store.password=${KEYSTORE_PASSWORD:-}" \
    "-Pandroid.injected.signing.key.alias=${KEY_ALIAS:-}" \
    "-Pandroid.injected.signing.key.password=${KEY_PASSWORD:-}"
  SRC_APK="$ROOT_DIR/app/build/outputs/apk/release/app-release.apk"
else
  echo "[2/3] Building installable debug APK..."
  "$GRADLE_CMD" assembleDebug "${EXTRA_PROPS[@]}"
  SRC_APK="$ROOT_DIR/app/build/outputs/apk/debug/app-debug.apk"
fi

cp "$SRC_APK" "$OUT_APK"
SIZE_STR="$(ls -lh "$OUT_APK" | awk '{print $5}')"

echo "[3/3] Build complete: $OUT_APK ($SIZE_STR)"
echo ""
echo "Install via ADB:"
echo "  adb install -r \"$OUT_APK\""
echo "Or share dist/PumpLive-Android.apk directly via Telegram/WhatsApp to sideload."
