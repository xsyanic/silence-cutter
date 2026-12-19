import { encodeWav, encodeMp3 } from "./audio-codecs.js";
import { makeZip, readZip } from "./project-archive.js";

(() => {
const SITE_DOMAIN = "silencecutter.syanic.org";
const DEFAULT_SETTINGS = Object.freeze({
    threshold: -40,
    minDur: 350,
    padding: 110,
});

const dropzone = document.getElementById("dropzone");
const fileInput = document.getElementById("fileInput");
const workArea = document.getElementById("workArea");
const dropPanel = document.getElementById("dropPanel");
const fname = document.getElementById("fname");
const fmeta = document.getElementById("fmeta");
const dzLoading = document.getElementById("dzLoading");

const thresholdSlider = document.getElementById("threshold");
const minDurSlider = document.getElementById("minDur");
const paddingSlider = document.getElementById("padding");
const loadPresetBtn = document.getElementById("loadPresetBtn");
const savePresetBtn = document.getElementById("savePresetBtn");
const resetSettingsBtn = document.getElementById("resetSettingsBtn");
const presetFileInput = document.getElementById("presetFileInput");
const thresholdVal = document.getElementById("thresholdVal");
const minDurVal = document.getElementById("minDurVal");
const padVal = document.getElementById("padVal");
const statRegions = document.getElementById("statRegions");
const statCut = document.getElementById("statCut");
const statOrig = document.getElementById("statOrig");
const statNew = document.getElementById("statNew");
const timeSaved = document.getElementById("timeSaved");
const exportXmlBtn = document.getElementById("exportXmlBtn");
const exportBtn = document.getElementById("exportBtn");
const exportMp3Btn = document.getElementById("exportMp3Btn");
const stopOrigBtn = document.getElementById("stopOrigBtn");
const stopTrimBtn = document.getElementById("stopTrimBtn");
const excludeToolBtn = document.getElementById("excludeToolBtn");
const clearExcludeBtn = document.getElementById("clearExcludeBtn");
const unexcludeToolBtn = document.getElementById("unexcludeToolBtn");
const undoBtn = document.getElementById("undoBtn");
const redoBtn = document.getElementById("redoBtn");
const statusEl = document.getElementById("status");
const dlWrap = document.getElementById("dlWrap");
const resetBtn = document.getElementById("resetBtn");
const origDurLabel = document.getElementById("origDurLabel");
const trimDurLabel = document.getElementById("trimDurLabel");

function cssVar(name, fallback) {
    const value = getComputedStyle(
        document.documentElement,
    ).getPropertyValue(name);
    return value.trim() || fallback;
}

let INK, LINE, CUT, CUT_SOFT, NAVY, PLAYHEAD, NF_CHIP_BG, NF_CHIP_TEXT, NF_HALO, GUIDE_FILL, MARK_FILL;
function refreshColors() {
    INK = cssVar("--waveform");
    LINE = cssVar("--border");
    CUT = cssVar("--cut");
    CUT_SOFT = cssVar("--cut-soft");
    NAVY = cssVar("--navy");
    PLAYHEAD = cssVar("--playhead");
    NF_CHIP_BG = cssVar("--nf-chip-bg");
    NF_CHIP_TEXT = cssVar("--nf-chip-text");
    NF_HALO = cssVar("--nf-halo");
    GUIDE_FILL = cssVar("--guide-fill");
    MARK_FILL = cssVar("--mark-fill");
}
refreshColors();

const SECONDS_SAVED_PER_CUT = 6;
let audioCtx = null;
let originalBuffer = null;
let trimmedBuffer = null;
let loadedFile = null;
let silenceRegions = []; // [start,end] in samples, on originalBuffer
let removeRegions = []; // [start,end] in samples, on originalBuffer (after padding)
let seamPositions = []; // sample offsets in trimmedBuffer where splices occur
let userExcludes = []; // [start,end] in samples on originalBuffer, set with the exclude tool
let trimMap = []; // [{os, oe, ts}] maps each kept piece of originalBuffer to its start in trimmedBuffer
let excludeMode = false; // false | "exclude" | "unexclude"

let playPlan = null; // {name, segs:[{s,e,at}], sources:[]} for the audio currently scheduled
let playingPanelName = null; // 'orig' | 'trim' | null
let activePanelName = "trim"; // which waveform the arrow keys control
let animating = false;
let rebuildTimer = null;

function getCtx() {
    if (!audioCtx)
        audioCtx = new (
            window.AudioContext || window.webkitAudioContext
        )();
    return audioCtx;
}

function fmtTime(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    const m = Math.floor(sec / 60);
    const s = (sec - m * 60).toFixed(1);
    return m + ":" + s.padStart(4, "0");
}

function monoData(buf) {
    const ch0 = buf.getChannelData(0);
    if (buf.numberOfChannels === 1) return ch0;
    const out = new Float32Array(ch0.length);
    for (let c = 0; c < buf.numberOfChannels; c++) {
        const d = buf.getChannelData(c);
        for (let i = 0; i < d.length; i++)
            out[i] += d[i] / buf.numberOfChannels;
    }
    return out;
}

function computePeaksForCols(buf, cols) {
    const data = monoData(buf);
    const blockSize = Math.max(
        1,
        Math.floor(data.length / cols),
    );
    const mins = new Float32Array(cols);
    const maxs = new Float32Array(cols);
    for (let i = 0; i < cols; i++) {
        const start = i * blockSize;
        const end = Math.min(start + blockSize, data.length);
        let mn = 1,
            mx = -1;
        if (end <= start) {
            mn = 0;
            mx = 0;
        }
        for (let j = start; j < end; j++) {
            const v = data[j];
            if (v < mn) mn = v;
            if (v > mx) mx = v;
        }
        mins[i] = mn;
        maxs[i] = mx;
    }
    return { mins, maxs };
}

// ---------- Waveform panel ----------
const PEAK_BLOCK = 128;
const DB_RANGE = 60; // dB view shows 0 dB (full scale) down to -60 dB
let showNoiseFloor = window.scPref.get("nf") === "1"; // off by default, remembered in a cookie
let waveScale = "linear"; // "linear" (default, classic look) | "db"
function dbHeight(a) {
    if (a <= 0) return 0;
    return Math.max(0, Math.min(1, (20 * Math.log10(a) + DB_RANGE) / DB_RANGE));
}
// height (0..1 of half the waveform) of the noise-floor level for the current scale
function noiseFloorHeight(thrDb) {
    if (waveScale === "db") return Math.max(0, Math.min(1, (thrDb + DB_RANGE) / DB_RANGE));
    return Math.min(1, Math.pow(10, thrDb / 20));
}
const MAX_ZOOM = 100;

function buildPeaks(buf) {
    const n = buf.length;
    const nch = buf.numberOfChannels;
    const chans = [];
    for (let c = 0; c < nch; c++) chans.push(buf.getChannelData(c));
    const blocks = Math.max(1, Math.ceil(n / PEAK_BLOCK));
    const mins = new Float32Array(blocks);
    const maxs = new Float32Array(blocks);
    for (let b = 0; b < blocks; b++) {
        const s = b * PEAK_BLOCK;
        const e = Math.min(s + PEAK_BLOCK, n);
        let mn = Infinity, mx = -Infinity;
        for (let j = s; j < e; j++) {
            let v = chans[0][j];
            if (nch > 1) {
                for (let c = 1; c < nch; c++) v += chans[c][j];
                v /= nch;
            }
            if (v < mn) mn = v;
            if (v > mx) mx = v;
        }
        if (mn === Infinity) { mn = 0; mx = 0; }
        mins[b] = mn;
        maxs[b] = mx;
    }
    return { n, nch, chans, blocks, mins, maxs };
}

// Draws only the visible window of the waveform, so zooming never needs a huge canvas
// and every zoom level shows real detail.
class WaveformPanel {
    constructor(name, scrollEl, canvasEl, height, overlayFn, seamFn) {
        this.name = name;
        this.scrollEl = scrollEl;
        this.canvas = canvasEl;
        this.height = height;
        this.overlayFn = overlayFn;
        this.seamFn = seamFn;
        this.buffer = null;
        this.peaks = null;
        this.zoom = 1;
        this.cssWidth = scrollEl.clientWidth;
        this.viewLeft = 0;
        this.selection = null; // [fracStart, fracEnd] while dragging with the exclude tool
        this.excludeMode = false;
        this.pinching = false;
        this.marks = { inT: null, outT: null }; // I / O range in seconds (result preview)
        this.guideBefore = null; // optional (ctx, viewW, H) drawn under the waveform, in screen space
        this.guideAfter = null; // optional (ctx, viewW, H) drawn over the waveform, in screen space
        this.cursor = 0; // playhead position (seconds) while not playing
        this.userScrollUntil = 0;
        this.timeEl = null;
        this.onZoom = null;
        this._raf = 0;
        this.cache = document.createElement("canvas");

        this.sizer = document.createElement("div");
        this.sizer.className = "wave-sizer";
        canvasEl.parentNode.insertBefore(this.sizer, canvasEl);
        this.sizer.appendChild(canvasEl);

        this.canvas.addEventListener("click", (e) => this.handleClick(e));
        const stopFromContextMenu = (e) => {
            e.preventDefault();
            stopPlayback();
        };
        this.canvas.addEventListener("contextmenu", stopFromContextMenu);
        this.scrollEl.addEventListener("contextmenu", stopFromContextMenu);

        this.scrollEl.addEventListener("scroll", () => this.scheduleRender(), { passive: true });
        ["wheel", "touchstart", "pointerdown"].forEach((ev) =>
            this.scrollEl.addEventListener(ev, () => { this.userScrollUntil = Date.now() + 2500; }, { passive: true }));

        // middle mouse button: drag to pan
        let panning = false, lastX = 0;
        this.scrollEl.addEventListener("mousedown", (e) => {
            if (e.button !== 1) return;
            e.preventDefault();
            panning = true;
            lastX = e.clientX;
        });
        window.addEventListener("mousemove", (e) => {
            if (!panning) return;
            this.scrollEl.scrollLeft -= e.clientX - lastX;
            lastX = e.clientX;
        });
        window.addEventListener("mouseup", (e) => {
            if (e.button === 1) panning = false;
        });

        // ctrl / cmd + wheel: zoom around the cursor
        this.scrollEl.addEventListener("wheel", (e) => {
            if (!(e.ctrlKey || e.metaKey) || !this.buffer) return;
            e.preventDefault();
            const rect = this.scrollEl.getBoundingClientRect();
            this.setZoom(this.zoom * (e.deltaY < 0 ? 1.25 : 0.8), e.clientX - rect.left);
        }, { passive: false });

        // two-finger pinch: zoom around the midpoint
        let pinch = null;
        const dist = (t) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
        this.scrollEl.addEventListener("touchstart", (e) => {
            if (e.touches.length === 2 && this.buffer) {
                pinch = { d: dist(e.touches) || 1, z: this.zoom };
                this.pinching = true;
                this.selection = null;
            }
        }, { passive: true });
        this.scrollEl.addEventListener("touchmove", (e) => {
            if (!pinch || e.touches.length !== 2) return;
            e.preventDefault();
            const rect = this.scrollEl.getBoundingClientRect();
            const cx = (e.touches[0].clientX + e.touches[1].clientX) / 2 - rect.left;
            this.setZoom(pinch.z * (dist(e.touches) / pinch.d), cx);
        }, { passive: false });
        const endPinch = (e) => {
            if (e.touches.length < 2) {
                pinch = null;
                setTimeout(() => { this.pinching = false; }, 150);
            }
        };
        this.scrollEl.addEventListener("touchend", endPinch, { passive: true });
        this.scrollEl.addEventListener("touchcancel", endPinch, { passive: true });
    }
    widthFor(zoom) {
        const viewW = this.scrollEl.clientWidth;
        return Math.max(viewW, Math.round(viewW * zoom));
    }
    setBuffer(buf, preserveView = false) {
        const viewW = this.scrollEl.clientWidth;
        const oldW = this.cssWidth || viewW || 1;
        const centerFrac = (this.scrollEl.scrollLeft + viewW / 2) / oldW;
        this.buffer = buf;
        this.peaks = buildPeaks(buf);
        if (!preserveView) { this.zoom = 1; this.cursor = 0; }
        const newW = this.widthFor(this.zoom);
        this.cssWidth = newW;
        this.sizer.style.width = newW + "px";
        this.scrollEl.scrollLeft = preserveView
            ? Math.max(0, centerFrac * newW - viewW / 2)
            : 0;
        this.renderStatic();
        this.paint();
        if (this.onZoom) this.onZoom();
    }
    clear() {
        this.buffer = null;
        this.peaks = null;
        this.zoom = 1;
        this.cursor = 0;
        this.selection = null;
        this.sizer.style.width = "";
        const c = this.canvas.getContext("2d");
        c.setTransform(1, 0, 0, 1, 0, 0);
        c.clearRect(0, 0, this.canvas.width, this.canvas.height);
        if (this.onZoom) this.onZoom();
    }
    zoomLabel() {
        return Math.round(this.zoom * 10) / 10 + "x";
    }
    setZoom(z, anchorPx) {
        if (!this.buffer) return;
        z = Math.max(1, Math.min(MAX_ZOOM, z));
        if (Math.abs(z - this.zoom) < 1e-6) return;
        const viewW = this.scrollEl.clientWidth;
        const anchor = anchorPx === undefined ? viewW / 2 : anchorPx;
        const oldW = this.cssWidth || viewW || 1;
        const frac = (this.scrollEl.scrollLeft + anchor) / oldW;
        this.zoom = z;
        const newW = this.widthFor(z);
        this.cssWidth = newW;
        this.sizer.style.width = newW + "px";
        this.scrollEl.scrollLeft = Math.max(0, frac * newW - anchor);
        this.renderStatic();
        this.paint();
        if (this.onZoom) this.onZoom();
    }
    scheduleRender() {
        if (this._raf) return;
        this._raf = requestAnimationFrame(() => {
            this._raf = 0;
            this.renderStatic();
            this.paint();
        });
    }
    renderStatic() {
        if (!this.buffer || !this.peaks) return;
        const viewW = this.scrollEl.clientWidth;
        if (!viewW) return;
        const H = typeof this.height === "function" ? this.height() : this.height;
        const cssWidth = this.widthFor(this.zoom);
        if (cssWidth !== this.cssWidth || this.sizer.style.width !== cssWidth + "px") {
            this.cssWidth = cssWidth;
            this.sizer.style.width = cssWidth + "px";
        }
        const dpr = window.devicePixelRatio || 1;
        const pw = Math.round(viewW * dpr);
        const ph = Math.round(H * dpr);
        [this.canvas, this.cache].forEach((cv) => {
            if (cv.width !== pw) cv.width = pw;
            if (cv.height !== ph) cv.height = ph;
        });
        this.canvas.style.width = viewW + "px";
        this.canvas.style.height = H + "px";

        const maxScroll = Math.max(0, cssWidth - viewW);
        const sl = Math.max(0, Math.min(this.scrollEl.scrollLeft, maxScroll));
        this.viewLeft = sl;

        const c = this.cache.getContext("2d");
        c.setTransform(dpr, 0, 0, dpr, 0, 0);
        c.clearRect(0, 0, viewW, H);
        const mid = H / 2;

        if (this.overlayFn) {
            c.save();
            c.translate(-sl, 0);
            this.overlayFn(c, cssWidth, H, this.buffer);
            c.restore();
        }

        if (this.guideBefore) this.guideBefore(c, viewW, H);

        const { n, nch, chans, blocks, mins, maxs } = this.peaks;
        c.fillStyle = INK;
        for (let x = 0; x < viewW; x++) {
            const start = Math.floor(((sl + x) / cssWidth) * n);
            if (start >= n) break;
            const end = Math.min(n, Math.max(start + 1, Math.floor(((sl + x + 1) / cssWidth) * n)));
            let mn = Infinity, mx = -Infinity;
            if (end - start >= PEAK_BLOCK * 2) {
                const b0 = Math.floor(start / PEAK_BLOCK);
                const b1 = Math.min(blocks, Math.ceil(end / PEAK_BLOCK));
                for (let b = b0; b < b1; b++) {
                    if (mins[b] < mn) mn = mins[b];
                    if (maxs[b] > mx) mx = maxs[b];
                }
            } else {
                for (let j = start; j < end; j++) {
                    let v = chans[0][j];
                    if (nch > 1) {
                        for (let ch = 1; ch < nch; ch++) v += chans[ch][j];
                        v /= nch;
                    }
                    if (v < mn) mn = v;
                    if (v > mx) mx = v;
                }
            }
            if (mn === Infinity) continue;
            let y1, y2;
            if (waveScale === "db") {
                const h = dbHeight(Math.max(Math.abs(mn), Math.abs(mx))) * mid * 0.9;
                y1 = mid - h;
                y2 = mid + h;
            } else {
                y1 = mid - mx * mid * 0.9;
                y2 = mid - mn * mid * 0.9;
            }
            c.fillRect(x, y1, 1, Math.max(1, y2 - y1));
        }

        if (this.seamFn) {
            c.save();
            c.translate(-sl, 0);
            this.seamFn(c, cssWidth, H, this.buffer);
            c.restore();
        }

        c.strokeStyle = LINE;
        c.lineWidth = 1;
        c.beginPath();
        c.moveTo(0, mid);
        c.lineTo(viewW, mid);
        c.stroke();

        if (this.guideAfter) this.guideAfter(c, viewW, H);
    }
    paint() {
        const c = this.canvas.getContext("2d");
        const dpr = window.devicePixelRatio || 1;
        c.setTransform(1, 0, 0, 1, 0, 0);
        c.clearRect(0, 0, this.canvas.width, this.canvas.height);
        if (!this.buffer) { this.updateTime(null); return; }
        c.drawImage(this.cache, 0, 0);
        const sl = this.viewLeft;
        if (this.selection) {
            const x0 = (Math.min(this.selection[0], this.selection[1]) * this.cssWidth - sl) * dpr;
            const x1 = (Math.max(this.selection[0], this.selection[1]) * this.cssWidth - sl) * dpr;
            c.fillStyle = CUT_SOFT;
            c.fillRect(x0, 0, Math.max(1, x1 - x0), this.canvas.height);
            c.strokeStyle = CUT;
            c.lineWidth = 1 * dpr;
            c.strokeRect(x0 + 0.5, 0.5, Math.max(1, x1 - x0), this.canvas.height - 1);
        }
        if (this.marks && (this.marks.inT !== null || this.marks.outT !== null)) {
            const dur = this.buffer.duration;
            const xAt = (t) => ((t / dur) * this.cssWidth - sl) * dpr;
            const { inT, outT } = this.marks;
            if (inT !== null && outT !== null) {
                c.fillStyle = MARK_FILL;
                c.fillRect(xAt(inT), 0, Math.max(1, xAt(outT) - xAt(inT)), this.canvas.height);
            }
            c.font = "bold " + 11 * dpr + "px monospace";
            c.textBaseline = "top";
            [[inT, "I", 1], [outT, "O", -1]].forEach(([t, label, dir]) => {
                if (t === null) return;
                const x = xAt(t);
                c.fillStyle = NAVY;
                c.fillRect(x - dpr, 0, 2 * dpr, this.canvas.height);
                const tw = c.measureText(label).width + 8 * dpr;
                const bx = dir > 0 ? x : x - tw;
                c.fillRect(bx, 0, tw, 15 * dpr);
                c.fillStyle = "#fff";
                c.fillText(label, bx + 4 * dpr, 2 * dpr);
            });
        }
        const pos = playingPanelName === this.name ? getPlayPosition() : (this.cursor > 0 ? this.cursor : null);
        this.updateTime(pos);
        {
            if (pos !== null && pos <= this.buffer.duration) {
                const x = ((pos / this.buffer.duration) * this.cssWidth - sl) * dpr;
                if (x >= 0 && x <= this.canvas.width) {
                    c.strokeStyle = PLAYHEAD;
                    c.lineWidth = 2 * dpr;
                    c.beginPath();
                    c.moveTo(x, 0);
                    c.lineTo(x, this.canvas.height);
                    c.stroke();
                }
            }
        }
    }
    updateTime(pos) {
        if (!this.timeEl) return;
        const dur = this.buffer ? this.buffer.duration : 0;
        const cur = pos === null || pos === undefined ? 0 : Math.min(pos, dur);
        const txt = fmtTime(cur) + " / " + fmtTime(dur);
        if (this.timeEl.textContent !== txt) this.timeEl.textContent = txt;
    }
    // scroll so that a time (seconds) is visible; used by playback and seeking
    follow(sec, force = false) {
        if (!this.buffer) return;
        if (!force && Date.now() < this.userScrollUntil) return;
        const viewW = this.scrollEl.clientWidth;
        const x = (sec / this.buffer.duration) * this.cssWidth;
        const sl = this.scrollEl.scrollLeft;
        if (x < sl || x > sl + viewW - 8) this.scrollEl.scrollLeft = Math.max(0, x - viewW * 0.2);
    }
    // client x -> fraction (0..1) of the whole waveform, accounting for scroll
    fracAt(clientX) {
        const rect = this.scrollEl.getBoundingClientRect();
        const x = clientX - rect.left - this.scrollEl.clientLeft;
        const w = this.cssWidth || this.scrollEl.clientWidth || 1;
        return Math.max(0, Math.min(1, (this.scrollEl.scrollLeft + x) / w));
    }
    handleClick(e) {
        if (!this.buffer) return;
        if (this.excludeMode || this.pinching) return;
        const time = this.fracAt(e.clientX) * this.buffer.duration;
        this.userScrollUntil = 0;
        playFrom(this.name, this.buffer, time);
    }
}

const origPanel = new WaveformPanel(
    "orig",
    document.getElementById("origScroll"),
    document.getElementById("waveOrig"),
    () => (window.innerWidth > 860 ? 140 : 100),
    (c, w, h) => {
        c.fillStyle = CUT_SOFT;
        silenceRegions.forEach(([s, e]) => {
            const total = originalBuffer.length;
            const x0 = (s / total) * w,
                x1 = (e / total) * w;
            c.fillRect(x0, 0, Math.max(1, x1 - x0), h);
        });
        c.fillStyle = CUT;
        removeRegions.forEach(([s, e]) => {
            const total = originalBuffer.length;
            const x0 = (s / total) * w,
                x1 = (e / total) * w;
            c.fillRect(x0, 0, Math.max(1, x1 - x0), h);
        });
    },
    null,
);

const trimPanel = new WaveformPanel(
    "trim",
    document.getElementById("trimScroll"),
    document.getElementById("waveTrim"),
    () => (window.innerWidth > 860 ? 140 : 100),
    (c, w, h) => {
        if (!trimmedBuffer || !userExcludes.length) return;
        const total = trimmedBuffer.length || 1;
        c.fillStyle = CUT;
        excludedTrimRanges().forEach(([a, b]) => {
            const x0 = (a / total) * w;
            const x1 = (b / total) * w;
            c.fillRect(x0, 0, Math.max(1, x1 - x0), h);
        });
    },
    (c, w, h) => {
        if (!trimmedBuffer) return;
        const total = trimmedBuffer.length || 1;
        c.strokeStyle = NAVY;
        c.lineWidth = 2;
        seamPositions.forEach((pos) => {
            const x = (pos / total) * w;
            c.beginPath();
            c.moveTo(x, 0);
            c.lineTo(x, h);
            c.stroke();
        });
    },
);

// ---------- Noise floor guide (original waveform) ----------
origPanel.guideBefore = (c, w, H) => {
    if (!showNoiseFloor) return;
    const mid = H / 2;
    const y = Math.max(3, noiseFloorHeight(parseFloat(thresholdSlider.value)) * mid * 0.9);
    c.fillStyle = GUIDE_FILL;
    c.fillRect(0, mid - y, w, 2 * y);
};
origPanel.guideAfter = (c, w, H) => {
    if (!showNoiseFloor) return;
    const mid = H / 2;
    const thr = parseFloat(thresholdSlider.value);
    const y = Math.max(3, noiseFloorHeight(thr) * mid * 0.9);
    c.save();
    [[NF_HALO, 4, []], ["#e8590c", 1.5, [6, 4]]].forEach(([col, lw, dash]) => {
        c.strokeStyle = col;
        c.lineWidth = lw;
        c.setLineDash(dash);
        [mid - y, mid + y].forEach((yy) => {
            c.beginPath();
            c.moveTo(0, Math.round(yy) + 0.5);
            c.lineTo(w, Math.round(yy) + 0.5);
            c.stroke();
        });
    });
    c.restore();
    // label chip in the corner (always readable, doesn't cover the waveform centre)
    const text = "noise floor " + thr + " dB";
    c.font = "10.5px " + (getComputedStyle(document.body).getPropertyValue("--mono") || "monospace");
    const tw = c.measureText(text).width;
    c.fillStyle = NF_CHIP_BG;
    c.fillRect(6, 6, tw + 12, 18);
    c.strokeStyle = "#e8590c";
    c.lineWidth = 1;
    c.strokeRect(6.5, 6.5, tw + 11, 17);
    c.fillStyle = NF_CHIP_TEXT;
    c.textBaseline = "middle";
    c.fillText(text, 12, 15.5);
};

const scaleLinearBtn = document.getElementById("scaleLinearBtn");
const scaleDbBtn = document.getElementById("scaleDbBtn");
function setWaveScale(mode) {
    waveScale = mode;
    scaleDbBtn.classList.toggle("active", mode === "db");
    scaleLinearBtn.classList.toggle("active", mode === "linear");
    scaleDbBtn.setAttribute("aria-pressed", String(mode === "db"));
    scaleLinearBtn.setAttribute("aria-pressed", String(mode === "linear"));
    [origPanel, trimPanel].forEach((panel) => {
        if (panel.buffer) {
            panel.renderStatic();
            panel.paint();
        }
    });
}
const nfToggleBtn = document.getElementById("nfToggleBtn");
nfToggleBtn.addEventListener("click", () => {
    showNoiseFloor = !showNoiseFloor;
    window.scPref.set("nf", showNoiseFloor ? "1" : "0");
    nfToggleBtn.classList.toggle("active", showNoiseFloor);
    nfToggleBtn.setAttribute("aria-pressed", String(showNoiseFloor));
    nfToggleBtn.querySelector("i").className = "ti " + (showNoiseFloor ? "ti-eye" : "ti-eye-off");
    document.querySelectorAll(".item.nf-key").forEach((el) => { el.style.display = showNoiseFloor ? "" : "none"; });
    if (origPanel.buffer) {
        origPanel.renderStatic();
        origPanel.paint();
    }
});
scaleLinearBtn.addEventListener("click", () => setWaveScale("linear"));
scaleDbBtn.addEventListener("click", () => setWaveScale("db"));

// ---------- Exclude tool helpers ----------
function mergeRanges(ranges) {
    const sorted = ranges
        .filter(([s, e]) => e > s)
        .map(([s, e]) => [s, e])
        .sort((a, b) => a[0] - b[0]);
    const out = [];
    sorted.forEach(([s, e]) => {
        const last = out[out.length - 1];
        if (last && s <= last[1]) last[1] = Math.max(last[1], e);
        else out.push([s, e]);
    });
    return out;
}

function subtractRanges(segments, cuts) {
    const merged = mergeRanges(cuts);
    const out = [];
    segments.forEach(([s, e]) => {
        let cursor = s;
        merged.forEach(([cs, ce]) => {
            if (ce <= cursor || cs >= e) return;
            if (cs > cursor) out.push([cursor, cs]);
            cursor = Math.max(cursor, ce);
        });
        if (cursor < e) out.push([cursor, e]);
    });
    return out.filter(([s, e]) => e > s);
}

// userExcludes (original samples) -> ranges in trimmedBuffer samples
function excludedTrimRanges() {
    const out = [];
    trimMap.forEach(({ os, oe, ts }) => {
        userExcludes.forEach(([xs, xe]) => {
            const lo = Math.max(os, xs);
            const hi = Math.min(oe, xe);
            if (hi > lo) out.push([ts + (lo - os), ts + (hi - os)]);
        });
    });
    return out;
}

// range in trimmedBuffer samples -> ranges in original samples
function trimRangeToOriginal(a, b) {
    const out = [];
    trimMap.forEach(({ os, oe, ts }) => {
        const te = ts + (oe - os);
        const lo = Math.max(a, ts);
        const hi = Math.min(b, te);
        if (hi > lo) out.push([os + (lo - ts), os + (hi - ts)]);
    });
    return out;
}

function trimPosToOriginal(p) {
    for (const { os, oe, ts } of trimMap) {
        if (p >= ts && p < ts + (oe - os)) return os + (p - ts);
    }
    return null;
}

function hasEdits() {
    return removeRegions.length > 0 || userExcludes.length > 0;
}

function refreshExportButtons() {
    const off = !hasEdits();
    exportXmlBtn.disabled = off;
    exportBtn.disabled = off;
    exportMp3Btn.disabled = off;
    clearExcludeBtn.disabled = userExcludes.length === 0;
}

// ----- history (undo / redo) for excluded parts -----
let undoStack = [];
let redoStack = [];
const HISTORY_LIMIT = 100;
const cloneRanges = (r) => r.map(([a, b]) => [a, b]);

function updateHistoryButtons() {
    undoBtn.disabled = undoStack.length === 0;
    redoBtn.disabled = redoStack.length === 0;
    clearExcludeBtn.disabled = userExcludes.length === 0;
}
function resetHistory() {
    undoStack = [];
    redoStack = [];
    updateHistoryButtons();
}

function onExcludesChanged() {
    scheduleSave();
    dlWrap.innerHTML = "";
    if (originalBuffer) updateStats();
    if (trimmedBuffer) {
        trimPanel.renderStatic();
        trimPanel.paint();
    }
    updateHistoryButtons();
    if (playingPanelName === "trim" && trimmedBuffer) {
        const pos = getPlayPosition();
        playFrom("trim", trimmedBuffer, pos === null ? 0 : pos);
    }
}

// Apply a new set of excluded ranges as one undoable step. Returns false if nothing changed.
function commitExcludes(next, msg) {
    const merged = mergeRanges(next);
    if (JSON.stringify(merged) === JSON.stringify(userExcludes)) return false;
    undoStack.push(cloneRanges(userExcludes));
    if (undoStack.length > HISTORY_LIMIT) undoStack.shift();
    redoStack = [];
    userExcludes = merged;
    onExcludesChanged();
    if (msg) statusEl.textContent = msg;
    return true;
}
function undoExclude() {
    if (!undoStack.length) return;
    redoStack.push(cloneRanges(userExcludes));
    userExcludes = undoStack.pop();
    onExcludesChanged();
    statusEl.textContent = "Undid the last change to excluded parts.";
}
function redoExclude() {
    if (!redoStack.length) return;
    undoStack.push(cloneRanges(userExcludes));
    userExcludes = redoStack.pop();
    onExcludesChanged();
    statusEl.textContent = "Redid the change to excluded parts.";
}

function setExcludeMode(mode) {
    excludeMode = mode || false;
    trimPanel.excludeMode = !!excludeMode;
    trimPanel.selection = null;
    excludeToolBtn.classList.toggle("active", excludeMode === "exclude");
    excludeToolBtn.querySelector(".lbl").textContent = excludeMode === "exclude" ? "Exclude" : "Exclude";
    unexcludeToolBtn.classList.toggle("active", excludeMode === "unexclude");
    unexcludeToolBtn.querySelector(".lbl").textContent = excludeMode === "unexclude" ? "Unexclude" : "Unexclude";
    trimPanel.scrollEl.classList.toggle("exclude-mode", !!excludeMode);
    if (excludeMode) pausePlayback();
    trimPanel.paint();
}

excludeToolBtn.addEventListener("click", () =>
    setExcludeMode(excludeMode === "exclude" ? false : "exclude"));
unexcludeToolBtn.addEventListener("click", () =>
    setExcludeMode(excludeMode === "unexclude" ? false : "unexclude"));
undoBtn.addEventListener("click", undoExclude);
redoBtn.addEventListener("click", redoExclude);
clearExcludeBtn.addEventListener("click", () => {
    commitExcludes([], "Cleared all excluded parts. Undo to bring them back.");
});
document.addEventListener("keydown", (e) => {
    if (!originalBuffer || !(e.ctrlKey || e.metaKey) || e.altKey) return;
    const t = e.target;
    if (t && ((t.tagName === "INPUT" && t.type !== "range") || t.tagName === "TEXTAREA" || t.isContentEditable)) return;
    const k = e.key.toLowerCase();
    if (k === "z" && !e.shiftKey) {
        e.preventDefault();
        undoExclude();
    } else if ((k === "z" && e.shiftKey) || k === "y") {
        e.preventDefault();
        redoExclude();
    }
});

(() => {
    const cv = trimPanel.canvas;
    let dragging = false;
    let startFrac = 0;
    let startX = 0;
    let lastX = 0;
    let dragMode = false;
    let scrollRaf = 0;
    const fracOf = (x) => trimPanel.fracAt(x);
    const stopScrollLoop = () => {
        if (scrollRaf) cancelAnimationFrame(scrollRaf);
        scrollRaf = 0;
    };
    // keep scrolling while the finger/pointer is held near the left/right edge
    const scrollLoop = () => {
        scrollRaf = 0;
        if (!dragging) return;
        const rect = trimPanel.scrollEl.getBoundingClientRect();
        const edge = 36;
        let dx = 0;
        if (lastX < rect.left + edge) dx = -Math.ceil((rect.left + edge - lastX) / 3);
        else if (lastX > rect.right - edge) dx = Math.ceil((lastX - (rect.right - edge)) / 3);
        if (dx) {
            trimPanel.scrollEl.scrollLeft += dx;
            trimPanel.selection = [startFrac, fracOf(lastX)];
            trimPanel.renderStatic();
            trimPanel.paint();
        }
        scrollRaf = requestAnimationFrame(scrollLoop);
    };
    cv.addEventListener("pointerdown", (e) => {
        if (!excludeMode || !trimmedBuffer || e.button !== 0) return;
        if (trimPanel.pinching || (e.pointerType === "touch" && !e.isPrimary)) return;
        dragging = true;
        dragMode = excludeMode;
        startFrac = fracOf(e.clientX);
        startX = e.clientX;
        lastX = e.clientX;
        trimPanel.selection = [startFrac, startFrac];
        cv.setPointerCapture(e.pointerId);
        e.preventDefault();
        if (!scrollRaf) scrollRaf = requestAnimationFrame(scrollLoop);
    });
    cv.addEventListener("pointermove", (e) => {
        if (!dragging) return;
        if (trimPanel.pinching) {
            dragging = false;
            trimPanel.selection = null;
            stopScrollLoop();
            trimPanel.paint();
            return;
        }
        lastX = e.clientX;
        trimPanel.selection = [startFrac, fracOf(e.clientX)];
        trimPanel.paint();
    });
    const finish = (e, cancelled) => {
        if (!dragging) return;
        dragging = false;
        stopScrollLoop();
        const mode = dragMode;
        const endFrac = fracOf(e.clientX);
        trimPanel.selection = null;
        try { cv.releasePointerCapture(e.pointerId); } catch (err) {}
        if (cancelled || !trimmedBuffer) { trimPanel.paint(); return; }
        const total = trimmedBuffer.length;
        const moved = Math.abs(e.clientX - startX) >= 6;
        if (!moved && Math.abs(endFrac - startFrac) * trimPanel.cssWidth < 6) {
            // plain click / tap
            if (mode === "unexclude") {
                // the red block as it appears in the result (pieces either side of a splice join up)
                const tp = Math.floor(endFrac * total);
                const hit = mergeRanges(excludedTrimRanges()).find(([s0, e0]) => tp >= s0 && tp < e0);
                if (hit) {
                    commitExcludes(
                        subtractRanges(userExcludes, trimRangeToOriginal(hit[0], hit[1])),
                        "Removed the exclusion. Undo to bring it back.",
                    );
                    return;
                }
                statusEl.textContent = "Click or tap a red part to remove its exclusion.";
            }
            trimPanel.paint();
            return;
        }
        const a = Math.floor(Math.min(startFrac, endFrac) * total);
        const b = Math.ceil(Math.max(startFrac, endFrac) * total);
        const range = trimRangeToOriginal(a, b);
        if (!range.length) { trimPanel.paint(); return; }
        if (mode === "unexclude") {
            if (!commitExcludes(subtractRanges(userExcludes, range), "Removed the exclusion from the selected part. Undo to bring it back.")) {
                statusEl.textContent = "No excluded (red) part in that selection.";
                trimPanel.paint();
            }
        } else {
            if (!commitExcludes(userExcludes.concat(range), "Excluded part marked in red. It will be removed on export. Use Unexclude or Undo to bring it back.")) {
                trimPanel.paint();
            }
        }
    };
    cv.addEventListener("pointerup", (e) => finish(e, false));
    cv.addEventListener("pointercancel", (e) => finish(e, true));
})();

// ---------- Playback ----------
const SEEK_SMALL = 1; // seconds (Left / Right)
const SEEK_BIG = 5; // seconds (Shift + Left / Right, double-arrow buttons)
const panelByName = (n) => (n === "orig" ? origPanel : trimPanel);

const T = {};
["orig", "trim"].forEach((name) => {
    const id = (suffix) => document.getElementById(name + suffix);
    T[name] = {
        play: id("Play"),
        stop: document.getElementById(name === "orig" ? "stopOrigBtn" : "stopTrimBtn"),
        back: id("Back"),
        backBig: id("BackBig"),
        fwd: id("Fwd"),
        fwdBig: id("FwdBig"),
    };
});

// the waveform the transport / arrow keys act on
function currentPanel() {
    if (playingPanelName) return panelByName(playingPanelName);
    if (activePanelName === "orig" && origPanel.buffer) return origPanel;
    if (activePanelName === "trim" && trimPanel.buffer) return trimPanel;
    return trimPanel.buffer ? trimPanel : origPanel;
}
function setActivePanel(name) {
    activePanelName = name;
    syncActiveUI();
}
function syncActiveUI() {
    const cp = currentPanel();
    origPanel.scrollEl.classList.toggle("active-panel", cp === origPanel && !!cp.buffer);
    trimPanel.scrollEl.classList.toggle("active-panel", cp === trimPanel && !!cp.buffer);
}
function refreshTransport() {
    ["orig", "trim"].forEach((name) => {
        const has = !!panelByName(name).buffer;
        const t = T[name];
        Object.values(t).forEach((btn) => { btn.disabled = !has; });
        const playing = playingPanelName === name;
        t.play.querySelector("i").className = "ti " + (playing ? "ti-player-pause" : "ti-player-play");
        t.play.title = playing ? "Pause (Space, K)" : "Play (Space)";
        t.play.setAttribute("aria-label", playing ? "Pause" : "Play");
    });
    syncActiveUI();
}

// parts of the result preview that the exclude tool removed, in seconds (skipped when playing)
function skipRangesFor(name) {
    if (name !== "trim" || !trimmedBuffer || !userExcludes.length) return [];
    const sr = trimmedBuffer.sampleRate;
    return mergeRanges(excludedTrimRanges()).map(([a, b]) => [a / sr, b / sr]);
}

function getPlayPosition() {
    if (!playingPanelName || !playPlan) return null;
    const t = getCtx().currentTime;
    for (const seg of playPlan.segs) {
        if (t < seg.at + (seg.e - seg.s)) return seg.s + Math.max(0, t - seg.at);
    }
    const last = playPlan.segs[playPlan.segs.length - 1];
    return last ? last.e : 0;
}
function stopSources() {
    if (!playPlan) return;
    playPlan.sources.forEach((src) => {
        src.onended = null;
        try { src.stop(); } catch (e) {}
        try { src.disconnect(); } catch (e) {}
    });
    playPlan = null;
}
// stop and rewind to the start
function stopPlayback() {
    const name = playingPanelName;
    stopSources();
    playingPanelName = null;
    if (name) {
        const p = panelByName(name);
        p.cursor = 0;
        p.paint();
    }
    refreshTransport();
}
// stop but keep the playhead where it is
function pausePlayback() {
    const name = playingPanelName;
    if (!name) return;
    const pos = getPlayPosition();
    stopSources();
    playingPanelName = null;
    const p = panelByName(name);
    if (pos !== null) p.cursor = pos;
    p.paint();
    refreshTransport();
}
function finishPlayback() {
    stopPlayback(); // reached the end: rewind
}
// Plays from `time`, jumping over any parts removed with the exclude tool (result preview only).
function playFrom(name, buffer, time) {
    const prev = playingPanelName;
    if (prev && prev !== name) {
        const pos = getPlayPosition();
        if (pos !== null) panelByName(prev).cursor = pos;
    }
    stopSources();
    playingPanelName = null;
    activePanelName = name;
    const panel = panelByName(name);
    const ctx = getCtx();
    if (ctx.state === "suspended") ctx.resume();
    const segs = subtractRanges([[Math.max(0, time), buffer.duration]], skipRangesFor(name));
    if (!segs.length) {
        panel.cursor = Math.min(Math.max(0, time), buffer.duration);
        panel.paint();
        refreshTransport();
        return;
    }
    panel.cursor = segs[0][0];
    let at = ctx.currentTime + 0.03;
    const plan = { name, segs: [], sources: [] };
    segs.forEach(([s, e]) => {
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.connect(ctx.destination);
        src.start(at, s, e - s);
        plan.segs.push({ s, e, at });
        plan.sources.push(src);
        at += e - s;
    });
    plan.sources[plan.sources.length - 1].onended = () => {
        if (playPlan === plan) finishPlayback();
    };
    playPlan = plan;
    playingPanelName = name;
    refreshTransport();
    if (!animating) {
        animating = true;
        requestAnimationFrame(animateLoop);
    }
}
function animateLoop() {
    if (!playingPanelName) {
        animating = false;
        return;
    }
    const panel = panelByName(playingPanelName);
    const pos = getPlayPosition();
    if (pos !== null) panel.follow(pos, false);
    panel.paint();
    requestAnimationFrame(animateLoop);
}

function togglePlay(name) {
    const panel = panelByName(name);
    if (!panel.buffer) return;
    if (playingPanelName === name) {
        pausePlayback();
        return;
    }
    let t = panel.cursor;
    if (t >= panel.buffer.duration - 0.02) t = 0;
    playFrom(name, panel.buffer, t);
    panel.follow(t, true);
}

// move `delta` seconds through the parts that are actually played (excluded parts don't count)
function moveInKept(segs, pos, delta) {
    if (!segs.length) return pos;
    if (delta >= 0) {
        let rem = delta;
        for (const seg of segs) {
            if (seg.e <= pos) continue;
            const st = Math.max(seg.s, pos);
            const avail = seg.e - st;
            if (rem <= avail) return st + rem;
            rem -= avail;
        }
        return segs[segs.length - 1].e;
    }
    let rem = -delta;
    for (let i = segs.length - 1; i >= 0; i--) {
        const seg = segs[i];
        if (seg.s >= pos) continue;
        const en = Math.min(seg.e, pos);
        const avail = en - seg.s;
        if (rem <= avail) return en - rem;
        rem -= avail;
    }
    return segs[0].s;
}
function seekBy(panel, delta) {
    const buf = panel.buffer;
    if (!buf) return;
    activePanelName = panel.name;
    const playing = playingPanelName === panel.name;
    const now = performance.now();
    const live = playing ? getPlayPosition() : panel.cursor;
    // while playing, quick repeated presses build on the previous target (not on the moving
    // playhead), so N presses move exactly N steps instead of N steps plus the time in between
    const a = panel.seekAnchor;
    let here = live === null ? 0 : live;
    if (playing && a && a.playing && now - a.at < 800 && Math.abs(here - a.t) < 1.5) here = a.t;
    const kept = subtractRanges([[0, buf.duration]], skipRangesFor(panel.name))
        .map(([s, e]) => ({ s, e }));
    let t = Math.max(0, Math.min(buf.duration, moveInKept(kept, here, delta)));
    t = Math.round(t * 1000) / 1000; // no floating-point crumbs like 3.9999999
    t = Math.max(0, Math.min(buf.duration, t));
    panel.seekAnchor = { t, at: now, playing };
    panel.userScrollUntil = 0;
    if (playing) {
        if (t >= buf.duration - 0.005) {
            // reached the very end: stop there instead of rewinding to 0
            pausePlayback();
            panel.cursor = buf.duration;
            panel.paint();
            refreshTransport();
        } else playFrom(panel.name, buf, t);
    } else {
        panel.cursor = t;
        panel.paint();
        refreshTransport();
    }
    panel.follow(t, true);
}

["orig", "trim"].forEach((name) => {
    const t = T[name];
    const panel = panelByName(name);
    panel.timeEl = document.getElementById(name + "Time");
    t.play.addEventListener("click", () => { activePanelName = name; togglePlay(name); });
    t.stop.addEventListener("click", () => {
        activePanelName = name;
        if (playingPanelName === name) stopPlayback();
        panel.cursor = 0;
        panel.paint();
        panel.follow(0, true);
        refreshTransport();
    });
    t.back.addEventListener("click", () => seekBy(panel, -SEEK_SMALL));
    t.backBig.addEventListener("click", () => seekBy(panel, -SEEK_BIG));
    t.fwd.addEventListener("click", () => seekBy(panel, SEEK_SMALL));
    t.fwdBig.addEventListener("click", () => seekBy(panel, SEEK_BIG));
    const mark = () => setActivePanel(name);
    panel.scrollEl.addEventListener("pointerdown", mark);
    document.getElementById(name + "Bar").addEventListener("pointerdown", mark);
});

// ---------- Keyboard shortcuts (Premiere Pro style) ----------
const kbBackdrop = document.getElementById("kbBackdrop");
const shortcutsBtn = document.getElementById("shortcutsBtn");
function toggleHelp(open) {
    const on = open === undefined ? !kbBackdrop.classList.contains("open") : open;
    kbBackdrop.classList.toggle("open", on);
    kbBackdrop.setAttribute("aria-hidden", String(!on));
    if (on) document.getElementById("kbClose").focus();
    else if (document.activeElement) document.activeElement.blur();
}
shortcutsBtn.addEventListener("click", () => toggleHelp(true));
document.getElementById("kbClose").addEventListener("click", () => toggleHelp(false));
kbBackdrop.addEventListener("click", (e) => { if (e.target === kbBackdrop) toggleHelp(false); });

function panelPos(panel) {
    if (playingPanelName === panel.name) {
        const p = getPlayPosition();
        if (p !== null) return p;
    }
    return panel.cursor;
}
function seekTo(panel, t) {
    const buf = panel.buffer;
    if (!buf) return;
    activePanelName = panel.name;
    t = Math.max(0, Math.min(buf.duration, t));
    panel.userScrollUntil = 0;
    if (playingPanelName === panel.name) {
        if (t >= buf.duration - 0.005) finishPlayback();
        else playFrom(panel.name, buf, t);
    } else {
        panel.cursor = t;
        panel.paint();
        refreshTransport();
    }
    panel.follow(t, true);
}
// cut points: where silence was removed (and where excluded parts start / end)
function editPoints(panel) {
    const pts = [0, panel.buffer.duration];
    const sr = panel.buffer.sampleRate;
    if (panel === trimPanel) {
        seamPositions.forEach((x) => pts.push(x / sr));
        mergeRanges(excludedTrimRanges()).forEach(([x, y]) => pts.push(x / sr, y / sr));
    } else {
        removeRegions.forEach(([x, y]) => pts.push(x / sr, y / sr));
    }
    return pts.sort((m, n) => m - n);
}
function jumpToEdit(panel, dir) {
    const pos = panelPos(panel);
    const pts = editPoints(panel);
    const eps = 0.05;
    let target = null;
    if (dir > 0) target = pts.find((t) => t > pos + eps);
    else for (let i = pts.length - 1; i >= 0; i--) if (pts[i] < pos - eps) { target = pts[i]; break; }
    seekTo(panel, target === undefined || target === null ? (dir > 0 ? panel.buffer.duration : 0) : target);
}
function zoomActive(panel, factor) {
    if (!panel.buffer) return;
    const dur = panel.buffer.duration;
    const x = (panelPos(panel) / dur) * panel.cssWidth - panel.scrollEl.scrollLeft;
    const inView = x >= 0 && x <= panel.scrollEl.clientWidth;
    panel.setZoom(factor === 0 ? 1 : panel.zoom * factor, inView ? x : undefined);
    if (factor === 0) panel.scrollEl.scrollLeft = 0;
}
function say(msg) { statusEl.textContent = msg; }

// I / O marks on the result preview, then X / Delete excludes the range between them
function setMark(kind) {
    const panel = trimPanel;
    if (!panel.buffer) { say("Nothing to mark yet: the result preview appears once silence is detected."); return; }
    const t = panelPos(panel);
    const m = panel.marks;
    if (kind === "in") m.inT = t; else m.outT = t;
    if (m.inT !== null && m.outT !== null && m.inT > m.outT) [m.inT, m.outT] = [m.outT, m.inT];
    activePanelName = "trim";
    syncActiveUI();
    panel.paint();
    say(m.inT !== null && m.outT !== null
        ? "Range marked. Press X or Delete to exclude it, Alt+X to clear."
        : (kind === "in" ? "Mark in set. Press O at the end of the part to cut." : "Mark out set. Press I at the start of the part to cut."));
}
function clearMarks(silent) {
    trimPanel.marks = { inT: null, outT: null };
    trimPanel.paint();
    if (!silent) say("Cleared the marked range.");
}
function excludeMarked() {
    const panel = trimPanel;
    const { inT, outT } = panel.marks;
    if (!panel.buffer || inT === null || outT === null) {
        say("Mark a range first: press I where the part starts and O where it ends.");
        return;
    }
    const sr = panel.buffer.sampleRate;
    const range = trimRangeToOriginal(Math.floor(inT * sr), Math.ceil(outT * sr));
    clearMarks(true);
    if (!range.length || !commitExcludes(userExcludes.concat(range), "Excluded the marked range. Undo with Ctrl+Z.")) {
        say("That range is already excluded.");
    }
}

function nudgeNoiseFloor(delta) {
    const v = Math.max(Number(thresholdSlider.min), Math.min(Number(thresholdSlider.max), Number(thresholdSlider.value) + delta));
    if (v === Number(thresholdSlider.value)) return;
    thresholdSlider.value = v;
    thresholdSlider.dispatchEvent(new Event("input", { bubbles: true }));
}

document.addEventListener("keydown", (e) => {
    if (e.ctrlKey || e.metaKey) return; // Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y are handled with the undo history
    const t = e.target;
    const tag = t && t.tagName;
    const typing = t && (tag === "TEXTAREA" || tag === "SELECT" || t.isContentEditable || (tag === "INPUT" && t.type !== "range"));
    if (typing) return;
    const code = e.code;

    // help dialog
    if (kbBackdrop.classList.contains("open")) {
        if (code === "Escape" || (e.key === "?" )) { e.preventDefault(); toggleHelp(false); }
        return;
    }
    if (e.key === "?" || (code === "Slash" && e.shiftKey)) { e.preventDefault(); toggleHelp(true); return; }
    if (!originalBuffer) return;

    // a focused slider keeps its own arrow / Home / End behaviour
    if (tag === "INPUT" && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown", "Home", "End", "PageUp", "PageDown"].includes(code)) return;
    if (e.altKey && code !== "KeyX") return;

    const panel = currentPanel();
    const has = !!panel.buffer;
    let handled = true;
    switch (code) {
        case "Space":
            if (document.activeElement && document.activeElement.tagName === "BUTTON") document.activeElement.blur();
            if (has) togglePlay(panel.name);
            break;
        case "KeyK":
            if (e.shiftKey) { if (has) { activePanelName = panel.name; stopPlayback(); panel.cursor = 0; panel.paint(); panel.follow(0, true); refreshTransport(); } }
            else pausePlayback();
            break;
        case "KeyJ": if (has) seekBy(panel, -SEEK_BIG); break;
        case "KeyL": if (has) seekBy(panel, SEEK_BIG); break;
        case "ArrowLeft": if (has) seekBy(panel, -(e.shiftKey ? SEEK_BIG : SEEK_SMALL)); break;
        case "ArrowRight": if (has) seekBy(panel, e.shiftKey ? SEEK_BIG : SEEK_SMALL); break;
        case "ArrowUp": if (has) jumpToEdit(panel, -1); break;
        case "ArrowDown": if (has) jumpToEdit(panel, 1); break;
        case "Home": if (has) seekTo(panel, 0); break;
        case "End": if (has) seekTo(panel, panel.buffer.duration); break;
        case "Digit1": if (origPanel.buffer) setActivePanel("orig"); break;
        case "Digit2": if (trimPanel.buffer) setActivePanel("trim"); else say("The result preview appears once silence is detected."); break;
        case "Equal": case "NumpadAdd": zoomActive(panel, 1.6); break;
        case "Minus": case "NumpadSubtract": zoomActive(panel, 1 / 1.6); break;
        case "Backslash": zoomActive(panel, 0); break;
        case "KeyN": nfToggleBtn.click(); break;
        case "KeyD": (waveScale === "db" ? scaleLinearBtn : scaleDbBtn).click(); break;
        case "KeyI":
            if (e.shiftKey) { if (trimPanel.marks.inT !== null) seekTo(trimPanel, trimPanel.marks.inT); }
            else setMark("in");
            break;
        case "KeyO":
            if (e.shiftKey) { if (trimPanel.marks.outT !== null) seekTo(trimPanel, trimPanel.marks.outT); }
            else setMark("out");
            break;
        case "KeyX":
            if (e.altKey) clearMarks(); else excludeMarked();
            break;
        case "Delete": case "Backspace": excludeMarked(); break;
        case "KeyC": setExcludeMode(excludeMode === "exclude" ? false : "exclude"); break;
        case "KeyU": setExcludeMode(excludeMode === "unexclude" ? false : "unexclude"); break;
        case "KeyV": setExcludeMode(false); break;
        case "BracketLeft": nudgeNoiseFloor(e.shiftKey ? -5 : -1); break;
        case "BracketRight": nudgeNoiseFloor(e.shiftKey ? 5 : 1); break;
        case "KeyW": if (e.shiftKey && !exportBtn.disabled) exportBtn.click(); else handled = false; break;
        case "KeyM": if (e.shiftKey && !exportMp3Btn.disabled) exportMp3Btn.click(); else handled = false; break;
        case "KeyP": if (e.shiftKey && !exportXmlBtn.disabled) exportXmlBtn.click(); else handled = false; break;
        case "Escape":
            if (trimPanel.marks.inT !== null || trimPanel.marks.outT !== null) clearMarks();
            else if (excludeMode) setExcludeMode(false);
            else handled = false;
            break;
        default: handled = false;
    }
    if (handled) e.preventDefault();
});

// hover tips that show each button's shortcut
const tip = (el, text) => { if (el) el.title = text; };
["orig", "trim"].forEach((n) => {
    tip(T[n].back, "Back 1 s (Left)");
    tip(T[n].backBig, "Back 5 s (Shift + Left, J)");
    tip(T[n].fwd, "Forward 1 s (Right)");
    tip(T[n].fwdBig, "Forward 5 s (Shift + Right, L)");
    tip(T[n].stop, "Stop (Shift + K)");
    tip(document.getElementById(n + "ZoomIn"), "Zoom in (+)");
    tip(document.getElementById(n + "ZoomOut"), "Zoom out (-)");
    tip(document.getElementById(n + "ZoomReset"), "Reset zoom (\\)");
});
tip(excludeToolBtn, "Exclude tool (C) - drag on the result waveform to mark a part as excluded");
tip(unexcludeToolBtn, "Unexclude tool (U) - click or tap a red part to remove its exclusion");
tip(nfToggleBtn, "Show or hide the noise floor (N)");
tip(scaleLinearBtn, "Linear amplitude (D to toggle)");
tip(scaleDbBtn, "Decibel scale (D to toggle)");
tip(exportBtn, "Export WAV (Shift + W)");
tip(exportMp3Btn, "Export MP3 (Shift + M)");
tip(exportXmlBtn, "Export project file (Shift + P)");

// ---------- File loading ----------
dropzone.addEventListener("click", () => fileInput.click());
dropzone.addEventListener("dragover", (e) => {
    e.preventDefault();
    dropzone.classList.add("drag");
});
dropzone.addEventListener("dragleave", () =>
    dropzone.classList.remove("drag"),
);
dropzone.addEventListener("drop", (e) => {
    e.preventDefault();
    dropzone.classList.remove("drag");
    if (e.dataTransfer.files.length)
        loadFile(e.dataTransfer.files[0]);
});
fileInput.addEventListener("change", (e) => {
    if (e.target.files.length) loadFile(e.target.files[0]);
});

resetBtn.addEventListener("click", () => {
    closeProject();
    stopPlayback();
    originalBuffer = null;
    envCache = null;
    trimmedBuffer = null;
    loadedFile = null;
    silenceRegions = [];
    removeRegions = [];
    seamPositions = [];
    userExcludes = [];
    trimMap = [];
    trimPanel.marks = { inT: null, outT: null };
    resetHistory();
    setExcludeMode(false);
    origPanel.clear();
    trimPanel.clear();
    workArea.classList.add("hidden");
    dropPanel.classList.remove("hidden");
    fileInput.value = "";
    statusEl.textContent = "";
    dlWrap.innerHTML = "";
    exportXmlBtn.disabled = true;
    exportBtn.disabled = true;
    exportMp3Btn.disabled = true;
});

async function loadFile(file, proj) {
    dropzone.classList.add("processing");
    dzLoading.classList.remove("hidden");
    statusEl.textContent = "Decoding audio...";
    try {
        const arrayBuf = await file.arrayBuffer();
        const buf = await getCtx().decodeAudioData(arrayBuf);
        originalBuffer = buf;
        envCache = null;
        trimmedBuffer = null;
        userExcludes = restoreExcludes(proj, buf);
        trimMap = [];
        resetHistory();
        loadedFile = file;
        fname.textContent = file.name;
        fmeta.textContent = `${buf.numberOfChannels}ch | ${buf.sampleRate}Hz | ${fmtTime(buf.duration)}`;
        dropPanel.classList.add("hidden");
        workArea.classList.remove("hidden");
        dlWrap.innerHTML = "";
        origDurLabel.textContent = fmtTime(buf.duration);
        origPanel.setBuffer(buf);
        applyProjSettings(proj);
        analyze();
        await attachProject(file, proj);
        statusEl.textContent = "";
        dropzone.classList.remove("processing");
        dzLoading.classList.add("hidden");
    } catch (err) {
        console.error(err);
        statusEl.textContent =
            "Could not decode that file - try a standard MP3 or WAV.";
        homeNote(statusEl.textContent);
        dropzone.classList.remove("processing");
        dzLoading.classList.add("hidden");
    }
}

// ---------- Analysis ----------
// Loudness (dB) of every 20 ms window, computed once per loaded file. Moving the sliders then only
// re-scans this small array instead of re-reading every audio sample.
let envCache = null; // { buf, windowSize, db: Float32Array }
function getEnvelope() {
    if (envCache && envCache.buf === originalBuffer) return envCache;
    const buf = originalBuffer;
    const n = buf.length;
    const nch = buf.numberOfChannels;
    const windowSize = Math.max(1, Math.floor(buf.sampleRate * 0.02));
    const count = Math.ceil(n / windowSize);
    const db = new Float32Array(count);
    const chans = [];
    for (let c = 0; c < nch; c++) chans.push(buf.getChannelData(c));
    for (let w = 0; w < count; w++) {
        const start = w * windowSize;
        const end = Math.min(start + windowSize, n);
        let sum = 0;
        if (nch === 1) {
            const d = chans[0];
            for (let j = start; j < end; j++) sum += d[j] * d[j];
        } else {
            for (let j = start; j < end; j++) {
                let v = 0;
                for (let c = 0; c < nch; c++) v += chans[c][j];
                v /= nch;
                sum += v * v;
            }
        }
        db[w] = 20 * Math.log10(Math.sqrt(sum / (end - start)) + 1e-9);
    }
    envCache = { buf, windowSize, db };
    return envCache;
}

function analyze() {
    if (!originalBuffer) return;
    const sr = originalBuffer.sampleRate;
    const { windowSize, db } = getEnvelope();
    const total = originalBuffer.length;
    const thresholdDb = parseFloat(thresholdSlider.value);
    const minDurMs = parseFloat(minDurSlider.value);
    const minSamples = Math.floor((sr * minDurMs) / 1000);

    const runs = [];
    let runStart = -1;
    for (let w = 0; w < db.length; w++) {
        const silent = db[w] < thresholdDb;
        if (silent && runStart === -1) runStart = w * windowSize;
        if (!silent && runStart !== -1) {
            runs.push([runStart, w * windowSize]);
            runStart = -1;
        }
    }
    if (runStart !== -1) runs.push([runStart, total]);

    silenceRegions = runs.filter(([s, e]) => e - s >= minSamples);

    const padMs = parseFloat(paddingSlider.value);
    const padSamples = Math.floor((sr * padMs) / 1000);
    removeRegions = silenceRegions
        .map(([s, e]) => [s + padSamples, e - padSamples])
        .filter(([s, e]) => e > s);

    updateStats();
    origPanel.renderStatic();
    origPanel.paint();

    // the heavy part (rebuilding the result audio + its waveform) waits until the slider settles
    clearTimeout(rebuildTimer);
    rebuildTimer = setTimeout(rebuildTrimmed, 250);
}

// at most one analysis per animation frame while a slider is being dragged
let analyzeRaf = 0;
function scheduleAnalyze() {
    if (analyzeRaf) return;
    analyzeRaf = requestAnimationFrame(() => {
        analyzeRaf = 0;
        analyze();
    });
}

function updateStats() {
    const sr = originalBuffer.sampleRate;
    const finalSamples = getFinalKeepSegments().reduce(
        (acc, [s, e]) => acc + (e - s),
        0,
    );
    const cutSamples = originalBuffer.length - finalSamples;
    const cutSec = cutSamples / sr;
    const newDur = originalBuffer.duration - cutSec;

    statRegions.textContent = silenceRegions.length;
    statCut.textContent = fmtTime(cutSec);
    statOrig.textContent = fmtTime(originalBuffer.duration);
    statNew.textContent = fmtTime(Math.max(0, newDur));
    const savedSeconds = (removeRegions.length + userExcludes.length) * SECONDS_SAVED_PER_CUT;
    const savedHours = Math.floor(savedSeconds / 3600);
    const savedMinutes = Math.floor((savedSeconds % 3600) / 60);
    const remainingSeconds = savedSeconds % 60;
    const savedTime = [
        savedHours && `${savedHours} hour${savedHours === 1 ? "" : "s"}`,
        savedMinutes && `${savedMinutes} minute${savedMinutes === 1 ? "" : "s"}`,
        remainingSeconds && `${remainingSeconds} second${remainingSeconds === 1 ? "" : "s"}`,
    ].filter(Boolean).join(" ") || "0 seconds";
    timeSaved.textContent = `🎉 You have saved approx ${savedTime} of time that would be wasted doing it manually.`;

    refreshExportButtons();
}

// ---------- Build trimmed buffer (live preview) ----------
function getKeepSegments() {
    const totalLen = originalBuffer.length;
    const regions = removeRegions
        .slice()
        .sort((a, b) => a[0] - b[0]);

    let cursor = 0;
    const keepSegments = [];
    regions.forEach(([s, e]) => {
        if (s > cursor) keepSegments.push([cursor, s]);
        cursor = Math.max(cursor, e);
    });
    if (cursor < totalLen) keepSegments.push([cursor, totalLen]);
    return keepSegments;
}

// kept pieces after silence removal AND the exclude tool
function getFinalKeepSegments() {
    return subtractRanges(getKeepSegments(), userExcludes);
}

// final = true: leave out excluded parts (exports). final = false: preview, excluded parts stay visible in red.
function buildTrimmedBuffer(final = false) {
    const sr = originalBuffer.sampleRate;
    const numCh = originalBuffer.numberOfChannels;
    const keepSegments = final ? getFinalKeepSegments() : getKeepSegments();

    let keptLen = keepSegments.reduce(
        (acc, [s, e]) => acc + (e - s),
        0,
    );
    const outBuf = getCtx().createBuffer(
        numCh,
        Math.max(1, keptLen),
        sr,
    );

    const seams = [];
    const map = [];
    let pos = 0;
    keepSegments.forEach(([s, e], idx) => {
        if (idx > 0) seams.push(pos);
        map.push({ os: s, oe: e, ts: pos });
        pos += e - s;
    });

    for (let c = 0; c < numCh; c++) {
        const src = originalBuffer.getChannelData(c);
        const dst = outBuf.getChannelData(c);
        let p = 0;
        keepSegments.forEach(([s, e]) => {
            dst.set(src.subarray(s, e), p);
            p += e - s;
        });
    }
    return { buffer: outBuf, seams, map };
}

function escapeXml(str) {
    return String(str).replace(/[<>&'"]/g, (ch) => {
        if (ch === "<") return "&lt;";
        if (ch === ">") return "&gt;";
        if (ch === "&") return "&amp;";
        if (ch === '"') return "&quot;";
        return "&apos;";
    });
}

function makeUuid() {
    const bytes = new Uint8Array(16);
    if (window.crypto && window.crypto.getRandomValues) {
        window.crypto.getRandomValues(bytes);
    } else {
        for (let i = 0; i < bytes.length; i++) {
            bytes[i] = Math.floor(Math.random() * 256);
        }
    }
    bytes[6] = (bytes[6] & 0x0f) | 0x40;
    bytes[8] = (bytes[8] & 0x3f) | 0x80;
    const hex = Array.from(bytes, (b) =>
        b.toString(16).padStart(2, "0"),
    ).join("");
    return [
        hex.slice(0, 8),
        hex.slice(8, 12),
        hex.slice(12, 16),
        hex.slice(16, 20),
        hex.slice(20),
    ].join("-");
}

function buildSourcePathUrl(fileName) {
    const encodedName = fileName
        .split("/")
        .map((part) => encodeURIComponent(part))
        .join("/");
    return `file://localhost/${encodedName}`;
}

function buildPremiereXml() {
    if (!originalBuffer) {
        throw new Error("No source audio loaded.");
    }

    const fps = 60;
    const ticksPerSecond = 254016000000;
    const outputChannels = 2;
    const sampleRate = originalBuffer.sampleRate;
    const channelCount = originalBuffer.numberOfChannels;
    const keepSegments = getFinalKeepSegments();
    if (!keepSegments.length) {
        throw new Error("No kept segments available.");
    }
    const baseName = (
        fname.textContent || loadedFile?.name || "audio"
    ).replace(/\.[^.]+$/, "");
    const sourceName = loadedFile?.name || `${baseName}.wav`;
    const sequenceName = `${baseName}-${SITE_DOMAIN}-trimmed-export`;
    const sourceDurationFrames = Math.max(
        1,
        Math.round((originalBuffer.length * fps) / sampleRate),
    );
    const uuid = makeUuid();
    const pathUrl = buildSourcePathUrl(sourceName);

    function framesToTicks(frames) {
        return Math.round((frames / fps) * ticksPerSecond);
    }

    const clipSegments = keepSegments
        .map(([startSample, endSample]) => ({
            sourceStartFrame: Math.ceil((startSample * fps) / sampleRate),
            sourceEndFrame: Math.floor((endSample * fps) / sampleRate),
        }))
        .filter(({ sourceStartFrame, sourceEndFrame }) => sourceEndFrame > sourceStartFrame);
    if (!clipSegments.length) {
        throw new Error("No kept segments are long enough for the XML frame rate.");
    }

    const audioChannels = Array.from(
        { length: Math.max(1, channelCount) },
        (_, idx) => `
					<audiochannel>
						<sourcechannel>${idx + 1}</sourcechannel>
					</audiochannel>`,
    ).join("");

    const videoTracksXml = Array.from({ length: 3 }, (_, idx) => `<track TL.SQTrackShy="0" TL.SQTrackExpandedHeight="25" TL.SQTrackExpanded="0" MZ.TrackTargeted="${ idx === 0 ? 1 : 0}"><enabled>TRUE</enabled><locked>FALSE</locked></track>`).join("");

    let timelineFrame = 0;
    const clipItems = clipSegments
        .map(({ sourceStartFrame, sourceEndFrame }, idx) => {
            const segmentDuration = sourceEndFrame - sourceStartFrame;
            const timelineStart = timelineFrame;
            const timelineEnd = timelineStart + segmentDuration;
            timelineFrame = timelineEnd;
            const fileNode =
                idx === 0
                    ? `
		<file id="file-2">
			<name>${escapeXml(sourceName)}</name>
			<pathurl>${pathUrl}</pathurl>
			<rate>
				<timebase>${fps}</timebase>
				<ntsc>FALSE</ntsc>
			</rate>
			<duration>${sourceDurationFrames}</duration>
			<timecode>
				<rate>
					<timebase>${fps}</timebase>
					<ntsc>FALSE</ntsc>
				</rate>
				<string>00:00:00:00</string>
				<frame>0</frame>
				<displayformat>NDF</displayformat>
			</timecode>
			<media>
				<audio>
					<samplecharacteristics>
						<depth>16</depth>
						<samplerate>${sampleRate}</samplerate>
					</samplecharacteristics>
					<channelcount>${channelCount}</channelcount>${audioChannels}
				</audio>
			</media>
		</file>`
                    : `
		<file id="file-2"/>`;

            return `
	<clipitem id="clipitem-${idx + 3}" premiereChannelType="mono">
		<masterclipid>masterclip-2</masterclipid>
		<name>${escapeXml(sourceName)}</name>
		<enabled>TRUE</enabled>
		<duration>${sourceDurationFrames}</duration>
		<rate>
			<timebase>${fps}</timebase>
			<ntsc>FALSE</ntsc>
		</rate>
		<start>${timelineStart}</start>
		<end>${timelineEnd}</end>
		<in>${sourceStartFrame}</in>
		<out>${sourceEndFrame}</out>
		<pproTicksIn>${framesToTicks(sourceStartFrame)}</pproTicksIn>
		<pproTicksOut>${framesToTicks(sourceEndFrame)}</pproTicksOut>${fileNode}
		<sourcetrack>
			<mediatype>audio</mediatype>
			<trackindex>1</trackindex>
		</sourcetrack>
		<logginginfo>
			<description></description>
			<scene></scene>
			<shottake></shottake>
			<lognote></lognote>
			<good></good>
			<originalvideofilename></originalvideofilename>
			<originalaudiofilename></originalaudiofilename>
		</logginginfo>
		<colorinfo>
			<lut></lut>
			<lut1></lut1>
			<asc_sop></asc_sop>
			<asc_sat></asc_sat>
			<lut2></lut2>
		</colorinfo>
		<labels>
			<label2>Caribbean</label2>
		</labels>
	</clipitem>`;
        })
        .join("");

    const outputGroups = Array.from(
        { length: outputChannels },
        (_, idx) => `
	<group>
		<index>${idx + 1}</index>
		<numchannels>1</numchannels>
		<downmix>0</downmix>
		<channel>
			<index>${idx + 1}</index>
		</channel>
	</group>`,
    ).join("");

    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE xmeml>
<xmeml version="4">
	<sequence id="sequence-2" TL.SQAudioVisibleBase="0" TL.SQVideoVisibleBase="0" TL.SQVisibleBaseTime="0" TL.SQAVDividerPosition="0.5" TL.SQHideShyTracks="0" TL.SQHeaderWidth="236" Monitor.ProgramZoomOut="${framesToTicks(timelineFrame)}" Monitor.ProgramZoomIn="0" TL.SQTimePerPixel="0.084288659793810297" AM.TrackVScrollPosition="0" AM.TrackScrollPosition="0" MZ.EditLine="${framesToTicks(timelineFrame)}" MZ.Sequence.PreviewFrameSizeHeight="1080" MZ.Sequence.PreviewFrameSizeWidth="1920" MZ.Sequence.AudioTimeDisplayFormat="200" MZ.Sequence.PreviewRenderingClassID="1061109567" MZ.Sequence.PreviewRenderingPresetCodec="1634755443" MZ.Sequence.PreviewRenderingPresetPath="EncoderPresets\\SequencePreview\\9678af98-a7b7-4bdb-b477-7ac9c8df4a4e\\QuickTime.epr" MZ.Sequence.PreviewUseMaxRenderQuality="false" MZ.Sequence.PreviewUseMaxBitDepth="false" MZ.Sequence.EditingModeGUID="9678af98-a7b7-4bdb-b477-7ac9c8df4a4e" MZ.Sequence.VideoTimeDisplayFormat="101" MZ.WorkOutPoint="${framesToTicks(timelineFrame)}" MZ.WorkInPoint="0" explodedTracks="true">
		<uuid>${uuid}</uuid>
		<duration>${timelineFrame}</duration>
		<rate>
			<timebase>${fps}</timebase>
			<ntsc>FALSE</ntsc>
		</rate>
		<name>${escapeXml(sequenceName)}</name>
		<media>
			<video>
				<format>
					<samplecharacteristics>
						<rate>
							<timebase>${fps}</timebase>
							<ntsc>FALSE</ntsc>
						</rate>
						<codec>
							<name>Apple ProRes 422</name>
							<appspecificdata>
								<appname>Final Cut Pro</appname>
								<appmanufacturer>Apple Inc.</appmanufacturer>
								<appversion>7.0</appversion>
								<data>
									<qtcodec>
										<codecname>Apple ProRes 422</codecname>
										<codectypename>Apple ProRes 422</codectypename>
										<codectypecode>apcn</codectypecode>
										<codecvendorcode>appl</codecvendorcode>
										<spatialquality>1024</spatialquality>
										<temporalquality>0</temporalquality>
										<keyframerate>0</keyframerate>
										<datarate>0</datarate>
									</qtcodec>
								</data>
							</appspecificdata>
						</codec>
						<width>1920</width>
						<height>1080</height>
						<anamorphic>FALSE</anamorphic>
						<pixelaspectratio>square</pixelaspectratio>
						<fielddominance>none</fielddominance>
						<colordepth>24</colordepth>
					</samplecharacteristics>
				</format>${videoTracksXml}
			</video>
			<audio>
				<numOutputChannels>${outputChannels}</numOutputChannels>
				<format>
					<samplecharacteristics>
						<depth>16</depth>
						<samplerate>${sampleRate}</samplerate>
					</samplecharacteristics>
				</format>
				<outputs>${outputGroups}
				</outputs>
				<track TL.SQTrackAudioKeyframeStyle="0" TL.SQTrackShy="0" TL.SQTrackExpandedHeight="25" TL.SQTrackExpanded="0" MZ.TrackTargeted="1" PannerCurrentValue="0.5" PannerIsInverted="true" PannerStartKeyframe="-91445760000000000,0.5,0,0,0,0,0,0" PannerName="Balance" currentExplodedTrackIndex="0" totalExplodedTrackCount="1" premiereTrackType="Stereo">${clipItems}
					<enabled>TRUE</enabled>
					<locked>FALSE</locked>
					<outputchannelindex>1</outputchannelindex>
				</track>
				<track TL.SQTrackAudioKeyframeStyle="0" TL.SQTrackShy="0" TL.SQTrackExpandedHeight="25" TL.SQTrackExpanded="0" MZ.TrackTargeted="1" PannerCurrentValue="0.5" PannerIsInverted="true" PannerStartKeyframe="-91445760000000000,0.5,0,0,0,0,0,0" PannerName="Balance" currentExplodedTrackIndex="0" totalExplodedTrackCount="2" premiereTrackType="Stereo">
					<enabled>TRUE</enabled>
					<locked>FALSE</locked>
					<outputchannelindex>2</outputchannelindex>
				</track>
				<track TL.SQTrackAudioKeyframeStyle="0" TL.SQTrackShy="0" TL.SQTrackExpandedHeight="25" TL.SQTrackExpanded="0" MZ.TrackTargeted="1" PannerCurrentValue="0.5" PannerIsInverted="true" PannerStartKeyframe="-91445760000000000,0.5,0,0,0,0,0,0" PannerName="Balance" currentExplodedTrackIndex="1" totalExplodedTrackCount="2" premiereTrackType="Stereo">
					<enabled>TRUE</enabled>
					<locked>FALSE</locked>
					<outputchannelindex>1</outputchannelindex>
				</track>
				<track TL.SQTrackAudioKeyframeStyle="0" TL.SQTrackShy="0" TL.SQTrackExpandedHeight="25" TL.SQTrackExpanded="0" MZ.TrackTargeted="1" PannerCurrentValue="0.5" PannerIsInverted="true" PannerStartKeyframe="-91445760000000000,0.5,0,0,0,0,0,0" PannerName="Balance" currentExplodedTrackIndex="1" totalExplodedTrackCount="2" premiereTrackType="Stereo">
					<enabled>TRUE</enabled>
					<locked>FALSE</locked>
					<outputchannelindex>2</outputchannelindex>
				</track>
				<track TL.SQTrackAudioKeyframeStyle="0" TL.SQTrackShy="0" TL.SQTrackExpandedHeight="25" TL.SQTrackExpanded="0" MZ.TrackTargeted="1" PannerCurrentValue="0.5" PannerIsInverted="true" PannerStartKeyframe="-91445760000000000,0.5,0,0,0,0,0,0" PannerName="Balance" currentExplodedTrackIndex="0" totalExplodedTrackCount="2" premiereTrackType="Stereo">
					<enabled>TRUE</enabled>
					<locked>FALSE</locked>
					<outputchannelindex>1</outputchannelindex>
				</track>
				<track TL.SQTrackAudioKeyframeStyle="0" TL.SQTrackShy="0" TL.SQTrackExpandedHeight="25" TL.SQTrackExpanded="0" MZ.TrackTargeted="1" PannerCurrentValue="0.5" PannerIsInverted="true" PannerStartKeyframe="-91445760000000000,0.5,0,0,0,0,0,0" PannerName="Balance" currentExplodedTrackIndex="1" totalExplodedTrackCount="2" premiereTrackType="Stereo">
					<enabled>TRUE</enabled>
					<locked>FALSE</locked>
					<outputchannelindex>2</outputchannelindex>
				</track>
			</audio>
		</media>
		<timecode>
			<rate>
				<timebase>${fps}</timebase>
				<ntsc>FALSE</ntsc>
			</rate>
			<string>00:00:00:00</string>
			<frame>0</frame>
			<displayformat>NDF</displayformat>
		</timecode>
		<labels>
			<label2>Forest</label2>
		</labels>
		<logginginfo>
			<description></description>
			<scene></scene>
			<shottake></shottake>
			<lognote></lognote>
			<good></good>
			<originalvideofilename></originalvideofilename>
			<originalaudiofilename></originalaudiofilename>
		</logginginfo>
	</sequence>
</xmeml>`;
        }

function rebuildTrimmed() {
    if (!originalBuffer) return;
    if (playingPanelName === "trim") stopPlayback();
    trimPanel.cursor = 0;
    trimPanel.marks = { inT: null, outT: null };
    if (removeRegions.length === 0) {
        trimmedBuffer = null;
        seamPositions = [];
        trimMap = [];
        trimPanel.clear();
        trimDurLabel.textContent = "";
        refreshExportButtons();
        return;
    }
    const result = buildTrimmedBuffer();
    trimmedBuffer = result.buffer;
    seamPositions = result.seams;
    trimMap = result.map;
    trimDurLabel.textContent = fmtTime(trimmedBuffer.duration);
    trimPanel.setBuffer(trimmedBuffer, true);
}

// ---------- Controls ----------
function syncLabels() {
    thresholdVal.textContent = thresholdSlider.value + " dB";
    minDurVal.textContent = minDurSlider.value + " ms";
    padVal.textContent = paddingSlider.value + " ms";
    if (window.__syncRanges) window.__syncRanges();
}
function applySettings(settings) {
    thresholdSlider.value = settings.threshold;
    minDurSlider.value = settings.minDur;
    paddingSlider.value = settings.padding;
    syncLabels();
    dlWrap.innerHTML = "";
    scheduleSave();
    if (originalBuffer) analyze();
}

loadPresetBtn.addEventListener("click", () => presetFileInput.click());
savePresetBtn.addEventListener("click", () => {
    const preset = {
        domain: SITE_DOMAIN,
        settings: {
            threshold: Number(thresholdSlider.value),
            minDur: Number(minDurSlider.value),
            padding: Number(paddingSlider.value),
        },
    };
    const blob = new Blob([JSON.stringify(preset, null, 2)], {
        type: "application/json",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `${SITE_DOMAIN}-settings-preset.json`;
    link.click();
    URL.revokeObjectURL(url);
    statusEl.textContent = "Settings preset saved.";
});
presetFileInput.addEventListener("change", async () => {
    const file = presetFileInput.files[0];
    if (!file) return;
    try {
        const preset = JSON.parse(await file.text());
        if (
            !preset ||
            typeof preset !== "object" ||
            Array.isArray(preset) ||
            preset.domain !== SITE_DOMAIN ||
            !preset.settings ||
            typeof preset.settings !== "object" ||
            Array.isArray(preset.settings)
        ) {
            throw new Error(`Invalid preset file; expected a ${SITE_DOMAIN} settings preset.`);
        }
        const settings = preset.settings;
        const sliders = [
            [thresholdSlider, settings.threshold],
            [minDurSlider, settings.minDur],
            [paddingSlider, settings.padding],
        ];
        for (const [slider, value] of sliders) {
            const min = Number(slider.min);
            const max = Number(slider.max);
            const step = Number(slider.step);
            if (
                typeof value !== "number" ||
                !Number.isFinite(value) ||
                value < min ||
                value > max ||
                Math.abs((value - min) / step - Math.round((value - min) / step)) > 1e-9
            ) {
                throw new Error("Preset contains a setting outside the supported range.");
            }
        }
        applySettings(settings);
        statusEl.textContent = `Loaded settings preset: ${file.name}`;
    } catch (err) {
        console.error(err);
        statusEl.textContent = `Could not load preset: ${err.message}`;
    } finally {
        presetFileInput.value = "";
    }
});
resetSettingsBtn.addEventListener("click", () => {
    if (!window.confirm("Reset all settings to their default values?")) return;
    applySettings(DEFAULT_SETTINGS);
    statusEl.textContent = "Settings reset to defaults.";
});
[thresholdSlider, minDurSlider, paddingSlider].forEach((el) => {
    el.addEventListener("input", () => {
        syncLabels();
        if (originalBuffer) {
            dlWrap.innerHTML = "";
            scheduleAnalyze();
        }
    });
});
syncLabels();

// ---------- Zoom controls ----------
function wireZoom(panel, outBtn, inBtn, resetBtn, label) {
    const sync = () => {
        label.textContent = panel.zoomLabel();
        outBtn.disabled = !panel.buffer || panel.zoom <= 1.0001;
        resetBtn.disabled = !panel.buffer || panel.zoom <= 1.0001;
        inBtn.disabled = !panel.buffer || panel.zoom >= MAX_ZOOM - 0.0001;
        refreshTransport();
    };
    panel.onZoom = sync;
    outBtn.addEventListener("click", () => panel.setZoom(panel.zoom / 1.6));
    inBtn.addEventListener("click", () => panel.setZoom(panel.zoom * 1.6));
    resetBtn.addEventListener("click", () => {
        panel.setZoom(1);
        panel.scrollEl.scrollLeft = 0;
    });
    sync();
}
wireZoom(
    origPanel,
    document.getElementById("origZoomOut"),
    document.getElementById("origZoomIn"),
    document.getElementById("origZoomReset"),
    document.getElementById("origZoomLabel"),
);
wireZoom(
    trimPanel,
    document.getElementById("trimZoomOut"),
    document.getElementById("trimZoomIn"),
    document.getElementById("trimZoomReset"),
    document.getElementById("trimZoomLabel"),
);

window.addEventListener("resize", () => {
    if (originalBuffer) {
        origPanel.renderStatic();
        origPanel.paint();
    }
    if (trimmedBuffer) {
        trimPanel.renderStatic();
        trimPanel.paint();
    }
});

// ---------- Export ----------
exportBtn.addEventListener("click", () => {
    if (!originalBuffer) return;
    statusEl.textContent = "Encoding WAV...";
    exportBtn.disabled = true;
    setTimeout(() => {
        try {
            const finalBuf = buildTrimmedBuffer(true).buffer;
            const blob = encodeWav(finalBuf);
            const url = URL.createObjectURL(blob);
            const baseName = (
                fname.textContent || "audio"
            ).replace(/\.[^.]+$/, "");
            dlWrap.innerHTML = `<a class="dl" id="dlLink" download="${baseName}-${SITE_DOMAIN}-trimmed-export.wav"><i class="ti ti-download"></i> Download ${baseName}-${SITE_DOMAIN}-trimmed-export.wav</a>`;
            document.getElementById("dlLink").href = url;
            autoDownload();
            statusEl.textContent = `Done! we have removed ${statCut.textContent} across ${removeRegions.length} cut${removeRegions.length === 1 ? "" : "s"} for you ;)`;
        } catch (err) {
            console.error(err);
            statusEl.textContent =
                "Something went wrong building the trimmed file.";
        }
        refreshExportButtons();
    }, 20);
});

exportMp3Btn.addEventListener("click", () => {
    if (!originalBuffer) return;
    statusEl.textContent = 'Encoding MP3 please wait, Exporting as trimmed .mp3 can make the page unresponsive for some time as mp3 encoding is little heavy on browsers, don\'t worry about that it\'s normal. Click on "Wait" if "Page Unresponsive" prompt shows up.';
    exportMp3Btn.disabled = true;
    setTimeout(async () => {
        try {
            const finalBuf = buildTrimmedBuffer(true).buffer;
            const blob = await encodeMp3(finalBuf);
            const url = URL.createObjectURL(blob);
            const baseName = (
                fname.textContent || "audio"
            ).replace(/\.[^.]+$/, "");
            dlWrap.innerHTML = `<a class="dl" id="dlLink" download="${baseName}-${SITE_DOMAIN}-trimmed-export.mp3"><i class="ti ti-download"></i> Download ${baseName}-${SITE_DOMAIN}-trimmed-export.mp3</a>`;
            document.getElementById("dlLink").href = url;
            autoDownload();
            statusEl.textContent = `Done! We have removed ${statCut.textContent} across ${removeRegions.length} cut${removeRegions.length === 1 ? "" : "s"} for you :).`;
        } catch (err) {
            console.error(err);
            statusEl.textContent =
                "Something went wrong building the MP3 file.";
        }
        refreshExportButtons();
    }, 20);
});

exportXmlBtn.addEventListener("click", () => {
    if (!originalBuffer) return;
    statusEl.textContent = "Building Final Cut Pro XML...";
    exportXmlBtn.disabled = true;
    setTimeout(() => {
        try {
            const xml = buildPremiereXml();
            const blob = new Blob([xml], {
                type: "application/xml",
            });
            const url = URL.createObjectURL(blob);
            const baseName = (
                fname.textContent || "audio"
            ).replace(/\.[^.]+$/, "");
            dlWrap.innerHTML = `<a class="dl" id="dlLink" download="${baseName}-${SITE_DOMAIN}-project-export.xml"><i class="ti ti-download"></i> Download ${baseName}-${SITE_DOMAIN}-project-export.xml</a>`;
            document.getElementById("dlLink").href = url;
            autoDownload();
            statusEl.textContent =
                "Finalcut Project file (XML) ready. Adobe Premiere Pro, Final Cut Pro, and DaVinci Resolve, Sony Vegas Pro can import this file. Make sure to relink the original audio file in your editing software. ^-^";
        } catch (err) {
            console.error(err);
            statusEl.textContent =
                "Something went wrong building the Final Cut Pro XML.";
        }
        refreshExportButtons();
    }, 20);
});

// ---------- Projects: autosave, rename, zip export / import ----------
const LS_ACTIVE = "silence-cutter:active-project";
const g = (id) => document.getElementById(id);
const projName = g("projName"), saveState = g("saveState"), homeMsg = g("homeMsg");
let cur = null, saveTimer = 0, dbp = null;
const mk = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html) e.innerHTML = html; return e; };
function note(msg) { homeMsg.textContent = msg; statusEl.textContent = msg; }
const uid = () => (crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2));
const safeName = (s) => (s || "project").replace(/[\\/:*?"<>|]+/g, "_").trim() || "project";

// IndexedDB: "projects" holds the small records, "blobs" holds the audio files
function openDB() {
    return dbp || (dbp = new Promise((res, rej) => {
        const r = indexedDB.open("silence-cutter", 1);
        r.onupgradeneeded = () => { r.result.createObjectStore("projects", { keyPath: "id" }); r.result.createObjectStore("blobs"); };
        r.onsuccess = () => res(r.result);
        r.onerror = () => rej(r.error);
    }));
}
async function tx(store, mode, fn) {
    const d = await openDB();
    return new Promise((res, rej) => {
        const t = d.transaction(store, mode);
        const r = fn(t.objectStore(store));
        t.oncomplete = () => res(r && r.result);
        t.onerror = t.onabort = () => rej(t.error);
    });
}

// ----- save state -----
function setSaveState(s) {
    const m = { saved: ["ti-cloud-check", "Saved"], saving: ["ti-cloud-upload", "Saving…"], error: ["ti-cloud-off", "Not saved"] }[s];
    saveState.className = "savestate " + s;
    saveState.querySelector("i").className = "ti " + m[0];
    saveState.querySelector("span").textContent = m[1];
}
function snapshot() {
    const sr = originalBuffer ? originalBuffer.sampleRate : 1;
    if (originalBuffer) {
        cur.settings = { threshold: Number(thresholdSlider.value), minDur: Number(minDurSlider.value), padding: Number(paddingSlider.value) };
        cur.excludes = userExcludes.map(([a, b]) => [a / sr, b / sr]); // seconds, so it survives a different device sample rate
    }
    cur.updated = Date.now();
    return Object.assign({}, cur);
}
async function saveNow() {
    clearTimeout(saveTimer); saveTimer = 0;
    if (!cur) return;
    const rec = snapshot(); // taken synchronously, before any state is reset
    setSaveState("saving");
    try { await tx("projects", "readwrite", (s) => s.put(rec)); setSaveState("saved"); }
    catch (err) { console.error(err); setSaveState("error"); }
}
function scheduleSave() {
    if (!cur) return;
    setSaveState("saving");
    clearTimeout(saveTimer);
    saveTimer = setTimeout(saveNow, 500);
}
[thresholdSlider, minDurSlider, paddingSlider].forEach((el) => el.addEventListener("input", scheduleSave));
document.addEventListener("visibilitychange", () => { if (document.hidden && saveTimer) saveNow(); });
window.addEventListener("pagehide", () => { if (saveTimer) saveNow(); });

// ----- called from loadFile -----
function restoreExcludes(p, buf) {
    if (!p || !Array.isArray(p.excludes)) return [];
    const sr = buf.sampleRate;
    return mergeRanges(p.excludes
        .filter((r) => Array.isArray(r) && isFinite(r[0]) && isFinite(r[1]))
        .map(([a, b]) => [Math.max(0, Math.round(a * sr)), Math.min(buf.length, Math.round(b * sr))]));
}
function applyProjSettings(p) {
    if (!p || !p.settings) return;
    const pick = (v, sl, d) => (typeof v === "number" && isFinite(v) ? Math.min(Number(sl.max), Math.max(Number(sl.min), v)) : d);
    thresholdSlider.value = pick(p.settings.threshold, thresholdSlider, DEFAULT_SETTINGS.threshold);
    minDurSlider.value = pick(p.settings.minDur, minDurSlider, DEFAULT_SETTINGS.minDur);
    paddingSlider.value = pick(p.settings.padding, paddingSlider, DEFAULT_SETTINGS.padding);
    syncLabels();
}
async function attachProject(file, proj) {
    try {
        if (proj) cur = proj;
        else {
            const now = Date.now();
            cur = {
                id: uid(), name: file.name.replace(/\.[^.]+$/, "") || "Untitled project", fileName: file.name, fileType: file.type || "audio/*",
                dur: originalBuffer.duration, created: now, updated: now,
                settings: { threshold: Number(thresholdSlider.value), minDur: Number(minDurSlider.value), padding: Number(paddingSlider.value) }, excludes: [],
            };
            await tx("blobs", "readwrite", (s) => s.put(file, cur.id));
            await tx("projects", "readwrite", (s) => s.put(Object.assign({}, cur)));
        }
        try { localStorage.setItem(LS_ACTIVE, cur.id); } catch (e) {}
        projName.value = cur.name;
        setSaveState("saved");
        renderProjects();
        if (navigator.storage && navigator.storage.persist) navigator.storage.persist();
    } catch (err) {
        console.error(err);
        cur = null;
        setSaveState("error");
        note("Couldn’t save this project in the browser, so it won’t be kept after you close the page.");
    }
}
function closeProject() {
    closeModal();
    const p = saveNow();
    cur = null;
    try { localStorage.removeItem(LS_ACTIVE); } catch (e) {}
    projName.value = "";
    p.then(renderProjects);
}

// ----- open / rename / delete / export / import -----
async function openProject(id) {
    try {
        const rec = await tx("projects", "readonly", (s) => s.get(id));
        const blob = await tx("blobs", "readonly", (s) => s.get(id));
        if (!rec || !blob) { note("That project’s data could not be found."); return false; }
        if (originalBuffer) resetBtn.click();
        await loadFile(new File([blob], rec.fileName, { type: rec.fileType }), rec);
        return true;
    } catch (err) { console.error(err); note("Couldn’t open that project."); return false; }
}
async function renameProject(r) {
    const n = prompt("Rename project", r.name);
    if (n === null || !n.trim()) return;
    if (cur && cur.id === r.id) { cur.name = n.trim(); projName.value = cur.name; await saveNow(); }
    else { r.name = n.trim(); r.updated = Date.now(); await tx("projects", "readwrite", (s) => s.put(r)); }
    renderProjects();
}
async function deleteProject(r) {
    if (!confirm("Delete “" + r.name + "”? This can’t be undone.")) return;
    if (cur && cur.id === r.id) { cur = null; resetBtn.click(); }
    await tx("projects", "readwrite", (s) => s.delete(r.id));
    await tx("blobs", "readwrite", (s) => s.delete(r.id));
    renderProjects();
}
async function exportProject(id) {
    try {
        note("Preparing zip…");
        if (cur && cur.id === id) await saveNow();
        const rec = await tx("projects", "readonly", (s) => s.get(id));
        const blob = await tx("blobs", "readonly", (s) => s.get(id));
        const audioPath = "audio/" + rec.fileName.replace(/[\\/]/g, "_");
        const meta = { format: "silence-cutter-project", version: 1, name: rec.name, fileName: rec.fileName, fileType: rec.fileType, dur: rec.dur, settings: rec.settings, excludes: rec.excludes, audioPath, exported: new Date().toISOString() };
        const zip = makeZip([
            { name: "project.json", data: new TextEncoder().encode(JSON.stringify(meta, null, 2)) },
            { name: "Silence Cutter.url", data: new TextEncoder().encode("[InternetShortcut]\r\nURL=https://" + SITE_DOMAIN + "/\r\n") },
            { name: audioPath, data: new Uint8Array(await blob.arrayBuffer()) },
        ]);
        const url = URL.createObjectURL(zip), a = document.createElement("a");
        a.href = url; a.download = safeName(rec.name) + ".silencecutter.zip";
        document.body.appendChild(a); a.click(); a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
        note("Exported “" + rec.name + "” as a .silencecutter.zip with its audio file.");
    } catch (err) { console.error(err); note("Export failed: " + err.message); }
}
async function importZip(file) {
    try {
        note("Importing…");
        const z = await readZip(file);
        if (!z["project.json"]) throw new Error("project.json is missing, so this isn’t a Silence Cutter project");
        const m = JSON.parse(new TextDecoder().decode(z["project.json"]));
        if (m.format !== "silence-cutter-project") throw new Error("this isn’t a Silence Cutter project");
        const audio = z[m.audioPath];
        if (!audio) throw new Error("the audio file is missing from the zip");
        const now = Date.now();
        const rec = {
            id: uid(), name: String(m.name || "Imported project").slice(0, 80), fileName: String(m.fileName || "audio"), fileType: m.fileType || "audio/*",
            dur: Number(m.dur) || 0, created: now, updated: now, settings: m.settings || {},
            excludes: Array.isArray(m.excludes) ? m.excludes.filter((r) => Array.isArray(r) && isFinite(r[0]) && isFinite(r[1]) && r[1] > r[0]) : [],
        };
        await tx("blobs", "readwrite", (s) => s.put(new Blob([audio], { type: rec.fileType }), rec.id));
        await tx("projects", "readwrite", (s) => s.put(rec));
        closeModal();
        note("");
        await renderProjects();
        await openProject(rec.id);
    } catch (err) { console.error(err); note("Import failed: " + err.message); }
}

// ----- UI -----
const when = (t) => new Date(t).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
async function renderProjects() {
    let list = [];
    try { list = await tx("projects", "readonly", (s) => s.getAll()); } catch (e) {}
    list.sort((a, b) => b.updated - a.updated);
    [g("homeProjects"), g("projList")].forEach((box) => {
        box.textContent = "";
        if (!list.length) { box.appendChild(mk("p", "pempty", "No projects yet. Drop an audio file to start one.")); return; }
        list.forEach((r) => {
            const row = mk("div", "pitem" + (cur && cur.id === r.id ? " current" : ""));
            const main = mk("button", "pmain", "<b></b><small></small>");
            main.type = "button";
            main.firstChild.textContent = r.name;
            main.lastChild.textContent = r.fileName + " · " + fmtTime(r.dur) + " · " + when(r.updated);
            main.onclick = () => { closeModal(); if (!(cur && cur.id === r.id)) openProject(r.id); };
            const act = mk("div", "pact");
            [["ti-pencil", "Rename", () => renameProject(r), ""], ["ti-file-zip", "Export project (audio included)", () => exportProject(r.id), ""], ["ti-trash", "Delete", () => deleteProject(r), "del"]].forEach(([ic, title, fn, cls]) => {
                const b = mk("button", cls, '<i class="ti ' + ic + '"></i>');
                b.type = "button"; b.title = title; b.setAttribute("aria-label", title); b.onclick = fn;
                act.appendChild(b);
            });
            row.append(main, act);
            box.appendChild(row);
        });
    });
}
const projBackdrop = g("projBackdrop");
function closeModal() { projBackdrop.classList.remove("open"); }
g("projectsBtn").addEventListener("click", () => { renderProjects(); projBackdrop.classList.add("open"); });
g("projClose").addEventListener("click", closeModal);
projBackdrop.addEventListener("click", (e) => { if (e.target === projBackdrop) closeModal(); });
g("projNewBtn").addEventListener("click", () => { closeModal(); resetBtn.click(); });
document.addEventListener("keydown", (e) => {
    if (!projBackdrop.classList.contains("open")) return;
    if (e.code === "Escape") { e.preventDefault(); closeModal(); }
    e.stopPropagation(); // keep editor shortcuts quiet while the dialog is open
}, true);
document.querySelectorAll("[data-import]").forEach((b) => b.addEventListener("click", () => g("importInput").click()));
g("importInput").addEventListener("change", (e) => { const f = e.target.files[0]; e.target.value = ""; if (f) importZip(f); });
dropzone.addEventListener("drop", (e) => {
    const f = e.dataTransfer.files[0];
    if (f && /\.zip$/i.test(f.name)) { e.preventDefault(); e.stopImmediatePropagation(); dropzone.classList.remove("drag"); importZip(f); }
}, true);
projName.addEventListener("input", () => { if (cur) { cur.name = projName.value; scheduleSave(); } });
projName.addEventListener("change", () => { if (!cur) return; cur.name = projName.value.trim() || "Untitled project"; projName.value = cur.name; saveNow().then(renderProjects); });
projName.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === "Escape") projName.blur(); });

// ----- start: show the list, and reopen whatever was open before the refresh -----
renderProjects();
(async () => {
    try { const id = localStorage.getItem(LS_ACTIVE); if (id) await openProject(id); } catch (e) {}
})();

function homeNote(m) { homeMsg.textContent = m; }

// ---------- Preferences (theme, noise floor), brand, direct downloads ----------
function autoDownload() { const a = document.getElementById("dlLink"); if (a) a.click(); }
const themeBtn = g("themeBtn");
function applyTheme(t, save) {
    document.documentElement.dataset.theme = t;
    themeBtn.querySelector("i").className = "ti " + (t === "dark" ? "ti-sun" : "ti-moon");
    themeBtn.title = t === "dark" ? "Switch to light mode" : "Switch to dark mode";
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.content = t === "dark" ? "#17181b" : "#2b4162";
    if (save) window.scPref.set("theme", t);
    refreshColors();
    [origPanel, trimPanel].forEach((pn) => { if (pn.buffer) { pn.renderStatic(); pn.paint(); } });
}
themeBtn.addEventListener("click", () => applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark", true));
applyTheme(document.documentElement.dataset.theme === "dark" ? "dark" : "light", false);
if (showNoiseFloor) { // restore the saved "show noise floor" choice in the button and legend
    nfToggleBtn.classList.add("active");
    nfToggleBtn.setAttribute("aria-pressed", "true");
    nfToggleBtn.querySelector("i").className = "ti ti-eye";
    document.querySelectorAll(".item.nf-key").forEach((el) => { el.style.display = ""; });
}
g("brandHome").addEventListener("click", () => {
    closeModal();
    if (!g("workArea").classList.contains("hidden")) resetBtn.click();
});
})();
