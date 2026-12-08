#!/usr/bin/env python3
"""Render the exact default VHS x Mai Gb-major 104.5 BPM mix to lossless WAV and 320k MP3."""

import subprocess
from pathlib import Path

import numpy as np
import pyloudnorm as pyln
import soundfile as sf

BASE_DIR = Path(__file__).resolve().parent
VARIANTS_DIR = BASE_DIR / "audio" / "variants"

VHS_WAV = VARIANTS_DIR / "vhs_gb_1045.wav"  # -2 st @ 104.5 BPM (Gb maj / Ebm)
MAI_WAV = VARIANTS_DIR / "mai_gb_1045.wav"  # +1 st @ 104.5 BPM (Gb maj / Ebm)

OUT_WAV = BASE_DIR / "VHS_x_Mai_Gb_Maj_104.5bpm.wav"
OUT_MP3 = BASE_DIR / "VHS_x_Mai_Gb_Maj_104.5bpm.mp3"

# Exact bar-aligned cue offsets (scaled to 104.5 BPM):
# - VHS Bar 1 Beat 1: 0.1394 * (104.0 / 104.5) = 0.13873 s
# - Mai Bar 5 Beat 1 (Bell Intro, skipping 9s video SFX): 9.3381 * (105.0 / 104.5) = 9.38278 s
# - Mix end: Mai Bar 92 end (210.48 * 105.0 / 104.5 = 211.49 s) -> 202.10 s relative to Bar 5
VHS_CUE_SEC = 0.1394 * (104.0 / 104.5)
MAI_CUE_SEC = 9.3381 * (105.0 / 104.5)
MIX_DUR_SEC = (210.48 * (105.0 / 104.5)) - MAI_CUE_SEC  # ~202.10 s (3:22.1)

TARGET_LUFS = -14.0
CEILING_LINEAR = 10 ** (-1.0 / 20.0)  # -1.0 dBTP = 0.89125


def soft_limit(audio: np.ndarray, ceiling: float = CEILING_LINEAR) -> np.ndarray:
    """Transparent soft-clip ceiling at -1.0 dBTP matching the Web Audio master soft limiter."""
    return ceiling * np.tanh(audio / ceiling)


def main():
    vhs, sr_a = sf.read(VHS_WAV, dtype="float64")
    mai, sr_b = sf.read(MAI_WAV, dtype="float64")
    assert sr_a == sr_b == 48000, f"Unexpected sample rates: {sr_a}, {sr_b}"
    sr = sr_a

    # Slice from exact bar-aligned downbeats
    a_start = int(round(VHS_CUE_SEC * sr))
    b_start = int(round(MAI_CUE_SEC * sr))
    total_frames = int(round(MIX_DUR_SEC * sr))

    a_seg = vhs[a_start : a_start + total_frames]
    b_seg = mai[b_start : b_start + total_frames]

    # Zero-pad VHS past its natural 3:14.1 fade-out while Mai's stripped vocal outro finishes
    mix = np.zeros((total_frames, 2), dtype=np.float64)
    eq_power = np.cos(np.pi / 4.0)  # 0.7071 (-3.01 dB each, exact 50/50 Equal-Power crossfade)
    mix[: len(a_seg)] += a_seg * eq_power
    mix[: len(b_seg)] += b_seg * eq_power

    # 10 ms anti-click fade-in and 3.5 s smooth outro fade trimming Mai's 23 s music-video drone
    fade_in = int(0.010 * sr)
    fade_out = int(3.5 * sr)
    mix[:fade_in] *= np.linspace(0.0, 1.0, fade_in)[:, None]
    mix[-fade_out:] *= np.linspace(1.0, 0.0, fade_out)[:, None]

    # Loudness normalize to -14.0 LUFS with -1.0 dBTP soft ceiling
    meter = pyln.Meter(sr)
    cur_lufs = meter.integrated_loudness(mix)
    gain_db = TARGET_LUFS - cur_lufs
    mix = mix * (10 ** (gain_db / 20.0))
    mix = soft_limit(mix, CEILING_LINEAR)

    # Fine pass to confirm exact target LUFS after soft ceiling
    post_lufs = meter.integrated_loudness(mix)
    if abs(post_lufs - TARGET_LUFS) > 0.15:
        mix = soft_limit(mix * (10 ** ((TARGET_LUFS - post_lufs) / 20.0)), CEILING_LINEAR)

    final_lufs = meter.integrated_loudness(mix)
    peak_db = 20.0 * np.log10(np.max(np.abs(mix)) + 1e-12)

    sf.write(OUT_WAV, mix.astype(np.float32), sr, subtype="PCM_16")
    subprocess.run(
        [
            "ffmpeg", "-v", "error", "-y", "-i", str(OUT_WAV),
            "-c:a", "libmp3lame", "-b:a", "320k",
            "-metadata", "title=VHS x Mai (Gb Maj Split Mix 104.5 BPM)",
            "-metadata", "artist=Mattyeux x VIDEOCLUB",
            str(OUT_MP3),
        ],
        check=True,
    )

    print(f"Rendered WAV: {OUT_WAV.name} ({OUT_WAV.stat().st_size / 1e6:.1f} MB)")
    print(f"Rendered MP3: {OUT_MP3.name} ({OUT_MP3.stat().st_size / 1e6:.1f} MB)")
    print(f"Duration:     {total_frames / sr:.2f} s | Integrated: {final_lufs:.2f} LUFS | Sample Peak: {peak_db:+.2f} dBFS")


if __name__ == "__main__":
    main()
