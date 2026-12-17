#!/usr/bin/env bash
# Builds the programs the app ships inside the APK: FFmpeg + FFprobe (with LAME for MP3),
# QuickJS (yt-dlp needs a JavaScript engine for YouTube) and the Python launcher.
# Android only runs native code that came with the APK, so these cannot be downloaded later.
#
# Usage: ANDROID_NDK=/path/to/ndk ./build-native.sh [arm64-v8a|armeabi-v7a|x86_64|x86]
# Output: ../app/src/main/jniLibs/<abi>/lib*.so
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ABI="${1:-arm64-v8a}"
API=29
FFMPEG_VERSION=8.0
LAME_VERSION=3.100
QUICKJS_VERSION=2025-09-13

FFMPEG_SHA256=b2751fccb6cc4c77708113cd78b561059b6fa904b24162fa0be2d60273d27b8e
LAME_SHA256=ddfe36cab873794038ae2c1210557ad34857a4b6bdc515785d1da9e175b1da1e
QUICKJS_SHA256=6f1f322aea3bb3a90858db85c9fe717013fde4df7dfcafe2f57e78f5bb4b4a0c

SDK="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
NDK="${ANDROID_NDK:-$(ls -d "$SDK"/ndk/28.* "$SDK"/ndk/* 2>/dev/null | head -1)}"
[ -d "$NDK" ] || { echo "Android NDK not found; set ANDROID_NDK" >&2; exit 1; }
TOOLCHAIN="$(ls -d "$NDK"/toolchains/llvm/prebuilt/* | head -1)"

case "$ABI" in
  arm64-v8a)   TRIPLE=aarch64-linux-android;    FF_ARCH=aarch64 ;;
  armeabi-v7a) TRIPLE=armv7a-linux-androideabi; FF_ARCH=arm ;;
  x86_64)      TRIPLE=x86_64-linux-android;     FF_ARCH=x86_64 ;;
  x86)         TRIPLE=i686-linux-android;       FF_ARCH=x86 ;;
  *) echo "Unsupported ABI: $ABI" >&2; exit 1 ;;
esac

CC="$TOOLCHAIN/bin/${TRIPLE}${API}-clang"
AR="$TOOLCHAIN/bin/llvm-ar"
RANLIB="$TOOLCHAIN/bin/llvm-ranlib"
STRIP="$TOOLCHAIN/bin/llvm-strip"
NM="$TOOLCHAIN/bin/llvm-nm"
JOBS="$(getconf _NPROCESSORS_ONLN)"

WORK="${ML_NATIVE_WORK:-$HERE/build}"
SRC="$WORK/src"
OUT="$WORK/$ABI"
JNI="$HERE/../app/src/main/jniLibs/$ABI"
mkdir -p "$SRC" "$OUT" "$JNI"
PAGE=-Wl,-z,max-page-size=16384

fetch() { # url sha256
  local file="$SRC/$(basename "$1")"
  [ -f "$file" ] || curl -fL --retry 3 -o "$file.tmp" "$1"
  [ -f "$file" ] || mv "$file.tmp" "$file"
  local got
  got="$(shasum -a 256 "$file" | cut -d' ' -f1)"
  [ "$got" = "$2" ] || { echo "checksum mismatch for $file: $got" >&2; exit 1; }
}

fetch "https://ffmpeg.org/releases/ffmpeg-$FFMPEG_VERSION.tar.xz" "$FFMPEG_SHA256"
fetch "https://downloads.sourceforge.net/project/lame/lame/$LAME_VERSION/lame-$LAME_VERSION.tar.gz" "$LAME_SHA256"
fetch "https://bellard.org/quickjs/quickjs-$QUICKJS_VERSION.tar.xz" "$QUICKJS_SHA256"

echo "== Python launcher"
"$CC" -O2 -fPIE -pie $PAGE -o "$JNI/libpylauncher.so" "$HERE/pylauncher.c" -ldl
"$STRIP" "$JNI/libpylauncher.so"

echo "== LAME $LAME_VERSION"
rm -rf "$OUT/lame-src" && mkdir -p "$OUT/lame-src"
tar -xf "$SRC/lame-$LAME_VERSION.tar.gz" -C "$OUT/lame-src" --strip-components=1
(
  cd "$OUT/lame-src"
  CC="$CC" AR="$AR" RANLIB="$RANLIB" NM="$NM" CFLAGS="-O2 -fPIC" ./configure \
    --host="$TRIPLE" --prefix="$OUT/deps" --disable-shared --enable-static \
    --disable-frontend --disable-decoder >/dev/null
  # CFLAGS again: for 32-bit x86, configure adds flags meant for the build machine.
  make -j"$JOBS" CFLAGS="-O2 -fPIC" >/dev/null
  make install >/dev/null
)

echo "== FFmpeg $FFMPEG_VERSION"
rm -rf "$OUT/ffmpeg-src" && mkdir -p "$OUT/ffmpeg-src"
tar -xf "$SRC/ffmpeg-$FFMPEG_VERSION.tar.xz" -C "$OUT/ffmpeg-src" --strip-components=1
(
  cd "$OUT/ffmpeg-src"
  # The app only merges, remuxes, extracts audio and converts thumbnails: no video encoders,
  # no devices, no networking.
  # 32-bit x86 assembly is not position independent, which Android refuses to load.
  EXTRA=()
  [ "$ABI" = x86 ] && EXTRA=(--disable-asm)
  # x86_64 assembly needs nasm, which not every build machine has.
  [ "$ABI" = x86_64 ] && ! command -v nasm >/dev/null && EXTRA=(--disable-x86asm)
  [ "$ABI" = armeabi-v7a ] && EXTRA=(--cpu=armv7-a)
  ./configure ${EXTRA[@]+"${EXTRA[@]}"} \
    --prefix="$OUT/ff" --target-os=android --arch="$FF_ARCH" --enable-cross-compile \
    --cc="$CC" --ar="$AR" --ranlib="$RANLIB" --strip="$STRIP" --nm="$NM" \
    --enable-shared --disable-static --enable-small --disable-doc --disable-debug \
    --disable-autodetect --enable-zlib --disable-network --disable-avdevice \
    --disable-programs --enable-ffmpeg --enable-ffprobe \
    --disable-encoders --disable-decoders \
    --enable-libmp3lame \
    --enable-encoder='libmp3lame,aac,flac,pcm_s16le,mjpeg,png' \
    --enable-decoder='aac,aac_latm,mp3,mp3float,opus,vorbis,flac,alac,pcm_s16le,h264,hevc,vp8,vp9,mjpeg,png,webp' \
    --extra-cflags="-I$OUT/deps/include" \
    --extra-ldflags="-L$OUT/deps/lib $PAGE" \
    --extra-libs="-lm" >/dev/null
  make -j"$JOBS" >/dev/null
  make install >/dev/null
)
rm -f "$JNI"/libav*.so "$JNI"/libsw*.so
for lib in "$OUT"/ff/lib/*.so; do cp "$lib" "$JNI/"; done
cp "$OUT/ff/bin/ffmpeg" "$JNI/libffmpeg.so"
cp "$OUT/ff/bin/ffprobe" "$JNI/libffprobe.so"
"$STRIP" "$JNI"/lib*.so

echo "== QuickJS $QUICKJS_VERSION"
rm -rf "$OUT/qjs-src" && mkdir -p "$OUT/qjs-src"
tar -xf "$SRC/quickjs-$QUICKJS_VERSION.tar.xz" -C "$OUT/qjs-src" --strip-components=1
(
  cd "$OUT/qjs-src"
  # repl.c is generated by qjsc, which has to run on the build machine.
  make -j"$JOBS" qjsc >/dev/null
  make repl.c >/dev/null
  # 32-bit processors need the helper library for 64-bit atomic operations.
  ATOMIC=
  case "$ABI" in armeabi-v7a|x86) ATOMIC=-latomic ;; esac
  "$CC" -O2 -fPIE -pie $PAGE -D_GNU_SOURCE -DCONFIG_VERSION="\"$QUICKJS_VERSION\"" -fwrapv \
    -o "$JNI/libqjs.so" \
    qjs.c repl.c quickjs.c libregexp.c libunicode.c cutils.c dtoa.c quickjs-libc.c -lm -ldl $ATOMIC
)
"$STRIP" "$JNI/libqjs.so"

echo
du -sh "$JNI"
ls -l "$JNI"
