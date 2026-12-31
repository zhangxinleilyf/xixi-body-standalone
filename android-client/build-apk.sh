#!/bin/sh
set -eu
cd "$(dirname "$0")"
SDK=${ANDROID_SDK_ROOT:-${ANDROID_HOME:-}}
TOOLS=${ANDROID_BUILD_TOOLS_DIR:-$SDK/build-tools/35.0.0}
PLATFORM=${ANDROID_PLATFORM_JAR:-$SDK/platforms/android-35/android.jar}
JAVA_HOME=${JAVA_HOME:-$(/usr/libexec/java_home -v 17)}
export JAVA_HOME PATH="$JAVA_HOME/bin:$PATH"
[ -x "$TOOLS/aapt2" ] && [ -f "$PLATFORM" ] || { echo 'Set Android SDK build tools 35 and API 35 platform path.'; exit 1; }
mkdir -p build/tests dist
WORK=$(mktemp -d build/compiled.XXXXXX)
trap 'rm -rf "$WORK"' EXIT
mkdir -p "$WORK/classes" "$WORK/dex"
MODE=${1:---release}
case "$MODE" in --release|--test-signing|--unsigned) ;; *) echo "Usage: $0 [--release|--test-signing|--unsigned]"; exit 1;; esac
javac -encoding UTF-8 -d build/tests src/com/upyman/loopbody/TrustedUrl.java src/com/upyman/loopbody/ReleasePolicy.java src/com/upyman/loopbody/UpdateResult.java test/com/upyman/loopbody/TrustedUrlTest.java test/com/upyman/loopbody/ReleasePolicyTest.java test/com/upyman/loopbody/UpdateResultTest.java
java -cp build/tests com.upyman.loopbody.TrustedUrlTest
java -cp build/tests com.upyman.loopbody.ReleasePolicyTest
java -cp build/tests com.upyman.loopbody.UpdateResultTest
"$TOOLS/aapt2" compile --dir res -o build/resources.zip
"$TOOLS/aapt2" link -I "$PLATFORM" --manifest AndroidManifest.xml -o build/unsigned.apk build/resources.zip
javac -encoding UTF-8 --release 8 -classpath "$PLATFORM" -d "$WORK/classes" src/com/upyman/loopbody/*.java
jar cf "$WORK/classes.jar" -C "$WORK/classes" .
"$TOOLS/d8" --min-api 26 --lib "$PLATFORM" --output "$WORK/dex" "$WORK/classes.jar"
zip -jq build/unsigned.apk "$WORK/dex/classes.dex"
"$TOOLS/zipalign" -f -v 4 build/unsigned.apk build/aligned.apk >/dev/null
VERSION=1.2.3
if [ "$MODE" = --unsigned ]; then
    cp build/aligned.apk "dist/LoopBody-$VERSION-UNSIGNED.apk"
    exit 0
fi
if [ "$MODE" = --test-signing ]; then
    SIGNDIR=build/test-signing
    APK="dist/LoopBody-$VERSION-TEST.apk"
    mkdir -p "$SIGNDIR"
    chmod 700 "$SIGNDIR"
    if [ ! -f "$SIGNDIR/loopbody.p12" ]; then
        umask 077
        openssl rand -hex 32 > "$SIGNDIR/password.txt"
        keytool -genkeypair -keystore "$SIGNDIR/loopbody.p12" -storetype PKCS12 -storepass:file "$SIGNDIR/password.txt" \
            -keypass:file "$SIGNDIR/password.txt" -alias loopbody -keyalg RSA -keysize 3072 -validity 3650 -dname 'CN=Loop Body Android Test'
        chmod 600 "$SIGNDIR"/*
    fi
else
    SIGNDIR=.signing
    APK="dist/LoopBody-$VERSION.apk"
    if [ ! -f "$SIGNDIR/loopbody.p12" ] || [ ! -f "$SIGNDIR/password.txt" ]; then
        echo "Original release signing key is missing. Refusing to silently replace it. Use --test-signing only for an independent test APK."
        exit 2
    fi
    EXPECTED=b2fd7c527f2d214d48a2921435ee1c96d36b6350e8670dae07aa4135e147171b
    ACTUAL=$(keytool -exportcert -keystore "$SIGNDIR/loopbody.p12" -storepass:file "$SIGNDIR/password.txt" -alias loopbody | shasum -a 256 | cut -d' ' -f1)
    [ "$ACTUAL" = "$EXPECTED" ] || { echo "Release certificate does not match official 1.0.2"; exit 2; }
fi
"$TOOLS/apksigner" sign --ks "$SIGNDIR/loopbody.p12" --ks-key-alias loopbody --ks-pass "file:$SIGNDIR/password.txt" --out "$APK" build/aligned.apk
"$TOOLS/apksigner" verify --verbose --print-certs "$APK"
"$TOOLS/zipalign" -c -v 4 "$APK" >/dev/null
shasum -a 256 "$APK" > "$APK.sha256"
ls -lh "$APK"
