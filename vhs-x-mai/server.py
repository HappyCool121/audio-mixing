#!/usr/bin/env python3
"""Lightweight local FastAPI server for the VHS × Mai Multi-Tab Web Audio Mixer Studio."""

import json
import os
import re
import shutil
import subprocess
import tempfile
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Optional

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, HTMLResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, Field

BASE_DIR = Path(__file__).resolve().parent
STATIC_DIR = BASE_DIR / "static"
VARIANTS_DIR = BASE_DIR / "audio" / "variants"
STEMS_DIR = BASE_DIR / "audio" / "stems"
CLIPS_DIR = BASE_DIR / "clips"
VARIANTS_DIR.mkdir(parents=True, exist_ok=True)
STEMS_DIR.mkdir(parents=True, exist_ok=True)
CLIPS_DIR.mkdir(parents=True, exist_ok=True)

CLIP_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,79}$")
SLOT_ID_RE = re.compile(r"^[a-z0-9][a-z0-9_-]{0,39}$")
SLICE_NAME_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9._-]{0,140}\.wav$")
MAX_CLIP_AUDIO_BYTES = 220 * 1024 * 1024  # 220 MB cap for uncompressed WAV uploads

SOURCES_DIR = BASE_DIR / "audio" / "sources"
VHS_SRC = SOURCES_DIR / "Mattyeux - VHS [0hDgtcmDRdY].mp3"
MAI_SRC = SOURCES_DIR / "VIDEOCLUB – Mai (Clip officiel) [cT5GghQwhFw].mp3"

RUBBERBAND_BIN = shutil.which("rubberband") or "/opt/homebrew/bin/rubberband"
FFMPEG_BIN = shutil.which("ffmpeg") or "/opt/homebrew/bin/ffmpeg"
UVX_BIN = shutil.which("uvx") or "/opt/homebrew/bin/uvx"

# Exact measured musical metadata (from local file analysis)
DECK_META = {
    "A": {
        "deck": "A",
        "title": "VHS",
        "artist": "Mattyeux",
        "src": VHS_SRC,
        "origBpm": 104.0,
        "origBeatPhase": 0.1394,
        "origKey": "Ab maj / Fm (4B/4A)",
        "origLufs": -8.9,
        "origTruePeak": 1.1,
        "defaultCueSec": 0.1394,  # Bar 1 beat 1 (clean intro start)
        "cues": [
            {"label": "Intro (B1)", "time": 0.1394, "color": "#2de2e6"},
            {"label": "Verse 1 (B5)", "time": 9.3702, "color": "#a78bfa"},
            {"label": "Hook 1 (B13)", "time": 27.8317, "color": "#ff3d8b"},
            {"label": "Verse 2 (B21)", "time": 46.2932, "color": "#a78bfa"},
            {"label": "Hook 2 (B29)", "time": 64.7548, "color": "#ff3d8b"},
            {"label": "2018 Rap (B37)", "time": 83.2163, "color": "#f59e0b"},
            {"label": "Hook 3 (B45)", "time": 101.6779, "color": "#ff3d8b"},
            {"label": "Breakdown (B53)", "time": 120.1394, "color": "#38bdf8"},
            {"label": "Outro Hook (B65)", "time": 147.8317, "color": "#ff3d8b"},
            {"label": "Mix-Out (B73)", "time": 166.2932, "color": "#22c55e"},
        ],
    },
    "B": {
        "deck": "B",
        "title": "Mai",
        "artist": "VIDEOCLUB",
        "src": MAI_SRC,
        "origBpm": 105.0,
        "origBeatPhase": 0.1952,
        "origKey": "F maj / Dm (7B/7A)",
        "origLufs": -8.9,
        "origTruePeak": 1.7,
        "defaultCueSec": 9.3381,  # Bar 5 beat 1 (bell synth intro, skipping 9s video SFX)
        "cues": [
            {"label": "Video SFX (B1)", "time": 0.1952, "color": "#94a3b8"},
            {"label": "Bell Intro (B5)", "time": 9.3381, "color": "#ffd166"},
            {"label": "Verse 1 (B9)", "time": 18.4809, "color": "#fb923c"},
            {"label": "Chorus 1 (B17)", "time": 36.7666, "color": "#ff5d5d"},
            {"label": "Breakdown (B29)", "time": 64.1952, "color": "#38bdf8"},
            {"label": "Chorus 2 (B37)", "time": 82.4809, "color": "#ff5d5d"},
            {"label": "Mmm Hook (B45)", "time": 100.7666, "color": "#ffd166"},
            {"label": "Organ Bridge (B49)", "time": 109.9095, "color": "#a78bfa"},
            {"label": "Chorus 3 (B61)", "time": 137.3381, "color": "#ff5d5d"},
            {"label": "Finale (B73)", "time": 164.7666, "color": "#ff3d8b"},
            {"label": "Fade (B85)", "time": 192.1952, "color": "#22c55e"},
        ],
    },
}

KEY_NAMES_MAJOR = ["C", "Db", "D", "Eb", "E", "F", "Gb", "G", "Ab", "A", "Bb", "B"]
KEY_NAMES_MINOR = ["Am", "Bbm", "Bm", "Cm", "C#m", "Dm", "Ebm", "Em", "Fm", "F#m", "Gm", "G#m"]
CAMELOT_MAJOR = ["8B", "3B", "10B", "5B", "12B", "7B", "2B", "9B", "4B", "11B", "6B", "1B"]
ORIG_ROOT_IDX = {"A": 8, "B": 5}  # Ab=8, F=5


def shifted_key_label(deck: str, semitones: float) -> str:
    idx = (ORIG_ROOT_IDX[deck] + int(round(semitones))) % 12
    return f"{KEY_NAMES_MAJOR[idx]} maj / {KEY_NAMES_MINOR[idx]} ({CAMELOT_MAJOR[idx]})"


def scale_cues(cues: list[dict], orig_bpm: float, target_bpm: float) -> list[dict]:
    scale = orig_bpm / target_bpm
    return [{**c, "time": round(c["time"] * scale, 4)} for c in cues]


def build_variant_registry() -> tuple[dict[str, Path], dict[str, list[dict]]]:
    """Scan original files, pre-rendered variants, custom pitch shifts, and stems."""
    file_map: dict[str, Path] = {}
    decks_variants: dict[str, list[dict]] = {"A": [], "B": []}

    # Pre-rendered recommended presets
    prebaked = {
        "A": [
            ("a_gb_1045", "Key-Matched Gb maj (-2 st · 104.5 BPM) ★", VARIANTS_DIR / "vhs_gb_1045.wav", 104.5, -2.0, "Synced & Key-Matched"),
            ("a_f_1045",  "Key-Matched F maj (-3 st · 104.5 BPM)",    VARIANTS_DIR / "vhs_f_1045.wav",  104.5, -3.0, "Synced & Key-Matched"),
            ("a_g_1045",  "Key-Matched G maj (-1 st · 104.5 BPM)",    VARIANTS_DIR / "vhs_g_1045.wav",  104.5, -1.0, "Synced & Key-Matched"),
        ],
        "B": [
            ("b_gb_1045", "Key-Matched Gb maj (+1 st · 104.5 BPM) ★", VARIANTS_DIR / "mai_gb_1045.wav", 104.5, +1.0, "Synced & Key-Matched"),
            ("b_f_1045",  "Original Key F maj (0 st · 104.5 BPM)",    VARIANTS_DIR / "mai_f_1045.wav",  104.5,  0.0, "Synced & Key-Matched"),
            ("b_g_1045",  "Key-Matched G maj (+2 st · 104.5 BPM)",    VARIANTS_DIR / "mai_g_1045.wav",  104.5, +2.0, "Synced & Key-Matched"),
        ],
    }

    for deck in ("A", "B"):
        meta = DECK_META[deck]
        orig_bpm = meta["origBpm"]

        # 1. Prebaked synced & key-matched variants first (default selection = split Gb maj!)
        for vid, label, path, bpm, st, group in prebaked[deck]:
            if path.exists() and path.stat().st_size > 100_000:
                file_map[vid] = path
                scale = orig_bpm / bpm
                decks_variants[deck].append({
                    "id": vid,
                    "trackKey": deck,
                    "label": label,
                    "group": group,
                    "url": f"/api/audio/{vid}",
                    "baseBpm": bpm,
                    "beatPhase": round(meta["origBeatPhase"] * scale, 4),
                    "defaultCueSec": round(meta["defaultCueSec"] * scale, 4),
                    "semitones": st,
                    "keyLabel": shifted_key_label(deck, st),
                    "cues": scale_cues(meta["cues"], orig_bpm, bpm),
                })

        # 2. Original untouched MP3
        orig_id = f"{deck.lower()}_orig"
        if meta["src"].exists():
            file_map[orig_id] = meta["src"]
            decks_variants[deck].append({
                "id": orig_id,
                "trackKey": deck,
                "label": f"Original ({meta['origKey']} · {orig_bpm:.0f} BPM)",
                "group": "Original",
                "url": f"/api/audio/{orig_id}",
                "baseBpm": orig_bpm,
                "beatPhase": meta["origBeatPhase"],
                "defaultCueSec": meta["defaultCueSec"],
                "semitones": 0.0,
                "keyLabel": meta["origKey"],
                "cues": meta["cues"],
            })

        # 3. Any custom rubberband variants generated via /api/pitch-shift
        prefix = f"custom_{deck.lower()}_"
        for p in sorted(VARIANTS_DIR.glob(f"{prefix}*.wav")):
            meta_json = p.with_suffix(".json")
            if meta_json.exists():
                try:
                    info = json.loads(meta_json.read_text())
                    info.setdefault("trackKey", deck)
                    vid = info["id"]
                    file_map[vid] = p
                    decks_variants[deck].append(info)
                except Exception:
                    pass

        # 4. Any separated stems in audio/stems/
        stem_prefix = f"stem_{deck.lower()}_"
        for p in sorted(STEMS_DIR.glob(f"{stem_prefix}*.wav")):
            meta_json = p.with_suffix(".json")
            if meta_json.exists():
                try:
                    info = json.loads(meta_json.read_text())
                    info.setdefault("trackKey", deck)
                    vid = info["id"]
                    file_map[vid] = p
                    decks_variants[deck].append(info)
                except Exception:
                    pass

    return file_map, decks_variants


app = FastAPI(title="VHS × Mai Multi-Tab Mixer")
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)
app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")

# Stem separation job tracker
stem_jobs: dict[str, dict] = {}


def _resolve_catalog_track(deck_or_track: Optional[str], source_variant_id: Optional[str]) -> str:
    """Resolve underlying catalog track ('A' = VHS, 'B' = Mai) for arbitrary N-deck slots."""
    if source_variant_id:
        low = source_variant_id.lower()
        if low.startswith(("a_", "custom_a_", "stem_a_")) or "vhs" in low:
            return "A"
        if low.startswith(("b_", "custom_b_", "stem_b_")) or "mai" in low:
            return "B"
    if deck_or_track and deck_or_track.upper() in ("A", "B"):
        return deck_or_track.upper()
    return "A"


class PitchShiftRequest(BaseModel):
    deck: Optional[str] = None
    track_key: Optional[str] = Field(None, pattern="^[AB]$")
    semitones: float = Field(..., ge=-12.0, le=12.0)
    target_bpm: Optional[float] = Field(None, ge=70.0, le=150.0)
    source_variant_id: Optional[str] = None


class StemSeparateRequest(BaseModel):
    deck: Optional[str] = None
    track_key: Optional[str] = Field(None, pattern="^[AB]$")
    source_variant_id: Optional[str] = None


@app.get("/", response_class=HTMLResponse)
def index():
    return FileResponse(STATIC_DIR / "index.html")


@app.get("/api/manifest")
def get_manifest():
    _, decks_variants = build_variant_registry()
    deck_entries = {
        deck: {
            "deck": deck,
            "trackKey": deck,
            "title": DECK_META[deck]["title"],
            "artist": DECK_META[deck]["artist"],
            "origBpm": DECK_META[deck]["origBpm"],
            "origKey": DECK_META[deck]["origKey"],
            "origLufs": DECK_META[deck]["origLufs"],
            "origTruePeak": DECK_META[deck]["origTruePeak"],
            "variants": decks_variants[deck],
            "defaultVariantId": decks_variants[deck][0]["id"] if decks_variants[deck] else None,
        }
        for deck in ("A", "B")
    }
    return {
        "defaultMasterBpm": 104.5,
        "tools": {
            "rubberband": Path(RUBBERBAND_BIN).exists(),
            "ffmpeg": Path(FFMPEG_BIN).exists(),
            "uvx": Path(UVX_BIN).exists(),
        },
        "decks": deck_entries,
        "library": [deck_entries["A"], deck_entries["B"]],
        "stemJobs": stem_jobs,
    }


@app.get("/api/audio/{variant_id}")
def get_audio(variant_id: str):
    file_map, _ = build_variant_registry()
    path = file_map.get(variant_id)
    if not path or not path.exists():
        raise HTTPException(status_code=404, detail=f"Audio variant '{variant_id}' not found")
    media_type = "audio/wav" if path.suffix.lower() == ".wav" else "audio/mpeg"
    return FileResponse(path, media_type=media_type, headers={"Cache-Control": "public, max-age=3600"})


@app.post("/api/pitch-shift")
def pitch_shift(req: PitchShiftRequest):
    if not Path(RUBBERBAND_BIN).exists():
        raise HTTPException(status_code=500, detail="rubberband CLI not found")

    deck = _resolve_catalog_track(req.track_key or req.deck, req.source_variant_id)
    meta = DECK_META[deck]
    file_map, decks_variants = build_variant_registry()

    # Determine source audio (either original track or a stem)
    src_path = meta["src"]
    src_bpm = meta["origBpm"]
    src_semitones = 0.0
    stem_tag = ""
    if req.source_variant_id and req.source_variant_id.startswith(f"stem_{deck.lower()}_"):
        cand = file_map.get(req.source_variant_id)
        if cand and cand.exists():
            src_path = cand
            for v in decks_variants[deck]:
                if v["id"] == req.source_variant_id:
                    src_bpm = v["baseBpm"]
                    src_semitones = v["semitones"]
                    stem_tag = f"_{re.sub(r'[^a-z0-9]+', '_', v.get('stemType', 'stem').lower())}"
                    break

    target_bpm = round(req.target_bpm or src_bpm, 2)
    delta_st = round(req.semitones - src_semitones, 2)
    total_st = round(req.semitones, 2)

    st_slug = f"{total_st:+.1f}".replace("+", "p").replace("-", "m").replace(".", "_")
    bpm_slug = f"{target_bpm:.1f}".replace(".", "_")
    vid = f"custom_{deck.lower()}{stem_tag}_{st_slug}_{bpm_slug}"
    out_wav = VARIANTS_DIR / f"{vid}.wav"
    out_json = out_wav.with_suffix(".json")

    if not out_wav.exists() or not out_json.exists():
        tempo_ratio = target_bpm / src_bpm
        with tempfile.TemporaryDirectory() as tmp:
            tmp_in = Path(tmp) / "in.wav"
            tmp_rb = Path(tmp) / "rb.wav"
            # Decode with -4.5 dB headroom for original clipped MP3s (0 dB for already-safe stems)
            vol = "-4.5dB" if not stem_tag else "0dB"
            subprocess.run(
                [
                    FFMPEG_BIN, "-v", "error", "-y", "-i", str(src_path),
                    "-af", f"volume={vol}",
                    "-c:a", "pcm_f32le", "-ar", "48000", "-ac", "2", str(tmp_in),
                ],
                check=True,
            )
            subprocess.run(
                [
                    RUBBERBAND_BIN, "-3", "--formant",
                    "-T", f"{tempo_ratio:.8f}",
                    "-p", f"{delta_st:.4f}",
                    str(tmp_in), str(tmp_rb),
                ],
                check=True,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            subprocess.run(
                [
                    FFMPEG_BIN, "-v", "error", "-y", "-i", str(tmp_rb),
                    "-af", "alimiter=limit=0.891:attack=5:release=50:level=false",
                    "-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2", str(out_wav),
                ],
                check=True,
            )

        scale = meta["origBpm"] / target_bpm
        prefix_lbl = f"{stem_tag.strip('_').title()} " if stem_tag else ""
        key_lbl = shifted_key_label(deck, total_st)
        variant_info = {
            "id": vid,
            "trackKey": deck,
            "label": f"{prefix_lbl}Key-Shift {total_st:+.1f} st ({key_lbl.split(' ')[0]} maj · {target_bpm:.1f} BPM)",
            "group": "Custom Rubberband Key-Shift",
            "url": f"/api/audio/{vid}",
            "baseBpm": target_bpm,
            "beatPhase": round(meta["origBeatPhase"] * scale, 4),
            "defaultCueSec": round(meta["defaultCueSec"] * scale, 4),
            "semitones": total_st,
            "keyLabel": key_lbl,
            "cues": scale_cues(meta["cues"], meta["origBpm"], target_bpm),
        }
        out_json.write_text(json.dumps(variant_info, indent=2))
    else:
        variant_info = json.loads(out_json.read_text())

    return {"variant": variant_info}


def _run_demucs_worker(job_key: str, deck: str, src_path: Path, base_bpm: float, semitones: float):
    stem_jobs[job_key] = {"status": "running", "message": f"Separating Deck {deck} vocals & instrumental with Demucs (htdemucs)..."}
    meta = DECK_META[deck]
    try:
        with tempfile.TemporaryDirectory() as tmp:
            out_dir = Path(tmp) / "separated"
            cmd = [
                UVX_BIN, "--from", "demucs", "demucs",
                "-n", "htdemucs", "--two-stems=vocals",
                "-o", str(out_dir), str(src_path),
            ]
            proc = subprocess.run(cmd, capture_output=True, text=True)
            if proc.returncode != 0:
                raise RuntimeError(proc.stderr[-500:] if proc.stderr else "demucs failed")

            track_stem_dir = out_dir / "htdemucs" / src_path.stem
            scale = meta["origBpm"] / base_bpm
            key_lbl = shifted_key_label(deck, semitones)
            created = []
            for stem_file, stem_type, nice_name in [
                ("vocals.wav", "vocals", "Vocals Only"),
                ("no_vocals.wav", "instrumental", "Instrumental Only"),
            ]:
                src_stem = track_stem_dir / stem_file
                if not src_stem.exists():
                    continue
                st_slug = f"{semitones:+.1f}".replace("+", "p").replace("-", "m").replace(".", "_")
                vid = f"stem_{deck.lower()}_{stem_type}_{st_slug}"
                dst_wav = STEMS_DIR / f"{vid}.wav"
                subprocess.run(
                    [
                        FFMPEG_BIN, "-v", "error", "-y", "-i", str(src_stem),
                        "-c:a", "pcm_s16le", "-ar", "48000", "-ac", "2", str(dst_wav),
                    ],
                    check=True,
                )
                info = {
                    "id": vid,
                    "trackKey": deck,
                    "label": f"Stem: {nice_name} ({key_lbl.split(' ')[0]} maj · {base_bpm:.1f} BPM)",
                    "group": "Separated Stems (Demucs)",
                    "stemType": stem_type,
                    "url": f"/api/audio/{vid}",
                    "baseBpm": base_bpm,
                    "beatPhase": round(meta["origBeatPhase"] * scale, 4),
                    "defaultCueSec": round(meta["defaultCueSec"] * scale, 4),
                    "semitones": semitones,
                    "keyLabel": key_lbl,
                    "cues": scale_cues(meta["cues"], meta["origBpm"], base_bpm),
                }
                dst_wav.with_suffix(".json").write_text(json.dumps(info, indent=2))
                created.append(info)

        stem_jobs[job_key] = {"status": "done", "message": f"Deck {deck} stems ready!", "variants": created}
    except Exception as exc:
        stem_jobs[job_key] = {"status": "error", "message": str(exc)}


@app.post("/api/separate-stems")
def separate_stems(req: StemSeparateRequest):
    deck = _resolve_catalog_track(req.track_key or req.deck, req.source_variant_id)
    file_map, decks_variants = build_variant_registry()
    vid = req.source_variant_id or (decks_variants[deck][0]["id"] if decks_variants[deck] else None)
    if not vid or vid not in file_map:
        raise HTTPException(status_code=400, detail="Source variant not found")

    v_info = next((v for v in decks_variants[deck] if v["id"] == vid), None)
    job_key = f"{deck}:{vid}"
    if stem_jobs.get(job_key, {}).get("status") == "running":
        return {"jobKey": job_key, **stem_jobs[job_key]}

    t = threading.Thread(
        target=_run_demucs_worker,
        args=(job_key, deck, file_map[vid], v_info["baseBpm"], v_info["semitones"]),
        daemon=True,
    )
    t.start()
    return {"jobKey": job_key, "status": "running", "message": f"Started Demucs stem separation for Deck {deck}..."}


@app.get("/api/stems/status")
def get_stem_status():
    return {"stemJobs": stem_jobs}


# ==================== SHORT MIXES, SAVED TABS & CLIPS API ====================


class CreateClipRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=120)
    subtitle: str = Field("", max_length=320)
    tags: list[str] = Field(default_factory=list)
    markers: list[dict[str, Any]] = Field(default_factory=list)
    deckState: Optional[dict[str, Any]] = None
    schemaVersion: int = Field(2, ge=1, le=10)
    masterState: Optional[dict[str, Any]] = None
    decks: Optional[list[dict[str, Any]]] = None
    durationSec: Optional[float] = Field(None, ge=0.0, le=1200.0)
    sources: Optional[dict[str, Any]] = None


class UpdateClipRequest(BaseModel):
    title: Optional[str] = Field(None, min_length=1, max_length=120)
    subtitle: Optional[str] = Field(None, max_length=320)
    tags: Optional[list[str]] = None
    markers: Optional[list[dict[str, Any]]] = None
    deckState: Optional[dict[str, Any]] = None
    schemaVersion: Optional[int] = Field(None, ge=1, le=10)
    masterState: Optional[dict[str, Any]] = None
    decks: Optional[list[dict[str, Any]]] = None
    durationSec: Optional[float] = Field(None, ge=0.0, le=1200.0)
    sources: Optional[dict[str, Any]] = None


def _validate_clip_id(clip_id: str) -> str:
    if not CLIP_ID_RE.match(clip_id):
        raise HTTPException(status_code=400, detail="Invalid clip ID")
    return clip_id


def _validate_slot_id(slot_id: str) -> str:
    if not SLOT_ID_RE.match(slot_id):
        raise HTTPException(status_code=400, detail="Invalid slice slot ID")
    return slot_id


def _resolve_slice_path(fname: Optional[str]) -> Optional[Path]:
    if not fname or not isinstance(fname, str):
        return None
    safe_name = Path(fname).name
    if not SLICE_NAME_RE.match(safe_name):
        return None
    path = CLIPS_DIR / safe_name
    return path if path.exists() and path.is_file() else None


def _slugify_clip_title(title: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "_", title.lower()).strip("_")
    if not slug:
        slug = "clip"
    slug = slug[:56].strip("_") or "clip"
    candidate = slug
    idx = 2
    while (CLIPS_DIR / f"{candidate}.json").exists():
        candidate = f"{slug}_{idx}"
        idx += 1
    return candidate


def _resolve_clip_audio_path(meta: dict[str, Any], fmt: str) -> Optional[Path]:
    fname = (meta.get("audio") or {}).get(fmt)
    if not fname or not isinstance(fname, str):
        return None
    safe_name = Path(fname).name
    path = CLIPS_DIR / safe_name
    return path if path.exists() and path.is_file() else None


def _resolve_clip_source_path(meta: dict[str, Any], deck: str) -> Optional[Path]:
    src_info = (meta.get("sources") or {}).get(deck)
    if not isinstance(src_info, dict):
        return None
    fname = src_info.get("file")
    if not fname or not isinstance(fname, str):
        return None
    path = CLIPS_DIR / Path(fname).name
    return path if path.exists() and path.is_file() else None


def _serialize_clip(meta: dict[str, Any]) -> dict[str, Any]:
    cid = meta["id"]
    wav_path = _resolve_clip_audio_path(meta, "wav")
    mp3_path = _resolve_clip_audio_path(meta, "mp3")
    audio_urls: dict[str, Optional[str]] = {
        "wav": f"/api/clips/{cid}/audio/wav" if wav_path else None,
        "mp3": f"/api/clips/{cid}/audio/mp3" if mp3_path else None,
        "stream": (
            f"/api/clips/{cid}/audio/mp3"
            if mp3_path
            else (f"/api/clips/{cid}/audio/wav" if wav_path else None)
        ),
    }
    sources_out: dict[str, Any] = {}
    for dk in ("A", "B"):
        s_path = _resolve_clip_source_path(meta, dk)
        if s_path:
            s_meta = dict((meta.get("sources") or {}).get(dk) or {})
            s_meta["url"] = f"/api/clips/{cid}/source/{dk}"
            s_meta["sizeBytes"] = s_path.stat().st_size
            sources_out[dk] = s_meta

    decks_out = None
    if isinstance(meta.get("decks"), list):
        decks_out = []
        for dk_entry in meta["decks"]:
            if not isinstance(dk_entry, dict):
                continue
            item = dict(dk_entry)
            s_file = item.get("sliceFile")
            s_path = _resolve_slice_path(s_file)
            if s_path:
                item["sliceFile"] = s_path.name
                item["sliceUrl"] = f"/api/clips/{cid}/slice/{s_path.name}"
                item["sliceSizeBytes"] = s_path.stat().st_size
            decks_out.append(item)

    result = {
        **meta,
        "audioUrls": audio_urls,
        "wavSizeBytes": wav_path.stat().st_size if wav_path else None,
        "mp3SizeBytes": mp3_path.stat().st_size if mp3_path else None,
        "sources": sources_out or None,
    }
    if decks_out is not None:
        result["decks"] = decks_out
    return result


def _analyze_wav_metrics(wav_path: Path) -> tuple[float, Optional[float], Optional[float]]:
    import numpy as np
    import pyloudnorm as pyln
    import soundfile as sf

    data, sr = sf.read(wav_path, dtype="float64")
    dur = float(len(data) / sr) if sr else 0.0
    if len(data) == 0:
        return dur, None, None
    peak = float(np.max(np.abs(data)) + 1e-12)
    peak_db = round(20.0 * float(np.log10(peak)), 1)
    lufs = None
    if dur >= 0.5:
        try:
            meter = pyln.Meter(sr)
            val = float(meter.integrated_loudness(data))
            if np.isfinite(val):
                lufs = round(val, 1)
        except Exception:
            lufs = None
    return round(dur, 2), lufs, peak_db


@app.get("/api/clips")
def list_clips():
    clips: list[dict[str, Any]] = []
    for p in sorted(CLIPS_DIR.glob("*.json")):
        try:
            meta = json.loads(p.read_text())
            if "id" not in meta or not CLIP_ID_RE.match(str(meta["id"])):
                continue
            clips.append(_serialize_clip(meta))
        except Exception:
            continue
    ordered = sorted(
        [c for c in clips if isinstance(c.get("order"), (int, float))],
        key=lambda c: float(c["order"]),
    )
    unordered = [c for c in clips if not isinstance(c.get("order"), (int, float))]
    featured = sorted([c for c in unordered if c.get("featured")], key=lambda c: c.get("createdAt") or "", reverse=True)
    regular = sorted([c for c in unordered if not c.get("featured")], key=lambda c: c.get("createdAt") or "", reverse=True)
    return {"clips": ordered + featured + regular}


@app.post("/api/clips")
def create_clip(req: CreateClipRequest):
    cid = _slugify_clip_title(req.title)
    now_iso = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    meta: dict[str, Any] = {
        "id": cid,
        "schemaVersion": req.schemaVersion,
        "title": req.title.strip(),
        "subtitle": req.subtitle.strip(),
        "featured": False,
        "tags": [str(t).strip() for t in req.tags if str(t).strip()][:10],
        "createdAt": now_iso,
        "updatedAt": now_iso,
        "durationSec": round(req.durationSec, 2) if req.durationSec is not None else None,
        "lufs": None,
        "truePeakDb": None,
        "audio": {},
        "markers": req.markers[:16],
    }
    if req.deckState is not None:
        meta["deckState"] = req.deckState
    if req.masterState is not None:
        meta["masterState"] = req.masterState
    if req.decks is not None:
        meta["decks"] = req.decks[:16]
    if req.sources:
        meta["sources"] = req.sources
    (CLIPS_DIR / f"{cid}.json").write_text(json.dumps(meta, indent=2) + "\n")
    return {"clip": _serialize_clip(meta)}


@app.put("/api/clips/{clip_id}")
def update_clip(clip_id: str, req: UpdateClipRequest):
    cid = _validate_clip_id(clip_id)
    json_path = CLIPS_DIR / f"{cid}.json"
    if not json_path.exists():
        raise HTTPException(status_code=404, detail=f"Clip '{cid}' not found")
    meta = json.loads(json_path.read_text())
    if req.title is not None:
        meta["title"] = req.title.strip()
    if req.subtitle is not None:
        meta["subtitle"] = req.subtitle.strip()
    if req.tags is not None:
        meta["tags"] = [str(t).strip() for t in req.tags if str(t).strip()][:10]
    if req.markers is not None:
        meta["markers"] = req.markers[:16]
    if req.schemaVersion is not None:
        meta["schemaVersion"] = req.schemaVersion
    if req.deckState is not None:
        meta["deckState"] = req.deckState
    if req.masterState is not None:
        meta["masterState"] = req.masterState
    if req.decks is not None:
        meta["decks"] = req.decks[:16]
    if req.durationSec is not None:
        meta["durationSec"] = round(req.durationSec, 2)
    if req.sources is not None:
        meta["sources"] = req.sources
    meta["updatedAt"] = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    json_path.write_text(json.dumps(meta, indent=2) + "\n")
    return {"clip": _serialize_clip(meta)}


@app.post("/api/clips/{clip_id}/slice/{slot_id}")
async def upload_clip_slice(clip_id: str, slot_id: str, request: Request):
    cid = _validate_clip_id(clip_id)
    sid = _validate_slot_id(slot_id)
    json_path = CLIPS_DIR / f"{cid}.json"
    if not json_path.exists():
        raise HTTPException(status_code=404, detail=f"Clip '{cid}' not found")

    raw = await request.body()
    if not raw or len(raw) < 44:
        raise HTTPException(status_code=400, detail="Empty or invalid WAV slice payload")
    if len(raw) > MAX_CLIP_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="WAV slice exceeds 220 MB limit")
    if raw[:4] != b"RIFF" or raw[8:12] != b"WAVE":
        raise HTTPException(status_code=400, detail="Slice payload must be a valid RIFF/WAVE file")

    fname = f"{cid}_{sid}.wav"
    out_path = CLIPS_DIR / fname
    out_path.write_bytes(raw)

    meta = json.loads(json_path.read_text())
    if isinstance(meta.get("decks"), list):
        for dk in meta["decks"]:
            if isinstance(dk, dict) and (dk.get("slotId") == sid or dk.get("uid") == sid):
                dk["sliceFile"] = fname
                break
    json_path.write_text(json.dumps(meta, indent=2) + "\n")
    return {
        "sliceFile": fname,
        "sliceUrl": f"/api/clips/{cid}/slice/{fname}",
        "sizeBytes": out_path.stat().st_size,
    }


@app.get("/api/clips/{clip_id}/slice/{filename}")
def get_clip_slice(clip_id: str, filename: str, download: bool = Query(False)):
    cid = _validate_clip_id(clip_id)
    safe_name = Path(filename).name
    if safe_name != filename or not SLICE_NAME_RE.match(safe_name):
        raise HTTPException(status_code=400, detail="Invalid slice filename")
    json_path = CLIPS_DIR / f"{cid}.json"
    if not json_path.exists():
        raise HTTPException(status_code=404, detail=f"Clip '{cid}' not found")
    meta = json.loads(json_path.read_text())
    referenced: set[str] = set()
    for dk in meta.get("decks") or []:
        if isinstance(dk, dict) and isinstance(dk.get("sliceFile"), str):
            referenced.add(Path(dk["sliceFile"]).name)
    for src in (meta.get("sources") or {}).values():
        if isinstance(src, dict) and isinstance(src.get("file"), str):
            referenced.add(Path(src["file"]).name)
    if safe_name not in referenced:
        raise HTTPException(status_code=404, detail="Slice file not referenced by clip")
    path = CLIPS_DIR / safe_name
    if not path.exists() or not path.is_file():
        raise HTTPException(status_code=404, detail="Slice file missing on disk")
    if download:
        return FileResponse(path, media_type="audio/wav", filename=path.name)
    return FileResponse(path, media_type="audio/wav", headers={"Cache-Control": "public, max-age=3600"})


@app.post("/api/clips/{clip_id}/audio")
async def upload_clip_audio(clip_id: str, request: Request):
    cid = _validate_clip_id(clip_id)
    json_path = CLIPS_DIR / f"{cid}.json"
    if not json_path.exists():
        raise HTTPException(status_code=404, detail=f"Clip '{cid}' not found")

    raw = await request.body()
    if not raw or len(raw) < 44:
        raise HTTPException(status_code=400, detail="Empty or invalid WAV payload")
    if len(raw) > MAX_CLIP_AUDIO_BYTES:
        raise HTTPException(status_code=413, detail="WAV upload exceeds 220 MB limit")
    if raw[:4] != b"RIFF" or raw[8:12] != b"WAVE":
        raise HTTPException(status_code=400, detail="Payload must be a valid RIFF/WAVE file")

    meta = json.loads(json_path.read_text())
    wav_name = f"{cid}.wav"
    mp3_name = f"{cid}.mp3"
    wav_path = CLIPS_DIR / wav_name
    mp3_path = CLIPS_DIR / mp3_name
    wav_path.write_bytes(raw)

    audio_map = dict(meta.get("audio") or {})
    audio_map["wav"] = wav_name

    if Path(FFMPEG_BIN).exists():
        try:
            subprocess.run(
                [
                    FFMPEG_BIN, "-v", "error", "-y", "-i", str(wav_path),
                    "-c:a", "libmp3lame", "-b:a", "320k",
                    "-metadata", f"title={meta.get('title', cid)}",
                    "-metadata", "artist=Mattyeux x VIDEOCLUB",
                    str(mp3_path),
                ],
                check=True,
            )
            audio_map["mp3"] = mp3_name
        except Exception:
            pass

    dur_sec, lufs, peak_db = _analyze_wav_metrics(wav_path)
    meta["audio"] = audio_map
    meta["durationSec"] = dur_sec
    if lufs is not None:
        meta["lufs"] = lufs
    if peak_db is not None:
        meta["truePeakDb"] = peak_db
    json_path.write_text(json.dumps(meta, indent=2) + "\n")
    return {"clip": _serialize_clip(meta)}


@app.get("/api/clips/{clip_id}/audio/{fmt}")
def get_clip_audio(clip_id: str, fmt: str, download: bool = Query(False)):
    cid = _validate_clip_id(clip_id)
    if fmt not in ("wav", "mp3"):
        raise HTTPException(status_code=400, detail="Format must be 'wav' or 'mp3'")
    json_path = CLIPS_DIR / f"{cid}.json"
    if not json_path.exists():
        raise HTTPException(status_code=404, detail=f"Clip '{cid}' not found")
    meta = json.loads(json_path.read_text())
    path = _resolve_clip_audio_path(meta, fmt)
    if not path:
        raise HTTPException(status_code=404, detail=f"No {fmt} audio for clip '{cid}'")
    media_type = "audio/wav" if fmt == "wav" else "audio/mpeg"
    if download:
        return FileResponse(path, media_type=media_type, filename=path.name)
    return FileResponse(path, media_type=media_type, headers={"Cache-Control": "no-cache"})


@app.get("/api/clips/{clip_id}/source/{deck}")
def get_clip_source(clip_id: str, deck: str, download: bool = Query(False)):
    cid = _validate_clip_id(clip_id)
    dk = deck.upper()
    if dk not in ("A", "B"):
        raise HTTPException(status_code=400, detail="Deck must be 'A' or 'B'")
    json_path = CLIPS_DIR / f"{cid}.json"
    if not json_path.exists():
        raise HTTPException(status_code=404, detail=f"Clip '{cid}' not found")
    meta = json.loads(json_path.read_text())
    path = _resolve_clip_source_path(meta, dk)
    if not path:
        raise HTTPException(status_code=404, detail=f"No source slice {dk} for clip '{cid}'")
    if download:
        return FileResponse(path, media_type="audio/wav", filename=path.name)
    return FileResponse(path, media_type="audio/wav", headers={"Cache-Control": "public, max-age=3600"})


@app.delete("/api/clips/{clip_id}")
def delete_clip(clip_id: str):
    cid = _validate_clip_id(clip_id)
    json_path = CLIPS_DIR / f"{cid}.json"
    if not json_path.exists():
        raise HTTPException(status_code=404, detail=f"Clip '{cid}' not found")
    try:
        meta = json.loads(json_path.read_text())
    except Exception:
        meta = {}

    # Collect filenames still referenced by other clips so shared source slices aren't removed
    other_refs: set[str] = set()
    for p in CLIPS_DIR.glob("*.json"):
        if p == json_path:
            continue
        try:
            om = json.loads(p.read_text())
            for f in (om.get("audio") or {}).values():
                if isinstance(f, str):
                    other_refs.add(Path(f).name)
            for s in (om.get("sources") or {}).values():
                if isinstance(s, dict) and isinstance(s.get("file"), str):
                    other_refs.add(Path(s["file"]).name)
            for dk in om.get("decks") or []:
                if isinstance(dk, dict) and isinstance(dk.get("sliceFile"), str):
                    other_refs.add(Path(dk["sliceFile"]).name)
        except Exception:
            pass

    for fmt in ("wav", "mp3"):
        p = _resolve_clip_audio_path(meta, fmt)
        if p and p.parent == CLIPS_DIR and p.name not in other_refs:
            try:
                p.unlink()
            except OSError:
                pass
    for dk in ("A", "B"):
        p = _resolve_clip_source_path(meta, dk)
        if p and p.parent == CLIPS_DIR and p.name not in other_refs:
            try:
                p.unlink()
            except OSError:
                pass
    for dk_entry in meta.get("decks") or []:
        if isinstance(dk_entry, dict):
            p = _resolve_slice_path(dk_entry.get("sliceFile"))
            if p and p.parent == CLIPS_DIR and p.name not in other_refs:
                try:
                    p.unlink()
                except OSError:
                    pass
    json_path.unlink(missing_ok=True)
    return {"deleted": cid}


if __name__ == "__main__":
    import uvicorn

    port = int(os.environ.get("MIXER_PORT", "8765"))
    print(f"\n  VHS x Mai Multi-Tab Mixer -> http://127.0.0.1:{port}\n", flush=True)
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="info")
