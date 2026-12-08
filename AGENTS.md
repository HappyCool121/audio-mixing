# Audio Mixing Workspace — Agent Guide

Standalone personal workspace for downloading audio tracks, analyzing BPM/key/loudness, building Python/Rubber Band DSP mixes, and running local multi-tab, multi-source Web Audio mixers.

## Environment & Tools
- **Python venv (`uv`):** `.venv/` managed by `pyproject.toml` (`yt-dlp[default] 2026.12.6`, `fastapi`, `uvicorn`, `librosa`, `scipy`, `numpy`, `soundfile`, `pyloudnorm`).
- **System CLI tools:** `/opt/homebrew/bin/ffmpeg` (8.1.1), `/opt/homebrew/bin/ffprobe`, `/opt/homebrew/bin/rubberband` (4.0.0, supports R3 fine engine `-3 --formant`).
- **Downloading audio:** Use `./download.sh [-o <dir>] <url...>` (wraps `.venv/bin/yt-dlp --no-playlist -x --audio-format mp3 --audio-quality 0`; never pass cookies/credentials/workarounds).

## Current Mix Project: `vhs-x-mai/`
- **Tracks:**
  - Deck A: Mattyeux — *VHS* (`104.000 BPM`, A♭ maj / Fm `4B/4A`, `I–iii–vi–V`, Bar 1 = `0:00.14`, active `-8.9 LUFS`, `+1.1 dBTP`)
  - Deck B: VIDEOCLUB — *Mai (Clip officiel)* (`105.000 BPM`, F maj / Dm `7B/7A`, `I–vi–iii–V`, Bar 5 Bell Intro = `0:09.34`, video drone tail `3:30.5–3:53.8`, active `-8.9 LUFS`, `+1.7 dBTP`)
- **Saved Mix:** `vhs-x-mai/VHS_x_Mai_Gb_Maj_104.5bpm.wav` & `.mp3` — Split pitch-shift to G♭ maj (`VHS −2 st`, `Mai +1 st` via `rubberband -3 --formant`), `104.5 BPM`, Equal-Power 50/50 blend, `-14.3 LUFS / -4.2 dBTP`.
- **Saved Clip (`vhs-x-mai/clips/`):** `VHS_x_Mai_Breakdown_to_Chorus3_Gb_104.5bpm.wav` & `.mp3` (`1:41.05`, `-14.3 LUFS / -4.3 dBTP`, plus trimmed source slices `_srcA.wav` & `_srcB.wav` and mixing-logic guide `vhs-x-mai/clips/README.md`) — VHS Breakdown `B53` + Mai Organ Bridge `B49` locking Outro Hook `B65` × Chorus 3 `B61` at `0:27.56`, VHS ending naturally at `1:14.70`, Mai playing through Finale & Fade `B92`.
- **Interactive Mixer:** Run `cd vhs-x-mai && ./start.sh` (optional `MIXER_PORT=8766 ./start.sh`) to serve the multi-tab, N-source Web Audio mixer (`static/js/*.js`) with waveform range cutting (`Cut → New Tab`, `Send`, `Cut Synced → New Tab`), `A | THRU | B` crossfader bus routing, per-tab collapsible 10-Band Master Equalizer, live Rubber Band R3 Key-Shift (`/api/pitch-shift`), on-demand Demucs stem splitting (`/api/separate-stems`), Saved Library & v2 tab/slice persistence (`/api/clips`), Dark/Light theme toggle, live recording, and offline 48 kHz WAV export.
- **Reproducible Scripts:** `vhs-x-mai/prepare_variants.py` (6 Rubber Band R3 variants), `vhs-x-mai/render_mix.py` (full WAV/MP3 mix), `vhs-x-mai/render_clip.py` (Breakdown → Chorus 3 clip + trimmed source slices), and `vhs-x-mai/render_clip_pt2_slowed.py` (0.90× Slowed + 50% Reverb clip + trimmed slices).
