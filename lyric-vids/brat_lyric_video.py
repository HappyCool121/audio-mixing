#!/usr/bin/env python3
"""Render bratgenerator.com-style live-typing lyric videos (white, green, mirrored).

Reproduces the iconic Charli XCX *brat* / *brat and it's the same...* cover aesthetic:
- Pure white (#FFFFFF) / brat green (#8ACE00) background with black (#000000) ink
- Regular Arial horizontally condensed (scaleX) inside a centered 1:1 square
- Dynamic textFit binary-search sizing + edge-to-edge full justification (including last line)
- Subtle low-res Gaussian blur
- Real-time character-by-character (or word / stanza) typing reflow animation synced to .srt
"""

from __future__ import annotations

import argparse
import hashlib
import math
import re
import shutil
import subprocess
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from PIL import Image, ImageDraw, ImageFilter, ImageFont

DEFAULT_FONT_CANDIDATES = [
    "/System/Library/Fonts/Supplemental/Arial.ttf",
    "/Library/Fonts/Arial.ttf",
    "/System/Library/Fonts/Helvetica.ttc",
]

THEMES: Dict[str, Dict[str, object]] = {
    "white": {
        "bg": (255, 255, 255),
        "fg": (0, 0, 0),
        "mirror": False,
    },
    "green": {
        "bg": (138, 206, 0),  # #8ACE00 iconic brat green
        "fg": (0, 0, 0),
        "mirror": False,
    },
    "mirrored": {
        "bg": (138, 206, 0),  # "brat and it's completely different..."
        "fg": (0, 0, 0),
        "mirror": True,
    },
    "white-mirrored": {
        "bg": (255, 255, 255),
        "fg": (0, 0, 0),
        "mirror": True,
    },
    "black": {
        "bg": (0, 0, 0),
        "fg": (255, 255, 255),
        "mirror": False,
    },
}

REF_TEXT = "brat and it's the same but there's three more songs so it's not"


THEME_TAG_RE = re.compile(r"\[theme:([a-z0-9_-]+)\]", re.IGNORECASE)
SECTION_TAG_RE = re.compile(r"\[section:([a-z0-9_-]+)\]", re.IGNORECASE)


@dataclass
class Cue:
    index: int
    start: float
    end: float
    text: str
    theme: Optional[str] = None
    section: Optional[str] = None


def find_font(explicit: Optional[str] = None) -> str:
    if explicit and Path(explicit).exists():
        return explicit
    for p in DEFAULT_FONT_CANDIDATES:
        if Path(p).exists():
            return p
    raise FileNotFoundError(
        "Could not find Arial.ttf on this system. Pass --font /path/to/font.ttf"
    )


def parse_srt_time(ts: str) -> float:
    m = re.match(r"(\d+):(\d+):(\d+)[,.](\d+)", ts.strip())
    if not m:
        raise ValueError(f"Invalid SRT timestamp: {ts!r}")
    h, mn, s, ms = map(int, m.groups())
    return h * 3600.0 + mn * 60.0 + s + ms / 1000.0


def normalize_brat_text(raw: str, keep_punct: bool = False) -> str:
    text = raw.replace("\r\n", "\n").replace("\n", " ")
    # Normalize curly apostrophes/quotes to straight ASCII apostrophe
    text = text.replace("\u2019", "'").replace("\u2018", "'").replace("`", "'")
    # Remove emoji / musical note glyphs & bracketed stage directions
    text = re.sub(r"\[[^\]]*\]", " ", text)
    text = re.sub(r"[🎶🎵♪♫]+", " ", text)
    text = text.lower()
    if not keep_punct:
        # Keep letters (including French diacritics), digits, spaces, hyphens, and apostrophes
        text = re.sub(r"[,?!.;:«»\"()—–]+", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def parse_srt(
    srt_path: Path,
    time_scale: float = 1.0,
    time_offset: float = 0.0,
    keep_punct: bool = False,
) -> List[Cue]:
    raw = srt_path.read_text(encoding="utf-8-sig")
    blocks = re.split(r"\r?\n\s*\r?\n", raw.strip())
    cues: List[Cue] = []
    for blk in blocks:
        lines = [ln.strip() for ln in blk.splitlines() if ln.strip()]
        if len(lines) < 2:
            continue
        ts_idx = 1 if "-->" in lines[1] else (0 if "-->" in lines[0] else -1)
        if ts_idx < 0:
            continue
        parts = lines[ts_idx].split("-->")
        if len(parts) != 2:
            continue
        start = parse_srt_time(parts[0]) * time_scale + time_offset
        end = parse_srt_time(parts[1]) * time_scale + time_offset
        body = " ".join(lines[ts_idx + 1 :])
        cue_theme: Optional[str] = None
        tm = THEME_TAG_RE.search(body)
        if tm:
            cand = tm.group(1).lower()
            if cand in THEMES:
                cue_theme = cand
        cue_section: Optional[str] = None
        sm = SECTION_TAG_RE.search(body)
        if sm:
            cue_section = sm.group(1).lower()
        norm = normalize_brat_text(body, keep_punct=keep_punct)
        if not norm:
            continue
        cues.append(
            Cue(index=len(cues) + 1, start=start, end=end, text=norm, theme=cue_theme, section=cue_section)
        )
    return cues


def slice_cues(cues: List[Cue], start_sec: float, duration_sec: float) -> List[Cue]:
    win_end = start_sec + duration_sec
    sliced: List[Cue] = []
    for c in cues:
        if c.end <= start_sec + 0.05 or c.start >= win_end - 0.05:
            continue
        # Skip tiny truncated slivers right at the start/end cut boundaries
        if c.start < start_sec and (c.end - start_sec) < 0.50:
            continue
        if c.end > win_end and (win_end - c.start) < 0.35:
            continue
        rel_start = max(0.0, c.start - start_sec)
        rel_end = min(duration_sec, c.end - start_sec)
        if rel_end - rel_start < 0.08:
            continue
        sliced.append(
            Cue(
                index=len(sliced) + 1,
                start=rel_start,
                end=rel_end,
                text=c.text,
                theme=c.theme,
                section=c.section,
            )
        )
    return sliced


def char_typing_schedule(text: str, duration: float, cue_index: int) -> List[float]:
    """Return relative timestamps [0..typing_dur] when each character (1..len) appears.

    Uses a natural fast-typing cadence:
    - Completes across ~74% of cue duration (clamped so short words snap fast and long
      lines stay brisk and rhythmic), holding the finished justified layout cleanly.
    - Adds deterministic subtle human keystroke micro-jitter (+35% pause on spaces,
      ±15% variation on letters) so the reflow feels organically typed.
    """
    n = len(text)
    if n <= 1:
        return [0.0]

    # Target active typing window inside the cue
    max_typing_dur = min(duration * 0.78, max(0.10, n / 12.5))
    min_typing_dur = min(duration * 0.65, max(0.08, n / 36.0))
    typing_dur = max(min_typing_dur, min(max_typing_dur, duration * 0.74))
    if duration < 0.65:
        typing_dur = duration * 0.45

    weights: List[float] = []
    for i, ch in enumerate(text):
        h = hashlib.md5(f"{cue_index}:{i}:{ch}".encode("utf-8")).digest()
        jitter = 0.85 + (h[0] / 255.0) * 0.30  # 0.85 .. 1.15
        if ch == " ":
            w = 1.35 * jitter
        elif ch in ("'", "-"):
            w = 0.75 * jitter
        else:
            w = 1.0 * jitter
        weights.append(w)

    # First character appears immediately at t=0; subsequent chars accumulate weights
    cum = [0.0]
    total_w = sum(weights[1:]) or 1.0
    acc = 0.0
    for w in weights[1:]:
        acc += w
        cum.append((acc / total_w) * typing_dur)
    return cum


def word_typing_schedule(
    text: str, duration: float, fill_ratio: float = 0.76
) -> Tuple[List[str], List[float]]:
    words = text.split(" ")
    if len(words) <= 1:
        return [text], [0.0]
    typing_dur = duration * fill_ratio
    # Weight each word slightly by length so syllables feel natural
    lens = [max(2, len(w)) for w in words]
    total = sum(lens[:-1]) or 1
    times = [0.0]
    acc = 0
    for ln in lens[:-1]:
        acc += ln
        times.append((acc / total) * typing_dur)
    prefixes = [" ".join(words[: i + 1]) for i in range(len(words))]
    return prefixes, times


def build_frame_timeline(
    cues: List[Cue],
    duration_sec: float,
    fps: int,
    mode: str = "char",
    blank_gap_threshold: float = 0.45,
) -> List[str]:
    """Return the exact visible text string for every video frame [0..total_frames-1]."""
    return [
        txt
        for txt, _ in build_frame_timeline_themed(
            cues,
            duration_sec,
            fps,
            default_theme="white",
            mode=mode,
            blank_gap_threshold=blank_gap_threshold,
        )
    ]


def build_frame_timeline_themed(
    cues: List[Cue],
    duration_sec: float,
    fps: int,
    default_theme: str = "white",
    mode: str = "char",
    blank_gap_threshold: float = 0.45,
    section_blank: float = 0.25,
) -> List[Tuple[str, str]]:
    """Return (visible_text, active_theme) for every video frame [0..total_frames-1]."""
    total_frames = int(round(duration_sec * fps))
    if not cues:
        return [("", default_theme)] * total_frames

    initial_theme = cues[0].theme or default_theme

    # Verse-word mode: accumulate words inside each verse/section, then clear blank before next section
    if mode == "verse-word":
        sections: List[List[Cue]] = []
        cur_sec: List[Cue] = []
        word_count = 0
        for c in cues:
            wc = len(c.text.split())
            if cur_sec:
                prev = cur_sec[-1]
                prev_th = prev.theme or default_theme
                cur_th = c.theme or default_theme
                has_explicit = (prev.section is not None) or (c.section is not None)
                if has_explicit:
                    should_split = (c.section != prev.section) or (cur_th != prev_th)
                else:
                    gap = c.start - prev.end
                    should_split = (cur_th != prev_th) or (gap > 0.65) or (word_count + wc > 22)
                if should_split:
                    sections.append(cur_sec)
                    cur_sec = [c]
                    word_count = wc
                else:
                    cur_sec.append(c)
                    word_count += wc
            else:
                cur_sec = [c]
                word_count = wc
        if cur_sec:
            sections.append(cur_sec)

        # Build per-section timeline of cumulative word reveals + clean blank beat at section end
        sec_entries = []
        for s_idx, grp in enumerate(sections):
            sec_theme = grp[0].theme or default_theme
            next_sec_start = sections[s_idx + 1][0].start if s_idx + 1 < len(sections) else duration_sec + 10.0
            if s_idx + 1 < len(sections):
                max_blank = max(0.0, (next_sec_start - grp[-1].start) * 0.35)
                eff_blank = min(section_blank, max_blank)
                clear_at = min(grp[-1].end, next_sec_start - eff_blank)
            else:
                clear_at = duration_sec + 10.0

            sub_schedules = []
            prefix = ""
            for g_idx, g in enumerate(grp):
                sub_end = grp[g_idx + 1].start if g_idx + 1 < len(grp) else min(g.end, clear_at)
                dur = max(0.08, min(g.end, sub_end) - g.start)
                w_prefixes, w_times = word_typing_schedule(g.text, dur, fill_ratio=0.82)
                full_prefixes = [f"{prefix} {wp}".strip() if prefix else wp for wp in w_prefixes]
                sub_schedules.append((g.start, sub_end, full_prefixes, w_times))
                prefix = full_prefixes[-1]
            sec_entries.append((grp[0].start, clear_at, next_sec_start, sec_theme, sub_schedules))

        frames: List[Tuple[str, str]] = []
        last_theme = initial_theme
        for f in range(total_frames):
            t = f / fps
            vis = ""
            th = last_theme
            for sec_start, clear_at, next_sec_start, sec_theme, sub_schedules in sec_entries:
                if sec_start <= t < next_sec_start:
                    th = sec_theme
                    last_theme = sec_theme
                    if t < clear_at:
                        # Find the active sub-cue inside this verse section (never blanks mid-verse)
                        chosen = sub_schedules[0][2][0]
                        for s_start, s_end, full_prefixes, w_times in sub_schedules:
                            if t >= s_start:
                                rel = t - s_start
                                cur_text = full_prefixes[0]
                                for pfx, ts in zip(full_prefixes, w_times):
                                    if rel >= ts:
                                        cur_text = pfx
                                    else:
                                        break
                                chosen = cur_text
                            else:
                                break
                        vis = chosen
                    else:
                        vis = ""  # Intentional blank reset beat before next verse starts
                    break
            frames.append((vis, th))
        return frames

    # For stanza mode, group consecutive same-theme cues into accumulating blocks
    if mode == "stanza":
        stanza_cues: List[Tuple[float, float, List[Cue]]] = []
        cur_group: List[Cue] = []
        word_count = 0
        for c in cues:
            wc = len(c.text.split())
            gap = (c.start - cur_group[-1].end) if cur_group else 0.0
            theme_changed = bool(cur_group and (c.theme or default_theme) != (cur_group[-1].theme or default_theme))
            if cur_group and (theme_changed or gap > 0.55 or word_count + wc > 18 or len(cur_group) >= 3):
                stanza_cues.append((cur_group[0].start, cur_group[-1].end, cur_group))
                cur_group = [c]
                word_count = wc
            else:
                cur_group.append(c)
                word_count += wc
        if cur_group:
            stanza_cues.append((cur_group[0].start, cur_group[-1].end, cur_group))

        expanded: List[Cue] = []
        for _, _, grp in stanza_cues:
            prefix = ""
            for g in grp:
                full = f"{prefix} {g.text}".strip() if prefix else g.text
                expanded.append(Cue(index=g.index, start=g.start, end=g.end, text=full, theme=g.theme))
                prefix = full

        stanza_info: List[Tuple[Cue, str, List[float]]] = []
        prev_prefix = ""
        for idx, ec in enumerate(expanded):
            is_new_stanza = idx == 0 or not ec.text.startswith(prev_prefix + " ")
            base = "" if is_new_stanza else prev_prefix + " "
            added = ec.text[len(base) :]
            sched = char_typing_schedule(added, max(0.08, ec.end - ec.start), ec.index)
            stanza_info.append((ec, base, sched))
            prev_prefix = ec.text

        frames: List[Tuple[str, str]] = []
        last_theme = initial_theme
        for f in range(total_frames):
            t = f / fps
            vis = ""
            th = last_theme
            for i, (ec, base, sched) in enumerate(stanza_info):
                next_start = stanza_info[i + 1][0].start if i + 1 < len(stanza_info) else duration_sec + 10.0
                hold_until = next_start if (next_start - ec.end) <= blank_gap_threshold else ec.end
                if ec.start <= t < hold_until:
                    rel = t - ec.start
                    added = ec.text[len(base) :]
                    k = 1
                    for j, ts in enumerate(sched):
                        if rel >= ts:
                            k = j + 1
                        else:
                            break
                    vis = (base + added[:k]).rstrip()
                    th = ec.theme or default_theme
                    last_theme = th
                    break
            frames.append((vis, th))
        return frames

    # Precompute schedules for char / word modes
    schedules = []
    for c in cues:
        dur = max(0.08, c.end - c.start)
        if mode == "word":
            prefixes, times = word_typing_schedule(c.text, dur)
            schedules.append((c, prefixes, times))
        else:
            times = char_typing_schedule(c.text, dur, c.index)
            schedules.append((c, None, times))

    frames = []
    last_theme = initial_theme
    for f in range(total_frames):
        t = f / fps
        vis = ""
        th = last_theme
        for i, (c, prefixes, times) in enumerate(schedules):
            next_start = schedules[i + 1][0].start if i + 1 < len(schedules) else duration_sec + 10.0
            # Hold finished lyric across tiny inter-cue breaths so there is no jarring flash
            hold_until = next_start if (next_start - c.end) <= blank_gap_threshold else c.end
            if c.start <= t < hold_until:
                rel = t - c.start
                if mode == "word" and prefixes is not None:
                    chosen = prefixes[0]
                    for pfx, ts in zip(prefixes, times):
                        if rel >= ts:
                            chosen = pfx
                        else:
                            break
                    vis = chosen
                else:
                    k = 1
                    for j, ts in enumerate(times):
                        if rel >= ts:
                            k = j + 1
                        else:
                            break
                    vis = c.text[:k].rstrip()
                th = c.theme or default_theme
                last_theme = th
                break
        frames.append((vis, th))
    return frames


class BratRenderer:
    """Pixel-calibrated bratgenerator.com white/green/mirrored renderer."""

    def __init__(
        self,
        width: int = 1080,
        height: int = 1080,
        theme: str = "white",
        font_path: Optional[str] = None,
        box_ratio: float = 0.72,
        scale_x: float = 0.70,
        line_height_ratio: float = 0.90,
        blur_ratio: float = 0.0022,
        max_font_ratio: float = 0.42,
        show_cursor: bool = False,
    ):
        if theme not in THEMES:
            raise ValueError(f"Unknown theme {theme!r}. Choose from: {', '.join(THEMES)}")
        self.width = width
        self.height = height
        self.theme_name = theme
        self.bg: Tuple[int, int, int] = THEMES[theme]["bg"]  # type: ignore[assignment]
        self.fg: Tuple[int, int, int] = THEMES[theme]["fg"]  # type: ignore[assignment]
        self.mirror: bool = bool(THEMES[theme]["mirror"])
        self.font_path = find_font(font_path)

        self.box_ratio = box_ratio
        self.blur_ratio = blur_ratio
        self.max_font_ratio = max_font_ratio
        self.box_size = int(round(min(width, height) * box_ratio))
        self.scale_x = scale_x
        self.layout_w = int(round(self.box_size / self.scale_x))
        self.line_height_ratio = line_height_ratio
        self.blur_sigma = max(0.6, self.box_size * blur_ratio)
        self.max_fs = max(24, int(round(self.box_size * max_font_ratio)))
        self.show_cursor = show_cursor

        self._font_cache: Dict[int, ImageFont.FreeTypeFont] = {}
        self._frame_cache: Dict[str, bytes] = {}
        self._blank_bytes = Image.new("RGB", (width, height), self.bg).tobytes()

    def clone_for_theme(self, theme: str) -> "BratRenderer":
        if theme == self.theme_name:
            return self
        return BratRenderer(
            width=self.width,
            height=self.height,
            theme=theme,
            font_path=self.font_path,
            box_ratio=self.box_ratio,
            scale_x=self.scale_x,
            line_height_ratio=self.line_height_ratio,
            blur_ratio=self.blur_ratio,
            max_font_ratio=self.max_font_ratio,
            show_cursor=self.show_cursor,
        )

    def _get_font(self, size: int) -> ImageFont.FreeTypeFont:
        f = self._font_cache.get(size)
        if f is None:
            f = ImageFont.truetype(self.font_path, size=size)
            self._font_cache[size] = f
        return f

    def _wrap_words(self, words: List[str], font: ImageFont.FreeTypeFont) -> Optional[List[List[str]]]:
        """Greedy word wrap within self.layout_w; returns None if any single word overflows."""
        space_w = font.getlength(" ") * 0.92
        lines: List[List[str]] = []
        cur: List[str] = []
        cur_w = 0.0

        for w in words:
            ww = font.getlength(w)
            if ww > self.layout_w:
                return None
            if not cur:
                cur = [w]
                cur_w = ww
            elif cur_w + space_w + ww <= self.layout_w:
                cur.append(w)
                cur_w += space_w + ww
            else:
                lines.append(cur)
                cur = [w]
                cur_w = ww
        if cur:
            lines.append(cur)
        return lines

    def _fit_layout(self, text: str) -> Tuple[ImageFont.FreeTypeFont, List[List[str]], float, int]:
        """Binary-search largest font size (textFit) that keeps wrapped text inside the square."""
        words = [w for w in text.split(" ") if w]
        if not words:
            f = self._get_font(48)
            return f, [], 48.0, 48

        lo = 16
        hi = self.max_fs
        best: Optional[Tuple[ImageFont.FreeTypeFont, List[List[str]], float, int]] = None

        while lo <= hi:
            mid = (lo + hi) // 2
            font = self._get_font(mid)
            lines = self._wrap_words(words, font)
            if lines is None:
                hi = mid - 1
                continue

            stride = mid * self.line_height_ratio
            # Actual visual ink height from first-line ascenders to last-line baseline/descender
            total_h = (len(lines) - 1) * stride + mid * 0.80

            if total_h <= self.box_size:
                best = (font, lines, stride, mid)
                lo = mid + 1
            else:
                hi = mid - 1

        if best is None:
            font = self._get_font(lo)
            lines = [[w] for w in words]
            return font, lines, lo * self.line_height_ratio, lo
        return best

    def render_pil(self, text: str, cursor_on: bool = False) -> Image.Image:
        clean = text.strip()
        if not clean:
            return Image.new("RGB", (self.width, self.height), self.bg)

        display_text = f"{clean}|" if (self.show_cursor and cursor_on) else clean
        font, lines, stride, fs = self._fit_layout(display_text)

        # Extra margin inside scratch canvas so ascenders, French accents & blur never clip
        pad_x = max(28, int(fs * 0.25))
        pad_y = max(48, int(fs * 0.55))
        top_bearing = fs * 0.18
        visual_h = (len(lines) - 1) * stride + fs * 0.78

        scratch_w = self.layout_w + pad_x * 2
        scratch_h = int(math.ceil(max(self.box_size, visual_h + fs * 0.4))) + pad_y * 2
        scratch = Image.new("RGB", (scratch_w, scratch_h), self.bg)
        draw = ImageDraw.Draw(scratch)

        # Vertically center the visual ink block dead-center inside scratch_h
        y_start = (scratch_h - visual_h) * 0.5 - top_bearing

        for line_idx, words in enumerate(lines):
            y = y_start + line_idx * stride
            if len(words) == 1:
                w = words[0]
                bbox = font.getbbox(w)
                ink_w = bbox[2] - bbox[0]
                if len(lines) == 1:
                    # Single standalone word (e.g. "brat" or "et") -> centered in square
                    x = pad_x + (self.layout_w - ink_w) * 0.5 - bbox[0]
                else:
                    # Trailing single word in a multi-line justified block -> flush left (CSS spec)
                    x = pad_x - bbox[0]
                draw.text((x, y), w, font=font, fill=self.fg)
            else:
                # Full edge-to-edge justification (text-align: justify; text-align-last: justify)
                bboxes = [font.getbbox(w) for w in words]
                ink_widths = [bb[2] - bb[0] for bb in bboxes]
                total_ink = sum(ink_widths)
                gap = (self.layout_w - total_ink) / (len(words) - 1)
                cur_x = float(pad_x)
                for w, bb, iw in zip(words, bboxes, ink_widths):
                    draw.text((cur_x - bb[0], y), w, font=font, fill=self.fg)
                    cur_x += iw + gap

        # Horizontally compress by scale_x (reproducing CSS transform: scaleX(...))
        target_w = max(1, int(round(scratch_w * self.scale_x)))
        squished = scratch.resize((target_w, scratch_h), resample=Image.Resampling.BICUBIC)

        if self.mirror:
            squished = squished.transpose(Image.Transpose.FLIP_LEFT_RIGHT)

        # Apply subtle brat low-res Gaussian blur
        if self.blur_sigma > 0:
            squished = squished.filter(ImageFilter.GaussianBlur(radius=self.blur_sigma))

        # Paste centered onto final canvas
        canvas = Image.new("RGB", (self.width, self.height), self.bg)
        paste_x = (self.width - squished.width) // 2
        paste_y = (self.height - squished.height) // 2
        canvas.paste(squished, (paste_x, paste_y))
        return canvas

    def render_bytes(self, text: str, cursor_on: bool = False) -> bytes:
        clean = text.strip()
        if not clean:
            return self._blank_bytes
        cache_key = f"{clean}|{'1' if (self.show_cursor and cursor_on) else '0'}"
        cached = self._frame_cache.get(cache_key)
        if cached is not None:
            return cached
        raw = self.render_pil(clean, cursor_on=cursor_on).tobytes()
        self._frame_cache[cache_key] = raw
        return raw


def render_calibration_comparison(
    ref_image_path: Path,
    out_path: Path,
    renderer: BratRenderer,
) -> None:
    """Create side-by-side calibration image: uploaded screenshot crop vs our renderer."""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    ours = renderer.render_pil(REF_TEXT)

    if ref_image_path.exists():
        ref = Image.open(ref_image_path).convert("RGB")
        # Crop clean central square around the text area (excluding Safari chrome & bottom input)
        rw, rh = ref.size
        sq = int(rh * 0.56)
        cx, cy = rw // 2, int(rh * 0.48)
        crop_box = (
            max(0, cx - sq // 2),
            max(0, cy - sq // 2),
            min(rw, cx + sq // 2),
            min(rh, cy + sq // 2),
        )
        ref_sq = ref.crop(crop_box).resize((ours.width, ours.height), Image.Resampling.BICUBIC)

        comp = Image.new("RGB", (ours.width * 2 + 12, ours.height + 54), (235, 235, 235))
        comp.paste(ref_sq, (0, 54))
        comp.paste(ours, (ours.width + 12, 54))

        draw = ImageDraw.Draw(comp)
        lbl_font = ImageFont.truetype(renderer.font_path, 26)
        draw.text((24, 14), "REFERENCE (bratgenerator.com screenshot)", fill=(30, 30, 30), font=lbl_font)
        draw.text(
            (ours.width + 36, 14),
            f"OUR RENDER (scaleX={renderer.scale_x:.2f}, lh={renderer.line_height_ratio:.2f}, blur={renderer.blur_sigma:.1f}px)",
            fill=(30, 30, 30),
            font=lbl_font,
        )
        comp.save(out_path)
    else:
        ours.save(out_path)
    print(f"Saved calibration image: {out_path}")


def encode_video(
    audio_path: Path,
    frames_text: List[object],
    renderer: BratRenderer,
    start_sec: float,
    duration_sec: float,
    fps: int,
    output_path: Path,
    fade_in_sec: float = 0.02,
    fade_out_sec: float = 0.35,
) -> None:
    ffmpeg = shutil.which("ffmpeg") or "/opt/homebrew/bin/ffmpeg"
    output_path.parent.mkdir(parents=True, exist_ok=True)

    fade_out_start = max(0.0, duration_sec - fade_out_sec)
    af = f"afade=t=in:st=0:d={fade_in_sec:.3f},afade=t=out:st={fade_out_start:.3f}:d={fade_out_sec:.3f}"

    renderers: Dict[str, BratRenderer] = {renderer.theme_name: renderer}

    def get_renderer(theme_name: str) -> BratRenderer:
        r = renderers.get(theme_name)
        if r is None:
            r = renderer.clone_for_theme(theme_name)
            renderers[theme_name] = r
        return r

    cmd = [
        ffmpeg,
        "-y",
        "-v",
        "error",
        "-f",
        "rawvideo",
        "-pix_fmt",
        "rgb24",
        "-s",
        f"{renderer.width}x{renderer.height}",
        "-r",
        str(fps),
        "-i",
        "pipe:0",
        "-ss",
        f"{start_sec:.4f}",
        "-t",
        f"{duration_sec:.4f}",
        "-i",
        str(audio_path),
        "-map",
        "0:v:0",
        "-map",
        "1:a:0",
        "-af",
        af,
        "-c:v",
        "libx264",
        "-preset",
        "medium",
        "-crf",
        "18",
        "-pix_fmt",
        "yuv420p",
        "-c:a",
        "aac",
        "-b:a",
        "256k",
        "-ar",
        "48000",
        "-ac",
        "2",
        "-movflags",
        "+faststart",
        "-shortest",
        str(output_path),
    ]

    proc = subprocess.Popen(cmd, stdin=subprocess.PIPE)
    assert proc.stdin is not None
    try:
        for idx, item in enumerate(frames_text):
            if isinstance(item, tuple):
                txt, theme_name = item
            else:
                txt, theme_name = str(item), renderer.theme_name
            cursor_on = ((idx // max(1, fps // 2)) % 2) == 0
            proc.stdin.write(get_renderer(theme_name).render_bytes(txt, cursor_on=cursor_on))
    finally:
        proc.stdin.close()
    rc = proc.wait()
    if rc != 0:
        raise RuntimeError(f"ffmpeg failed with exit code {rc}")


def parse_size(size_str: str) -> Tuple[int, int]:
    m = re.match(r"^(\d+)x(\d+)$", size_str.strip().lower())
    if not m:
        raise argparse.ArgumentTypeError(f"Invalid size {size_str!r}; expected WxH (e.g. 1080x1080)")
    return int(m.group(1)), int(m.group(2))


def main() -> None:
    parser = argparse.ArgumentParser(description="Render brat-style live-typing lyric videos.")
    parser.add_argument("--audio", type=Path, help="Input audio file (.mp3 or .wav)")
    parser.add_argument("--srt", type=Path, help="Input .srt subtitle file")
    parser.add_argument("--start", type=float, default=24.8, help="Clip start time in seconds")
    parser.add_argument("--duration", type=float, default=30.0, help="Clip duration in seconds")
    parser.add_argument("--fps", type=int, default=30, help="Output video frame rate")
    parser.add_argument("--size", type=parse_size, default=(1080, 1080), help="Canvas WxH (default 1080x1080)")
    parser.add_argument("--theme", choices=list(THEMES.keys()), default="white", help="Color/mirror preset")
    parser.add_argument(
        "--mode",
        choices=["char", "word", "stanza", "verse-word"],
        default="char",
        help="Typing animation mode",
    )
    parser.add_argument(
        "--section-blank",
        type=float,
        default=0.25,
        help="Blank screen beat (seconds) between verse sections in verse-word mode",
    )
    parser.add_argument("--time-scale", type=float, default=1.0, help="Multiply SRT timestamps (e.g. 105/104.5 for synced mix)")
    parser.add_argument("--time-offset", type=float, default=0.0, help="Shift SRT timestamps in seconds")
    parser.add_argument("--box-ratio", type=float, default=0.72, help="Square text box size relative to min(W,H)")
    parser.add_argument("--scale-x", type=float, default=0.70, help="Horizontal letter squeeze factor")
    parser.add_argument("--line-height", type=float, default=0.90, help="Line-height ratio relative to font size")
    parser.add_argument("--blur-ratio", type=float, default=0.0022, help="Gaussian blur sigma relative to box size")
    parser.add_argument("--keep-punct", action="store_true", help="Keep commas/question/exclamation marks")
    parser.add_argument("--cursor", action="store_true", help="Show blinking caret while typing")
    parser.add_argument("--fade-out", type=float, default=0.35, help="Audio fade-out duration at end in seconds")
    parser.add_argument("--font", type=str, default=None, help="Override TrueType font path")
    parser.add_argument("--output", type=Path, default=Path("lyric-vids/output/brat_lyric_30s.mp4"), help="Output .mp4 path")
    parser.add_argument("--calibrate-ref", type=Path, default=None, help="Optional reference screenshot path to output side-by-side calibration PNG")
    parser.add_argument("--calibrate-out", type=Path, default=Path("lyric-vids/output/ref_calibration_comparison.png"), help="Calibration comparison PNG path")

    args = parser.parse_args()
    w, h = args.size
    renderer = BratRenderer(
        width=w,
        height=h,
        theme=args.theme,
        font_path=args.font,
        box_ratio=args.box_ratio,
        scale_x=args.scale_x,
        line_height_ratio=args.line_height,
        blur_ratio=args.blur_ratio,
        show_cursor=args.cursor,
    )

    if args.calibrate_ref is not None:
        render_calibration_comparison(args.calibrate_ref, args.calibrate_out, renderer)
        if not args.audio or not args.srt:
            return

    if not args.audio or not args.srt:
        parser.error("--audio and --srt are required unless running --calibrate-ref alone")

    all_cues = parse_srt(
        args.srt,
        time_scale=args.time_scale,
        time_offset=args.time_offset,
        keep_punct=args.keep_punct,
    )
    cues = slice_cues(all_cues, args.start, args.duration)
    if not cues:
        print("Warning: no SRT cues overlapped the requested time window!", file=sys.stderr)

    print(f"Loaded {len(cues)} lyric cues in [{args.start:.2f}s .. {args.start + args.duration:.2f}s]:")
    for c in cues:
        th_lbl = c.theme or args.theme
        print(f"  [{c.start:5.2f}s -> {c.end:5.2f}s] ({th_lbl}) {c.text}")

    frames_themed = build_frame_timeline_themed(
        cues,
        args.duration,
        args.fps,
        default_theme=args.theme,
        mode=args.mode,
        section_blank=args.section_blank,
    )
    unique_states = len(set(frames_themed))
    used_themes = sorted(set(th for _, th in frames_themed))
    print(
        f"Rendering {len(frames_themed)} frames ({unique_states} unique typing states) "
        f"@ {w}x{h} {args.fps}fps [{','.join(used_themes)}, {args.mode}]..."
    )

    encode_video(
        audio_path=args.audio,
        frames_text=frames_themed,
        renderer=renderer,
        start_sec=args.start,
        duration_sec=args.duration,
        fps=args.fps,
        output_path=args.output,
        fade_out_sec=args.fade_out,
    )
    size_mb = args.output.stat().st_size / (1024 * 1024)
    print(f"Done! Saved {args.output} ({size_mb:.2f} MB)")


if __name__ == "__main__":
    main()
