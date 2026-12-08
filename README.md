# Audio Mixing & Lyric Video Studio

Standalone local workspace for downloading audio tracks, analyzing BPM/key/loudness, running Python + Rubber Band R3 DSP mixes, auditioning blends in a local multi-tab, N-source Web Audio mixer (with waveform cutting, 10-Band Master EQ, and live Slowed + Reverb), and rendering *brat*-style live-typing lyric videos.

## Environment & Tools (`uv`)
Managed via [`pyproject.toml`](./pyproject.toml) into `.venv/` (`yt-dlp[default]`, `fastapi`, `uvicorn`, `librosa`, `scipy`, `numpy`, `soundfile`, `pyloudnorm`, `pillow`; uses local `ffmpeg` and `rubberband` 4.0 R3):

```bash
# Install / sync workspace dependencies
uv sync

# Download audio-only MP3s cleanly (single videos, ignores Mix playlists)
./download.sh "https://www.youtube.com/watch?v=..."
./download.sh -o ./my-new-mix/audio/sources "https://www.youtube.com/watch?v=..."
```

> Audio and video binaries (`*.wav`, `*.mp3`, `*.mp4`, `vhs-x-mai/audio/`) are gitignored to keep the repository lightweight. Re-download source tracks with `./download.sh` and re-run the reproducible Python render scripts below to regenerate every WAV, MP3, and MP4.

## Projects

- **[`vhs-x-mai/`](./vhs-x-mai/README.md)** — **Mattyeux — *VHS* × VIDEOCLUB — *Mai*** (`104.5 BPM`, G♭ major split-shift harmonic blend):
  - Local multi-tab, multi-source Web Audio mixer (`cd vhs-x-mai && ./start.sh` → `http://127.0.0.1:8765`) with direct waveform cutting (`Cut → New Tab`, `Send`, `Cut Synced → New Tab`), `A / THRU / B` crossfader routing for 2, 3, 4+ sources, per-tab 10-Band Master EQ, Rubber Band R3 live key-shift, Demucs stem splitting, **Slowed + Reverb** controls, Saved Library modal, and full v2 tab/slice persistence to `vhs-x-mai/clips/`.
  - Reproducible DSP scripts: `prepare_variants.py`, `render_mix.py`, `render_clip.py`, `render_clip_pt2_slowed.py`, plus detailed mixing-logic notes in [`vhs-x-mai/clips/README.md`](./vhs-x-mai/clips/README.md).
- **[`lyric-vids/`](./lyric-vids/README.md)** — ***brat* Live-Typing Lyric Video Generator** (`brat_lyric_video.py`):
  - Calibrated to `bratgenerator.com` white/black/green/mirrored presets with live `char`, `word`, `stanza`, and `verse-word` (accumulating half-verse couplets with blank section resets) modes, plus per-cue `[theme:<name>]` artist polarity switching.
