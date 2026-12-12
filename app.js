import { NEUTRAL_TF, FULL_CROP, LOGO_CUT, cropAbove, tfAt, slots, setCoolFilter, drawFrame, frameSize, fmtTime } from "./edit.js";
import { canExport, exportVideo, thumbnails } from "./export.js";
import { takeHandoff, forgetHandoff, fetchPlan, sendFinal, planPage } from "./plan.js";

const $ = (id) => document.getElementById(id);
const canvas = $("preview");
const ctx = canvas.getContext("2d", { alpha: false });
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// clips: { id, file, name, url, video, w, h, dur, start, end, tf, kf: [{ t, scale, x, y }], crop, muted, thumbs }
// layout: "seq" one after another, "tb"/"lr" the first two at once in two halves; T is the split view's time.
// noLogo: cut the AI logo off the bottom of every clip (remembered in this browser, on unless turned off).
const state = { clips: [], sel: -1, layout: "seq", T: 0, playingAll: false, cool: false, coolAmt: 60, grid: false, cropMode: false, noLogo: localStorage.getItem("qe-no-logo") !== "0" };
let nextId = 1;
const sel = () => state.clips[state.sel];
const split = () => state.layout !== "seq";
const coolNow = () => (state.cool ? state.coolAmt / 100 : 0);
// The part of a clip's picture that shows: its crop, less the logo strip when that is cut.
const maxY = () => (state.noLogo ? LOGO_CUT : 1);
const shownCrop = (c) => cropAbove(c.crop, maxY());
const withShownCrop = (c) => c && { ...c, crop: shownCrop(c) };
const KF_NEAR = 0.1; // seconds: a keyframe this close to the playhead is the one being edited
const MIN_LEN = 0.1; // seconds: the shortest a trimmed clip can be

if (!canExport()) $("unsupported").hidden = false;

// ---------- Adding clips ----------
function loadClip(file) {
  return new Promise((resolve) => {
    const url = URL.createObjectURL(file);
    const video = document.createElement("video");
    video.preload = "auto";
    video.playsInline = true;
    video.src = url;
    video.onloadedmetadata = () => {
      const dur = video.duration;
      resolve({ id: nextId++, file, name: file.name, url, video, w: video.videoWidth, h: video.videoHeight, dur, start: 0, end: dur, tf: { ...NEUTRAL_TF }, kf: [], crop: { ...FULL_CROP }, muted: false, thumbs: null });
    };
    video.onerror = () => {
      URL.revokeObjectURL(url);
      alertMsg(`Không mở được "${file.name}". Thử video MP4.`);
      resolve(null);
    };
  });
}

function wire(c) {
  c.video.addEventListener("seeked", draw);
  c.video.addEventListener("loadeddata", draw);
}

async function addFiles(files) {
  const sound = [...files].find((f) => f.type.startsWith("audio/") || /\.(mp3|m4a|wav|aac|ogg)$/i.test(f.name));
  if (sound) setVoice(sound);
  const vids = [...files].filter((f) => f.type.startsWith("video/") || /\.(mp4|mov|m4v|webm|mkv)$/i.test(f.name));
  for (const f of vids) {
    const c = await loadClip(f);
    if (!c) continue;
    wire(c);
    state.clips.push(c);
    thumbnails(f, 16, 64).then((t) => {
      c.thumbs = t;
      if (sel() === c) drawThumbs();
    });
    if (state.sel < 0) select(state.clips.length - 1);
  }
  if (split()) seekSplit(state.T);
  render();
}

$("file").addEventListener("change", (e) => {
  addFiles(e.target.files);
  e.target.value = "";
});
window.addEventListener("dragover", (e) => e.preventDefault());
window.addEventListener("drop", (e) => {
  e.preventDefault();
  addFiles(e.dataTransfer.files);
});

// ---------- Clip list ----------
function select(i, keepTime = false) {
  stop();
  state.sel = i;
  const c = sel();
  if (c && !keepTime && !split()) c.video.currentTime = c.start;
  render();
}

function render() {
  const list = $("clips");
  list.innerHTML = "";
  state.clips.forEach((c, i) => {
    const li = document.createElement("li");
    li.className = (i === state.sel ? "on" : "") + (split() && i > 1 ? " unused" : "");
    li.innerHTML = `<span class="n">${i + 1}</span><span class="name"></span><span class="mono">${fmtTime(c.end - c.start)}</span>
      <button data-a="up" title="Lên trước">↑</button><button data-a="down" title="Xuống sau">↓</button><button data-a="del" title="Bỏ video này">✕</button>`;
    li.querySelector(".name").textContent = c.name;
    li.onclick = (e) => {
      const a = e.target.dataset.a;
      if (a === "up" && i > 0) move(i, i - 1);
      else if (a === "down" && i < state.clips.length - 1) move(i, i + 1);
      else if (a === "del") remove(i);
      else if (!a) select(i, true);
    };
    list.appendChild(li);
  });
  $("clips-hint").hidden = state.clips.length > 1 || split();
  $("split-hint").hidden = !split();
  $("empty").hidden = state.clips.length > 0;
  const c = sel();
  $("clip-card").hidden = !c;
  $("trimbar").hidden = !c || state.cropMode;
  if (c) {
    $("clip-name").textContent = `(${state.sel + 1}. ${c.name})`;
    $("start").value = c.start.toFixed(1);
    $("end").value = c.end.toFixed(1);
    $("start").max = $("end").max = c.dur.toFixed(1);
    $("kept").textContent = (c.end - c.start).toFixed(1);
    $("muted").checked = c.muted;
  }
  state.clips.forEach((x) => (x.video.muted = x.muted));
  $("crop-btn").classList.toggle("on", state.cropMode);
  $("grid-btn").classList.toggle("on", state.grid);
  $("crop-bar").hidden = !state.cropMode;
  renderKfs();
  syncSliders();
  sizeCanvas();
  drawThumbs();
  draw();
}

function move(a, b) {
  const cur = sel();
  const [c] = state.clips.splice(a, 1);
  state.clips.splice(b, 0, c);
  state.sel = state.clips.indexOf(cur);
  if (split()) seekSplit(state.T);
  render();
}

function remove(i) {
  stop();
  const [c] = state.clips.splice(i, 1);
  URL.revokeObjectURL(c.url);
  c.video.removeAttribute("src");
  state.sel = Math.min(state.sel, state.clips.length - 1);
  if (!state.clips.length) state.cropMode = false;
  render();
}

// ---------- Trim ----------
function setTrim(start, end) {
  const c = sel();
  c.start = clamp(start, 0, c.dur - MIN_LEN);
  c.end = clamp(end, c.start + MIN_LEN, c.dur);
  render();
}
$("start").addEventListener("change", (e) => setTrim(Number(e.target.value) || 0, sel().end));
$("end").addEventListener("change", (e) => setTrim(sel().start, Number(e.target.value) || 0));
$("set-start").onclick = () => setTrim(sel().video.currentTime, sel().end);
$("set-end").onclick = () => setTrim(sel().start, sel().video.currentTime);
$("muted").addEventListener("change", (e) => {
  sel().muted = e.target.checked;
  render();
});

// Splits the selected clip in two at the playhead: the same file twice, the first part up to here, the second after.
async function splitHere() {
  const c = sel();
  if (!c) return;
  const t = c.video.currentTime;
  if (t <= c.start + MIN_LEN || t >= c.end - MIN_LEN) return alertMsg("Tua tới chỗ nằm trong đoạn đang giữ lại (giữa 2 mép vàng) rồi bấm Tách.");
  stop();
  const b = await loadClip(c.file);
  if (!b) return;
  wire(b);
  Object.assign(b, { name: c.name, start: t, end: c.end, tf: { ...c.tf }, kf: c.kf.map((k) => ({ ...k })), crop: { ...c.crop }, muted: c.muted, thumbs: c.thumbs });
  c.end = t;
  state.clips.splice(state.sel + 1, 0, b);
  b.video.currentTime = t;
  select(state.sel + 1, true);
}
$("split").onclick = splitHere;

// The trim bar: the selected clip's whole length with small pictures; the kept part between two yellow handles.
const trimbar = $("trimbar");
function updateTrimbar() {
  const c = sel();
  if (!c) return;
  const pct = (t) => `${(t / c.dur) * 100}%`;
  $("shade-l").style.cssText = `left:0;width:${pct(c.start)}`;
  $("shade-r").style.cssText = `left:${pct(c.end)};right:0`;
  $("win").style.left = pct(c.start);
  $("win").style.width = pct(c.end - c.start);
  $("ph").style.left = pct(c.video.currentTime);
}

function drawThumbs() {
  const c = sel();
  const cv = $("thumbs");
  const dpr = window.devicePixelRatio || 1;
  const w = Math.round(cv.clientWidth * dpr);
  const h = Math.round(cv.clientHeight * dpr);
  if (!w || !h) return;
  if (cv.width !== w || cv.height !== h) {
    cv.width = w;
    cv.height = h;
  }
  const g = cv.getContext("2d");
  g.fillStyle = "#222733";
  g.fillRect(0, 0, w, h);
  const th = c?.thumbs;
  if (!th?.length) return;
  const tw = (th[0].width / th[0].height) * h;
  const n = Math.ceil(w / tw);
  for (let i = 0; i < n; i++) {
    const img = th[Math.min(th.length - 1, Math.floor(((i + 0.5) / n) * th.length))];
    g.drawImage(img, i * tw, 0, tw, h);
  }
}
window.addEventListener("resize", () => {
  drawThumbs();
  sizeCanvas();
  draw();
});

let trimDrag = null;
trimbar.addEventListener("pointerdown", (e) => {
  const c = sel();
  if (!c) return;
  stop();
  const r = trimbar.getBoundingClientRect();
  const at = (x) => clamp(((x - r.left) / r.width) * c.dur, 0, c.dur);
  const h = e.target.dataset.h;
  const mode = h || (e.target.id === "win" ? "win" : "seek");
  trimDrag = { mode, at, x0: e.clientX, start: c.start, end: c.end, moved: false };
  trimbar.setPointerCapture(e.pointerId);
  if (mode === "seek") seekTo(at(e.clientX));
});
trimbar.addEventListener("pointermove", (e) => {
  const d = trimDrag;
  if (!d) return;
  const c = sel();
  if (Math.abs(e.clientX - d.x0) > 3) d.moved = true;
  const t = d.at(e.clientX);
  if (d.mode === "start") {
    c.start = clamp(t, 0, c.end - MIN_LEN);
    c.video.currentTime = c.start;
  } else if (d.mode === "end") {
    c.end = clamp(t, c.start + MIN_LEN, c.dur);
    c.video.currentTime = c.end;
  } else if (d.mode === "win" && d.moved) {
    const len = d.end - d.start;
    c.start = clamp(d.start + t - d.at(d.x0), 0, c.dur - len);
    c.end = c.start + len;
    c.video.currentTime = c.start;
  } else if (d.mode === "seek") seekTo(t);
  else return;
  updateTrimbar();
  $("start").value = c.start.toFixed(1);
  $("end").value = c.end.toFixed(1);
  $("kept").textContent = (c.end - c.start).toFixed(1);
});
trimbar.addEventListener("pointerup", (e) => {
  const d = trimDrag;
  trimDrag = null;
  if (!d) return;
  if (d.mode === "win" && !d.moved) seekTo(d.at(e.clientX));
  if (split()) seekSplit(sel().video.currentTime - sel().start);
  render();
});

// ---------- Zoom, move and keyframes ----------
const now = () => sel()?.video.currentTime ?? 0;

function syncSliders() {
  const c = sel();
  if (!c) return;
  const tf = tfAt(c, now());
  $("scale").value = tf.scale;
  $("x").value = tf.x;
  $("y").value = tf.y;
  $("scale-v").textContent = `${Math.round(tf.scale)}%`;
  $("x-v").textContent = Math.round(tf.x);
  $("y-v").textContent = Math.round(tf.y);
  const near = c.kf.find((k) => Math.abs(k.t - now()) < KF_NEAR);
  $("add-kf").textContent = near ? "✕ Bỏ keyframe này" : "◆ Thêm keyframe ở đây";
  document.querySelectorAll("#kfs li").forEach((li) => li.classList.toggle("on", Number(li.dataset.t) === near?.t));
}

// Sets the picture's transform at the playhead: the clip's one transform, or with keyframes the keyframe here
// (added if there is none).
function setTf(patch) {
  const c = sel();
  if (!c) return;
  const t = now();
  if (!c.kf.length) Object.assign(c.tf, patch);
  else {
    let k = c.kf.find((k) => Math.abs(k.t - t) < KF_NEAR);
    if (!k) {
      k = { t, ...tfAt(c, t) };
      c.kf.push(k);
      c.kf.sort((a, b) => a.t - b.t);
    }
    Object.assign(k, patch);
    renderKfs();
  }
  syncSliders();
  draw();
}

for (const key of ["scale", "x", "y"]) $(key).addEventListener("input", (e) => setTf({ [key]: Number(e.target.value) }));

$("add-kf").onclick = () => {
  const c = sel();
  const t = now();
  const near = c.kf.findIndex((k) => Math.abs(k.t - t) < KF_NEAR);
  if (near >= 0) c.kf.splice(near, 1);
  else {
    c.kf.push({ t, ...tfAt(c, t) });
    c.kf.sort((a, b) => a.t - b.t);
  }
  if (!c.kf.length) c.tf = { ...tfAt(c, t) };
  renderKfs();
  syncSliders();
  draw();
};

$("reset-tf").onclick = () => {
  const c = sel();
  c.kf = [];
  c.tf = { ...NEUTRAL_TF };
  renderKfs();
  syncSliders();
  draw();
};

function renderKfs() {
  const c = sel();
  const ul = $("kfs");
  ul.innerHTML = "";
  if (!c) return;
  for (const k of c.kf) {
    const li = document.createElement("li");
    li.dataset.t = k.t;
    li.innerHTML = `<span>◆ ${fmtTime(k.t)}</span><span class="muted">${Math.round(k.scale)}%</span><button title="Bỏ">✕</button>`;
    li.onclick = (e) => {
      if (e.target.tagName === "BUTTON") {
        c.kf.splice(c.kf.indexOf(k), 1);
        if (!c.kf.length) c.tf = { scale: k.scale, x: k.x, y: k.y };
        renderKfs();
        syncSliders();
        draw();
      } else seekTo(k.t);
    };
    ul.appendChild(li);
  }
  $("kf-hint").hidden = c.kf.length >= 2;
}

// ---------- Layout: what the preview shows ----------
// The clips on screen with their slots in a W×H frame.
function shown(W, H) {
  const rs = slots(state.layout, W, H);
  if (!split()) return sel() ? [{ c: sel(), rect: rs[0] }] : [];
  return state.clips.slice(0, 2).map((c, i) => ({ c, rect: rs[i] }));
}
const splitDur = () => Math.max(0, ...state.clips.slice(0, 2).map((c) => c.end - c.start));

// The pointer's place in canvas pixels.
function canvasPoint(e) {
  const r = canvas.getBoundingClientRect();
  return { x: ((e.clientX - r.left) / r.width) * canvas.width, y: ((e.clientY - r.top) / r.height) * canvas.height, k: canvas.width / r.width };
}

$("layout").addEventListener("change", (e) => {
  stop();
  state.layout = e.target.value;
  if (split()) {
    if (state.sel > 1) state.sel = 0;
    seekSplit(0);
  }
  render();
});

// Dragging in the preview moves the picture, the wheel zooms it; in a split view the half clicked is selected first.
let drag = null;
// Fingers on the preview: two of them pinch to zoom the selected clip.
const touches = new Map();
let pinch = null;
const spread = () => {
  const [a, b] = [...touches.values()];
  return Math.hypot(a.x - b.x, a.y - b.y) || 1;
};
const lift = (e) => {
  touches.delete(e.pointerId);
  if (touches.size < 2) pinch = null;
  if (!touches.size) {
    drag = null;
    cropDrag = null;
  }
};
canvas.addEventListener("pointerdown", (e) => {
  touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (touches.size === 2 && !state.cropMode && sel()) {
    pinch = { d: spread(), scale: tfAt(sel(), now()).scale };
    drag = null;
    return;
  }
  if (touches.size > 1) return;
  if (state.cropMode) return cropDown(e);
  const p = canvasPoint(e);
  const hit = shown(canvas.width, canvas.height).find(({ rect }) => p.x >= rect.x && p.x < rect.x + rect.w && p.y >= rect.y && p.y < rect.y + rect.h);
  if (!hit) return;
  if (hit.c !== sel()) select(state.clips.indexOf(hit.c), true);
  const tf = tfAt(hit.c, now());
  drag = { p, x: tf.x, y: tf.y, rect: hit.rect };
  canvas.setPointerCapture(e.pointerId);
});
canvas.addEventListener("pointermove", (e) => {
  if (touches.has(e.pointerId)) touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (pinch && touches.size >= 2) return setTf({ scale: clamp((pinch.scale * spread()) / pinch.d, 50, 300) });
  if (state.cropMode) return cropMove(e);
  if (!drag) return;
  const p = canvasPoint(e);
  setTf({ x: clamp(drag.x + ((p.x - drag.p.x) / drag.rect.w) * 100, -50, 50), y: clamp(drag.y + ((p.y - drag.p.y) / drag.rect.h) * 100, -50, 50) });
});
canvas.addEventListener("pointerup", lift);
canvas.addEventListener("pointercancel", lift);
canvas.addEventListener(
  "wheel",
  (e) => {
    const c = sel();
    if (!c || state.cropMode) return;
    e.preventDefault();
    const s = tfAt(c, now()).scale * (e.deltaY < 0 ? 1.05 : 1 / 1.05);
    setTf({ scale: clamp(s, 50, 300) });
  },
  { passive: false },
);

// ---------- Crop ----------
// In crop mode the preview shows the selected clip's whole picture, the kept part lit, with 8 handles (4 when a
// ratio is fixed) and a 3×3 grid inside.
const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"];
let cropDrag = null;

// Where the whole picture sits on the canvas in crop mode.
function cropView(c) {
  const s = Math.min((canvas.width * 0.9) / c.w, (canvas.height * 0.9) / c.h);
  return { s, ox: (canvas.width - c.w * s) / 2, oy: (canvas.height - c.h * s) / 2 };
}

// The crop ratio (width / height in pixels) chosen, or 0 for free.
function cropRatio() {
  const v = $("crop-ratio").value;
  if (v === "free") return 0;
  if (v === "slot") {
    const slot = shown(canvas.width, canvas.height).find((x) => x.c === sel())?.rect ?? { w: canvas.width, h: canvas.height };
    return slot.w / slot.h;
  }
  const [a, b] = v.split(":").map(Number);
  return a / b;
}

function handlePoints(c) {
  const { s, ox, oy } = cropView(c);
  const L = ox + c.crop.x * c.w * s;
  const T = oy + c.crop.y * c.h * s;
  const R = L + c.crop.w * c.w * s;
  const B = T + c.crop.h * c.h * s;
  const mx = (L + R) / 2;
  const my = (T + B) / 2;
  const pts = { nw: [L, T], n: [mx, T], ne: [R, T], e: [R, my], se: [R, B], s: [mx, B], sw: [L, B], w: [L, my] };
  const list = cropRatio() ? ["nw", "ne", "se", "sw"] : HANDLES;
  return { L, T, R, B, list, pts };
}

function drawCrop() {
  const c = sel();
  const W = canvas.width;
  const H = canvas.height;
  ctx.fillStyle = "#0b0c10";
  ctx.fillRect(0, 0, W, H);
  if (!c) return;
  const { s, ox, oy } = cropView(c);
  if (c.video.readyState >= 2) ctx.drawImage(c.video, ox, oy, c.w * s, c.h * s);
  const { L, T, R, B, list, pts } = handlePoints(c);
  ctx.fillStyle = "rgba(0,0,0,0.62)";
  ctx.fillRect(ox, oy, c.w * s, T - oy);
  ctx.fillRect(ox, B, c.w * s, oy + c.h * s - B);
  ctx.fillRect(ox, T, L - ox, B - T);
  ctx.fillRect(R, T, ox + c.w * s - R, B - T);
  if (state.noLogo) {
    const y = oy + LOGO_CUT * c.h * s;
    ctx.fillStyle = "rgba(255,70,70,0.55)";
    ctx.fillRect(ox, y, c.w * s, oy + c.h * s - y);
    ctx.fillStyle = "#fff";
    ctx.font = `600 ${Math.max(11, Math.round(W / 40))}px system-ui, sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("Logo AI: tự cắt", W / 2, (y + oy + c.h * s) / 2);
  }
  drawGrid({ x: L, y: T, w: R - L, h: B - T });
  ctx.strokeStyle = "#fff";
  ctx.lineWidth = 2;
  ctx.strokeRect(L, T, R - L, B - T);
  const hs = Math.max(8, W / 45);
  ctx.fillStyle = "#fff";
  for (const k of list) ctx.fillRect(pts[k][0] - hs / 2, pts[k][1] - hs / 2, hs, hs);
}

function cropDown(e) {
  const c = sel();
  if (!c) return;
  const p = canvasPoint(e);
  const { L, T, R, B, list, pts } = handlePoints(c);
  const tol = (e.pointerType === "touch" ? 26 : 16) * p.k;
  let mode = list.find((k) => Math.hypot(pts[k][0] - p.x, pts[k][1] - p.y) <= tol);
  if (!mode && p.x > L && p.x < R && p.y > T && p.y < B) mode = "move";
  if (!mode) return;
  cropDrag = { mode, p, crop: { ...c.crop } };
  canvas.setPointerCapture(e.pointerId);
}

function cropMove(e) {
  const c = sel();
  if (!cropDrag || !c) return;
  const p = canvasPoint(e);
  const { s } = cropView(c);
  const dx = (p.x - cropDrag.p.x) / s; // source pixels
  const dy = (p.y - cropDrag.p.y) / s;
  const st = cropDrag.crop;
  const MIN = 0.05 * Math.min(c.w, c.h);
  let L = st.x * c.w;
  let T = st.y * c.h;
  let R = L + st.w * c.w;
  let B = T + st.h * c.h;
  const h = cropDrag.mode;
  if (h === "move") {
    const w = R - L;
    const hh = B - T;
    L = clamp(L + dx, 0, c.w - w);
    T = clamp(T + dy, 0, c.h * maxY() - hh);
    R = L + w;
    B = T + hh;
  } else {
    if (h.includes("w")) L = clamp(L + dx, 0, R - MIN);
    if (h.includes("e")) R = clamp(R + dx, L + MIN, c.w);
    if (h.includes("n")) T = clamp(T + dy, 0, B - MIN);
    if (h.includes("s")) B = clamp(B + dy, T + MIN, c.h * maxY());
    const r = cropRatio();
    if (r) {
      // Fixed ratio: the corner opposite the handle stays; the side dragged furthest decides the size.
      const ax = h.includes("w") ? R : L;
      const ay = h.includes("n") ? B : T;
      let nw = R - L;
      let nh = B - T;
      if (nw / nh > r) nh = nw / r;
      else nw = nh * r;
      const maxW = h.includes("w") ? ax : c.w - ax;
      const maxH = h.includes("n") ? ay : c.h * maxY() - ay;
      if (nw > maxW) [nw, nh] = [maxW, maxW / r];
      if (nh > maxH) [nw, nh] = [maxH * r, maxH];
      L = h.includes("w") ? ax - nw : ax;
      T = h.includes("n") ? ay - nh : ay;
      R = L + nw;
      B = T + nh;
    }
  }
  c.crop = { x: L / c.w, y: T / c.h, w: (R - L) / c.w, h: (B - T) / c.h };
  draw();
}

// The largest centred crop of ratio r (width / height in pixels) in the selected clip.
function fitCrop(r) {
  const c = sel();
  if (!c) return;
  if (!r) return;
  const ah = c.h * maxY(); // the height above the logo strip
  let w = c.w;
  let h = w / r;
  if (h > ah) [h, w] = [ah, ah * r];
  c.crop = { x: (c.w - w) / 2 / c.w, y: (ah - h) / 2 / c.h, w: w / c.w, h: h / c.h };
  draw();
}

$("crop-btn").onclick = () => {
  if (!sel()) return;
  stop();
  state.cropMode = !state.cropMode;
  if (state.cropMode) sel().crop = shownCrop(sel());
  render();
};
$("crop-done").onclick = () => {
  state.cropMode = false;
  render();
};
$("crop-reset").onclick = () => {
  sel().crop = cropAbove(FULL_CROP, maxY());
  $("crop-ratio").value = "free";
  draw();
};
$("crop-ratio").addEventListener("change", () => fitCrop(cropRatio()));

// ---------- AI logo ----------
$("no-logo").checked = state.noLogo;
$("no-logo").addEventListener("change", (e) => {
  state.noLogo = e.target.checked;
  localStorage.setItem("qe-no-logo", state.noLogo ? "1" : "0");
  if (state.noLogo && state.cropMode && sel()) sel().crop = shownCrop(sel());
  render();
});

// ---------- Grid ----------
function drawGrid(r) {
  ctx.save();
  ctx.strokeStyle = "rgba(255,255,255,0.55)";
  ctx.lineWidth = Math.max(1, canvas.width / 540);
  ctx.beginPath();
  for (let i = 1; i < 3; i++) {
    ctx.moveTo(r.x + (r.w * i) / 3, r.y);
    ctx.lineTo(r.x + (r.w * i) / 3, r.y + r.h);
    ctx.moveTo(r.x, r.y + (r.h * i) / 3);
    ctx.lineTo(r.x + r.w, r.y + (r.h * i) / 3);
  }
  ctx.stroke();
  ctx.restore();
}
$("grid-btn").onclick = () => {
  state.grid = !state.grid;
  render();
};

// ---------- Cool look ----------
function syncCool() {
  state.cool = $("cool-on").checked;
  state.coolAmt = Number($("cool-amt").value);
  $("cool-v").textContent = `${state.coolAmt}%`;
  setCoolFilter(state.coolAmt / 100);
  draw();
}
$("cool-on").addEventListener("change", syncCool);
$("cool-amt").addEventListener("input", () => {
  $("cool-on").checked = true;
  syncCool();
});

// ---------- Preview ----------
function outSize(quality) {
  return frameSize($("ratio").value, quality, withShownCrop(state.clips[0]));
}

function sizeCanvas() {
  const { W, H } = outSize(540);
  if (canvas.width !== W || canvas.height !== H) {
    canvas.width = W;
    canvas.height = H;
  }
  $("canvas-wrap").style.aspectRatio = `${W} / ${H}`;
}
$("ratio").addEventListener("change", () => {
  sizeCanvas();
  draw();
});

function draw() {
  if (state.cropMode) drawCrop();
  else {
    const W = canvas.width;
    const H = canvas.height;
    const list = shown(W, H);
    const layers = list.map(({ c, rect }) => ({ rect, img: c.video.readyState >= 2 ? c.video : null, iw: c.w, ih: c.h, tf: tfAt(c, c.video.currentTime), crop: shownCrop(c) }));
    drawFrame(ctx, W, H, layers, coolNow());
    if (state.grid) list.forEach(({ rect }) => drawGrid(rect));
    if (split() && list.length > 1) {
      const r = list.find((x) => x.c === sel())?.rect;
      if (r) {
        ctx.strokeStyle = "#4f8cff";
        ctx.lineWidth = 3;
        ctx.strokeRect(r.x + 1.5, r.y + 1.5, r.w - 3, r.h - 3);
      }
    }
  }
  const c = sel();
  if (split()) {
    $("seek").max = splitDur();
    $("seek").value = state.T;
    $("time").textContent = `${fmtTime(state.T)} / ${fmtTime(splitDur())}`;
  } else if (c) {
    $("seek").max = c.dur;
    $("seek").value = c.video.currentTime;
    $("time").textContent = `${fmtTime(c.video.currentTime)} / ${fmtTime(c.dur)}`;
  }
  updateTrimbar();
}

// Split view: every shown clip at its own start + T, or held at its end once it is over.
function seekSplit(T) {
  state.T = clamp(T, 0, splitDur());
  for (const c of state.clips.slice(0, 2)) c.video.currentTime = Math.min(c.start + state.T, c.end);
}

function seekTo(t) {
  const c = sel();
  if (!c) return;
  if (split()) seekSplit(t - c.start);
  else c.video.currentTime = clamp(t, 0, c.dur);
  syncSliders();
}
$("seek").addEventListener("input", (e) => {
  const t = Number(e.target.value); // read before stop() redraws the bar at the old time
  stop();
  if (split()) seekSplit(t);
  else seekTo(t);
});

let raf = 0;
function loop() {
  if (split()) return loopSplit();
  const c = sel();
  if (!c || c.video.paused) return;
  if (c.video.currentTime >= c.end - 0.02) {
    if (state.playingAll && state.sel < state.clips.length - 1) {
      c.video.pause();
      state.sel++;
      const n = sel();
      n.video.currentTime = n.start;
      render();
      n.video.play();
    } else {
      stop();
      c.video.currentTime = c.end;
      return;
    }
  }
  draw();
  syncSliders();
  syncVoice(false);
  raf = requestAnimationFrame(loop);
}

// The longest of the two clips keeps the time; the other stops at its end.
function loopSplit() {
  const two = state.clips.slice(0, 2);
  const master = two.reduce((a, b) => (b.end - b.start > a.end - a.start ? b : a));
  state.T = master.video.currentTime - master.start;
  for (const c of two) if (!c.video.paused && c.video.currentTime >= c.end - 0.02) c.video.pause();
  if (state.T >= splitDur() - 0.03 || two.every((c) => c.video.paused)) {
    stop();
    seekSplit(splitDur());
    return;
  }
  draw();
  syncSliders();
  syncVoice(false);
  raf = requestAnimationFrame(loopSplit);
}

function play(all) {
  if (split()) return playSplit();
  const c = sel();
  if (!c) return;
  state.playingAll = all;
  if (c.video.currentTime < c.start || c.video.currentTime >= c.end - 0.05) c.video.currentTime = c.start;
  c.video.play().then(started);
}

function playSplit() {
  const two = state.clips.slice(0, 2);
  if (!two.length) return;
  if (state.T >= splitDur() - 0.05) seekSplit(0);
  else seekSplit(state.T);
  Promise.all(two.filter((c) => c.video.currentTime < c.end - 0.02).map((c) => c.video.play())).then(started);
}

function started() {
  if (state.cropMode) {
    state.cropMode = false;
    render();
  }
  $("play").textContent = "⏸";
  syncVoice(true);
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(loop);
}

const playing = () => state.clips.some((c) => !c.video.paused);

function stop() {
  state.clips.forEach((c) => c.video.pause());
  voiceEl.pause();
  state.playingAll = false;
  cancelAnimationFrame(raf);
  $("play").textContent = "▶";
  draw();
}

$("play").onclick = () => (playing() ? stop() : play(false));
$("play-all").onclick = () => {
  if (!state.clips.length) return;
  stop();
  if (split()) {
    seekSplit(0);
    return play(true);
  }
  state.sel = 0;
  sel().video.currentTime = sel().start;
  render();
  play(true);
};
window.addEventListener("keydown", (e) => {
  if (["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName)) return;
  if (e.code === "Space" && e.target.tagName !== "BUTTON") {
    e.preventDefault();
    $("play").click();
  } else if (e.code === "KeyS" && !e.ctrlKey && !e.metaKey) splitHere();
});

// ---------- Export ----------
let abort = null;
let outUrl = null;
let outBlob = null;
$("export").onclick = async () => {
  if (abort) {
    abort.abort();
    return;
  }
  if (!state.clips.length) return alertMsg("Thêm ít nhất một video trước đã.");
  if (!canExport()) return alertMsg("Trình duyệt này chưa xuất được video. Hãy dùng Chrome hoặc Edge bản mới.");
  stop();
  state.cropMode = false;
  render();
  const { W, H } = outSize(Number($("quality").value));
  abort = new AbortController();
  $("export").textContent = "Huỷ xuất";
  $("progress").hidden = false;
  $("result").hidden = true;
  const progress = (p) => {
    $("bar").style.width = `${(p * 100).toFixed(1)}%`;
    $("pct").textContent = `${Math.floor(p * 100)}%`;
  };
  progress(0);
  try {
    const blob = await exportVideo({ clips: state.clips.map(withShownCrop), layout: state.layout, voice: state.voice && { buffer: state.voice.buffer, volume: state.voice.volume } }, { W, H, cool: coolNow() }, progress, abort.signal);
    if (outUrl) URL.revokeObjectURL(outUrl);
    outUrl = URL.createObjectURL(blob);
    outBlob = blob;
    showSend();
    $("out").src = outUrl;
    $("download").href = outUrl;
    $("download").download = `quickedit-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.mp4`;
    $("result").hidden = false;
    $("progress").hidden = true;
  } catch (e) {
    $("progress").hidden = true;
    if (e.name !== "AbortError") {
      console.error(e);
      alertMsg(`Xuất không được: ${e.message || e}`);
    }
  } finally {
    abort = null;
    $("export").textContent = "Xuất MP4";
  }
};

// ---------- Voice-over ----------
// state.voice: { file, url, buffer (decoded, for the export), name, volume 0..2 }; voiceEl plays it in the preview.
const voiceEl = new Audio();
voiceEl.preload = "auto";

async function setVoice(file) {
  let buffer;
  try {
    buffer = await new OfflineAudioContext(2, 1, 48000).decodeAudioData(await file.arrayBuffer());
  } catch {
    return alertMsg(`Không đọc được "${file.name}". Thử file mp3.`);
  }
  stop();
  if (state.voice) URL.revokeObjectURL(state.voice.url);
  const url = URL.createObjectURL(file);
  voiceEl.src = url;
  state.voice = { file, url, buffer, name: file.name, volume: state.voice?.volume ?? 1 };
  renderVoice();
}

function renderVoice() {
  const v = state.voice;
  $("voice-on").hidden = !v;
  $("voice-hint").hidden = Boolean(v);
  if (!v) return;
  $("voice-name").textContent = v.name;
  $("voice-dur").textContent = fmtTime(v.buffer.duration);
  $("voice-vol").value = Math.round(v.volume * 100);
  $("voice-v").textContent = `${Math.round(v.volume * 100)}%`;
  voiceEl.volume = Math.min(1, v.volume); // the preview cannot go louder; the export does
}

$("voice-file").addEventListener("change", (e) => {
  if (e.target.files[0]) setVoice(e.target.files[0]);
  e.target.value = "";
});
$("voice-vol").addEventListener("input", (e) => {
  state.voice.volume = Number(e.target.value) / 100;
  renderVoice();
});
$("voice-del").onclick = () => {
  stop();
  URL.revokeObjectURL(state.voice.url);
  voiceEl.removeAttribute("src");
  state.voice = null;
  renderVoice();
};
$("mute-all").onclick = () => {
  state.clips.forEach((c) => (c.muted = true));
  render();
};

// Where the playhead is in the finished video.
function videoTime() {
  if (split()) return state.T;
  const c = sel();
  if (!c) return 0;
  let t = 0;
  for (const x of state.clips) {
    if (x === c) break;
    t += x.end - x.start;
  }
  return t + clamp(c.video.currentTime - c.start, 0, c.end - c.start);
}

// Keeps the voice-over playing in step with the pictures (put back when it drifts more than a quarter second).
function syncVoice(force) {
  if (!state.voice) return;
  const t = videoTime();
  if (t >= state.voice.buffer.duration) return voiceEl.pause();
  if (force || Math.abs(voiceEl.currentTime - t) > 0.25) voiceEl.currentTime = t;
  if (voiceEl.paused) voiceEl.play().catch(() => {});
}

// ---------- Plan from QuickPrompt ----------
let plan = null; // { where: { site, token }, info } once opened

function bar(prefix, p) {
  $(`${prefix}-bar`).style.width = `${(p * 100).toFixed(1)}%`;
  $(`${prefix}-pct`).textContent = `${Math.floor(p * 100)}%`;
}

const dayText = (d) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(d || "");
  return m ? `${m[3]}/${m[2]}/${m[1]}` : "";
};

async function openPlan(where) {
  plan = { where, info: null };
  $("plan-card").hidden = false;
  $("plan-name").textContent = new URL(where.site).host;
  $("plan-status").textContent = "Đang tải 2 video và lời đọc của kế hoạch…";
  $("plan-retry").hidden = true;
  $("plan-page").hidden = true;
  $("plan-progress").hidden = false;
  bar("plan", 0);
  try {
    const { plan: info, clips, voice } = await fetchPlan(where, (p) => bar("plan", p));
    plan.info = info;
    $("plan-name").textContent = [info.product + (info.sku ? ` (${info.sku})` : ""), dayText(info.day)].filter(Boolean).join(" · ");
    $("plan-page").href = planPage(where, info.id);
    $("plan-page").hidden = false;
    const before = state.clips.length;
    await addFiles(clips);
    if (voice) {
      await setVoice(voice);
      state.clips.slice(before).forEach((c) => (c.muted = true)); // like the desktop template: only the voice-over
      render();
    }
    $("plan-status").textContent = voice
      ? "Đã có 2 video và lời đọc (tiếng gốc của 2 video đã tắt). Dựng xong bấm “Xuất MP4” rồi “Gửi lên kế hoạch”."
      : info.voiceText
        ? "Đã có 2 video. Kế hoạch chỉ có lời đọc dạng chữ, bản web chưa đọc thành giọng: chọn file mp3 lời đọc ở thẻ “Lời đọc” nếu cần."
        : "Đã có 2 video. Dựng xong bấm “Xuất MP4” rồi “Gửi lên kế hoạch”.";
    showSend();
  } catch (e) {
    $("plan-status").textContent = e.message;
    $("plan-retry").hidden = false;
  } finally {
    $("plan-progress").hidden = true;
  }
}

function showSend() {
  $("send-box").hidden = !(plan?.info && outBlob);
  $("send").disabled = false;
  $("send").textContent = "⬆ Gửi lên kế hoạch";
  $("send-status").textContent = plan?.info ? `Video này vào mục “Video thành phẩm” của kế hoạch ${plan.info.product}, thay bản cũ nếu có.` : "";
}

$("send").onclick = async () => {
  if (!plan?.info || !outBlob) return;
  $("send").disabled = true;
  $("send").textContent = "Đang gửi…";
  $("send-progress").hidden = false;
  bar("send", 0);
  try {
    await sendFinal(plan.where, outBlob, (p) => bar("send", p));
    $("send").textContent = "✓ Đã gửi (bấm để gửi lại)";
    $("send-status").textContent = "Đã gửi vào “Video thành phẩm” của kế hoạch.";
  } catch (e) {
    $("send").textContent = "⬆ Gửi lại";
    $("send-status").textContent = e.message;
  } finally {
    $("send").disabled = false;
    $("send-progress").hidden = true;
  }
};
$("plan-retry").onclick = () => plan && openPlan(plan.where);
$("plan-forget").onclick = () => {
  forgetHandoff();
  plan = null;
  $("plan-card").hidden = true;
  showSend();
};

function alertMsg(text) {
  const n = $("unsupported");
  n.textContent = text;
  n.hidden = false;
  clearTimeout(alertMsg.t);
  alertMsg.t = setTimeout(() => {
    if (canExport()) n.hidden = true;
  }, 6000);
}

syncCool();
renderVoice();
render();
const handoff = takeHandoff();
if (handoff) openPlan(handoff);
