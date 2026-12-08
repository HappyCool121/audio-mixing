/* Encapsulated N-Source DeckEngine with Waveform Range Cutting & A/THRU/B Crossfader Assign */

import {
  DECK_DOT_COUNT,
  clamp,
  computePeaks,
  dbToGain,
  fmtShortTime,
  fmtTime,
  gainToDb,
  rebaseCuesForSlice,
  sliceAudioBuffer,
} from "./audio-utils.js";
import {
  ICONS,
  bindPillSliders,
  drawSegmentedMeter,
  getThemePalette,
  initLedEqCol,
  showToast,
  syncAllPillSliders,
  syncLedEqCol,
  syncPillSlider,
} from "./ui-widgets.js";

export class DeckEngine {
  constructor({ uid, index, colorIdx, tab, app, xfadeAssign = "THRU" }) {
    this.uid = uid;
    this.index = index;
    this.colorIdx = colorIdx % DECK_DOT_COUNT;
    this.tab = tab;
    this.app = app;

    // Crossfader routing ("A" | "THRU" | "B")
    this.xfadeAssign = xfadeAssign;

    // Audio & source metadata
    this.buffer = null;
    this.peaks = null;
    this.source = null;
    this.isPlaying = false;
    this.position = 0;
    this.startOffset = 0;
    this.startedAtCtxTime = 0;

    this.sourceType = "empty"; // "empty" | "variant" | "slice" | "local"
    this.currentVariant = null;
    this.trackKey = "A"; // Catalog track ("A"=VHS, "B"=Mai) for R3 / Demucs
    this.title = "Empty Deck";
    this.keyLabel = "Drop audio or pick a source";
    this.semitones = 0;
    this.sliceFile = null;
    this.sliceUrl = null;
    this.sectionRange = "";
    this.sliceDirty = false; // True when in-memory slice/local buffer needs upload on Save Tab

    this.baseBpm = 104.5;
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

    // Cut range selection state
    this.cutMode = false;
    this.cutIn = null;
    this.cutOut = null;

    // Channel strip params
    this.eqLow = 0;
    this.eqMid = 0;
    this.eqHigh = 0;
    this.killLow = false;
    this.killMid = false;
    this.killHigh = false;
    this.filterPos = 0;
    this.filterQ = 2.2;
    this.reverbSend = 0;
    this.gainDb = 0;
    this.pan = 0;
    this.muted = false;
    this.solo = false;

    this.tapTimes = [];
    this.meterPeak = 0;
    this.meterHold = 0;
    this.meterHoldFrames = 0;

    this.nodes = null;
    this.rootEl = null;
    this._dragMode = null; // null | "scrub" | "cut-new" | "cut-in" | "cut-out"
    this._cutAnchor = 0;
    this._onDocClick = null;
  }

  q(sel) {
    return this.rootEl?.querySelector(sel) || null;
  }

  initNodes(ctx, masterSum, reverbInput) {
    if (this.nodes) return;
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
    const now = t ?? this.app.ctx.currentTime;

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

    if (this.killMid) {
      eqMid.gain.setTargetAtTime(-36, now, 0.01);
      eqMid.Q.setTargetAtTime(0.65, now, 0.01);
    } else {
      eqMid.gain.setTargetAtTime(this.eqMid, now, 0.012);
      eqMid.Q.setTargetAtTime(1.0, now, 0.01);
    }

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
    const now = t ?? this.app.ctx.currentTime;
    const pos = this.filterPos;

    if (Math.abs(pos) < 1) {
      djFilter.type = "peaking";
      djFilter.gain.setTargetAtTime(0, now, 0.015);
    } else if (pos < 0) {
      const amt = Math.abs(pos) / 100;
      const freq = 18000 * Math.pow(110 / 18000, amt);
      djFilter.type = "lowpass";
      djFilter.frequency.setTargetAtTime(freq, now, 0.015);
      djFilter.Q.setTargetAtTime(this.filterQ, now, 0.015);
    } else {
      const amt = pos / 100;
      const freq = 28 * Math.pow(7800 / 28, amt);
      djFilter.type = "highpass";
      djFilter.frequency.setTargetAtTime(freq, now, 0.015);
      djFilter.Q.setTargetAtTime(this.filterQ, now, 0.015);
    }
  }

  applyOutput(t) {
    if (!this.nodes) return;
    const now = t ?? this.app.ctx.currentTime;
    this.nodes.trimGain.gain.setTargetAtTime(dbToGain(this.gainDb), now, 0.012);
    this.nodes.panner.pan.setTargetAtTime(this.pan, now, 0.012);
    this.nodes.revSendGain.gain.setTargetAtTime(this.reverbSend * 0.85, now, 0.015);
    this.tab.updateRoutingGains(now);
  }

  // ==================== DOM BUILDER ====================
  renderElement() {
    const sec = document.createElement("section");
    sec.className = "deck";
    sec.dataset.deckUid = this.uid;
    this.rootEl = sec;

    const num = this.index + 1;
    const keyHint = num <= 4 ? ["Q", "W", "E", "R"][num - 1] : "";
    const killHint = num <= 4 ? ` [Key: ${num}]` : "";

    sec.innerHTML = `
      <div class="deck-header">
        <div class="deck-head-top">
          <div class="deck-id-block">
            <span class="deck-badge">
              <span class="id-dot id-dot-${this.colorIdx}"></span>
              <span data-role="deck-num">DECK ${num}</span>
            </span>
            <div class="track-titles">
              <h2 data-role="title">${this.title}</h2>
              <span class="track-badge" data-role="key-badge">${this.keyLabel}</span>
            </div>
          </div>
          <div class="deck-head-right">
            <div class="seg-track xfade-assign-seg" title="Crossfader bus assignment: A (left), THRU (bypass crossfader), B (right)">
              <button type="button" class="seg-btn${this.xfadeAssign === "A" ? " active" : ""}" data-xfade="A">A</button>
              <button type="button" class="seg-btn${this.xfadeAssign === "THRU" ? " active" : ""}" data-xfade="THRU">THRU</button>
              <button type="button" class="seg-btn${this.xfadeAssign === "B" ? " active" : ""}" data-xfade="B">B</button>
            </div>
            <button type="button" class="btn btn-xs btn-ghost btn-remove-deck" data-role="remove-deck" title="Remove this source from tab">
              ${ICONS.close}
            </button>
          </div>
        </div>

        <div class="deck-load-actions">
          <select class="preset-select" data-role="preset" title="Select catalog variant, custom key-shift, or separated stem" aria-label="Source Preset"></select>
          <label class="btn btn-mini btn-secondary file-btn" title="Load local audio file (or drag &amp; drop onto waveform)">
            ${ICONS.folder}
            <span>Load…</span>
            <input type="file" accept="audio/*" data-role="file" hidden />
          </label>
          <button type="button" class="btn btn-mini btn-secondary btn-stem" data-role="split-stems" title="Separate Vocals &amp; Instrumental via Demucs">
            ${ICONS.stems}
            <span>Stems</span>
          </button>
        </div>
      </div>

      <div class="waveform-wrap" data-role="dropzone">
        <canvas class="waveform-canvas" data-role="waveform"></canvas>
        <div class="waveform-overlay">
          <span class="time-readout" data-role="time">0:00.00 / 0:00.00</span>
          <span class="loop-badge hidden" data-role="loop-badge">LOOP 4 BARS</span>
          <span class="cue-readout" data-role="cue-readout">CUE 0:00.00</span>
        </div>
        <div class="drop-hint">Drop audio file onto Deck ${num}</div>
      </div>

      <div class="cut-bar" data-role="cut-bar">
        <div class="cut-bar-left">
          <button type="button" class="btn btn-xs btn-secondary btn-cut-mode" data-role="cut-mode" title="Toggle waveform drag-to-cut selection (or hold Shift + drag anytime)">
            ${ICONS.scissors}<span>Cut</span>
          </button>
          <button type="button" class="btn btn-xs btn-secondary" data-role="cut-in" title="Set Cut In at current playhead">In</button>
          <button type="button" class="btn btn-xs btn-secondary" data-role="cut-out" title="Set Cut Out at current playhead">Out</button>
          <div class="cut-snaps">
            <button type="button" class="cut-snap-btn" data-cut-bars="4" title="Select 4 bars from In/Playhead">+4b</button>
            <button type="button" class="cut-snap-btn" data-cut-bars="8" title="Select 8 bars from In/Playhead">+8b</button>
            <button type="button" class="cut-snap-btn" data-cut-bars="16" title="Select 16 bars from In/Playhead">+16b</button>
            <button type="button" class="cut-snap-btn" data-cut-bars="end" title="Select from In/Playhead to track end">End</button>
          </div>
          <span class="cut-readout" data-role="cut-readout">Shift+drag or In/Out</span>
          <button type="button" class="btn btn-xs btn-ghost hidden" data-role="cut-clear" title="Clear cut selection">${ICONS.close}</button>
        </div>
        <div class="cut-bar-right">
          <button type="button" class="btn btn-xs btn-elevated" data-role="cut-new-tab" title="Slice selected range (or Cue → End) into a brand-new Mixer Tab">
            ${ICONS.scissors}<span>Cut → New Tab</span>
          </button>
          <div class="send-menu-wrap">
            <button type="button" class="btn btn-xs btn-secondary" data-role="cut-send-btn" title="Send sliced clip into an existing open tab">
              ${ICONS.send}<span>Send</span>${ICONS.chevron}
            </button>
            <div class="send-menu-popover hidden" data-role="send-menu"></div>
          </div>
        </div>
      </div>

      <div class="hotcues-row" data-role="hotcues"></div>

      <div class="panel-row transport-row">
        <div class="btn-group">
          <button type="button" class="btn btn-cta btn-deck-play" data-role="play" title="Play / Pause Deck ${num}${keyHint ? ` (${keyHint})` : ""}">
            ${ICONS.play}<span>Play</span>
          </button>
          <button type="button" class="btn btn-secondary btn-cue" data-role="cue" title="Jump to Cue &amp; Pause">Cue</button>
          <button type="button" class="btn btn-ghost" data-role="set-cue" title="Set Cue at current playhead">Set Cue</button>
        </div>

        <div class="loop-group">
          <button type="button" class="btn btn-mini btn-secondary btn-loop" data-role="loop-toggle" title="Toggle beat-synced loop from current beat">
            ${ICONS.loop}<span>Loop</span>
          </button>
          <select class="mini-select" data-role="loop-bars" title="Loop length in bars" aria-label="Loop Bars">
            <option value="2">2 Bars</option>
            <option value="4" selected>4 Bars</option>
            <option value="8">8 Bars</option>
            <option value="16">16 Bars</option>
          </select>
        </div>

        <div class="nudge-group">
          <button type="button" class="btn btn-xs btn-nudge" data-role="nudge-neg" title="Nudge playhead -20ms">−20ms</button>
          <span class="nudge-readout" data-role="nudge-val" title="Click to clear nudge counter">0ms</span>
          <button type="button" class="btn btn-xs btn-nudge" data-role="nudge-pos" title="Nudge playhead +20ms">+20ms</button>
        </div>
      </div>

      <div class="panel-grid-2">
        <div class="subpanel">
          <div class="subpanel-head">
            <span class="micro-label">TEMPO</span>
            <span class="eff-readout" data-role="eff-bpm">104.50 BPM · +0.00st</span>
          </div>
          <div class="inline-row">
            <label class="inline-field">
              <span>Base</span>
              <input type="number" step="0.1" min="60" max="180" value="104.5" class="num-input sm-input" data-role="base-bpm" />
            </label>
            <button type="button" class="btn btn-mini btn-secondary" data-role="tap-bpm" title="Tap repeatedly to measure BPM">Tap</button>
            <button type="button" class="btn btn-mini btn-elevated" data-role="sync" title="Sync deck to tab Master BPM">Sync</button>
          </div>
          <div class="slider-row">
            <span class="s-lbl">Speed</span>
            <div class="pill-slider">
              <span class="pill-fill"></span>
              <input type="range" min="0.72" max="1.15" step="0.001" value="1.000" data-default="1.000" data-role="speed" aria-label="Speed" />
            </div>
            <span class="s-val" data-role="speed-val">1.000×</span>
          </div>
          <div class="inline-row keyshift-row">
            <span class="s-lbl">Key-Shift</span>
            <input type="number" step="1" min="-6" max="6" value="0" class="num-input xs-input" data-role="keyshift-st" title="Semitones from original key (-6 to +6)" />
            <span class="unit">st</span>
            <button type="button" class="btn btn-mini btn-elevated btn-rb" data-role="apply-keyshift" title="Render formant-preserved key shift via Rubberband R3">Apply R3</button>
          </div>
        </div>

        <div class="subpanel">
          <div class="subpanel-head">
            <span class="micro-label">ENTRY DELAY</span>
            <span class="eff-readout" data-role="delay-val">0.00s · 0.0b</span>
          </div>
          <div class="slider-row">
            <div class="pill-slider">
              <span class="pill-fill"></span>
              <input type="range" min="0" max="30" step="0.05" value="0" data-default="0" data-role="delay" aria-label="Entry Delay" />
            </div>
          </div>
          <div class="seg-track delay-presets">
            <button type="button" class="seg-btn delay-bar-btn active" data-bars="0">0b</button>
            <button type="button" class="seg-btn delay-bar-btn" data-bars="4">4b</button>
            <button type="button" class="seg-btn delay-bar-btn" data-bars="8">8b</button>
            <button type="button" class="seg-btn delay-bar-btn" data-bars="16">16b</button>
          </div>
          <div class="subpanel-hint">Delays start on <strong>Play All</strong> &amp; <strong>Export WAV</strong></div>
        </div>
      </div>

      <div class="channel-strip">
        <div class="strip-col eq-col">
          <div class="subpanel-head">
            <span class="micro-label">3-BAND EQ</span>
            <span class="micro-hint">Isolator</span>
          </div>
          <div class="deck-led-eq">
            <div class="led-eq-col led-eq-col--compact" data-band="low" data-dots="13">
              <span class="led-eq-val" data-role="eq-low-val">0.0</span>
              <div class="led-eq-track">
                <div class="led-eq-dots"></div>
                <div class="led-eq-thumb"></div>
                <input type="range" min="-24" max="12" step="0.5" value="0" data-default="0" data-role="eq-low" aria-label="Low EQ" />
              </div>
              <span class="led-eq-freq">250 Hz</span>
              <button type="button" class="btn-kill" data-role="kill-low" title="Kill Low (250 Hz)${killHint}">LOW</button>
            </div>
            <div class="led-eq-col led-eq-col--compact" data-band="mid" data-dots="13">
              <span class="led-eq-val" data-role="eq-mid-val">0.0</span>
              <div class="led-eq-track">
                <div class="led-eq-dots"></div>
                <div class="led-eq-thumb"></div>
                <input type="range" min="-24" max="12" step="0.5" value="0" data-default="0" data-role="eq-mid" aria-label="Mid EQ" />
              </div>
              <span class="led-eq-freq">1.1 kHz</span>
              <button type="button" class="btn-kill" data-role="kill-mid" title="Kill Mid (1.1 kHz)">MID</button>
            </div>
            <div class="led-eq-col led-eq-col--compact" data-band="high" data-dots="13">
              <span class="led-eq-val" data-role="eq-high-val">0.0</span>
              <div class="led-eq-track">
                <div class="led-eq-dots"></div>
                <div class="led-eq-thumb"></div>
                <input type="range" min="-24" max="12" step="0.5" value="0" data-default="0" data-role="eq-high" aria-label="High EQ" />
              </div>
              <span class="led-eq-freq">4.5 kHz</span>
              <button type="button" class="btn-kill" data-role="kill-high" title="Kill High (4.5 kHz)">HI</button>
            </div>
          </div>
        </div>

        <div class="strip-col fx-col">
          <span class="micro-label">FILTER &amp; SPACE</span>
          <div class="slider-row">
            <span class="s-lbl">Filter</span>
            <div class="pill-slider pill-slider--bipolar">
              <span class="pill-center-tick"></span>
              <span class="pill-fill"></span>
              <span class="pill-thumb"></span>
              <input type="range" min="-100" max="100" step="1" value="0" data-default="0" data-role="filter" aria-label="Filter" />
            </div>
            <span class="s-val" data-role="filter-val">FLAT</span>
          </div>
          <div class="slider-row">
            <span class="s-lbl">Res Q</span>
            <div class="pill-slider">
              <span class="pill-fill"></span>
              <input type="range" min="0.7" max="10" step="0.1" value="2.2" data-default="2.2" data-role="filter-q" aria-label="Resonance Q" />
            </div>
            <span class="s-val" data-role="filter-q-val">2.2</span>
          </div>
          <div class="slider-row">
            <span class="s-lbl">Reverb</span>
            <div class="pill-slider">
              <span class="pill-fill"></span>
              <input type="range" min="0" max="100" step="1" value="0" data-default="0" data-role="reverb" aria-label="Reverb Send" />
            </div>
            <span class="s-val" data-role="reverb-val">0%</span>
          </div>
        </div>

        <div class="strip-col out-col">
          <span class="micro-label">OUTPUT &amp; METER</span>
          <div class="slider-row">
            <span class="s-lbl">Gain</span>
            <div class="pill-slider pill-slider--lg">
              <span class="pill-fill"></span>
              <span class="pill-icon" aria-hidden="true">${ICONS.speaker}</span>
              <input type="range" min="-24" max="12" step="0.5" value="0" data-default="0" data-role="gain" aria-label="Gain" />
            </div>
            <span class="s-val" data-role="gain-val">0.0</span>
          </div>
          <div class="slider-row">
            <span class="s-lbl">Pan</span>
            <div class="pill-slider pill-slider--bipolar">
              <span class="pill-center-tick"></span>
              <span class="pill-fill"></span>
              <span class="pill-thumb"></span>
              <input type="range" min="-1" max="1" step="0.02" value="0" data-default="0" data-role="pan" aria-label="Pan" />
            </div>
            <span class="s-val" data-role="pan-val">C</span>
          </div>
          <div class="mute-meter-row">
            <button type="button" class="btn btn-xs btn-mute" data-role="mute" title="Mute Deck">M</button>
            <button type="button" class="btn btn-xs btn-solo" data-role="solo" title="Solo Deck">S</button>
            <canvas class="peak-meter" data-role="meter" width="128" height="16"></canvas>
          </div>
        </div>
      </div>
    `;

    this.populatePresetDropdown();
    this.bindUI();
    return sec;
  }

  updateIndexDisplay(newIndex) {
    this.index = newIndex;
    const num = newIndex + 1;
    const badge = this.q('[data-role="deck-num"]');
    if (badge) badge.textContent = `DECK ${num}`;
    const drop = this.q(".drop-hint");
    if (drop) drop.textContent = `Drop audio file onto Deck ${num}`;
  }

  populatePresetDropdown(selectedId = null) {
    const sel = this.q('[data-role="preset"]');
    if (!sel) return;
    const library = this.app.manifest?.library || [];
    const curVal = selectedId || this.currentVariant?.id || "";
    sel.innerHTML = "";

    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent =
      this.sourceType === "slice"
        ? `Trimmed Slice: ${this.title}`
        : this.sourceType === "local"
          ? `Local File: ${this.title}`
          : "Select catalog variant or stem…";
    sel.appendChild(placeholder);

    for (const track of library) {
      const og = document.createElement("optgroup");
      og.label = `${track.artist} — ${track.title}`;
      for (const v of track.variants || []) {
        const opt = document.createElement("option");
        opt.value = v.id;
        opt.textContent = v.label;
        og.appendChild(opt);
      }
      sel.appendChild(og);
    }

    if (curVal && this.app.findVariantById(curVal)) {
      sel.value = curVal;
    } else {
      sel.value = "";
    }
  }

  bindUI() {
    this.rootEl.querySelectorAll(".led-eq-col").forEach(initLedEqCol);
    bindPillSliders(this.rootEl);

    // Crossfader assignment A | THRU | B
    this.rootEl.querySelectorAll("[data-xfade]").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.setXfadeAssign(btn.dataset.xfade);
        this.tab.markDirty();
      });
    });

    // Remove deck
    this.q('[data-role="remove-deck"]').addEventListener("click", () => {
      this.tab.removeDeck(this.uid);
    });

    // Variant preset select
    this.q('[data-role="preset"]').addEventListener("change", (e) => {
      if (e.target.value) {
        this.loadVariant(e.target.value, false);
        this.tab.markDirty();
      }
    });

    // Local file picker & drag-and-drop
    this.q('[data-role="file"]').addEventListener("change", (e) => {
      if (e.target.files?.[0]) {
        this.loadLocalFile(e.target.files[0]);
        e.target.value = "";
      }
    });

    const dropzone = this.q('[data-role="dropzone"]');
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
      if (f) this.loadLocalFile(f);
    });

    // Waveform scrubbing + Cut Mode / Shift+Drag selection
    const canvas = this.q('[data-role="waveform"]');
    const clientXToSec = (clientX) => {
      const rect = canvas.getBoundingClientRect();
      const frac = clamp((clientX - rect.left) / rect.width, 0, 1);
      return frac * (this.buffer ? this.buffer.duration : 0);
    };

    canvas.addEventListener("pointerdown", (e) => {
      if (!this.buffer) return;
      canvas.setPointerCapture(e.pointerId);
      const sec = clientXToSec(e.clientX);
      const rect = canvas.getBoundingClientRect();
      const px = e.clientX - rect.left;

      // Check if grabbing existing cut edge handle
      if (this.hasCutRange()) {
        const inPx = (this.cutIn / this.buffer.duration) * rect.width;
        const outPx = (this.cutOut / this.buffer.duration) * rect.width;
        if (Math.abs(px - inPx) <= 8) {
          this._dragMode = "cut-in";
          return;
        }
        if (Math.abs(px - outPx) <= 8) {
          this._dragMode = "cut-out";
          return;
        }
      }

      if (this.cutMode || e.shiftKey) {
        this._dragMode = "cut-new";
        this._cutAnchor = sec;
        this.cutIn = sec;
        this.cutOut = sec;
        this.updateCutUI();
        this.drawWaveform();
      } else {
        this._dragMode = "scrub";
        this.seek(sec);
      }
    });

    canvas.addEventListener("pointermove", (e) => {
      if (!this._dragMode || !this.buffer) return;
      const sec = clientXToSec(e.clientX);
      if (this._dragMode === "scrub") {
        this.seek(sec);
      } else if (this._dragMode === "cut-new") {
        this.cutIn = Math.min(this._cutAnchor, sec);
        this.cutOut = Math.max(this._cutAnchor, sec);
        this.updateCutUI();
        this.drawWaveform();
      } else if (this._dragMode === "cut-in") {
        this.cutIn = clamp(sec, 0, Math.max(0, (this.cutOut ?? this.buffer.duration) - 0.15));
        this.updateCutUI();
        this.drawWaveform();
      } else if (this._dragMode === "cut-out") {
        this.cutOut = clamp(sec, Math.min(this.buffer.duration, (this.cutIn ?? 0) + 0.15), this.buffer.duration);
        this.updateCutUI();
        this.drawWaveform();
      }
    });

    const endPointer = () => {
      if (this._dragMode === "cut-new" && this.buffer) {
        if ((this.cutOut ?? 0) - (this.cutIn ?? 0) < 0.2) {
          // Tiny click in Cut Mode sets Cut In cleanly
          this.cutOut = null;
        }
        this.updateCutUI();
        this.drawWaveform();
      }
      this._dragMode = null;
    };
    canvas.addEventListener("pointerup", endPointer);
    canvas.addEventListener("pointercancel", endPointer);

    // Cut Bar controls
    this.q('[data-role="cut-mode"]').addEventListener("click", () => {
      this.cutMode = !this.cutMode;
      this.q('[data-role="cut-mode"]').classList.toggle("active", this.cutMode);
      this.q('[data-role="dropzone"]').classList.toggle("cut-mode-active", this.cutMode);
    });

    this.q('[data-role="cut-in"]').addEventListener("click", () => {
      if (!this.buffer) return;
      const cur = this.getCurrentPosition();
      this.cutIn = cur;
      if (this.cutOut !== null && this.cutOut <= this.cutIn + 0.1) {
        this.cutOut = this.buffer.duration;
      }
      this.updateCutUI();
      this.drawWaveform();
    });

    this.q('[data-role="cut-out"]').addEventListener("click", () => {
      if (!this.buffer) return;
      const cur = this.getCurrentPosition();
      if (this.cutIn === null) this.cutIn = Math.min(this.cuePoint, cur);
      if (cur <= this.cutIn + 0.1) {
        showToast("Cut Out must be after Cut In");
        return;
      }
      this.cutOut = cur;
      this.updateCutUI();
      this.drawWaveform();
    });

    this.rootEl.querySelectorAll("[data-cut-bars]").forEach((btn) => {
      btn.addEventListener("click", () => {
        if (!this.buffer) return;
        const start = this.cutIn !== null ? this.cutIn : this.getCurrentPosition();
        this.cutIn = start;
        const spec = btn.dataset.cutBars;
        if (spec === "end") {
          this.cutOut = this.buffer.duration;
        } else {
          const bars = parseFloat(spec);
          const barSec = (4 * 60) / (this.baseBpm || 104.5);
          this.cutOut = clamp(start + bars * barSec, start + 0.25, this.buffer.duration);
        }
        this.updateCutUI();
        this.drawWaveform();
      });
    });

    this.q('[data-role="cut-clear"]').addEventListener("click", () => {
      this.cutIn = null;
      this.cutOut = null;
      this.updateCutUI();
      this.drawWaveform();
    });

    this.q('[data-role="cut-new-tab"]').addEventListener("click", () => {
      const slice = this.extractCutSlice();
      if (!slice) return;
      this.app.createTabFromSlices([slice], {
        title: slice.suggestedTabTitle,
        masterBpm: this.tab.masterBpm,
        masterSpeed: this.tab.masterSpeed,
        masterReverbMix: this.tab.masterReverbMix,
        masterReverbDecay: this.tab.masterReverbDecay,
        masterReverbTone: this.tab.masterReverbTone,
      });
    });

    const sendBtn = this.q('[data-role="cut-send-btn"]');
    const sendMenu = this.q('[data-role="send-menu"]');
    sendBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const willOpen = sendMenu.classList.contains("hidden");
      document.querySelectorAll(".send-menu-popover").forEach((m) => m.classList.add("hidden"));
      if (willOpen) {
        this.populateSendMenu();
        sendMenu.classList.remove("hidden");
      }
    });
    this._onDocClick = () => sendMenu.classList.add("hidden");
    document.addEventListener("click", this._onDocClick);

    // Transport
    this.q('[data-role="play"]').addEventListener("click", () => this.togglePlay());
    this.q('[data-role="cue"]').addEventListener("click", () => this.jumpToCue(true));
    this.q('[data-role="set-cue"]').addEventListener("click", () => this.setCueHere());

    // Loop
    this.q('[data-role="loop-toggle"]').addEventListener("click", () => this.toggleLoop());
    this.q('[data-role="loop-bars"]').addEventListener("change", (e) => this.setLoopBars(parseInt(e.target.value, 10)));

    // Nudge
    this.q('[data-role="nudge-neg"]').addEventListener("click", () => this.nudge(-20));
    this.q('[data-role="nudge-pos"]').addEventListener("click", () => this.nudge(+20));
    this.q('[data-role="nudge-val"]').addEventListener("click", () => {
      this.nudgeTotalMs = 0;
      this.updateReadouts();
    });

    // Tempo & Key-Shift
    this.q('[data-role="base-bpm"]').addEventListener("change", (e) => {
      const v = parseFloat(e.target.value);
      if (!Number.isNaN(v) && v >= 60 && v <= 180) {
        this.baseBpm = v;
        this.updateReadouts();
        this.drawWaveform();
        this.tab.markDirty();
      }
    });
    this.q('[data-role="tap-bpm"]').addEventListener("click", () => this.handleTapBpm());
    this.q('[data-role="sync"]').addEventListener("click", () => this.syncToMaster());
    this.q('[data-role="speed"]').addEventListener("input", (e) => this.setPlaybackRate(parseFloat(e.target.value)));
    this.q('[data-role="apply-keyshift"]').addEventListener("click", () => this.applyBackendKeyShift());
    this.q('[data-role="split-stems"]').addEventListener("click", () => this.triggerStemSeparation());

    // Entry Delay
    this.q('[data-role="delay"]').addEventListener("input", (e) => {
      this.entryDelay = parseFloat(e.target.value);
      this.rootEl.querySelectorAll(".delay-bar-btn").forEach((b) => b.classList.remove("active"));
      this.updateReadouts();
      this.tab.markDirty();
    });
    this.rootEl.querySelectorAll(".delay-bar-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        const bars = parseFloat(btn.dataset.bars);
        const barSec = (4 * 60) / (this.tab.masterBpm || 104.5);
        const sec = clamp(Math.round(bars * barSec * 20) / 20, 0, 30);
        this.entryDelay = sec;
        const dEl = this.q('[data-role="delay"]');
        dEl.value = sec.toFixed(2);
        syncPillSlider(dEl);
        this.rootEl.querySelectorAll(".delay-bar-btn").forEach((b) => b.classList.toggle("active", b === btn));
        this.updateReadouts();
        this.tab.markDirty();
      });
    });

    // 3-Band EQ & Kills
    for (const [band, prop] of [["low", "eqLow"], ["mid", "eqMid"], ["high", "eqHigh"]]) {
      this.q(`[data-role="eq-${band}"]`).addEventListener("input", (e) => {
        this[prop] = parseFloat(e.target.value);
        this.q(`[data-role="eq-${band}-val"]`).textContent = `${this[prop] > 0 ? "+" : ""}${this[prop].toFixed(1)}`;
        syncLedEqCol(this.q(`[data-band="${band}"]`));
        this.applyEq();
        this.tab.markDirty();
      });
    }
    for (const [band, prop] of [["low", "killLow"], ["mid", "killMid"], ["high", "killHigh"]]) {
      this.q(`[data-role="kill-${band}"]`).addEventListener("click", (e) => {
        this[prop] = !this[prop];
        e.currentTarget.classList.toggle("killed", this[prop]);
        this.q(`[data-band="${band}"]`)?.classList.toggle("is-killed", this[prop]);
        this.applyEq();
        this.tab.markDirty();
      });
    }

    // Filter & Space
    this.q('[data-role="filter"]').addEventListener("input", (e) => {
      this.filterPos = parseFloat(e.target.value);
      const lbl = this.q('[data-role="filter-val"]');
      if (Math.abs(this.filterPos) < 1) lbl.textContent = "FLAT";
      else if (this.filterPos < 0) lbl.textContent = `LPF ${Math.abs(this.filterPos)}%`;
      else lbl.textContent = `HPF ${this.filterPos}%`;
      this.applyFilter();
      this.tab.markDirty();
    });
    this.q('[data-role="filter-q"]').addEventListener("input", (e) => {
      this.filterQ = parseFloat(e.target.value);
      this.q('[data-role="filter-q-val"]').textContent = this.filterQ.toFixed(1);
      this.applyFilter();
      this.tab.markDirty();
    });
    this.q('[data-role="reverb"]').addEventListener("input", (e) => {
      const pct = parseFloat(e.target.value);
      this.reverbSend = pct / 100;
      this.q('[data-role="reverb-val"]').textContent = `${Math.round(pct)}%`;
      this.applyOutput();
      this.tab.markDirty();
    });

    // Gain, Pan, Mute, Solo
    this.q('[data-role="gain"]').addEventListener("input", (e) => {
      this.gainDb = parseFloat(e.target.value);
      this.q('[data-role="gain-val"]').textContent = this.gainDb.toFixed(1);
      this.applyOutput();
      this.tab.markDirty();
    });
    this.q('[data-role="pan"]').addEventListener("input", (e) => {
      this.pan = parseFloat(e.target.value);
      const lbl = this.q('[data-role="pan-val"]');
      if (Math.abs(this.pan) < 0.03) lbl.textContent = "C";
      else lbl.textContent = this.pan < 0 ? `L${Math.round(-this.pan * 100)}` : `R${Math.round(this.pan * 100)}`;
      this.applyOutput();
      this.tab.markDirty();
    });
    this.q('[data-role="mute"]').addEventListener("click", (e) => {
      this.muted = !this.muted;
      e.currentTarget.classList.toggle("active", this.muted);
      this.tab.updateRoutingGains();
      this.tab.markDirty();
    });
    this.q('[data-role="solo"]').addEventListener("click", (e) => {
      this.solo = !this.solo;
      e.currentTarget.classList.toggle("active", this.solo);
      this.tab.updateRoutingGains();
      this.tab.markDirty();
    });
  }

  populateSendMenu() {
    const menu = this.q('[data-role="send-menu"]');
    if (!menu) return;
    menu.innerHTML = "";
    const targets = this.app.tabs.filter((t) => t.id !== this.tab.id);
    if (targets.length === 0) {
      const empty = document.createElement("div");
      empty.className = "send-menu-empty";
      empty.textContent = "No other open tabs yet";
      menu.appendChild(empty);
    } else {
      for (const target of targets) {
        const item = document.createElement("button");
        item.type = "button";
        item.className = "send-menu-item";
        item.innerHTML = `<span class="send-menu-item-title">${target.title}</span><span class="tab-count-chip">${this.app.getTabDeckCount(target)}</span>`;
        item.addEventListener("click", () => {
          menu.classList.add("hidden");
          const slice = this.extractCutSlice();
          if (!slice) return;
          this.app.appendSliceToTab(target.id, slice);
        });
        menu.appendChild(item);
      }
    }
    const newItem = document.createElement("button");
    newItem.type = "button";
    newItem.className = "send-menu-item";
    newItem.innerHTML = `<span class="send-menu-item-title">+ Send to New Tab</span>`;
    newItem.addEventListener("click", () => {
      menu.classList.add("hidden");
      const slice = this.extractCutSlice();
      if (!slice) return;
      this.app.createTabFromSlices([slice], {
        title: slice.suggestedTabTitle,
        masterBpm: this.tab.masterBpm,
        masterSpeed: this.tab.masterSpeed,
        masterReverbMix: this.tab.masterReverbMix,
        masterReverbDecay: this.tab.masterReverbDecay,
        masterReverbTone: this.tab.masterReverbTone,
      });
    });
    menu.appendChild(newItem);
  }

  setXfadeAssign(assign) {
    if (!["A", "THRU", "B"].includes(assign)) assign = "THRU";
    this.xfadeAssign = assign;
    this.rootEl?.querySelectorAll("[data-xfade]").forEach((b) => {
      b.classList.toggle("active", b.dataset.xfade === assign);
    });
    this.tab.updateRoutingGains();
    this.tab.updateCrossfaderBusLabels();
  }

  hasCutRange() {
    return (
      this.buffer !== null &&
      this.cutIn !== null &&
      this.cutOut !== null &&
      this.cutOut - this.cutIn >= 0.2
    );
  }

  updateCutUI() {
    const rd = this.q('[data-role="cut-readout"]');
    const clearBtn = this.q('[data-role="cut-clear"]');
    if (!rd) return;
    if (this.hasCutRange()) {
      const dur = this.cutOut - this.cutIn;
      const barSec = (4 * 60) / (this.baseBpm || 104.5);
      const bars = dur / barSec;
      rd.textContent = `${fmtTime(this.cutIn)} → ${fmtTime(this.cutOut)} (${fmtShortTime(dur)} · ${bars.toFixed(1)}b)`;
      rd.classList.add("has-range");
      clearBtn?.classList.remove("hidden");
    } else if (this.cutIn !== null) {
      rd.textContent = `IN ${fmtTime(this.cutIn)} → End`;
      rd.classList.add("has-range");
      clearBtn?.classList.remove("hidden");
    } else {
      rd.textContent = "Shift+drag or In/Out";
      rd.classList.remove("has-range");
      clearBtn?.classList.add("hidden");
    }
  }

  extractCutSlice(overrideStart = null, overrideEnd = null) {
    if (!this.buffer) {
      showToast("Load audio into this deck before cutting");
      return null;
    }
    this.app.ensureAudioReady();
    const dur = this.buffer.duration;
    let startSec = overrideStart !== null ? overrideStart : this.cutIn !== null ? this.cutIn : this.cuePoint;
    let endSec = overrideEnd !== null ? overrideEnd : this.cutOut !== null ? this.cutOut : dur;
    startSec = clamp(startSec, 0, Math.max(0, dur - 0.2));
    endSec = clamp(endSec, Math.min(dur, startSec + 0.2), dur);
    if (endSec - startSec < 0.15) {
      showToast("Cut range is too short");
      return null;
    }

    const slicedBuf = sliceAudioBuffer(this.app.ctx, this.buffer, startSec, endSec);
    const slicedPeaks = computePeaks(slicedBuf, 1200);
    const cues = rebaseCuesForSlice(this.cues, startSec, endSec);
    const inLbl = this.getCueLabelForTime(startSec);
    const shortName = this.title.includes("—") ? this.title.split("—").pop().trim() : this.title;
    const rangeStr = `${fmtTime(startSec)} → ${fmtTime(endSec)}`;

    return {
      sourceType: "slice",
      title: `${shortName} (${inLbl})`,
      keyLabel: `${this.keyLabel.split(" · ")[0]} · ${this.baseBpm.toFixed(1)} BPM · Cut (${fmtShortTime(slicedBuf.duration)})`,
      trackKey: this.trackKey,
      baseBpm: this.baseBpm,
      beatPhase: 0,
      semitones: this.semitones,
      sectionRange: rangeStr,
      buffer: slicedBuf,
      peaks: slicedPeaks,
      cues,
      sliceDirty: true,
      suggestedTabTitle: `${shortName} — ${inLbl}`,
      state: {
        cueSec: 0,
        entryDelay: this.entryDelay,
        gainDb: this.gainDb,
        eqLow: this.eqLow,
        eqMid: this.eqMid,
        eqHigh: this.eqHigh,
        killLow: this.killLow,
        killMid: this.killMid,
        killHigh: this.killHigh,
        filterPos: this.filterPos,
        filterQ: this.filterQ,
        reverbSend: this.reverbSend,
        pan: this.pan,
        xfadeAssign: this.xfadeAssign,
      },
    };
  }

  // ==================== AUDIO LOADING ====================
  async loadVariant(variantId, preservePosition = false) {
    const found = this.app.findVariantById(variantId);
    if (!found) return;
    const { variant: v, track } = found;

    this.app.ensureAudioReady();
    const sel = this.q('[data-role="preset"]');
    if (sel) sel.value = variantId;
    const badge = this.q('[data-role="key-badge"]');
    if (badge) badge.textContent = `Loading ${v.label}…`;

    const { buffer, peaks } = await this.app.fetchAndDecodeCached(v.url);
    this.sourceType = "variant";
    this.currentVariant = v;
    this.trackKey = v.trackKey || track.trackKey || "A";
    this.sliceFile = null;
    this.sliceUrl = null;
    this.sliceDirty = false;

    this.setBuffer(buffer, {
      peaks,
      title: `${track.artist} — ${track.title}`,
      keyBadge: `${v.keyLabel} · ${v.baseBpm.toFixed(1)} BPM`,
      baseBpm: v.baseBpm,
      beatPhase: v.beatPhase,
      defaultCueSec: v.defaultCueSec,
      cues: v.cues,
      semitones: v.semitones,
      preservePosition,
    });
    this.syncToMaster();
  }

  async loadSliceUrl(url, meta = {}) {
    this.app.ensureAudioReady();
    const badge = this.q('[data-role="key-badge"]');
    if (badge) badge.textContent = "Loading trimmed slice…";

    const { buffer, peaks } = await this.app.fetchAndDecodeCached(url);
    this.sourceType = "slice";
    this.currentVariant = null;
    this.trackKey = meta.trackKey || "A";
    this.sliceFile = meta.sliceFile || null;
    this.sliceUrl = url;
    this.sectionRange = meta.sectionRange || "";
    this.sliceDirty = false;

    this.setBuffer(buffer, {
      peaks,
      title: meta.title || "Trimmed Slice",
      keyBadge: meta.keyBadge || `${meta.keyLabel || "Gb maj"} · ${(meta.baseBpm || 104.5).toFixed(1)} BPM · Slice`,
      baseBpm: meta.baseBpm || 104.5,
      beatPhase: meta.beatPhase || 0,
      defaultCueSec: meta.cueSec ?? 0,
      cues: meta.cues || [],
      semitones: meta.semitones ?? 0,
      preservePosition: false,
    });
    this.populatePresetDropdown();
    this.syncToMaster();
  }

  loadInMemorySlice(slice) {
    this.sourceType = "slice";
    this.currentVariant = null;
    this.trackKey = slice.trackKey || "A";
    this.sliceFile = slice.sliceFile || null;
    this.sliceUrl = slice.sliceUrl || null;
    this.sectionRange = slice.sectionRange || "";
    this.sliceDirty = slice.sliceDirty !== undefined ? slice.sliceDirty : true;

    this.setBuffer(slice.buffer, {
      peaks: slice.peaks,
      title: slice.title,
      keyBadge: slice.keyLabel,
      baseBpm: slice.baseBpm || 104.5,
      beatPhase: slice.beatPhase || 0,
      defaultCueSec: slice.state?.cueSec ?? 0,
      cues: slice.cues || [],
      semitones: slice.semitones ?? 0,
      preservePosition: false,
    });
    if (slice.state) {
      this.applyStateSnapshot(slice.state);
    }
    this.populatePresetDropdown();
    this.syncToMaster();
  }

  async loadLocalFile(file) {
    if (!file) return;
    this.app.ensureAudioReady();
    showToast(`Decoding ${file.name}…`);
    const arr = await file.arrayBuffer();
    const audioBuffer = await this.app.ctx.decodeAudioData(arr);
    this.sourceType = "local";
    this.currentVariant = null;
    this.sliceFile = null;
    this.sliceUrl = null;
    this.sliceDirty = true;

    this.setBuffer(audioBuffer, {
      title: file.name.replace(/\.[^.]+$/, ""),
      keyBadge: `Local file · ${(audioBuffer.sampleRate / 1000).toFixed(1)} kHz`,
      defaultCueSec: 0,
      cues: [],
      preservePosition: false,
    });
    this.populatePresetDropdown();
    this.tab.markDirty();
    showToast(`Loaded ${file.name} onto Deck ${this.index + 1}`);
  }

  setBuffer(audioBuffer, meta = {}) {
    const wasPlaying = this.isPlaying;
    const prevPos = this.getCurrentPosition();
    const preservePos = Boolean(meta.preservePosition && this.buffer);

    if (wasPlaying) this.stopSourceOnly();

    this.buffer = audioBuffer;
    this.peaks = meta.peaks || computePeaks(audioBuffer, 1200);

    if (meta.baseBpm) this.baseBpm = meta.baseBpm;
    if (meta.beatPhase !== undefined) this.beatPhase = meta.beatPhase;
    if (meta.cues) this.cues = meta.cues;
    if (meta.semitones !== undefined) this.semitones = meta.semitones;
    if (meta.title) this.title = meta.title;
    if (meta.keyBadge) this.keyLabel = meta.keyBadge;

    if (preservePos) {
      this.position = clamp(prevPos, 0, audioBuffer.duration - 0.05);
      this.cuePoint = clamp(this.cuePoint, 0, audioBuffer.duration - 0.05);
    } else {
      const defCue = meta.defaultCueSec !== undefined ? meta.defaultCueSec : 0;
      this.cuePoint = clamp(defCue, 0, Math.max(0, audioBuffer.duration - 0.05));
      this.position = this.cuePoint;
      this.loopActive = false;
      this.nudgeTotalMs = 0;
      this.cutIn = null;
      this.cutOut = null;
    }

    const titleEl = this.q('[data-role="title"]');
    if (titleEl) titleEl.textContent = this.title;
    const keyEl = this.q('[data-role="key-badge"]');
    if (keyEl) keyEl.textContent = this.keyLabel;
    const bpmEl = this.q('[data-role="base-bpm"]');
    if (bpmEl) bpmEl.value = this.baseBpm.toFixed(1);
    const stEl = this.q('[data-role="keyshift-st"]');
    if (stEl) stEl.value = Math.round(this.semitones);

    this.renderHotCues();
    this.updateCutUI();
    this.updateReadouts();
    this.drawWaveform();

    if (wasPlaying && preservePos) {
      this.startAt(this.app.ctx.currentTime + 0.03, this.position);
    }
  }

  // ==================== PLAYBACK & TRANSPORT ====================
  getCurrentPosition() {
    if (!this.buffer) return 0;
    if (!this.isPlaying) return this.position;
    const elapsed = this.app.ctx.currentTime - this.startedAtCtxTime;
    if (elapsed < 0) return this.startOffset;
    let pos = this.startOffset + elapsed * this.playbackRate;
    if (this.loopActive && this.loopEnd > this.loopStart && pos >= this.loopStart) {
      const span = this.loopEnd - this.loopStart;
      pos = this.loopStart + (((pos - this.loopStart) % span) + span) % span;
    } else if (pos >= this.buffer.duration) {
      this.position = this.buffer.duration;
      this.isPlaying = false;
      this.updateTransportUI();
      this.tab.onPlaybackStateChanged();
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
    this.app.pauseLibraryAudition();
    this.app.ensureAudioReady();
    this.tab.ensureAudioGraph();
    this.initNodes(this.app.ctx, this.tab.masterSum, this.tab.reverbConvolver);
    this.stopSourceOnly();

    const ctx = this.app.ctx;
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
        this.tab.onPlaybackStateChanged();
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
    this.app.ensureAudioReady();
    let off = this.position;
    if (off >= this.buffer.duration - 0.05) off = this.cuePoint;
    this.startAt(this.app.ctx.currentTime + 0.03 + delaySec, off);
    this.tab.onPlaybackStateChanged();
  }

  pause() {
    if (!this.isPlaying) return;
    this.position = this.getCurrentPosition();
    this.stopSourceOnly();
    this.isPlaying = false;
    this.updateTransportUI();
    this.tab.onPlaybackStateChanged();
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
      this.tab.onPlaybackStateChanged();
    } else if (wasPlaying) {
      this.startAt(this.app.ctx.currentTime + 0.02, this.cuePoint);
    }
    this.updateReadouts();
    this.drawWaveform();
  }

  setCueHere() {
    if (!this.buffer) return;
    this.cuePoint = this.getCurrentPosition();
    this.updateReadouts();
    this.drawWaveform();
    this.tab.markDirty();
    showToast(`Deck ${this.index + 1} Cue set to ${fmtTime(this.cuePoint)}`);
  }

  seek(sec) {
    if (!this.buffer) return;
    const clamped = clamp(sec, 0, Math.max(0, this.buffer.duration - 0.02));
    this.position = clamped;
    if (this.isPlaying) {
      this.startAt(this.app.ctx.currentTime + 0.015, clamped);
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
      this.startAt(this.app.ctx.currentTime + 0.008, next);
    }
    this.updateReadouts();
    this.drawWaveform();
  }

  setPlaybackRate(rate) {
    rate = clamp(rate, 0.70, 1.20);
    if (this.isPlaying && this.source) {
      const cur = this.getCurrentPosition();
      const now = this.app.ctx.currentTime;
      this.startOffset = cur;
      this.startedAtCtxTime = now;
      this.playbackRate = rate;
      this.source.playbackRate.setValueAtTime(rate, now);
    } else {
      this.playbackRate = rate;
    }
    const rateEl = this.q('[data-role="speed"]');
    if (rateEl) {
      rateEl.value = rate.toFixed(3);
      syncPillSlider(rateEl);
    }
    this.updateReadouts();
  }

  syncToMaster() {
    const target = this.tab.masterBpm;
    if (!this.baseBpm || this.baseBpm <= 0) return;
    const mult = this.tab.masterSpeed || 1.0;
    this.setPlaybackRate((target / this.baseBpm) * mult);
  }

  toggleLoop(forceState = null) {
    if (!this.buffer) return;
    const next = forceState !== null ? forceState : !this.loopActive;
    this.loopActive = next;
    if (next) {
      const cur = this.getCurrentPosition();
      const beatSec = 60 / this.baseBpm;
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
    } else if (this.source && this.isPlaying) {
      const cur = this.getCurrentPosition();
      this.startOffset = cur;
      this.startedAtCtxTime = this.app.ctx.currentTime;
      this.source.loop = false;
    }
    this.updateLoopUI();
    this.drawWaveform();
  }

  setLoopBars(bars) {
    this.loopBars = bars;
    if (this.loopActive && this.buffer) {
      const beatSec = 60 / this.baseBpm;
      this.loopEnd = clamp(this.loopStart + bars * 4 * beatSec, this.loopStart + beatSec, this.buffer.duration);
      if (this.source && this.isPlaying) this.source.loopEnd = this.loopEnd;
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
      const bpm = clamp(60000 / (sum / (this.tapTimes.length - 1)), 60, 180);
      this.baseBpm = Math.round(bpm * 10) / 10;
      const el = this.q('[data-role="base-bpm"]');
      if (el) el.value = this.baseBpm.toFixed(1);
      this.updateReadouts();
    }
  }

  async applyBackendKeyShift() {
    const btn = this.q('[data-role="apply-keyshift"]');
    const st = parseFloat(this.q('[data-role="keyshift-st"]').value);
    if (Number.isNaN(st)) return;

    btn.disabled = true;
    btn.textContent = "Shifting…";
    showToast(`Rendering Deck ${this.index + 1} Rubberband R3 (${st >= 0 ? "+" : ""}${st} st @ ${this.tab.masterBpm.toFixed(1)} BPM)…`, 10000);

    try {
      const resp = await fetch("/api/pitch-shift", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          deck: this.trackKey,
          track_key: this.trackKey,
          semitones: st,
          target_bpm: this.tab.masterBpm,
          source_variant_id: this.currentVariant?.id || null,
        }),
      });
      if (!resp.ok) {
        const err = await resp.json().catch(() => ({}));
        throw new Error(err.detail || "Pitch shift failed");
      }
      const { variant } = await resp.json();
      await this.app.refreshManifest();
      await this.loadVariant(variant.id, true);
      showToast(`Deck ${this.index + 1} shifted to ${variant.keyLabel}`);
    } catch (err) {
      console.error(err);
      showToast(`Key-shift error: ${err.message}`);
    } finally {
      btn.disabled = false;
      btn.textContent = "Apply R3";
    }
  }

  async triggerStemSeparation() {
    const btn = this.q('[data-role="split-stems"]');
    const lbl = btn.querySelector("span");
    const setLbl = (txt) => (lbl ? (lbl.textContent = txt) : (btn.textContent = txt));
    btn.disabled = true;
    setLbl("Splitting…");
    showToast(`Starting Demucs stem split for Deck ${this.index + 1}…`, 8000);

    try {
      const resp = await fetch("/api/separate-stems", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          deck: this.trackKey,
          track_key: this.trackKey,
          source_variant_id: this.currentVariant?.id || null,
        }),
      });
      const data = await resp.json();
      const jobKey = data.jobKey;
      const poll = setInterval(async () => {
        try {
          const stResp = await fetch("/api/stems/status");
          const stData = await stResp.json();
          const job = stData.stemJobs?.[jobKey];
          if (!job) return;
          if (job.status === "done") {
            clearInterval(poll);
            await this.app.refreshManifest();
            btn.disabled = false;
            setLbl("Stems Ready");
            showToast(`Deck ${this.index + 1} Vocals & Instrumental stems ready in Preset menu!`, 5000);
          } else if (job.status === "error") {
            clearInterval(poll);
            btn.disabled = false;
            setLbl("Stems");
            showToast(`Stem split error: ${job.message}`, 6000);
          }
        } catch (_) {}
      }, 3000);
    } catch (err) {
      btn.disabled = false;
      setLbl("Stems");
      showToast(`Stem split failed: ${err.message}`);
    }
  }

  // ==================== UI & CANVAS RENDERERS ====================
  renderHotCues() {
    const container = this.q('[data-role="hotcues"]');
    if (!container) return;
    container.innerHTML = "";
    for (const cue of this.cues) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "hotcue-pill";
      btn.title = `Click: jump to ${fmtTime(cue.time)} | Shift+Click: set Cue here | Alt+Click: set Cut In`;
      btn.innerHTML = `<span class="hotcue-dot" style="background:${cue.color}"></span>${cue.label}`;
      btn.addEventListener("click", (e) => {
        if (e.altKey) {
          this.cutIn = cue.time;
          if (this.cutOut !== null && this.cutOut <= this.cutIn + 0.1) this.cutOut = null;
          this.updateCutUI();
          this.drawWaveform();
          showToast(`Deck ${this.index + 1} Cut In -> ${cue.label}`);
        } else if (e.shiftKey) {
          this.cuePoint = cue.time;
          this.updateReadouts();
          this.drawWaveform();
          showToast(`Deck ${this.index + 1} Cue -> ${cue.label} (${fmtTime(cue.time)})`);
        } else {
          this.seek(cue.time);
        }
      });
      container.appendChild(btn);
    }
  }

  updateTransportUI() {
    const btn = this.q('[data-role="play"]');
    if (!btn) return;
    btn.classList.toggle("playing", this.isPlaying);
    btn.innerHTML = this.isPlaying ? `${ICONS.pause}<span>Pause</span>` : `${ICONS.play}<span>Play</span>`;
  }

  updateLoopUI() {
    const btn = this.q('[data-role="loop-toggle"]');
    const badge = this.q('[data-role="loop-badge"]');
    if (btn) btn.classList.toggle("active", this.loopActive);
    if (badge) {
      badge.classList.toggle("hidden", !this.loopActive);
      badge.textContent = `LOOP ${this.loopBars} BARS`;
    }
  }

  updateReadouts() {
    const effBpm = this.baseBpm * this.playbackRate;
    const semi = 12 * Math.log2(this.playbackRate);
    const effEl = this.q('[data-role="eff-bpm"]');
    if (effEl) effEl.textContent = `${effBpm.toFixed(2)} BPM · ${semi >= 0 ? "+" : ""}${semi.toFixed(2)}st`;
    const spEl = this.q('[data-role="speed-val"]');
    if (spEl) spEl.textContent = `${this.playbackRate.toFixed(3)}×`;
    const cueEl = this.q('[data-role="cue-readout"]');
    if (cueEl) cueEl.textContent = `CUE ${fmtTime(this.cuePoint)}`;
    const nugEl = this.q('[data-role="nudge-val"]');
    if (nugEl) nugEl.textContent = `${this.nudgeTotalMs >= 0 ? "+" : ""}${this.nudgeTotalMs}ms`;

    const barSec = (4 * 60) / (this.tab.masterBpm || 104.5);
    const bars = this.entryDelay / barSec;
    const dEl = this.q('[data-role="delay-val"]');
    if (dEl) dEl.textContent = `${this.entryDelay.toFixed(2)}s · ${bars.toFixed(1)}b`;

    const timeEl = this.q('[data-role="time"]');
    if (timeEl && this.buffer) {
      const cur = this.getCurrentPosition();
      let prefix = "";
      if (this.isPlaying && this.app.ctx.currentTime < this.startedAtCtxTime) {
        const wait = this.startedAtCtxTime - this.app.ctx.currentTime;
        prefix = `[IN ${wait.toFixed(1)}s] `;
      }
      timeEl.textContent = `${prefix}${fmtTime(cur)} / ${fmtTime(this.buffer.duration)}`;
    }
  }

  drawWaveform() {
    const canvas = this.q('[data-role="waveform"]');
    if (!canvas) return;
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
    const p = getThemePalette();

    g.fillStyle = p.wellBg;
    g.fillRect(0, 0, W, H);

    if (!this.buffer || !this.peaks) {
      g.fillStyle = p.textMuted;
      g.font = '11.5px -apple-system, BlinkMacSystemFont, "Inter", sans-serif';
      g.textAlign = "center";
      g.fillText(
        this.sourceType === "empty" ? "Select a preset or drop an audio file here" : "Loading audio waveform…",
        W / 2,
        H / 2 + 4
      );
      return;
    }

    const dur = this.buffer.duration;

    // 1. Subtle 4-bar phrase grid
    const barSec = (4 * 60) / this.baseBpm;
    g.strokeStyle = p.gridLine;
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
      g.fillStyle = p.loopFill;
      g.fillRect(lx1, 0, Math.max(2, lx2 - lx1), H);
      g.strokeStyle = p.loopEdge;
      g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(lx1, 0); g.lineTo(lx1, H);
      g.moveTo(lx2, 0); g.lineTo(lx2, H);
      g.stroke();
    }

    // 3. Waveform bars (flat matte neutral)
    const curPos = this.getCurrentPosition();
    const playX = (curPos / dur) * W;
    const peaks = this.peaks;
    const bins = peaks.length;
    const ampScale = H * 0.39;
    const pxStep = Math.max(1, W / bins);
    const colW = Math.max(1, pxStep * 0.86);

    for (let i = 0; i < bins; i++) {
      const x = (i / bins) * W;
      const barH = Math.max(1.2, peaks[i] * ampScale);
      g.fillStyle = x <= playX ? p.wavePlayed : p.waveIdle;
      g.fillRect(x, midY - barH, colW, barH * 2);
    }

    // 4. Cut Range Selection Overlay (amber matte fill + draggable handles)
    if (this.cutIn !== null) {
      const x1 = (this.cutIn / dur) * W;
      const x2 = this.cutOut !== null ? (this.cutOut / dur) * W : W;
      if (this.cutOut !== null && this.cutOut > this.cutIn) {
        g.fillStyle = p.cutFill;
        g.fillRect(x1, 0, Math.max(2, x2 - x1), H);
      }
      g.strokeStyle = p.cutEdge;
      g.lineWidth = 1.5;
      g.beginPath();
      g.moveTo(x1, 0); g.lineTo(x1, H);
      if (this.cutOut !== null) {
        g.moveTo(x2, 0); g.lineTo(x2, H);
      }
      g.stroke();

      // Bracket caps at bottom of cut edges
      g.fillStyle = p.cutEdge;
      g.fillRect(x1, H - 10, 5, 3);
      if (this.cutOut !== null) g.fillRect(x2 - 5, H - 10, 5, 3);
    }

    // Centerline
    g.fillStyle = p.centerLine;
    g.fillRect(0, midY, W, 1);

    // 5. Section marker ticks at bottom
    for (const cue of this.cues) {
      const cx = (cue.time / dur) * W;
      g.fillStyle = cue.color;
      g.fillRect(cx - 1, H - 6, 2, 6);
    }

    // 6. Cue Marker
    const cueX = (this.cuePoint / dur) * W;
    g.strokeStyle = p.cueMarker;
    g.lineWidth = 1.5;
    g.beginPath();
    g.moveTo(cueX, 0);
    g.lineTo(cueX, H);
    g.stroke();
    g.fillStyle = p.cueMarker;
    g.beginPath();
    g.moveTo(cueX - 4.5, 0);
    g.lineTo(cueX + 4.5, 0);
    g.lineTo(cueX, 6);
    g.closePath();
    g.fill();

    // 7. Crisp Live Playhead
    g.strokeStyle = p.playhead;
    g.lineWidth = 1.6;
    g.beginPath();
    g.moveTo(playX, 0);
    g.lineTo(playX, H);
    g.stroke();
  }

  drawMeter() {
    const canvas = this.q('[data-role="meter"]');
    if (!canvas) return;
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
    drawSegmentedMeter(canvas, [norm], [holdNorm], 16);
  }

  // ==================== STATE SERIALIZATION ====================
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
    return best ? best.label : fmtShortTime(sec);
  }

  getStateSnapshot(startMode = "cue") {
    const refSec = startMode === "position" ? this.getCurrentPosition() : this.cuePoint;
    return {
      slotId: this.uid,
      sourceType: this.sourceType,
      variantId: this.currentVariant?.id || null,
      sliceFile: this.sliceFile || null,
      trackKey: this.trackKey,
      title: this.title,
      keyLabel: this.keyLabel,
      baseBpm: this.baseBpm,
      beatPhase: this.beatPhase,
      semitones: this.semitones,
      sectionRange: this.sectionRange,
      durationSec: this.buffer ? Math.round(this.buffer.duration * 100) / 100 : null,
      cues: this.cues || [],
      cueSec: Math.round(refSec * 10000) / 10000,
      cueLabel: this.getCueLabelForTime(refSec),
      entryDelay: Math.round(this.entryDelay * 100) / 100,
      xfadeAssign: this.xfadeAssign,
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
      muted: this.muted,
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

    if (s.xfadeAssign) this.setXfadeAssign(s.xfadeAssign);

    this.entryDelay = clamp(Number(s.entryDelay ?? 0), 0, 30);
    const delayEl = this.q('[data-role="delay"]');
    if (delayEl) delayEl.value = this.entryDelay.toFixed(2);

    this.eqLow = Number(s.eqLow ?? 0);
    this.eqMid = Number(s.eqMid ?? 0);
    this.eqHigh = Number(s.eqHigh ?? 0);
    for (const [band, val] of [["low", this.eqLow], ["mid", this.eqMid], ["high", this.eqHigh]]) {
      const inp = this.q(`[data-role="eq-${band}"]`);
      const lbl = this.q(`[data-role="eq-${band}-val"]`);
      if (inp) inp.value = String(val);
      if (lbl) lbl.textContent = `${val > 0 ? "+" : ""}${val.toFixed(1)}`;
    }

    this.killLow = Boolean(s.killLow);
    this.killMid = Boolean(s.killMid);
    this.killHigh = Boolean(s.killHigh);
    for (const [band, killed] of [["low", this.killLow], ["mid", this.killMid], ["high", this.killHigh]]) {
      this.q(`[data-role="kill-${band}"]`)?.classList.toggle("killed", killed);
      const col = this.q(`[data-band="${band}"]`);
      if (col) {
        col.classList.toggle("is-killed", killed);
        syncLedEqCol(col);
      }
    }

    this.filterPos = Number(s.filterPos ?? 0);
    this.filterQ = Number(s.filterQ ?? 2.2);
    const fEl = this.q('[data-role="filter"]');
    const fqEl = this.q('[data-role="filter-q"]');
    if (fEl) fEl.value = String(this.filterPos);
    if (fqEl) fqEl.value = String(this.filterQ);
    const fqLbl = this.q('[data-role="filter-q-val"]');
    if (fqLbl) fqLbl.textContent = this.filterQ.toFixed(1);
    const fLbl = this.q('[data-role="filter-val"]');
    if (fLbl) {
      if (Math.abs(this.filterPos) < 1) fLbl.textContent = "FLAT";
      else if (this.filterPos < 0) fLbl.textContent = `LPF ${Math.abs(this.filterPos)}%`;
      else fLbl.textContent = `HPF ${this.filterPos}%`;
    }

    this.reverbSend = clamp(Number(s.reverbSend ?? 0), 0, 1);
    const revPct = Math.round(this.reverbSend * 100);
    const rvEl = this.q('[data-role="reverb"]');
    const rvLbl = this.q('[data-role="reverb-val"]');
    if (rvEl) rvEl.value = String(revPct);
    if (rvLbl) rvLbl.textContent = `${revPct}%`;

    this.gainDb = Number(s.gainDb ?? 0);
    const gEl = this.q('[data-role="gain"]');
    const gLbl = this.q('[data-role="gain-val"]');
    if (gEl) gEl.value = String(this.gainDb);
    if (gLbl) gLbl.textContent = this.gainDb.toFixed(1);

    this.pan = clamp(Number(s.pan ?? 0), -1, 1);
    const pEl = this.q('[data-role="pan"]');
    const pLbl = this.q('[data-role="pan-val"]');
    if (pEl) pEl.value = String(this.pan);
    if (pLbl) {
      if (Math.abs(this.pan) < 0.03) pLbl.textContent = "C";
      else pLbl.textContent = this.pan < 0 ? `L${Math.round(-this.pan * 100)}` : `R${Math.round(this.pan * 100)}`;
    }

    this.muted = Boolean(s.muted);
    this.solo = false;
    this.q('[data-role="mute"]')?.classList.toggle("active", this.muted);
    this.q('[data-role="solo"]')?.classList.remove("active");

    this.applyAllDSP();
    syncAllPillSliders(this.rootEl);
    this.updateLoopUI();
    this.updateReadouts();
    this.drawWaveform();
  }

  dispose() {
    this.stopSourceOnly();
    this.isPlaying = false;
    if (this._onDocClick) {
      document.removeEventListener("click", this._onDocClick);
      this._onDocClick = null;
    }
    if (this.nodes) {
      for (const key of ["eqLow", "killLowHPF", "eqMid", "eqHigh", "killHighLPF", "djFilter", "trimGain", "panner", "analyser", "revSendGain", "faderGain"]) {
        try { this.nodes[key]?.disconnect(); } catch (_) {}
      }
      this.nodes = null;
    }
    this.rootEl?.remove();
    this.rootEl = null;
  }
}
