#!/usr/bin/env bash
# Regenerate the media in test/media. The files are checked in, so CI doesn't
# need ffmpeg; run this only to change them. Every frame and tone is synthetic.
set -euo pipefail
cd "$(dirname "$0")"
rm -rf media && mkdir -p media
ff() { ffmpeg -hide_banner -loglevel error -y -fflags +bitexact "$@"; }

movie="media/movies/Contract Test (2001)"
mkdir -p "$movie"
printf '1\n00:00:00,000 --> 00:00:02,000\nHello from the contract test\n' >"$movie/Contract Test (2001).en.srt"
ff -f lavfi -i testsrc2=s=160x90:r=12:d=4 -f lavfi -i sine=f=440:d=4 -i "$movie/Contract Test (2001).en.srt" \
  -map 0 -map 1 -map 2 -c:v libx264 -crf 40 -preset veryslow -pix_fmt yuv420p -c:a aac -b:a 24k -c:s srt \
  -metadata:s:a:0 language=eng -metadata:s:s:0 language=eng -flags +bitexact "$movie/Contract Test (2001).mkv"

show="media/shows/Contract Show/Season 01"
mkdir -p "$show"
for n in 1 2; do
  ff -f lavfi -i "testsrc2=s=160x90:r=12:d=3" -f lavfi -i "sine=f=$((n * 220)):d=3" \
    -c:v libx264 -crf 40 -preset veryslow -pix_fmt yuv420p -c:a aac -b:a 24k -flags +bitexact \
    "$show/Contract Show - S01E0$n - Part $n.mp4"
done

album="media/music/Contract Artist/Contract Album"
mkdir -p "$album"
for n in 1 2; do
  ff -f lavfi -i "sine=f=$((n * 330)):d=3" -c:a libmp3lame -b:a 32k -flags +bitexact \
    -metadata title="Track $n" -metadata artist="Contract Artist" -metadata album_artist="Contract Artist" \
    -metadata album="Contract Album" -metadata track="$n" -metadata date=2001 -metadata genre=Test "$album/0$n - Track $n.mp3"
  printf '[00:00.00]Line one\n[00:01.50]Line two\n' >"$album/0$n - Track $n.lrc"
done

mkdir -p media/photos/Contract\ Photos
ff -f lavfi -i testsrc2=s=64x48:d=1 -frames:v 1 -flags +bitexact "media/photos/Contract Photos/one.jpg"
du -sh media
