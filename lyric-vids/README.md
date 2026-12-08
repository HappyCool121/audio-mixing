# `lyric-vids/` — *brat* Live-Typing Lyric Video Generator

Reusable Python + Pillow + FFmpeg tool that renders `bratgenerator.com`-style lyric videos synced to any audio file and `.srt` subtitle track, including live character-by-character typing reflow (dynamic `textFit` auto-sizing + edge-to-edge full justification + condensed Arial + soft low-res Gaussian blur).

## Generated Output
- **[`output/vhs_x_mai_pt2_slowed_brat_bw.mp4`](./output/vhs_x_mai_pt2_slowed_brat_bw.mp4)** — `1:03.2` alternating Black & White *brat* live-typing lyric video (`1080×1080`, `30 fps`, H.264 + 256 kbps AAC, `4.08 MB`) synced to **VHS × Mai — Breakdown Pt 2 → Chorus 3 (`0.90× Slowed + 50% Reverb`)**, alternating **Black bg / White text** for Mattyeux (*VHS*) and **White bg / Black text** for VIDEOCLUB (*Mai*) through the Chorus 3 echo weave and Finale, ending smoothly after the final lyric line (`--fade-out 1.2`).
- **[`output/vhs_x_mai_pt2_slowed_brat_bw_word.mp4`](./output/vhs_x_mai_pt2_slowed_brat_bw_word.mp4)** — Word-by-word pop-in (`--mode word`) version of the exact same alternating Black & White clip (`3.60 MB`, `105` word-snap states).
- **[`output/vhs_x_mai_pt2_slowed_brat_bw_verse_word.mp4`](./output/vhs_x_mai_pt2_slowed_brat_bw_verse_word.mp4)** — Verse-section word-accumulating (`--mode verse-word`, `--section-blank 0.25`) version (`3.92 MB`, `11` half-verse couplets of `4–22` words with `0.25 s` clean blank resets between sections and a single VHS Black echo cutaway at `0:14.70`).
- **[`output/vhs_x_mai_pt2_slowed_brat_bw_verse_word_contact_sheet.png`](./output/vhs_x_mai_pt2_slowed_brat_bw_verse_word_contact_sheet.png)** — 3×3 keyframe filmstrip showing half-verse word accumulation, blank section resets, and Black↔White transitions.
- **[`output/vhs_x_mai_pt2_slowed_brat_bw_contact_sheet.png`](./output/vhs_x_mai_pt2_slowed_brat_bw_contact_sheet.png)** — 3×3 keyframe filmstrip showing the alternating Black (VHS) ↔ White (Mai) polarity switches and live typing justification.
- **[`output/mai_brat_white_30s.mp4`](./output/mai_brat_white_30s.mp4)** — 30-second white deluxe *brat* live-typing lyric video (`1080×1080`, `30 fps`, H.264 + 256 kbps AAC, `1.90 MB`) synced to **VIDEOCLUB — *Mai*** (`0:24.88 → 0:54.88`, Verse 1 climax through Chorus 1).
- **[`output/ref_calibration_comparison.png`](./output/ref_calibration_comparison.png)** — Side-by-side calibration proof comparing `bratgenerator.com` white preset vs. our renderer.
- **[`output/keyframes_contact_sheet.png`](./output/keyframes_contact_sheet.png)** — 3×3 keyframe filmstrip showing live typing reflow across the 30 s video.

## Usage

Run from the repository root:

```bash
# Default 30s white brat live-typing clip (VIDEOCLUB — Mai, 1080x1080 square)
.venv/bin/python lyric-vids/brat_lyric_video.py \
  --audio "vhs-x-mai/audio/sources/VIDEOCLUB – Mai (Clip officiel) [cT5GghQwhFw].mp3" \
  --srt "vhs-x-mai/subtitles/VIDEOCLUB – Mai (Clip officiel) [cT5GghQwhFw].fr.srt" \
  --start 24.88 --duration 30.0 \
  --theme white --mode char --size 1080x1080 \
  --output lyric-vids/output/mai_brat_white_30s.mp4
```

### Variations & Presets

```bash
# Verse-section word-by-word accumulation with [section:N] grouping & 0.25s blank reset between sections
.venv/bin/python lyric-vids/brat_lyric_video.py \
  --audio vhs-x-mai/clips/VHS_x_Mai_BreakdownPt2_to_Chorus3_090x_Rev50.wav \
  --srt vhs-x-mai/subtitles/VHS_x_Mai_BreakdownPt2_090x_Rev50_verse.srt \
  --start 0 --duration 63.2 --fade-out 1.2 --section-blank 0.25 \
  --theme black --mode verse-word --size 1080x1080 \
  --output lyric-vids/output/vhs_x_mai_pt2_slowed_brat_bw_verse_word.mp4

# Alternating Black (VHS) <-> White (Mai) dual-artist lyric video using [theme:black]/[theme:white] SRT cues
.venv/bin/python lyric-vids/brat_lyric_video.py \
  --audio vhs-x-mai/clips/VHS_x_Mai_BreakdownPt2_to_Chorus3_090x_Rev50.wav \
  --srt vhs-x-mai/subtitles/VHS_x_Mai_BreakdownPt2_090x_Rev50_dual.srt \
  --start 0 --duration 63.2 --fade-out 1.2 \
  --theme black --mode char --size 1080x1080 \
  --output lyric-vids/output/vhs_x_mai_pt2_slowed_brat_bw.mp4

# Vertical 9:16 Reels/TikTok version (1080x1920)
.venv/bin/python lyric-vids/brat_lyric_video.py \
  --audio "vhs-x-mai/audio/sources/VIDEOCLUB – Mai (Clip officiel) [cT5GghQwhFw].mp3" \
  --srt "vhs-x-mai/subtitles/VIDEOCLUB – Mai (Clip officiel) [cT5GghQwhFw].fr.srt" \
  --start 24.88 --duration 30.0 \
  --theme white --mode char --size 1080x1920 \
  --output lyric-vids/output/mai_brat_white_30s_vertical.mp4

# Mirrored brat green ("brat and it's completely different but also still brat")
.venv/bin/python lyric-vids/brat_lyric_video.py \
  --audio "vhs-x-mai/audio/sources/VIDEOCLUB – Mai (Clip officiel) [cT5GghQwhFw].mp3" \
  --srt "vhs-x-mai/subtitles/VIDEOCLUB – Mai (Clip officiel) [cT5GghQwhFw].fr.srt" \
  --start 24.88 --duration 30.0 \
  --theme mirrored --mode char \
  --output lyric-vids/output/mai_brat_mirrored_30s.mp4

# Word-by-word snap mode or multi-line accumulating stanza mode
.venv/bin/python lyric-vids/brat_lyric_video.py \
  --audio "vhs-x-mai/audio/sources/VIDEOCLUB – Mai (Clip officiel) [cT5GghQwhFw].mp3" \
  --srt "vhs-x-mai/subtitles/VIDEOCLUB – Mai (Clip officiel) [cT5GghQwhFw].fr.srt" \
  --start 24.88 --duration 30.0 \
  --theme white --mode word \
  --output lyric-vids/output/mai_brat_white_word_30s.mp4
```

### Key Flags
- `--theme`: `white` (default), `green` (`#8ACE00`), `mirrored` (green + flipped), `white-mirrored`, `black`. Individual `.srt` cues can override the theme per line with a leading `[theme:<name>]` tag (e.g. `[theme:black]` / `[theme:white]`) for multi-artist polarity alternation.
- `--mode`: `char` (default live character typing with real-time reflow), `word` (word-by-word pop-in per line), `stanza` (multi-line char accumulation), `verse-word` (word-by-word accumulation inside each `[section:N]` verse block, clearing blank between verses)
- `--section-blank`: Blank screen beat in seconds between verse sections in `verse-word` mode (default `0.25`)
- `--size`: Any `WxH`, e.g. `1080x1080` or `1080x1920`
- `--fade-out`: Audio fade-out duration at end in seconds (default `0.35`)
- `--time-scale` / `--time-offset`: Align original `.srt` timestamps to pitch/tempo-shifted mixes (e.g., `--time-scale 1.004785` for *Mai* at `104.5 BPM`)
- `--cursor`: Add a blinking `|` caret while typing
- `--scale-x`, `--line-height`, `--blur-ratio`, `--box-ratio`: Fine-tune typography calibration (defaults calibrated to `bratgenerator.com`: `0.70`, `0.90`, `0.0022`, `0.72`)
