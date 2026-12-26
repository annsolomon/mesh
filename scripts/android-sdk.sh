#!/usr/bin/env bash
# Installs the Android SDK (no sudo) and builds + tests the NEXA APK.
# Works in Codespaces and on any Linux/macOS machine with JDK 17+.
#
#   bash scripts/android-sdk.sh            # SDK + unit tests + debug APK
#   bash scripts/android-sdk.sh release    # also builds the release APK
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
export ANDROID_HOME="${ANDROID_HOME:-$HOME/android-sdk}"
export ANDROID_SDK_ROOT="$ANDROID_HOME"
CMDLINE_VERSION=11076708
PLATFORM="platforms;android-34"
BUILD_TOOLS="build-tools;34.0.0"

JAVA_MAJOR="$(java -version 2>&1 | sed -n 's/.*version "\([0-9]*\).*/\1/p' | head -1)"
if [ -z "$JAVA_MAJOR" ] || [ "$JAVA_MAJOR" -lt 17 ]; then
  echo "JDK 17 or newer is required (found: $(java -version 2>&1 | head -1))"; exit 1
fi

if [ ! -x "$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager" ]; then
  echo "▸ downloading Android command-line tools"
  os=linux; [ "$(uname)" = "Darwin" ] && os=mac
  tmp="$(mktemp -d)"
  curl -fsSL "https://dl.google.com/android/repository/commandlinetools-${os}-${CMDLINE_VERSION}_latest.zip" -o "$tmp/tools.zip"
  mkdir -p "$ANDROID_HOME/cmdline-tools"
  unzip -q "$tmp/tools.zip" -d "$tmp"
  rm -rf "$ANDROID_HOME/cmdline-tools/latest"
  mv "$tmp/cmdline-tools" "$ANDROID_HOME/cmdline-tools/latest"
  rm -rf "$tmp"
fi
SDKMANAGER="$ANDROID_HOME/cmdline-tools/latest/bin/sdkmanager"

echo "▸ installing SDK packages"
yes | "$SDKMANAGER" --licenses > /dev/null || true
"$SDKMANAGER" --install "platform-tools" "$PLATFORM" "$BUILD_TOOLS" > /dev/null

echo "sdk.dir=$ANDROID_HOME" > "$ROOT/NexaApp/local.properties"

# In a Codespace, bake the forwarded server URL into the APK (still changeable in Settings).
if [ -z "${NEXA_API_URL:-}" ] && [ -n "${CODESPACE_NAME:-}" ]; then
  export NEXA_API_URL="https://${CODESPACE_NAME}-8080.${GITHUB_CODESPACES_PORT_FORWARDING_DOMAIN:-app.github.dev}"
fi
echo "▸ default server baked into the APK: ${NEXA_API_URL:-http://10.0.2.2:8080}"

cd "$ROOT/NexaApp"
chmod +x gradlew
tasks=(testDebugUnitTest assembleDebug)
[ "${1:-}" = "release" ] && tasks+=(assembleRelease)
./gradlew --no-daemon "${tasks[@]}"

mkdir -p dist
cp app/build/outputs/apk/debug/*.apk dist/nexa-dev.apk
[ "${1:-}" = "release" ] && cp app/build/outputs/apk/release/*.apk dist/nexa.apk
echo ""
echo "  APK: NexaApp/dist/$(ls dist)"
echo "  Download it from the Explorer (right-click → Download) and install on a phone."
