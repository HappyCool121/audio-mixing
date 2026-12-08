#!/usr/bin/env python3
"""Render the VHS Breakdown -> Outro Hook x Mai Chorus 3 short mix clip (Gb maj, 104.5 BPM)."""

import json
import subprocess
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pyloudnorm as pyln
import soundfile as sf
from scipy.signal import resample_poly

BASE_DIR = Path(__file__).resolve().parent
VARIANTS_DIR = BASE_DIR / "audio" / "variants"
CLIPS_DIR = BASE_DIR / "clips"
CLIPS_DIR.mkdir(parents=True, exist_ok=True)

VHS_WAV = VARIANTS_DIR / "vhs_gb_1045.wav"  # -2 st @ 104.5 BPM (Gb maj / Ebm)
MAI_WAV = VARIANTS_DIR / "mai_gb_1045.wav"  # +1 st @ 104.5 BPM (Gb maj / Ebm)

CLIP_ID = "vhs_breakdown_x_mai_chorus3"
WAV_NAME = "VHS_x_Mai_Breakdown_to_Chorus3_Gb_104.5bpm.wav"
MP3_NAME = "VHS_x_Mai_Breakdown_to_Chorus3_Gb_104.5bpm.mp3"
SRC_A_NAME = "VHS_Breakdown_to_End_Gb_104.5bpm_srcA.wav"
SRC_B_NAME = "Mai_OrganBridge_to_Fade_Gb_104.5bpm_srcB.wav"
OUT_WAV = CLIPS_DIR / WAV_NAME
OUT_MP3 = CLIPS_DIR / MP3_NAME
OUT_SRC_A = CLIPS_DIR / SRC_A_NAME
OUT_SRC_B = CLIPS_DIR / SRC_B_NAME
OUT_JSON = CLIPS_DIR / f"{CLIP_ID}.json"

# Exact bar-aligned cue offsets scaled to 104.5 BPM:
# - VHS Breakdown (B53): 120.1394 * (104.0 / 104.5) = 119.5646 s -> 12 bars before Outro Hook (B65)
# - Mai Organ Bridge (B49): 109.9095 * (105.0 / 104.5) = 110.4354 s -> 12 bars before Chorus 3 (B61)
# - Both drop locked at +27.56 s (Outro Hook B65 x Chorus 3 B61); VHS ends naturally at ~1:14.70
# - Clip finishes cleanly at Mai Bar 92 end (210.48 * 105.0 / 104.5 = 211.49 s), trimming the 23 s video drone
VHS_SCALE = 104.0 / 104.5
MAI_SCALE = 105.0 / 104.5

VHS_CUE_SEC = 120.1394 * VHS_SCALE
VHS_DROP_SEC = 147.8317 * VHS_SCALE

MAI_CUE_SEC = 109.9095 * MAI_SCALE
MAI_DROP_SEC = 137.3381 * MAI_SCALE
MAI_FINALE_SEC = 164.7666 * MAI_SCALE
MAI_FADE_SEC = 192.1952 * MAI_SCALE
MAI_END_SEC = 210.48 * MAI_SCALE

MIX_DUR_SEC = MAI_END_SEC - MAI_CUE_SEC  # ~101.05 s (1:41.05)

TARGET_LUFS = -14.0
CEILING_LINEAR = 10 ** (-1.0 / 20.0)  # -1.0 dBTP = 0.89125


def soft_limit(audio: np.ndarray, ceiling: float = CEILING_LINEAR) -> np.ndarray:
    """Transparent soft-clip ceiling at -1.0 dBTP matching the Web Audio master soft limiter."""
    return ceiling * np.tanh(audio / ceiling)


def measure_true_peak_db(audio: np.ndarray) -> float:
    """Measure 4x oversampled true peak in dBTP."""
    os4 = resample_poly(audio, 4, 1, axis=0)
    peak = float(np.max(np.abs(os4)) + 1e-12)
    return 20.0 * float(np.log10(peak))


def main():
    vhs, sr_a = sf.read(VHS_WAV, dtype="float64")
    mai, sr_b = sf.read(MAI_WAV, dtype="float64")
    assert sr_a == sr_b == 48000, f"Unexpected sample rates: {sr_a}, {sr_b}"
    sr = sr_a

    a_start = int(round(VHS_CUE_SEC * sr))
    b_start = int(round(MAI_CUE_SEC * sr))
    total_frames = int(round(MIX_DUR_SEC * sr))

    # VHS plays all the way to its natural end (~74.70 s after B53)
    a_seg = vhs[a_start : a_start + total_frames].copy()
    vhs_rem_sec = len(a_seg) / sr

    # Click-safety 20 ms cosine micro-taper at the final samples of VHS (already ~-65 dB)
    a_taper = min(int(0.020 * sr), len(a_seg))
    if a_taper > 0:
        t = np.linspace(0.0, np.pi, a_taper)
        a_seg[-a_taper:] *= (0.5 * (1.0 + np.cos(t)))[:, None]

    # Mai plays through Finale & stripped vocal fade to B92 end (~101.05 s)
    b_seg = mai[b_start : b_start + total_frames].copy()

    # Apply the exact same 25 ms anti-click fade-in and 3.5 s Mai outro fade to the individual
    # source slices so playing srcA + srcB in sync matches the rendered clip seamlessly.
    fade_in = int(0.025 * sr)
    t_in = np.linspace(0.0, np.pi, fade_in)
    in_env = (0.5 * (1.0 - np.cos(t_in)))[:, None]
    a_seg[:fade_in] *= in_env
    b_seg[:fade_in] *= in_env

    fade_out = int(3.5 * sr)
    t_out = np.linspace(0.0, np.pi, fade_out)
    b_seg[-fade_out:] *= (0.5 * (1.0 + np.cos(t_out)))[:, None]

    # Save exact trimmed key-matched source slices for the inline mini-mixer & deck tweaking
    sf.write(OUT_SRC_A, a_seg.astype(np.float32), sr, subtype="PCM_16")
    sf.write(OUT_SRC_B, b_seg.astype(np.float32), sr, subtype="PCM_16")

    # Equal-Power 50/50 sum matching render_mix.py and live mixer defaults
    mix = np.zeros((total_frames, 2), dtype=np.float64)
    eq_power = np.cos(np.pi / 4.0)  # 0.7071 (-3.01 dB per deck)
    mix[: len(a_seg)] += a_seg * eq_power
    mix[: len(b_seg)] += b_seg * eq_power

    # Integrated loudness normalization (-14.0 LUFS) + -1.0 dBTP soft ceiling
    meter = pyln.Meter(sr)
    cur_lufs = meter.integrated_loudness(mix)
    gain_db = TARGET_LUFS - cur_lufs
    mix = soft_limit(mix * (10 ** (gain_db / 20.0)), CEILING_LINEAR)

    # Fine pass to confirm exact target LUFS after soft limiting
    post_lufs = meter.integrated_loudness(mix)
    if abs(post_lufs - TARGET_LUFS) > 0.15:
        mix = soft_limit(mix * (10 ** ((TARGET_LUFS - post_lufs) / 20.0)), CEILING_LINEAR)

    final_lufs = float(meter.integrated_loudness(mix))
    true_peak_db = measure_true_peak_db(mix)
    sample_peak_db = float(20.0 * np.log10(np.max(np.abs(mix)) + 1e-12))

    # Export 48 kHz / 16-bit lossless stereo WAV + 320 kbps MP3
    sf.write(OUT_WAV, mix.astype(np.float32), sr, subtype="PCM_16")
    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-y", "-i", str(OUT_WAV),
            "-c:a", "libmp3lame", "-b:a", "320k",
            "-metadata", "title=VHS x Mai — Breakdown to Chorus 3 (Gb Maj 104.5 BPM)",
            "-metadata", "artist=Mattyeux x VIDEOCLUB",
            str(OUT_MP3),
        ],
        check=True,
    )

    drop_rel = round(VHS_DROP_SEC - VHS_CUE_SEC, 2)
    finale_rel = round(MAI_FINALE_SEC - MAI_CUE_SEC, 2)
    vhs_end_rel = round(vhs_rem_sec, 2)
    fade_rel = round(MAI_FADE_SEC - MAI_CUE_SEC, 2)
    dur_sec = round(total_frames / sr, 2)

    clip_meta = {
        "id": CLIP_ID,
        "order": 1,
        "title": "Breakdown → Outro Hook × Chorus 3",
        "subtitle": (
            "VHS Breakdown (B53) + Mai Organ Bridge (B49) build 12 bars into a beat-locked "
            "Outro Hook × Chorus 3 drop; VHS fades naturally while Mai plays out through Finale & Fade."
        ),
        "featured": True,
        "tags": ["Gb maj", "104.5 BPM", "Equal-Power", "12-bar drop lock"],
        "createdAt": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
        "durationSec": dur_sec,
        "lufs": round(final_lufs, 1),
        "truePeakDb": round(true_peak_db, 1),
        "audio": {
            "wav": WAV_NAME,
            "mp3": MP3_NAME,
        },
        "sources": {
            "A": {
                "label": "Mattyeux — VHS (Breakdown → End)",
                "shortLabel": "VHS · Breakdown → End",
                "sectionRange": "B53 → B85 (1:59.56 → 3:14.26)",
                "file": SRC_A_NAME,
                "durationSec": vhs_end_rel,
                "baseBpm": 104.5,
                "semitones": -2.0,
                "keyLabel": "Gb maj / Ebm (2B)",
                "cues": [
                    {"label": "Breakdown (B53)", "time": 0.0, "color": "#38bdf8"},
                    {"label": "Outro Hook (B65)", "time": drop_rel, "color": "#ff3d8b"},
                    {"label": "Mix-Out (B73)", "time": round((166.2932 * VHS_SCALE) - VHS_CUE_SEC, 4), "color": "#22c55e"},
                ],
            },
            "B": {
                "label": "VIDEOCLUB — Mai (Organ Bridge → Fade)",
                "shortLabel": "Mai · Organ Bridge → Fade",
                "sectionRange": "B49 → B92 (1:50.44 → 3:31.49)",
                "file": SRC_B_NAME,
                "durationSec": dur_sec,
                "baseBpm": 104.5,
                "semitones": 1.0,
                "keyLabel": "Gb maj / Ebm (2B)",
                "cues": [
                    {"label": "Organ Bridge (B49)", "time": 0.0, "color": "#a78bfa"},
                    {"label": "Chorus 3 (B61)", "time": drop_rel, "color": "#ff5d5d"},
                    {"label": "Finale (B73)", "time": finale_rel, "color": "#ff3d8b"},
                    {"label": "Fade (B85)", "time": fade_rel, "color": "#22c55e"},
                ],
            },
        },
        "markers": [
            {"label": "Start (Breakdown + Bridge)", "time": 0.0, "color": "#38bdf8"},
            {"label": "Drop (Outro Hook × Chorus 3)", "time": drop_rel, "color": "#ff3d8b"},
            {"label": "Mai Finale (VHS fading)", "time": finale_rel, "color": "#ff8a3d"},
            {"label": "VHS Ends", "time": vhs_end_rel, "color": "#2de2e6"},
            {"label": "Mai Vocal Fade", "time": fade_rel, "color": "#22c55e"},
        ],
        "deckState": {
            "masterBpm": 104.5,
            "crossfader": 0.5,
            "xfadeCurve": "equal-power",
            "trimEndSec": round(MIX_DUR_SEC, 4),
            "fadeOutSec": 3.5,
            "A": {
                "variantId": "a_gb_1045",
                "cueSec": round(VHS_CUE_SEC, 4),
                "cueLabel": "Breakdown (B53)",
                "entryDelay": 0.0,
                "gainDb": 0.0,
                "eqLow": 0.0,
                "eqMid": 0.0,
                "eqHigh": 0.0,
                "killLow": False,
                "killMid": False,
                "killHigh": False,
                "filterPos": 0.0,
                "filterQ": 2.2,
                "reverbSend": 0.0,
                "pan": 0.0,
            },
            "B": {
                "variantId": "b_gb_1045",
                "cueSec": round(MAI_CUE_SEC, 4),
                "cueLabel": "Organ Bridge (B49)",
                "entryDelay": 0.0,
                "gainDb": 0.0,
                "eqLow": 0.0,
                "eqMid": 0.0,
                "eqHigh": 0.0,
                "killLow": False,
                "killMid": False,
                "killHigh": False,
                "filterPos": 0.0,
                "filterQ": 2.2,
                "reverbSend": 0.0,
                "pan": 0.0,
            },
        },
    }
    OUT_JSON.write_text(json.dumps(clip_meta, indent=2) + "\n")

    print(f"Rendered WAV:  {OUT_WAV} ({OUT_WAV.stat().st_size / 1e6:.2f} MB)")
    print(f"Rendered MP3:  {OUT_MP3} ({OUT_MP3.stat().st_size / 1e6:.2f} MB)")
    print(f"Source A WAV:  {OUT_SRC_A} ({OUT_SRC_A.stat().st_size / 1e6:.2f} MB · {vhs_end_rel:.2f}s)")
    print(f"Source B WAV:  {OUT_SRC_B} ({OUT_SRC_B.stat().st_size / 1e6:.2f} MB · {dur_sec:.2f}s)")
    print(f"Clip Metadata: {OUT_JSON}")
    print(
        f"Duration:      {dur_sec:.2f} s | Integrated: {final_lufs:.2f} LUFS | "
        f"Sample Peak: {sample_peak_db:+.2f} dBFS | True Peak: {true_peak_db:+.2f} dBTP"
    )
    print(
        f"Alignment:     VHS B53 ({VHS_CUE_SEC:.4f}s) + Mai B49 ({MAI_CUE_SEC:.4f}s) -> "
        f"Drop @{drop_rel:.2f}s (grid delta {abs((VHS_DROP_SEC - VHS_CUE_SEC) - (MAI_DROP_SEC - MAI_CUE_SEC))*1000:.2f} ms) -> "
        f"VHS ends @{vhs_end_rel:.2f}s -> Mai fade ends @{dur_sec:.2f}s"
    )


if __name__ == "__main__":
    main()
