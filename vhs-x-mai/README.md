# Mattyeux — *VHS* × VIDEOCLUB — *Mai*

**Mix Type:** Harmonic Split-Shift, Beat-Locked Equal-Power Blend (104.5 BPM · G♭ major / E♭ minor, Camelot 2B / 2A)

## Saved Mix Files
- `VHS_x_Mai_Gb_Maj_104.5bpm.wav` — Lossless 48 kHz / 16-bit stereo render (`3:22.1`, `-14.3 LUFS`, `-4.2 dBTP` true peak, `6.2 LU` LRA)
- `VHS_x_Mai_Gb_Maj_104.5bpm.mp3` — Portable 320 kbps stereo preview of the exact same mix

### Short Mixes & Clips (`clips/`)
- `clips/VHS_x_Mai_Breakdown_to_Chorus3_Gb_104.5bpm.wav` & `.mp3` — **Breakdown → Outro Hook × Chorus 3** (`1:41.05`, `-14.3 LUFS`, `-4.3 dBTP`). Opens simultaneously on **VHS Breakdown (`B53`, `1:59.56`)** and **Mai Organ Bridge (`B49`, `1:50.44`)** so **VHS Outro Hook (`B65`)** and **Mai Chorus 3 (`B61`)** lock on Beat 1 at `0:27.56` (`0.04 ms` grid delta); VHS fades out naturally at `1:14.70` while Mai plays solo through Finale and its stripped vocal fade (`B92`, trimming the 23 s video drone tail).
- Trimmed key-matched source slices used in the clip: `clips/VHS_Breakdown_to_End_Gb_104.5bpm_srcA.wav` (`1:14.70`) and `clips/Mai_OrganBridge_to_Fade_Gb_104.5bpm_srcB.wav` (`1:41.05`), automatically opened as a full mixer tab in the top Tab Bar (full 3-band EQ, 10-band Master EQ, Slowed + Reverb, Filter, Loop, Cut, and Save).
- `clips/VHS_x_Mai_BreakdownPt2_to_Chorus3_090x_Rev50.wav` & `.mp3` — **Breakdown Pt 2 → Chorus 3 (`0.90× Slowed + 50% Reverb`)** (`1:35.25`, `-14.3 LUFS`, `-4.4 dBTP`, plus dry trimmed slices `VHS_BreakdownPt2_to_End_Gb_104.5bpm_srcA.wav` & `Mai_BridgeRiser_to_Fade_Gb_104.5bpm_srcB.wav`). Opens right before *"Comme ma vie en 2018…"* (`0:17.85` into Clip 1) with `0.90×` varispeed (`94.0 BPM`, `−1.8 st`), `50%` warm hall reverb (`3.2 s`), and `Mai +2.0 dB`, pre-dialed when opened in its mixer tab.
- Full clip mixing logic & section breakdown documented in **[`clips/README.md`](./clips/README.md)**.
- Clip metadata + multi-source tab recipes live alongside audio/slice WAVs in `clips/*.json`, auto-open in the top **Tab Bar**, and can be managed or auditioned from the **Library** modal.

---

## Mixing Approach (Brief Summary)

| Parameter | Deck A — Mattyeux, *VHS* | Deck B — VIDEOCLUB, *Mai* | Mix Result |
|---|---|---|---|
| **Original BPM** | 104.000 BPM (exact grid) | 105.000 BPM (exact grid) | **104.500 BPM** (+0.48% / −0.48% split stretch) |
| **Original Key** | A♭ major / F minor (4B / 4A) | F major / D minor (7B / 7A) | **G♭ major / E♭ minor (2B / 2A)** |
| **Pitch Shift** | **−2 semitones** | **+1 semitone** | Split shift keeps both vocals natural |
| **Main 2-Bar Loop** | `I – iii – vi – V` (2 beats/chord) | `I – vi – iii – V` (2 beats/chord) | Beats 1–2 (`I`) & 7–8 (`V`) match identically; beats 3–6 stack `iii+vi` into smooth 9th/11th chords |
| **Cue / Entry Point** | Bar 1 Beat 1 (`0:00.14`) | Bar 5 Beat 1 (`0:09.38`, Bell Intro) | Both drop sample-locked on Beat 1 of chord `I` (skipping *Mai*'s 9 s video SFX intro & trimming its 23 s drone tail) |

### DSP Chain
1. **Headroom Staging:** Both clipped source MP3s (`+1.1` / `+1.7 dBTP`) are decoded to 32-bit float with **−4.5 dB** pre-gain before time/pitch DSP.
2. **Pitch & Tempo Engine:** **Rubber Band 4.0 R3 fine engine with formant preservation** (`rubberband -3 --formant`) renders uncompressed 48 kHz WAV variants (eliminating MP3 encoder delay).
3. **Blend & Mastering:** Sample-accurate **Equal-Power 50/50** sum (`cos(π/4)` per deck), smooth 3.5 s outro fade after *Mai*'s stripped vocal fade, **−14.0 LUFS** loudness normalization, and a **−1.0 dBTP** soft-clip ceiling.

---

## Continue Mixing Later

### Launch the Local Multi-Tab Interactive Mixer
```bash
cd vhs-x-mai
./start.sh
```
Then open **http://127.0.0.1:8765** in your browser. Everything is self-contained inside this folder (`audio/sources/`, `audio/variants/`, `audio/stems/`, `clips/`, `static/`):
- **Multi-Tab & Multi-Source (`2, 3, 4+` decks):** Open multiple mixer tabs (`Main Mix`, saved clips, `+ New Tab`), layer additional tracks/stems/local files with **Add Source**, and assign each source to **`A | THRU | B`** on the crossfader.
- **Direct Waveform Cutting:** Toggle **Cut** mode (or `Shift+drag` on any waveform / use **In**, **Out**, **`+4b / +8b / +16b / End`**) and send trimmed slices directly to a new tab (**Cut → New Tab**), append into another open tab (**Send**), or slice all audible sources together (**Cut Synced → New Tab**).
- **Quick presets included:** *G♭ maj Split (`−2/+1 st`)*, *F maj (`−3/0 st`)*, *G maj Split (`−1/+2 st`)*, *Original MP3s*, plus on-demand **Rubber Band R3 Key-Shift** and **Demucs Stems** (`Vocals Only` / `Instrumental Only`).
- **Live tools:** Beat-synced loops, ±20 ms nudge, Mix Entry Delay, vertical dotted-LED 3-band isolator EQ with kills (`1`–`4`), collapsible **10-Band Master Equalizer** (`30 Hz`–`12.8k Hz`), bipolar resonant DJ filter, Slowed + Reverb, crossfader + 4 s Auto-Fade, Dark/Light theme toggle, live recording, offline 48 kHz WAV export, and **Save Tab** / **Library** persistence into `clips/`.

### Re-render Programmatically
```bash
../.venv/bin/python render_mix.py             # Full 3:22 mix
../.venv/bin/python render_clip.py            # 1:41 Breakdown -> Outro Hook x Chorus 3 clip
../.venv/bin/python render_clip_pt2_slowed.py # 1:35 Breakdown Pt 2 -> Chorus 3 (0.90x Slowed + 50% Reverb)
```
(Or run `../.venv/bin/python prepare_variants.py` to regenerate the 6 Rubber Band R3 variants from `audio/sources/`.)
