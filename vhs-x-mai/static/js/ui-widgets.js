/* Theme palette, SVG icon registry, tactile pill sliders, dotted-LED EQ faders & LED meters */

import { clamp } from "./audio-utils.js";

let _toastTimer = null;
export function showToast(msg, durationMs = 3200) {
  const el = document.getElementById("toast");
  if (!el) return;
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => el.classList.add("hidden"), durationMs);
}

export function isLightTheme() {
  return document.documentElement.getAttribute("data-theme") === "light";
}

export function getThemePalette() {
  if (isLightTheme()) {
    return {
      wellBg: "#eef1f6",
      gridLine: "rgba(15, 23, 42, 0.07)",
      centerLine: "rgba(15, 23, 42, 0.1)",
      waveIdle: "#cbd5e1",
      wavePlayed: "#23252b",
      playhead: "#0f172a",
      cueMarker: "#d97706",
      loopFill: "rgba(16, 185, 129, 0.14)",
      loopEdge: "#059669",
      cutFill: "rgba(217, 119, 6, 0.18)",
      cutEdge: "#d97706",
      ledOff: "#d5dce6",
      ledGreen: "#059669",
      ledAmber: "#d97706",
      ledRose: "#e11d48",
      peakHold: "#0f172a",
      specL: "#23252b",
      specR: "#64748b",
      textMuted: "#64748b",
    };
  }
  return {
    wellBg: "#15161a",
    gridLine: "rgba(255, 255, 255, 0.055)",
    centerLine: "rgba(255, 255, 255, 0.08)",
    waveIdle: "#3a3f4b",
    wavePlayed: "#e5e7eb",
    playhead: "#ffffff",
    cueMarker: "#f59e0b",
    loopFill: "rgba(16, 185, 129, 0.14)",
    loopEdge: "#10b981",
    cutFill: "rgba(245, 158, 11, 0.18)",
    cutEdge: "#f59e0b",
    ledOff: "#262932",
    ledGreen: "#10b981",
    ledAmber: "#f59e0b",
    ledRose: "#f43f5e",
    peakHold: "#f5f6f8",
    specL: "#d5d9e2",
    specR: "#8e93a0",
    textMuted: "#8e93a0",
  };
}

export const ICONS = {
  play: '<svg class="svg-icon svg-fill" viewBox="0 0 16 16"><polygon points="4,2.5 13.5,8 4,13.5"/></svg>',
  pause: '<svg class="svg-icon svg-fill" viewBox="0 0 16 16"><rect x="3.5" y="2.8" width="3.2" height="10.4" rx="0.8"/><rect x="9.3" y="2.8" width="3.2" height="10.4" rx="0.8"/></svg>',
  loop: '<svg class="svg-icon" viewBox="0 0 16 16"><path d="M11.5 3.5H5A2.5 2.5 0 0 0 2.5 6v1M4.5 12.5H11A2.5 2.5 0 0 0 13.5 10V9"/><path d="M10 2l1.8 1.5L10 5M6 11l-1.8 1.5L6 14"/></svg>',
  sliders: '<svg class="svg-icon" viewBox="0 0 16 16"><path d="M4 3v10M8 3v10M12 3v10"/><circle class="svg-fill" cx="4" cy="10" r="1.4"/><circle class="svg-fill" cx="8" cy="6" r="1.4"/><circle class="svg-fill" cx="12" cy="9" r="1.4"/></svg>',
  stems: '<svg class="svg-icon" viewBox="0 0 16 16"><path d="M3 4h10M3 8h10M3 12h10"/><circle class="svg-fill" cx="6" cy="4" r="1.2"/><circle class="svg-fill" cx="10.5" cy="8" r="1.2"/><circle class="svg-fill" cx="7.5" cy="12" r="1.2"/></svg>',
  download: '<svg class="svg-icon" viewBox="0 0 16 16"><path d="M8 2.5v8m0 0l-3-3m3 3l3-3M3 13h10"/></svg>',
  close: '<svg class="svg-icon" viewBox="0 0 16 16"><path d="M4 4l8 8M12 4l-8 8"/></svg>',
  chevron: '<svg class="svg-icon disclosure-chevron" viewBox="0 0 16 16"><path d="M4.5 6.5L8 10l3.5-3.5"/></svg>',
  decks: '<svg class="svg-icon" viewBox="0 0 16 16"><rect x="2" y="3.5" width="5" height="9" rx="1.2"/><rect x="9" y="3.5" width="5" height="9" rx="1.2"/></svg>',
  folder: '<svg class="svg-icon" viewBox="0 0 16 16"><path d="M2.5 5.5A1.5 1.5 0 0 1 4 4h2.4l1.2 1.5H12A1.5 1.5 0 0 1 13.5 7v5A1.5 1.5 0 0 1 12 13.5H4A1.5 1.5 0 0 1 2.5 12V5.5z"/></svg>',
  plus: '<svg class="svg-icon" viewBox="0 0 16 16"><path d="M8 3v10M3 8h10"/></svg>',
  scissors: '<svg class="svg-icon" viewBox="0 0 16 16"><circle cx="4.5" cy="4.5" r="1.8"/><circle cx="4.5" cy="11.5" r="1.8"/><path d="M6 5.6L13.2 11.5M6 10.4L13.2 4.5"/></svg>',
  send: '<svg class="svg-icon" viewBox="0 0 16 16"><path d="M2.5 8h9.5M8.5 4.2L12.3 8l-3.8 3.8M13.5 3.5v9"/></svg>',
  speaker: '<svg class="svg-icon" viewBox="0 0 16 16"><polygon class="svg-fill" points="3,6 6.2,6 9.5,3.2 9.5,12.8 6.2,10 3,10"/><path d="M11.6 5.6a3.5 3.5 0 0 1 0 4.8"/></svg>',
  speakerLg: '<svg class="svg-icon" viewBox="0 0 16 16"><polygon class="svg-fill" points="2.8,6 6,6 9.3,3.2 9.3,12.8 6,10 2.8,10"/><path d="M11.3 5.4a3.8 3.8 0 0 1 0 5.2M13.2 3.8a6.2 6.2 0 0 1 0 8.4"/></svg>',
};

export function syncPillSlider(inputEl) {
  if (!inputEl) return;
  const wrap = inputEl.closest(".pill-slider");
  if (!wrap) return;
  const min = parseFloat(inputEl.min);
  const max = parseFloat(inputEl.max);
  const val = parseFloat(inputEl.value);
  const span = max - min || 1;
  const pct = clamp((val - min) / span, 0, 1);
  wrap.style.setProperty("--pct", pct.toFixed(4));
  if (wrap.classList.contains("pill-slider--bipolar")) {
    const zeroPct = clamp((0 - min) / span, 0, 1);
    const lo = Math.min(zeroPct, pct);
    const hi = Math.max(zeroPct, pct);
    wrap.style.setProperty("--bi-left", `${(lo * 100).toFixed(2)}%`);
    wrap.style.setProperty("--bi-width", `${((hi - lo) * 100).toFixed(2)}%`);
  }
}

export function syncAllPillSliders(root = document) {
  if (!root) return;
  root.querySelectorAll('.pill-slider input[type="range"]').forEach(syncPillSlider);
}

export function bindPillSliders(root = document) {
  if (!root) return;
  root.querySelectorAll('.pill-slider input[type="range"]').forEach((sl) => {
    sl.addEventListener("input", () => syncPillSlider(sl));
    if (sl.dataset.default !== undefined) {
      sl.addEventListener("dblclick", () => {
        sl.value = sl.dataset.default;
        syncPillSlider(sl);
        sl.dispatchEvent(new Event("input", { bubbles: true }));
      });
    }
    syncPillSlider(sl);
  });
}

export function syncLedEqCol(colEl) {
  if (!colEl) return;
  const input = colEl.querySelector('input[type="range"]');
  const track = colEl.querySelector(".led-eq-track");
  if (!input || !track) return;
  const min = parseFloat(input.min);
  const max = parseFloat(input.max);
  const val = parseFloat(input.value);
  const pct = clamp((val - min) / (max - min || 1), 0, 1);
  track.style.setProperty("--pct", pct.toFixed(4));
  colEl.classList.toggle("is-active", Math.abs(val) >= 0.05);

  const dots = colEl.querySelectorAll(".led-dot");
  const n = dots.length;
  for (let i = 0; i < n; i++) {
    const t = n > 1 ? i / (n - 1) : 0;
    const dot = dots[i];
    dot.classList.remove("lit-green", "lit-amber", "lit-rose");
    if (t <= pct + 0.025) {
      if (t > 0.78) dot.classList.add("lit-rose");
      else if (t > 0.58) dot.classList.add("lit-amber");
      else dot.classList.add("lit-green");
    }
  }
}

export function initLedEqCol(colEl) {
  const dotsWrap = colEl.querySelector(".led-eq-dots");
  const track = colEl.querySelector(".led-eq-track");
  const input = colEl.querySelector('input[type="range"]');
  if (!dotsWrap || !track || !input) return;

  const count = parseInt(colEl.dataset.dots || "15", 10);
  dotsWrap.innerHTML = "";
  for (let i = 0; i < count; i++) {
    const dot = document.createElement("span");
    dot.className = "led-dot";
    dotsWrap.appendChild(dot);
  }

  const min = parseFloat(input.min);
  const max = parseFloat(input.max);
  const step = parseFloat(input.step) || 0.5;

  const setFromClientY = (clientY) => {
    const rect = track.getBoundingClientRect();
    const pad = 6;
    const usable = Math.max(1, rect.height - pad * 2);
    const frac = clamp(1 - (clientY - rect.top - pad) / usable, 0, 1);
    const raw = min + frac * (max - min);
    const snapped = clamp(Math.round(raw / step) * step, min, max);
    if (parseFloat(input.value) !== snapped) {
      input.value = String(snapped);
      syncLedEqCol(colEl);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    }
  };

  let dragging = false;
  track.addEventListener("pointerdown", (e) => {
    e.preventDefault();
    dragging = true;
    colEl.classList.add("is-dragging");
    track.setPointerCapture(e.pointerId);
    setFromClientY(e.clientY);
  });
  track.addEventListener("pointermove", (e) => {
    if (dragging) setFromClientY(e.clientY);
  });
  const endDrag = () => {
    dragging = false;
    colEl.classList.remove("is-dragging");
  };
  track.addEventListener("pointerup", endDrag);
  track.addEventListener("pointercancel", endDrag);

  track.addEventListener("dblclick", () => {
    const def = input.dataset.default ?? "0";
    input.value = def;
    syncLedEqCol(colEl);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

  track.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const dir = e.deltaY < 0 ? 1 : -1;
      const next = clamp(Math.round((parseFloat(input.value) + dir * step) / step) * step, min, max);
      if (next !== parseFloat(input.value)) {
        input.value = String(next);
        syncLedEqCol(colEl);
        input.dispatchEvent(new Event("input", { bubbles: true }));
      }
    },
    { passive: false }
  );

  syncLedEqCol(colEl);
}

export function drawSegmentedMeter(canvas, normLevels, holdLevels, segCount = 16) {
  if (!canvas) return;
  const rect = canvas.getBoundingClientRect();
  const dpr = window.devicePixelRatio || 1;
  const cssW = rect.width > 10 ? rect.width : canvas.width;
  const cssH = rect.height > 6 ? rect.height : canvas.height;
  const targetW = Math.floor(cssW * dpr);
  const targetH = Math.floor(cssH * dpr);
  if (canvas.width !== targetW || canvas.height !== targetH) {
    canvas.width = targetW;
    canvas.height = targetH;
  }

  const g = canvas.getContext("2d");
  g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const p = getThemePalette();

  g.fillStyle = p.wellBg;
  g.fillRect(0, 0, cssW, cssH);

  const rows = normLevels.length;
  const padX = 3;
  const padY = 3;
  const gapX = 2;
  const gapY = rows > 1 ? 2 : 0;
  const segW = Math.max(2, (cssW - padX * 2 - gapX * (segCount - 1)) / segCount);
  const rowH = Math.max(3, (cssH - padY * 2 - gapY * (rows - 1)) / rows);

  for (let r = 0; r < rows; r++) {
    const y = padY + r * (rowH + gapY);
    const norm = clamp(normLevels[r], 0, 1);
    const hold = clamp(holdLevels[r] || 0, 0, 1);
    const litCount = Math.round(norm * segCount);
    const holdIdx = hold > 0.03 ? Math.min(segCount - 1, Math.max(0, Math.round(hold * segCount) - 1)) : -1;

    for (let i = 0; i < segCount; i++) {
      const x = padX + i * (segW + gapX);
      const frac = (i + 1) / segCount;
      const activeColor = frac > 0.88 ? p.ledRose : frac > 0.70 ? p.ledAmber : p.ledGreen;
      const isLit = i < litCount;
      const isHold = i === holdIdx && holdIdx >= litCount;

      if (isLit) g.fillStyle = activeColor;
      else if (isHold) g.fillStyle = frac > 0.88 ? p.ledRose : p.peakHold;
      else g.fillStyle = p.ledOff;

      const rad = Math.min(1.5, rowH * 0.35, segW * 0.35);
      g.beginPath();
      g.roundRect(x, y, segW, rowH, rad);
      g.fill();
    }
  }
}
