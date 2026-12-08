#!/usr/bin/env python3
"""Render the VHS Breakdown Pt 2 -> Chorus 3 (Dreamy 0.90x + 34% Reverb + Subtle Mai Swell) clip."""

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

CLIP_ID = "vhs_breakdown_pt2_dreamy_swell"
WAV_NAME = "VHS_x_Mai_BreakdownPt2_to_Chorus3_Dreamy_Swell.wav"
MP3_NAME = "VHS_x_Mai_BreakdownPt2_to_Chorus3_Dreamy_Swell.mp3"
SRC_A_NAME = "VHS_BreakdownPt2_to_End_Gb_104.5bpm_srcA.wav"
SRC_B_NAME = "Mai_BridgeRiser_Swell_to_Fade_Gb_104.5bpm_srcB.wav"

OUT_WAV = CLIPS_DIR / WAV_NAME
OUT_MP3 = CLIPS_DIR / MP3_NAME
OUT_SRC_A = CLIPS_DIR / SRC_A_NAME
OUT_SRC_B = CLIPS_DIR / SRC_B_NAME
OUT_JSON = CLIPS_DIR / f"{CLIP_ID}.json"

# Exact bar-aligned reference positions at 104.5 BPM
VHS_SCALE = 104.0 / 104.5
MAI_SCALE = 105.0 / 104.5
BAR_SEC = 240.0 / 104.5  # 2.29665 s per bar @ 104.5 BPM

VHS_B53_SEC = 120.1394 * VHS_SCALE  # 119.5646 s (Breakdown start)
VHS_B65_SEC = 147.8317 * VHS_SCALE  # 147.1244 s (Outro Hook)
VHS_B73_SEC = 166.2932 * VHS_SCALE  # 165.4975 s (Mix-Out)

MAI_B49_SEC = 109.9095 * MAI_SCALE  # 110.4354 s (Organ Bridge)
MAI_B61_SEC = 137.3381 * MAI_SCALE  # 137.9952 s (Chorus 3)
MAI_B73_SEC = 164.7666 * MAI_SCALE  # 165.5550 s (Finale)
MAI_B85_SEC = 192.1952 * MAI_SCALE  # 193.1148 s (Fade)
MAI_B92_END_SEC = 210.48 * MAI_SCALE  # 211.4871 s (Clean end before 23 s video drone)

# Same clean Breakdown Pt 2 pickup entry as latest clip mix (~100 ms breath before "Comme ma vie en 2018...")
PICKUP_OFFSET_SEC = 17.85

VHS_START_SEC = VHS_B53_SEC + PICKUP_OFFSET_SEC  # 137.4146 s
MAI_START_SEC = MAI_B49_SEC + PICKUP_OFFSET_SEC  # 128.2854 s
DRY_DUR_SEC = MAI_B92_END_SEC - MAI_START_SEC    # ~83.20 s (1:23.20)

SRC_DROP_SEC = VHS_B65_SEC - VHS_START_SEC       # 9.7098 s dry (10.79 s @ 0.90x)

# ---------------------------------------------------------------------------
# Tunable Dynamic Mai Swell & Dreamy Preset Parameters
# ---------------------------------------------------------------------------
GAIN_A_DB = 0.0                # VHS stays steady at 0.0 dB
MAI_PRE_GAIN_DB = -6.0         # Mai tucked quietly underneath VHS through Bars 1-2
MAI_DROP_GAIN_DB = 1.5         # Mai level locked from Chorus 3 drop onward
SWELL_BARS_BEFORE_DROP = 2.0   # Starts at Bar 63 Beat 1 ("Si j'avais su a ce temps-la...")
SWELL_CURVE_POWER = 1.2        # Gentle back-loaded ease-in (subtle "hmm mm mm", not telegraphed)

SWELL_START_SEC = SRC_DROP_SEC - SWELL_BARS_BEFORE_DROP * BAR_SEC  # 5.1165 s dry (5.69 s @ 0.90x)

# Exact Dreamy preset from Web Audio Mixer UI (0.90x, 34% rev, 3.4 s decay, Warm tone)
SPEED_RATIO = 0.90             # Exact 9/10 varispeed (10/9 resample -> 94.05 BPM, -1.82 st)
REVERB_MIX = 0.34              # 34% warm hall reverb
REVERB_DECAY_SEC = 3.4         # 3.4 s hall decay
REVERB_TONE = 0.45             # Warm synthwave hall tone (~3.79 kHz LPF + 180 Hz HPF)
REVERB_TAIL_PAD_SEC = 2.8      # Clean hall tail ring-out at clip end

TARGET_LUFS = -14.0
CEILING_LINEAR = 10 ** (-1.0 / 20.0)  # -1.0 dBTP = 0.89125


def soft_limit(audio: np.ndarray, ceiling: float = CEILING_LINEAR) -> np.ndarray:
    return ceiling * np.tanh(audio / ceiling)


def measure_true_peak_db(audio: np.ndarray) -> float:
    os4 = resample_poly(audio, 4, 1, axis=0)
    peak = float(np.max(np.abs(os4)) + 1e-12)
    return 20.0 * float(np.log10(peak))


def build_mai_gain_envelope(
    num_frames: int,
    sr: int,
    pre_db: float = MAI_PRE_GAIN_DB,
    drop_db: float = MAI_DROP_GAIN_DB,
    swell_start_sec: float = SWELL_START_SEC,
    drop_sec: float = SRC_DROP_SEC,
    curve_power: float = SWELL_CURVE_POWER,
) -> tuple[np.ndarray, np.ndarray]:
    """Return (gain_db, linear_gain) per sample for Mai's subtle pre-drop swell."""
    t = np.arange(num_frames, dtype=np.float64) / sr
    gain_db = np.full(num_frames, pre_db, dtype=np.float64)

    in_ramp = (t > swell_start_sec) & (t < drop_sec)
    u = (t[in_ramp] - swell_start_sec) / (drop_sec - swell_start_sec)
    w = 0.5 * (1.0 - np.cos(np.pi * np.power(u, curve_power)))
    gain_db[in_ramp] = pre_db + (drop_db - pre_db) * w
    gain_db[t >= drop_sec] = drop_db

    linear_gain = np.power(10.0, gain_db / 20.0)
    return gain_db, linear_gain


def build_hall_ir(sr: int, seconds: float = 3.4, decay: float = 2.6, tone: float = 0.45) -> np.ndarray:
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

    wet_l = fftconvolve(audio[:, 0], ir[:, 0], mode="full")[:out_len]
    wet_r = fftconvolve(audio[:, 1], ir[:, 1], mode="full")[:out_len]
    wet = np.column_stack([wet_l, wet_r])

    tone_hz = 1600.0 * ((11000.0 / 1600.0) ** tone)
    sos_hpf = butter(2, 180.0, btype="highpass", fs=sr, output="sos")
    sos_lpf = butter(2, tone_hz, btype="lowpass", fs=sr, output="sos")
    wet = sosfilt(sos_hpf, wet, axis=0)
    wet = sosfilt(sos_lpf, wet, axis=0)

    dry_gain = float(np.cos(wet_mix * 0.4 * np.pi * 0.5))
    wet_gain = float(wet_mix * 0.56)

    out = np.zeros((out_len, 2), dtype=np.float64)
    out[: len(audio)] += audio * dry_gain
    out += wet * wet_gain

    tail_fade = min(int(0.8 * sr), pad_frames)
    if tail_fade > 0:
        t = np.linspace(0.0, np.pi, tail_fade)
        out[-tail_fade:] *= (0.5 * (1.0 + np.cos(t)))[:, None]
    return out


def print_swell_audit(a_eff: np.ndarray, b_eff: np.ndarray, mai_db_env: np.ndarray, sr: int) -> None:
    """Print half-bar effective RMS balance from Bar 1a through Bar 6b to verify the subtle swell."""
    b61 = SRC_DROP_SEC - 4.0 * BAR_SEC
    print("\nHalf-Bar Swell Balance Audit (Effective Mix Levels Before Varispeed/Reverb):")
    print("Seg    | 0.90x Time  | Mai Gain (dB) | VHS RMS | Mai RMS | Mai - VHS")
    print("-------+-------------+---------------+---------+---------+----------")
    for i in range(12):
        t0 = b61 + i * (BAR_SEC / 2.0)
        t1 = t0 + (BAR_SEC / 2.0)
        s0, s1 = max(0, int(round(t0 * sr))), int(round(t1 * sr))
        ra = 20.0 * np.log10(np.sqrt(np.mean(a_eff[s0:s1] ** 2)) + 1e-12)
        rb = 20.0 * np.log10(np.sqrt(np.mean(b_eff[s0:s1] ** 2)) + 1e-12)
        g0, g1 = float(mai_db_env[s0]), float(mai_db_env[min(s1 - 1, len(mai_db_env) - 1)])
        bar_idx = 1 + i // 2
        half = "a" if i % 2 == 0 else "b"
        tag = ""
        if i == 4:
            tag = "  <-- Swell Start (Si j'avais su...)"
        elif i == 8:
            tag = "  <-- DROP (Chorus 3 x Outro Hook)"
        print(
            f"Bar {bar_idx}{half} | {t0/SPEED_RATIO:5.2f}-{t1/SPEED_RATIO:5.2f}s "
            f"| {g0:+5.2f} -> {g1:+5.2f} | {ra:7.2f} | {rb:7.2f} | {rb - ra:+6.2f} dB{tag}"
        )
    print()


def main():
    vhs, sr_a = sf.read(VHS_WAV, dtype="float64")
    mai, sr_b = sf.read(MAI_WAV, dtype="float64")
    assert sr_a == sr_b == 48000, f"Unexpected sample rates: {sr_a}, {sr_b}"
    sr = sr_a

    a_start = int(round(VHS_START_SEC * sr))
    b_start = int(round(MAI_START_SEC * sr))
    dry_frames = int(round(DRY_DUR_SEC * sr))

    # 1. Slice dry 1.00x segments (Gb maj @ 104.5 BPM)
    a_seg = vhs[a_start : a_start + dry_frames].copy()
    vhs_rem_sec = len(a_seg) / sr

    a_taper = min(int(0.020 * sr), len(a_seg))
    if a_taper > 0:
        t = np.linspace(0.0, np.pi, a_taper)
        a_seg[-a_taper:] *= (0.5 * (1.0 + np.cos(t)))[:, None]

    b_seg = mai[b_start : b_start + dry_frames].copy()

    # 25 ms half-cosine anti-click fade-in (completes inside the breath before "Comme")
    fade_in = int(0.025 * sr)
    in_env = (0.5 * (1.0 - np.cos(np.linspace(0.0, np.pi, fade_in))))[:, None]
    a_seg[:fade_in] *= in_env
    b_seg[:fade_in] *= in_env

    # 3.5 s smooth raised-cosine outro fade on Mai (B92 end, trimming 23 s video drone)
    fade_out = int(3.5 * sr)
    out_env = (0.5 * (1.0 + np.cos(np.linspace(0.0, np.pi, fade_out))))[:, None]
    b_seg[-fade_out:] *= out_env

    # 2. Build dynamic Mai gain envelope (-6.0 dB pre-swell -> +1.5 dB locked at drop)
    mai_db_env, mai_lin_env = build_mai_gain_envelope(len(b_seg), sr)

    # Save dry 1.00x source slice for SRC B with relative swell (-7.5 dB -> 0.0 dB) baked in,
    # so loading SRC A (0.0 dB) + SRC B (+1.5 dB) with Dreamy preset in the live mixer reproduces the swell 1:1.
    rel_swell_lin = np.power(10.0, (mai_db_env - MAI_DROP_GAIN_DB) / 20.0)
    b_seg_swelled_dry = b_seg * rel_swell_lin[:, None]

    if not OUT_SRC_A.exists():
        sf.write(OUT_SRC_A, a_seg.astype(np.float32), sr, subtype="PCM_16")
    sf.write(OUT_SRC_B, b_seg_swelled_dry.astype(np.float32), sr, subtype="PCM_16")

    # 3. Equal-Power sum with VHS steady at 0.0 dB and Mai riding the dynamic swell envelope
    eq_power = np.cos(np.pi / 4.0)
    gain_a = eq_power * (10 ** (GAIN_A_DB / 20.0))
    a_eff = a_seg * gain_a
    b_eff = b_seg * (eq_power * mai_lin_env)[:, None]

    print_swell_audit(a_eff, b_eff, mai_db_env, sr)

    mix_dry = np.zeros((dry_frames, 2), dtype=np.float64)
    mix_dry[: len(a_eff)] += a_eff
    mix_dry[: len(b_eff)] += b_eff

    # 4. Exact 0.90x tape varispeed (10/9 polyphase resampling: 94.05 BPM, -1.82 st)
    mix_slowed = resample_poly(mix_dry, 10, 9, axis=0)

    # 5. Dreamy Warm Hall Reverb (34% mix, 3.4 s decay, 180 Hz HPF, Warm 0.45 tone + 2.8 s tail pad)
    mix = apply_warm_hall_reverb(
        mix_slowed,
        sr,
        wet_mix=REVERB_MIX,
        decay_sec=REVERB_DECAY_SEC,
        tone=REVERB_TONE,
        tail_pad_sec=REVERB_TAIL_PAD_SEC,
    )

    # 6. Integrated loudness normalization (-14.0 LUFS) + -1.0 dBTP soft-clip ceiling
    meter = pyln.Meter(sr)
    cur_lufs = meter.integrated_loudness(mix)
    mix = soft_limit(mix * (10 ** ((TARGET_LUFS - cur_lufs) / 20.0)), CEILING_LINEAR)

    post_lufs = meter.integrated_loudness(mix)
    if abs(post_lufs - TARGET_LUFS) > 0.15:
        mix = soft_limit(mix * (10 ** ((TARGET_LUFS - post_lufs) / 20.0)), CEILING_LINEAR)

    # Guarantee exact zero endpoints after polyphase/reverb filtering
    head_taper = int(0.005 * sr)
    mix[:head_taper] *= (0.5 * (1.0 - np.cos(np.linspace(0.0, np.pi, head_taper))))[:, None]

    final_lufs = float(meter.integrated_loudness(mix))
    true_peak_db = measure_true_peak_db(mix)
    sample_peak_db = float(20.0 * np.log10(np.max(np.abs(mix)) + 1e-12))

    # 7. Export 48 kHz / 16-bit lossless stereo WAV + 320 kbps MP3
    sf.write(OUT_WAV, mix.astype(np.float32), sr, subtype="PCM_16")
    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-y", "-i", str(OUT_WAV),
            "-c:a", "libmp3lame", "-b:a", "320k",
            "-metadata", "title=VHS x Mai — Breakdown Pt 2 to Chorus 3 (Dreamy + Subtle Mai Swell)",
            "-metadata", "artist=Mattyeux x VIDEOCLUB",
            str(OUT_MP3),
        ],
        check=True,
    )

    # Dry source-time markers (1.00x) and rendered slowed markers (0.90x)
    src_swell = round(SWELL_START_SEC, 2)
    src_drop = round(SRC_DROP_SEC, 2)
    src_mixout = round(VHS_B73_SEC - VHS_START_SEC, 2)
    src_finale = round(MAI_B73_SEC - MAI_START_SEC, 2)
    src_vhs_end = round(vhs_rem_sec, 2)
    src_fade = round(MAI_B85_SEC - MAI_START_SEC, 2)
    dry_dur = round(dry_frames / sr, 2)
    rendered_dur = round(len(mix) / sr, 2)

    source_markers = [
        {"label": "Start (Breakdown Pt 2 · Mai −6 dB)", "time": 0.0, "color": "#38bdf8"},
        {"label": "Mai Swell Start (B63 · Si j'avais su…)", "time": src_swell, "color": "#a78bfa"},
        {"label": "Drop (Outro Hook × Chorus 3 · Mai +1.5 dB)", "time": src_drop, "color": "#ff3d8b"},
        {"label": "Mai Finale (VHS fading)", "time": src_finale, "color": "#ff8a3d"},
        {"label": "VHS Ends", "time": src_vhs_end, "color": "#2de2e6"},
        {"label": "Mai Vocal Fade", "time": src_fade, "color": "#22c55e"},
    ]
    rendered_markers = [
        {**mk, "time": round(mk["time"] / SPEED_RATIO, 2)} for mk in source_markers
    ]

    clip_meta = {
        "id": CLIP_ID,
        "order": 3,
        "title": "Breakdown Pt 2 → Chorus 3 (Dreamy · Subtle Mai Swell)",
        "subtitle": (
            "Dreamy preset (0.90× · 34% / 3.4 s warm hall reverb). Mai opens tucked at −6.0 dB under VHS "
            "and swells subtly from halfway through Verse 2 (“Si j'avais su…”) up to +1.5 dB at the Chorus 3 drop."
        ),
        "featured": True,
        "tags": ["Dreamy", "0.90× Slowed", "34% Reverb", "Mai −6→+1.5 dB"],
        "createdAt": datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z"),
        "durationSec": rendered_dur,
        "lufs": round(final_lufs, 1),
        "truePeakDb": round(true_peak_db, 1),
        "audio": {
            "wav": WAV_NAME,
            "mp3": MP3_NAME,
        },
        "gainAutomation": {
            "targetDeck": "B",
            "preGainDb": MAI_PRE_GAIN_DB,
            "dropGainDb": MAI_DROP_GAIN_DB,
            "swellStartDrySec": src_swell,
            "swellStartRenderedSec": round(SWELL_START_SEC / SPEED_RATIO, 2),
            "dropDrySec": src_drop,
            "dropRenderedSec": round(SRC_DROP_SEC / SPEED_RATIO, 2),
            "curve": f"raised-cosine (u^{SWELL_CURVE_POWER})",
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
                    {"label": "Halfway (B63)", "time": src_swell, "color": "#a78bfa"},
                    {"label": "Outro Hook (B65)", "time": src_drop, "color": "#ff3d8b"},
                    {"label": "Mix-Out (B73)", "time": src_mixout, "color": "#22c55e"},
                ],
            },
            "B": {
                "label": "VIDEOCLUB — Mai (Subtle Swell Riser → Fade)",
                "shortLabel": "Mai · Swell Riser → Fade",
                "sectionRange": "B57 pickup (−7.5→0 dB swell) → B92 (2:08.29 → 3:31.49)",
                "file": SRC_B_NAME,
                "durationSec": dry_dur,
                "baseBpm": 104.5,
                "semitones": 1.0,
                "keyLabel": "Gb maj / Ebm (2B)",
                "cues": [
                    {"label": "Tucked Riser (B57)", "time": 0.0, "color": "#38bdf8"},
                    {"label": "Swell Start (B59)", "time": src_swell, "color": "#a78bfa"},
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
                "cueLabel": "Bridge Riser (B57 · Swell)",
                "entryDelay": 0.0,
                "gainDb": MAI_DROP_GAIN_DB,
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
        f"Endpoints:     head={float(np.max(np.abs(mix[0]))):.6f} | tail={float(np.max(np.abs(mix[-1]))):.6f}"
    )
    print(
        f"Milestones (0.90x): Swell @{rendered_markers[1]['time']:.2f}s | Drop @{rendered_markers[2]['time']:.2f}s | "
        f"Finale @{rendered_markers[3]['time']:.2f}s | VHS Ends @{rendered_markers[4]['time']:.2f}s | "
        f"Fade @{rendered_markers[5]['time']:.2f}s"
    )


if __name__ == "__main__":
    main()
