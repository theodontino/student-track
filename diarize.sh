#!/bin/bash
set -euo pipefail
umask 077
src="$(cd "$(dirname "$0")" && pwd)/native/LocalSpeech.swift"
input="${1:?missing audio}"
out="${2:?missing output directory}"
cache="$HOME/Library/Caches/StudentTrack/Speech"
mkdir -p "$cache" "$out"
bin="$cache/$(shasum -a 256 "$src" | awk '{print $1}')-$(uname -m)"
if [[ ! -x "$bin" ]]; then
  tmp=$(mktemp "$cache/build.XXXXXX")
  trap 'rm -f "$tmp"' EXIT
  /usr/bin/xcrun swiftc -parse-as-library "$src" -o "$tmp"
  mv "$tmp" "$bin"
fi
case "$input" in
  *.[wW][eE][bB][mM]|*.[oO][gG][gG])
    pcm=$(mktemp "$out/decoded.XXXXXX")
    trap 'rm -f "$pcm" "$pcm.wav"' EXIT
    ffmpeg -nostdin -loglevel error -i "$input" -ac 1 -ar 16000 "$pcm.wav"
    input="$pcm.wav";;
esac
"$bin" "$input" "$out"
