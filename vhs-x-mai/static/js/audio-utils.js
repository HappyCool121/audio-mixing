/* Pure audio math, DSP synthesis, WAV encoding & sample-accurate buffer slicing */

export const MASTER_EQ_FREQS = [30, 60, 120, 200, 400, 800, 1600, 3200, 6400, 12800];

export const MASTER_EQ_PRESETS = {
  flat: { label: "Flat", gains: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0] },
  "low-high-boost": { label: "Low & High Boost", gains: [4.5, 3.5, 2.0, 0.5, -1.0, -0.5, 1.0, 2.5, 4.0, 5.0] },
  "warm-synthwave": { label: "Warm Synthwave", gains: [3.0, 2.5, 1.5, 1.0, 0.0, -0.5, -1.0, 0.5, 1.5, 1.0] },
  "deep-bass": { label: "Deep Bass", gains: [6.0, 5.0, 3.5, 1.5, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0] },
  "vocal-clarity": { label: "Vocal Clarity", gains: [-1.5, -1.0, -0.5, 0.0, 1.5, 2.5, 3.5, 2.5, 1.0, 0.5] },
  "club-punch": { label: "Club Punch", gains: [4.0, 4.5, 2.0, -1.5, -1.0, 0.5, 2.0, 2.5, 3.0, 2.0] },
  "treble-air": { label: "Treble Air", gains: [0.0, 0.0, 0.0, 0.0, 0.0, 0.5, 1.5, 2.5, 4.0, 5.5] },
};

export const DECK_DOT_COUNT = 6;

export const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
export const dbToGain = (db) => Math.pow(10, db / 20);
export const gainToDb = (g) => (g > 1e-6 ? 20 * Math.log10(g) : -120);

let _uidSeq = 1;
export function nextUid(prefix = "id") {
  return `${prefix}${_uidSeq++}`;
}

export function fmtTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${m}:${s < 10 ? "0" : ""}${s.toFixed(2)}`;
}

export function fmtShortTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const total = Math.floor(sec);
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

export function fmtMarkerTime(sec) {
  if (!Number.isFinite(sec) || sec < 0) sec = 0;
  const m = Math.floor(sec / 60);
  const s = sec - m * 60;
  return `${m}:${s < 10 ? "0" : ""}${s.toFixed(1)}`;
}

export function fmtMb(bytes) {
  if (!bytes || !Number.isFinite(bytes)) return "";
  return `${(bytes / 1e6).toFixed(1)} MB`;
}

export function createReverbImpulse(ctx, seconds = 3.2, decay = 2.6, tone = 0.45) {
  const sr = ctx.sampleRate;
  const dur = clamp(seconds, 0.8, 6.5);
  const len = Math.floor(sr * dur);
  const ir = ctx.createBuffer(2, len, sr);
  const preDelay = Math.floor(sr * 0.024);
  const damp = 0.84 - clamp(tone, 0, 1) * 0.56;
  for (let ch = 0; ch < 2; ch++) {
    const data = ir.getChannelData(ch);
    let lp1 = 0;
    let lp2 = 0;
    const chDelay = preDelay + (ch === 1 ? Math.floor(sr * 0.003) : 0);
    for (let i = chDelay; i < len; i++) {
      const t = (i - chDelay) / (len - chDelay);
      const env = Math.pow(1 - t, 1.8) * Math.exp(-decay * t);
      const white = Math.random() * 2 - 1;
      lp1 = lp1 * damp + white * (1 - damp);
      lp2 = lp2 * (damp * 0.7) + lp1 * (1 - damp * 0.7);
      data[i] = lp2 * env * 0.95;
    }
  }
  return ir;
}

export function reverbToneFreq(tone) {
  return 1600 * Math.pow(11000 / 1600, clamp(tone, 0, 1));
}

export function reverbToneLabel(tone) {
  if (tone < 0.25) return "Dark";
  if (tone < 0.55) return "Warm";
  if (tone < 0.8) return "Lush";
  return "Airy";
}

export function createSoftClipCurve(ceiling = 0.891) {
  const n = 4096;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / (n - 1) - 1;
    curve[i] = ceiling * Math.tanh(x / ceiling);
  }
  return curve;
}

export function computeCrossfadeGains(x, curve) {
  x = clamp(x, 0, 1);
  if (curve === "linear") {
    return { a: 1 - x, b: x };
  }
  if (curve === "full-blend") {
    const a = x <= 0.5 ? 1.0 : Math.cos(((x - 0.5) / 0.5) * (Math.PI / 2));
    const b = x >= 0.5 ? 1.0 : Math.cos(((0.5 - x) / 0.5) * (Math.PI / 2));
    return { a, b };
  }
  return {
    a: Math.cos(x * Math.PI * 0.5),
    b: Math.sin(x * Math.PI * 0.5),
  };
}

export function computePeaks(buf, bins = 1200) {
  const ch0 = buf.getChannelData(0);
  const ch1 = buf.numberOfChannels > 1 ? buf.getChannelData(1) : ch0;
  const step = Math.max(1, Math.floor(ch0.length / bins));
  const peaks = new Float32Array(bins);
  for (let i = 0; i < bins; i++) {
    const start = i * step;
    const end = Math.min(ch0.length, start + step);
    let max = 0;
    for (let j = start; j < end; j += 4) {
      const v = Math.max(Math.abs(ch0[j]), Math.abs(ch1[j]));
      if (v > max) max = v;
    }
    peaks[i] = max;
  }
  return peaks;
}

/**
 * Sample-accurate slice extraction with 5 ms raised-cosine anti-click micro-fades
 * at non-boundary cut edges.
 */
export function sliceAudioBuffer(ctx, srcBuffer, startSec, endSec) {
  const sr = srcBuffer.sampleRate;
  const totalFrames = srcBuffer.length;
  const startFrame = clamp(Math.floor(startSec * sr), 0, Math.max(0, totalFrames - 1));
  const endFrame = clamp(Math.ceil(endSec * sr), startFrame + Math.min(1024, totalFrames - startFrame), totalFrames);
  const frameCount = Math.max(1, endFrame - startFrame);
  const numCh = srcBuffer.numberOfChannels;

  const out = ctx.createBuffer(numCh, frameCount, sr);
  const fadeSamples = Math.min(Math.floor(sr * 0.005), Math.floor(frameCount * 0.25));
  const applyFadeIn = startFrame > 0 && fadeSamples > 4;
  const applyFadeOut = endFrame < totalFrames && fadeSamples > 4;

  for (let ch = 0; ch < numCh; ch++) {
    const src = srcBuffer.getChannelData(ch);
    const dst = out.getChannelData(ch);
    dst.set(src.subarray(startFrame, startFrame + frameCount));
    if (applyFadeIn) {
      for (let i = 0; i < fadeSamples; i++) {
        dst[i] *= 0.5 * (1 - Math.cos((Math.PI * i) / fadeSamples));
      }
    }
    if (applyFadeOut) {
      for (let i = 0; i < fadeSamples; i++) {
        const idx = frameCount - 1 - i;
        dst[idx] *= 0.5 * (1 - Math.cos((Math.PI * i) / fadeSamples));
      }
    }
  }
  return out;
}

export function rebaseCuesForSlice(cues, startSec, endSec) {
  if (!Array.isArray(cues)) return [];
  const out = [];
  for (const c of cues) {
    if (typeof c.time !== "number") continue;
    if (c.time >= startSec - 0.15 && c.time <= endSec - 0.05) {
      out.push({
        ...c,
        time: Math.max(0, Math.round((c.time - startSec) * 10000) / 10000),
      });
    }
  }
  return out;
}

export function encodeWav16(audioBuffer) {
  const numCh = audioBuffer.numberOfChannels;
  const sr = audioBuffer.sampleRate;
  const numFrames = audioBuffer.length;
  const blockAlign = numCh * 2;
  const dataBytes = numFrames * blockAlign;
  const buf = new ArrayBuffer(44 + dataBytes);
  const view = new DataView(buf);

  const writeStr = (off, s) => {
    for (let i = 0; i < s.length; i++) view.setUint8(off + i, s.charCodeAt(i));
  };

  writeStr(0, "RIFF");
  view.setUint32(4, 36 + dataBytes, true);
  writeStr(8, "WAVE");
  writeStr(12, "fmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, numCh, true);
  view.setUint32(24, sr, true);
  view.setUint32(28, sr * blockAlign, true);
  view.setUint16(32, blockAlign, true);
  view.setUint16(34, 16, true);
  writeStr(36, "data");
  view.setUint32(40, dataBytes, true);

  const chans = [];
  for (let c = 0; c < numCh; c++) chans.push(audioBuffer.getChannelData(c));

  let off = 44;
  for (let i = 0; i < numFrames; i++) {
    for (let c = 0; c < numCh; c++) {
      const s = clamp(chans[c][i], -1, 1);
      view.setInt16(off, s < 0 ? s * 0x8000 : s * 0x7fff, true);
      off += 2;
    }
  }
  return new Blob([buf], { type: "audio/wav" });
}

export function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}
