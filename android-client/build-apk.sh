#!/bin/sh
set -eu
cd "$(dirname "$0")"
SDK=${ANDROID_SDK_ROOT:-${ANDROID_HOME:-}}
TOOLS=${ANDROID_BUILD_TOOLS_DIR:-$SDK/build-tools/35.0.0}
PLATFORM=${ANDROID_PLATFORM_JAR:-$SDK/platforms/android-35/android.jar}
JAVA_HOME=${JAVA_HOME:-$(/usr/libexec/java_home -v 17)}
export JAVA_HOME PATH="$JAVA_HOME/bin:$PATH"
[ -x "$TOOLS/aapt2" ] && [ -f "$PLATFORM" ] || { echo 'Set Android SDK build tools 35 and API 35 platform path.'; exit 1; }
mkdir -p build/classes build/dex build/tests dist .signing
chmod 700 .signing
javac -d build/tests src/com/upyman/loopbody/TrustedUrl.java test/com/upyman/loopbody/TrustedUrlTest.java
java -cp build/tests com.upyman.loopbody.TrustedUrlTest
"$TOOLS/aapt2" compile --dir res -o build/resources.zip
"$TOOLS/aapt2" link -I "$PLATFORM" --manifest AndroidManifest.xml -o build/unsigned.apk build/resources.zip
javac --release 8 -classpath "$PLATFORM" -d build/classes src/com/upyman/loopbody/*.java
jar cf build/classes.jar -C build/classes .
"$TOOLS/d8" --min-api 26 --lib "$PLATFORM" --output build/dex build/classes.jar
zip -jq build/unsigned.apk build/dex/classes.dex
"$TOOLS/zipalign" -f -v 4 build/unsigned.apk build/aligned.apk >/dev/null
if [ ! -f .signing/loopbody.p12 ]; then
    umask 077
    openssl rand -hex 32 > .signing/password.txt
    keytool -genkeypair -keystore .signing/loopbody.p12 -storetype PKCS12 -storepass:file .signing/password.txt \
      -keypass:file .signing/password.txt -alias loopbody -keyalg RSA -keysize 3072 -validity 10000 -dname 'CN=Loop Body Android'
    chmod 600 .signing/*
fi
APK=dist/LoopBody-1.0.1.apk
"$TOOLS/apksigner" sign --ks .signing/loopbody.p12 --ks-key-alias loopbody --ks-pass file:.signing/password.txt --out "$APK" build/aligned.apk
"$TOOLS/apksigner" verify --verbose --print-certs "$APK"
"$TOOLS/zipalign" -c -v 4 "$APK" >/dev/null
shasum -a 256 "$APK" > "$APK.sha256"
ls -lh "$APK"
