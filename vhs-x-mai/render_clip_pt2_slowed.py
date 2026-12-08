#!/usr/bin/env python3
"""Render the VHS Breakdown Vocals Pt 2 -> Chorus 3 (0.90x Slowed + 50% Reverb) clip & dry source slices."""

import json
import subprocess
from datetime import datetime, timezone
from pathlib import Path

import numpy as np
import pyloudnorm as pyln
import soundfile as sf
from scipy.signal import butter, fftconvolve, lfilter, resample_poly, sosfilt

BASE_DIR = Path(__file__).resolve().parent
VARIANTS_DIR = BASE_DIR / "audio" / "variants"
CLIPS_DIR = BASE_DIR / "clips"
CLIPS_DIR.mkdir(parents=True, exist_ok=True)

VHS_WAV = VARIANTS_DIR / "vhs_gb_1045.wav"  # -2 st @ 104.5 BPM (Gb maj / Ebm)
MAI_WAV = VARIANTS_DIR / "mai_gb_1045.wav"  # +1 st @ 104.5 BPM (Gb maj / Ebm)

CLIP_ID = "vhs_breakdown_pt2_slowed_reverb"
WAV_NAME = "VHS_x_Mai_BreakdownPt2_to_Chorus3_090x_Rev50.wav"
MP3_NAME = "VHS_x_Mai_BreakdownPt2_to_Chorus3_090x_Rev50.mp3"
SRC_A_NAME = "VHS_BreakdownPt2_to_End_Gb_104.5bpm_srcA.wav"
SRC_B_NAME = "Mai_BridgeRiser_to_Fade_Gb_104.5bpm_srcB.wav"

OUT_WAV = CLIPS_DIR / WAV_NAME
OUT_MP3 = CLIPS_DIR / MP3_NAME
OUT_SRC_A = CLIPS_DIR / SRC_A_NAME
OUT_SRC_B = CLIPS_DIR / SRC_B_NAME
OUT_JSON = CLIPS_DIR / f"{CLIP_ID}.json"

# Exact bar-aligned reference positions at 104.5 BPM
VHS_SCALE = 104.0 / 104.5
MAI_SCALE = 105.0 / 104.5

VHS_B53_SEC = 120.1394 * VHS_SCALE  # 119.5646 s (Breakdown start)
VHS_B65_SEC = 147.8317 * VHS_SCALE  # 147.1244 s (Outro Hook)
VHS_B73_SEC = 166.2932 * VHS_SCALE  # 165.4975 s (Mix-Out)

MAI_B49_SEC = 109.9095 * MAI_SCALE  # 110.4354 s (Organ Bridge)
MAI_B61_SEC = 137.3381 * MAI_SCALE  # 137.9952 s (Chorus 3)
MAI_B73_SEC = 164.7666 * MAI_SCALE  # 165.5550 s (Finale)
MAI_B85_SEC = 192.1952 * MAI_SCALE  # 193.1148 s (Fade)
MAI_B92_END_SEC = 210.48 * MAI_SCALE  # 211.4871 s (Clean end before 23 s video drone)

# Start cleanly at 0:17.85 into the Breakdown clip (~100 ms breath right before "Comme ma vie en 2018...",
# 523 ms before Bar 61 / Bar 57 Beat 1 at 18.373 s) so zero pickup consonant is clipped and zero "encore" bleeds in.
PICKUP_OFFSET_SEC = 17.85

VHS_START_SEC = VHS_B53_SEC + PICKUP_OFFSET_SEC  # 137.4146 s
MAI_START_SEC = MAI_B49_SEC + PICKUP_OFFSET_SEC  # 128.2854 s
DRY_DUR_SEC = MAI_B92_END_SEC - MAI_START_SEC    # ~83.20 s (1:23.20)

# Exact user mix & Slowed + Reverb settings from the live mini-mixer
GAIN_A_DB = 0.0
GAIN_B_DB = 2.0
SPEED_RATIO = 0.90        # Exact 9/10 varispeed (10/9 resample ratio -> 94.05 BPM, -1.82 st)
REVERB_MIX = 0.50         # 50% hall reverb
REVERB_DECAY_SEC = 3.2    # 3.2 s hall decay
REVERB_TONE = 0.45        # Warm synthwave hall tone (~3.79 kHz LPF + 180 Hz HPF)
REVERB_TAIL_PAD_SEC = 2.8 # Clean hall tail ring-out at clip end

TARGET_LUFS = -14.0
CEILING_LINEAR = 10 ** (-1.0 / 20.0)  # -1.0 dBTP = 0.89125


def soft_limit(audio: np.ndarray, ceiling: float = CEILING_LINEAR) -> np.ndarray:
    return ceiling * np.tanh(audio / ceiling)


def measure_true_peak_db(audio: np.ndarray) -> float:
    os4 = resample_poly(audio, 4, 1, axis=0)
    peak = float(np.max(np.abs(os4)) + 1e-12)
    return 20.0 * float(np.log10(peak))


def build_hall_ir(sr: int, seconds: float = 3.2, decay: float = 2.6, tone: float = 0.45) -> np.ndarray:
    """Deterministic stereo warm synthwave hall IR matching Web Audio createReverbImpulse()."""
    rng = np.random.default_rng(42)
    length = int(sr * seconds)
    ir = np.zeros((length, 2), dtype=np.float64)
    pre_delay = int(sr * 0.024)
    damp = 0.84 - tone * 0.56
    for ch in range(2):
        ch_delay = pre_delay + (int(sr * 0.003) if ch == 1 else 0)
        n = length - ch_delay
        t = np.linspace(0.0, 1.0, n, endpoint=False)
        env = np.power(1.0 - t, 1.8) * np.exp(-decay * t)
        white = rng.uniform(-1.0, 1.0, size=n)
        lp1 = lfilter([1.0 - damp], [1.0, -damp], white)
        d2 = damp * 0.7
        lp2 = lfilter([1.0 - d2], [1.0, -d2], lp1)
        ir[ch_delay:, ch] = lp2 * env
    # Unit-RMS stereo energy normalization (matches Web Audio ConvolverNode normalize=true calibration)
    rms_energy = np.sqrt(np.mean(np.sum(ir ** 2, axis=0)) + 1e-12)
    ir /= rms_energy
    return ir


def apply_warm_hall_reverb(
    audio: np.ndarray,
    sr: int,
    wet_mix: float = REVERB_MIX,
    decay_sec: float = REVERB_DECAY_SEC,
    tone: float = REVERB_TONE,
    tail_pad_sec: float = REVERB_TAIL_PAD_SEC,
) -> np.ndarray:
    ir = build_hall_ir(sr, seconds=decay_sec, decay=2.6, tone=tone)
    pad_frames = int(round(tail_pad_sec * sr))
    out_len = len(audio) + pad_frames

    # Convolve left and right channels with stereo decorrelated hall IR
    wet_l = fftconvolve(audio[:, 0], ir[:, 0], mode="full")[:out_len]
    wet_r = fftconvolve(audio[:, 1], ir[:, 1], mode="full")[:out_len]
    wet = np.column_stack([wet_l, wet_r])

    # High-pass at 180 Hz (keeps slowed sub-bass tight) + Warm low-pass matching reverbToneFreq(tone)
    tone_hz = 1600.0 * ((11000.0 / 1600.0) ** tone)
    sos_hpf = butter(2, 180.0, btype="highpass", fs=sr, output="sos")
    sos_lpf = butter(2, tone_hz, btype="lowpass", fs=sr, output="sos")
    wet = sosfilt(sos_hpf, wet, axis=0)
    wet = sosfilt(sos_lpf, wet, axis=0)

    # Dry/wet law calibrated to match Web Audio mini-mixer (ConvolverNode normalize=true + wet * 1.15)
    dry_gain = float(np.cos(wet_mix * 0.4 * np.pi * 0.5))
    wet_gain = float(wet_mix * 0.56)

    out = np.zeros((out_len, 2), dtype=np.float64)
    out[: len(audio)] += audio * dry_gain
    out += wet * wet_gain

    # Smooth 0.8 s raised-cosine tail end taper so reverb decays silently to 0
    tail_fade = min(int(0.8 * sr), pad_frames)
    if tail_fade > 0:
        t = np.linspace(0.0, np.pi, tail_fade)
        out[-tail_fade:] *= (0.5 * (1.0 + np.cos(t)))[:, None]
    return out


def main():
    vhs, sr_a = sf.read(VHS_WAV, dtype="float64")
    mai, sr_b = sf.read(MAI_WAV, dtype="float64")
    assert sr_a == sr_b == 48000, f"Unexpected sample rates: {sr_a}, {sr_b}"
    sr = sr_a

    a_start = int(round(VHS_START_SEC * sr))
    b_start = int(round(MAI_START_SEC * sr))
    dry_frames = int(round(DRY_DUR_SEC * sr))

    # 1. Slice dry trimmed source clips (1.00x Gb maj @ 104.5 BPM) for live tweaking in mini-mixer
    a_seg = vhs[a_start : a_start + dry_frames].copy()
    vhs_rem_sec = len(a_seg) / sr

    a_taper = min(int(0.020 * sr), len(a_seg))
    if a_taper > 0:
        t = np.linspace(0.0, np.pi, a_taper)
        a_seg[-a_taper:] *= (0.5 * (1.0 + np.cos(t)))[:, None]

    b_seg = mai[b_start : b_start + dry_frames].copy()

    # 25 ms smooth half-cosine anti-click fade-in (completes cleanly inside the 100 ms breath before "Comme")
    fade_in = int(0.025 * sr)
    in_env = (0.5 * (1.0 - np.cos(np.linspace(0.0, np.pi, fade_in))))[:, None]
    a_seg[:fade_in] *= in_env
    b_seg[:fade_in] *= in_env

    # 3.5 s smooth raised-cosine outro fade on Mai (B92 end, trimming 23 s video drone)
    fade_out = int(3.5 * sr)
    out_env = (0.5 * (1.0 + np.cos(np.linspace(0.0, np.pi, fade_out))))[:, None]
    b_seg[-fade_out:] *= out_env

    # Save exact dry 1.00x trimmed source slices so user can freely tweak speed/reverb/gain up or down
    sf.write(OUT_SRC_A, a_seg.astype(np.float32), sr, subtype="PCM_16")
    sf.write(OUT_SRC_B, b_seg.astype(np.float32), sr, subtype="PCM_16")

    # 2. Equal-Power sum with exact user balance: SRC A +0.0 dB, SRC B +2.0 dB
    eq_power = np.cos(np.pi / 4.0)
    gain_a = eq_power * (10 ** (GAIN_A_DB / 20.0))
    gain_b = eq_power * (10 ** (GAIN_B_DB / 20.0))

    mix_dry = np.zeros((dry_frames, 2), dtype=np.float64)
    mix_dry[: len(a_seg)] += a_seg * gain_a
    mix_dry[: len(b_seg)] += b_seg * gain_b

    # 3. Exact 0.90x tape varispeed (10/9 polyphase resampling: tempo 94.05 BPM, pitch -1.82 st)
    mix_slowed = resample_poly(mix_dry, 10, 9, axis=0)

    # 4. Warm 50% Synthwave Hall Reverb (3.2 s decay, 180 Hz HPF, Warm 0.45 tone + 2.8 s tail pad)
    mix = apply_warm_hall_reverb(
        mix_slowed,
        sr,
        wet_mix=REVERB_MIX,
        decay_sec=REVERB_DECAY_SEC,
        tone=REVERB_TONE,
        tail_pad_sec=REVERB_TAIL_PAD_SEC,
    )

    # 5. Integrated loudness normalization (-14.0 LUFS) + -1.0 dBTP soft-clip ceiling
    meter = pyln.Meter(sr)
    cur_lufs = meter.integrated_loudness(mix)
    mix = soft_limit(mix * (10 ** ((TARGET_LUFS - cur_lufs) / 20.0)), CEILING_LINEAR)

    post_lufs = meter.integrated_loudness(mix)
    if abs(post_lufs - TARGET_LUFS) > 0.15:
        mix = soft_limit(mix * (10 ** ((TARGET_LUFS - post_lufs) / 20.0)), CEILING_LINEAR)

    final_lufs = float(meter.integrated_loudness(mix))
    true_peak_db = measure_true_peak_db(mix)
    sample_peak_db = float(20.0 * np.log10(np.max(np.abs(mix)) + 1e-12))

    # 6. Export 48 kHz / 16-bit lossless stereo WAV + 320 kbps MP3
    sf.write(OUT_WAV, mix.astype(np.float32), sr, subtype="PCM_16")
    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-y", "-i", str(OUT_WAV),
            "-c:a", "libmp3lame", "-b:a", "320k",
            "-metadata", "title=VHS x Mai — Breakdown Pt 2 to Chorus 3 (0.90x Slowed + 50% Reverb)",
            "-metadata", "artist=Mattyeux x VIDEOCLUB",
            str(OUT_MP3),
        ],
        check=True,
    )

    # Dry source-time markers (1.00x) and rendered slowed markers (0.90x)
    src_drop = round(VHS_B65_SEC - VHS_START_SEC, 2)
    src_mixout = round(VHS_B73_SEC - VHS_START_SEC, 2)
    src_finale = round(MAI_B73_SEC - MAI_START_SEC, 2)
    src_vhs_end = round(vhs_rem_sec, 2)
    src_fade = round(MAI_B85_SEC - MAI_START_SEC, 2)
    dry_dur = round(dry_frames / sr, 2)
    rendered_dur = round(len(mix) / sr, 2)

    source_markers = [
        {"label": "Start (Breakdown Pt 2 + Riser)", "time": 0.0, "color": "#38bdf8"},
        {"label": "Drop (Outro Hook × Chorus 3)", "time": src_drop, "color": "#ff3d8b"},
        {"label": "Mai Finale (VHS fading)", "time": src_finale, "color": "#ff8a3d"},
        {"label": "VHS Ends", "time": src_vhs_end, "color": "#2de2e6"},
        {"label": "Mai Vocal Fade", "time": src_fade, "color": "#22c55e"},
    ]
    rendered_markers = [
        {**mk, "time": round(mk["time"] / SPEED_RATIO, 2)} for mk in source_markers
    ]

    clip_meta = {
        "id": CLIP_ID,
        "order": 2,
        "title": "Breakdown Pt 2 → Chorus 3 (0.90× Slowed + 50% Reverb)",
        "subtitle": (
            "Opens right before VHS Breakdown Vocals Pt 2 (“Comme ma vie en 2018…”) + Mai mmm-hmm riser, "
            "slowed to 0.90× (94.0 BPM, −1.8 st) with 50% warm hall reverb (3.2 s) & Mai +2.0 dB."
        ),
        "featured": True,
        "tags": ["0.90× Slowed", "50% Reverb", "94.0 BPM", "Mai +2.0 dB"],
        "createdAt": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
        "durationSec": rendered_dur,
        "lufs": round(final_lufs, 1),
        "truePeakDb": round(true_peak_db, 1),
        "audio": {
            "wav": WAV_NAME,
            "mp3": MP3_NAME,
        },
        "sources": {
            "A": {
                "label": "Mattyeux — VHS (Breakdown Pt 2 → End)",
                "shortLabel": "VHS · Breakdown Pt 2 → End",
                "sectionRange": "B61 pickup → B85 (2:17.41 → 3:14.26)",
                "file": SRC_A_NAME,
                "durationSec": src_vhs_end,
                "baseBpm": 104.5,
                "semitones": -2.0,
                "keyLabel": "Gb maj / Ebm (2B)",
                "cues": [
                    {"label": "Breakdown Pt 2", "time": 0.0, "color": "#38bdf8"},
                    {"label": "Outro Hook (B65)", "time": src_drop, "color": "#ff3d8b"},
                    {"label": "Mix-Out (B73)", "time": src_mixout, "color": "#22c55e"},
                ],
            },
            "B": {
                "label": "VIDEOCLUB — Mai (Bridge Riser → Fade)",
                "shortLabel": "Mai · Bridge Riser → Fade",
                "sectionRange": "B57 pickup → B92 (2:08.29 → 3:31.49)",
                "file": SRC_B_NAME,
                "durationSec": dry_dur,
                "baseBpm": 104.5,
                "semitones": 1.0,
                "keyLabel": "Gb maj / Ebm (2B)",
                "cues": [
                    {"label": "Bridge Riser (B57)", "time": 0.0, "color": "#a78bfa"},
                    {"label": "Chorus 3 (B61)", "time": src_drop, "color": "#ff5d5d"},
                    {"label": "Finale (B73)", "time": src_finale, "color": "#ff3d8b"},
                    {"label": "Fade (B85)", "time": src_fade, "color": "#22c55e"},
                ],
            },
        },
        "markers": rendered_markers,
        "sourceMarkers": source_markers,
        "deckState": {
            "masterBpm": 104.5,
            "masterSpeed": SPEED_RATIO,
            "masterReverbMix": REVERB_MIX,
            "masterReverbDecay": REVERB_DECAY_SEC,
            "masterReverbTone": REVERB_TONE,
            "crossfader": 0.5,
            "xfadeCurve": "equal-power",
            "trimEndSec": round(DRY_DUR_SEC, 4),
            "fadeOutSec": 3.5,
            "A": {
                "variantId": "a_gb_1045",
                "cueSec": round(VHS_START_SEC, 4),
                "cueLabel": "Breakdown Pt 2 (B61)",
                "entryDelay": 0.0,
                "gainDb": GAIN_A_DB,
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
                "cueSec": round(MAI_START_SEC, 4),
                "cueLabel": "Bridge Riser (B57)",
                "entryDelay": 0.0,
                "gainDb": GAIN_B_DB,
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
    print(f"Source A WAV:  {OUT_SRC_A} ({OUT_SRC_A.stat().st_size / 1e6:.2f} MB · {src_vhs_end:.2f}s dry)")
    print(f"Source B WAV:  {OUT_SRC_B} ({OUT_SRC_B.stat().st_size / 1e6:.2f} MB · {dry_dur:.2f}s dry)")
    print(f"Clip Metadata: {OUT_JSON}")
    print(
        f"Duration:      {rendered_dur:.2f} s ({rendered_dur/60:.2f} min) | "
        f"Integrated: {final_lufs:.2f} LUFS | Sample Peak: {sample_peak_db:+.2f} dBFS | True Peak: {true_peak_db:+.2f} dBTP"
    )
    print(
        f"Milestones (0.90x): Drop @{rendered_markers[1]['time']:.2f}s | "
        f"Finale @{rendered_markers[2]['time']:.2f}s | VHS Ends @{rendered_markers[3]['time']:.2f}s | "
        f"Fade @{rendered_markers[4]['time']:.2f}s"
    )


if __name__ == "__main__":
    main()
