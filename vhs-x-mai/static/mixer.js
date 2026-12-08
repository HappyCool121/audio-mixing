/* VHS × Mai — Dual-Deck Web Audio Mixer Engine & UI Controller */
(() => {
  "use strict";

  // ==================== UTILITIES ====================
  const $ = (id) => document.getElementById(id);
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  const dbToGain = (db) => Math.pow(10, db / 20);
  const gainToDb = (g) => (g > 1e-6 ? 20 * Math.log10(g) : -120);

  function fmtTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) sec = 0;
    const m = Math.floor(sec / 60);
    const s = sec - m * 60;
    return `${m}:${s < 10 ? "0" : ""}${s.toFixed(2)}`;
  }

  function fmtShortTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) sec = 0;
    const total = Math.floor(sec);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  function fmtMarkerTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) sec = 0;
    const m = Math.floor(sec / 60);
    const s = sec - m * 60;
    return `${m}:${s < 10 ? "0" : ""}${s.toFixed(1)}`;
  }

  function fmtMb(bytes) {
    if (!bytes || !Number.isFinite(bytes)) return "";
    return `${(bytes / 1e6).toFixed(1)} MB`;
  }

  let toastTimer = null;
  function showToast(msg, durationMs = 3200) {
    const el = $("toast");
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.add("hidden"), durationMs);
  }

  function createReverbImpulse(ctx, seconds = 3.2, decay = 2.6, tone = 0.45) {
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
        // 2-stage warm low-pass damping for lush nostalgic synthwave hall tail
        lp1 = lp1 * damp + white * (1 - damp);
        lp2 = lp2 * (damp * 0.7) + lp1 * (1 - damp * 0.7);
        data[i] = lp2 * env * 0.95;
      }
    }
    return ir;
  }

  function reverbToneFreq(tone) {
    return 1600 * Math.pow(11000 / 1600, clamp(tone, 0, 1));
  }

  function reverbToneLabel(tone) {
    if (tone < 0.25) return "Dark";
    if (tone < 0.55) return "Warm";
    if (tone < 0.8) return "Lush";
    return "Airy";
  }

  function createSoftClipCurve(ceiling = 0.891) {
    // Smooth tanh soft clipper with exact -1.0 dBTP (0.891) ceiling
    const n = 4096;
    const curve = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const x = (i * 2) / (n - 1) - 1;
      curve[i] = ceiling * Math.tanh(x / ceiling);
    }
    return curve;
  }

  function computeCrossfadeGains(x, curve) {
    // x in [0..1], 0 = full A, 1 = full B
    x = clamp(x, 0, 1);
    if (curve === "linear") {
      return { a: 1 - x, b: x };
    }
    if (curve === "full-blend") {
      // Both stay 1.0 across center; gentle cosine roll-off past midpoint
      const a = x <= 0.5 ? 1.0 : Math.cos(((x - 0.5) / 0.5) * (Math.PI / 2));
      const b = x >= 0.5 ? 1.0 : Math.cos(((0.5 - x) / 0.5) * (Math.PI / 2));
      return { a, b };
    }
    // Equal-power default
    return {
      a: Math.cos(x * Math.PI * 0.5),
      b: Math.sin(x * Math.PI * 0.5),
    };
  }

  function encodeWav16(audioBuffer) {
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
    view.setUint16(20, 1, true); // PCM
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

  function triggerDownload(blob, filename) {
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  // ==================== DECK ENGINE ====================
  class DeckEngine {
    constructor(id, mixer) {
      this.id = id;
      this.mixer = mixer;
      this.accent = id === "A" ? "#2de2e6" : "#ff8a3d";
      this.accent2 = id === "A" ? "#ff3d8b" : "#ffd166";

      // Audio state
      this.buffer = null;
      this.peaks = null; // Float32Array of max abs amplitude per bin
      this.source = null;
      this.isPlaying = false;
      this.position = 0;
      this.startOffset = 0;
      this.startedAtCtxTime = 0;

      // Musical & metadata state
      this.variants = [];
      this.currentVariant = null;
      this.baseBpm = id === "A" ? 104.5 : 104.5;
      this.beatPhase = 0;
      this.cues = [];
      this.cuePoint = 0;
      this.playbackRate = 1.0;
      this.nudgeTotalMs = 0;
      this.entryDelay = 0;

      // Loop state
      this.loopActive = false;
      this.loopBars = 4;
      this.loopStart = 0;
      this.loopEnd = 0;

      // Channel strip params
      this.eqLow = 0;
      this.eqMid = 0;
      this.eqHigh = 0;
      this.killLow = false;
      this.killMid = false;
      this.killHigh = false;
      this.filterPos = 0; // -100..+100
      this.filterQ = 2.2;
      this.reverbSend = 0; // 0..1
      this.gainDb = 0;
      this.pan = 0;
      this.muted = false;
      this.solo = false;

      // Tap BPM buffer
      this.tapTimes = [];

      // Meter smoothing
      this.meterPeak = 0;
      this.meterHold = 0;
      this.meterHoldFrames = 0;

      // Nodes (initialized once AudioContext is created)
      this.nodes = null;

      // Waveform dragging
      this.isScrubbing = false;
    }

    initNodes(ctx, masterSum, reverbInput) {
      const eqLow = ctx.createBiquadFilter();
      eqLow.type = "lowshelf";
      eqLow.frequency.value = 250;

      const killLowHPF = ctx.createBiquadFilter();
      killLowHPF.type = "peaking";
      killLowHPF.gain.value = 0;

      const eqMid = ctx.createBiquadFilter();
      eqMid.type = "peaking";
      eqMid.frequency.value = 1100;
      eqMid.Q.value = 1.0;

      const eqHigh = ctx.createBiquadFilter();
      eqHigh.type = "highshelf";
      eqHigh.frequency.value = 4500;

      const killHighLPF = ctx.createBiquadFilter();
      killHighLPF.type = "peaking";
      killHighLPF.gain.value = 0;

      const djFilter = ctx.createBiquadFilter();
      djFilter.type = "peaking";
      djFilter.gain.value = 0;

      const trimGain = ctx.createGain();
      const panner = ctx.createStereoPanner();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.5;

      const revSendGain = ctx.createGain();
      revSendGain.gain.value = 0;

      const faderGain = ctx.createGain();

      // Wire chain
      eqLow.connect(killLowHPF);
      killLowHPF.connect(eqMid);
      eqMid.connect(eqHigh);
      eqHigh.connect(killHighLPF);
      killHighLPF.connect(djFilter);
      djFilter.connect(trimGain);
      trimGain.connect(panner);
      panner.connect(analyser);

      analyser.connect(faderGain);
      faderGain.connect(masterSum);

      // Post-fader reverb send (so crossfader/mute controls reverb send naturally,
      // or pre-fader? Post-trim/pre-fader lets reverb tail ring out smoothly on cut!)
      analyser.connect(revSendGain);
      revSendGain.connect(reverbInput);

      this.nodes = {
        input: eqLow,
        eqLow,
        killLowHPF,
        eqMid,
        eqHigh,
        killHighLPF,
        djFilter,
        trimGain,
        panner,
        analyser,
        analyserBuf: new Float32Array(analyser.fftSize),
        revSendGain,
        faderGain,
      };
      this.applyAllDSP(ctx.currentTime);
    }

    applyAllDSP(t) {
      if (!this.nodes) return;
      this.applyEq(t);
      this.applyFilter(t);
      this.applyOutput(t);
    }

    applyEq(t) {
      if (!this.nodes) return;
      const { eqLow, killLowHPF, eqMid, eqHigh, killHighLPF } = this.nodes;
      const now = t ?? this.mixer.ctx.currentTime;

      // Low 250 Hz + isolator kill
      if (this.killLow) {
        eqLow.gain.setTargetAtTime(-34, now, 0.01);
        killLowHPF.type = "highpass";
        killLowHPF.frequency.setTargetAtTime(250, now, 0.01);
        killLowHPF.Q.setTargetAtTime(0.85, now, 0.01);
      } else {
        eqLow.gain.setTargetAtTime(this.eqLow, now, 0.012);
        killLowHPF.type = "peaking";
        killLowHPF.gain.setTargetAtTime(0, now, 0.01);
      }

      // Mid 1.1 kHz + deep notch kill
      if (this.killMid) {
        eqMid.gain.setTargetAtTime(-36, now, 0.01);
        eqMid.Q.setTargetAtTime(0.65, now, 0.01);
      } else {
        eqMid.gain.setTargetAtTime(this.eqMid, now, 0.012);
        eqMid.Q.setTargetAtTime(1.0, now, 0.01);
      }

      // High 4.5 kHz + isolator kill
      if (this.killHigh) {
        eqHigh.gain.setTargetAtTime(-34, now, 0.01);
        killHighLPF.type = "lowpass";
        killHighLPF.frequency.setTargetAtTime(4500, now, 0.01);
        killHighLPF.Q.setTargetAtTime(0.85, now, 0.01);
      } else {
        eqHigh.gain.setTargetAtTime(this.eqHigh, now, 0.012);
        killHighLPF.type = "peaking";
        killHighLPF.gain.setTargetAtTime(0, now, 0.01);
      }
    }

    applyFilter(t) {
      if (!this.nodes) return;
      const { djFilter } = this.nodes;
      const now = t ?? this.mixer.ctx.currentTime;
      const pos = this.filterPos;

      if (Math.abs(pos) < 1) {
        djFilter.type = "peaking";
        djFilter.gain.setTargetAtTime(0, now, 0.015);
      } else if (pos < 0) {
        // LPF: -1 -> 18000 Hz, -100 -> 110 Hz (logarithmic DJ sweep)
        const amt = Math.abs(pos) / 100;
        const freq = 18000 * Math.pow(110 / 18000, amt);
        djFilter.type = "lowpass";
        djFilter.frequency.setTargetAtTime(freq, now, 0.015);
        djFilter.Q.setTargetAtTime(this.filterQ, now, 0.015);
      } else {
        // HPF: +1 -> 28 Hz, +100 -> 7800 Hz (logarithmic DJ sweep)
        const amt = pos / 100;
        const freq = 28 * Math.pow(7800 / 28, amt);
        djFilter.type = "highpass";
        djFilter.frequency.setTargetAtTime(freq, now, 0.015);
        djFilter.Q.setTargetAtTime(this.filterQ, now, 0.015);
      }
    }

    applyOutput(t) {
      if (!this.nodes) return;
      const now = t ?? this.mixer.ctx.currentTime;
      this.nodes.trimGain.gain.setTargetAtTime(dbToGain(this.gainDb), now, 0.012);
      this.nodes.panner.pan.setTargetAtTime(this.pan, now, 0.012);
      this.nodes.revSendGain.gain.setTargetAtTime(this.reverbSend * 0.85, now, 0.015);
      this.mixer.updateRoutingGains(now);
    }

    setBuffer(audioBuffer, meta = {}) {
      const wasPlaying = this.isPlaying;
      const prevPos = this.getCurrentPosition();
      const preservePos = Boolean(meta.preservePosition && this.buffer);

      if (wasPlaying) this.stopSourceOnly();

      this.buffer = audioBuffer;
      this.peaks = this.computePeaks(audioBuffer, 1400);

      if (meta.baseBpm) this.baseBpm = meta.baseBpm;
      if (meta.beatPhase !== undefined) this.beatPhase = meta.beatPhase;
      if (meta.cues) this.cues = meta.cues;

      if (preservePos) {
        this.position = clamp(prevPos, 0, audioBuffer.duration - 0.05);
        this.cuePoint = clamp(this.cuePoint, 0, audioBuffer.duration - 0.05);
      } else {
        const defCue = meta.defaultCueSec !== undefined ? meta.defaultCueSec : 0;
        this.cuePoint = clamp(defCue, 0, Math.max(0, audioBuffer.duration - 0.05));
        this.position = this.cuePoint;
        this.loopActive = false;
        this.nudgeTotalMs = 0;
      }

      if (meta.title) $(`${this.id}-title`).textContent = meta.title;
      if (meta.keyBadge) $(`${this.id}-key-badge`).textContent = meta.keyBadge;
      $(`${this.id}-base-bpm`).value = this.baseBpm.toFixed(1);
      if (meta.semitones !== undefined) {
        $(`${this.id}-keyshift-st`).value = Math.round(meta.semitones);
      }

      this.renderHotCues();
      this.updateReadouts();
      this.drawWaveform();

      if (wasPlaying && preservePos) {
        this.startAt(this.mixer.ctx.currentTime + 0.03, this.position);
      }
    }

    computePeaks(buf, bins) {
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

    getCurrentPosition() {
      if (!this.buffer) return 0;
      if (!this.isPlaying) return this.position;
      const elapsed = this.mixer.ctx.currentTime - this.startedAtCtxTime;
      if (elapsed < 0) return this.startOffset;
      let pos = this.startOffset + elapsed * this.playbackRate;
      if (this.loopActive && this.loopEnd > this.loopStart && pos >= this.loopStart) {
        const span = this.loopEnd - this.loopStart;
        pos = this.loopStart + (((pos - this.loopStart) % span) + span) % span;
      } else if (pos >= this.buffer.duration) {
        this.position = this.buffer.duration;
        this.isPlaying = false;
        this.updateTransportUI();
        this.mixer.updateGlobalPlayUI();
        return this.buffer.duration;
      }
      return pos;
    }

    stopSourceOnly() {
      if (this.source) {
        try {
          this.source.onended = null;
          this.source.stop();
          this.source.disconnect();
        } catch (_) {}
        this.source = null;
      }
    }

    startAt(whenCtxTime, offsetSec) {
      if (!this.buffer) return;
      this.mixer.pauseClipAudition();
      this.mixer.pauseAllSourceMixers();
      this.mixer.ensureAudioReady();
      this.stopSourceOnly();

      const ctx = this.mixer.ctx;
      const safeOffset = clamp(offsetSec, 0, Math.max(0, this.buffer.duration - 0.01));
      const src = ctx.createBufferSource();
      src.buffer = this.buffer;
      src.playbackRate.setValueAtTime(this.playbackRate, whenCtxTime);

      if (this.loopActive && this.loopEnd > this.loopStart) {
        src.loop = true;
        src.loopStart = this.loopStart;
        src.loopEnd = this.loopEnd;
      }

      src.connect(this.nodes.input);
      src.onended = () => {
        if (this.source === src && this.isPlaying && !this.loopActive) {
          this.isPlaying = false;
          this.position = this.buffer.duration;
          this.source = null;
          this.updateTransportUI();
          this.mixer.updateGlobalPlayUI();
        }
      };

      src.start(whenCtxTime, safeOffset);
      this.source = src;
      this.isPlaying = true;
      this.startOffset = safeOffset;
      this.startedAtCtxTime = whenCtxTime;
      this.position = safeOffset;
      this.updateTransportUI();
    }

    play(delaySec = 0) {
      if (!this.buffer) return;
      this.mixer.ensureAudioReady();
      let off = this.position;
      if (off >= this.buffer.duration - 0.05) off = this.cuePoint;
      this.startAt(this.mixer.ctx.currentTime + 0.03 + delaySec, off);
      this.mixer.updateGlobalPlayUI();
    }

    pause() {
      if (!this.isPlaying) return;
      this.position = this.getCurrentPosition();
      this.stopSourceOnly();
      this.isPlaying = false;
      this.updateTransportUI();
      this.mixer.updateGlobalPlayUI();
    }

    togglePlay() {
      if (this.isPlaying) this.pause();
      else this.play(0);
    }

    jumpToCue(stopAfter = true) {
      if (!this.buffer) return;
      const wasPlaying = this.isPlaying;
      this.position = this.cuePoint;
      this.nudgeTotalMs = 0;
      if (stopAfter) {
        this.stopSourceOnly();
        this.isPlaying = false;
        this.updateTransportUI();
        this.mixer.updateGlobalPlayUI();
      } else if (wasPlaying) {
        this.startAt(this.mixer.ctx.currentTime + 0.02, this.cuePoint);
      }
      this.updateReadouts();
      this.drawWaveform();
    }

    setCueHere() {
      if (!this.buffer) return;
      this.cuePoint = this.getCurrentPosition();
      this.updateReadouts();
      this.drawWaveform();
      showToast(`Deck ${this.id} Cue set to ${fmtTime(this.cuePoint)}`);
    }

    seek(sec) {
      if (!this.buffer) return;
      const clamped = clamp(sec, 0, Math.max(0, this.buffer.duration - 0.02));
      this.position = clamped;
      if (this.isPlaying) {
        this.startAt(this.mixer.ctx.currentTime + 0.015, clamped);
      }
      this.updateReadouts();
      this.drawWaveform();
    }

    nudge(ms) {
      if (!this.buffer) return;
      const delta = ms / 1000;
      const cur = this.getCurrentPosition();
      const next = clamp(cur + delta, 0, Math.max(0, this.buffer.duration - 0.02));
      this.nudgeTotalMs += ms;
      this.position = next;
      if (this.isPlaying) {
        this.startAt(this.mixer.ctx.currentTime + 0.008, next);
      }
      this.updateReadouts();
      this.drawWaveform();
    }

    setPlaybackRate(rate) {
      rate = clamp(rate, 0.70, 1.20);
      if (this.isPlaying && this.source) {
        const cur = this.getCurrentPosition();
        const now = this.mixer.ctx.currentTime;
        this.startOffset = cur;
        this.startedAtCtxTime = now;
        this.playbackRate = rate;
        this.source.playbackRate.setValueAtTime(rate, now);
      } else {
        this.playbackRate = rate;
      }
      $(`${this.id}-speed`).value = rate.toFixed(3);
      this.updateReadouts();
    }

    syncToMaster() {
      const target = this.mixer.masterBpm;
      if (!this.baseBpm || this.baseBpm <= 0) return;
      const mult = this.mixer.masterSpeed || 1.0;
      this.setPlaybackRate((target / this.baseBpm) * mult);
    }

    toggleLoop(forceState = null) {
      if (!this.buffer) return;
      const next = forceState !== null ? forceState : !this.loopActive;
      this.loopActive = next;
      if (next) {
        const cur = this.getCurrentPosition();
        const beatSec = 60 / this.baseBpm;
        // Snap loop start cleanly to nearest beat on this deck's beat grid
        const beatIdx = Math.round((cur - this.beatPhase) / beatSec);
        const snapped = Math.max(0, this.beatPhase + beatIdx * beatSec);
        const loopDur = this.loopBars * 4 * beatSec;
        this.loopStart = clamp(snapped, 0, Math.max(0, this.buffer.duration - beatSec));
        this.loopEnd = clamp(this.loopStart + loopDur, this.loopStart + beatSec, this.buffer.duration);
        if (this.source && this.isPlaying) {
          this.source.loop = true;
          this.source.loopStart = this.loopStart;
          this.source.loopEnd = this.loopEnd;
        }
      } else {
        if (this.source && this.isPlaying) {
          // Re-anchor current offset before disabling loop so playhead never jumps
          const cur = this.getCurrentPosition();
          this.startOffset = cur;
          this.startedAtCtxTime = this.mixer.ctx.currentTime;
          this.source.loop = false;
        }
      }
      this.updateLoopUI();
      this.drawWaveform();
    }

    setLoopBars(bars) {
      this.loopBars = bars;
      if (this.loopActive && this.buffer) {
        const beatSec = 60 / this.baseBpm;
        this.loopEnd = clamp(this.loopStart + bars * 4 * beatSec, this.loopStart + beatSec, this.buffer.duration);
        if (this.source && this.isPlaying) {
          this.source.loopEnd = this.loopEnd;
        }
      }
      this.updateLoopUI();
      this.drawWaveform();
    }

    handleTapBpm() {
      const now = performance.now();
      if (this.tapTimes.length && now - this.tapTimes[this.tapTimes.length - 1] > 2200) {
        this.tapTimes = [];
      }
      this.tapTimes.push(now);
      if (this.tapTimes.length > 8) this.tapTimes.shift();
      if (this.tapTimes.length >= 2) {
        let sum = 0;
        for (let i = 1; i < this.tapTimes.length; i++) sum += this.tapTimes[i] - this.tapTimes[i - 1];
        const avgMs = sum / (this.tapTimes.length - 1);
        const bpm = clamp(60000 / avgMs, 60, 180);
        this.baseBpm = Math.round(bpm * 10) / 10;
        $(`${this.id}-base-bpm`).value = this.baseBpm.toFixed(1);
        this.updateReadouts();
      }
    }

    renderHotCues() {
      const container = $(`${this.id}-hotcues`);
      container.innerHTML = "";
      for (const cue of this.cues) {
        const btn = document.createElement("button");
        btn.className = "hotcue-pill";
        btn.title = `Click: jump to ${fmtTime(cue.time)} | Shift+Click: set Yellow Cue here`;
        btn.innerHTML = `<span class="hotcue-dot" style="background:${cue.color}"></span>${cue.label}`;
        btn.addEventListener("click", (e) => {
          if (e.shiftKey) {
            this.cuePoint = cue.time;
            this.updateReadouts();
            this.drawWaveform();
            showToast(`Deck ${this.id} Cue -> ${cue.label} (${fmtTime(cue.time)})`);
          } else {
            this.seek(cue.time);
          }
        });
        container.appendChild(btn);
      }
    }

    updateTransportUI() {
      const btn = $(`${this.id}-play`);
      btn.classList.toggle("playing", this.isPlaying);
      btn.textContent = this.isPlaying ? "❚❚ Pause" : "▶ Play";
    }

    updateLoopUI() {
      const btn = $(`${this.id}-loop-toggle`);
      const badge = $(`${this.id}-loop-badge`);
      btn.classList.toggle("active", this.loopActive);
      badge.classList.toggle("hidden", !this.loopActive);
      badge.textContent = `LOOP ${this.loopBars} BARS`;
    }

    updateReadouts() {
      const effBpm = this.baseBpm * this.playbackRate;
      const semi = 12 * Math.log2(this.playbackRate);
      $(`${this.id}-eff-bpm`).textContent = `${effBpm.toFixed(2)} BPM · ${semi >= 0 ? "+" : ""}${semi.toFixed(2)}st`;
      $(`${this.id}-speed-val`).textContent = `${this.playbackRate.toFixed(3)}×`;
      $(`${this.id}-cue-readout`).textContent = `CUE ${fmtTime(this.cuePoint)}`;
      $(`${this.id}-nudge-val`).textContent = `${this.nudgeTotalMs >= 0 ? "+" : ""}${this.nudgeTotalMs}ms`;

      const barSec = (4 * 60) / (this.mixer.masterBpm || 104.5);
      const bars = this.entryDelay / barSec;
      $(`${this.id}-delay-val`).textContent = `${this.entryDelay.toFixed(2)}s · ${bars.toFixed(1)}b`;

      if (this.buffer) {
        const cur = this.getCurrentPosition();
        let prefix = "";
        if (this.isPlaying && this.mixer.ctx.currentTime < this.startedAtCtxTime) {
          const wait = this.startedAtCtxTime - this.mixer.ctx.currentTime;
          prefix = `[IN ${wait.toFixed(1)}s] `;
        }
        $(`${this.id}-time`).textContent = `${prefix}${fmtTime(cur)} / ${fmtTime(this.buffer.duration)}`;
      }
    }

    drawWaveform() {
      const canvas = $(`${this.id}-waveform`);
      const rect = canvas.getBoundingClientRect();
      if (rect.width < 10 || rect.height < 10) return;

      const dpr = window.devicePixelRatio || 1;
      const w = Math.floor(rect.width * dpr);
      const h = Math.floor(rect.height * dpr);
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }

      const g = canvas.getContext("2d");
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      const W = rect.width;
      const H = rect.height;
      const midY = H * 0.54;

      // Background
      g.fillStyle = "#070910";
      g.fillRect(0, 0, W, H);

      if (!this.buffer || !this.peaks) {
        g.fillStyle = "rgba(139,149,176,0.65)";
        g.font = "12px var(--sans)";
        g.textAlign = "center";
        g.fillText("Loading audio waveform…", W / 2, H / 2);
        return;
      }

      const dur = this.buffer.duration;

      // 1. Subtle 4-bar phrase grid lines
      const barSec = (4 * 60) / this.baseBpm;
      g.strokeStyle = "rgba(255,255,255,0.05)";
      g.lineWidth = 1;
      g.beginPath();
      for (let t = this.beatPhase; t < dur; t += barSec * 4) {
        const x = (t / dur) * W;
        g.moveTo(x, 0);
        g.lineTo(x, H);
      }
      g.stroke();

      // 2. Active loop highlight region
      if (this.loopActive && this.loopEnd > this.loopStart) {
        const lx1 = (this.loopStart / dur) * W;
        const lx2 = (this.loopEnd / dur) * W;
        g.fillStyle = "rgba(46, 213, 115, 0.17)";
        g.fillRect(lx1, 0, Math.max(2, lx2 - lx1), H);
        g.strokeStyle = "#2ed573";
        g.lineWidth = 1.5;
        g.beginPath();
        g.moveTo(lx1, 0); g.lineTo(lx1, H);
        g.moveTo(lx2, 0); g.lineTo(lx2, H);
        g.stroke();
      }

      // 3. Waveform bars (played vs unplayed tint)
      const curPos = this.getCurrentPosition();
      const playX = (curPos / dur) * W;
      const peaks = this.peaks;
      const bins = peaks.length;
      const ampScale = H * 0.4;

      const gradPlayed = g.createLinearGradient(0, 0, 0, H);
      gradPlayed.addColorStop(0, this.accent2);
      gradPlayed.addColorStop(0.5, this.accent);
      gradPlayed.addColorStop(1, this.accent2);

      const gradIdle = g.createLinearGradient(0, 0, 0, H);
      gradIdle.addColorStop(0, "rgba(148,163,184,0.32)");
      gradIdle.addColorStop(0.5, "rgba(148,163,184,0.58)");
      gradIdle.addColorStop(1, "rgba(148,163,184,0.32)");

      // Draw crisp vertical waveform columns
      const pxStep = Math.max(1, W / bins);
      for (let i = 0; i < bins; i++) {
        const x = (i / bins) * W;
        const barH = Math.max(1.5, peaks[i] * ampScale);
        g.fillStyle = x <= playX ? gradPlayed : gradIdle;
        g.fillRect(x, midY - barH, Math.max(1, pxStep * 0.9), barH * 2);
      }

      // Centerline
      g.fillStyle = "rgba(255,255,255,0.08)";
      g.fillRect(0, midY, W, 1);

      // 4. Section marker ticks at bottom
      for (const cue of this.cues) {
        const cx = (cue.time / dur) * W;
        g.fillStyle = cue.color;
        g.fillRect(cx - 1, H - 7, 2, 7);
      }

      // 5. Yellow Cue Marker
      const cueX = (this.cuePoint / dur) * W;
      g.strokeStyle = "#ffd166";
      g.lineWidth = 1.8;
      g.beginPath();
      g.moveTo(cueX, 0);
      g.lineTo(cueX, H);
      g.stroke();
      // Yellow triangle cap
      g.fillStyle = "#ffd166";
      g.beginPath();
      g.moveTo(cueX - 5, 0);
      g.lineTo(cueX + 5, 0);
      g.lineTo(cueX, 7);
      g.closePath();
      g.fill();

      // 6. Live Playhead
      g.strokeStyle = "#ffffff";
      g.lineWidth = 2;
      g.shadowColor = this.accent;
      g.shadowBlur = 8;
      g.beginPath();
      g.moveTo(playX, 0);
      g.lineTo(playX, H);
      g.stroke();
      g.shadowBlur = 0;
    }

    getCueLabelForTime(sec) {
      if (!Number.isFinite(sec)) return "0:00";
      let best = null;
      let bestDist = 0.45;
      for (const c of this.cues || []) {
        const dist = Math.abs(c.time - sec);
        if (dist < bestDist) {
          bestDist = dist;
          best = c;
        }
      }
      return best ? best.label : fmtTime(sec);
    }

    getStateSnapshot(startMode = "cue") {
      const refSec = startMode === "position" ? this.getCurrentPosition() : this.cuePoint;
      return {
        variantId: this.currentVariant?.id || null,
        cueSec: Math.round(refSec * 10000) / 10000,
        cueLabel: this.getCueLabelForTime(refSec),
        entryDelay: Math.round(this.entryDelay * 100) / 100,
        gainDb: this.gainDb,
        eqLow: this.eqLow,
        eqMid: this.eqMid,
        eqHigh: this.eqHigh,
        killLow: this.killLow,
        killMid: this.killMid,
        killHigh: this.killHigh,
        filterPos: this.filterPos,
        filterQ: this.filterQ,
        reverbSend: Math.round(this.reverbSend * 1000) / 1000,
        pan: this.pan,
      };
    }

    applyStateSnapshot(s) {
      if (!s) return;
      const dur = this.buffer ? this.buffer.duration : 9999;
      if (typeof s.cueSec === "number") {
        this.cuePoint = clamp(s.cueSec, 0, Math.max(0, dur - 0.05));
        this.position = this.cuePoint;
      }
      this.loopActive = false;
      this.nudgeTotalMs = 0;

      this.entryDelay = clamp(Number(s.entryDelay ?? 0), 0, 30);
      $(`${this.id}-delay`).value = this.entryDelay.toFixed(2);

      this.eqLow = Number(s.eqLow ?? 0);
      this.eqMid = Number(s.eqMid ?? 0);
      this.eqHigh = Number(s.eqHigh ?? 0);
      $(`${this.id}-eq-low`).value = this.eqLow;
      $(`${this.id}-eq-mid`).value = this.eqMid;
      $(`${this.id}-eq-high`).value = this.eqHigh;
      $(`${this.id}-eq-low-val`).textContent = this.eqLow.toFixed(1);
      $(`${this.id}-eq-mid-val`).textContent = this.eqMid.toFixed(1);
      $(`${this.id}-eq-high-val`).textContent = this.eqHigh.toFixed(1);

      this.killLow = Boolean(s.killLow);
      this.killMid = Boolean(s.killMid);
      this.killHigh = Boolean(s.killHigh);
      $(`${this.id}-kill-low`).classList.toggle("killed", this.killLow);
      $(`${this.id}-kill-mid`).classList.toggle("killed", this.killMid);
      $(`${this.id}-kill-high`).classList.toggle("killed", this.killHigh);

      this.filterPos = Number(s.filterPos ?? 0);
      this.filterQ = Number(s.filterQ ?? 2.2);
      $(`${this.id}-filter`).value = this.filterPos;
      $(`${this.id}-filter-q`).value = this.filterQ;
      $(`${this.id}-filter-q-val`).textContent = this.filterQ.toFixed(1);
      const flbl = $(`${this.id}-filter-val`);
      if (Math.abs(this.filterPos) < 1) flbl.textContent = "FLAT";
      else if (this.filterPos < 0) flbl.textContent = `LPF ${Math.abs(this.filterPos)}%`;
      else flbl.textContent = `HPF ${this.filterPos}%`;

      this.reverbSend = clamp(Number(s.reverbSend ?? 0), 0, 1);
      const revPct = Math.round(this.reverbSend * 100);
      $(`${this.id}-reverb`).value = revPct;
      $(`${this.id}-reverb-val`).textContent = `${revPct}%`;

      this.gainDb = Number(s.gainDb ?? 0);
      $(`${this.id}-gain`).value = this.gainDb;
      $(`${this.id}-gain-val`).textContent = this.gainDb.toFixed(1);

      this.pan = clamp(Number(s.pan ?? 0), -1, 1);
      $(`${this.id}-pan`).value = this.pan;
      const plbl = $(`${this.id}-pan-val`);
      if (Math.abs(this.pan) < 0.03) plbl.textContent = "C";
      else plbl.textContent = this.pan < 0 ? `L${Math.round(-this.pan * 100)}` : `R${Math.round(this.pan * 100)}`;

      this.muted = false;
      this.solo = false;
      $(`${this.id}-mute`).classList.remove("active");
      $(`${this.id}-solo`).classList.remove("active");

      this.applyAllDSP();
      this.updateLoopUI();
      this.updateReadouts();
      this.drawWaveform();
    }

    drawMeter() {
      const canvas = $(`${this.id}-meter`);
      const g = canvas.getContext("2d");
      const W = canvas.width;
      const H = canvas.height;
      g.fillStyle = "#070910";
      g.fillRect(0, 0, W, H);

      let peak = 0;
      if (this.nodes && this.isPlaying) {
        this.nodes.analyser.getFloatTimeDomainData(this.nodes.analyserBuf);
        const buf = this.nodes.analyserBuf;
        for (let i = 0; i < buf.length; i++) {
          const a = Math.abs(buf[i]);
          if (a > peak) peak = a;
        }
      }
      this.meterPeak = Math.max(peak, this.meterPeak * 0.84);
      if (this.meterPeak > this.meterHold) {
        this.meterHold = this.meterPeak;
        this.meterHoldFrames = 24;
      } else if (this.meterHoldFrames > 0) {
        this.meterHoldFrames--;
      } else {
        this.meterHold *= 0.92;
      }

      const norm = clamp((gainToDb(this.meterPeak) + 48) / 48, 0, 1);
      const holdNorm = clamp((gainToDb(this.meterHold) + 48) / 48, 0, 1);

      const grad = g.createLinearGradient(0, 0, W, 0);
      grad.addColorStop(0, "#22c55e");
      grad.addColorStop(0.72, "#eab308");
      grad.addColorStop(0.92, "#ff4757");
      grad.addColorStop(1, "#ff2e63");

      g.fillStyle = grad;
      g.fillRect(2, 2, (W - 4) * norm, H - 4);

      if (holdNorm > 0.02) {
        g.fillStyle = holdNorm > 0.95 ? "#ff4757" : "#ffffff";
        g.fillRect(2 + (W - 6) * holdNorm, 1, 2, H - 2);
      }
    }
  }

  // ==================== INLINE SOURCE CLIPS MINI-MIXER ====================
  class ClipSourceMiniMixer {
    constructor(clip, mixer) {
      this.clip = clip;
      this.mixer = mixer;
      this.isPlaying = false;
      this.position = 0;
      this.startOffset = 0;
      this.startedAtCtxTime = 0;
      this.loaded = false;
      this.loadingPromise = null;
      this.rootEl = null;
      this.ui = {};

      this.miniSum = null;
      this.miniDryGain = null;
      this.miniRevSend = null;
      this.miniConvolver = null;
      this.miniRevHpf = null;
      this.miniRevLpf = null;
      this.miniPostMix = null;
      this.miniComp = null;
      this.miniClip = null;

      // Initialize Slowed + Reverb & per-track settings from saved clip recipe (defaults to clean 1.0x / 0% / 0 dB)
      const ds = clip.deckState || {};
      this.initialRecipe = {
        speed: typeof ds.masterSpeed === "number" ? clamp(ds.masterSpeed, 0.72, 1.10) : 1.0,
        reverbMix: typeof ds.masterReverbMix === "number" ? clamp(ds.masterReverbMix, 0, 1) : 0.0,
        reverbDecay: typeof ds.masterReverbDecay === "number" ? clamp(ds.masterReverbDecay, 1.2, 5.5) : 3.2,
        reverbTone: typeof ds.masterReverbTone === "number" ? clamp(ds.masterReverbTone, 0, 1) : 0.45,
        tracks: {},
      };

      this.speed = this.initialRecipe.speed;
      this.reverbMix = this.initialRecipe.reverbMix;
      this.reverbDecay = this.initialRecipe.reverbDecay;
      this.reverbTone = this.initialRecipe.reverbTone;
      this.decayTimer = null;

      this.tracks = {};
      for (const id of ["A", "B"]) {
        if (!clip.sources?.[id]) continue;
        const ts = ds[id] || {};
        const initTrack = {
          gainDb: typeof ts.gainDb === "number" ? clamp(ts.gainDb, -18, 6) : 0,
          killLow: Boolean(ts.killLow),
          offsetMs: typeof ts.entryDelay === "number" ? clamp(Math.round(ts.entryDelay * 1000), -2000, 2000) : 0,
        };
        this.initialRecipe.tracks[id] = initTrack;
        this.tracks[id] = {
          id,
          meta: clip.sources[id],
          accent: id === "A" ? "#2de2e6" : "#ff8a3d",
          accent2: id === "A" ? "#ff3d8b" : "#ffd166",
          buffer: null,
          peaks: null,
          gainDb: initTrack.gainDb,
          muted: false,
          solo: false,
          killLow: initTrack.killLow,
          offsetMs: initTrack.offsetMs,
          source: null,
          nodes: null,
          isScrubbing: false,
          ui: {},
        };
      }
    }

    getTrackIds() {
      return Object.keys(this.tracks);
    }

    getSourceMarkers() {
      return Array.isArray(this.clip.sourceMarkers) && this.clip.sourceMarkers.length > 0
        ? this.clip.sourceMarkers
        : Array.isArray(this.clip.markers)
          ? this.clip.markers
          : [];
    }

    getTotalDuration() {
      let maxDur = 0;
      for (const id of this.getTrackIds()) {
        const tr = this.tracks[id];
        const d = tr.buffer ? tr.buffer.duration : Number(tr.meta.durationSec) || 0;
        maxDur = Math.max(maxDur, d + Math.max(0, tr.offsetMs / 1000));
      }
      if (maxDur <= 0) maxDur = Number(this.clip.durationSec) || 1;
      return Math.max(1, maxDur);
    }

    computePeaks(buf, bins = 900) {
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

    async loadBuffers() {
      if (this.loaded) return;
      if (this.loadingPromise) return this.loadingPromise;

      this.mixer.ensureAudioReady();
      this.loadingPromise = (async () => {
        await Promise.all(
          this.getTrackIds().map(async (id) => {
            const tr = this.tracks[id];
            const url = tr.meta.url;
            if (!url) return;
            const cached = this.mixer.sourceBufferCache.get(url);
            if (cached) {
              tr.buffer = cached.buffer;
              tr.peaks = cached.peaks;
              return;
            }
            const resp = await fetch(url);
            if (!resp.ok) throw new Error(`Failed to fetch source ${id}`);
            const arr = await resp.arrayBuffer();
            const audioBuffer = await this.mixer.ctx.decodeAudioData(arr);
            const peaks = this.computePeaks(audioBuffer, 900);
            this.mixer.sourceBufferCache.set(url, { buffer: audioBuffer, peaks });
            tr.buffer = audioBuffer;
            tr.peaks = peaks;
          })
        );
        this.loaded = true;
        this.updateReadouts();
        this.drawWaveforms();
      })();

      try {
        await this.loadingPromise;
      } finally {
        this.loadingPromise = null;
      }
    }

    ensureAudioNodes() {
      this.mixer.ensureAudioReady();
      const ctx = this.mixer.ctx;
      if (!this.miniSum) {
        this.miniSum = ctx.createGain();
        this.miniDryGain = ctx.createGain();
        this.miniRevSend = ctx.createGain();
        this.miniRevSend.gain.value = 0;

        this.miniConvolver = ctx.createConvolver();
        this.miniConvolver.buffer = createReverbImpulse(ctx, this.reverbDecay, 2.6, this.reverbTone);

        this.miniRevHpf = ctx.createBiquadFilter();
        this.miniRevHpf.type = "highpass";
        this.miniRevHpf.frequency.value = 180;
        this.miniRevHpf.Q.value = 0.7;

        this.miniRevLpf = ctx.createBiquadFilter();
        this.miniRevLpf.type = "lowpass";
        this.miniRevLpf.frequency.value = reverbToneFreq(this.reverbTone);
        this.miniRevLpf.Q.value = 0.7;

        this.miniPostMix = ctx.createGain();

        this.miniComp = ctx.createDynamicsCompressor();
        this.miniComp.threshold.value = -3.0;
        this.miniComp.knee.value = 6.0;
        this.miniComp.ratio.value = 12.0;
        this.miniComp.attack.value = 0.002;
        this.miniComp.release.value = 0.08;

        this.miniClip = ctx.createWaveShaper();
        this.miniClip.curve = createSoftClipCurve(0.891);
        this.miniClip.oversample = "2x";

        this.miniSum.connect(this.miniDryGain);
        this.miniDryGain.connect(this.miniPostMix);

        this.miniSum.connect(this.miniRevSend);
        this.miniRevSend.connect(this.miniConvolver);
        this.miniConvolver.connect(this.miniRevHpf);
        this.miniRevHpf.connect(this.miniRevLpf);
        this.miniRevLpf.connect(this.miniPostMix);

        this.miniPostMix.connect(this.miniComp);
        this.miniComp.connect(this.miniClip);
        this.miniClip.connect(ctx.destination);
      }

      for (const id of this.getTrackIds()) {
        const tr = this.tracks[id];
        if (!tr.nodes) {
          const lowShelf = ctx.createBiquadFilter();
          lowShelf.type = "lowshelf";
          lowShelf.frequency.value = 250;

          const lowKillHPF = ctx.createBiquadFilter();
          lowKillHPF.type = "peaking";
          lowKillHPF.gain.value = 0;

          const gain = ctx.createGain();
          lowShelf.connect(lowKillHPF);
          lowKillHPF.connect(gain);
          gain.connect(this.miniSum);
          tr.nodes = { lowShelf, lowKillHPF, gain };
        }
      }
      this.applyDSP();
    }

    applyDSP() {
      const anySolo = this.getTrackIds().some((id) => this.tracks[id].solo);
      const eqPower = Math.cos(Math.PI / 4);
      const now = this.mixer.ctx ? this.mixer.ctx.currentTime : 0;

      for (const id of this.getTrackIds()) {
        const tr = this.tracks[id];
        const audible = !tr.muted && (!anySolo || tr.solo);
        if (tr.ui.lane) {
          tr.ui.lane.classList.toggle("muted", !audible);
        }
        if (!tr.nodes || !this.mixer.ctx) continue;

        const targetGain = audible ? dbToGain(tr.gainDb) * eqPower : 0;
        tr.nodes.gain.gain.setTargetAtTime(targetGain, now, 0.01);

        if (tr.killLow) {
          tr.nodes.lowShelf.gain.setTargetAtTime(-34, now, 0.01);
          tr.nodes.lowKillHPF.type = "highpass";
          tr.nodes.lowKillHPF.frequency.setTargetAtTime(250, now, 0.01);
          tr.nodes.lowKillHPF.Q.setTargetAtTime(0.85, now, 0.01);
        } else {
          tr.nodes.lowShelf.gain.setTargetAtTime(0, now, 0.01);
          tr.nodes.lowKillHPF.type = "peaking";
          tr.nodes.lowKillHPF.gain.setTargetAtTime(0, now, 0.01);
        }
      }

      if (this.miniDryGain && this.miniRevSend && this.mixer.ctx) {
        const wet = clamp(this.reverbMix, 0, 1);
        const dry = Math.cos(wet * 0.4 * Math.PI * 0.5);
        this.miniDryGain.gain.setTargetAtTime(dry, now, 0.015);
        this.miniRevSend.gain.setTargetAtTime(wet * 1.15, now, 0.015);
        if (this.miniRevLpf) {
          this.miniRevLpf.frequency.setTargetAtTime(reverbToneFreq(this.reverbTone), now, 0.02);
        }
      }
    }

    setSpeed(rate) {
      rate = clamp(rate, 0.72, 1.10);
      if (this.isPlaying && this.mixer.ctx) {
        const now = this.mixer.ctx.currentTime;
        const cur = this.getCurrentPosition();
        const hasPendingStart = this.getTrackIds().some((id) => {
          const tr = this.tracks[id];
          return tr.buffer && cur < tr.offsetMs / 1000;
        });
        this.speed = rate;
        if (hasPendingStart) {
          this.startFrom(cur);
        } else {
          this.startOffset = cur;
          this.startedAtCtxTime = now;
          for (const id of this.getTrackIds()) {
            const tr = this.tracks[id];
            if (tr.source) tr.source.playbackRate.setValueAtTime(rate, now);
          }
        }
      } else {
        this.speed = rate;
      }
      this.syncSlowedUI();
      this.updateReadouts();
    }

    setReverbMix(mix) {
      this.reverbMix = clamp(mix, 0, 1);
      this.applyDSP();
      this.syncSlowedUI();
    }

    setReverbDecay(sec) {
      this.reverbDecay = clamp(sec, 1.2, 5.5);
      this.syncSlowedUI();
      if (this.miniConvolver && this.mixer.ctx) {
        clearTimeout(this.decayTimer);
        this.decayTimer = setTimeout(() => {
          if (this.miniConvolver && this.mixer.ctx) {
            this.miniConvolver.buffer = createReverbImpulse(this.mixer.ctx, this.reverbDecay, 2.6, this.reverbTone);
          }
        }, 120);
      }
    }

    applySlowedPreset(speed, revPct, decaySec) {
      this.setSpeed(speed);
      this.setReverbMix(revPct / 100);
      this.setReverbDecay(decaySec);
    }

    syncSlowedUI() {
      if (this.ui.speedSlider) this.ui.speedSlider.value = this.speed.toFixed(3);
      if (this.ui.revSlider) this.ui.revSlider.value = Math.round(this.reverbMix * 100);
      if (this.ui.decaySlider) this.ui.decaySlider.value = this.reverbDecay.toFixed(1);
      if (this.ui.revVal) this.ui.revVal.textContent = `${Math.round(this.reverbMix * 100)}%`;
      if (this.ui.decayVal) this.ui.decayVal.textContent = `${this.reverbDecay.toFixed(1)}s`;
      if (this.ui.speedReadout) {
        const baseBpm = this.clip.deckState?.masterBpm || 104.5;
        const effBpm = baseBpm * this.speed;
        const semi = 12 * Math.log2(this.speed);
        this.ui.speedReadout.textContent = `${this.speed.toFixed(2)}× · ${effBpm.toFixed(1)} BPM (${semi >= 0 ? "+" : ""}${semi.toFixed(1)}st)`;
      }
      if (this.ui.presetBtns) {
        for (const btn of this.ui.presetBtns) {
          const ps = parseFloat(btn.dataset.speed);
          const pr = parseFloat(btn.dataset.rev);
          const match = Math.abs(this.speed - ps) < 0.008 && Math.abs(Math.round(this.reverbMix * 100) - pr) <= 2;
          btn.classList.toggle("active", match);
        }
      }
    }

    stopSourcesOnly() {
      for (const id of this.getTrackIds()) {
        const tr = this.tracks[id];
        if (tr.source) {
          try {
            tr.source.onended = null;
            tr.source.stop();
            tr.source.disconnect();
          } catch (_) {}
          tr.source = null;
        }
      }
    }

    getCurrentPosition() {
      const total = this.getTotalDuration();
      if (!this.isPlaying || !this.mixer.ctx) return clamp(this.position, 0, total);
      const elapsed = this.mixer.ctx.currentTime - this.startedAtCtxTime;
      const pos = elapsed < 0 ? this.startOffset : this.startOffset + elapsed * this.speed;
      if (pos >= total) {
        this.stopSourcesOnly();
        this.isPlaying = false;
        this.position = 0;
        this.updateTransportUI();
        return 0;
      }
      return clamp(pos, 0, total);
    }

    async startFrom(posSec) {
      this.mixer.decks.A.pause();
      this.mixer.decks.B.pause();
      this.mixer.pauseClipAudition();
      this.mixer.pauseAllSourceMixers(this.clip.id);

      await this.loadBuffers();
      this.ensureAudioNodes();
      this.stopSourcesOnly();

      const ctx = this.mixer.ctx;
      const total = this.getTotalDuration();
      let startPos = clamp(posSec, 0, total);
      if (startPos >= total - 0.05) startPos = 0;

      const t0 = ctx.currentTime + 0.04;
      for (const id of this.getTrackIds()) {
        const tr = this.tracks[id];
        if (!tr.buffer) continue;
        const offsetSec = tr.offsetMs / 1000;
        const srcPos = startPos - offsetSec;
        if (srcPos >= tr.buffer.duration - 0.01) continue;

        const src = ctx.createBufferSource();
        src.buffer = tr.buffer;
        src.playbackRate.setValueAtTime(this.speed, t0);
        src.connect(tr.nodes.lowShelf);
        if (srcPos >= 0) {
          src.start(t0, srcPos);
        } else {
          src.start(t0 + (-srcPos) / this.speed, 0);
        }
        tr.source = src;
      }

      this.isPlaying = true;
      this.startOffset = startPos;
      this.startedAtCtxTime = t0;
      this.position = startPos;
      this.updateTransportUI();
      this.updateReadouts();
      this.drawWaveforms();
    }

    pause() {
      if (!this.isPlaying) return;
      this.position = this.getCurrentPosition();
      this.stopSourcesOnly();
      this.isPlaying = false;
      this.updateTransportUI();
      this.updateReadouts();
      this.drawWaveforms();
    }

    togglePlay() {
      if (this.isPlaying) this.pause();
      else this.startFrom(this.position);
    }

    seek(sec, autoPlay = false) {
      const total = this.getTotalDuration();
      const target = clamp(sec, 0, Math.max(0, total - 0.02));
      this.position = target;
      if (this.isPlaying || autoPlay) {
        this.startFrom(target);
      } else {
        this.updateReadouts();
        this.drawWaveforms();
      }
    }

    nudgeTrack(id, deltaMs) {
      const tr = this.tracks[id];
      if (!tr) return;
      tr.offsetMs = clamp(tr.offsetMs + deltaMs, -2000, 2000);
      this.syncTrackUI(id);
      if (this.isPlaying) {
        const cur = this.getCurrentPosition();
        this.startFrom(cur);
      } else {
        this.drawWaveforms();
      }
    }

    resetTrackNudge(id) {
      const tr = this.tracks[id];
      if (!tr || tr.offsetMs === 0) return;
      tr.offsetMs = 0;
      this.syncTrackUI(id);
      if (this.isPlaying) this.startFrom(this.getCurrentPosition());
      else this.drawWaveforms();
    }

    resetTweaks() {
      for (const id of this.getTrackIds()) {
        const tr = this.tracks[id];
        const init = this.initialRecipe.tracks[id] || { gainDb: 0, killLow: false, offsetMs: 0 };
        tr.gainDb = init.gainDb;
        tr.muted = false;
        tr.solo = false;
        tr.killLow = init.killLow;
        tr.offsetMs = init.offsetMs;
        this.syncTrackUI(id);
      }
      this.speed = this.initialRecipe.speed;
      this.reverbMix = this.initialRecipe.reverbMix;
      this.reverbDecay = this.initialRecipe.reverbDecay;
      this.reverbTone = this.initialRecipe.reverbTone;
      this.syncSlowedUI();
      this.applyDSP();
      if (this.isPlaying) this.startFrom(this.getCurrentPosition());
      else {
        this.updateReadouts();
        this.drawWaveforms();
      }
      showToast("Reset source clip mini-mixer to clip recipe");
    }

    syncTrackUI(id) {
      const tr = this.tracks[id];
      if (!tr?.ui) return;
      if (tr.ui.gainSlider) tr.ui.gainSlider.value = tr.gainDb;
      if (tr.ui.gainVal) tr.ui.gainVal.textContent = `${tr.gainDb >= 0 ? "+" : ""}${tr.gainDb.toFixed(1)} dB`;
      if (tr.ui.muteBtn) tr.ui.muteBtn.classList.toggle("active", tr.muted);
      if (tr.ui.soloBtn) tr.ui.soloBtn.classList.toggle("active", tr.solo);
      if (tr.ui.lowBtn) tr.ui.lowBtn.classList.toggle("killed", tr.killLow);
      if (tr.ui.nudgeVal) tr.ui.nudgeVal.textContent = `${tr.offsetMs >= 0 ? "+" : ""}${tr.offsetMs}ms`;
    }

    updateTransportUI() {
      if (!this.ui.playBtn) return;
      this.ui.playBtn.classList.toggle("playing", this.isPlaying);
      this.ui.playBtn.textContent = this.isPlaying ? "❚❚ Pause Synced" : "▶ Play Synced";
    }

    updateReadouts() {
      if (!this.ui.timeEl) return;
      const cur = this.getCurrentPosition();
      const total = this.getTotalDuration();
      this.ui.timeEl.textContent = `${fmtTime(cur)} / ${fmtTime(total)}`;
    }

    drawWaveforms() {
      const total = this.getTotalDuration();
      const cur = this.getCurrentPosition();

      for (const id of this.getTrackIds()) {
        const tr = this.tracks[id];
        const canvas = tr.ui.canvas;
        if (!canvas) continue;
        const rect = canvas.getBoundingClientRect();
        if (rect.width < 10 || rect.height < 10) continue;

        const dpr = window.devicePixelRatio || 1;
        const w = Math.floor(rect.width * dpr);
        const h = Math.floor(rect.height * dpr);
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }

        const g = canvas.getContext("2d");
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        const W = rect.width;
        const H = rect.height;
        const midY = H * 0.5;

        g.fillStyle = "#06080f";
        g.fillRect(0, 0, W, H);

        if (!tr.buffer || !tr.peaks) {
          g.fillStyle = "rgba(139,149,176,0.65)";
          g.font = "11px var(--sans)";
          g.textAlign = "center";
          g.fillText("Loading trimmed slice waveform…", W / 2, H / 2 + 4);
          continue;
        }

        const offsetSec = tr.offsetMs / 1000;
        const sliceStartX = (offsetSec / total) * W;
        const sliceW = (tr.buffer.duration / total) * W;
        const sliceEndX = sliceStartX + sliceW;
        const playX = (cur / total) * W;

        // Shade trailing solo/empty zone when VHS ends naturally before Mai
        if (sliceEndX < W - 4) {
          g.fillStyle = "rgba(255,255,255,0.025)";
          g.fillRect(Math.max(0, sliceEndX), 0, W - Math.max(0, sliceEndX), H);
          g.strokeStyle = "rgba(45,226,230,0.35)";
          g.setLineDash([3, 3]);
          g.beginPath();
          g.moveTo(sliceEndX, 0);
          g.lineTo(sliceEndX, H);
          g.stroke();
          g.setLineDash([]);

          if (W - sliceEndX > 125) {
            g.fillStyle = "rgba(8,10,16,0.78)";
            g.fillRect(W - 134, 6, 128, 16);
            g.fillStyle = "rgba(148,163,184,0.85)";
            g.font = "10px var(--mono)";
            g.textAlign = "right";
            g.fillText("VHS ended · Mai solo →", W - 10, 17);
          }
        }

        // Waveform columns scaled strictly to the shared timeline
        const peaks = tr.peaks;
        const bins = peaks.length;
        const ampScale = H * 0.43;

        const gradPlayed = g.createLinearGradient(0, 0, 0, H);
        gradPlayed.addColorStop(0, tr.accent2);
        gradPlayed.addColorStop(0.5, tr.accent);
        gradPlayed.addColorStop(1, tr.accent2);

        const gradIdle = g.createLinearGradient(0, 0, 0, H);
        gradIdle.addColorStop(0, "rgba(148,163,184,0.28)");
        gradIdle.addColorStop(0.5, "rgba(148,163,184,0.54)");
        gradIdle.addColorStop(1, "rgba(148,163,184,0.28)");

        const colW = Math.max(1, sliceW / bins);
        for (let i = 0; i < bins; i++) {
          const x = sliceStartX + (i / bins) * sliceW;
          if (x + colW < 0 || x > W) continue;
          const barH = Math.max(1, peaks[i] * ampScale);
          g.fillStyle = x <= playX ? gradPlayed : gradIdle;
          g.fillRect(x, midY - barH, Math.max(1, colW * 0.9), barH * 2);
        }

        // Centerline
        g.fillStyle = "rgba(255,255,255,0.07)";
        g.fillRect(0, midY, W, 1);

        // Shared milestone markers across both lanes (always in dry source-time coordinates)
        for (const mk of this.getSourceMarkers()) {
          if (typeof mk.time !== "number" || mk.time <= 0.05 || mk.time >= total) continue;
          const mx = (mk.time / total) * W;
          g.fillStyle = mk.color || "#ffd166";
          g.globalAlpha = 0.7;
          g.fillRect(mx - 0.75, 0, 1.5, H);
          g.globalAlpha = 1;
        }

        // Synchronized playhead
        g.strokeStyle = "#ffffff";
        g.lineWidth = 1.8;
        g.shadowColor = tr.accent;
        g.shadowBlur = 6;
        g.beginPath();
        g.moveTo(playX, 0);
        g.lineTo(playX, H);
        g.stroke();
        g.shadowBlur = 0;
      }
    }

    async loadSingleSliceToMainDeck(id) {
      const tr = this.tracks[id];
      if (!tr) return;
      await this.loadBuffers();
      this.pause();
      this.mixer.loadTrimmedSourceBuffer(id, tr.buffer, tr.meta);
      showToast(`Loaded trimmed ${tr.meta.shortLabel || `Source ${id}`} onto Deck ${id}`);
    }

    async loadBothSlicesToMainDecks() {
      await this.loadBuffers();
      this.pause();
      this.mixer.pauseClipAudition();
      this.mixer.decks.A.pause();
      this.mixer.decks.B.pause();

      const masterBpm = this.clip.deckState?.masterBpm || 104.5;
      this.mixer.setMasterBpm(masterBpm);

      for (const id of this.getTrackIds()) {
        const tr = this.tracks[id];
        this.mixer.loadTrimmedSourceBuffer(id, tr.buffer, tr.meta);
        // Transfer any live mini-mixer tweaks cleanly onto the main deck
        const d = this.mixer.decks[id];
        d.applyStateSnapshot({
          cueSec: tr.offsetMs < 0 ? Math.abs(tr.offsetMs) / 1000 : 0,
          entryDelay: tr.offsetMs > 0 ? tr.offsetMs / 1000 : 0,
          gainDb: tr.gainDb,
          killLow: tr.killLow,
          eqLow: 0,
          eqMid: 0,
          eqHigh: 0,
          killMid: false,
          killHigh: false,
          filterPos: 0,
          filterQ: 2.2,
          reverbSend: 0,
          pan: 0,
        });
        d.muted = tr.muted;
        d.solo = tr.solo;
        $(`${id}-mute`).classList.toggle("active", d.muted);
        $(`${id}-solo`).classList.toggle("active", d.solo);
      }

      this.mixer.xfadeCurve = "equal-power";
      $("xfade-curve").value = "equal-power";
      this.mixer.setCrossfader(0.5);
      this.mixer.setMasterSlowedReverb({
        speed: this.speed,
        reverbMix: this.reverbMix,
        reverbDecay: this.reverbDecay,
      });
      this.mixer.syncBoth();
      this.mixer.updateRoutingGains();
      showToast(`Loaded both trimmed clip slices into Decks A & B (waveforms zoomed to clip)!`, 4200);
    }

    async saveTweakedClip(btn) {
      btn.disabled = true;
      const origTxt = btn.textContent;
      btn.textContent = "Rendering…";
      try {
        await this.loadBuffers();
        const sr = 48000;
        const speed = clamp(this.speed, 0.72, 1.10);
        const wet = clamp(this.reverbMix, 0, 1);
        const revTailPad = wet > 0.01 ? Math.min(this.reverbDecay * 0.9, 4.5) : 0;
        const outDur = this.getTotalDuration() / speed + revTailPad;
        const anySolo = this.getTrackIds().some((id) => this.tracks[id].solo);
        const eqPower = Math.cos(Math.PI / 4);

        const offline = new OfflineAudioContext(2, Math.ceil(outDur * sr), sr);
        const sum = offline.createGain();
        const dryGain = offline.createGain();
        dryGain.gain.value = Math.cos(wet * 0.4 * Math.PI * 0.5);
        const postMix = offline.createGain();

        sum.connect(dryGain);
        dryGain.connect(postMix);

        if (wet > 0.005) {
          const revSend = offline.createGain();
          revSend.gain.value = wet * 1.15;
          const conv = offline.createConvolver();
          conv.buffer = createReverbImpulse(offline, this.reverbDecay, 2.6, this.reverbTone);
          const hpf = offline.createBiquadFilter();
          hpf.type = "highpass";
          hpf.frequency.value = 180;
          hpf.Q.value = 0.7;
          const lpf = offline.createBiquadFilter();
          lpf.type = "lowpass";
          lpf.frequency.value = reverbToneFreq(this.reverbTone);
          lpf.Q.value = 0.7;

          sum.connect(revSend);
          revSend.connect(conv);
          conv.connect(hpf);
          hpf.connect(lpf);
          lpf.connect(postMix);
        }

        const comp = offline.createDynamicsCompressor();
        comp.threshold.value = -3.0;
        comp.knee.value = 6.0;
        comp.ratio.value = 12.0;
        comp.attack.value = 0.002;
        comp.release.value = 0.08;
        const clipShaper = offline.createWaveShaper();
        clipShaper.curve = createSoftClipCurve(0.891);
        clipShaper.oversample = "2x";

        postMix.connect(comp);
        comp.connect(clipShaper);
        clipShaper.connect(offline.destination);

        const tweakNotes = [];
        if (Math.abs(speed - 1.0) >= 0.005) {
          tweakNotes.push(`${speed.toFixed(2)}× ${speed < 1 ? "Slowed" : "Sped"}`);
        }
        if (wet >= 0.01) {
          tweakNotes.push(`${Math.round(wet * 100)}% Reverb`);
        }

        for (const id of this.getTrackIds()) {
          const tr = this.tracks[id];
          const audible = !tr.muted && (!anySolo || tr.solo);
          if (!tr.buffer || !audible) {
            tweakNotes.push(`${id} muted`);
            continue;
          }
          if (Math.abs(tr.gainDb) >= 0.1) tweakNotes.push(`${id} ${tr.gainDb >= 0 ? "+" : ""}${tr.gainDb.toFixed(1)}dB`);
          if (tr.killLow) tweakNotes.push(`${id} Low-Kill`);
          if (tr.offsetMs !== 0) tweakNotes.push(`${id} ${tr.offsetMs >= 0 ? "+" : ""}${tr.offsetMs}ms`);

          const src = offline.createBufferSource();
          src.buffer = tr.buffer;
          src.playbackRate.value = speed;

          const lowShelf = offline.createBiquadFilter();
          lowShelf.type = "lowshelf";
          lowShelf.frequency.value = 250;
          lowShelf.gain.value = tr.killLow ? -34 : 0;

          const lowKillHPF = offline.createBiquadFilter();
          if (tr.killLow) {
            lowKillHPF.type = "highpass";
            lowKillHPF.frequency.value = 250;
            lowKillHPF.Q.value = 0.85;
          } else {
            lowKillHPF.type = "peaking";
            lowKillHPF.gain.value = 0;
          }

          const gNode = offline.createGain();
          gNode.gain.value = dbToGain(tr.gainDb) * eqPower;

          src.connect(lowShelf);
          lowShelf.connect(lowKillHPF);
          lowKillHPF.connect(gNode);
          gNode.connect(sum);

          const offsetSec = tr.offsetMs / 1000;
          if (offsetSec >= 0) src.start(offsetSec / speed, 0);
          else if (-offsetSec < tr.buffer.duration - 0.05) src.start(0, -offsetSec);
        }

        const rendered = await offline.startRendering();
        const wavBlob = encodeWav16(rendered);

        const tweakSummary = tweakNotes.length ? tweakNotes.join(" · ") : "Custom source balance";
        const newTitle = `${this.clip.title} (${tweakNotes.length ? tweakNotes.slice(0, 2).join(" + ") : "Tweaked"})`;

        const scaledMarkers = (this.clip.markers || []).map((mk) => ({
          ...mk,
          time: Math.round((mk.time / speed) * 100) / 100,
        }));

        const baseDs = this.clip.deckState || {};
        const deckState = {
          masterBpm: baseDs.masterBpm || 104.5,
          masterSpeed: Math.round(speed * 1000) / 1000,
          masterReverbMix: Math.round(wet * 1000) / 1000,
          masterReverbDecay: Math.round(this.reverbDecay * 10) / 10,
          masterReverbTone: this.reverbTone,
          crossfader: 0.5,
          xfadeCurve: "equal-power",
          A: {
            ...(baseDs.A || {}),
            gainDb: this.tracks.A?.gainDb ?? 0,
            killLow: this.tracks.A?.killLow ?? false,
            entryDelay: Math.max(0, (this.tracks.A?.offsetMs ?? 0) / 1000),
          },
          B: {
            ...(baseDs.B || {}),
            gainDb: this.tracks.B?.gainDb ?? 0,
            killLow: this.tracks.B?.killLow ?? false,
            entryDelay: Math.max(0, (this.tracks.B?.offsetMs ?? 0) / 1000),
          },
        };

        btn.textContent = "Saving WAV/MP3…";
        const createResp = await fetch("/api/clips", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title: newTitle.slice(0, 120),
            subtitle: `Tweaked from source clips: ${tweakSummary}`,
            tags: [...(this.clip.tags || []).slice(0, 1), ...tweakNotes.slice(0, 4)],
            markers: scaledMarkers,
            deckState,
          }),
        });
        if (!createResp.ok) throw new Error("Failed to create tweaked clip");
        const { clip: created } = await createResp.json();

        const upResp = await fetch(`/api/clips/${created.id}/audio`, {
          method: "POST",
          headers: { "Content-Type": "audio/wav" },
          body: wavBlob,
        });
        if (!upResp.ok) throw new Error("Failed to upload tweaked WAV");

        await this.mixer.loadClips();
        showToast(`Saved tweaked clip "${created.title}" (WAV + MP3)!`, 4200);
      } catch (err) {
        console.error(err);
        showToast(`Save tweaked clip failed: ${err.message}`, 5000);
      } finally {
        btn.disabled = false;
        btn.textContent = origTxt;
      }
    }

    renderElement() {
      const wrap = document.createElement("div");
      wrap.className = "source-mixer";
      wrap.dataset.sourceMixer = this.clip.id;
      this.rootEl = wrap;

      // Top bar
      const bar = document.createElement("div");
      bar.className = "source-mixer-bar";

      const titleBox = document.createElement("div");
      titleBox.className = "source-mixer-title";

      const pill = document.createElement("span");
      pill.className = "source-mixer-pill";
      pill.textContent = "SOURCE CLIPS · LIVE TWEAK MIXER";
      titleBox.appendChild(pill);

      const hint = document.createElement("span");
      hint.className = "source-mixer-hint";
      const hasPresetRecipe =
        Math.abs(this.initialRecipe.speed - 1.0) >= 0.005 || this.initialRecipe.reverbMix >= 0.01;
      hint.textContent = hasPresetRecipe
        ? `Dry trimmed G♭ maj slices · pre-dialed to ${this.initialRecipe.speed.toFixed(2)}× & ${Math.round(this.initialRecipe.reverbMix * 100)}% reverb (freely tweakable)`
        : "Exact trimmed G♭ maj · 104.5 BPM slices used in this clip";
      titleBox.appendChild(hint);
      bar.appendChild(titleBox);

      const ctrl = document.createElement("div");
      ctrl.className = "source-mixer-controls";

      const playBtn = document.createElement("button");
      playBtn.type = "button";
      playBtn.className = "btn btn-mini btn-primary btn-play-sync";
      playBtn.textContent = "▶ Play Synced";
      playBtn.addEventListener("click", () => this.togglePlay());
      this.ui.playBtn = playBtn;
      ctrl.appendChild(playBtn);

      const rewindBtn = document.createElement("button");
      rewindBtn.type = "button";
      rewindBtn.className = "btn btn-mini btn-ghost";
      rewindBtn.title = "Return source playhead to 0:00";
      rewindBtn.textContent = "⏮ 0:00";
      rewindBtn.addEventListener("click", () => {
        this.pause();
        this.position = 0;
        this.updateReadouts();
        this.drawWaveforms();
      });
      ctrl.appendChild(rewindBtn);

      const timeEl = document.createElement("span");
      timeEl.className = "source-mixer-time";
      timeEl.textContent = `0:00.00 / ${fmtTime(this.getTotalDuration())}`;
      this.ui.timeEl = timeEl;
      ctrl.appendChild(timeEl);

      const resetBtn = document.createElement("button");
      resetBtn.type = "button";
      resetBtn.className = "btn btn-xs btn-ghost";
      resetBtn.title = "Reset Gain, Mute/Solo, Low-Kill & Nudge";
      resetBtn.textContent = "↺ Reset";
      resetBtn.addEventListener("click", () => this.resetTweaks());
      ctrl.appendChild(resetBtn);

      const loadBothBtn = document.createElement("button");
      loadBothBtn.type = "button";
      loadBothBtn.className = "btn btn-xs btn-accent";
      loadBothBtn.title = "Load BOTH trimmed clip slices onto main Deck A & Deck B (zooms waveforms to just this clip)";
      loadBothBtn.textContent = "🎛 Load Trimmed Slices into Decks";
      loadBothBtn.addEventListener("click", () => this.loadBothSlicesToMainDecks());
      ctrl.appendChild(loadBothBtn);

      const saveBtn = document.createElement("button");
      saveBtn.type = "button";
      saveBtn.className = "btn btn-xs btn-export";
      saveBtn.title = "Render your Gain / Low-Kill / Nudge tweaks as a new saved WAV + MP3 clip";
      saveBtn.textContent = "💾 Save Tweaked Clip";
      saveBtn.addEventListener("click", () => this.saveTweakedClip(saveBtn));
      ctrl.appendChild(saveBtn);

      bar.appendChild(ctrl);
      wrap.appendChild(bar);

      // Slowed + Reverb FX Strip for Short Clip
      const fxBar = document.createElement("div");
      fxBar.className = "source-slowed-bar";

      const fxHead = document.createElement("div");
      fxHead.className = "source-slowed-head";

      const fxBadge = document.createElement("span");
      fxBadge.className = "source-slowed-badge";
      fxBadge.textContent = "SLOWED + REVERB";
      fxHead.appendChild(fxBadge);

      const fxPresets = document.createElement("div");
      fxPresets.className = "source-slowed-presets";
      this.ui.presetBtns = [];
      const presetDefs = [
        { label: "Normal", speed: 1.0, rev: 0, decay: 3.2 },
        { label: "Dreamy", speed: 0.9, rev: 34, decay: 3.4 },
        { label: "Slowed", speed: 0.85, rev: 48, decay: 3.8 },
        { label: "Deep", speed: 0.8, rev: 64, decay: 4.4 },
      ];
      for (const p of presetDefs) {
        const pb = document.createElement("button");
        pb.type = "button";
        pb.className = `btn btn-xs slowed-preset-btn${p.speed === 1.0 ? " active" : ""}`;
        pb.dataset.speed = String(p.speed);
        pb.dataset.rev = String(p.rev);
        pb.textContent = p.label;
        pb.title = `${p.speed.toFixed(2)}× speed · ${p.rev}% reverb · ${p.decay}s decay`;
        pb.addEventListener("click", () => this.applySlowedPreset(p.speed, p.rev, p.decay));
        this.ui.presetBtns.push(pb);
        fxPresets.appendChild(pb);
      }
      fxHead.appendChild(fxPresets);
      fxBar.appendChild(fxHead);

      const fxSliders = document.createElement("div");
      fxSliders.className = "source-slowed-sliders";

      const spGrp = document.createElement("div");
      spGrp.className = "source-fx-group";
      const spLbl = document.createElement("span");
      spLbl.className = "s-lbl";
      spLbl.style.minWidth = "34px";
      spLbl.textContent = "Speed";
      const spSl = document.createElement("input");
      spSl.type = "range";
      spSl.min = "0.72";
      spSl.max = "1.10";
      spSl.step = "0.005";
      spSl.value = "1.000";
      spSl.title = "Tape-style speed & pitch (double-click to reset to 1.00×)";
      const spOut = document.createElement("span");
      spOut.className = "source-fx-readout";
      spOut.textContent = "1.00× · 104.5 BPM (+0.0st)";
      spSl.addEventListener("input", (e) => this.setSpeed(parseFloat(e.target.value)));
      spSl.addEventListener("dblclick", () => this.setSpeed(1.0));
      this.ui.speedSlider = spSl;
      this.ui.speedReadout = spOut;
      spGrp.appendChild(spLbl);
      spGrp.appendChild(spSl);
      spGrp.appendChild(spOut);
      fxSliders.appendChild(spGrp);

      const rvGrp = document.createElement("div");
      rvGrp.className = "source-fx-group";
      const rvLbl = document.createElement("span");
      rvLbl.className = "s-lbl";
      rvLbl.style.minWidth = "38px";
      rvLbl.textContent = "Reverb";
      const rvSl = document.createElement("input");
      rvSl.type = "range";
      rvSl.min = "0";
      rvSl.max = "100";
      rvSl.step = "1";
      rvSl.value = "0";
      rvSl.title = "Warm hall reverb mix (double-click to reset to 0%)";
      const rvVal = document.createElement("span");
      rvVal.className = "s-val";
      rvVal.style.minWidth = "28px";
      rvVal.textContent = "0%";
      rvSl.addEventListener("input", (e) => this.setReverbMix(parseFloat(e.target.value) / 100));
      rvSl.addEventListener("dblclick", () => this.setReverbMix(0));
      this.ui.revSlider = rvSl;
      this.ui.revVal = rvVal;
      rvGrp.appendChild(rvLbl);
      rvGrp.appendChild(rvSl);
      rvGrp.appendChild(rvVal);
      fxSliders.appendChild(rvGrp);

      const dcGrp = document.createElement("div");
      dcGrp.className = "source-fx-group";
      const dcLbl = document.createElement("span");
      dcLbl.className = "s-lbl";
      dcLbl.style.minWidth = "34px";
      dcLbl.textContent = "Decay";
      const dcSl = document.createElement("input");
      dcSl.type = "range";
      dcSl.min = "1.2";
      dcSl.max = "5.5";
      dcSl.step = "0.1";
      dcSl.value = "3.2";
      dcSl.title = "Hall reverb tail decay time in seconds";
      const dcVal = document.createElement("span");
      dcVal.className = "s-val";
      dcVal.style.minWidth = "28px";
      dcVal.textContent = "3.2s";
      dcSl.addEventListener("input", (e) => this.setReverbDecay(parseFloat(e.target.value)));
      dcSl.addEventListener("dblclick", () => this.setReverbDecay(3.2));
      this.ui.decaySlider = dcSl;
      this.ui.decayVal = dcVal;
      dcGrp.appendChild(dcLbl);
      dcGrp.appendChild(dcSl);
      dcGrp.appendChild(dcVal);
      fxSliders.appendChild(dcGrp);

      fxBar.appendChild(fxSliders);
      wrap.appendChild(fxBar);
      this.syncSlowedUI();

      // Quick Jump Milestone Strip for synced auditioning (in dry source-time coordinates)
      const srcMarkers = this.getSourceMarkers();
      if (srcMarkers.length > 0) {
        const jumps = document.createElement("div");
        jumps.className = "source-mixer-jumps";
        const jLbl = document.createElement("span");
        jLbl.className = "source-jump-lbl";
        jLbl.textContent = "SYNC JUMP:";
        jumps.appendChild(jLbl);
        for (const mk of srcMarkers) {
          const b = document.createElement("button");
          b.type = "button";
          b.className = "clip-marker-pill";
          b.title = `Jump synced source playback to ${mk.label} (${fmtMarkerTime(mk.time)})`;
          const dot = document.createElement("span");
          dot.className = "hotcue-dot";
          dot.style.background = mk.color || "#ffd166";
          b.appendChild(dot);
          const sp = document.createElement("span");
          sp.textContent = mk.label;
          b.appendChild(sp);
          const tm = document.createElement("span");
          tm.className = "clip-marker-time";
          tm.textContent = fmtMarkerTime(mk.time);
          b.appendChild(tm);
          b.addEventListener("click", () => this.seek(mk.time, true));
          jumps.appendChild(b);
        }
        wrap.appendChild(jumps);
      }

      // Stacked Proportional Source Track Lanes
      const lanes = document.createElement("div");
      lanes.className = "source-lanes";

      for (const id of this.getTrackIds()) {
        const tr = this.tracks[id];
        const lane = document.createElement("div");
        lane.className = `source-lane source-lane-${id.toLowerCase()}`;
        tr.ui.lane = lane;

        const top = document.createElement("div");
        top.className = "source-lane-top";

        const idBox = document.createElement("div");
        idBox.className = "source-lane-id";

        const dPill = document.createElement("span");
        dPill.className = `deck-pill deck-pill-${id.toLowerCase()}`;
        dPill.textContent = `SRC ${id}`;
        idBox.appendChild(dPill);

        const nameEl = document.createElement("span");
        nameEl.className = "source-lane-name";
        nameEl.textContent = tr.meta.shortLabel || tr.meta.label || `Deck ${id} Slice`;
        idBox.appendChild(nameEl);

        const rangeEl = document.createElement("span");
        rangeEl.className = "source-lane-range";
        rangeEl.textContent = `${tr.meta.sectionRange || ""} · ${fmtShortTime(tr.meta.durationSec || 0)}`;
        idBox.appendChild(rangeEl);
        top.appendChild(idBox);

        // Live Tweak Strip (M / S / LOW / Gain / Nudge / Deck / WAV)
        const strip = document.createElement("div");
        strip.className = "source-lane-strip";

        const muteBtn = document.createElement("button");
        muteBtn.type = "button";
        muteBtn.className = "btn btn-xs btn-mute";
        muteBtn.title = `Mute Source ${id}`;
        muteBtn.textContent = "M";
        muteBtn.addEventListener("click", () => {
          tr.muted = !tr.muted;
          this.syncTrackUI(id);
          this.applyDSP();
        });
        tr.ui.muteBtn = muteBtn;
        strip.appendChild(muteBtn);

        const soloBtn = document.createElement("button");
        soloBtn.type = "button";
        soloBtn.className = "btn btn-xs btn-solo";
        soloBtn.title = `Solo Source ${id}`;
        soloBtn.textContent = "S";
        soloBtn.addEventListener("click", () => {
          tr.solo = !tr.solo;
          this.syncTrackUI(id);
          this.applyDSP();
        });
        tr.ui.soloBtn = soloBtn;
        strip.appendChild(soloBtn);

        const lowBtn = document.createElement("button");
        lowBtn.type = "button";
        lowBtn.className = "btn-kill";
        lowBtn.title = `Kill Low (<250 Hz) on Source ${id}`;
        lowBtn.textContent = "LOW";
        lowBtn.addEventListener("click", () => {
          tr.killLow = !tr.killLow;
          this.syncTrackUI(id);
          this.applyDSP();
        });
        tr.ui.lowBtn = lowBtn;
        strip.appendChild(lowBtn);

        const gainGrp = document.createElement("div");
        gainGrp.className = "source-gain-group";
        const gLbl = document.createElement("span");
        gLbl.className = "s-lbl";
        gLbl.style.minWidth = "26px";
        gLbl.textContent = "Gain";
        const gSlider = document.createElement("input");
        gSlider.type = "range";
        gSlider.min = "-18";
        gSlider.max = "6";
        gSlider.step = "0.5";
        gSlider.value = String(tr.gainDb);
        gSlider.title = "Source Gain (double-click to reset to 0 dB)";
        const gVal = document.createElement("span");
        gVal.className = "s-val";
        gVal.style.minWidth = "44px";
        gVal.textContent = "+0.0 dB";
        gSlider.addEventListener("input", (e) => {
          tr.gainDb = parseFloat(e.target.value);
          this.syncTrackUI(id);
          this.applyDSP();
        });
        gSlider.addEventListener("dblclick", () => {
          tr.gainDb = 0;
          this.syncTrackUI(id);
          this.applyDSP();
        });
        tr.ui.gainSlider = gSlider;
        tr.ui.gainVal = gVal;
        gainGrp.appendChild(gLbl);
        gainGrp.appendChild(gSlider);
        gainGrp.appendChild(gVal);
        strip.appendChild(gainGrp);

        const nudgeGrp = document.createElement("div");
        nudgeGrp.className = "source-nudge-group";
        const nNeg = document.createElement("button");
        nNeg.type = "button";
        nNeg.className = "btn btn-xs";
        nNeg.title = `Shift Source ${id} -20 ms earlier`;
        nNeg.textContent = "−20ms";
        nNeg.addEventListener("click", () => this.nudgeTrack(id, -20));

        const nVal = document.createElement("span");
        nVal.className = "source-nudge-val";
        nVal.title = "Click to reset nudge to 0ms";
        nVal.textContent = "+0ms";
        nVal.addEventListener("click", () => this.resetTrackNudge(id));

        const nPos = document.createElement("button");
        nPos.type = "button";
        nPos.className = "btn btn-xs";
        nPos.title = `Shift Source ${id} +20 ms later`;
        nPos.textContent = "+20ms";
        nPos.addEventListener("click", () => this.nudgeTrack(id, +20));

        tr.ui.nudgeVal = nVal;
        nudgeGrp.appendChild(nNeg);
        nudgeGrp.appendChild(nVal);
        nudgeGrp.appendChild(nPos);
        strip.appendChild(nudgeGrp);

        const toDeckBtn = document.createElement("button");
        toDeckBtn.type = "button";
        toDeckBtn.className = "btn btn-xs btn-ghost";
        toDeckBtn.title = `Load just this trimmed slice onto main Deck ${id}`;
        toDeckBtn.textContent = `→ Deck ${id}`;
        toDeckBtn.addEventListener("click", () => this.loadSingleSliceToMainDeck(id));
        strip.appendChild(toDeckBtn);

        if (tr.meta.url) {
          const dl = document.createElement("a");
          dl.className = "btn btn-xs btn-ghost";
          dl.href = `${tr.meta.url}?download=1`;
          dl.title = `Download trimmed Source ${id} WAV (${fmtMb(tr.meta.sizeBytes)})`;
          dl.textContent = "⬇ WAV";
          strip.appendChild(dl);
        }

        top.appendChild(strip);
        lane.appendChild(top);

        // Proportional Shared-Timeline Waveform Canvas
        const waveWrap = document.createElement("div");
        waveWrap.className = "source-wave-wrap";
        const canvas = document.createElement("canvas");
        canvas.className = "source-wave-canvas";
        tr.ui.canvas = canvas;
        waveWrap.appendChild(canvas);

        const scrubEvt = (e) => {
          const rect = canvas.getBoundingClientRect();
          const frac = clamp((e.clientX - rect.left) / rect.width, 0, 1);
          this.seek(frac * this.getTotalDuration(), false);
        };
        canvas.addEventListener("pointerdown", (e) => {
          tr.isScrubbing = true;
          canvas.setPointerCapture(e.pointerId);
          scrubEvt(e);
        });
        canvas.addEventListener("pointermove", (e) => {
          if (tr.isScrubbing) scrubEvt(e);
        });
        canvas.addEventListener("pointerup", () => { tr.isScrubbing = false; });
        canvas.addEventListener("pointercancel", () => { tr.isScrubbing = false; });

        lane.appendChild(waveWrap);
        lanes.appendChild(lane);
        this.syncTrackUI(id);
      }

      wrap.appendChild(lanes);

      // Kick off immediate buffer decode so both HiDPI waveforms draw automatically
      requestAnimationFrame(() => {
        this.drawWaveforms();
        this.loadBuffers().catch((err) => console.error("Source buffer load error:", err));
      });
      return wrap;
    }

    dispose() {
      this.pause();
    }
  }

  // ==================== MASTER MIXER APP ====================
  class DualDeckMixer {
    constructor() {
      this.ctx = null;
      this.manifest = null;
      this.masterBpm = 104.5;
      this.masterSpeed = 1.0;
      this.masterReverbMix = 0.0;
      this.masterReverbDecay = 3.2;
      this.masterReverbTone = 0.45;
      this.masterReverbDecayTimer = null;
      this.crossfader = 0.5;
      this.xfadeCurve = "equal-power";
      this.masterVolDb = 0;
      this.limiterOn = true;

      // Auto-fade state
      this.autoFadeRaf = null;

      // Live MediaRecorder state
      this.mediaRecorder = null;
      this.recordedChunks = [];
      this.recStartTime = 0;
      this.recTimerInterval = null;

      // Short Mixes & Clips shelf state
      this.clips = [];
      this.clipAudio = new Audio();
      this.clipAudio.preload = "metadata";
      this.playingClipId = null;
      this.loadedClipId = null;
      this.clipDeleteConfirmId = null;
      this.clipDeleteTimer = null;
      this.sourceMixers = new Map();
      this.sourceBufferCache = new Map();

      this.clipAudio.addEventListener("ended", () => {
        this.updateClipPlayerUI(true);
      });
      this.clipAudio.addEventListener("pause", () => {
        this.updateClipPlayerUI();
      });
      this.clipAudio.addEventListener("play", () => {
        this.updateClipPlayerUI();
      });
      this.clipAudio.addEventListener("timeupdate", () => {
        this.updateClipPlayerUI();
      });

      // Master audio nodes
      this.masterSum = null;
      this.masterDryGain = null;
      this.masterRevSend = null;
      this.masterPostMix = null;
      this.reverbConvolver = null;
      this.reverbHpf = null;
      this.reverbLpf = null;
      this.masterVolGain = null;
      this.limiterComp = null;
      this.limiterClipper = null;
      this.masterPostNode = null;
      this.analyserL = null;
      this.analyserR = null;
      this.mediaDest = null;

      this.decks = {
        A: new DeckEngine("A", this),
        B: new DeckEngine("B", this),
      };

      this.bindUI();
      this.boot();
    }

    ensureAudioReady() {
      if (!this.ctx) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        this.ctx = new AudioCtx({ sampleRate: 48000 });
        this.buildMasterGraph();
        this.decks.A.initNodes(this.ctx, this.masterSum, this.reverbConvolver);
        this.decks.B.initNodes(this.ctx, this.masterSum, this.reverbConvolver);
      }
      if (this.ctx.state === "suspended") {
        this.ctx.resume();
      }
    }

    buildMasterGraph() {
      const ctx = this.ctx;
      this.masterSum = ctx.createGain();
      this.masterSum.gain.value = 1.0;

      // Dry/wet split for Master Slowed + Reverb bus
      this.masterDryGain = ctx.createGain();
      this.masterDryGain.gain.value = 1.0;
      this.masterRevSend = ctx.createGain();
      this.masterRevSend.gain.value = 0.0;
      this.masterPostMix = ctx.createGain();

      // Shared stereo Warm Synthwave Hall Reverb (high-passed at 180 Hz so bass stays tight)
      this.reverbConvolver = ctx.createConvolver();
      this.reverbConvolver.buffer = createReverbImpulse(ctx, this.masterReverbDecay, 2.6, this.masterReverbTone);

      this.reverbHpf = ctx.createBiquadFilter();
      this.reverbHpf.type = "highpass";
      this.reverbHpf.frequency.value = 180;
      this.reverbHpf.Q.value = 0.7;

      this.reverbLpf = ctx.createBiquadFilter();
      this.reverbLpf.type = "lowpass";
      this.reverbLpf.frequency.value = reverbToneFreq(this.masterReverbTone);
      this.reverbLpf.Q.value = 0.7;

      const revReturn = ctx.createGain();
      revReturn.gain.value = 0.85;
      this.reverbConvolver.connect(this.reverbHpf);
      this.reverbHpf.connect(this.reverbLpf);
      this.reverbLpf.connect(revReturn);
      revReturn.connect(this.masterPostMix);

      this.masterSum.connect(this.masterDryGain);
      this.masterDryGain.connect(this.masterPostMix);
      this.masterSum.connect(this.masterRevSend);
      this.masterRevSend.connect(this.reverbConvolver);

      // Master Volume
      this.masterVolGain = ctx.createGain();
      this.masterVolGain.gain.value = dbToGain(this.masterVolDb);

      // Soft Limiter stage (-3 dB compressor -> -1 dBTP tanh waveshaper)
      this.limiterComp = ctx.createDynamicsCompressor();
      this.limiterComp.threshold.value = -3.0;
      this.limiterComp.knee.value = 6.0;
      this.limiterComp.ratio.value = 12.0;
      this.limiterComp.attack.value = 0.002;
      this.limiterComp.release.value = 0.08;

      this.limiterClipper = ctx.createWaveShaper();
      this.limiterClipper.curve = createSoftClipCurve(0.891);
      this.limiterClipper.oversample = "2x";

      this.masterPostNode = ctx.createGain();

      // Stereo analysers (L & R)
      const splitter = ctx.createChannelSplitter(2);
      this.analyserL = ctx.createAnalyser();
      this.analyserR = ctx.createAnalyser();
      this.analyserL.fftSize = 256;
      this.analyserR.fftSize = 256;
      this.analyserL.smoothingTimeConstant = 0.76;
      this.analyserR.smoothingTimeConstant = 0.76;
      this.freqL = new Uint8Array(this.analyserL.frequencyBinCount);
      this.freqR = new Uint8Array(this.analyserR.frequencyBinCount);
      this.timeL = new Float32Array(this.analyserL.fftSize);
      this.timeR = new Float32Array(this.analyserR.fftSize);

      // MediaRecorder tap
      this.mediaDest = ctx.createMediaStreamDestination();

      this.masterPostMix.connect(this.masterVolGain);
      this.masterPostNode.connect(splitter);
      splitter.connect(this.analyserL, 0);
      splitter.connect(this.analyserR, 1);

      this.masterPostNode.connect(ctx.destination);
      this.masterPostNode.connect(this.mediaDest);

      this.rewireLimiter();
    }

    rewireLimiter() {
      if (!this.masterVolGain) return;
      try { this.masterVolGain.disconnect(); } catch (_) {}
      try { this.limiterComp.disconnect(); } catch (_) {}
      try { this.limiterClipper.disconnect(); } catch (_) {}

      if (this.limiterOn) {
        this.masterVolGain.connect(this.limiterComp);
        this.limiterComp.connect(this.limiterClipper);
        this.limiterClipper.connect(this.masterPostNode);
      } else {
        this.masterVolGain.connect(this.masterPostNode);
      }
    }

    updateRoutingGains(t) {
      if (!this.ctx) return;
      const now = t ?? this.ctx.currentTime;
      const xf = computeCrossfadeGains(this.crossfader, this.xfadeCurve);
      const anySolo = this.decks.A.solo || this.decks.B.solo;

      for (const id of ["A", "B"]) {
        const d = this.decks[id];
        if (!d.nodes) continue;
        const xfGain = id === "A" ? xf.a : xf.b;
        const audible = !d.muted && (!anySolo || d.solo);
        d.nodes.faderGain.gain.setTargetAtTime(audible ? xfGain : 0, now, 0.01);
      }
    }

    async boot() {
      this.ensureAudioReady();
      try {
        const resp = await fetch("/api/manifest");
        this.manifest = await resp.json();
        this.masterBpm = this.manifest.defaultMasterBpm || 104.5;
        $("input-master-bpm").value = this.masterBpm.toFixed(1);

        this.populatePresetDropdown("A");
        this.populatePresetDropdown("B");

        $("header-status").textContent = "Loading Deck A (VHS) & Deck B (Mai)…";
        await Promise.all([
          this.loadVariant("A", this.manifest.decks.A.defaultVariantId),
          this.loadVariant("B", this.manifest.decks.B.defaultVariantId),
        ]);

        // Sync both decks cleanly to Master BPM on boot
        this.syncBoth();
        $("header-status").textContent = "Ready · 48 kHz · Key-Matched Gb maj (104.5 BPM)";
      } catch (err) {
        console.error(err);
        $("header-status").textContent = "Loaded offline mode (drag & drop local audio files)";
      }

      this.loadClips();
      this.startAnimationLoop();
    }

    populatePresetDropdown(deckId, selectedId = null) {
      const sel = $(`${deckId}-preset`);
      const variants = this.manifest?.decks?.[deckId]?.variants || [];
      this.decks[deckId].variants = variants;

      const curVal = selectedId || sel.value || this.manifest?.decks?.[deckId]?.defaultVariantId;
      sel.innerHTML = "";

      const groups = new Map();
      for (const v of variants) {
        const grp = v.group || "Variants";
        if (!groups.has(grp)) groups.set(grp, []);
        groups.get(grp).push(v);
      }

      for (const [grpName, items] of groups.entries()) {
        const og = document.createElement("optgroup");
        og.label = grpName;
        for (const v of items) {
          const opt = document.createElement("option");
          opt.value = v.id;
          opt.textContent = v.label;
          og.appendChild(opt);
        }
        sel.appendChild(og);
      }

      if (curVal && variants.some((v) => v.id === curVal)) {
        sel.value = curVal;
      }
    }

    async loadVariant(deckId, variantId, preservePosition = false) {
      const d = this.decks[deckId];
      const v = d.variants.find((x) => x.id === variantId);
      if (!v) return;

      this.ensureAudioReady();
      const sel = $(`${deckId}-preset`);
      sel.value = variantId;
      $(`${deckId}-key-badge`).textContent = `Loading ${v.label}…`;

      const resp = await fetch(v.url);
      if (!resp.ok) throw new Error(`Failed to fetch ${v.url}`);
      const arr = await resp.arrayBuffer();
      const audioBuffer = await this.ctx.decodeAudioData(arr);

      d.currentVariant = v;
      const trackInfo = this.manifest.decks[deckId];
      d.setBuffer(audioBuffer, {
        title: `${trackInfo.artist} — ${trackInfo.title}`,
        keyBadge: `${v.keyLabel} · ${v.baseBpm.toFixed(1)} BPM`,
        baseBpm: v.baseBpm,
        beatPhase: v.beatPhase,
        defaultCueSec: v.defaultCueSec,
        cues: v.cues,
        semitones: v.semitones,
        preservePosition,
      });
      d.syncToMaster();
    }

    async loadLocalFile(deckId, file) {
      if (!file) return;
      this.ensureAudioReady();
      showToast(`Decoding ${file.name}…`);
      const arr = await file.arrayBuffer();
      const audioBuffer = await this.ctx.decodeAudioData(arr);
      const d = this.decks[deckId];
      d.currentVariant = null;
      d.setBuffer(audioBuffer, {
        title: file.name.replace(/\.[^.]+$/, ""),
        keyBadge: `Local file · ${(audioBuffer.sampleRate / 1000).toFixed(1)} kHz`,
        defaultCueSec: 0,
        cues: [],
        preservePosition: false,
      });
      showToast(`Loaded ${file.name} onto Deck ${deckId}`);
    }

    // ==================== GLOBAL TRANSPORT ====================
    togglePlayBoth() {
      this.ensureAudioReady();
      const anyPlaying = this.decks.A.isPlaying || this.decks.B.isPlaying;
      if (anyPlaying) {
        this.decks.A.pause();
        this.decks.B.pause();
      } else {
        // Sample-accurate simultaneous start (with per-deck Mix Entry Delay!)
        const t0 = this.ctx.currentTime + 0.06;
        for (const id of ["A", "B"]) {
          const d = this.decks[id];
          if (!d.buffer) continue;
          let off = d.position;
          if (off >= d.buffer.duration - 0.05) off = d.cuePoint;
          d.startAt(t0 + d.entryDelay, off);
        }
      }
      this.updateGlobalPlayUI();
    }

    cueBoth() {
      this.decks.A.jumpToCue(true);
      this.decks.B.jumpToCue(true);
      this.updateGlobalPlayUI();
    }

    syncBoth() {
      this.decks.A.syncToMaster();
      this.decks.B.syncToMaster();
      showToast(`Synced both decks to ${this.masterBpm.toFixed(1)} BPM`);
    }

    setMasterBpm(bpm) {
      this.masterBpm = clamp(Math.round(bpm * 10) / 10, 70, 150);
      $("input-master-bpm").value = this.masterBpm.toFixed(1);
      this.decks.A.updateReadouts();
      this.decks.B.updateReadouts();
      this.updateMasterSlowedUI();
    }

    setMasterSpeed(rate) {
      this.masterSpeed = clamp(rate, 0.72, 1.10);
      this.decks.A.syncToMaster();
      this.decks.B.syncToMaster();
      this.updateMasterSlowedUI();
    }

    setMasterReverbMix(mix) {
      this.masterReverbMix = clamp(mix, 0, 1);
      if (this.ctx && this.masterDryGain && this.masterRevSend) {
        const now = this.ctx.currentTime;
        const dry = Math.cos(this.masterReverbMix * 0.4 * Math.PI * 0.5);
        this.masterDryGain.gain.setTargetAtTime(dry, now, 0.015);
        this.masterRevSend.gain.setTargetAtTime(this.masterReverbMix * 1.15, now, 0.015);
      }
      this.updateMasterSlowedUI();
    }

    setMasterReverbDecay(sec) {
      this.masterReverbDecay = clamp(sec, 1.2, 5.5);
      this.updateMasterSlowedUI();
      if (this.ctx && this.reverbConvolver) {
        clearTimeout(this.masterReverbDecayTimer);
        this.masterReverbDecayTimer = setTimeout(() => {
          if (this.ctx && this.reverbConvolver) {
            this.reverbConvolver.buffer = createReverbImpulse(this.ctx, this.masterReverbDecay, 2.6, this.masterReverbTone);
          }
        }, 120);
      }
    }

    setMasterReverbTone(tone) {
      this.masterReverbTone = clamp(tone, 0, 1);
      if (this.ctx && this.reverbLpf) {
        this.reverbLpf.frequency.setTargetAtTime(reverbToneFreq(this.masterReverbTone), this.ctx.currentTime, 0.02);
      }
      this.updateMasterSlowedUI();
    }

    setMasterSlowedReverb({ speed, reverbMix, reverbDecay, reverbTone } = {}) {
      if (typeof speed === "number") this.setMasterSpeed(speed);
      if (typeof reverbMix === "number") this.setMasterReverbMix(reverbMix);
      if (typeof reverbDecay === "number") this.setMasterReverbDecay(reverbDecay);
      if (typeof reverbTone === "number") this.setMasterReverbTone(reverbTone);
    }

    updateMasterSlowedUI() {
      const sp = $("master-speed");
      const rv = $("master-reverb");
      const dc = $("master-reverb-decay");
      const tn = $("master-reverb-tone");
      if (sp) sp.value = this.masterSpeed.toFixed(3);
      if (rv) rv.value = Math.round(this.masterReverbMix * 100);
      if (dc) dc.value = this.masterReverbDecay.toFixed(1);
      if (tn) tn.value = Math.round(this.masterReverbTone * 100);

      const spVal = $("master-speed-val");
      const rvVal = $("master-reverb-val");
      const dcVal = $("master-reverb-decay-val");
      const tnVal = $("master-reverb-tone-val");
      const rd = $("master-slowed-readout");
      if (spVal) spVal.textContent = `${this.masterSpeed.toFixed(2)}×`;
      if (rvVal) rvVal.textContent = `${Math.round(this.masterReverbMix * 100)}%`;
      if (dcVal) dcVal.textContent = `${this.masterReverbDecay.toFixed(1)}s`;
      if (tnVal) tnVal.textContent = reverbToneLabel(this.masterReverbTone);
      if (rd) {
        const semi = 12 * Math.log2(this.masterSpeed);
        const effBpm = this.masterBpm * this.masterSpeed;
        if (Math.abs(this.masterSpeed - 1.0) < 0.004 && this.masterReverbMix < 0.005) {
          rd.textContent = "1.00× · 0% rev";
        } else {
          rd.textContent = `${effBpm.toFixed(1)} BPM (${semi >= 0 ? "+" : ""}${semi.toFixed(1)}st) · ${Math.round(this.masterReverbMix * 100)}%`;
        }
      }

      document.querySelectorAll(".slowed-card .slowed-preset-btn").forEach((btn) => {
        const ps = parseFloat(btn.dataset.speed);
        const pr = parseFloat(btn.dataset.rev);
        const match = Math.abs(this.masterSpeed - ps) < 0.008 && Math.abs(Math.round(this.masterReverbMix * 100) - pr) <= 2;
        btn.classList.toggle("active", match);
      });
    }

    updateGlobalPlayUI() {
      const anyPlaying = this.decks.A.isPlaying || this.decks.B.isPlaying;
      const btn = $("btn-play-both");
      btn.classList.toggle("playing", anyPlaying);
      btn.querySelector(".icon").textContent = anyPlaying ? "❚❚" : "▶";
      btn.querySelector(".label").textContent = anyPlaying ? "Pause Both" : "Play Both";
    }

    // ==================== CROSSFADER & AUTO-FADE ====================
    setCrossfader(val, cancelAuto = true) {
      if (cancelAuto && this.autoFadeRaf) {
        cancelAnimationFrame(this.autoFadeRaf);
        this.autoFadeRaf = null;
        $("btn-autofade").classList.remove("active");
        $("btn-autofade").textContent = "Auto-Fade 4s";
      }
      this.crossfader = clamp(val, 0, 1);
      $("crossfader").value = this.crossfader.toFixed(3);
      const pctB = Math.round(this.crossfader * 100);
      const pctA = 100 - pctB;
      $("xfade-readout").textContent = `${pctA} / ${pctB}`;
      this.updateRoutingGains();
    }

    triggerAutoFade(durationSec = 4.0) {
      if (this.autoFadeRaf) {
        cancelAnimationFrame(this.autoFadeRaf);
        this.autoFadeRaf = null;
        $("btn-autofade").classList.remove("active");
        $("btn-autofade").textContent = "Auto-Fade 4s";
        return;
      }
      const startVal = this.crossfader;
      const targetVal = startVal < 0.5 ? 1.0 : 0.0;
      const startMs = performance.now();
      const btn = $("btn-autofade");
      btn.classList.add("active");

      const step = (now) => {
        const p = clamp((now - startMs) / (durationSec * 1000), 0, 1);
        // Smooth S-curve easing
        const eased = p * p * (3 - 2 * p);
        this.setCrossfader(startVal + (targetVal - startVal) * eased, false);
        btn.textContent = `Fading ${(durationSec * (1 - p)).toFixed(1)}s`;
        if (p < 1) {
          this.autoFadeRaf = requestAnimationFrame(step);
        } else {
          this.autoFadeRaf = null;
          btn.classList.remove("active");
          btn.textContent = "Auto-Fade 4s";
        }
      };
      this.autoFadeRaf = requestAnimationFrame(step);
    }

    // ==================== RECORD LIVE (MediaRecorder) ====================
    toggleRecordLive() {
      this.ensureAudioReady();
      const btn = $("btn-record-live");
      const lbl = $("record-label");

      if (this.mediaRecorder && this.mediaRecorder.state === "recording") {
        this.mediaRecorder.stop();
        clearInterval(this.recTimerInterval);
        btn.classList.remove("recording");
        lbl.textContent = "Record Live";
        return;
      }

      if (typeof MediaRecorder === "undefined") {
        showToast("MediaRecorder is not supported in this browser");
        return;
      }

      const candidates = [
        "audio/webm;codecs=opus",
        "audio/webm",
        "audio/ogg;codecs=opus",
        "audio/mp4",
      ];
      const mimeType = candidates.find((m) => MediaRecorder.isTypeSupported(m)) || "";

      this.recordedChunks = [];
      this.mediaRecorder = new MediaRecorder(
        this.mediaDest.stream,
        mimeType ? { mimeType, audioBitsPerSecond: 256000 } : {}
      );

      this.mediaRecorder.ondataavailable = (e) => {
        if (e.data && e.data.size > 0) this.recordedChunks.push(e.data);
      };

      this.mediaRecorder.onstop = () => {
        const ext = mimeType.includes("ogg") ? "ogg" : mimeType.includes("mp4") ? "m4a" : "webm";
        const blob = new Blob(this.recordedChunks, { type: mimeType || "audio/webm" });
        const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
        triggerDownload(blob, `VHS_x_Mai_Live_${stamp}.${ext}`);
        showToast(`Saved live recording (${(blob.size / 1e6).toFixed(2)} MB)`);
      };

      this.mediaRecorder.start(250);
      this.recStartTime = Date.now();
      btn.classList.add("recording");
      lbl.textContent = "REC 0:00";
      this.recTimerInterval = setInterval(() => {
        const s = Math.floor((Date.now() - this.recStartTime) / 1000);
        lbl.textContent = `REC ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
      }, 500);
      showToast("Recording live mix bus… perform your fader/EQ/filter moves!");
    }

    // ==================== EXPORT LOSSESS WAV (OfflineAudioContext) ====================
    async renderCurrentMixToAudioBuffer(options = {}) {
      const {
        startMode = "position", // "position" | "cue"
        endMode = "natural",    // "natural" | "mai-b92" | "custom"
        customDurationSec = 60,
        fadeOutSec = null,
      } = options;

      const dA = this.decks.A;
      const dB = this.decks.B;
      if (!dA.buffer && !dB.buffer) {
        throw new Error("Load at least one track before rendering");
      }

      const sr = 48000;
      const anySolo = dA.solo || dB.solo;
      const xf = computeCrossfadeGains(this.crossfader, this.xfadeCurve);

      const activeDecks = [dA, dB].filter(
        (d) => d.buffer && !d.muted && (!anySolo || d.solo) && (d.id === "A" ? xf.a : xf.b) > 0.001
      );
      if (activeDecks.length === 0) {
        throw new Error("No audible decks to render (check mute/solo/crossfader)");
      }

      const getStartOff = (d) => {
        if (startMode === "cue") return clamp(d.cuePoint, 0, Math.max(0, d.buffer.duration - 0.05));
        return d.position >= d.buffer.duration - 0.05 ? d.cuePoint : d.position;
      };

      // Compute total render duration cleanly
      let totalDur = 0;
      let anyMidTrackStart = false;
      for (const d of activeDecks) {
        const startOff = getStartOff(d);
        if (startOff > 0.5) anyMidTrackStart = true;
        if (!d.loopActive) {
          let endInBuf = d.buffer.duration;
          if (endMode === "mai-b92" && d.id === "B" && d.baseBpm > 0 && d.buffer.duration > 200) {
            const maiB92End = 210.48 * (105.0 / d.baseBpm);
            if (startOff < maiB92End - 1.0) endInBuf = Math.min(endInBuf, maiB92End);
          }
          const rem = Math.max(0, (endInBuf - startOff) / d.playbackRate);
          totalDur = Math.max(totalDur, d.entryDelay + rem);
        }
      }

      let resolvedFadeOut = 0;
      const revTailPad = this.masterReverbMix > 0.01 ? Math.min(this.masterReverbDecay * 0.85, 4.0) : 0;
      if (endMode === "custom") {
        totalDur = clamp(Number(customDurationSec) || 60, 5, 300);
        resolvedFadeOut = fadeOutSec ?? Math.min(2.5, totalDur * 0.15);
      } else if (endMode === "mai-b92") {
        if (totalDur <= 0) totalDur = 60.0;
        totalDur = Math.min(totalDur + revTailPad, 320.0);
        resolvedFadeOut = fadeOutSec ?? Math.min(3.5, totalDur * 0.15);
      } else {
        if (totalDur <= 0) totalDur = 60.0;
        totalDur = Math.min(totalDur + Math.max(2.5, revTailPad), 340.0);
        resolvedFadeOut = fadeOutSec ?? 0;
      }

      const offline = new OfflineAudioContext(2, Math.ceil(totalDur * sr), sr);

      // Rebuild exact master bus (including Master Slowed + Reverb hall) inside OfflineAudioContext
      const masterSum = offline.createGain();
      const masterDry = offline.createGain();
      masterDry.gain.value = Math.cos(this.masterReverbMix * 0.4 * Math.PI * 0.5);
      const masterRevSend = offline.createGain();
      masterRevSend.gain.value = this.masterReverbMix * 1.15;
      const masterPostMix = offline.createGain();

      const revConv = offline.createConvolver();
      revConv.buffer = createReverbImpulse(offline, this.masterReverbDecay, 2.6, this.masterReverbTone);
      const revHpf = offline.createBiquadFilter();
      revHpf.type = "highpass";
      revHpf.frequency.value = 180;
      revHpf.Q.value = 0.7;
      const revLpf = offline.createBiquadFilter();
      revLpf.type = "lowpass";
      revLpf.frequency.value = reverbToneFreq(this.masterReverbTone);
      revLpf.Q.value = 0.7;
      const revRet = offline.createGain();
      revRet.gain.value = 0.85;

      revConv.connect(revHpf);
      revHpf.connect(revLpf);
      revLpf.connect(revRet);
      revRet.connect(masterPostMix);

      masterSum.connect(masterDry);
      masterDry.connect(masterPostMix);
      masterSum.connect(masterRevSend);
      masterRevSend.connect(revConv);

      // Anti-click fade-in + smooth raised-cosine outro fade when trimming
      const masterEnv = offline.createGain();
      const fadeInSec = anyMidTrackStart ? 0.025 : 0.010;
      masterEnv.gain.setValueAtTime(0.0, 0.0);
      masterEnv.gain.linearRampToValueAtTime(1.0, fadeInSec);
      if (resolvedFadeOut > 0.1 && totalDur > resolvedFadeOut + 0.3) {
        const curveN = 256;
        const fadeCurve = new Float32Array(curveN);
        for (let i = 0; i < curveN; i++) {
          const t = i / (curveN - 1);
          fadeCurve[i] = 0.5 * (1 + Math.cos(Math.PI * t));
        }
        masterEnv.gain.setValueAtTime(1.0, totalDur - resolvedFadeOut);
        masterEnv.gain.setValueCurveAtTime(fadeCurve, totalDur - resolvedFadeOut, resolvedFadeOut);
      }

      const masterVol = offline.createGain();
      masterVol.gain.value = dbToGain(this.masterVolDb);
      masterPostMix.connect(masterEnv);
      masterEnv.connect(masterVol);

      if (this.limiterOn) {
        const comp = offline.createDynamicsCompressor();
        comp.threshold.value = -3.0;
        comp.knee.value = 6.0;
        comp.ratio.value = 12.0;
        comp.attack.value = 0.002;
        comp.release.value = 0.08;
        const clip = offline.createWaveShaper();
        clip.curve = createSoftClipCurve(0.891);
        clip.oversample = "2x";
        masterVol.connect(comp);
        comp.connect(clip);
        clip.connect(offline.destination);
      } else {
        masterVol.connect(offline.destination);
      }

      // Rebuild each active deck's exact DSP chain
      for (const d of activeDecks) {
        const src = offline.createBufferSource();
        src.buffer = d.buffer;
        src.playbackRate.value = d.playbackRate;
        if (d.loopActive && d.loopEnd > d.loopStart) {
          src.loop = true;
          src.loopStart = d.loopStart;
          src.loopEnd = d.loopEnd;
        }

        const eqLow = offline.createBiquadFilter();
        eqLow.type = "lowshelf";
        eqLow.frequency.value = 250;
        eqLow.gain.value = d.killLow ? -34 : d.eqLow;

        const killLowHPF = offline.createBiquadFilter();
        if (d.killLow) {
          killLowHPF.type = "highpass";
          killLowHPF.frequency.value = 250;
          killLowHPF.Q.value = 0.85;
        } else {
          killLowHPF.type = "peaking";
          killLowHPF.gain.value = 0;
        }

        const eqMid = offline.createBiquadFilter();
        eqMid.type = "peaking";
        eqMid.frequency.value = 1100;
        eqMid.Q.value = d.killMid ? 0.65 : 1.0;
        eqMid.gain.value = d.killMid ? -36 : d.eqMid;

        const eqHigh = offline.createBiquadFilter();
        eqHigh.type = "highshelf";
        eqHigh.frequency.value = 4500;
        eqHigh.gain.value = d.killHigh ? -34 : d.eqHigh;

        const killHighLPF = offline.createBiquadFilter();
        if (d.killHigh) {
          killHighLPF.type = "lowpass";
          killHighLPF.frequency.value = 4500;
          killHighLPF.Q.value = 0.85;
        } else {
          killHighLPF.type = "peaking";
          killHighLPF.gain.value = 0;
        }

        const djFilter = offline.createBiquadFilter();
        if (Math.abs(d.filterPos) < 1) {
          djFilter.type = "peaking";
          djFilter.gain.value = 0;
        } else if (d.filterPos < 0) {
          djFilter.type = "lowpass";
          djFilter.frequency.value = 18000 * Math.pow(110 / 18000, Math.abs(d.filterPos) / 100);
          djFilter.Q.value = d.filterQ;
        } else {
          djFilter.type = "highpass";
          djFilter.frequency.value = 28 * Math.pow(7800 / 28, d.filterPos / 100);
          djFilter.Q.value = d.filterQ;
        }

        const trim = offline.createGain();
        trim.gain.value = dbToGain(d.gainDb);

        const pan = offline.createStereoPanner();
        pan.pan.value = d.pan;

        const revSend = offline.createGain();
        revSend.gain.value = d.reverbSend * 0.85;

        const fader = offline.createGain();
        fader.gain.value = d.id === "A" ? xf.a : xf.b;

        src.connect(eqLow);
        eqLow.connect(killLowHPF);
        killLowHPF.connect(eqMid);
        eqMid.connect(eqHigh);
        eqHigh.connect(killHighLPF);
        killHighLPF.connect(djFilter);
        djFilter.connect(trim);
        trim.connect(pan);
        pan.connect(fader);
        fader.connect(masterSum);
        pan.connect(revSend);
        revSend.connect(revConv);

        src.start(d.entryDelay, getStartOff(d));
      }

      return offline.startRendering();
    }

    async exportOfflineWav() {
      const dA = this.decks.A;
      const dB = this.decks.B;
      if (!dA.buffer && !dB.buffer) {
        showToast("Load at least one track before exporting");
        return;
      }

      const btn = $("btn-export-wav");
      btn.disabled = true;
      btn.textContent = "Rendering WAV…";
      showToast("Rendering lossless 48 kHz stereo WAV via OfflineAudioContext…", 8000);

      try {
        const rendered = await this.renderCurrentMixToAudioBuffer({ startMode: "position", endMode: "natural" });
        const wavBlob = encodeWav16(rendered);
        const bpmTag = this.masterBpm.toFixed(1).replace(".", "_");
        triggerDownload(wavBlob, `VHS_x_Mai_Mix_${bpmTag}bpm.wav`);
        showToast(`Exported lossless WAV (${(wavBlob.size / 1e6).toFixed(1)} MB · ${fmtTime(rendered.duration)})`);
      } catch (err) {
        console.error(err);
        showToast(`WAV export failed: ${err.message}`);
      } finally {
        btn.disabled = false;
        btn.textContent = "⬇ Export WAV";
      }
    }

    // ==================== BACKEND RUBBERBAND KEY-SHIFT & DEMUCS STEMS ====================
    async applyBackendKeyShift(deckId) {
      const btn = $(`${deckId}-apply-keyshift`);
      const st = parseFloat($(`${deckId}-keyshift-st`).value);
      if (Number.isNaN(st)) return;

      btn.disabled = true;
      btn.textContent = "Shifting…";
      showToast(`Rendering Deck ${deckId} Rubberband R3 (${st >= 0 ? "+" : ""}${st} st @ ${this.masterBpm.toFixed(1)} BPM)…`, 10000);

      try {
        const d = this.decks[deckId];
        const resp = await fetch("/api/pitch-shift", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            deck: deckId,
            semitones: st,
            target_bpm: this.masterBpm,
            source_variant_id: d.currentVariant?.id || null,
          }),
        });
        if (!resp.ok) {
          const err = await resp.json().catch(() => ({}));
          throw new Error(err.detail || "Pitch shift failed");
        }
        const { variant } = await resp.json();

        // Refresh manifest and seamlessly load shifted audio
        const mResp = await fetch("/api/manifest");
        this.manifest = await mResp.json();
        this.populatePresetDropdown(deckId, variant.id);
        await this.loadVariant(deckId, variant.id, true);
        showToast(`Deck ${deckId} shifted to ${variant.keyLabel}`);
      } catch (err) {
        console.error(err);
        showToast(`Key-shift error: ${err.message}`);
      } finally {
        btn.disabled = false;
        btn.textContent = "Apply R3";
      }
    }

    async triggerStemSeparation(deckId) {
      const btn = $(`${deckId}-split-stems`);
      const d = this.decks[deckId];
      btn.disabled = true;
      btn.textContent = "Splitting…";
      showToast(`Starting Demucs stem split for Deck ${deckId} (first run downloads model ~80MB)…`, 8000);

      try {
        const resp = await fetch("/api/separate-stems", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            deck: deckId,
            source_variant_id: d.currentVariant?.id || null,
          }),
        });
        const data = await resp.json();
        const jobKey = data.jobKey;

        // Poll until complete
        const poll = setInterval(async () => {
          try {
            const stResp = await fetch("/api/stems/status");
            const stData = await stResp.json();
            const job = stData.stemJobs?.[jobKey];
            if (!job) return;
            if (job.status === "done") {
              clearInterval(poll);
              const mResp = await fetch("/api/manifest");
              this.manifest = await mResp.json();
              this.populatePresetDropdown(deckId);
              btn.disabled = false;
              btn.textContent = "Stems ✓";
              showToast(`Deck ${deckId} Vocals & Instrumental stems ready in Preset menu!`, 5000);
            } else if (job.status === "error") {
              clearInterval(poll);
              btn.disabled = false;
              btn.textContent = "Stems";
              showToast(`Stem split error: ${job.message}`, 6000);
            }
          } catch (_) {}
        }, 3000);
      } catch (err) {
        btn.disabled = false;
        btn.textContent = "Stems";
        showToast(`Stem split failed: ${err.message}`);
      }
    }

    // ==================== QUICK HARMONIC SCENES ====================
    async applyScene(mode) {
      if (mode === "gb" || mode === "f" || mode === "g") {
        const map = {
          gb: ["a_gb_1045", "b_gb_1045", "Gb maj Split (-2 st / +1 st)"],
          f:  ["a_f_1045",  "b_f_1045",  "F maj (-3 st / Original Mai)"],
          g:  ["a_g_1045",  "b_g_1045",  "G maj Split (-1 st / +2 st)"],
        };
        const [vidA, vidB, label] = map[mode];
        this.setMasterBpm(104.5);
        await Promise.all([
          this.loadVariant("A", vidA, false),
          this.loadVariant("B", vidB, false),
        ]);
        this.decks.A.entryDelay = 0;
        this.decks.B.entryDelay = 0;
        $("A-delay").value = 0;
        $("B-delay").value = 0;
        this.decks.A.updateReadouts();
        this.decks.B.updateReadouts();
        this.xfadeCurve = "full-blend";
        $("xfade-curve").value = "full-blend";
        this.setCrossfader(0.5);
        this.syncBoth();
        showToast(`Scene loaded: ${label} @ 104.5 BPM`);
      } else if (mode === "dj") {
        // Staggered DJ Transition: VHS Outro Hook (B65) -> 8 bars later Mai Bell Intro (B5) glides in on VHS Mix-Out Groove (B73)
        this.setMasterBpm(104.5);
        const aOutro = this.decks.A.cues.find((c) => c.label.includes("Outro Hook"));
        const bIntro = this.decks.B.cues.find((c) => c.label.includes("Bell Intro"));
        if (aOutro) {
          this.decks.A.cuePoint = aOutro.time;
          this.decks.A.position = aOutro.time;
        }
        if (bIntro) {
          this.decks.B.cuePoint = bIntro.time;
          this.decks.B.position = bIntro.time;
        }
        const eightBars = (8 * 4 * 60) / 104.5;
        this.decks.A.entryDelay = 0;
        this.decks.B.entryDelay = Math.round(eightBars * 20) / 20;
        $("A-delay").value = 0;
        $("B-delay").value = this.decks.B.entryDelay.toFixed(2);
        this.xfadeCurve = "full-blend";
        $("xfade-curve").value = "full-blend";
        this.setCrossfader(0.5);
        this.decks.A.updateReadouts();
        this.decks.B.updateReadouts();
        this.decks.A.drawWaveform();
        this.decks.B.drawWaveform();
        showToast("DJ Blend Cue armed: Play Both -> VHS Outro Hook plays 8 bars, then Mai Bell Intro enters on beat!");
      }
    }

    // ==================== SHORT MIXES & CLIPS SHELF ====================
    pauseClipAudition() {
      if (this.clipAudio && !this.clipAudio.paused) {
        this.clipAudio.pause();
      }
    }

    pauseAllSourceMixers(exceptClipId = null) {
      for (const [cid, sm] of this.sourceMixers.entries()) {
        if (cid !== exceptClipId) sm.pause();
      }
    }

    loadTrimmedSourceBuffer(deckId, audioBuffer, srcMeta) {
      const d = this.decks[deckId];
      if (!d || !audioBuffer) return;
      d.currentVariant = null;
      d.setBuffer(audioBuffer, {
        title: srcMeta.label || srcMeta.shortLabel || `Trimmed Source ${deckId}`,
        keyBadge: `${srcMeta.keyLabel || "Gb maj / Ebm (2B)"} · ${(srcMeta.baseBpm || 104.5).toFixed(1)} BPM · Trimmed Slice`,
        baseBpm: srcMeta.baseBpm || 104.5,
        beatPhase: 0,
        defaultCueSec: 0,
        cues: Array.isArray(srcMeta.cues) ? srcMeta.cues : [],
        semitones: srcMeta.semitones,
        preservePosition: false,
      });
      d.syncToMaster();
    }

    async loadClips() {
      try {
        const resp = await fetch("/api/clips");
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        const data = await resp.json();
        this.clips = Array.isArray(data.clips) ? data.clips : [];
        this.renderClipsShelf();
      } catch (err) {
        console.error("Failed to load clips:", err);
        const grid = $("clips-grid");
        if (grid) grid.innerHTML = `<div class="clips-empty">Could not load clips from server.</div>`;
      }
    }

    renderClipsShelf() {
      const grid = $("clips-grid");
      const countLbl = $("clips-count-label");
      if (!grid) return;

      const n = this.clips.length;
      if (countLbl) {
        countLbl.textContent =
          n === 0
            ? "Saved transitions, breakdowns & custom deck cuts"
            : `${n} saved ${n === 1 ? "clip" : "clips"} · inline audition, milestone jumps & one-click Load into Decks`;
      }

      // Dispose previous mini-mixer instances cleanly before re-rendering shelf
      for (const sm of this.sourceMixers.values()) sm.dispose();
      this.sourceMixers.clear();

      grid.innerHTML = "";
      if (n === 0) {
        const empty = document.createElement("div");
        empty.className = "clips-empty";
        empty.textContent = "No short mixes or clips saved yet — click “Save Current Setup as Clip” to add one.";
        grid.appendChild(empty);
        return;
      }

      for (const clip of this.clips) {
        grid.appendChild(this.buildClipCard(clip));
      }
      this.updateClipPlayerUI();
    }

    buildClipCard(clip) {
      const card = document.createElement("article");
      card.className = "clip-card";
      card.dataset.clipId = clip.id;
      if (clip.id === this.loadedClipId) card.classList.add("loaded");

      // Header row
      const head = document.createElement("div");
      head.className = "clip-card-head";

      const titleWrap = document.createElement("div");
      titleWrap.className = "clip-card-title-wrap";

      const titleRow = document.createElement("div");
      titleRow.className = "clip-card-title-row";

      const titleEl = document.createElement("h3");
      titleEl.className = "clip-card-title";
      titleEl.textContent = clip.title;
      titleRow.appendChild(titleEl);

      if (clip.featured) {
        const star = document.createElement("span");
        star.className = "clip-star";
        star.textContent = "★ FEATURED";
        titleRow.appendChild(star);
      }
      titleWrap.appendChild(titleRow);

      if (clip.subtitle) {
        const sub = document.createElement("p");
        sub.className = "clip-card-sub";
        sub.textContent = clip.subtitle;
        titleWrap.appendChild(sub);
      }
      head.appendChild(titleWrap);

      const metrics = document.createElement("div");
      metrics.className = "clip-card-metrics";
      if (typeof clip.durationSec === "number" && clip.durationSec > 0) {
        const p = document.createElement("span");
        p.className = "clip-pill";
        p.textContent = fmtShortTime(clip.durationSec);
        metrics.appendChild(p);
      }
      if (typeof clip.lufs === "number") {
        const p = document.createElement("span");
        p.className = "clip-pill";
        p.textContent = `${clip.lufs.toFixed(1)} LUFS`;
        metrics.appendChild(p);
      }

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "btn btn-xs btn-clip-del";
      delBtn.title = "Delete clip";
      delBtn.textContent = "✕";
      delBtn.addEventListener("click", () => this.handleDeleteClipClick(clip, delBtn));
      metrics.appendChild(delBtn);

      head.appendChild(metrics);
      card.appendChild(head);

      // Deck A / B Alignment Badges
      const ds = clip.deckState || {};
      const alignRow = document.createElement("div");
      alignRow.className = "clip-deck-alignment";
      if (ds.A) {
        const bA = document.createElement("span");
        bA.className = "align-badge align-badge-a";
        const cueLbl = ds.A.cueLabel || fmtTime(ds.A.cueSec || 0);
        const delayTxt = ds.A.entryDelay > 0 ? ` +${ds.A.entryDelay.toFixed(1)}s` : "";
        bA.textContent = `A · ${cueLbl} (${fmtTime(ds.A.cueSec || 0)}${delayTxt})`;
        alignRow.appendChild(bA);
      }
      if (ds.B) {
        const bB = document.createElement("span");
        bB.className = "align-badge align-badge-b";
        const cueLbl = ds.B.cueLabel || fmtTime(ds.B.cueSec || 0);
        const delayTxt = ds.B.entryDelay > 0 ? ` +${ds.B.entryDelay.toFixed(1)}s` : "";
        bB.textContent = `B · ${cueLbl} (${fmtTime(ds.B.cueSec || 0)}${delayTxt})`;
        alignRow.appendChild(bB);
      }
      for (const tag of (clip.tags || []).slice(0, 3)) {
        const t = document.createElement("span");
        t.className = "align-badge align-badge-meta";
        t.textContent = tag;
        alignRow.appendChild(t);
      }
      card.appendChild(alignRow);

      // Inline Audition Player (if rendered audio exists)
      const streamUrl = clip.audioUrls?.stream;
      if (streamUrl) {
        const playerBox = document.createElement("div");
        playerBox.className = "clip-player-box";

        const pRow = document.createElement("div");
        pRow.className = "clip-player-row";

        const playBtn = document.createElement("button");
        playBtn.type = "button";
        playBtn.className = "btn btn-clip-play";
        playBtn.dataset.role = "play-btn";
        playBtn.title = "Play / Pause clip preview";
        playBtn.textContent = "▶";
        playBtn.addEventListener("click", () => this.toggleClipPlay(clip));
        pRow.appendChild(playBtn);

        const scrub = document.createElement("div");
        scrub.className = "clip-scrub-track";
        scrub.dataset.role = "scrub";
        scrub.title = "Click to seek preview";

        const fill = document.createElement("div");
        fill.className = "clip-scrub-fill";
        fill.dataset.role = "fill";
        scrub.appendChild(fill);

        const headLine = document.createElement("div");
        headLine.className = "clip-scrub-head";
        headLine.dataset.role = "head";
        scrub.appendChild(headLine);

        const totalDur = clip.durationSec || 0;
        if (totalDur > 0 && Array.isArray(clip.markers)) {
          for (const mk of clip.markers) {
            if (typeof mk.time !== "number" || mk.time <= 0.1 || mk.time >= totalDur) continue;
            const tick = document.createElement("div");
            tick.className = "clip-scrub-tick";
            tick.style.left = `${clamp((mk.time / totalDur) * 100, 0, 100)}%`;
            tick.style.background = mk.color || "#ffd166";
            tick.title = `${mk.label} (${fmtMarkerTime(mk.time)})`;
            scrub.appendChild(tick);
          }
        }

        scrub.addEventListener("click", (e) => {
          const rect = scrub.getBoundingClientRect();
          const frac = clamp((e.clientX - rect.left) / rect.width, 0, 1);
          const dur =
            this.playingClipId === clip.id && Number.isFinite(this.clipAudio.duration)
              ? this.clipAudio.duration
              : clip.durationSec || 0;
          if (dur > 0) this.seekAndPlayClip(clip, frac * dur);
        });
        pRow.appendChild(scrub);

        const timeLbl = document.createElement("span");
        timeLbl.className = "clip-time-readout";
        timeLbl.dataset.role = "time";
        timeLbl.textContent = `0:00 / ${fmtShortTime(clip.durationSec || 0)}`;
        pRow.appendChild(timeLbl);

        playerBox.appendChild(pRow);

        // Clickable Milestone Jump Pills
        if (Array.isArray(clip.markers) && clip.markers.length > 0) {
          const mkRow = document.createElement("div");
          mkRow.className = "clip-markers-row";
          for (const mk of clip.markers) {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "clip-marker-pill";
            btn.title = `Jump preview to ${mk.label} (${fmtMarkerTime(mk.time)})`;

            const dot = document.createElement("span");
            dot.className = "hotcue-dot";
            dot.style.background = mk.color || "#ffd166";
            btn.appendChild(dot);

            const lbl = document.createElement("span");
            lbl.textContent = mk.label;
            btn.appendChild(lbl);

            const tm = document.createElement("span");
            tm.className = "clip-marker-time";
            tm.textContent = fmtMarkerTime(mk.time);
            btn.appendChild(tm);

            btn.addEventListener("click", () => this.seekAndPlayClip(clip, mk.time));
            mkRow.appendChild(btn);
          }
          playerBox.appendChild(mkRow);
        }

        card.appendChild(playerBox);
      }

      // Footer Actions
      const footer = document.createElement("div");
      footer.className = "clip-card-footer";

      const leftActions = document.createElement("div");
      leftActions.className = "clip-card-actions";

      const loadBtn = document.createElement("button");
      loadBtn.type = "button";
      loadBtn.className = "btn btn-mini btn-accent";
      loadBtn.textContent = "🎛 Load into Decks";
      loadBtn.title = "Arm Deck A & Deck B with this clip's exact cues, variants & mixer settings";
      loadBtn.addEventListener("click", () => this.loadClipIntoDecks(clip));
      leftActions.appendChild(loadBtn);

      if (!streamUrl) {
        const renBtn = document.createElement("button");
        renBtn.type = "button";
        renBtn.className = "btn btn-mini btn-export";
        renBtn.textContent = "⚙ Render Audio";
        renBtn.title = "Load setup into decks and render WAV + MP3 for inline preview";
        renBtn.addEventListener("click", () => this.renderAudioForClip(clip, renBtn));
        leftActions.appendChild(renBtn);
      }

      footer.appendChild(leftActions);

      const downloads = document.createElement("div");
      downloads.className = "clip-card-downloads";
      if (clip.audioUrls?.wav) {
        const aWav = document.createElement("a");
        aWav.className = "btn btn-xs btn-export";
        aWav.href = `${clip.audioUrls.wav}?download=1`;
        aWav.textContent = "⬇ WAV";
        aWav.title = `Download lossless 48 kHz WAV (${fmtMb(clip.wavSizeBytes)})`;
        downloads.appendChild(aWav);
      }
      if (clip.audioUrls?.mp3) {
        const aMp3 = document.createElement("a");
        aMp3.className = "btn btn-xs btn-ghost";
        aMp3.href = `${clip.audioUrls.mp3}?download=1`;
        aMp3.textContent = "⬇ MP3";
        aMp3.title = `Download 320 kbps MP3 (${fmtMb(clip.mp3SizeBytes)})`;
        downloads.appendChild(aMp3);
      }
      footer.appendChild(downloads);

      card.appendChild(footer);

      // Inline Source Clips Mini-Mixer (exact trimmed slices used in this clip)
      if (clip.sources && (clip.sources.A || clip.sources.B)) {
        card.classList.add("has-sources");
        const sm = new ClipSourceMiniMixer(clip, this);
        this.sourceMixers.set(clip.id, sm);
        card.appendChild(sm.renderElement());
      }

      return card;
    }

    toggleClipPlay(clip) {
      const url = clip.audioUrls?.stream;
      if (!url) return;
      if (this.playingClipId === clip.id) {
        if (this.clipAudio.paused) {
          this.decks.A.pause();
          this.decks.B.pause();
          this.pauseAllSourceMixers();
          this.clipAudio.play().catch((err) => showToast(`Playback blocked: ${err.message}`));
        } else {
          this.clipAudio.pause();
        }
        this.updateClipPlayerUI();
        return;
      }

      this.decks.A.pause();
      this.decks.B.pause();
      this.pauseAllSourceMixers();
      this.playingClipId = clip.id;
      this.clipAudio.src = url;
      this.clipAudio.currentTime = 0;
      this.clipAudio.play().catch((err) => showToast(`Playback blocked: ${err.message}`));
      this.updateClipPlayerUI();
    }

    seekAndPlayClip(clip, targetSec) {
      const url = clip.audioUrls?.stream;
      if (!url) return;
      this.decks.A.pause();
      this.decks.B.pause();
      this.pauseAllSourceMixers();

      const seekNow = () => {
        const dur = Number.isFinite(this.clipAudio.duration) ? this.clipAudio.duration : clip.durationSec || 0;
        this.clipAudio.currentTime = clamp(targetSec, 0, Math.max(0, dur - 0.05));
        this.clipAudio.play().catch(() => {});
        this.updateClipPlayerUI();
      };

      if (this.playingClipId !== clip.id) {
        this.playingClipId = clip.id;
        this.clipAudio.src = url;
        this.clipAudio.addEventListener("loadedmetadata", seekNow, { once: true });
        this.clipAudio.load();
      } else {
        seekNow();
      }
    }

    updateClipPlayerUI(resetEnded = false) {
      const cards = document.querySelectorAll(".clip-card[data-clip-id]");
      for (const card of cards) {
        const cid = card.dataset.clipId;
        const isCurrent = cid === this.playingClipId;
        const isPlaying = isCurrent && !this.clipAudio.paused && !resetEnded;

        card.classList.toggle("playing", isPlaying);
        card.classList.toggle("loaded", cid === this.loadedClipId);

        const playBtn = card.querySelector('[data-role="play-btn"]');
        if (playBtn) {
          playBtn.classList.toggle("playing", isPlaying);
          playBtn.textContent = isPlaying ? "❚❚" : "▶";
        }

        const clip = this.clips.find((c) => c.id === cid);
        const dur =
          isCurrent && Number.isFinite(this.clipAudio.duration) && this.clipAudio.duration > 0
            ? this.clipAudio.duration
            : clip?.durationSec || 0;
        const cur = isCurrent ? (resetEnded ? 0 : this.clipAudio.currentTime || 0) : 0;
        const pct = dur > 0 ? clamp((cur / dur) * 100, 0, 100) : 0;

        const fill = card.querySelector('[data-role="fill"]');
        const head = card.querySelector('[data-role="head"]');
        const timeEl = card.querySelector('[data-role="time"]');
        if (fill) fill.style.width = `${pct.toFixed(2)}%`;
        if (head) head.style.left = `${pct.toFixed(2)}%`;
        if (timeEl) timeEl.textContent = `${fmtShortTime(cur)} / ${fmtShortTime(dur)}`;
      }
    }

    async loadClipIntoDecks(clip) {
      const ds = clip.deckState;
      if (!ds) {
        showToast("This clip has no saved deck settings");
        return;
      }

      this.pauseClipAudition();
      this.decks.A.pause();
      this.decks.B.pause();

      if (typeof ds.masterBpm === "number") {
        this.setMasterBpm(ds.masterBpm);
      }

      // Switch variants only when needed to avoid re-decoding 45 MB WAVs unnecessarily
      const loads = [];
      for (const id of ["A", "B"]) {
        const targetVid = ds[id]?.variantId;
        const d = this.decks[id];
        if (targetVid && d.currentVariant?.id !== targetVid && d.variants.some((v) => v.id === targetVid)) {
          loads.push(this.loadVariant(id, targetVid, false));
        }
      }
      if (loads.length) {
        showToast(`Loading variants for "${clip.title}"…`);
        await Promise.all(loads);
      }

      for (const id of ["A", "B"]) {
        if (ds[id]) this.decks[id].applyStateSnapshot(ds[id]);
      }

      if (ds.xfadeCurve) {
        this.xfadeCurve = ds.xfadeCurve;
        $("xfade-curve").value = ds.xfadeCurve;
      }
      if (typeof ds.crossfader === "number") {
        this.setCrossfader(ds.crossfader);
      }
      this.setMasterSlowedReverb({
        speed: typeof ds.masterSpeed === "number" ? ds.masterSpeed : 1.0,
        reverbMix: typeof ds.masterReverbMix === "number" ? ds.masterReverbMix : 0.0,
        reverbDecay: typeof ds.masterReverbDecay === "number" ? ds.masterReverbDecay : 3.2,
        reverbTone: typeof ds.masterReverbTone === "number" ? ds.masterReverbTone : 0.45,
      });

      this.syncBoth();
      this.loadedClipId = clip.id;
      this.updateClipPlayerUI();
      showToast(`Loaded "${clip.title}" into Decks A & B — press Space / Play Both to audition!`, 4200);
    }

    toggleClipComposer(forceShow = null) {
      const form = $("clip-composer");
      const show = forceShow !== null ? forceShow : form.classList.contains("hidden");
      form.classList.toggle("hidden", !show);
      if (show) {
        const titleIn = $("clip-title-input");
        if (!titleIn.value.trim()) {
          const aLbl = this.decks.A.getCueLabelForTime(this.decks.A.cuePoint);
          const bLbl = this.decks.B.getCueLabelForTime(this.decks.B.cuePoint);
          titleIn.value = `VHS ${aLbl} × Mai ${bLbl}`;
        }
        titleIn.focus();
        titleIn.select();
      }
    }

    async saveCurrentSetupAsClip(e) {
      e.preventDefault();
      const title = $("clip-title-input").value.trim();
      if (!title) return;

      const startMode = $("clip-start-mode").value;
      const endMode = $("clip-end-mode").value;
      const customDur = parseFloat($("clip-custom-dur").value) || 60;
      const renderAudio = $("clip-render-audio").checked;
      const rawSub = $("clip-subtitle-input").value.trim();

      const snapA = this.decks.A.getStateSnapshot(startMode);
      const snapB = this.decks.B.getStateSnapshot(startMode);
      const subtitle =
        rawSub ||
        `Deck A: ${snapA.cueLabel} (${fmtTime(snapA.cueSec)}) × Deck B: ${snapB.cueLabel} (${fmtTime(snapB.cueSec)}) @ ${this.masterBpm.toFixed(1)} BPM`;

      const keyTag = (this.decks.A.currentVariant?.keyLabel || "").split(" / ")[0] || "";
      const tags = [
        keyTag,
        `${(this.masterBpm * this.masterSpeed).toFixed(1)} BPM`,
        Math.abs(this.masterSpeed - 1.0) >= 0.005 ? `${this.masterSpeed.toFixed(2)}× Slowed` : "",
        this.masterReverbMix >= 0.01 ? `${Math.round(this.masterReverbMix * 100)}% Reverb` : "",
        this.xfadeCurve === "equal-power" ? "Equal-Power" : this.xfadeCurve,
      ].filter(Boolean);

      const markers = [{ label: "Start", time: 0.0, color: "#38bdf8" }];
      if (this.decks.A.buffer) {
        const aRem = (this.decks.A.buffer.duration - snapA.cueSec) / this.decks.A.playbackRate + snapA.entryDelay;
        if (aRem > 4 && aRem < 280) {
          markers.push({ label: "VHS Ends", time: Math.round(aRem * 100) / 100, color: "#2de2e6" });
        }
      }

      const submitBtn = $("btn-save-clip-submit");
      const statusEl = $("clip-composer-status");
      submitBtn.disabled = true;

      try {
        statusEl.textContent = "Saving clip metadata…";
        const createResp = await fetch("/api/clips", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            title,
            subtitle,
            tags,
            markers,
            deckState: {
              masterBpm: this.masterBpm,
              masterSpeed: Math.round(this.masterSpeed * 1000) / 1000,
              masterReverbMix: Math.round(this.masterReverbMix * 1000) / 1000,
              masterReverbDecay: Math.round(this.masterReverbDecay * 10) / 10,
              masterReverbTone: Math.round(this.masterReverbTone * 100) / 100,
              crossfader: Math.round(this.crossfader * 1000) / 1000,
              xfadeCurve: this.xfadeCurve,
              startMode,
              endMode,
              customDurationSec: endMode === "custom" ? customDur : null,
              A: snapA,
              B: snapB,
            },
          }),
        });
        if (!createResp.ok) {
          const err = await createResp.json().catch(() => ({}));
          throw new Error(err.detail || "Failed to create clip");
        }
        const { clip } = await createResp.json();

        if (renderAudio && (this.decks.A.buffer || this.decks.B.buffer)) {
          statusEl.textContent = "Rendering 48 kHz WAV…";
          const rendered = await this.renderCurrentMixToAudioBuffer({
            startMode,
            endMode,
            customDurationSec: customDur,
          });
          const wavBlob = encodeWav16(rendered);

          statusEl.textContent = "Saving WAV & encoding 320k MP3…";
          const upResp = await fetch(`/api/clips/${clip.id}/audio`, {
            method: "POST",
            headers: { "Content-Type": "audio/wav" },
            body: wavBlob,
          });
          if (!upResp.ok) {
            const err = await upResp.json().catch(() => ({}));
            throw new Error(err.detail || "Audio upload failed");
          }
        }

        await this.loadClips();
        $("clip-title-input").value = "";
        $("clip-subtitle-input").value = "";
        statusEl.textContent = "";
        this.toggleClipComposer(false);
        showToast(`Saved clip "${title}"${renderAudio ? " (WAV + MP3 ready)" : ""}!`, 4000);
      } catch (err) {
        console.error(err);
        statusEl.textContent = "";
        showToast(`Save clip failed: ${err.message}`, 5000);
      } finally {
        submitBtn.disabled = false;
      }
    }

    async renderAudioForClip(clip, btn) {
      btn.disabled = true;
      btn.textContent = "Rendering…";
      try {
        await this.loadClipIntoDecks(clip);
        const ds = clip.deckState || {};
        const rendered = await this.renderCurrentMixToAudioBuffer({
          startMode: "cue",
          endMode: ds.endMode || "mai-b92",
          customDurationSec: ds.customDurationSec || 60,
        });
        const wavBlob = encodeWav16(rendered);
        const upResp = await fetch(`/api/clips/${clip.id}/audio`, {
          method: "POST",
          headers: { "Content-Type": "audio/wav" },
          body: wavBlob,
        });
        if (!upResp.ok) throw new Error("Failed to save rendered audio");
        await this.loadClips();
        showToast(`Rendered WAV + MP3 for "${clip.title}"`);
      } catch (err) {
        showToast(`Render failed: ${err.message}`);
        btn.disabled = false;
        btn.textContent = "⚙ Render Audio";
      }
    }

    async handleDeleteClipClick(clip, btn) {
      if (this.clipDeleteConfirmId !== clip.id) {
        this.clipDeleteConfirmId = clip.id;
        btn.classList.add("confirming");
        btn.textContent = "Confirm?";
        clearTimeout(this.clipDeleteTimer);
        this.clipDeleteTimer = setTimeout(() => {
          if (this.clipDeleteConfirmId === clip.id) {
            this.clipDeleteConfirmId = null;
            btn.classList.remove("confirming");
            btn.textContent = "✕";
          }
        }, 3500);
        return;
      }

      clearTimeout(this.clipDeleteTimer);
      this.clipDeleteConfirmId = null;
      if (this.playingClipId === clip.id) {
        this.pauseClipAudition();
        this.playingClipId = null;
      }
      if (this.loadedClipId === clip.id) {
        this.loadedClipId = null;
      }

      try {
        const resp = await fetch(`/api/clips/${clip.id}`, { method: "DELETE" });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        await this.loadClips();
        showToast(`Deleted clip "${clip.title}"`);
      } catch (err) {
        showToast(`Delete failed: ${err.message}`);
      }
    }

    // ==================== SPECTRUM & ANIMATION LOOP ====================
    drawSpectrumAndMasterMeter() {
      const canvas = $("master-spectrum");
      const rect = canvas.getBoundingClientRect();
      if (rect.width > 10 && rect.height > 10) {
        const dpr = window.devicePixelRatio || 1;
        const w = Math.floor(rect.width * dpr);
        const h = Math.floor(rect.height * dpr);
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }
        const g = canvas.getContext("2d");
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        const W = rect.width;
        const H = rect.height;

        g.fillStyle = "#06080f";
        g.fillRect(0, 0, W, H);

        // Subtle horizontal dB grid
        g.strokeStyle = "rgba(255,255,255,0.05)";
        g.lineWidth = 1;
        for (let r = 1; r <= 3; r++) {
          const y = (H * r) / 4;
          g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke();
        }

        if (this.analyserL && this.analyserR) {
          this.analyserL.getByteFrequencyData(this.freqL);
          this.analyserR.getByteFrequencyData(this.freqR);

          const bars = 40;
          const barW = W / bars;
          for (let i = 0; i < bars; i++) {
            // Log-spaced bin mapping for musical frequency perspective
            const bin = Math.min(
              this.freqL.length - 1,
              Math.floor(Math.pow(i / bars, 1.55) * (this.freqL.length * 0.82))
            );
            const vL = this.freqL[bin] / 255;
            const vR = this.freqR[bin] / 255;

            const hL = vL * (H - 8);
            const hR = vR * (H - 8);
            const x = i * barW + 1;
            const halfW = Math.max(1.5, (barW - 2.5) * 0.5);

            // Left channel (Deck A cyan/magenta tint)
            g.fillStyle = "rgba(45, 226, 230, 0.85)";
            g.fillRect(x, H - hL, halfW, hL);

            // Right channel (Deck B coral/gold tint)
            g.fillStyle = "rgba(255, 138, 61, 0.85)";
            g.fillRect(x + halfW + 0.5, H - hR, halfW, hR);
          }

          // Stereo master peak meter (L top half, R bottom half)
          this.analyserL.getFloatTimeDomainData(this.timeL);
          this.analyserR.getFloatTimeDomainData(this.timeR);
          let pL = 0, pR = 0;
          for (let i = 0; i < this.timeL.length; i++) {
            const a = Math.abs(this.timeL[i]);
            const b = Math.abs(this.timeR[i]);
            if (a > pL) pL = a;
            if (b > pR) pR = b;
          }
          const maxP = Math.max(pL, pR);
          const db = gainToDb(maxP);
          $("master-peak-db").textContent = db < -60 ? "−∞ dB" : `${db.toFixed(1)} dB`;

          const mCanvas = $("master-meter");
          const mg = mCanvas.getContext("2d");
          const MW = mCanvas.width;
          const MH = mCanvas.height;
          mg.fillStyle = "#070910";
          mg.fillRect(0, 0, MW, MH);

          const mGrad = mg.createLinearGradient(0, 0, MW, 0);
          mGrad.addColorStop(0, "#22c55e");
          mGrad.addColorStop(0.75, "#eab308");
          mGrad.addColorStop(0.93, "#ff4757");
          mGrad.addColorStop(1, "#ff2e63");

          const nL = clamp((gainToDb(pL) + 48) / 48, 0, 1);
          const nR = clamp((gainToDb(pR) + 48) / 48, 0, 1);
          mg.fillStyle = mGrad;
          mg.fillRect(2, 2, (MW - 4) * nL, MH / 2 - 3);
          mg.fillRect(2, MH / 2 + 1, (MW - 4) * nR, MH / 2 - 3);
        }
      }
    }

    startAnimationLoop() {
      const tick = () => {
        for (const id of ["A", "B"]) {
          const d = this.decks[id];
          if (d.isPlaying) {
            d.updateReadouts();
            d.drawWaveform();
          }
          d.drawMeter();
        }
        this.drawSpectrumAndMasterMeter();
        if (this.playingClipId && !this.clipAudio.paused) {
          this.updateClipPlayerUI();
        }
        for (const sm of this.sourceMixers.values()) {
          if (sm.isPlaying) {
            sm.updateReadouts();
            sm.drawWaveforms();
          }
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    }

    // ==================== EVENT BINDINGS ====================
    bindUI() {
      // Master transport
      $("btn-play-both").addEventListener("click", () => this.togglePlayBoth());
      $("btn-cue-both").addEventListener("click", () => this.cueBoth());
      $("btn-sync-both").addEventListener("click", () => this.syncBoth());
      $("btn-master-bpm-dec").addEventListener("click", () => this.setMasterBpm(this.masterBpm - 0.5));
      $("btn-master-bpm-inc").addEventListener("click", () => this.setMasterBpm(this.masterBpm + 0.5));
      $("input-master-bpm").addEventListener("change", (e) => {
        const v = parseFloat(e.target.value);
        if (!Number.isNaN(v)) this.setMasterBpm(v);
      });

      // Capture
      $("btn-record-live").addEventListener("click", () => this.toggleRecordLive());
      $("btn-export-wav").addEventListener("click", () => this.exportOfflineWav());

      // Master volume & Soft Limiter
      $("master-vol").addEventListener("input", (e) => {
        this.masterVolDb = parseFloat(e.target.value);
        $("master-vol-val").textContent = `${this.masterVolDb.toFixed(1)} dB`;
        if (this.masterVolGain) {
          this.masterVolGain.gain.setTargetAtTime(dbToGain(this.masterVolDb), this.ctx.currentTime, 0.012);
        }
      });

      $("btn-limiter").addEventListener("click", (e) => {
        this.limiterOn = !this.limiterOn;
        e.target.classList.toggle("active", this.limiterOn);
        e.target.textContent = `Soft Limiter: ${this.limiterOn ? "ON" : "OFF"}`;
        this.rewireLimiter();
      });

      // Crossfader & curve
      $("crossfader").addEventListener("input", (e) => this.setCrossfader(parseFloat(e.target.value)));
      $("xfade-curve").addEventListener("change", (e) => {
        this.xfadeCurve = e.target.value;
        this.updateRoutingGains();
      });
      $("btn-snap-a").addEventListener("click", () => this.setCrossfader(0));
      $("btn-snap-mid").addEventListener("click", () => this.setCrossfader(0.5));
      $("btn-snap-b").addEventListener("click", () => this.setCrossfader(1));
      $("btn-autofade").addEventListener("click", () => this.triggerAutoFade(4.0));

      // Quick Harmonic Scenes
      $("scene-gb").addEventListener("click", () => this.applyScene("gb"));
      $("scene-f").addEventListener("click", () => this.applyScene("f"));
      $("scene-g").addEventListener("click", () => this.applyScene("g"));
      $("scene-dj").addEventListener("click", () => this.applyScene("dj"));

      // Master Slowed + Reverb controls
      $("master-speed").addEventListener("input", (e) => this.setMasterSpeed(parseFloat(e.target.value)));
      $("master-reverb").addEventListener("input", (e) => this.setMasterReverbMix(parseFloat(e.target.value) / 100));
      $("master-reverb-decay").addEventListener("input", (e) => this.setMasterReverbDecay(parseFloat(e.target.value)));
      $("master-reverb-tone").addEventListener("input", (e) => this.setMasterReverbTone(parseFloat(e.target.value) / 100));
      document.querySelectorAll(".slowed-card .slowed-preset-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          this.setMasterSlowedReverb({
            speed: parseFloat(btn.dataset.speed),
            reverbMix: parseFloat(btn.dataset.rev) / 100,
            reverbDecay: parseFloat(btn.dataset.decay),
          });
          showToast(`Main Mix: ${btn.textContent} (${parseFloat(btn.dataset.speed).toFixed(2)}× · ${btn.dataset.rev}% reverb)`);
        });
      });

      // Short Mixes & Clips Composer
      $("btn-toggle-clip-composer").addEventListener("click", () => this.toggleClipComposer());
      $("btn-cancel-clip-composer").addEventListener("click", () => this.toggleClipComposer(false));
      $("clip-end-mode").addEventListener("change", (e) => {
        $("clip-custom-dur-wrap").classList.toggle("hidden", e.target.value !== "custom");
      });
      $("clip-composer").addEventListener("submit", (e) => this.saveCurrentSetupAsClip(e));

      // Bind Deck A & Deck B controls
      for (const id of ["A", "B"]) this.bindDeckUI(id);

      // Delay bar preset buttons
      document.querySelectorAll(".delay-bar-btn").forEach((btn) => {
        btn.addEventListener("click", () => {
          const id = btn.dataset.deck;
          const bars = parseFloat(btn.dataset.bars);
          const barSec = (4 * 60) / (this.masterBpm || 104.5);
          const sec = clamp(Math.round(bars * barSec * 20) / 20, 0, 30);
          const d = this.decks[id];
          d.entryDelay = sec;
          $(`${id}-delay`).value = sec.toFixed(2);
          d.updateReadouts();
        });
      });

      // Double-click ANY slider to reset to its data-default
      document.querySelectorAll('input[type="range"][data-default]').forEach((sl) => {
        sl.addEventListener("dblclick", () => {
          sl.value = sl.dataset.default;
          sl.dispatchEvent(new Event("input", { bubbles: true }));
        });
      });

      // Keyboard Shortcuts
      window.addEventListener("keydown", (e) => {
        const tag = (e.target?.tagName || "").toLowerCase();
        if (tag === "input" || tag === "select" || tag === "textarea") return;

        if (e.code === "Space") {
          e.preventDefault();
          this.togglePlayBoth();
        } else if (e.key === "q" || e.key === "Q") {
          e.preventDefault();
          this.decks.A.togglePlay();
        } else if (e.key === "w" || e.key === "W") {
          e.preventDefault();
          this.decks.B.togglePlay();
        } else if (e.key === "1") {
          e.preventDefault();
          $(`A-kill-low`).click();
        } else if (e.key === "2") {
          e.preventDefault();
          $(`B-kill-low`).click();
        } else if (e.key === "ArrowLeft") {
          e.preventDefault();
          this.setCrossfader(this.crossfader - 0.05);
        } else if (e.key === "ArrowRight") {
          e.preventDefault();
          this.setCrossfader(this.crossfader + 0.05);
        }
      });

      // Redraw HiDPI waveforms on resize
      window.addEventListener("resize", () => {
        this.decks.A.drawWaveform();
        this.decks.B.drawWaveform();
        for (const sm of this.sourceMixers.values()) sm.drawWaveforms();
      });
    }

    bindDeckUI(id) {
      const d = this.decks[id];

      // Preset switcher & file picker & drag-and-drop
      $(`${id}-preset`).addEventListener("change", (e) => this.loadVariant(id, e.target.value, false));
      $(`${id}-file`).addEventListener("change", (e) => {
        if (e.target.files?.[0]) this.loadLocalFile(id, e.target.files[0]);
      });

      const dropzone = $(`${id}-dropzone`);
      ["dragenter", "dragover"].forEach((ev) =>
        dropzone.addEventListener(ev, (e) => {
          e.preventDefault();
          dropzone.classList.add("dragover");
        })
      );
      ["dragleave", "drop"].forEach((ev) =>
        dropzone.addEventListener(ev, (e) => {
          e.preventDefault();
          dropzone.classList.remove("dragover");
        })
      );
      dropzone.addEventListener("drop", (e) => {
        const f = e.dataTransfer?.files?.[0];
        if (f) this.loadLocalFile(id, f);
      });

      // Interactive waveform click & drag scrubbing
      const canvas = $(`${id}-waveform`);
      const scrubToEvent = (e) => {
        if (!d.buffer) return;
        const rect = canvas.getBoundingClientRect();
        const frac = clamp((e.clientX - rect.left) / rect.width, 0, 1);
        d.seek(frac * d.buffer.duration);
      };
      canvas.addEventListener("pointerdown", (e) => {
        d.isScrubbing = true;
        canvas.setPointerCapture(e.pointerId);
        scrubToEvent(e);
      });
      canvas.addEventListener("pointermove", (e) => {
        if (d.isScrubbing) scrubToEvent(e);
      });
      canvas.addEventListener("pointerup", () => { d.isScrubbing = false; });
      canvas.addEventListener("pointercancel", () => { d.isScrubbing = false; });

      // Transport
      $(`${id}-play`).addEventListener("click", () => d.togglePlay());
      $(`${id}-cue`).addEventListener("click", () => d.jumpToCue(true));
      $(`${id}-set-cue`).addEventListener("click", () => d.setCueHere());

      // Loop
      $(`${id}-loop-toggle`).addEventListener("click", () => d.toggleLoop());
      $(`${id}-loop-bars`).addEventListener("change", (e) => d.setLoopBars(parseInt(e.target.value, 10)));

      // Millisecond Nudge
      $(`${id}-nudge-neg`).addEventListener("click", () => d.nudge(-20));
      $(`${id}-nudge-pos`).addEventListener("click", () => d.nudge(+20));
      $(`${id}-nudge-val`).addEventListener("click", () => {
        d.nudgeTotalMs = 0;
        d.updateReadouts();
      });

      // Tempo & Pitch
      $(`${id}-base-bpm`).addEventListener("change", (e) => {
        const v = parseFloat(e.target.value);
        if (!Number.isNaN(v) && v >= 60 && v <= 180) {
          d.baseBpm = v;
          d.updateReadouts();
          d.drawWaveform();
        }
      });
      $(`${id}-tap-bpm`).addEventListener("click", () => d.handleTapBpm());
      $(`${id}-sync`).addEventListener("click", () => d.syncToMaster());
      $(`${id}-speed`).addEventListener("input", (e) => d.setPlaybackRate(parseFloat(e.target.value)));

      // Backend Rubberband Key-Shift & Demucs Stems
      $(`${id}-apply-keyshift`).addEventListener("click", () => this.applyBackendKeyShift(id));
      $(`${id}-split-stems`).addEventListener("click", () => this.triggerStemSeparation(id));

      // Mix Entry Delay
      $(`${id}-delay`).addEventListener("input", (e) => {
        d.entryDelay = parseFloat(e.target.value);
        d.updateReadouts();
      });

      // 3-Band EQ & Instant Kills
      for (const [band, prop] of [["high", "eqHigh"], ["mid", "eqMid"], ["low", "eqLow"]]) {
        $(`${id}-eq-${band}`).addEventListener("input", (e) => {
          d[prop] = parseFloat(e.target.value);
          $(`${id}-eq-${band}-val`).textContent = d[prop].toFixed(1);
          d.applyEq();
        });
      }

      for (const [band, prop] of [["high", "killHigh"], ["mid", "killMid"], ["low", "killLow"]]) {
        $(`${id}-kill-${band}`).addEventListener("click", (e) => {
          d[prop] = !d[prop];
          e.target.classList.toggle("killed", d[prop]);
          d.applyEq();
        });
      }

      // Bipolar DJ Filter & Resonance Q
      $(`${id}-filter`).addEventListener("input", (e) => {
        d.filterPos = parseFloat(e.target.value);
        const lbl = $(`${id}-filter-val`);
        if (Math.abs(d.filterPos) < 1) lbl.textContent = "FLAT";
        else if (d.filterPos < 0) lbl.textContent = `LPF ${Math.abs(d.filterPos)}%`;
        else lbl.textContent = `HPF ${d.filterPos}%`;
        d.applyFilter();
      });
      $(`${id}-filter-q`).addEventListener("input", (e) => {
        d.filterQ = parseFloat(e.target.value);
        $(`${id}-filter-q-val`).textContent = d.filterQ.toFixed(1);
        d.applyFilter();
      });

      // Space Reverb Send
      $(`${id}-reverb`).addEventListener("input", (e) => {
        const pct = parseFloat(e.target.value);
        d.reverbSend = pct / 100;
        $(`${id}-reverb-val`).textContent = `${Math.round(pct)}%`;
        d.applyOutput();
      });

      // Gain, Pan, Mute, Solo
      $(`${id}-gain`).addEventListener("input", (e) => {
        d.gainDb = parseFloat(e.target.value);
        $(`${id}-gain-val`).textContent = d.gainDb.toFixed(1);
        d.applyOutput();
      });
      $(`${id}-pan`).addEventListener("input", (e) => {
        d.pan = parseFloat(e.target.value);
        const lbl = $(`${id}-pan-val`);
        if (Math.abs(d.pan) < 0.03) lbl.textContent = "C";
        else lbl.textContent = d.pan < 0 ? `L${Math.round(-d.pan * 100)}` : `R${Math.round(d.pan * 100)}`;
        d.applyOutput();
      });
      $(`${id}-mute`).addEventListener("click", (e) => {
        d.muted = !d.muted;
        e.target.classList.toggle("active", d.muted);
        this.updateRoutingGains();
      });
      $(`${id}-solo`).addEventListener("click", (e) => {
        d.solo = !d.solo;
        e.target.classList.toggle("active", d.solo);
        this.updateRoutingGains();
      });
    }
  }

  window.addEventListener("DOMContentLoaded", () => {
    window.__mixer = new DualDeckMixer();
  });
})();
