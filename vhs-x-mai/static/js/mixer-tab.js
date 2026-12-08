/* Encapsulated MixerTab — Complete Multi-Source Mixer Panel, Master Bus, 10-Band EQ & Disk Persistence */

import {
  MASTER_EQ_FREQS,
  MASTER_EQ_PRESETS,
  clamp,
  computeCrossfadeGains,
  createReverbImpulse,
  createSoftClipCurve,
  dbToGain,
  encodeWav16,
  fmtTime,
  gainToDb,
  nextUid,
  reverbToneFreq,
  reverbToneLabel,
  triggerDownload,
} from "./audio-utils.js";
import { DeckEngine } from "./deck-engine.js";
import {
  ICONS,
  bindPillSliders,
  drawSegmentedMeter,
  getThemePalette,
  initLedEqCol,
  showToast,
  syncLedEqCol,
  syncPillSlider,
} from "./ui-widgets.js";

const EQ_BAND_LABELS = ["30", "60", "120", "200", "400", "800", "1.6k", "3.2k", "6.4k", "12.8k"];

export class MixerTab {
  constructor({
    id,
    title = "Untitled Mix",
    subtitle = "",
    pinned = false,
    savedClipId = null,
    savedClipMeta = null,
    app,
  }) {
    this.id = id;
    this.title = title;
    this.subtitle = subtitle;
    this.pinned = pinned;
    this.savedClipId = savedClipId;
    this.pendingSavedClip = savedClipMeta;
    this.hydrated = !savedClipMeta;
    this.dirty = false;
    this.app = app;

    this.decks = [];
    this._colorCursor = 0;

    // Master state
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

    // 10-Band Master EQ
    this.masterEqEnabled = false;
    this.masterEqPreset = "flat";
    this.masterEqGains = new Array(MASTER_EQ_FREQS.length).fill(0);
    this.masterEqNodes = [];
    this.masterEqExpanded = false;

    // Metering & automation
    this.masterPeakL = 0;
    this.masterPeakR = 0;
    this.masterHoldL = 0;
    this.masterHoldR = 0;
    this.masterHoldFramesL = 0;
    this.masterHoldFramesR = 0;
    this.autoFadeRaf = null;

    // Live MediaRecorder (per tab)
    this.mediaRecorder = null;
    this.recordedChunks = [];
    this.recStartTime = 0;
    this.recTimerInterval = null;

    // Isolated per-tab Web Audio graph
    this.graphBuilt = false;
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
    this.tabOutputGain = null;
    this.analyserL = null;
    this.analyserR = null;
    this.mediaDest = null;

    this.rootEl = null;
    this.isActive = false;
  }

  q(sel) {
    return this.rootEl?.querySelector(sel) || null;
  }

  isAnyPlaying() {
    return this.decks.some((d) => d.isPlaying);
  }

  markDirty() {
    if (!this.dirty) {
      this.dirty = true;
      this.app.renderTabBar();
    }
  }

  // ==================== AUDIO GRAPH ====================
  ensureAudioGraph() {
    if (this.graphBuilt) return;
    this.app.ensureAudioReady();
    const ctx = this.app.ctx;

    this.masterSum = ctx.createGain();
    this.masterSum.gain.value = 1.0;

    this.masterDryGain = ctx.createGain();
    this.masterDryGain.gain.value = 1.0;
    this.masterRevSend = ctx.createGain();
    this.masterRevSend.gain.value = 0.0;
    this.masterPostMix = ctx.createGain();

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

    this.masterEqNodes = MASTER_EQ_FREQS.map((freq) => {
      const f = ctx.createBiquadFilter();
      f.type = "peaking";
      f.frequency.value = freq;
      f.Q.value = 1.41;
      f.gain.value = 0;
      return f;
    });

    this.masterVolGain = ctx.createGain();
    this.masterVolGain.gain.value = dbToGain(this.masterVolDb);

    let tail = this.masterPostMix;
    for (const node of this.masterEqNodes) {
      tail.connect(node);
      tail = node;
    }
    tail.connect(this.masterVolGain);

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
    this.tabOutputGain = ctx.createGain();
    this.tabOutputGain.gain.value = this.isActive ? 1.0 : 0.0;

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

    this.mediaDest = ctx.createMediaStreamDestination();

    this.masterPostNode.connect(splitter);
    splitter.connect(this.analyserL, 0);
    splitter.connect(this.analyserR, 1);

    this.masterPostNode.connect(this.tabOutputGain);
    this.tabOutputGain.connect(ctx.destination);
    this.tabOutputGain.connect(this.mediaDest);

    this.rewireLimiter();
    this.applyMasterEq(ctx.currentTime);
    this.setMasterReverbMix(this.masterReverbMix, false);

    for (const d of this.decks) {
      d.initNodes(ctx, this.masterSum, this.reverbConvolver);
    }
    this.graphBuilt = true;
    this.updateRoutingGains(ctx.currentTime);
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
    if (!this.graphBuilt || !this.app.ctx) return;
    const now = t ?? this.app.ctx.currentTime;
    const xf = computeCrossfadeGains(this.crossfader, this.xfadeCurve);
    const anySolo = this.decks.some((d) => d.solo);

    for (const d of this.decks) {
      if (!d.nodes) continue;
      const xfGain = d.xfadeAssign === "A" ? xf.a : d.xfadeAssign === "B" ? xf.b : 1.0;
      const audible = !d.muted && (!anySolo || d.solo);
      d.nodes.faderGain.gain.setTargetAtTime(audible ? xfGain : 0, now, 0.01);
    }
  }

  // ==================== DOM RENDERING ====================
  renderElement() {
    const root = document.createElement("div");
    root.className = "tab-workspace hidden";
    root.dataset.tabId = this.id;
    this.rootEl = root;

    const eqBandsHtml = EQ_BAND_LABELS.map(
      (lbl, idx) => `
      <div class="led-eq-col" data-master-band="${idx}" data-dots="15">
        <span class="led-eq-val" data-role="eq-val-${idx}">0.0</span>
        <div class="led-eq-track">
          <div class="led-eq-dots"></div>
          <div class="led-eq-thumb"></div>
          <input type="range" min="-12" max="12" step="0.5" value="0" data-default="0" data-role="eq-band-${idx}" aria-label="${lbl} Hz" />
        </div>
        <span class="led-eq-freq">${lbl}<br />Hz</span>
      </div>`
    ).join("");

    root.innerHTML = `
      <div class="workspace-layout">
        <!-- LEFT FLUID MULTI-SOURCE DECKS COLUMN -->
        <div class="decks-column">
          <div class="workspace-bar">
            <div class="workspace-bar-left">
              <span class="workspace-tab-title" data-role="ws-title" title="Click to rename tab">${this.title}</span>
              <span class="workspace-bar-meta" data-role="ws-meta">0 sources · 104.5 BPM</span>
            </div>
            <div class="workspace-bar-actions">
              <button type="button" class="btn btn-mini btn-elevated" data-role="add-source" title="Add a 3rd, 4th, or additional audio source deck">
                ${ICONS.plus}<span>Add Source</span>
              </button>
              <button type="button" class="btn btn-mini btn-secondary" data-role="cut-synced" title="Cut all non-muted sources in sync (using each deck's Cut Range or Cue → End) into a brand-new tab">
                ${ICONS.scissors}<span>Cut Synced → New Tab</span>
              </button>
            </div>
          </div>

          <div class="decks-grid decks-grid--single" data-role="decks-grid"></div>

          <div class="decks-empty-card hidden" data-role="decks-empty">
            <h3>No sources in this tab yet</h3>
            <p>Add tracks from the catalog, drop local audio files, or cut a slice from another tab and send it here.</p>
            <button type="button" class="btn btn-cta" data-role="empty-add-source">
              ${ICONS.plus}<span>Add Audio Source</span>
            </button>
          </div>
        </div>

        <!-- STICKY RIGHT MASTER CONSOLE SIDEBAR -->
        <aside class="master-console">
          <div class="master-card">
            <div class="subpanel-head">
              <span class="micro-label">STEREO SPECTRUM</span>
              <span class="eff-readout" data-role="master-peak-db">−∞ dB</span>
            </div>
            <canvas class="spectrum-canvas" data-role="master-spectrum"></canvas>
          </div>

          <div class="master-card">
            <div class="subpanel-head">
              <span class="micro-label">MASTER BUS</span>
              <div class="master-bus-toggles">
                <button type="button" class="btn btn-xs btn-eq-chip" data-role="open-master-eq" title="Open 10-Band Master Equalizer">
                  <span class="status-dot status-dot--muted" data-role="eq-chip-dot"></span>
                  ${ICONS.sliders}<span>EQ</span>
                </button>
                <label class="switch-inline" title="Toggle soft-clip master limiter (-1.0 dBTP)">
                  <span class="switch-text">Limiter</span>
                  <button type="button" role="switch" aria-checked="true" class="mac-switch active" data-role="btn-limiter" aria-label="Soft Limiter">
                    <span class="mac-switch-knob"></span>
                  </button>
                </label>
              </div>
            </div>
            <div class="slider-row">
              <div class="pill-slider pill-slider--lg">
                <span class="pill-fill"></span>
                <span class="pill-icon" aria-hidden="true">${ICONS.speakerLg}</span>
                <input type="range" min="-24" max="6" step="0.5" value="0" data-default="0" data-role="master-vol" aria-label="Master Volume" />
              </div>
              <span class="s-val s-val--wide" data-role="master-vol-val">0.0 dB</span>
            </div>
            <canvas class="peak-meter master-meter" data-role="master-meter" width="268" height="20"></canvas>
          </div>

          <div class="master-card crossfader-card">
            <div class="subpanel-head">
              <span class="micro-label">CROSSFADER</span>
              <select class="mini-select" data-role="xfade-curve" title="Crossfader volume law" aria-label="Crossfader Curve">
                <option value="equal-power" selected>Equal-Power</option>
                <option value="full-blend">Full Blend</option>
                <option value="linear">Linear</option>
              </select>
            </div>

            <div class="xfade-labels">
              <span class="xfade-deck-lbl"><span class="id-dot id-dot-0"></span><span data-role="xfade-lbl-a">A (1)</span></span>
              <span data-role="xfade-readout" class="xfade-ratio">50 / 50</span>
              <span class="xfade-deck-lbl"><span data-role="xfade-lbl-b">B (1)</span><span class="id-dot id-dot-1"></span></span>
            </div>
            <div class="xfade-thru-note hidden" data-role="xfade-thru-note"></div>

            <div class="pill-slider pill-slider--xfade">
              <span class="pill-center-tick"></span>
              <span class="xfade-cap"></span>
              <input type="range" min="0" max="1" step="0.005" value="0.5" data-default="0.5" data-role="crossfader" class="xfade-slider" aria-label="Crossfader" />
            </div>

            <div class="xfade-snaps-row">
              <div class="seg-track xfade-seg">
                <button type="button" class="seg-btn" data-role="snap-a">A</button>
                <button type="button" class="seg-btn active" data-role="snap-mid">50-50</button>
                <button type="button" class="seg-btn" data-role="snap-b">B</button>
              </div>
              <button type="button" class="btn btn-xs btn-elevated" data-role="autofade" title="Smoothly fade to opposite side over 4s">Auto-Fade 4s</button>
            </div>
          </div>

          <div class="master-card slowed-card">
            <div class="subpanel-head">
              <span class="micro-label">SLOWED + REVERB</span>
              <span class="eff-readout" data-role="slowed-readout">1.00× · 0% rev</span>
            </div>
            <div class="seg-track slowed-presets">
              <button type="button" class="seg-btn slowed-preset-btn active" data-speed="1.00" data-rev="0" data-decay="3.2">Normal</button>
              <button type="button" class="seg-btn slowed-preset-btn" data-speed="0.90" data-rev="34" data-decay="3.4">Dreamy</button>
              <button type="button" class="seg-btn slowed-preset-btn" data-speed="0.85" data-rev="48" data-decay="3.8">Slowed</button>
              <button type="button" class="seg-btn slowed-preset-btn" data-speed="0.80" data-rev="64" data-decay="4.4">Deep</button>
            </div>
            <div class="slider-row">
              <span class="s-lbl">Speed</span>
              <div class="pill-slider">
                <span class="pill-fill"></span>
                <input type="range" min="0.72" max="1.10" step="0.005" value="1.000" data-default="1.000" data-role="master-speed" aria-label="Master Speed" />
              </div>
              <span class="s-val" data-role="master-speed-val">1.00×</span>
            </div>
            <div class="slider-row">
              <span class="s-lbl">Reverb</span>
              <div class="pill-slider">
                <span class="pill-fill"></span>
                <input type="range" min="0" max="100" step="1" value="0" data-default="0" data-role="master-reverb" aria-label="Master Reverb" />
              </div>
              <span class="s-val" data-role="master-reverb-val">0%</span>
            </div>
            <div class="slider-row">
              <span class="s-lbl">Decay</span>
              <div class="pill-slider">
                <span class="pill-fill"></span>
                <input type="range" min="1.2" max="5.5" step="0.1" value="3.2" data-default="3.2" data-role="master-reverb-decay" aria-label="Master Reverb Decay" />
              </div>
              <span class="s-val" data-role="master-reverb-decay-val">3.2s</span>
            </div>
            <div class="slider-row">
              <span class="s-lbl">Tone</span>
              <div class="pill-slider">
                <span class="pill-fill"></span>
                <input type="range" min="0" max="100" step="1" value="45" data-default="45" data-role="master-reverb-tone" aria-label="Master Reverb Tone" />
              </div>
              <span class="s-val" data-role="master-reverb-tone-val">Warm</span>
            </div>
          </div>

          <div class="master-card quick-scenes">
            <span class="micro-label">HARMONIC PAIR PRESETS</span>
            <div class="scene-grid">
              <button type="button" class="btn btn-xs btn-scene" data-scene="gb" title="Load VHS -2 st &amp; Mai +1 st @ 104.5 BPM">Gb Maj Split</button>
              <button type="button" class="btn btn-xs btn-scene" data-scene="f" title="Load VHS -3 st &amp; Mai 0 st @ 104.5 BPM">F Maj (Orig Mai)</button>
              <button type="button" class="btn btn-xs btn-scene" data-scene="g" title="Load VHS -1 st &amp; Mai +2 st @ 104.5 BPM">G Maj Split</button>
              <button type="button" class="btn btn-xs btn-scene" data-scene="dj" title="Arm VHS Outro Hook -> Mai Bell Intro 8-bar transition">DJ Blend Cue</button>
            </div>
          </div>

          <div class="master-card shortcuts-card">
            <span class="micro-label">SHORTCUTS</span>
            <div class="shortcut-list">
              <span><kbd>Space</kbd> Play All</span>
              <span><kbd>Q–R</kbd> Decks 1–4</span>
              <span><kbd>1</kbd>–<kbd>4</kbd> Kill Low</span>
              <span><kbd>←</kbd><kbd>→</kbd> Crossfader</span>
              <span><kbd>Shift</kbd> Drag Cut</span>
              <span><kbd>Dbl-Click</kbd> Reset</span>
            </div>
          </div>
        </aside>
      </div>

      <!-- PER-TAB COLLAPSIBLE 10-BAND MASTER EQUALIZER -->
      <section class="master-eq-panel" data-role="master-eq-panel" aria-label="Master 10-Band Equalizer">
        <div class="master-eq-header">
          <div class="master-eq-left">
            <button type="button" role="switch" aria-checked="false" class="mac-switch" data-role="eq-enabled" title="Enable / Bypass 10-Band Master Equalizer" aria-label="Toggle 10-Band Master Equalizer">
              <span class="mac-switch-knob"></span>
            </button>
            <div class="master-eq-titles">
              <h2>Equalizer (10 Band)</h2>
              <span class="master-eq-summary" data-role="eq-summary">Bypassed · Master Bus &amp; WAV Export</span>
            </div>
          </div>
          <div class="master-eq-right">
            <label class="eq-preset-field">
              <span class="eq-preset-lbl">Preset</span>
              <select class="mini-select eq-preset-select" data-role="eq-preset" aria-label="Equalizer Preset">
                <option value="flat" selected>Flat</option>
                <option value="low-high-boost">Low &amp; High Boost</option>
                <option value="warm-synthwave">Warm Synthwave</option>
                <option value="deep-bass">Deep Bass</option>
                <option value="vocal-clarity">Vocal Clarity</option>
                <option value="club-punch">Club Punch</option>
                <option value="treble-air">Treble Air</option>
                <option value="custom">Custom</option>
              </select>
            </label>
            <button type="button" class="btn btn-mini btn-ghost" data-role="eq-reset" title="Reset all 10 bands to 0.0 dB">Reset</button>
            <button type="button" class="btn btn-mini btn-secondary btn-disclosure" data-role="eq-expand" aria-expanded="false" title="Show / hide 10-Band EQ faders">
              ${ICONS.sliders}<span class="disclosure-label">Expand</span>${ICONS.chevron}
            </button>
          </div>
        </div>
        <div class="master-eq-body hidden" data-role="eq-body">
          <div class="master-eq-well is-bypassed" data-role="eq-well">
            <div class="master-eq-scale" aria-hidden="true">
              <span>+12</span>
              <span>0 dB</span>
              <span>−12</span>
            </div>
            <div class="master-eq-bands">${eqBandsHtml}</div>
          </div>
        </div>
      </section>
    `;

    this.bindUI();
    this.syncMasterEqUI();
    this.updateMasterSlowedUI();
    this.updateCrossfaderBusLabels();
    this.updateWorkspaceMeta();
    return root;
  }

  bindUI() {
    this.rootEl.querySelectorAll(".master-eq-bands .led-eq-col").forEach(initLedEqCol);
    bindPillSliders(this.rootEl);

    // Workspace bar actions
    this.q('[data-role="ws-title"]').addEventListener("click", () => {
      const next = prompt("Rename mixer tab:", this.title);
      if (next && next.trim()) {
        this.setTitle(next.trim());
      }
    });
    this.q('[data-role="add-source"]').addEventListener("click", () => this.app.openAddSourceModal(this));
    this.q('[data-role="empty-add-source"]').addEventListener("click", () => this.app.openAddSourceModal(this));
    this.q('[data-role="cut-synced"]').addEventListener("click", () => this.cutSyncedDecksToNewTab());

    // Master Volume & Limiter
    this.q('[data-role="master-vol"]').addEventListener("input", (e) => {
      this.masterVolDb = parseFloat(e.target.value);
      this.q('[data-role="master-vol-val"]').textContent = `${this.masterVolDb.toFixed(1)} dB`;
      if (this.masterVolGain) {
        this.masterVolGain.gain.setTargetAtTime(dbToGain(this.masterVolDb), this.app.ctx.currentTime, 0.012);
      }
      this.markDirty();
    });

    this.q('[data-role="btn-limiter"]').addEventListener("click", () => {
      this.limiterOn = !this.limiterOn;
      const btn = this.q('[data-role="btn-limiter"]');
      btn.classList.toggle("active", this.limiterOn);
      btn.setAttribute("aria-checked", String(this.limiterOn));
      this.rewireLimiter();
      this.markDirty();
      showToast(`Master Soft Limiter: ${this.limiterOn ? "ON (-1.0 dBTP)" : "OFF"}`);
    });

    // Crossfader
    this.q('[data-role="crossfader"]').addEventListener("input", (e) => this.setCrossfader(parseFloat(e.target.value)));
    this.q('[data-role="xfade-curve"]').addEventListener("change", (e) => {
      this.xfadeCurve = e.target.value;
      this.updateRoutingGains();
      this.markDirty();
    });
    this.q('[data-role="snap-a"]').addEventListener("click", () => this.setCrossfader(0));
    this.q('[data-role="snap-mid"]').addEventListener("click", () => this.setCrossfader(0.5));
    this.q('[data-role="snap-b"]').addEventListener("click", () => this.setCrossfader(1));
    this.q('[data-role="autofade"]').addEventListener("click", () => this.triggerAutoFade(4.0));

    // Slowed + Reverb
    this.q('[data-role="master-speed"]').addEventListener("input", (e) => this.setMasterSpeed(parseFloat(e.target.value)));
    this.q('[data-role="master-reverb"]').addEventListener("input", (e) => this.setMasterReverbMix(parseFloat(e.target.value) / 100));
    this.q('[data-role="master-reverb-decay"]').addEventListener("input", (e) => this.setMasterReverbDecay(parseFloat(e.target.value)));
    this.q('[data-role="master-reverb-tone"]').addEventListener("input", (e) => this.setMasterReverbTone(parseFloat(e.target.value) / 100));

    this.rootEl.querySelectorAll(".slowed-preset-btn").forEach((btn) => {
      btn.addEventListener("click", () => {
        this.setMasterSlowedReverb({
          speed: parseFloat(btn.dataset.speed),
          reverbMix: parseFloat(btn.dataset.rev) / 100,
          reverbDecay: parseFloat(btn.dataset.decay),
        });
        showToast(`${this.title}: ${btn.textContent} (${parseFloat(btn.dataset.speed).toFixed(2)}× · ${btn.dataset.rev}% reverb)`);
      });
    });

    // Quick Harmonic Scenes
    this.rootEl.querySelectorAll("[data-scene]").forEach((btn) => {
      btn.addEventListener("click", () => this.applyScene(btn.dataset.scene));
    });

    // 10-Band Master Equalizer
    this.q('[data-role="eq-enabled"]').addEventListener("click", () => {
      this.setMasterEqEnabled(!this.masterEqEnabled);
      this.markDirty();
    });
    this.q('[data-role="eq-preset"]').addEventListener("change", (e) => {
      this.applyMasterEqPreset(e.target.value, true);
      this.markDirty();
    });
    this.q('[data-role="eq-reset"]').addEventListener("click", () => {
      this.resetMasterEq();
      this.markDirty();
    });
    this.q('[data-role="eq-expand"]').addEventListener("click", () => this.toggleMasterEqDrawer());
    this.q('[data-role="open-master-eq"]').addEventListener("click", () => {
      this.toggleMasterEqDrawer(true);
      this.q('[data-role="master-eq-panel"]')?.scrollIntoView({ behavior: "smooth", block: "nearest" });
    });

    for (let i = 0; i < MASTER_EQ_FREQS.length; i++) {
      this.q(`[data-role="eq-band-${i}"]`)?.addEventListener("input", (e) => {
        this.setMasterEqBand(i, parseFloat(e.target.value), true);
        this.markDirty();
      });
    }
  }

  setTitle(newTitle) {
    this.title = newTitle;
    const el = this.q('[data-role="ws-title"]');
    if (el) el.textContent = newTitle;
    this.markDirty();
    this.app.renderTabBar();
    if (this.isActive) this.app.syncTopBarFromActiveTab();
  }

  // ==================== MULTI-SOURCE DECK MANAGEMENT ====================
  async addDeck(options = {}) {
    const uid = options.uid || nextUid("d");
    const index = this.decks.length;
    const defaultAssign = index === 0 ? "A" : index === 1 ? "B" : "THRU";
    const xfadeAssign = options.xfadeAssign || defaultAssign;
    const colorIdx = options.colorIdx !== undefined ? options.colorIdx : this._colorCursor++;

    const deck = new DeckEngine({
      uid,
      index,
      colorIdx,
      tab: this,
      app: this.app,
      xfadeAssign,
    });
    this.decks.push(deck);

    const grid = this.q('[data-role="decks-grid"]');
    grid.appendChild(deck.renderElement());

    if (this.graphBuilt && this.app.ctx) {
      deck.initNodes(this.app.ctx, this.masterSum, this.reverbConvolver);
    }

    this.refreshDeckGridLayout();

    if (options.slice) {
      deck.loadInMemorySlice(options.slice);
    } else if (options.variantId) {
      await deck.loadVariant(options.variantId, false);
      if (options.state) deck.applyStateSnapshot(options.state);
    } else if (options.sliceUrl) {
      await deck.loadSliceUrl(options.sliceUrl, options.sliceMeta || {});
      if (options.state) deck.applyStateSnapshot(options.state);
    } else if (options.localFile) {
      await deck.loadLocalFile(options.localFile);
    } else if (options.state) {
      deck.applyStateSnapshot(options.state);
    }

    this.updateRoutingGains();
    this.updateWorkspaceMeta();
    return deck;
  }

  removeDeck(uid) {
    const idx = this.decks.findIndex((d) => d.uid === uid);
    if (idx === -1) return;
    const [removed] = this.decks.splice(idx, 1);
    removed.dispose();
    this.refreshDeckGridLayout();
    this.updateRoutingGains();
    this.onPlaybackStateChanged();
    this.markDirty();
    showToast(`Removed source "${removed.title}"`);
  }

  refreshDeckGridLayout() {
    const grid = this.q('[data-role="decks-grid"]');
    const empty = this.q('[data-role="decks-empty"]');
    if (!grid) return;

    this.decks.forEach((d, idx) => d.updateIndexDisplay(idx));
    grid.classList.toggle("decks-grid--single", this.decks.length <= 1);
    grid.classList.toggle("hidden", this.decks.length === 0);
    empty?.classList.toggle("hidden", this.decks.length > 0);

    this.updateCrossfaderBusLabels();
    this.updateWorkspaceMeta();
    this.app.renderTabBar();
    requestAnimationFrame(() => this.redrawAllCanvases());
  }

  updateWorkspaceMeta() {
    const el = this.q('[data-role="ws-meta"]');
    if (!el) return;
    const n = this.decks.length;
    const effBpm = this.masterBpm * this.masterSpeed;
    const revTxt = this.masterReverbMix >= 0.01 ? ` · ${Math.round(this.masterReverbMix * 100)}% rev` : "";
    el.textContent = `${n} ${n === 1 ? "source" : "sources"} · ${effBpm.toFixed(1)} BPM${revTxt}`;
  }

  updateCrossfaderBusLabels() {
    const aCount = this.decks.filter((d) => d.xfadeAssign === "A").length;
    const bCount = this.decks.filter((d) => d.xfadeAssign === "B").length;
    const thruCount = this.decks.filter((d) => d.xfadeAssign === "THRU").length;
    const lblA = this.q('[data-role="xfade-lbl-a"]');
    const lblB = this.q('[data-role="xfade-lbl-b"]');
    const thruEl = this.q('[data-role="xfade-thru-note"]');
    if (lblA) lblA.textContent = `A (${aCount})`;
    if (lblB) lblB.textContent = `B (${bCount})`;
    if (thruEl) {
      thruEl.classList.toggle("hidden", thruCount === 0);
      thruEl.textContent = `${thruCount} ${thruCount === 1 ? "source" : "sources"} on THRU (unity bypass)`;
    }
  }

  // ==================== TAB ACTIVATION / AUTO-PAUSE ====================
  async activate() {
    this.isActive = true;
    this.rootEl.classList.remove("hidden");
    this.ensureAudioGraph();
    if (this.tabOutputGain && this.app.ctx) {
      this.tabOutputGain.gain.setTargetAtTime(1.0, this.app.ctx.currentTime, 0.012);
    }

    if (!this.hydrated && this.pendingSavedClip) {
      await this.hydrateFromSavedClip(this.pendingSavedClip);
    }

    requestAnimationFrame(() => this.redrawAllCanvases());
  }

  deactivate() {
    this.isActive = false;
    this.pauseAll();
    if (this.autoFadeRaf) {
      cancelAnimationFrame(this.autoFadeRaf);
      this.autoFadeRaf = null;
      const btn = this.q('[data-role="autofade"]');
      if (btn) {
        btn.classList.remove("active");
        btn.textContent = "Auto-Fade 4s";
      }
    }
    if (this.mediaRecorder && this.mediaRecorder.state === "recording") {
      this.toggleRecordLive();
    }
    if (this.tabOutputGain && this.app.ctx) {
      this.tabOutputGain.gain.setTargetAtTime(0.0, this.app.ctx.currentTime, 0.015);
    }
    this.rootEl.classList.add("hidden");
  }

  pauseAll() {
    for (const d of this.decks) d.pause();
    this.onPlaybackStateChanged();
  }

  togglePlayAll() {
    this.ensureAudioGraph();
    if (this.isAnyPlaying()) {
      this.pauseAll();
    } else {
      const t0 = this.app.ctx.currentTime + 0.06;
      for (const d of this.decks) {
        if (!d.buffer) continue;
        let off = d.position;
        if (off >= d.buffer.duration - 0.05) off = d.cuePoint;
        d.startAt(t0 + d.entryDelay, off);
      }
      this.onPlaybackStateChanged();
    }
  }

  cueAll() {
    for (const d of this.decks) d.jumpToCue(true);
    this.onPlaybackStateChanged();
  }

  syncAll(toast = true) {
    for (const d of this.decks) d.syncToMaster();
    if (toast) showToast(`Synced ${this.decks.length} sources to ${this.masterBpm.toFixed(1)} BPM`);
  }

  onPlaybackStateChanged() {
    this.app.renderTabBar();
    if (this.isActive) this.app.syncTopBarFromActiveTab();
  }

  // ==================== MASTER CONTROLS & 10-BAND EQ ====================
  setMasterBpm(bpm) {
    this.masterBpm = clamp(Math.round(bpm * 10) / 10, 70, 150);
    for (const d of this.decks) d.updateReadouts();
    this.updateMasterSlowedUI();
    this.updateWorkspaceMeta();
    if (this.isActive) this.app.syncTopBarFromActiveTab();
  }

  setMasterSpeed(rate) {
    this.masterSpeed = clamp(rate, 0.72, 1.10);
    for (const d of this.decks) d.syncToMaster();
    this.updateMasterSlowedUI();
    this.updateWorkspaceMeta();
    this.markDirty();
  }

  setMasterReverbMix(mix, mark = true) {
    this.masterReverbMix = clamp(mix, 0, 1);
    if (this.app.ctx && this.masterDryGain && this.masterRevSend) {
      const now = this.app.ctx.currentTime;
      const dry = Math.cos(this.masterReverbMix * 0.4 * Math.PI * 0.5);
      this.masterDryGain.gain.setTargetAtTime(dry, now, 0.015);
      this.masterRevSend.gain.setTargetAtTime(this.masterReverbMix * 1.15, now, 0.015);
    }
    this.updateMasterSlowedUI();
    this.updateWorkspaceMeta();
    if (mark) this.markDirty();
  }

  setMasterReverbDecay(sec) {
    this.masterReverbDecay = clamp(sec, 1.2, 5.5);
    this.updateMasterSlowedUI();
    this.markDirty();
    if (this.app.ctx && this.reverbConvolver) {
      clearTimeout(this.masterReverbDecayTimer);
      this.masterReverbDecayTimer = setTimeout(() => {
        if (this.app.ctx && this.reverbConvolver) {
          this.reverbConvolver.buffer = createReverbImpulse(this.app.ctx, this.masterReverbDecay, 2.6, this.masterReverbTone);
        }
      }, 120);
    }
  }

  setMasterReverbTone(tone) {
    this.masterReverbTone = clamp(tone, 0, 1);
    if (this.app.ctx && this.reverbLpf) {
      this.reverbLpf.frequency.setTargetAtTime(reverbToneFreq(this.masterReverbTone), this.app.ctx.currentTime, 0.02);
    }
    this.updateMasterSlowedUI();
    this.markDirty();
  }

  setMasterSlowedReverb({ speed, reverbMix, reverbDecay, reverbTone } = {}) {
    if (typeof speed === "number") this.setMasterSpeed(speed);
    if (typeof reverbMix === "number") this.setMasterReverbMix(reverbMix);
    if (typeof reverbDecay === "number") this.setMasterReverbDecay(reverbDecay);
    if (typeof reverbTone === "number") this.setMasterReverbTone(reverbTone);
  }

  updateMasterSlowedUI() {
    const sp = this.q('[data-role="master-speed"]');
    const rv = this.q('[data-role="master-reverb"]');
    const dc = this.q('[data-role="master-reverb-decay"]');
    const tn = this.q('[data-role="master-reverb-tone"]');
    if (sp) { sp.value = this.masterSpeed.toFixed(3); syncPillSlider(sp); }
    if (rv) { rv.value = Math.round(this.masterReverbMix * 100); syncPillSlider(rv); }
    if (dc) { dc.value = this.masterReverbDecay.toFixed(1); syncPillSlider(dc); }
    if (tn) { tn.value = Math.round(this.masterReverbTone * 100); syncPillSlider(tn); }

    const spVal = this.q('[data-role="master-speed-val"]');
    const rvVal = this.q('[data-role="master-reverb-val"]');
    const dcVal = this.q('[data-role="master-reverb-decay-val"]');
    const tnVal = this.q('[data-role="master-reverb-tone-val"]');
    const rd = this.q('[data-role="slowed-readout"]');
    if (spVal) spVal.textContent = `${this.masterSpeed.toFixed(2)}×`;
    if (rvVal) rvVal.textContent = `${Math.round(this.masterReverbMix * 100)}%`;
    if (dcVal) dcVal.textContent = `${this.masterReverbDecay.toFixed(1)}s`;
    if (tnVal) tnVal.textContent = reverbToneLabel(this.masterReverbTone);
    if (rd) {
      const effBpm = this.masterBpm * this.masterSpeed;
      if (Math.abs(this.masterSpeed - 1.0) < 0.004 && this.masterReverbMix < 0.005) {
        rd.textContent = "1.00× · 0% rev";
      } else {
        rd.textContent = `${effBpm.toFixed(1)} BPM · ${Math.round(this.masterReverbMix * 100)}% rev`;
      }
    }

    this.rootEl?.querySelectorAll(".slowed-preset-btn").forEach((btn) => {
      const ps = parseFloat(btn.dataset.speed);
      const pr = parseFloat(btn.dataset.rev);
      const match = Math.abs(this.masterSpeed - ps) < 0.008 && Math.abs(Math.round(this.masterReverbMix * 100) - pr) <= 2;
      btn.classList.toggle("active", match);
    });
  }

  setCrossfader(val, cancelAuto = true) {
    if (cancelAuto && this.autoFadeRaf) {
      cancelAnimationFrame(this.autoFadeRaf);
      this.autoFadeRaf = null;
      const btn = this.q('[data-role="autofade"]');
      if (btn) {
        btn.classList.remove("active");
        btn.textContent = "Auto-Fade 4s";
      }
    }
    this.crossfader = clamp(val, 0, 1);
    const cfEl = this.q('[data-role="crossfader"]');
    if (cfEl) {
      cfEl.value = this.crossfader.toFixed(3);
      syncPillSlider(cfEl);
    }
    const pctB = Math.round(this.crossfader * 100);
    const pctA = 100 - pctB;
    const rd = this.q('[data-role="xfade-readout"]');
    if (rd) rd.textContent = `${pctA} / ${pctB}`;
    this.q('[data-role="snap-a"]')?.classList.toggle("active", this.crossfader <= 0.02);
    this.q('[data-role="snap-mid"]')?.classList.toggle("active", Math.abs(this.crossfader - 0.5) <= 0.02);
    this.q('[data-role="snap-b"]')?.classList.toggle("active", this.crossfader >= 0.98);
    this.updateRoutingGains();
  }

  triggerAutoFade(durationSec = 4.0) {
    const btn = this.q('[data-role="autofade"]');
    if (this.autoFadeRaf) {
      cancelAnimationFrame(this.autoFadeRaf);
      this.autoFadeRaf = null;
      btn.classList.remove("active");
      btn.textContent = "Auto-Fade 4s";
      return;
    }
    const startVal = this.crossfader;
    const targetVal = startVal < 0.5 ? 1.0 : 0.0;
    const startMs = performance.now();
    btn.classList.add("active");

    const step = (now) => {
      const p = clamp((now - startMs) / (durationSec * 1000), 0, 1);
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

  applyMasterEq(t) {
    if (!this.masterEqNodes.length || !this.app.ctx) return;
    const now = t ?? this.app.ctx.currentTime;
    for (let i = 0; i < this.masterEqNodes.length; i++) {
      const targetDb = this.masterEqEnabled ? this.masterEqGains[i] : 0;
      this.masterEqNodes[i].gain.setTargetAtTime(targetDb, now, 0.015);
    }
  }

  syncMasterEqUI() {
    const sw = this.q('[data-role="eq-enabled"]');
    const well = this.q('[data-role="eq-well"]');
    const summary = this.q('[data-role="eq-summary"]');
    const presetSel = this.q('[data-role="eq-preset"]');
    const chipDot = this.q('[data-role="eq-chip-dot"]');
    const chipBtn = this.q('[data-role="open-master-eq"]');

    if (sw) {
      sw.classList.toggle("active", this.masterEqEnabled);
      sw.setAttribute("aria-checked", String(this.masterEqEnabled));
    }
    if (well) well.classList.toggle("is-bypassed", !this.masterEqEnabled);
    if (presetSel) presetSel.value = this.masterEqPreset;
    if (chipDot) {
      chipDot.classList.toggle("status-dot--ready", this.masterEqEnabled);
      chipDot.classList.toggle("status-dot--muted", !this.masterEqEnabled);
    }
    if (chipBtn) chipBtn.classList.toggle("active", this.masterEqEnabled);

    if (summary) {
      if (!this.masterEqEnabled) {
        summary.textContent = "Bypassed · Master Bus & WAV Export";
      } else {
        const pInfo = MASTER_EQ_PRESETS[this.masterEqPreset];
        const name = pInfo ? pInfo.label : "Custom Curve";
        const peakBoost = Math.max(...this.masterEqGains.map((v) => Math.abs(v)));
        summary.textContent = `Active · ${name} (±${peakBoost.toFixed(1)} dB max)`;
      }
    }

    for (let i = 0; i < MASTER_EQ_FREQS.length; i++) {
      const g = this.masterEqGains[i];
      const inp = this.q(`[data-role="eq-band-${i}"]`);
      const valEl = this.q(`[data-role="eq-val-${i}"]`);
      if (inp) inp.value = String(g);
      if (valEl) valEl.textContent = `${g > 0 ? "+" : ""}${g.toFixed(1)}`;
      const col = this.q(`[data-master-band="${i}"]`);
      if (col) syncLedEqCol(col);
    }
  }

  setMasterEqEnabled(enabled) {
    this.masterEqEnabled = Boolean(enabled);
    this.applyMasterEq();
    this.syncMasterEqUI();
  }

  setMasterEqBand(idx, db, markCustom = true) {
    if (idx < 0 || idx >= MASTER_EQ_FREQS.length) return;
    this.masterEqGains[idx] = clamp(Math.round(db * 2) / 2, -12, 12);
    if (markCustom) {
      this.masterEqPreset = "custom";
      if (!this.masterEqEnabled && Math.abs(this.masterEqGains[idx]) >= 0.5) {
        this.masterEqEnabled = true;
      }
    }
    this.applyMasterEq();
    this.syncMasterEqUI();
  }

  applyMasterEqPreset(presetKey, autoEnable = true) {
    const def = MASTER_EQ_PRESETS[presetKey];
    if (!def) {
      this.masterEqPreset = "custom";
      this.syncMasterEqUI();
      return;
    }
    this.masterEqPreset = presetKey;
    this.masterEqGains = def.gains.slice();
    if (autoEnable && presetKey !== "flat") this.masterEqEnabled = true;
    this.applyMasterEq();
    this.syncMasterEqUI();
  }

  resetMasterEq() {
    this.masterEqPreset = "flat";
    this.masterEqGains = new Array(MASTER_EQ_FREQS.length).fill(0);
    this.applyMasterEq();
    this.syncMasterEqUI();
    showToast("Master 10-Band EQ reset to Flat (0.0 dB)");
  }

  toggleMasterEqDrawer(forceOpen = null) {
    const body = this.q('[data-role="eq-body"]');
    const btn = this.q('[data-role="eq-expand"]');
    if (!body || !btn) return;
    this.masterEqExpanded = forceOpen !== null ? Boolean(forceOpen) : !this.masterEqExpanded;
    body.classList.toggle("hidden", !this.masterEqExpanded);
    btn.setAttribute("aria-expanded", String(this.masterEqExpanded));
    const lbl = btn.querySelector(".disclosure-label");
    if (lbl) lbl.textContent = this.masterEqExpanded ? "Hide" : "Expand";
    if (this.masterEqExpanded) this.syncMasterEqUI();
  }

  // ==================== HARMONIC SCENES ====================
  async applyScene(mode) {
    this.rootEl.querySelectorAll("[data-scene]").forEach((b) => b.classList.toggle("active", b.dataset.scene === mode));
    while (this.decks.length < 2) {
      await this.addDeck();
    }
    const d0 = this.decks[0];
    const d1 = this.decks[1];

    if (mode === "gb" || mode === "f" || mode === "g") {
      const map = {
        gb: ["a_gb_1045", "b_gb_1045", "Gb maj Split (-2 st / +1 st)"],
        f: ["a_f_1045", "b_f_1045", "F maj (-3 st / Original Mai)"],
        g: ["a_g_1045", "b_g_1045", "G maj Split (-1 st / +2 st)"],
      };
      const [vidA, vidB, label] = map[mode];
      this.setMasterBpm(104.5);
      await Promise.all([d0.loadVariant(vidA, false), d1.loadVariant(vidB, false)]);
      d0.setXfadeAssign("A");
      d1.setXfadeAssign("B");
      d0.entryDelay = 0;
      d1.entryDelay = 0;
      const d0El = d0.q('[data-role="delay"]');
      const d1El = d1.q('[data-role="delay"]');
      if (d0El) { d0El.value = "0"; syncPillSlider(d0El); }
      if (d1El) { d1El.value = "0"; syncPillSlider(d1El); }
      d0.updateReadouts();
      d1.updateReadouts();
      this.xfadeCurve = "full-blend";
      const cfSel = this.q('[data-role="xfade-curve"]');
      if (cfSel) cfSel.value = "full-blend";
      this.setCrossfader(0.5);
      this.syncAll(false);
      showToast(`Scene loaded: ${label} @ 104.5 BPM`);
    } else if (mode === "dj") {
      this.setMasterBpm(104.5);
      const aOutro = d0.cues.find((c) => c.label.includes("Outro Hook"));
      const bIntro = d1.cues.find((c) => c.label.includes("Bell Intro"));
      if (aOutro) { d0.cuePoint = aOutro.time; d0.position = aOutro.time; }
      if (bIntro) { d1.cuePoint = bIntro.time; d1.position = bIntro.time; }
      const eightBars = (8 * 4 * 60) / 104.5;
      d0.entryDelay = 0;
      d1.entryDelay = Math.round(eightBars * 20) / 20;
      const d0El = d0.q('[data-role="delay"]');
      const d1El = d1.q('[data-role="delay"]');
      if (d0El) { d0El.value = "0"; syncPillSlider(d0El); }
      if (d1El) { d1El.value = d1.entryDelay.toFixed(2); syncPillSlider(d1El); }
      this.xfadeCurve = "full-blend";
      const cfSel = this.q('[data-role="xfade-curve"]');
      if (cfSel) cfSel.value = "full-blend";
      this.setCrossfader(0.5);
      d0.updateReadouts();
      d1.updateReadouts();
      d0.drawWaveform();
      d1.drawWaveform();
      showToast("DJ Blend Cue armed: Deck 1 Outro Hook plays 8 bars, then Deck 2 enters on beat!");
    }
  }

  // ==================== SYNCED MULTI-DECK CUT -> NEW TAB ====================
  cutSyncedDecksToNewTab() {
    const anySolo = this.decks.some((d) => d.solo);
    const active = this.decks.filter((d) => d.buffer && !d.muted && (!anySolo || d.solo));
    if (active.length === 0) {
      showToast("No audible loaded sources to cut");
      return;
    }

    const slices = [];
    for (const d of active) {
      const slice = d.extractCutSlice();
      if (slice) slices.push(slice);
    }
    if (slices.length === 0) return;

    const titleParts = slices.slice(0, 2).map((s) => s.title);
    const tabTitle =
      slices.length === 1
        ? slices[0].suggestedTabTitle
        : `${titleParts.join(" × ")}${slices.length > 2 ? ` +${slices.length - 2}` : ""}`;

    this.app.createTabFromSlices(slices, {
      title: tabTitle.slice(0, 80),
      masterBpm: this.masterBpm,
      masterSpeed: this.masterSpeed,
      masterReverbMix: this.masterReverbMix,
      masterReverbDecay: this.masterReverbDecay,
      masterReverbTone: this.masterReverbTone,
      crossfader: this.crossfader,
      xfadeCurve: this.xfadeCurve,
      masterEq: {
        enabled: this.masterEqEnabled,
        preset: this.masterEqPreset,
        gains: this.masterEqGains.slice(),
      },
    });
  }

  // ==================== LIVE RECORD & OFFLINE 48kHz WAV EXPORT ====================
  toggleRecordLive() {
    this.ensureAudioGraph();
    const btn = document.getElementById("btn-record-live");
    const lbl = document.getElementById("record-label");

    if (this.mediaRecorder && this.mediaRecorder.state === "recording") {
      this.mediaRecorder.stop();
      clearInterval(this.recTimerInterval);
      btn?.classList.remove("recording");
      if (lbl) lbl.textContent = "Record";
      return;
    }

    if (typeof MediaRecorder === "undefined") {
      showToast("MediaRecorder is not supported in this browser");
      return;
    }

    const candidates = ["audio/webm;codecs=opus", "audio/webm", "audio/ogg;codecs=opus", "audio/mp4"];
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
      const safeTitle = this.title.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 40) || "Mix";
      triggerDownload(blob, `${safeTitle}_Live_${stamp}.${ext}`);
      showToast(`Saved live recording (${(blob.size / 1e6).toFixed(2)} MB)`);
    };

    this.mediaRecorder.start(250);
    this.recStartTime = Date.now();
    btn?.classList.add("recording");
    if (lbl) lbl.textContent = "REC 0:00";
    this.recTimerInterval = setInterval(() => {
      const s = Math.floor((Date.now() - this.recStartTime) / 1000);
      if (lbl) lbl.textContent = `REC ${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
    }, 500);
    showToast(`Recording "${this.title}" live bus…`);
  }

  async renderCurrentMixToAudioBuffer(options = {}) {
    const { startMode = "cue", fadeOutSec = 0 } = options;
    const anySolo = this.decks.some((d) => d.solo);
    const xf = computeCrossfadeGains(this.crossfader, this.xfadeCurve);

    const activeDecks = this.decks.filter((d) => {
      if (!d.buffer || d.muted || (anySolo && !d.solo)) return false;
      const g = d.xfadeAssign === "A" ? xf.a : d.xfadeAssign === "B" ? xf.b : 1.0;
      return g > 0.001;
    });
    if (activeDecks.length === 0) {
      throw new Error("No audible sources to render (check mute/solo/crossfader)");
    }

    const getStartOff = (d) => {
      if (startMode === "cue") return clamp(d.cuePoint, 0, Math.max(0, d.buffer.duration - 0.05));
      return d.position >= d.buffer.duration - 0.05 ? d.cuePoint : d.position;
    };

    let totalDur = 0;
    let anyMidStart = false;
    for (const d of activeDecks) {
      const startOff = getStartOff(d);
      if (startOff > 0.5) anyMidStart = true;
      if (!d.loopActive) {
        const rem = Math.max(0, (d.buffer.duration - startOff) / d.playbackRate);
        totalDur = Math.max(totalDur, d.entryDelay + rem);
      }
    }
    const revTailPad = this.masterReverbMix > 0.01 ? Math.min(this.masterReverbDecay * 0.85, 4.0) : 0;
    if (totalDur <= 0) totalDur = 60.0;
    totalDur = Math.min(totalDur + Math.max(1.5, revTailPad), 340.0);

    const sr = 48000;
    const offline = new OfflineAudioContext(2, Math.ceil(totalDur * sr), sr);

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

    const masterEnv = offline.createGain();
    const fadeInSec = anyMidStart ? 0.025 : 0.010;
    masterEnv.gain.setValueAtTime(0.0, 0.0);
    masterEnv.gain.linearRampToValueAtTime(1.0, fadeInSec);
    if (fadeOutSec > 0.1 && totalDur > fadeOutSec + 0.3) {
      const curveN = 256;
      const fadeCurve = new Float32Array(curveN);
      for (let i = 0; i < curveN; i++) {
        fadeCurve[i] = 0.5 * (1 + Math.cos((Math.PI * i) / (curveN - 1)));
      }
      masterEnv.gain.setValueAtTime(1.0, totalDur - fadeOutSec);
      masterEnv.gain.setValueCurveAtTime(fadeCurve, totalDur - fadeOutSec, fadeOutSec);
    }

    const masterVol = offline.createGain();
    masterVol.gain.value = dbToGain(this.masterVolDb);
    masterPostMix.connect(masterEnv);

    let postEnv = masterEnv;
    if (this.masterEqEnabled && this.masterEqGains.some((g) => Math.abs(g) >= 0.05)) {
      for (let i = 0; i < MASTER_EQ_FREQS.length; i++) {
        const band = offline.createBiquadFilter();
        band.type = "peaking";
        band.frequency.value = MASTER_EQ_FREQS[i];
        band.Q.value = 1.41;
        band.gain.value = this.masterEqGains[i];
        postEnv.connect(band);
        postEnv = band;
      }
    }
    postEnv.connect(masterVol);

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
      fader.gain.value = d.xfadeAssign === "A" ? xf.a : d.xfadeAssign === "B" ? xf.b : 1.0;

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
    if (!this.decks.some((d) => d.buffer)) {
      showToast("Load at least one audio source before exporting");
      return;
    }
    const btn = document.getElementById("btn-export-wav");
    const lbl = btn?.querySelector(".export-label");
    if (btn) btn.disabled = true;
    if (lbl) lbl.textContent = "Rendering WAV…";
    showToast(`Rendering "${this.title}" to 48 kHz lossless WAV…`, 8000);

    try {
      const rendered = await this.renderCurrentMixToAudioBuffer({ startMode: "position" });
      const wavBlob = encodeWav16(rendered);
      const safeName = this.title.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 48) || "Mix";
      triggerDownload(wavBlob, `${safeName}_${this.masterBpm.toFixed(1).replace(".", "_")}bpm.wav`);
      showToast(`Exported lossless WAV (${(wavBlob.size / 1e6).toFixed(1)} MB · ${fmtTime(rendered.duration)})`);
    } catch (err) {
      console.error(err);
      showToast(`WAV export failed: ${err.message}`);
    } finally {
      if (btn) btn.disabled = false;
      if (lbl) lbl.textContent = "Export WAV";
    }
  }

  // ==================== SAVE / HYDRATE PERSISTENCE (v1 + v2) ====================
  buildMasterStateSnapshot() {
    return {
      masterBpm: this.masterBpm,
      masterSpeed: Math.round(this.masterSpeed * 1000) / 1000,
      masterReverbMix: Math.round(this.masterReverbMix * 1000) / 1000,
      masterReverbDecay: Math.round(this.masterReverbDecay * 10) / 10,
      masterReverbTone: Math.round(this.masterReverbTone * 100) / 100,
      crossfader: Math.round(this.crossfader * 1000) / 1000,
      xfadeCurve: this.xfadeCurve,
      masterVolDb: this.masterVolDb,
      limiterOn: this.limiterOn,
      masterEq: {
        enabled: this.masterEqEnabled,
        preset: this.masterEqPreset,
        gains: this.masterEqGains.slice(),
      },
    };
  }

  applyMasterStateSnapshot(ms) {
    if (!ms) return;
    if (typeof ms.masterBpm === "number") this.masterBpm = ms.masterBpm;
    if (ms.xfadeCurve) {
      this.xfadeCurve = ms.xfadeCurve;
      const cfSel = this.q('[data-role="xfade-curve"]');
      if (cfSel) cfSel.value = ms.xfadeCurve;
    }
    if (typeof ms.crossfader === "number") this.setCrossfader(ms.crossfader);
    if (typeof ms.masterVolDb === "number") {
      this.masterVolDb = ms.masterVolDb;
      const mv = this.q('[data-role="master-vol"]');
      if (mv) { mv.value = String(this.masterVolDb); syncPillSlider(mv); }
      const mvLbl = this.q('[data-role="master-vol-val"]');
      if (mvLbl) mvLbl.textContent = `${this.masterVolDb.toFixed(1)} dB`;
      if (this.masterVolGain && this.app.ctx) {
        this.masterVolGain.gain.setTargetAtTime(dbToGain(this.masterVolDb), this.app.ctx.currentTime, 0.012);
      }
    }
    if (typeof ms.limiterOn === "boolean") {
      this.limiterOn = ms.limiterOn;
      const lBtn = this.q('[data-role="btn-limiter"]');
      if (lBtn) {
        lBtn.classList.toggle("active", this.limiterOn);
        lBtn.setAttribute("aria-checked", String(this.limiterOn));
      }
      this.rewireLimiter();
    }
    this.masterSpeed = typeof ms.masterSpeed === "number" ? clamp(ms.masterSpeed, 0.72, 1.10) : 1.0;
    this.masterReverbMix = typeof ms.masterReverbMix === "number" ? clamp(ms.masterReverbMix, 0, 1) : 0.0;
    this.masterReverbDecay = typeof ms.masterReverbDecay === "number" ? clamp(ms.masterReverbDecay, 1.2, 5.5) : 3.2;
    this.masterReverbTone = typeof ms.masterReverbTone === "number" ? clamp(ms.masterReverbTone, 0, 1) : 0.45;
    this.setMasterReverbMix(this.masterReverbMix, false);
    this.updateMasterSlowedUI();

    if (ms.masterEq && Array.isArray(ms.masterEq.gains) && ms.masterEq.gains.length === MASTER_EQ_FREQS.length) {
      this.masterEqGains = ms.masterEq.gains.map((v) => clamp(Number(v) || 0, -12, 12));
      this.masterEqPreset = ms.masterEq.preset || "custom";
      this.masterEqEnabled = Boolean(ms.masterEq.enabled);
    } else {
      this.masterEqGains = new Array(MASTER_EQ_FREQS.length).fill(0);
      this.masterEqPreset = "flat";
      this.masterEqEnabled = false;
    }
    this.applyMasterEq();
    this.syncMasterEqUI();
    this.updateWorkspaceMeta();
  }

  async hydrateFromSavedClip(clip) {
    this.hydrated = true;
    this.pendingSavedClip = null;
    this.savedClipId = clip.id;
    this.title = clip.title || this.title;
    this.subtitle = clip.subtitle || "";
    const wsTitle = this.q('[data-role="ws-title"]');
    if (wsTitle) wsTitle.textContent = this.title;

    const ms = clip.masterState || clip.deckState || {};
    this.applyMasterStateSnapshot(ms);

    // Schema v2: arbitrary N-deck array
    if (Array.isArray(clip.decks) && clip.decks.length > 0) {
      for (const dk of clip.decks) {
        if (dk.sliceUrl) {
          await this.addDeck({
            uid: dk.slotId || nextUid("d"),
            xfadeAssign: dk.xfadeAssign || "THRU",
            sliceUrl: dk.sliceUrl,
            sliceMeta: {
              sliceFile: dk.sliceFile,
              trackKey: dk.trackKey || "A",
              title: dk.title || "Trimmed Slice",
              keyBadge: dk.keyLabel,
              baseBpm: dk.baseBpm || ms.masterBpm || 104.5,
              beatPhase: dk.beatPhase || 0,
              semitones: dk.semitones ?? 0,
              sectionRange: dk.sectionRange || "",
              cues: dk.cues || [],
              cueSec: dk.cueSec ?? 0,
            },
            state: dk,
          });
        } else if (dk.variantId && this.app.findVariantById(dk.variantId)) {
          await this.addDeck({
            uid: dk.slotId || nextUid("d"),
            xfadeAssign: dk.xfadeAssign || "THRU",
            variantId: dk.variantId,
            state: dk,
          });
        } else {
          await this.addDeck({ uid: dk.slotId || nextUid("d"), xfadeAssign: dk.xfadeAssign || "THRU", state: dk });
        }
      }
    } else if (clip.sources && (clip.sources.A || clip.sources.B)) {
      // Legacy v1 clip with trimmed WAV source slices
      const ds = clip.deckState || {};
      for (const key of ["A", "B"]) {
        const src = clip.sources[key];
        if (!src || !src.url) continue;
        const ts = ds[key] || {};
        await this.addDeck({
          xfadeAssign: key,
          sliceUrl: src.url,
          sliceMeta: {
            sliceFile: src.file,
            trackKey: key,
            title: src.shortLabel || src.label || `Source ${key}`,
            keyBadge: `${src.keyLabel || "Gb maj"} · ${(src.baseBpm || 104.5).toFixed(1)} BPM · Trimmed Slice`,
            baseBpm: src.baseBpm || 104.5,
            beatPhase: 0,
            semitones: src.semitones ?? 0,
            sectionRange: src.sectionRange || "",
            cues: src.cues || [],
            cueSec: 0,
          },
          state: {
            ...ts,
            cueSec: 0, // Trimmed source WAV already starts at 0:00
            xfadeAssign: key,
          },
        });
      }
    } else if (clip.deckState) {
      // Legacy v1 clip referencing catalog variants directly
      const ds = clip.deckState;
      for (const key of ["A", "B"]) {
        const ts = ds[key];
        if (!ts) continue;
        await this.addDeck({
          xfadeAssign: key,
          variantId: ts.variantId,
          state: { ...ts, xfadeAssign: key },
        });
      }
    }

    this.syncAll(false);
    this.dirty = false;
    this.app.renderTabBar();
    if (this.isActive) this.app.syncTopBarFromActiveTab();
  }

  async saveToServer({ title, subtitle, renderAudio, saveAsCopy, onStatus }) {
    const cleanTitle = (title || this.title || "Untitled Mix").trim();
    const cleanSub = (subtitle || "").trim();
    const masterState = this.buildMasterStateSnapshot();
    const deckSnapshots = this.decks.map((d) => d.getStateSnapshot("cue"));

    const tags = [
      `${this.decks.length} ${this.decks.length === 1 ? "Source" : "Sources"}`,
      `${(this.masterBpm * this.masterSpeed).toFixed(1)} BPM`,
      Math.abs(this.masterSpeed - 1.0) >= 0.005 ? `${this.masterSpeed.toFixed(2)}× Slowed` : "",
      this.masterReverbMix >= 0.01 ? `${Math.round(this.masterReverbMix * 100)}% Reverb` : "",
      this.masterEqEnabled ? "10-Band EQ" : "",
    ].filter(Boolean);

    const payload = {
      schemaVersion: 2,
      title: cleanTitle,
      subtitle: cleanSub || `${this.decks.length} sources @ ${(this.masterBpm * this.masterSpeed).toFixed(1)} BPM`,
      tags,
      markers: [],
      masterState,
      decks: deckSnapshots,
    };

    const isUpdate = Boolean(this.savedClipId && !saveAsCopy);
    onStatus?.(isUpdate ? "Updating saved tab metadata…" : "Creating saved clip manifest…");

    const resp = await fetch(isUpdate ? `/api/clips/${this.savedClipId}` : "/api/clips", {
      method: isUpdate ? "PUT" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (!resp.ok) {
      const err = await resp.json().catch(() => ({}));
      throw new Error(err.detail || "Failed to save tab");
    }
    let { clip } = await resp.json();

    // Upload any cut/local deck WAV slices that aren't yet stored on disk
    for (let i = 0; i < this.decks.length; i++) {
      const d = this.decks[i];
      if (d.buffer && (d.sourceType === "slice" || d.sourceType === "local") && (d.sliceDirty || !d.sliceFile || saveAsCopy)) {
        onStatus?.(`Saving Deck ${i + 1} audio slice WAV…`);
        const sliceBlob = encodeWav16(d.buffer);
        const sResp = await fetch(`/api/clips/${clip.id}/slice/${d.uid}`, {
          method: "POST",
          headers: { "Content-Type": "audio/wav" },
          body: sliceBlob,
        });
        if (!sResp.ok) {
          const err = await sResp.json().catch(() => ({}));
          throw new Error(err.detail || `Failed to save Deck ${i + 1} slice`);
        }
        const sData = await sResp.json();
        d.sliceFile = sData.sliceFile;
        d.sliceUrl = sData.sliceUrl;
        d.sliceDirty = false;
      }
    }

    if (renderAudio && this.decks.some((d) => d.buffer)) {
      onStatus?.("Rendering 48 kHz stereo mix WAV…");
      const rendered = await this.renderCurrentMixToAudioBuffer({ startMode: "cue" });
      const wavBlob = encodeWav16(rendered);
      onStatus?.("Uploading WAV & encoding 320k MP3…");
      const upResp = await fetch(`/api/clips/${clip.id}/audio`, {
        method: "POST",
        headers: { "Content-Type": "audio/wav" },
        body: wavBlob,
      });
      if (!upResp.ok) {
        const err = await upResp.json().catch(() => ({}));
        throw new Error(err.detail || "Failed to upload rendered mix audio");
      }
      const upData = await upResp.json();
      clip = upData.clip;
    }

    this.savedClipId = clip.id;
    this.title = clip.title;
    this.subtitle = clip.subtitle || "";
    this.dirty = false;
    const wsTitle = this.q('[data-role="ws-title"]');
    if (wsTitle) wsTitle.textContent = this.title;

    await this.app.loadSavedClipsList();
    this.app.renderTabBar();
    if (this.isActive) this.app.syncTopBarFromActiveTab();
    return clip;
  }

  // ==================== ANIMATION & CANVAS RENDERING ====================
  redrawAllCanvases() {
    for (const d of this.decks) {
      d.drawWaveform();
      d.drawMeter();
    }
    this.drawSpectrumAndMasterMeter();
  }

  tickAnimation() {
    for (const d of this.decks) {
      if (d.isPlaying) {
        d.updateReadouts();
        d.drawWaveform();
      }
      d.drawMeter();
    }
    this.drawSpectrumAndMasterMeter();
  }

  drawSpectrumAndMasterMeter() {
    const canvas = this.q('[data-role="master-spectrum"]');
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const p = getThemePalette();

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

      g.fillStyle = p.wellBg;
      g.fillRect(0, 0, W, H);

      g.strokeStyle = p.gridLine;
      g.lineWidth = 1;
      for (let r = 1; r <= 3; r++) {
        const y = (H * r) / 4;
        g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke();
      }

      if (this.analyserL && this.analyserR) {
        this.analyserL.getByteFrequencyData(this.freqL);
        this.analyserR.getByteFrequencyData(this.freqR);

        const bars = 32;
        const padX = 5;
        const padY = 6;
        const colGap = 2.5;
        const colW = Math.max(3, (W - padX * 2 - colGap * (bars - 1)) / bars);
        const cellH = 3;
        const cellGap = 2;
        const maxCells = Math.max(6, Math.floor((H - padY * 2) / (cellH + cellGap)));

        for (let i = 0; i < bars; i++) {
          const bin = Math.min(
            this.freqL.length - 1,
            Math.floor(Math.pow(i / bars, 1.55) * (this.freqL.length * 0.82))
          );
          const vAvg = ((this.freqL[bin] + this.freqR[bin]) / 510);
          const lit = Math.round(vAvg * maxCells);
          const x = padX + i * (colW + colGap);

          for (let c = 0; c < maxCells; c++) {
            const y = H - padY - (c + 1) * cellH - c * cellGap;
            const frac = (c + 1) / maxCells;
            if (c < lit) {
              if (frac > 0.88) g.fillStyle = p.ledRose;
              else if (frac > 0.74) g.fillStyle = p.ledAmber;
              else g.fillStyle = c % 2 === 0 ? p.specL : p.specR;
            } else {
              g.fillStyle = p.ledOff;
            }
            g.fillRect(x, y, colW, cellH);
          }
        }

        this.analyserL.getFloatTimeDomainData(this.timeL);
        this.analyserR.getFloatTimeDomainData(this.timeR);
        let pL = 0, pR = 0;
        for (let i = 0; i < this.timeL.length; i++) {
          const a = Math.abs(this.timeL[i]);
          const b = Math.abs(this.timeR[i]);
          if (a > pL) pL = a;
          if (b > pR) pR = b;
        }

        this.masterPeakL = Math.max(pL, this.masterPeakL * 0.84);
        this.masterPeakR = Math.max(pR, this.masterPeakR * 0.84);
        if (this.masterPeakL > this.masterHoldL) { this.masterHoldL = this.masterPeakL; this.masterHoldFramesL = 24; }
        else if (this.masterHoldFramesL > 0) this.masterHoldFramesL--;
        else this.masterHoldL *= 0.92;

        if (this.masterPeakR > this.masterHoldR) { this.masterHoldR = this.masterPeakR; this.masterHoldFramesR = 24; }
        else if (this.masterHoldFramesR > 0) this.masterHoldFramesR--;
        else this.masterHoldR *= 0.92;

        const maxP = Math.max(this.masterPeakL, this.masterPeakR);
        const db = gainToDb(maxP);
        const pkEl = this.q('[data-role="master-peak-db"]');
        if (pkEl) pkEl.textContent = db < -60 ? "−∞ dB" : `${db.toFixed(1)} dB`;

        const nL = clamp((gainToDb(this.masterPeakL) + 48) / 48, 0, 1);
        const nR = clamp((gainToDb(this.masterPeakR) + 48) / 48, 0, 1);
        const hL = clamp((gainToDb(this.masterHoldL) + 48) / 48, 0, 1);
        const hR = clamp((gainToDb(this.masterHoldR) + 48) / 48, 0, 1);
        drawSegmentedMeter(this.q('[data-role="master-meter"]'), [nL, nR], [hL, hR], 28);
      } else {
        drawSegmentedMeter(this.q('[data-role="master-meter"]'), [0, 0], [0, 0], 28);
      }
    }
  }

  dispose() {
    this.deactivate();
    for (const d of this.decks) d.dispose();
    this.decks = [];
    for (const n of [
      this.masterSum,
      this.masterDryGain,
      this.masterRevSend,
      this.masterPostMix,
      this.reverbConvolver,
      this.reverbHpf,
      this.reverbLpf,
      this.masterVolGain,
      this.limiterComp,
      this.limiterClipper,
      this.masterPostNode,
      this.tabOutputGain,
      ...this.masterEqNodes,
    ]) {
      try { n?.disconnect(); } catch (_) {}
    }
    this.rootEl?.remove();
    this.rootEl = null;
  }
}
