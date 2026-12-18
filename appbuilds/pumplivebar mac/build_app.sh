#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT_DIR"

APP_NAME="PumpLiveBar"
BUNDLE_ID="com.pumplivetracker.bar"
VERSION="1.0.0"
DIST_DIR="$ROOT_DIR/dist"
APP_BUNDLE="$DIST_DIR/$APP_NAME.app"
CONTENTS_DIR="$APP_BUNDLE/Contents"
MACOS_DIR="$CONTENTS_DIR/MacOS"
RESOURCES_DIR="$CONTENTS_DIR/Resources"
ICONSET_DIR="$DIST_DIR/AppIcon.iconset"
ZIP_PATH="$DIST_DIR/$APP_NAME-macOS.zip"
DMG_PATH="$DIST_DIR/$APP_NAME.dmg"
DMG_STAGE="$DIST_DIR/dmg_staging"

echo "[1/6] Injecting build-time AppConfig.swift..."
WIDGET_KEY_ESCAPED="${WIDGET_API_KEY:-}"
WIDGET_KEY_ESCAPED="${WIDGET_KEY_ESCAPED//\\/\\\\}"
WIDGET_KEY_ESCAPED="${WIDGET_KEY_ESCAPED//\"/\\\"}"
cat > "$ROOT_DIR/Sources/PumpLiveBar/AppConfig.swift" <<EOF
import Foundation

public enum AppConfig {
    public static let defaultServerUrl = "https://pumplive.dorkstargames.com"
    public static let buildWidgetApiKey = "$WIDGET_KEY_ESCAPED"
}
EOF

echo "[2/6] Building release binary..."
swift build -c release

BIN_PATH="$(swift build -c release --show-bin-path)/$APP_NAME"
if [[ ! -f "$BIN_PATH" ]]; then
  echo "Error: Release binary not found at $BIN_PATH" >&2
  exit 1
fi

echo "[3/6] Assembling $APP_NAME.app bundle..."
rm -rf "$APP_BUNDLE" "$ICONSET_DIR" "$ZIP_PATH" "$DMG_PATH" "$DMG_STAGE"
mkdir -p "$MACOS_DIR" "$RESOURCES_DIR" "$ICONSET_DIR"
cp "$BIN_PATH" "$MACOS_DIR/$APP_NAME"
chmod +x "$MACOS_DIR/$APP_NAME"

echo "[4/6] Generating vector AppIcon.icns..."
swift - "$ICONSET_DIR" <<'SWIFT'
import AppKit
import Foundation

let outDir = CommandLine.arguments[1]
let sizes: [(Int, String)] = [
    (16, "icon_16x16.png"),
    (32, "icon_16x16@2x.png"),
    (32, "icon_32x32.png"),
    (64, "icon_32x32@2x.png"),
    (128, "icon_128x128.png"),
    (256, "icon_128x128@2x.png"),
    (256, "icon_256x256.png"),
    (512, "icon_256x256@2x.png"),
    (512, "icon_512x512.png"),
    (1024, "icon_512x512@2x.png")
]

for (px, name) in sizes {
    let rep = NSBitmapImageRep(
        bitmapDataPlanes: nil,
        pixelsWide: px,
        pixelsHigh: px,
        bitsPerSample: 8,
        samplesPerPixel: 4,
        hasAlpha: true,
        isPlanar: false,
        colorSpaceName: .deviceRGB,
        bytesPerRow: 0,
        bitsPerPixel: 0
    )!
    rep.size = NSSize(width: px, height: px)
    NSGraphicsContext.saveGraphicsState()
    NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)

    let rect = NSRect(x: 0, y: 0, width: px, height: px)
    let corner = CGFloat(px) * 0.22
    let bgPath = NSBezierPath(roundedRect: rect.insetBy(dx: CGFloat(px) * 0.04, dy: CGFloat(px) * 0.04), xRadius: corner, yRadius: corner)
    let grad = NSGradient(colors: [
        NSColor(calibratedRed: 0.05, green: 0.08, blue: 0.13, alpha: 1.0),
        NSColor(calibratedRed: 0.09, green: 0.15, blue: 0.22, alpha: 1.0)
    ])!
    grad.draw(in: bgPath, angle: -45)

    let center = NSPoint(x: CGFloat(px) / 2, y: CGFloat(px) / 2)
    let ringRadius = CGFloat(px) * 0.28
    let ring = NSBezierPath(ovalIn: NSRect(
        x: center.x - ringRadius,
        y: center.y - ringRadius,
        width: ringRadius * 2,
        height: ringRadius * 2
    ))
    ring.lineWidth = max(2, CGFloat(px) * 0.065)
    NSColor(calibratedRed: 0.06, green: 0.73, blue: 0.51, alpha: 0.95).setStroke()
    ring.stroke()

    let dotR = CGFloat(px) * 0.10
    let dot = NSBezierPath(ovalIn: NSRect(
        x: center.x - dotR,
        y: center.y - dotR,
        width: dotR * 2,
        height: dotR * 2
    ))
    NSColor(calibratedRed: 0.22, green: 0.74, blue: 0.97, alpha: 1.0).setFill()
    dot.fill()

    NSGraphicsContext.restoreGraphicsState()
    if let png = rep.representation(using: .png, properties: [:]) {
        try png.write(to: URL(fileURLWithPath: outDir).appendingPathComponent(name))
    }
}
SWIFT

iconutil -c icns "$ICONSET_DIR" -o "$RESOURCES_DIR/AppIcon.icns"
rm -rf "$ICONSET_DIR"

cat > "$CONTENTS_DIR/Info.plist" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>en</string>
  <key>CFBundleExecutable</key>
  <string>$APP_NAME</string>
  <key>CFBundleIconFile</key>
  <string>AppIcon</string>
  <key>CFBundleIdentifier</key>
  <string>$BUNDLE_ID</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>$APP_NAME</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>$VERSION</string>
  <key>CFBundleVersion</key>
  <string>1</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
EOF

echo "[5/6] Ad-hoc signing $APP_NAME.app..."
codesign --force --deep --sign - "$APP_BUNDLE"

echo "[6/6] Packaging $DMG_PATH and $ZIP_PATH..."
ditto -c -k --sequesterRsrc --keepParent "$APP_BUNDLE" "$ZIP_PATH"

mkdir -p "$DMG_STAGE"
ditto "$APP_BUNDLE" "$DMG_STAGE/$APP_NAME.app"
ln -s /Applications "$DMG_STAGE/Applications"
hdiutil create -volname "$APP_NAME" -srcfolder "$DMG_STAGE" -ov -format UDZO "$DMG_PATH"
rm -rf "$DMG_STAGE"

echo ""
echo "Build complete:"
echo "  App: $APP_BUNDLE"
echo "  DMG: $DMG_PATH"
echo "  Zip: $ZIP_PATH"
echo ""
echo "First-open instructions for unsigned app (if Gatekeeper warns):"
echo "  Option A (GUI): Right-click PumpLiveBar.app -> Open -> Open"
echo "  Option B (CLI): xattr -cr \"/Applications/PumpLiveBar.app\" && open \"/Applications/PumpLiveBar.app\""
