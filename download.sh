#!/usr/bin/env bash
# Download audio-only MP3 (best quality) from one or more URLs using this workspace's yt-dlp.
# Usage: ./download.sh [-o output_dir] <url1> [url2 ...]
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
OUT_DIR="${ROOT_DIR}/downloads"

if [[ "${1:-}" == "-o" ]]; then
  OUT_DIR="$2"
  shift 2
fi

if [[ $# -lt 1 ]]; then
  echo "Usage: $0 [-o output_dir] <url1> [url2 ...]" >&2
  exit 1
fi

mkdir -p "$OUT_DIR"

if [[ -x "${ROOT_DIR}/.venv/bin/yt-dlp" ]]; then
  YTDLP=("${ROOT_DIR}/.venv/bin/yt-dlp")
else
  YTDLP=(uv run --project "$ROOT_DIR" yt-dlp)
fi

exec "${YTDLP[@]}" \
  --no-playlist \
  -x --audio-format mp3 --audio-quality 0 \
  -P "$OUT_DIR" \
  "$@"
