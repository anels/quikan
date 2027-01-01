#!/bin/sh
# Builds quikan in Release and packages it as a distributable DMG with the
# usual drag-to-Applications layout.
set -eu

PROJECT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$PROJECT_DIR"

VERSION="$(plutil -extract CFBundleShortVersionString raw quikan/Info.plist -o -)"
APP="build/Build/Products/Release/quikan.app"
DMG="build/quikan-${VERSION}.dmg"

# Stages the app next to an Applications link and builds the image.
package_dmg() {
    rm -rf build/dmgroot
    mkdir -p build/dmgroot
    cp -R "$APP" build/dmgroot/
    ln -s /Applications build/dmgroot/Applications

    rm -f "$DMG"
    hdiutil create -volname "quikan" -srcfolder build/dmgroot -format UDZO -ov "$DMG"
}

# Notarization rejects a build carrying the automatically injected
# get-task-allow entitlement, so its injection is always switched off here.
CODE_SIGN_INJECT_BASE_ENTITLEMENTS=NO xcodebuild build \
    -project quikan.xcodeproj \
    -scheme quikan \
    -configuration Release \
    -derivedDataPath build

# Signing needs a Developer ID and a notarytool Keychain profile
# (xcrun notarytool store-credentials). Without QUIKAN_NOTARY_PROFILE the DMG
# is unsigned and Gatekeeper warns on other Macs.
NOTARY_PROFILE="${QUIKAN_NOTARY_PROFILE:-}"
if [ -n "$NOTARY_PROFILE" ]; then
    echo "Signing $APP ..."
    xcrun codesign --force --options runtime --timestamp \
        --sign "${QUIKAN_CODESIGN_IDENTITY:?set QUIKAN_CODESIGN_IDENTITY with QUIKAN_NOTARY_PROFILE}" \
        "$APP"

    package_dmg

    echo "Notarizing $DMG ..."
    xcrun notarytool submit "$DMG" --keychain-profile "$NOTARY_PROFILE" --wait
    xcrun stapler staple "$DMG"
else
    package_dmg
    echo "Skipping codesign/notarize: set QUIKAN_NOTARY_PROFILE and QUIKAN_CODESIGN_IDENTITY to enable."
fi
rm -rf build/dmgroot

echo "Created $DMG"
