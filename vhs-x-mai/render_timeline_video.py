#!/usr/bin/env python3
"""Render a minimalist 1080x1080 square Mixer UI Timeline Video for VHS x Mai (Dreamy Swell).

Layout: Pure black (#000000) background with two stacked charcoal-grey (#1c1d21)
timeline panels (Mattyeux — VHS top, VIDEOCLUB — Mai bottom) on a shared synced
time axis, with zero deck badges, subtitles, or section tags.

CLI:
  --preview  Render concept preview PNGs (hero 1080x1080 frame + 2x2 storyboard)
  --render   Render full 60 fps H.264/AAC MP4 + 6-frame verification contact sheet
"""

import argparse
import math
import subprocess
import time
from pathlib import Path
from typing import Sequence

import numpy as np
import soundfile as sf
from PIL import Image, ImageDraw, ImageFont
from scipy.signal import resample_poly

BASE_DIR = Path(__file__).resolve().parent
CLIPS_DIR = BASE_DIR / "clips"
VIDEOS_DIR = BASE_DIR / "videos"
VIDEOS_DIR.mkdir(parents=True, exist_ok=True)

MASTER_WAV = CLIPS_DIR / "VHS_x_Mai_BreakdownPt2_to_Chorus3_Dreamy_Swell.wav"
SRC_A_WAV = CLIPS_DIR / "VHS_BreakdownPt2_to_End_Gb_104.5bpm_srcA.wav"
SRC_B_WAV = CLIPS_DIR / "Mai_BridgeRiser_Swell_to_Fade_Gb_104.5bpm_srcB.wav"

OUT_MP4 = VIDEOS_DIR / "VHS_x_Mai_BreakdownPt2_Dreamy_Timeline.mp4"
OUT_HERO_PNG = VIDEOS_DIR / "preview_hero_drop.png"
OUT_STORYBOARD_PNG = VIDEOS_DIR / "preview_storyboard.png"
OUT_VERIFY_SHEET = VIDEOS_DIR / "verify_mp4_contact_sheet.png"

# Canvas & layout geometry (1080 x 1080 square)
SIZE = 1080
FPS = 60

MARGIN_X = 64
CARD_W = SIZE - 2 * MARGIN_X  # 952
CARD_H = 328
CARD_GAP = 36
CARD_RADIUS = 22
TOP_Y = (SIZE - (CARD_H * 2 + CARD_GAP)) // 2  # 194
DECK_Y = (TOP_Y, TOP_Y + CARD_H + CARD_GAP)    # (194, 558)

CARD_PAD_X = 28
WELL_X = MARGIN_X + CARD_PAD_X  # 92
WELL_W = CARD_W - 2 * CARD_PAD_X  # 896
WELL_H = 228
WELL_LOCAL_Y = 72
WELL_RADIUS = 14

WAVE_INSET_X = 8
WAVE_X0 = WELL_X + WAVE_INSET_X  # 100
WAVE_W = WELL_W - 2 * WAVE_INSET_X  # 880

# Pure monochrome neutral-charcoal palette on pure black canvas
C_CANVAS = (0, 0, 0)           # #000000 pure black background
C_CARD = (28, 29, 33)          # #1c1d21 charcoal-grey timeline panel
C_WELL = (20, 21, 24)          # #141518 recessed waveform well
C_GRID = (31, 33, 39)          # subtle 4-bar phrase grid
C_CENTERLINE = (37, 39, 46)    # subtle horizontal centerline

C_WAVE_IDLE = np.array([58.0, 63.0, 75.0], dtype=np.float32)       # #3a3f4b
C_WAVE_WHITE = np.array([229.0, 231.0, 235.0], dtype=np.float32)   # #e5e7eb
C_PLAYHEAD_ON = np.array([255.0, 255.0, 255.0], dtype=np.float32)  # #ffffff
C_PLAYHEAD_OFF = np.array([86.0, 92.0, 107.0], dtype=np.float32)   # #565c6b
C_PLAYHEAD_END = np.array([58.0, 63.0, 75.0], dtype=np.float32)    # #3a3f4b

C_TEXT_BRIGHT = (245, 246, 248)    # #f5f6f8
C_TEXT_PRIMARY = (236, 238, 242)   # #eceef2
C_TEXT_SECONDARY = (199, 204, 214) # #c7ccd6
C_TEXT_MUTED = (142, 147, 160)     # #8e93a0
C_TEXT_SUBTLE = (110, 116, 130)    # #6e7482

# Musical timeline constants (0.90x Dreamy slowed timeline)
SPEED_RATIO = 0.90
BAR_SEC_SLOWED = (240.0 / 104.5) / SPEED_RATIO  # 2.551834 s
PHRASE_4BAR_SEC = BAR_SEC_SLOWED * 4.0          # 10.207337 s

DROP_SEC = 10.7887         # Exact Beat 1 of Outro Hook x Chorus 3 @ 0.90x
B61_BEAT1_SEC = DROP_SEC - PHRASE_4BAR_SEC  # 0.5813 s slowed
VHS_FADE_START_SEC = 43.50 # Matches measured VHS RMS roll-off (B77)


def load_sf_sans(size: int, weight: int = 400) -> ImageFont.FreeTypeFont:
    font = ImageFont.truetype("/System/Library/Fonts/SFNS.ttf", size)
    try:
        font.set_variation_by_axes([100, max(17, min(96, size)), 400, weight])
    except Exception:
        pass
    return font


def load_sf_mono(size: int, style: str = "Regular") -> ImageFont.FreeTypeFont:
    font = ImageFont.truetype("/System/Library/Fonts/SFNSMono.ttf", size)
    try:
        font.set_variation_by_name(style)
    except Exception:
        pass
    return font


def lerp_rgb(a: Sequence[float], b: Sequence[float], t: float) -> tuple[int, int, int]:
    t = max(0.0, min(1.0, float(t)))
    return (
        int(round(a[0] + (b[0] - a[0]) * t)),
        int(round(a[1] + (b[1] - a[1]) * t)),
        int(round(a[2] + (b[2] - a[2]) * t)),
    )


def fmt_time(sec: float) -> str:
    s = max(0.0, float(sec))
    m = int(s // 60)
    rem = s - m * 60
    return f"{m}:{rem:05.2f}"


def compute_peaks_shared_axis(
    audio: np.ndarray,
    total_frames: int,
    bins: int,
    valid_frames: int | None = None,
) -> tuple[np.ndarray, int]:
    """Stereo max-abs peak extraction matching audio-utils.js computePeaks() on a shared timeline."""
    peaks = np.zeros(bins, dtype=np.float32)
    n_valid = len(audio) if valid_frames is None else min(len(audio), valid_frames)
    max_bin = int(math.ceil((n_valid / total_frames) * bins))
    max_bin = min(bins, max(0, max_bin))

    mono_abs = np.max(np.abs(audio[:n_valid]), axis=1) if audio.ndim == 2 else np.abs(audio[:n_valid])
    for i in range(max_bin):
        s0 = int((i / bins) * total_frames)
        s1 = int(((i + 1) / bins) * total_frames)
        if s0 >= n_valid:
            break
        s1 = min(n_valid, max(s0 + 1, s1))
        peaks[i] = float(np.max(mono_abs[s0:s1]))
    return peaks, max_bin


class TimelineRenderer:
    def __init__(self) -> None:
        master, sr = sf.read(MASTER_WAV, dtype="float32")
        src_a_dry, sr_a = sf.read(SRC_A_WAV, dtype="float32")
        src_b_dry, sr_b = sf.read(SRC_B_WAV, dtype="float32")
        assert sr == sr_a == sr_b == 48000

        self.sr = sr
        self.total_frames = len(master)
        self.total_dur = self.total_frames / sr  # ~95.25 s

        # Exact 10/9 (0.90x) resampled dry slices so waveforms align sample-for-sample with audio
        src_a_slow = resample_poly(src_a_dry, 10, 9, axis=0).astype(np.float32)
        src_b_slow = resample_poly(src_b_dry, 10, 9, axis=0).astype(np.float32)

        self.vhs_dur = len(src_a_slow) / sr  # ~63.17 s
        self.mai_dur = self.total_dur        # ~95.25 s (includes 2.8 s solo Dreamy hall tail)

        mai_full = np.zeros((self.total_frames, 2), dtype=np.float32)
        n_b = min(len(src_b_slow), self.total_frames)
        mai_full[:n_b] = src_b_slow[:n_b]
        if n_b < self.total_frames:
            mai_full[n_b:] = master[n_b:] * 0.65

        # Extract 880 crisp 1-px peak columns on the shared 0 -> total_dur timeline
        peaks_a, self.vhs_end_bin = compute_peaks_shared_axis(
            src_a_slow, self.total_frames, WAVE_W, valid_frames=len(src_a_slow)
        )
        peaks_b, _ = compute_peaks_shared_axis(
            mai_full, self.total_frames, WAVE_W, valid_frames=self.total_frames
        )

        global_peak = max(float(np.max(peaks_a)), float(np.max(peaks_b)), 1e-6)
        self.peaks_a = np.clip(peaks_a / global_peak, 0.0, 1.0)
        self.peaks_b = np.clip(peaks_b / global_peak, 0.0, 1.0)

        self.mid_y = WELL_H // 2
        amp_scale = WELL_H * 0.41

        self.mask_a = np.zeros((WELL_H, WAVE_W), dtype=bool)
        for x in range(self.vhs_end_bin):
            bh = max(1, int(round(float(self.peaks_a[x]) * amp_scale)))
            y0 = max(4, self.mid_y - bh)
            y1 = min(WELL_H - 5, self.mid_y + bh)
            self.mask_a[y0 : y1 + 1, x] = True

        self.mask_b = np.zeros((WELL_H, WAVE_W), dtype=bool)
        for x in range(WAVE_W):
            bh = max(1, int(round(float(self.peaks_b[x]) * amp_scale)))
            y0 = max(4, self.mid_y - bh)
            y1 = min(WELL_H - 5, self.mid_y + bh)
            self.mask_b[y0 : y1 + 1, x] = True

        self.drop_px = (DROP_SEC / self.total_dur) * (WAVE_W - 1)
        self.vhs_end_px = (self.vhs_dur / self.total_dur) * (WAVE_W - 1)

        # Native macOS SF Pro & SF Mono fonts
        self.f_title = load_sf_sans(23, weight=600)
        self.f_time_cur = load_sf_mono(16, style="Medium")
        self.f_time_tot = load_sf_mono(14, style="Regular")

        # Fixed widths for zero-jitter right-aligned timecodes
        self.slash_vhs = f" / {fmt_time(self.vhs_dur)}"
        self.slash_mai = f" / {fmt_time(self.mai_dur)}"
        self.w_slash_vhs = int(round(self.f_time_tot.getlength(self.slash_vhs)))
        self.w_slash_mai = int(round(self.f_time_tot.getlength(self.slash_mai)))

        # Pre-render 2x-supersampled static monochrome base
        self.base_img = self._build_static_base()
        self.base_np = np.asarray(self.base_img, dtype=np.uint8)

        self.well_tpl_a_f = self.base_np[
            DECK_Y[0] + WELL_LOCAL_Y : DECK_Y[0] + WELL_LOCAL_Y + WELL_H,
            WELL_X : WELL_X + WELL_W,
        ].astype(np.float32)
        self.well_tpl_b_f = self.base_np[
            DECK_Y[1] + WELL_LOCAL_Y : DECK_Y[1] + WELL_LOCAL_Y + WELL_H,
            WELL_X : WELL_X + WELL_W,
        ].astype(np.float32)

        # Precompute rounded-well corner mask & reusable arrays for fast 60fps composition
        self.well_corner_mask = self._build_well_corner_mask()
        self.xs = np.arange(WAVE_W, dtype=np.float32)
        self.card_rgb_f = np.array(C_CARD, dtype=np.float32)[None, None, :]
        self.card_corner_fill = self.card_rgb_f * (1.0 - self.well_corner_mask)

    def _build_well_corner_mask(self) -> np.ndarray:
        ss = 2
        m = Image.new("L", (WELL_W * ss, WELL_H * ss), 0)
        d = ImageDraw.Draw(m)
        d.rounded_rectangle((0, 0, WELL_W * ss - 1, WELL_H * ss - 1), radius=WELL_RADIUS * ss, fill=255)
        m = m.resize((WELL_W, WELL_H), Image.Resampling.LANCZOS)
        return (np.asarray(m, dtype=np.float32) / 255.0)[:, :, None]

    def _build_static_base(self) -> Image.Image:
        """Build 2x-supersampled pure-black canvas with two clean charcoal-grey timeline panels."""
        ss = 2
        W2, H2 = SIZE * ss, SIZE * ss
        img = Image.new("RGB", (W2, H2), C_CANVAS)
        draw = ImageDraw.Draw(img)

        for cy in DECK_Y:
            # Charcoal-grey timeline panel (#1c1d21, zero border)
            draw.rounded_rectangle(
                (MARGIN_X * ss, cy * ss, (MARGIN_X + CARD_W) * ss, (cy + CARD_H) * ss),
                radius=CARD_RADIUS * ss,
                fill=C_CARD,
            )

            # Recessed dark-charcoal waveform well (#141518)
            wx0 = WELL_X * ss
            wy0 = (cy + WELL_LOCAL_Y) * ss
            wx1 = (WELL_X + WELL_W) * ss
            wy1 = (cy + WELL_LOCAL_Y + WELL_H) * ss
            draw.rounded_rectangle(
                (wx0, wy0, wx1, wy1),
                radius=WELL_RADIUS * ss,
                fill=C_WELL,
            )

            # 4-bar phrase grid lines (exact vertical lock across both panels)
            t_grid = B61_BEAT1_SEC
            while t_grid < self.total_dur:
                gx = int(round((WAVE_X0 + (t_grid / self.total_dur) * (WAVE_W - 1)) * ss))
                draw.line((gx, wy0 + 2 * ss, gx, wy1 - 2 * ss), fill=C_GRID, width=ss)
                t_grid += PHRASE_4BAR_SEC

            # Centerline
            my = (cy + WELL_LOCAL_Y + self.mid_y) * ss
            draw.line((wx0 + 2 * ss, my, wx1 - 2 * ss, my), fill=C_CENTERLINE, width=ss)

        base = img.resize((SIZE, SIZE), Image.Resampling.LANCZOS)

        # Static right-aligned total duration suffixes on exact header baseline (cy + 46)
        d1 = ImageDraw.Draw(base)
        d1.text(
            (WELL_X + WELL_W - self.w_slash_vhs, DECK_Y[0] + 46),
            self.slash_vhs,
            font=self.f_time_tot,
            fill=C_TEXT_SUBTLE,
            anchor="ls",
        )
        d1.text(
            (WELL_X + WELL_W - self.w_slash_mai, DECK_Y[1] + 46),
            self.slash_mai,
            font=self.f_time_tot,
            fill=C_TEXT_SUBTLE,
            anchor="ls",
        )
        return base

    def _compute_states(self, t: float) -> tuple[float, bool]:
        """Return (vhs_highlight [0..1], mai_dropped)."""
        if t <= VHS_FADE_START_SEC:
            vhs_hi = 1.0
        elif t >= self.vhs_dur:
            vhs_hi = 0.0
        else:
            u = (t - VHS_FADE_START_SEC) / (self.vhs_dur - VHS_FADE_START_SEC)
            vhs_hi = 0.5 * (1.0 + math.cos(math.pi * u))

        return vhs_hi, (t >= DROP_SEC)

    def _render_well(
        self,
        tpl_f: np.ndarray,
        mask: np.ndarray,
        play_x_f: float,
        white_start_x_f: float,
        highlight_amount: float,
        playhead_color: np.ndarray,
    ) -> np.ndarray:
        """Fast NumPy composition of waveform bars + subpixel-smooth wipe & playhead inside a well."""
        well_f = tpl_f.copy()
        wave_view = well_f[:, WAVE_INSET_X : WAVE_INSET_X + WAVE_W]

        if highlight_amount > 1e-4 and play_x_f >= white_start_x_f:
            right_cov = np.clip(play_x_f - self.xs + 0.5, 0.0, 1.0)
            left_cov = np.clip(self.xs - white_start_x_f + 0.5, 0.0, 1.0) if white_start_x_f > 0.0 else 1.0
            active_w = (right_cov * left_cov) * highlight_amount
            col_rgb = C_WAVE_IDLE[None, :] + (C_WAVE_WHITE - C_WAVE_IDLE)[None, :] * active_w[:, None]
            wave_view = np.where(mask[:, :, None], col_rgb[None, :, :], wave_view)
        else:
            wave_view = np.where(mask[:, :, None], C_WAVE_IDLE[None, None, :], wave_view)

        # Crisp 2-px subpixel anti-aliased playhead across full well height
        px_c = play_x_f
        i0 = int(math.floor(px_c)) - 1
        for xi in range(max(0, i0), min(WAVE_W, i0 + 4)):
            alpha = max(0.0, min(1.0, 1.15 - abs(xi - px_c)))
            if alpha > 0.0:
                wave_view[:, xi, :] = wave_view[:, xi, :] * (1.0 - alpha) + playhead_color * alpha

        well_f[:, WAVE_INSET_X : WAVE_INSET_X + WAVE_W] = wave_view
        well_f = well_f * self.well_corner_mask + self.card_corner_fill
        return np.clip(well_f, 0.0, 255.0).astype(np.uint8)

    def render_frame(self, t: float) -> Image.Image:
        t = max(0.0, min(self.total_dur, float(t)))
        vhs_hi, mai_dropped = self._compute_states(t)

        play_x_f = (t / self.total_dur) * (WAVE_W - 1)
        vhs_ph = C_PLAYHEAD_END + (C_PLAYHEAD_ON - C_PLAYHEAD_END) * vhs_hi
        mai_ph = C_PLAYHEAD_ON if mai_dropped else C_PLAYHEAD_OFF

        frame_np = self.base_np.copy()
        frame_np[
            DECK_Y[0] + WELL_LOCAL_Y : DECK_Y[0] + WELL_LOCAL_Y + WELL_H,
            WELL_X : WELL_X + WELL_W,
        ] = self._render_well(
            self.well_tpl_a_f,
            self.mask_a,
            play_x_f=play_x_f,
            white_start_x_f=0.0,
            highlight_amount=vhs_hi,
            playhead_color=vhs_ph,
        )
        frame_np[
            DECK_Y[1] + WELL_LOCAL_Y : DECK_Y[1] + WELL_LOCAL_Y + WELL_H,
            WELL_X : WELL_X + WELL_W,
        ] = self._render_well(
            self.well_tpl_b_f,
            self.mask_b,
            play_x_f=play_x_f,
            white_start_x_f=self.drop_px,
            highlight_amount=1.0 if mai_dropped else 0.0,
            playhead_color=mai_ph,
        )

        img = Image.fromarray(frame_np, mode="RGB")
        draw = ImageDraw.Draw(img)

        # Track titles left-aligned with waveform well on shared header baseline (cy + 46)
        vhs_title_col = lerp_rgb(C_TEXT_MUTED, C_TEXT_BRIGHT, vhs_hi)
        mai_title_col = C_TEXT_BRIGHT if mai_dropped else C_TEXT_MUTED
        draw.text((WELL_X, DECK_Y[0] + 46), "Mattyeux — VHS", font=self.f_title, fill=vhs_title_col, anchor="ls")
        draw.text((WELL_X, DECK_Y[1] + 46), "VIDEOCLUB — Mai", font=self.f_title, fill=mai_title_col, anchor="ls")

        # Live timestamps right-aligned with waveform well on exact same baseline
        vhs_t_str = fmt_time(min(t, self.vhs_dur))
        vhs_t_w = int(round(self.f_time_cur.getlength(vhs_t_str)))
        vhs_t_col = lerp_rgb(C_TEXT_SUBTLE, C_TEXT_PRIMARY, vhs_hi)
        draw.text(
            (WELL_X + WELL_W - self.w_slash_vhs - vhs_t_w, DECK_Y[0] + 46),
            vhs_t_str,
            font=self.f_time_cur,
            fill=vhs_t_col,
            anchor="ls",
        )

        mai_t_str = fmt_time(t)
        mai_t_w = int(round(self.f_time_cur.getlength(mai_t_str)))
        mai_t_col = C_TEXT_PRIMARY if mai_dropped else C_TEXT_MUTED
        draw.text(
            (WELL_X + WELL_W - self.w_slash_mai - mai_t_w, DECK_Y[1] + 46),
            mai_t_str,
            font=self.f_time_cur,
            fill=mai_t_col,
            anchor="ls",
        )

        return img


def render_previews(renderer: TimelineRenderer) -> None:
    """Export refreshed 1080x1080 hero concept frame + 2x2 storyboard."""
    hero = renderer.render_frame(24.0)
    hero.save(OUT_HERO_PNG, optimize=True)
    print(f"Hero preview:       {OUT_HERO_PNG} ({SIZE}x{SIZE})")

    keyframes = [
        (6.50, "0:06.50  ·  Pre-Drop (VHS White · Mai Grey)"),
        (24.00, "0:24.00  ·  Chorus 3 Drop (Dual White · Mai Pre-Drop Grey)"),
        (52.00, "0:52.00  ·  Mai Finale (VHS Dimming · Mai White)"),
        (78.00, "1:18.00  ·  Solo Mai Fade (VHS Ended · Mai Solo White)"),
    ]
    cell = 640
    pad = 24
    cap_h = 34
    sheet_w = pad * 3 + cell * 2
    sheet_h = pad * 3 + (cell + cap_h) * 2
    sheet = Image.new("RGB", (sheet_w, sheet_h), (12, 13, 16))
    sd = ImageDraw.Draw(sheet)
    f_cap = load_sf_mono(14, style="Medium")

    for idx, (t_sec, caption) in enumerate(keyframes):
        col = idx % 2
        row = idx // 2
        x0 = pad + col * (cell + pad)
        y0 = pad + row * (cell + cap_h + pad)
        frame = renderer.render_frame(t_sec).resize((cell, cell), Image.Resampling.LANCZOS)
        sheet.paste(frame, (x0, y0))
        sd.text((x0 + 4, y0 + cell + 9), caption, font=f_cap, fill=C_TEXT_SECONDARY)

    sheet.save(OUT_STORYBOARD_PNG, optimize=True)
    print(f"Storyboard preview: {OUT_STORYBOARD_PNG} ({sheet_w}x{sheet_h})")


def render_full_video(renderer: TimelineRenderer, fps: int = FPS) -> None:
    """Pipe 60 fps rgb24 frames directly to ffmpeg with lossless Dreamy master WAV."""
    total_frames = int(round(renderer.total_dur * fps))
    print(f"Rendering {total_frames} frames ({renderer.total_dur:.2f}s @ {fps} fps, {SIZE}x{SIZE})...")

    cmd = [
        "ffmpeg",
        "-y",
        "-v", "error",
        "-f", "rawvideo",
        "-pix_fmt", "rgb24",
        "-s", f"{SIZE}x{SIZE}",
        "-r", str(fps),
        "-i", "pipe:0",
        "-i", str(MASTER_WAV),
        "-map", "0:v:0",
        "-map", "1:a:0",
        "-c:v", "libx264",
        "-preset", "medium",
        "-crf", "18",
        "-pix_fmt", "yuv420p",
        "-c:a", "aac",
        "-b:a", "256k",
        "-ar", "48000",
        "-ac", "2",
        "-movflags", "+faststart",
        "-shortest",
        str(OUT_MP4),
    ]

    t0 = time.perf_counter()
    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    assert proc.stdin is not None
    try:
        for i in range(total_frames):
            t_sec = i / fps
            frame = renderer.render_frame(t_sec)
            proc.stdin.write(frame.tobytes())
            if (i + 1) % (fps * 15) == 0 or i == total_frames - 1:
                elapsed = time.perf_counter() - t0
                pct = 100.0 * (i + 1) / total_frames
                print(f"  {i + 1:4d}/{total_frames} ({pct:5.1f}%) · {elapsed:.1f}s elapsed", flush=True)
    finally:
        proc.stdin.close()
    rc = proc.wait()
    if rc != 0:
        raise RuntimeError(f"ffmpeg failed with exit code {rc}")

    elapsed = time.perf_counter() - t0
    mb = OUT_MP4.stat().st_size / 1e6
    print(f"Rendered MP4: {OUT_MP4} ({mb:.2f} MB in {elapsed:.1f}s)")

    # Build 6-frame verification contact sheet decoded directly from the final encoded MP4
    probe_times = [4.0, 10.5, 11.2, 28.0, 53.0, 78.0]
    cell = 440
    pad = 18
    cap_h = 28
    sheet = Image.new("RGB", (pad * 4 + cell * 3, pad * 3 + (cell + cap_h) * 2), (12, 13, 16))
    sd = ImageDraw.Draw(sheet)
    f_cap = load_sf_mono(13, style="Medium")

    for idx, ts in enumerate(probe_times):
        raw = subprocess.check_output(
            [
                "ffmpeg", "-v", "error", "-ss", f"{ts:.3f}", "-i", str(OUT_MP4),
                "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "pipe:1",
            ]
        )
        im = Image.frombytes("RGB", (SIZE, SIZE), raw).resize((cell, cell), Image.Resampling.LANCZOS)
        col, row = idx % 3, idx // 3
        x0 = pad + col * (cell + pad)
        y0 = pad + row * (cell + cap_h + pad)
        sheet.paste(im, (x0, y0))
        sd.text((x0 + 4, y0 + cell + 6), f"MP4 @ {fmt_time(ts)}", font=f_cap, fill=C_TEXT_SECONDARY)

    sheet.save(OUT_VERIFY_SHEET, optimize=True)
    print(f"Verification sheet: {OUT_VERIFY_SHEET}")


def main() -> None:
    parser = argparse.ArgumentParser(description="Render 1080x1080 Mixer UI Timeline Video.")
    parser.add_argument("--preview", action="store_true", help="Render concept preview PNGs")
    parser.add_argument("--render", action="store_true", help="Render full 60 fps MP4")
    parser.add_argument("--fps", type=int, default=FPS, help="Video frame rate (default 60)")
    args = parser.parse_args()

    if not args.preview and not args.render:
        args.preview = True

    renderer = TimelineRenderer()
    if args.preview:
        render_previews(renderer)
    if args.render:
        render_full_video(renderer, fps=args.fps)


if __name__ == "__main__":
    main()
