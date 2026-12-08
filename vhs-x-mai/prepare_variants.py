#!/usr/bin/env python3
"""Generate headroom-safe, key-matched & tempo-synced WAV variants via Rubber Band R3."""

import subprocess
import tempfile
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent
VARIANTS_DIR = BASE_DIR / "audio" / "variants"
VARIANTS_DIR.mkdir(parents=True, exist_ok=True)

SOURCES_DIR = BASE_DIR / "audio" / "sources"
VHS_SRC = SOURCES_DIR / "Mattyeux - VHS [0hDgtcmDRdY].mp3"
MAI_SRC = SOURCES_DIR / "VIDEOCLUB – Mai (Clip officiel) [cT5GghQwhFw].mp3"

JOBS = [
    # (src, out_name, orig_bpm, target_bpm, semitones)
    (VHS_SRC, "vhs_gb_1045.wav", 104.0, 104.5, -2.0),
    (VHS_SRC, "vhs_f_1045.wav",  104.0, 104.5, -3.0),
    (VHS_SRC, "vhs_g_1045.wav",  104.0, 104.5, -1.0),
    (MAI_SRC, "mai_gb_1045.wav", 105.0, 104.5, +1.0),
    (MAI_SRC, "mai_f_1045.wav",  105.0, 104.5,  0.0),
    (MAI_SRC, "mai_g_1045.wav",  105.0, 104.5, +2.0),
]


def render_variant(src: Path, out_wav: Path, orig_bpm: float, target_bpm: float, semitones: float):
    if out_wav.exists() and out_wav.stat().st_size > 1_000_000:
        print(f"[skip] {out_wav.name} already exists")
        return

    tempo_ratio = target_bpm / orig_bpm
    print(f"[render] {out_wav.name} (tempo {orig_bpm}->{target_bpm} BPM, pitch {semitones:+.1f} st)...")
    with tempfile.TemporaryDirectory() as tmp:
        tmp_in = Path(tmp) / "in.wav"
        tmp_rb = Path(tmp) / "rb.wav"

        # 1. Decode to float32 48kHz WAV with -4.5 dB headroom so +1.7 dBTP clipped MP3s never clip inside Rubberband
        subprocess.run(
            [
                "ffmpeg", "-v", "error", "-y", "-i", str(src),
                "-af", "volume=-4.5dB",
                "-c:a", "pcm_f32le", "-ar", "48000", "-ac", "2", str(tmp_in),
            ],
            check=True,
        )

        # 2. Rubber Band v4 R3 (--fine) + formant preservation (--formant)
        cmd_rb = [
            "rubberband", "-3", "--formant",
            "-T", f"{tempo_ratio:.8f}",
            "-p", f"{semitones:.4f}",
            str(tmp_in), str(tmp_rb),
        ]
        subprocess.run(cmd_rb, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)

        # 3. Clean true-peak ceiling (-1.0 dBTP) + export crisp 16-bit 48kHz stereo WAV
        subprocess.run(
            [
                "ffmpeg", "-v", "error", "-y", "-i", str(tmp_rb),
                "-af", "alimiter=limit=0.891:attack=5:release=50:level=false",
                "-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2", str(out_wav),
            ],
            check=True,
        )
    print(f"  -> done ({out_wav.stat().st_size / 1e6:.1f} MB)")


def main():
    for args in JOBS:
        render_variant(args[0], VARIANTS_DIR / args[1], args[2], args[3], args[4])
    print("All key-matched variants ready!")


if __name__ == "__main__":
    main()
