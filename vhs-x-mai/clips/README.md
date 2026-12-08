# VHS Breakdown → Outro Hook × Mai Chorus 3 (Short Mix Clip)

**Mix Type:** Harmonic Split-Shift, 12-Bar Build-to-Drop Clip Blend (`104.5 BPM` · G♭ major / E♭ minor, Camelot `2B / 2A`)

## Saved Files

### Final Rendered Clip
- **`VHS_x_Mai_Breakdown_to_Chorus3_Gb_104.5bpm.wav`** — Lossless 48 kHz / 16-bit stereo master (`1:41.05`, `19.4 MB`, `-14.31 LUFS`, `-4.32 dBTP` true peak)
- **`VHS_x_Mai_Breakdown_to_Chorus3_Gb_104.5bpm.mp3`** — Portable 320 kbps stereo MP3 of the exact same clip (`4.0 MB`)
- **`vhs_breakdown_x_mai_chorus3.json`** — Clip metadata, timeline milestones, and full dual-deck UI recipe

### Trimmed Source Slices Used in This Clip
Exact key-matched, tempo-synced (`G♭ maj`, `104.5 BPM`, 48 kHz / 16-bit) segments that sum to build the clip (loaded into the inline **Source Clips · Live Tweak Mixer** below the clip in the Web UI):
- **`VHS_Breakdown_to_End_Gb_104.5bpm_srcA.wav`** — Deck A (*VHS*): Breakdown `B53` → natural track end `B85` (`1:14.70`, `14.3 MB`)
- **`Mai_OrganBridge_to_Fade_Gb_104.5bpm_srcB.wav`** — Deck B (*Mai*): Organ Bridge `B49` → vocal fade end `B92` (`1:41.05`, `19.4 MB`)

---

## Mixing Logic

### 1. Exact 12-Bar Structural Symmetry & Drop Lock
The clip exploits an exact 12-bar symmetry in both tracks' arrangements at `104.5 BPM` (`1 bar = 2.2967 s`, `12 bars = 27.56 s`):

| Parameter | Deck A — Mattyeux, *VHS* | Deck B — VIDEOCLUB, *Mai* | Combined Result |
|---|---|---|---|
| **Source Variant** | `vhs_gb_1045.wav` (`−2 st`, `104.5 BPM`) | `mai_gb_1045.wav` (`+1 st`, `104.5 BPM`) | G♭ maj / E♭ minor (`2B / 2A`) |
| **Clip Start (`0:00.00`)** | Breakdown `B53` (`1:59.5646`) | Organ Bridge `B49` (`1:50.4354`) | `0 s` entry delay · odd-bar chord parity preserved |
| **Drop Alignment (`0:27.56`)** | Outro Hook `B65` (`2:27.1244`) | Chorus 3 `B61` (`2:17.9952`) | **`0.04 ms` grid delta · `+2.7 ms` onset lock** (`0.925` chroma sim) |
| **Ending Behavior** | Natural track fade-out (`B78–B85`, ends `1:14.70`) | Plays through Finale (`B73–B84`) & Fade (`B85–B92`, `1:41.05`) | Organic solo handoff to Mai; 23 s `-45 dB` video drone trimmed |

### 2. Arrangement & Energy Arc

| Clip Time | Bars | Deck A (*VHS*) | Deck B (*Mai*) | Measured RMS | Musical Role |
|---|---|---|---|---|---|
| `0:00.0 – 0:09.2` | M1–M4 | Breakdown Pt 1 (`B53–B56`, airy) | Organ Bridge Pt 1 (`B49–B52`, sparse) | `-18.8 dB` | Both open stripped and spacious together |
| `0:09.2 – 0:18.4` | M5–M8 | Breakdown Pt 2 (`B57–B60`, drums return) | Organ Bridge Pt 2 (`B53–B56`, vocals/organ) | `-16.5 dB` | VHS drives pulse under Mai's floating organ |
| `0:18.4 – 0:27.6` | M9–M12 | Pre-drop build (`B61–B64`) | Bridge riser (`B57–B60`) | `-15.9 dB` | Both tracks swell together into the drop |
| `0:27.6 – 0:55.1` | M13–M24 | **Outro Hook + Mix-Out (`B65–B76`)** | **Chorus 3 (`B61–B72`)** | `-14.1 dB` | Peak dual-vocal/synthwave hook locked beat-for-beat |
| `0:55.1 – 1:14.7` | M25–M33 | Natural fade-out (`B77–B85`, `-15 → -66 dB`) | **Finale (`B73–B80`)** | `-15.5 → -16.7 dB` | VHS gracefully recedes while Mai Finale stays full |
| `1:14.7 – 1:22.7` | M33–M36 | Silent (ended naturally) | Finale closing bars (`B81–B84`, solo) | `-17.1 dB` | Seamless transition into solo Mai |
| `1:22.7 – 1:41.1` | M37–M44 | Silent | **Stripped Vocal Fade (`B85–B92`)** | `-27.0 dB` → silence | Pure vocal outro with 3.5 s smooth cosine fade-out |

### 3. DSP & Mastering Chain (`../render_clip.py`)
1. **Pitch & Tempo Source:** Uses the pre-rendered Rubber Band 4.0 R3 fine-engine (`rubberband -3 --formant`) 48 kHz WAV variants (`vhs_gb_1045.wav` & `mai_gb_1045.wav`), decoded with `-4.5 dB` pre-gain from the clipped original MP3s.
2. **Mid-Track Anti-Click Envelopes:**
   - **Intro (`0:00.0`):** `25 ms` half-cosine ramp (`0.5 * (1 - cos(πt))`) on both slices so starting mid-track on Beat 1 has zero DC click (`0.000000` opening samples).
   - **VHS End (`1:14.70`):** `20 ms` raised-cosine micro-taper on the final samples of *VHS* (already at `-65 dB`) for clean zero-crossing exit.
   - **Mai Outro (`1:37.55 → 1:41.05`):** `3.5 s` raised-cosine fade-out at the end of Bar 92, cleanly removing the 23 s `-45 dB` music-video ambient drone tail.
3. **Equal-Power Blend:** Sample-accurate 50/50 equal-power sum (`cos(π/4) = 0.7071`, `-3.01 dB` per deck), matching both the full mix (`../render_mix.py`) and the live mixer UI's default crossfader law.
4. **Loudness & Headroom:** Integrated loudness normalized to `-14.0 LUFS` (`pyloudnorm`, final measured `-14.31 LUFS`) followed by a transparent `-1.0 dBTP` `tanh` soft-clip ceiling (`ceiling * tanh(x / ceiling)`, final 4× oversampled true peak `-4.32 dBTP`).

---

## Re-render or Tweak Later

### Re-render Programmatically
```bash
cd vhs-x-mai
../.venv/bin/python render_clip.py             # Clip 1: Full Breakdown -> Chorus 3 (1:41, dry 1.00x)
../.venv/bin/python render_clip_pt2_slowed.py  # Clip 2: Breakdown Pt 2 -> Chorus 3 (1:35, 0.90x Slowed + 50% Reverb)
../.venv/bin/python render_clip_pt2_dreamy.py  # Clip 3: Breakdown Pt 2 -> Chorus 3 (1:35, Dreamy + Subtle Mai Swell)
```

---

# Clip 2: Breakdown Pt 2 → Chorus 3 (`0.90× Slowed + 50% Reverb`)

**Mix Type:** Tape-Varispeed Slowed + Warm Synthwave Hall Reverb Cut (`94.05 BPM` · `−1.82 st` from G♭ maj → ~F maj / Dm)

## Saved Files
- **`VHS_x_Mai_BreakdownPt2_to_Chorus3_090x_Rev50.wav`** — Lossless 48 kHz / 16-bit stereo master (`1:35.25`, `18.3 MB`, `-14.29 LUFS`, `-4.41 dBTP` true peak)
- **`VHS_x_Mai_BreakdownPt2_to_Chorus3_090x_Rev50.mp3`** — Portable 320 kbps stereo MP3 (`3.8 MB`)
- **`vhs_breakdown_pt2_slowed_reverb.json`** — Clip metadata (`order: 2`), `0.90×` rendered milestones, `1.00×` dry source milestones, and pre-dialed UI recipe
- **Dry `1.00×` Trimmed Source Slices (for non-destructive live tweaking in the bottom mini-mixer):**
  - **`VHS_BreakdownPt2_to_End_Gb_104.5bpm_srcA.wav`** — Deck A (*VHS*): `B61` pickup → natural end `B85` (`0:56.85`, `10.9 MB`)
  - **`Mai_BridgeRiser_to_Fade_Gb_104.5bpm_srcB.wav`** — Deck B (*Mai*): `B57` pickup → vocal fade `B92` (`1:23.20`, `16.0 MB`)

## Mixing Logic (`../render_clip_pt2_slowed.py`)
1. **Clean Vocal Pickup Entry (`0:17.85` into Clip 1):** Mattyeux's rapid Breakdown Vocals Pt 2 begins with a two-syllable pickup (*"Comme ma…"*) at `0:18.00` right before Bar 61 Beat 1 (`0:18.373`). Starting both tracks together at the `0:17.85` breath valley (`VHS 2:17.41` / `Mai 2:08.29`) with a `25 ms` half-cosine ramp preserves the full *"Comme ma vie en 2018…"* attack with zero bleed from *"encore"* while staying sample-locked (`0.04 ms` grid delta) into Mai's *"mmm-hmm"* riser and the **Outro Hook × Chorus 3** drop.
2. **Gain Balance:** Equal-Power base (`cos(π/4) = 0.7071`) with **SRC A (*VHS*) `+0.0 dB`** and **SRC B (*Mai*) `+2.0 dB`** so Mai's vocals and Finale bloom prominently over the slowed synthwash.
3. **Exact `0.90×` Tape Varispeed:** Polyphase `10/9` resampling (`scipy.signal.resample_poly(mix, 10, 9)`), lowering tempo from `104.5` to `94.05 BPM` and pitching naturally down by `−1.82 st` with zero aliasing.
4. **Warm Synthwave Hall Reverb (`50%` mix · `3.2 s` decay · `Warm` tone):** Deterministic stereo hall IR (`24 ms` pre-delay, `3 ms` L/R stereo decorrelation, 2-stage warm LP damping, unit-RMS calibrated), filtered through a `180 Hz` 2nd-order HPF (keeps slowed bass punchy) and `3.79 kHz` warm LPF, padded with `2.8 s` of tail ring-out and a `0.8 s` cosine silence taper.
5. **Mastering:** `-14.0 LUFS` target (`pyloudnorm`, measured `-14.29 LUFS`) + `-1.0 dBTP` `tanh` soft-clip ceiling (measured `-4.41 dBTP`).

| Milestone | Dry Source Time (`1.00×`) | Rendered Time (`0.90×`) | Event |
|---|---|---|---|
| **Start** | `0:00.0` | `0:00.0` | VHS *"Comme ma vie en 2018…"* pickup + Mai *"mmm-hmm"* riser |
| **Locked Drop** | `0:09.7` | `0:10.8` | **VHS Outro Hook (`B65`) × Mai Chorus 3 (`B61`)** |
| **Mai Finale** | `0:37.3` | `0:41.4` | Mai Finale (`B73`) peaks as VHS begins natural fade |
| **VHS Ends** | `0:56.9` | `1:03.2` | VHS exits naturally (`B85`); Mai Finale plays solo |
| **Mai Vocal Fade** | `1:04.8 – 1:23.2` | `1:12.0 – 1:35.2` | Mai stripped vocal outro (`B85–B92`) + `2.8 s` hall reverb ring-out |

### Tweak Live in the Dual-Deck Mixer UI
```bash
cd vhs-x-mai
./start.sh
```
Open **http://127.0.0.1:8765** and scroll to **Short Mixes & Clips**:
- Use the inline **Source Clips · Live Tweak Mixer** right below the clip to play `SRC A` & `SRC B` in sync, solo/mute either slice, toggle `LOW` kill (`250 Hz`), nudge `±20 ms`, adjust Gain, or click **Save Tweaked Clip** to render a new `.wav` + `.mp3` card.
- Click **Load Trimmed Slices into Decks** to send just these two trimmed WAV slices to the main Deck A & Deck B for full 3-band EQ, DJ filter, Space Reverb, or Demucs vocal/instrumental stem splitting.

---

# Clip 3: Breakdown Pt 2 → Chorus 3 (`Dreamy · Subtle Mai Swell`)

**Mix Type:** Dreamy Tape-Varispeed Slowed + Warm Synthwave Hall Reverb (`0.90×`, `34%` rev, `3.4 s` decay) with Dynamic Pre-Drop Mai Gain Swell

## Saved Files
- **`VHS_x_Mai_BreakdownPt2_to_Chorus3_Dreamy_Swell.wav`** — Lossless 48 kHz / 16-bit stereo master (`1:35.25`, `18.3 MB`, `-14.31 LUFS`, `-4.34 dBTP` true peak)
- **`VHS_x_Mai_BreakdownPt2_to_Chorus3_Dreamy_Swell.mp3`** — Portable 320 kbps stereo MP3 (`3.8 MB`)
- **`vhs_breakdown_pt2_dreamy_swell.json`** — Clip metadata (`order: 3`), `0.90×` rendered milestones, `1.00×` dry source milestones, and pre-dialed `Dreamy` mixer recipe
- **Dry `1.00×` Source Slices (for live tweaking in a Mixer Tab):**
  - **`VHS_BreakdownPt2_to_End_Gb_104.5bpm_srcA.wav`** — Reused Deck A (*VHS*) slice (`0:56.85`, `0.0 dB` steady)
  - **`Mai_BridgeRiser_Swell_to_Fade_Gb_104.5bpm_srcB.wav`** — Deck B (*Mai*) slice (`1:23.20`) with the relative `−7.5 dB → 0.0 dB` pre-drop swell baked in (pairs with `deckState.B.gainDb = +1.5 dB` for `−6.0 → +1.5 dB` live playback)

## Mixing Logic (`../render_clip_pt2_dreamy.py`)
1. **Same Clean Breakdown Pt 2 Boundaries:** Opens on the `0:17.85` breath right before *"Comme ma vie en 2018…"* (`VHS 2:17.41` / `Mai 2:08.29`) through Mai's stripped vocal fade (`B92`).
2. **Subtle Pre-Drop Mai Gain Envelope (`−6.0 dB → +1.5 dB`):**
   - **Bars 1–2 (`0:00.0 – 0:05.69` @ `0.90×`):** Mai sits tucked at `−6.0 dB` (`−7.7` to `−9.6 dB` effective below VHS) so Mattyeux leads cleanly.
   - **Bars 3–4 (`0:05.69 – 0:10.79` @ `0.90×`, starting halfway through Breakdown Verse 2 at *"Si j'avais su à ce temps-là…"*):** Gentle back-loaded raised-cosine ramp (`u^1.2`) swells Mai from `−6.0 dB` to `+1.5 dB`, letting the final *"hmm hmm hmm"* rise organically to `~−3.1 dB` below VHS without overtaking VHS before Beat 1.
   - **Drop Onward (`0:10.79+` @ `0.90×`):** Locks smoothly at `+1.5 dB` for **Outro Hook × Chorus 3**, Finale (`0:41.41`), and solo Mai fade (`1:12.03`).
3. **Exact `Dreamy` Preset:** `0.90×` polyphase `10/9` varispeed (`94.05 BPM`, `−1.82 st`), `34%` warm hall reverb (`3.4 s` decay, `Warm` `0.45` tone = `180 Hz` HPF + `3.79 kHz` LPF, `2.8 s` tail pad), mastered to `-14.0 LUFS` target / `-1.0 dBTP` soft-clip ceiling.
