// The look of a frame, shared by the preview and the export so both show the same picture.

// A clip's frame transform: scale in % of a slot-covering size, x and y in % of the slot's width and height.
export const NEUTRAL_TF = { scale: 100, x: 0, y: 0 };

// A clip's crop: the part of its picture that is kept, as fractions of the picture's width and height.
export const FULL_CROP = { x: 0, y: 0, w: 1, h: 1 };

// The AI tool's logo ("Dola AI", bottom right) sits in the bottom 4.07 % of its videos (about 41 of 1280 px), so
// the part above this line is kept: the desktop app's "M2" template crop.
export const LOGO_CUT = 0.9593;

// crop with everything below line cut (a fraction of the picture's height) taken off; at least 5 % stays.
export function cropAbove(crop, cut) {
  const bottom = Math.min(crop.y + crop.h, cut);
  const y = Math.min(crop.y, bottom - 0.05);
  return { x: crop.x, y, w: crop.w, h: bottom - y };
}

// The transform at source second t. Between keyframes the size changes by an even ratio and the place evenly, both
// eased in and out; before the first keyframe and after the last the picture holds still.
export function tfAt(clip, t) {
  const k = clip.kf;
  const pick = ({ scale, x, y }) => ({ scale, x, y });
  if (!k.length) return pick(clip.tf);
  if (t <= k[0].t) return pick(k[0]);
  const last = k[k.length - 1];
  if (t >= last.t) return pick(last);
  let i = 0;
  while (k[i + 1].t < t) i++;
  const a = k[i];
  const b = k[i + 1];
  const p = (t - a.t) / (b.t - a.t);
  const q = p * p * (3 - 2 * p);
  return { scale: a.scale * (b.scale / a.scale) ** q, x: a.x + (b.x - a.x) * q, y: a.y + (b.y - a.y) * q };
}

// The slots of a W×H frame for a layout: "seq" one slot (clips one after another), "tb" two stacked (top, bottom),
// "lr" two side by side (left, right).
export function slots(layout, W, H) {
  if (layout === "tb") {
    const h = Math.round(H / 2);
    return [{ x: 0, y: 0, w: W, h }, { x: 0, y: h, w: W, h: H - h }];
  }
  if (layout === "lr") {
    const w = Math.round(W / 2);
    return [{ x: 0, y: 0, w, h: H }, { x: w, y: 0, w: W - w, h: H }];
  }
  return [{ x: 0, y: 0, w: W, h: H }];
}

// The cool look at strength 0..1 as one RGB matrix with offsets: the desktop app's "Lạnh" look (temperature -40,
// contrast +10; colorGrade in src/lib.js): blue up and red down by 6 %, then contrast around mid-grey.
export function coolMatrix(amount) {
  const t = -0.4 * amount;
  const c = 2 ** (0.1 * amount);
  const gain = [1 + 0.15 * t, 1, 1 - 0.15 * t];
  const off = 0.5 - 0.5 * c;
  return { gain: gain.map((g) => g * c), off };
}

export function setCoolFilter(amount) {
  const { gain, off } = coolMatrix(amount);
  const v = [gain[0], 0, 0, 0, off, 0, gain[1], 0, 0, off, 0, 0, gain[2], 0, off, 0, 0, 0, 1, 0];
  document.getElementById("cool-matrix").setAttribute("values", v.map((n) => n.toFixed(5)).join(" "));
}

let filterWorks = null;
const canFilter = (ctx) => {
  if (filterWorks === null) {
    ctx.filter = "url(#cool)";
    filterWorks = ctx.filter === "url(#cool)";
    ctx.filter = "none";
  }
  return filterWorks;
};

// Draws the cropped part of picture img (iw×ih) covering slot rect at scale 100, moved and sized by tf, clipped to
// the slot.
function drawPicture(ctx, rect, img, iw, ih, tf, crop) {
  const cr = crop || FULL_CROP;
  const sw = cr.w * iw;
  const sh = cr.h * ih;
  const s = (Math.max(rect.w / sw, rect.h / sh) * tf.scale) / 100;
  const dw = sw * s;
  const dh = sh * s;
  const cx = rect.x + rect.w / 2 + (tf.x / 100) * rect.w;
  const cy = rect.y + rect.h / 2 + (tf.y / 100) * rect.h;
  ctx.save();
  ctx.beginPath();
  ctx.rect(rect.x, rect.y, rect.w, rect.h);
  ctx.clip();
  ctx.drawImage(img, cr.x * iw, cr.y * ih, sw, sh, cx - dw / 2, cy - dh / 2, dw, dh);
  ctx.restore();
}

// Draws one W×H frame from layers ({ rect, img, iw, ih, tf, crop }; img null leaves the slot black), with the cool
// look at strength cool (0 for none; setCoolFilter must have been called with the same strength).
export function drawFrame(ctx, W, H, layers, cool) {
  ctx.fillStyle = "#000";
  ctx.fillRect(0, 0, W, H);
  const filtered = cool > 0 && canFilter(ctx);
  if (filtered) ctx.filter = "url(#cool)";
  for (const l of layers) if (l.img) drawPicture(ctx, l.rect, l.img, l.iw, l.ih, l.tf, l.crop);
  if (filtered) ctx.filter = "none";
  else if (cool > 0) coolPixels(ctx, W, H, cool);
}

// For browsers without canvas filters: the same maths on the pixels.
function coolPixels(ctx, W, H, amount) {
  const { gain, off } = coolMatrix(amount);
  const o = off * 255;
  const img = ctx.getImageData(0, 0, W, H);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    d[i] = d[i] * gain[0] + o;
    d[i + 1] = d[i + 1] * gain[1] + o;
    d[i + 2] = d[i + 2] * gain[2] + o;
  }
  ctx.putImageData(img, 0, 0);
}

// The output frame size for a ratio ("9:16", "16:9", "1:1", "4:5" or "src" for the first clip's own cropped shape) at
// a quality (1080, 720 or the preview's 540: the shorter side), even numbers for the encoder.
export function frameSize(ratio, quality, first) {
  let rw;
  let rh;
  if (ratio === "src" && first) [rw, rh] = [first.w * first.crop.w, first.h * first.crop.h];
  else [rw, rh] = (ratio === "src" ? "9:16" : ratio).split(":").map(Number);
  const short = quality;
  const even = (n) => Math.max(2, Math.round(n / 2) * 2);
  return rw <= rh ? { W: even(short), H: even((short * rh) / rw) } : { W: even((short * rw) / rh), H: even(short) };
}

export const fmtTime = (s) => {
  s = Math.max(0, s);
  const m = Math.floor(s / 60);
  return `${m}:${(s - m * 60).toFixed(1).padStart(4, "0")}`;
};
