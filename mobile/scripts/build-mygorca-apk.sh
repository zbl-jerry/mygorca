#!/usr/bin/env bash
set -euo pipefail
set +x
umask 077

root=$(cd "$(dirname "$0")/../.." && pwd)
keys="$HOME/.android/mygorca"
sdk=${ANDROID_HOME:-${ANDROID_SDK_ROOT:?Set ANDROID_HOME to the Android SDK directory}}
tools="$sdk/build-tools/${ANDROID_BUILD_TOOLS:-37.0.0}"
keytool="${JAVA_HOME:+$JAVA_HOME/bin/}keytool"
export ORCA_BACKGROUND_LAUNCH=1 ORCA_SELF_HOSTED=1 EXPO_NO_TELEMETRY=1 EXPO_NO_DOTENV=1 NODE_ENV=production CI=1
unset ORCA_ANDROID_GOOGLE_SERVICES_FILE

fcm=''
if [[ "${1:-}" == --with-fcm ]]; then
  fcm=$(node -e 'process.stdout.write(require("node:fs").realpathSync(process.argv[1]))' "${2:?Provide google-services.json}")
  export ORCA_ANDROID_GOOGLE_SERVICES_FILE="$fcm"
  # Validate before staging or touching signing material. Reuse the Expo config package check.
  (cd "$root/mobile" && node -e 'require("./app.config.js")({config:require("./app.json").expo})')
  shift 2
fi

case "${1:-}" in
  --init-key)
    [[ $# == 1 && -z "$fcm" ]] || exit 2
    mkdir -p "$HOME/.android"
    mkdir -m 700 "$keys"
    openssl rand -hex 32 > "$keys/release.pass"
    "$keytool" -genkeypair -noprompt -keyalg RSA -keysize 3072 -validity 10000 \
      -storetype PKCS12 -alias mygorca -dname 'CN=Mygorca Local, O=Mygorca' \
      -storepass:file "$keys/release.pass" -keystore "$keys/release.p12"
    echo "Back up $keys securely before distributing updates."
    exit 0 ;;
  --verify) [[ $# == 2 ]] || exit 2; apk=${2:?Provide the APK to verify} ;;
  '') [[ $# == 0 ]] || exit 2; apk='' ;;
  *) echo 'Usage: build-mygorca-apk.sh [--init-key | [--with-fcm google-services.json] [--verify APK]]' >&2; exit 2 ;;
esac

if [[ ! -s "$keys/release.p12" || ! -s "$keys/release.pass" ]]; then
  echo "Restore $keys from backup. Use --init-key only for a new signing identity." >&2
  exit 1
fi
certificate=$("$keytool" -exportcert -alias mygorca -keystore "$keys/release.p12" \
  -storepass:file "$keys/release.pass" | shasum -a 256 | awk '{print $1}')

if [[ -z "$apk" ]]; then
  # Keep relative pnpm links and shared source imports at the same depth as mobile/.
  stage=$(mktemp -d "$root/.mygorca-android-XXXXXXXX")
  trap 'rm -rf -- "$stage"' EXIT
  rsync -a --exclude '/android/' --exclude '/ios/' --exclude '/.expo/' --exclude '/.env*' \
    --exclude '/google-services.json' --exclude 'android/build/' --exclude '.gradle/' --exclude '.cxx/' \
    "$root/mobile/" "$stage/"
  (
    cd "$stage"
    node_modules/.bin/expo prebuild --platform android --no-install
    cd android
    archs="${MYGORCA_ANDROID_ARCHS:-arm64-v8a}"
    if grep -q '^reactNativeArchitectures=' gradle.properties 2>/dev/null; then
      sed -i.bak "s/^reactNativeArchitectures=.*/reactNativeArchitectures=$archs/" gradle.properties
      rm -f gradle.properties.bak
    else
      printf '\nreactNativeArchitectures=%s\n' "$archs" >> gradle.properties
    fi
    export ORCA_ANDROID_REQUIRE_RELEASE_SIGNING=true ORCA_ANDROID_KEY_ALIAS=mygorca
    export ORCA_ANDROID_KEYSTORE_PATH="$keys/release.p12"
    ORCA_ANDROID_KEYSTORE_PASSWORD=$(<"$keys/release.pass")
    export ORCA_ANDROID_KEYSTORE_PASSWORD ORCA_ANDROID_KEY_PASSWORD="$ORCA_ANDROID_KEYSTORE_PASSWORD"
    ./gradlew --no-daemon --max-workers="${MYGORCA_GRADLE_WORKERS:-2}" --build-cache --console=plain \
      "-PreactNativeArchitectures=$archs" \
      :app:assembleRelease
  )
  apk="$stage/android/app/build/outputs/apk/release/app-release.apk"
fi

signature=$("$tools/apksigner" verify --verbose --print-certs "$apk")
grep -Fx 'Number of signers: 1' <<< "$signature"
if [[ $(awk '/certificate SHA-256 digest:/ {print $NF}' <<< "$signature") != "$certificate" ]]; then
  echo 'APK signing certificate does not match the local key.' >&2
  exit 1
fi
echo "Signing certificate SHA-256 $certificate"
grep -E '^Verified using v2 scheme .*: true$' <<< "$signature"
grep -E '^Verified using v3 scheme .*: true$' <<< "$signature"
manifest=$("$sdk/cmdline-tools/latest/bin/apkanalyzer" manifest print "$apk")
grep -F 'package="com.mygorca.app"' <<< "$manifest"
grep -F 'android:usesCleartextTraffic="false"' <<< "$manifest"
grep -F 'android:scheme="mygorca"' <<< "$manifest"
if grep -E 'android:debuggable="true"|RECORD_AUDIO|MODIFY_AUDIO_SETTINGS|android:usesCleartextTraffic="true"' <<< "$manifest"; then
  echo 'Unexpected entry in the private release manifest.' >&2
  exit 1
fi
provider='com.google.firebase.provider.FirebaseInitProvider'
if [[ -n "$fcm" ]]; then
  grep -F "$provider" <<< "$manifest" >/dev/null || { echo 'Missing Firebase init provider.' >&2; exit 1; }
elif grep -Fq FirebaseInitProvider <<< "$manifest"; then
  echo 'Unexpected Firebase init provider.' >&2
  exit 1
fi
unzip -p "$apk" assets/app.config | node -e '
  const app = JSON.parse(require("node:fs").readFileSync(0, "utf8"))
  if (!app.extra?.mygorca || app.extra.mygorcaPush !== !!process.env.ORCA_ANDROID_GOOGLE_SERVICES_FILE) throw Error("APK push configuration mismatch")'
"$tools/aapt" dump badging "$apk" | grep -Fx "application-label:'Mygorca'"
if [[ -n "${1:-}" ]]; then exit 0; fi

version=$(unzip -p "$apk" assets/app.config | node -p 'const app = JSON.parse(require("node:fs").readFileSync(0, "utf8")); [app.version, app.android.versionCode].join("-")')
[[ "$version" =~ ^[0-9]+(\.[0-9]+)*-[0-9]+$ ]] || { echo 'Unexpected Android version.' >&2; exit 1; }
output="$root/out/mygorca-android"
name="Mygorca-$version${fcm:+-fcm}.apk"
mkdir -p "$output"
cp "$apk" "$output/$name"
(cd "$output" && shasum -a 256 "$name" > "$name.sha256")
echo "$output/$name"
