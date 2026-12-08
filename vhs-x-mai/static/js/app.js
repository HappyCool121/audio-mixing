/* Top-level Multi-Tab MixerApp Orchestrator — Shared AudioContext, Tab Manager & Modals */

import {
  clamp,
  computePeaks,
  fmtMarkerTime,
  fmtMb,
  fmtShortTime,
  nextUid,
} from "./audio-utils.js";
import { MixerTab } from "./mixer-tab.js";
import { ICONS, isLightTheme, showToast } from "./ui-widgets.js";

const $ = (id) => document.getElementById(id);

class MixerApp {
  constructor() {
    this.ctx = null;
    this.manifest = null;
    this.bufferCache = new Map(); // url -> { buffer, peaks }

    this.tabs = [];
    this.activeTab = null;

    // Saved Library modal state
    this.savedClips = [];
    this.libraryAudio = new Audio();
    this.libraryAudio.preload = "metadata";
    this.playingLibraryClipId = null;
    this.deleteConfirmId = null;
    this.deleteConfirmTimer = null;

    // Modal target tab for Add Source
    this._addSourceTargetTab = null;

    this.libraryAudio.addEventListener("ended", () => this.updateLibraryAudioUI(true));
    this.libraryAudio.addEventListener("pause", () => this.updateLibraryAudioUI());
    this.libraryAudio.addEventListener("play", () => this.updateLibraryAudioUI());
    this.libraryAudio.addEventListener("timeupdate", () => this.updateLibraryAudioUI());

    this.bindGlobalUI();
    this.boot();
  }

  ensureAudioReady() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      this.ctx = new AudioCtx({ sampleRate: 48000 });
    }
    if (this.ctx.state === "suspended") {
      this.ctx.resume();
    }
  }

  async fetchAndDecodeCached(url) {
    this.ensureAudioReady();
    const cached = this.bufferCache.get(url);
    if (cached) return cached;
    const resp = await fetch(url);
    if (!resp.ok) throw new Error(`Failed to fetch ${url} (HTTP ${resp.status})`);
    const arr = await resp.arrayBuffer();
    const buffer = await this.ctx.decodeAudioData(arr);
    const peaks = computePeaks(buffer, 1200);
    const entry = { buffer, peaks };
    this.bufferCache.set(url, entry);
    return entry;
  }

  findVariantById(variantId) {
    if (!variantId || !this.manifest?.library) return null;
    for (const track of this.manifest.library) {
      const v = (track.variants || []).find((x) => x.id === variantId);
      if (v) return { variant: v, track };
    }
    return null;
  }

  async refreshManifest() {
    const resp = await fetch("/api/manifest");
    this.manifest = await resp.json();
    for (const tab of this.tabs) {
      for (const deck of tab.decks) {
        deck.populatePresetDropdown(deck.currentVariant?.id || null);
      }
    }
  }

  // ==================== BOOTSTRAP ====================
  async boot() {
    this.ensureAudioReady();
    try {
      const [mResp] = await Promise.all([
        fetch("/api/manifest"),
        this.loadSavedClipsList(),
      ]);
      this.manifest = await mResp.json();
      const defaultBpm = this.manifest.defaultMasterBpm || 104.5;

      // 1. Create pinned Main Mix tab
      const mainTab = this.createTab({
        id: "main",
        title: "Main Mix",
        pinned: true,
      });
      mainTab.masterBpm = defaultBpm;

      // 2. Auto-open saved clips in the Tab Bar (lazy-decoded when clicked!)
      for (const clip of this.savedClips) {
        this.createTab({
          id: `clip_${clip.id}`,
          title: clip.title,
          subtitle: clip.subtitle || "",
          pinned: false,
          savedClipId: clip.id,
          savedClipMeta: clip,
        });
      }

      this.renderTabBar();
      await this.switchTab(mainTab.id);

      $("header-status").textContent = "Loading Main Mix sources (VHS & Mai)…";
      const vidA = this.manifest.decks?.A?.defaultVariantId;
      const vidB = this.manifest.decks?.B?.defaultVariantId;
      await Promise.all([
        mainTab.addDeck({ xfadeAssign: "A", variantId: vidA }),
        mainTab.addDeck({ xfadeAssign: "B", variantId: vidB }),
      ]);
      mainTab.syncAll(false);
      mainTab.dirty = false;
      mainTab.q('[data-scene="gb"]')?.classList.add("active");

      this.renderTabBar();
      this.syncTopBarFromActiveTab();
      $("header-status").textContent = "Ready · 48 kHz · Key-Matched Gb maj (104.5 BPM)";
      const dot = $("header-dot");
      if (dot) {
        dot.classList.remove("status-dot--loading");
        dot.classList.add("status-dot--ready");
      }
    } catch (err) {
      console.error(err);
      $("header-status").textContent = "Offline mode — add local audio files to begin";
      if (this.tabs.length === 0) {
        const fallback = this.createTab({ id: "main", title: "Main Mix", pinned: true });
        await this.switchTab(fallback.id);
      }
    }

    this.startAnimationLoop();
  }

  // ==================== TAB MANAGEMENT ====================
  createTab({ id, title, subtitle = "", pinned = false, savedClipId = null, savedClipMeta = null }) {
    const tab = new MixerTab({
      id: id || nextUid("tab_"),
      title,
      subtitle,
      pinned,
      savedClipId,
      savedClipMeta,
      app: this,
    });
    const el = tab.renderElement();
    $("tabs-stage").appendChild(el);
    this.tabs.push(tab);
    return tab;
  }

  async switchTab(tabId) {
    const next = this.tabs.find((t) => t.id === tabId);
    if (!next) return;
    if (this.activeTab === next) return;

    if (this.activeTab) {
      this.activeTab.deactivate();
    }
    this.activeTab = next;
    await next.activate();
    this.renderTabBar();
    this.syncTopBarFromActiveTab();
  }

  closeTab(tabId) {
    const idx = this.tabs.findIndex((t) => t.id === tabId);
    if (idx === -1) return;
    const tab = this.tabs[idx];
    if (tab.pinned || this.tabs.length <= 1) return;

    const wasActive = this.activeTab === tab;
    tab.dispose();
    this.tabs.splice(idx, 1);

    if (wasActive) {
      const nextTab = this.tabs[Math.max(0, idx - 1)] || this.tabs[0];
      this.activeTab = null;
      if (nextTab) this.switchTab(nextTab.id);
    } else {
      this.renderTabBar();
    }
  }

  async createBlankTab() {
    const num = this.tabs.length + 1;
    const tab = this.createTab({
      title: `Mix Tab ${num}`,
      pinned: false,
    });
    tab.dirty = true;
    await this.switchTab(tab.id);
    this.openAddSourceModal(tab);
  }

  async createTabFromSlices(slices, opts = {}) {
    if (!slices || slices.length === 0) return;
    const tab = this.createTab({
      title: opts.title || "Cut Clip",
      pinned: false,
    });
    tab.applyMasterStateSnapshot({
      masterBpm: opts.masterBpm ?? 104.5,
      masterSpeed: opts.masterSpeed ?? 1.0,
      masterReverbMix: opts.masterReverbMix ?? 0.0,
      masterReverbDecay: opts.masterReverbDecay ?? 3.2,
      masterReverbTone: opts.masterReverbTone ?? 0.45,
      crossfader: opts.crossfader ?? 0.5,
      xfadeCurve: opts.xfadeCurve ?? "equal-power",
      masterEq: opts.masterEq || null,
    });

    await this.switchTab(tab.id);

    for (let i = 0; i < slices.length; i++) {
      const s = slices[i];
      const assign = s.state?.xfadeAssign || (i === 0 ? "A" : i === 1 ? "B" : "THRU");
      await tab.addDeck({ xfadeAssign: assign, slice: s });
    }
    tab.syncAll(false);
    tab.dirty = true;
    this.renderTabBar();
    this.syncTopBarFromActiveTab();
    showToast(`Created tab "${tab.title}" with ${slices.length} trimmed ${slices.length === 1 ? "slice" : "slices"}`);
  }

  async appendSliceToTab(targetTabId, slice) {
    const target = this.tabs.find((t) => t.id === targetTabId);
    if (!target || !slice) return;
    await this.switchTab(target.id);
    const nextIdx = target.decks.length;
    const assign = nextIdx === 0 ? "A" : nextIdx === 1 ? "B" : "THRU";
    await target.addDeck({
      xfadeAssign: assign,
      slice: {
        ...slice,
        state: { ...(slice.state || {}), xfadeAssign: assign },
      },
    });
    target.dirty = true;
    this.renderTabBar();
    showToast(`Added "${slice.title}" as Deck ${target.decks.length} in "${target.title}"`);
  }

  async openSavedClipInTab(clip) {
    const existing = this.tabs.find((t) => t.savedClipId === clip.id);
    if (existing) {
      this.closeModal("modal-library");
      await this.switchTab(existing.id);
      return;
    }
    const tab = this.createTab({
      id: `clip_${clip.id}_${Date.now()}`,
      title: clip.title,
      subtitle: clip.subtitle || "",
      pinned: false,
      savedClipId: clip.id,
      savedClipMeta: clip,
    });
    this.closeModal("modal-library");
    await this.switchTab(tab.id);
  }

  getTabDeckCount(tab) {
    if (tab.hydrated) return tab.decks.length;
    const c = tab.pendingSavedClip;
    if (!c) return 0;
    if (Array.isArray(c.decks)) return c.decks.length;
    if (c.sources) return Object.keys(c.sources).length;
    return 2;
  }

  renderTabBar() {
    const list = $("tab-list");
    if (!list) return;
    list.innerHTML = "";

    for (const tab of this.tabs) {
      const isAct = this.activeTab?.id === tab.id;
      const isPlaying = tab.isAnyPlaying();
      const pill = document.createElement("div");
      pill.className = `tab-pill${isAct ? " active" : ""}`;
      pill.setAttribute("role", "tab");
      pill.setAttribute("aria-selected", String(isAct));
      pill.dataset.tabId = tab.id;

      const dot = document.createElement("span");
      dot.className = `tab-pill-dot${isPlaying ? " tab-pill-dot--playing" : tab.dirty ? " tab-pill-dot--dirty" : ""}`;
      dot.title = isPlaying ? "Playing" : tab.dirty ? "Unsaved changes" : "Saved";
      pill.appendChild(dot);

      const titleSpan = document.createElement("span");
      titleSpan.className = "tab-pill-title";
      titleSpan.textContent = tab.title;
      titleSpan.title = `${tab.title} (double-click to rename)`;
      titleSpan.addEventListener("dblclick", (e) => {
        e.stopPropagation();
        const inp = document.createElement("input");
        inp.type = "text";
        inp.className = "tab-rename-input";
        inp.value = tab.title;
        inp.maxLength = 120;
        titleSpan.replaceWith(inp);
        inp.focus();
        inp.select();
        const commit = () => {
          const val = inp.value.trim();
          if (val && val !== tab.title) tab.setTitle(val);
          else this.renderTabBar();
        };
        inp.addEventListener("blur", commit);
        inp.addEventListener("keydown", (ke) => {
          if (ke.key === "Enter") { ke.preventDefault(); inp.blur(); }
          else if (ke.key === "Escape") { inp.value = tab.title; inp.blur(); }
        });
      });
      pill.appendChild(titleSpan);

      const cnt = document.createElement("span");
      cnt.className = "tab-count-chip";
      cnt.textContent = String(this.getTabDeckCount(tab));
      cnt.title = `${this.getTabDeckCount(tab)} audio sources`;
      pill.appendChild(cnt);

      if (!tab.pinned && this.tabs.length > 1) {
        const closeBtn = document.createElement("button");
        closeBtn.type = "button";
        closeBtn.className = "tab-close-btn";
        closeBtn.title = "Close tab (saved files remain in Library)";
        closeBtn.innerHTML = ICONS.close;
        closeBtn.addEventListener("click", (e) => {
          e.stopPropagation();
          this.closeTab(tab.id);
        });
        pill.appendChild(closeBtn);
      }

      pill.addEventListener("click", () => this.switchTab(tab.id));
      list.appendChild(pill);
    }
  }

  syncTopBarFromActiveTab() {
    const tab = this.activeTab;
    if (!tab) return;

    const anyPlaying = tab.isAnyPlaying();
    const playBtn = $("btn-play-both");
    if (playBtn) {
      playBtn.classList.toggle("playing", anyPlaying);
      playBtn.querySelector(".icon").innerHTML = anyPlaying ? ICONS.pause : ICONS.play;
      playBtn.querySelector(".label").textContent = anyPlaying ? "Pause All" : "Play All";
    }

    const bpmInput = $("input-master-bpm");
    if (bpmInput) bpmInput.value = tab.masterBpm.toFixed(1);

    const titleEl = $("topbar-title");
    if (titleEl) titleEl.textContent = tab.title;
  }

  // ==================== MODALS: LIBRARY, SAVE TAB, ADD SOURCE ====================
  openModal(id) {
    $(id)?.classList.remove("hidden");
  }

  closeModal(id) {
    if (id === "modal-library") this.pauseLibraryAudition();
    $(id)?.classList.add("hidden");
  }

  async loadSavedClipsList() {
    try {
      const resp = await fetch("/api/clips");
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const data = await resp.json();
      this.savedClips = Array.isArray(data.clips) ? data.clips : [];
    } catch (err) {
      console.error("Failed to load clips:", err);
      this.savedClips = [];
    }
    const badge = $("library-count-badge");
    if (badge) badge.textContent = String(this.savedClips.length);
    if (!$("modal-library")?.classList.contains("hidden")) {
      this.renderLibraryModal();
    }
  }

  openLibraryModal() {
    this.renderLibraryModal();
    this.openModal("modal-library");
  }

  pauseLibraryAudition() {
    if (this.libraryAudio && !this.libraryAudio.paused) {
      this.libraryAudio.pause();
    }
  }

  renderLibraryModal() {
    const list = $("library-list");
    const sub = $("library-modal-sub");
    if (!list) return;

    const n = this.savedClips.length;
    if (sub) {
      sub.textContent = `${n} saved ${n === 1 ? "mix" : "mixes"} in vhs-x-mai/clips/ · open any entry as a full mixer tab`;
    }

    list.innerHTML = "";
    if (n === 0) {
      list.innerHTML = '<div class="clips-empty">No saved mixes or clips yet — click “Save Tab” in the top bar to persist a workspace.</div>';
      return;
    }

    for (const clip of this.savedClips) {
      const card = document.createElement("article");
      card.className = "clip-card";
      card.dataset.libClipId = clip.id;

      const head = document.createElement("div");
      head.className = "clip-card-head";

      const titleWrap = document.createElement("div");
      titleWrap.className = "clip-card-title-wrap";
      const titleRow = document.createElement("div");
      titleRow.className = "clip-card-title-row";

      const h3 = document.createElement("h3");
      h3.className = "clip-card-title";
      h3.textContent = clip.title;
      titleRow.appendChild(h3);

      if (clip.featured) {
        const star = document.createElement("span");
        star.className = "clip-star";
        star.textContent = "Featured";
        titleRow.appendChild(star);
      }
      titleWrap.appendChild(titleRow);

      if (clip.subtitle) {
        const p = document.createElement("p");
        p.className = "clip-card-sub";
        p.textContent = clip.subtitle;
        titleWrap.appendChild(p);
      }
      head.appendChild(titleWrap);

      const metrics = document.createElement("div");
      metrics.className = "clip-card-metrics";
      const deckCount = Array.isArray(clip.decks)
        ? clip.decks.length
        : clip.sources
          ? Object.keys(clip.sources).length
          : 2;
      const cntPill = document.createElement("span");
      cntPill.className = "clip-pill";
      cntPill.textContent = `${deckCount} ${deckCount === 1 ? "src" : "srcs"}`;
      metrics.appendChild(cntPill);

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
      delBtn.title = "Delete saved clip from disk";
      delBtn.innerHTML = ICONS.close;
      delBtn.addEventListener("click", () => this.handleDeleteSavedClip(clip, delBtn));
      metrics.appendChild(delBtn);

      head.appendChild(metrics);
      card.appendChild(head);

      // Tags row
      if (Array.isArray(clip.tags) && clip.tags.length > 0) {
        const row = document.createElement("div");
        row.className = "clip-deck-alignment";
        for (const tag of clip.tags.slice(0, 5)) {
          const t = document.createElement("span");
          t.className = "align-badge align-badge-meta";
          t.textContent = tag;
          row.appendChild(t);
        }
        card.appendChild(row);
      }

      // Inline quick preview player (if rendered WAV/MP3 exists)
      const streamUrl = clip.audioUrls?.stream;
      if (streamUrl) {
        const playerBox = document.createElement("div");
        playerBox.className = "clip-player-box";

        const pRow = document.createElement("div");
        pRow.className = "clip-player-row";

        const playBtn = document.createElement("button");
        playBtn.type = "button";
        playBtn.className = "btn btn-clip-play";
        playBtn.dataset.role = "lib-play";
        playBtn.innerHTML = ICONS.play;
        playBtn.addEventListener("click", () => this.toggleLibraryClipPlay(clip));
        pRow.appendChild(playBtn);

        const scrub = document.createElement("div");
        scrub.className = "clip-scrub-track";
        const fill = document.createElement("div");
        fill.className = "clip-scrub-fill";
        fill.dataset.role = "lib-fill";
        scrub.appendChild(fill);
        const headLine = document.createElement("div");
        headLine.className = "clip-scrub-head";
        headLine.dataset.role = "lib-head";
        scrub.appendChild(headLine);

        const totalDur = clip.durationSec || 0;
        if (totalDur > 0 && Array.isArray(clip.markers)) {
          for (const mk of clip.markers) {
            if (typeof mk.time !== "number" || mk.time <= 0.1 || mk.time >= totalDur) continue;
            const tick = document.createElement("div");
            tick.className = "clip-scrub-tick";
            tick.style.left = `${clamp((mk.time / totalDur) * 100, 0, 100)}%`;
            tick.style.background = mk.color || "#f59e0b";
            tick.title = `${mk.label} (${fmtMarkerTime(mk.time)})`;
            scrub.appendChild(tick);
          }
        }
        scrub.addEventListener("click", (e) => {
          const rect = scrub.getBoundingClientRect();
          const frac = clamp((e.clientX - rect.left) / rect.width, 0, 1);
          const dur =
            this.playingLibraryClipId === clip.id && Number.isFinite(this.libraryAudio.duration)
              ? this.libraryAudio.duration
              : clip.durationSec || 0;
          if (dur > 0) this.seekAndPlayLibraryClip(clip, frac * dur);
        });
        pRow.appendChild(scrub);

        const timeLbl = document.createElement("span");
        timeLbl.className = "clip-time-readout";
        timeLbl.dataset.role = "lib-time";
        timeLbl.textContent = `0:00 / ${fmtShortTime(clip.durationSec || 0)}`;
        pRow.appendChild(timeLbl);

        playerBox.appendChild(pRow);
        card.appendChild(playerBox);
      }

      // Footer
      const footer = document.createElement("div");
      footer.className = "clip-card-footer";

      const isAlreadyOpen = this.tabs.some((t) => t.savedClipId === clip.id);
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "btn btn-mini btn-cta";
      openBtn.innerHTML = `${ICONS.decks}<span>${isAlreadyOpen ? "Switch to Tab" : "Open in Tab"}</span>`;
      openBtn.addEventListener("click", () => this.openSavedClipInTab(clip));
      footer.appendChild(openBtn);

      const dls = document.createElement("div");
      dls.className = "clip-card-downloads";
      if (clip.audioUrls?.wav) {
        const a = document.createElement("a");
        a.className = "btn btn-xs btn-secondary";
        a.href = `${clip.audioUrls.wav}?download=1`;
        a.innerHTML = `${ICONS.download}<span>WAV</span>`;
        a.title = `Download 48 kHz WAV (${fmtMb(clip.wavSizeBytes)})`;
        dls.appendChild(a);
      }
      if (clip.audioUrls?.mp3) {
        const a = document.createElement("a");
        a.className = "btn btn-xs btn-ghost";
        a.href = `${clip.audioUrls.mp3}?download=1`;
        a.innerHTML = `${ICONS.download}<span>MP3</span>`;
        a.title = `Download 320 kbps MP3 (${fmtMb(clip.mp3SizeBytes)})`;
        dls.appendChild(a);
      }
      footer.appendChild(dls);

      card.appendChild(footer);
      list.appendChild(card);
    }

    this.updateLibraryAudioUI();
  }

  toggleLibraryClipPlay(clip) {
    const url = clip.audioUrls?.stream;
    if (!url) return;
    if (this.playingLibraryClipId === clip.id) {
      if (this.libraryAudio.paused) {
        this.activeTab?.pauseAll();
        this.libraryAudio.play().catch((err) => showToast(`Playback blocked: ${err.message}`));
      } else {
        this.libraryAudio.pause();
      }
      this.updateLibraryAudioUI();
      return;
    }
    this.activeTab?.pauseAll();
    this.playingLibraryClipId = clip.id;
    this.libraryAudio.src = url;
    this.libraryAudio.currentTime = 0;
    this.libraryAudio.play().catch((err) => showToast(`Playback blocked: ${err.message}`));
    this.updateLibraryAudioUI();
  }

  seekAndPlayLibraryClip(clip, targetSec) {
    const url = clip.audioUrls?.stream;
    if (!url) return;
    this.activeTab?.pauseAll();
    const go = () => {
      const dur = Number.isFinite(this.libraryAudio.duration) ? this.libraryAudio.duration : clip.durationSec || 0;
      this.libraryAudio.currentTime = clamp(targetSec, 0, Math.max(0, dur - 0.05));
      this.libraryAudio.play().catch(() => {});
      this.updateLibraryAudioUI();
    };
    if (this.playingLibraryClipId !== clip.id) {
      this.playingLibraryClipId = clip.id;
      this.libraryAudio.src = url;
      this.libraryAudio.addEventListener("loadedmetadata", go, { once: true });
      this.libraryAudio.load();
    } else {
      go();
    }
  }

  updateLibraryAudioUI(resetEnded = false) {
    document.querySelectorAll("[data-lib-clip-id]").forEach((card) => {
      const cid = card.dataset.libClipId;
      const isCur = cid === this.playingLibraryClipId;
      const isPlaying = isCur && !this.libraryAudio.paused && !resetEnded;
      card.classList.toggle("playing", isPlaying);
      const btn = card.querySelector('[data-role="lib-play"]');
      if (btn) {
        btn.classList.toggle("playing", isPlaying);
        btn.innerHTML = isPlaying ? ICONS.pause : ICONS.play;
      }
      const clip = this.savedClips.find((c) => c.id === cid);
      const dur =
        isCur && Number.isFinite(this.libraryAudio.duration) && this.libraryAudio.duration > 0
          ? this.libraryAudio.duration
          : clip?.durationSec || 0;
      const cur = isCur ? (resetEnded ? 0 : this.libraryAudio.currentTime || 0) : 0;
      const pct = dur > 0 ? clamp((cur / dur) * 100, 0, 100) : 0;
      const fill = card.querySelector('[data-role="lib-fill"]');
      const head = card.querySelector('[data-role="lib-head"]');
      const tm = card.querySelector('[data-role="lib-time"]');
      if (fill) fill.style.width = `${pct.toFixed(2)}%`;
      if (head) head.style.left = `${pct.toFixed(2)}%`;
      if (tm) tm.textContent = `${fmtShortTime(cur)} / ${fmtShortTime(dur)}`;
    });
  }

  async handleDeleteSavedClip(clip, btn) {
    if (this.deleteConfirmId !== clip.id) {
      this.deleteConfirmId = clip.id;
      btn.classList.add("confirming");
      btn.textContent = "Confirm?";
      clearTimeout(this.deleteConfirmTimer);
      this.deleteConfirmTimer = setTimeout(() => {
        if (this.deleteConfirmId === clip.id) {
          this.deleteConfirmId = null;
          btn.classList.remove("confirming");
          btn.innerHTML = ICONS.close;
        }
      }, 3500);
      return;
    }

    clearTimeout(this.deleteConfirmTimer);
    this.deleteConfirmId = null;
    if (this.playingLibraryClipId === clip.id) {
      this.pauseLibraryAudition();
      this.playingLibraryClipId = null;
    }

    try {
      const resp = await fetch(`/api/clips/${clip.id}`, { method: "DELETE" });
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      for (const t of this.tabs) {
        if (t.savedClipId === clip.id) {
          t.savedClipId = null;
          t.dirty = true;
        }
      }
      await this.loadSavedClipsList();
      this.renderTabBar();
      showToast(`Deleted "${clip.title}" from disk`);
    } catch (err) {
      showToast(`Delete failed: ${err.message}`);
    }
  }

  // ==================== SAVE TAB MODAL ====================
  openSaveTabModal() {
    const tab = this.activeTab;
    if (!tab) return;
    $("save-tab-title").value = tab.title;
    $("save-tab-subtitle").value = tab.subtitle || "";
    $("save-tab-status").textContent = "";

    const isExisting = Boolean(tab.savedClipId);
    $("save-as-copy-wrap").classList.toggle("hidden", !isExisting);
    $("save-tab-as-copy").checked = false;
    $("btn-save-tab-submit").textContent = isExisting ? "Update Saved Tab" : "Save to Disk";

    const sum = $("save-tab-summary");
    sum.innerHTML = "";
    const parts = [
      `${tab.decks.length} ${tab.decks.length === 1 ? "source" : "sources"}`,
      `${(tab.masterBpm * tab.masterSpeed).toFixed(1)} BPM`,
      tab.masterReverbMix >= 0.01 ? `${Math.round(tab.masterReverbMix * 100)}% Master Reverb` : null,
      tab.masterEqEnabled ? `10-Band EQ (${tab.masterEqPreset})` : null,
    ].filter(Boolean);
    for (const p of parts) {
      const s = document.createElement("span");
      s.className = "clip-pill";
      s.textContent = p;
      sum.appendChild(s);
    }

    this.openModal("modal-save-tab");
    $("save-tab-title").focus();
    $("save-tab-title").select();
  }

  // ==================== ADD SOURCE MODAL ====================
  openAddSourceModal(tab) {
    this._addSourceTargetTab = tab || this.activeTab;
    const cat = $("add-source-catalog");
    cat.innerHTML = "";

    const library = this.manifest?.library || [];
    for (const track of library) {
      const grp = document.createElement("div");
      grp.className = "catalog-group";

      const head = document.createElement("div");
      head.className = "catalog-group-head";
      head.innerHTML = `
        <span class="catalog-group-title">
          <span class="id-dot ${track.trackKey === "A" ? "id-dot-0" : "id-dot-1"}"></span>
          <span>${track.artist} — ${track.title}</span>
        </span>
        <span class="catalog-group-meta">${track.origKey} · ${track.origBpm.toFixed(0)} BPM</span>
      `;
      grp.appendChild(head);

      const list = document.createElement("div");
      list.className = "catalog-variants";
      for (const v of track.variants || []) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "catalog-variant-btn";
        btn.innerHTML = `<span>${v.label}</span><span class="catalog-variant-group">${v.group || ""}</span>`;
        btn.addEventListener("click", async () => {
          const target = this._addSourceTargetTab;
          this.closeModal("modal-add-source");
          if (!target) return;
          await target.addDeck({ variantId: v.id });
          target.markDirty();
          showToast(`Added "${track.title}" as Deck ${target.decks.length} (${target.decks[target.decks.length - 1].xfadeAssign})`);
        });
        list.appendChild(btn);
      }
      grp.appendChild(list);
      cat.appendChild(grp);
    }

    this.openModal("modal-add-source");
  }

  // ==================== GLOBAL EVENTS & ANIMATION LOOP ====================
  bindGlobalUI() {
    $("btn-new-tab").addEventListener("click", () => this.createBlankTab());
    $("btn-open-library").addEventListener("click", () => this.openLibraryModal());

    // Master Transport (delegates to activeTab)
    $("btn-play-both").addEventListener("click", () => this.activeTab?.togglePlayAll());
    $("btn-cue-both").addEventListener("click", () => this.activeTab?.cueAll());
    $("btn-sync-both").addEventListener("click", () => this.activeTab?.syncAll(true));
    $("btn-master-bpm-dec").addEventListener("click", () => {
      if (this.activeTab) this.activeTab.setMasterBpm(this.activeTab.masterBpm - 0.5);
    });
    $("btn-master-bpm-inc").addEventListener("click", () => {
      if (this.activeTab) this.activeTab.setMasterBpm(this.activeTab.masterBpm + 0.5);
    });
    $("input-master-bpm").addEventListener("change", (e) => {
      const v = parseFloat(e.target.value);
      if (!Number.isNaN(v) && this.activeTab) this.activeTab.setMasterBpm(v);
    });

    // Save / Record / Export / Theme
    $("btn-save-tab").addEventListener("click", () => this.openSaveTabModal());
    $("btn-record-live").addEventListener("click", () => this.activeTab?.toggleRecordLive());
    $("btn-export-wav").addEventListener("click", () => this.activeTab?.exportOfflineWav());
    $("btn-theme-toggle").addEventListener("click", () => {
      const next = isLightTheme() ? "dark" : "light";
      document.documentElement.setAttribute("data-theme", next);
      try { localStorage.setItem("mixer-theme", next); } catch (_) {}
      this.activeTab?.redrawAllCanvases();
      showToast(`Switched to ${next === "dark" ? "Dark" : "Light"} Mode`);
    });

    // Close modals via buttons or scrim click
    document.querySelectorAll("[data-close-modal]").forEach((btn) => {
      btn.addEventListener("click", () => this.closeModal(btn.dataset.closeModal));
    });
    document.querySelectorAll(".modal-scrim").forEach((scrim) => {
      scrim.addEventListener("click", (e) => {
        if (e.target === scrim) this.closeModal(scrim.id);
      });
    });

    // Save Tab Form Submit
    $("save-tab-form").addEventListener("submit", async (e) => {
      e.preventDefault();
      const tab = this.activeTab;
      if (!tab) return;
      const btn = $("btn-save-tab-submit");
      const statusEl = $("save-tab-status");
      btn.disabled = true;
      try {
        const clip = await tab.saveToServer({
          title: $("save-tab-title").value.trim(),
          subtitle: $("save-tab-subtitle").value.trim(),
          renderAudio: $("save-tab-render-audio").checked,
          saveAsCopy: $("save-tab-as-copy").checked,
          onStatus: (msg) => { statusEl.textContent = msg; },
        });
        statusEl.textContent = "";
        this.closeModal("modal-save-tab");
        showToast(`Saved "${clip.title}" to vhs-x-mai/clips/!`, 4000);
      } catch (err) {
        console.error(err);
        statusEl.textContent = "";
        showToast(`Save failed: ${err.message}`, 5000);
      } finally {
        btn.disabled = false;
      }
    });

    // Add Source local file / empty deck
    $("add-source-file-input").addEventListener("change", async (e) => {
      const f = e.target.files?.[0];
      e.target.value = "";
      if (!f) return;
      const target = this._addSourceTargetTab || this.activeTab;
      this.closeModal("modal-add-source");
      if (target) {
        await target.addDeck({ localFile: f });
        target.markDirty();
      }
    });
    $("btn-add-empty-deck").addEventListener("click", async () => {
      const target = this._addSourceTargetTab || this.activeTab;
      this.closeModal("modal-add-source");
      if (target) {
        await target.addDeck({});
        target.markDirty();
      }
    });

    // Keyboard shortcuts (scoped to active tab)
    window.addEventListener("keydown", (e) => {
      if (e.key === "Escape") {
        document.querySelectorAll(".modal-scrim:not(.hidden)").forEach((m) => this.closeModal(m.id));
        return;
      }
      const tag = (e.target?.tagName || "").toLowerCase();
      if (tag === "input" || tag === "select" || tag === "textarea") return;
      if (document.querySelector(".modal-scrim:not(.hidden)")) return;
      const tab = this.activeTab;
      if (!tab) return;

      const playKeys = { q: 0, w: 1, e: 2, r: 3 };
      const killKeys = { "1": 0, "2": 1, "3": 2, "4": 3 };
      const lowKey = e.key.toLowerCase();

      if (e.code === "Space") {
        e.preventDefault();
        tab.togglePlayAll();
      } else if (lowKey in playKeys) {
        const d = tab.decks[playKeys[lowKey]];
        if (d) { e.preventDefault(); d.togglePlay(); }
      } else if (e.key in killKeys) {
        const d = tab.decks[killKeys[e.key]];
        if (d) { e.preventDefault(); d.q('[data-role="kill-low"]')?.click(); }
      } else if (e.key === "ArrowLeft") {
        e.preventDefault();
        tab.setCrossfader(tab.crossfader - 0.05);
      } else if (e.key === "ArrowRight") {
        e.preventDefault();
        tab.setCrossfader(tab.crossfader + 0.05);
      }
    });

    window.addEventListener("resize", () => {
      this.activeTab?.redrawAllCanvases();
    });
  }

  startAnimationLoop() {
    const tick = () => {
      if (this.activeTab) {
        this.activeTab.tickAnimation();
      }
      if (this.playingLibraryClipId && !this.libraryAudio.paused) {
        this.updateLibraryAudioUI();
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }
}

window.addEventListener("DOMContentLoaded", () => {
  window.__mixerApp = new MixerApp();
});
