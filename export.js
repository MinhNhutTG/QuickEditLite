// Builds the MP4 in the browser: each clip's kept part decoded with WebCodecs (mediabunny), drawn frame by frame
// with drawFrame, their sound mixed to 48 kHz stereo and encoded alongside. Clips play one after another ("seq"), or
// the first two at once, one in each half of the frame ("tb", "lr").
import {
  Input,
  Output,
  BlobSource,
  BufferTarget,
  Mp4OutputFormat,
  CanvasSink,
  CanvasSource,
  AudioBufferSink,
  AudioBufferSource,
  ALL_FORMATS,
  QUALITY_HIGH,
  getFirstEncodableVideoCodec,
  getFirstEncodableAudioCodec,
} from "mediabunny";
import { drawFrame, tfAt, slots } from "./edit.js";

const FPS = 30;
const SR = 48000;

export const canExport = () => typeof window.VideoEncoder === "function" && typeof window.VideoDecoder === "function";

// Frames a clip gives in the output; its sound is cut to the same length so the clips stay in step.
const framesOf = (c) => Math.max(1, Math.round((c.end - c.start) * FPS));

// Mixes the clip's sound from start to end into ctx from its second 0 (nothing when muted or without sound).
async function addClipAudio(ctx, input, clip) {
  if (clip.muted) return;
  const track = await input.getPrimaryAudioTrack();
  if (!track || !(await track.canDecode())) return;
  for await (const { buffer, timestamp } of new AudioBufferSink(track).buffers(clip.start, clip.end)) {
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(ctx.destination);
    const at = timestamp - clip.start;
    if (at >= 0) src.start(at);
    else src.start(0, -at);
  }
}

// Exports project { clips ({ file, start, end, tf, kf, crop, muted }), layout, voice } to an MP4 blob W×H with the
// cool look at strength cool (0..1). voice ({ buffer: AudioBuffer, volume }) is a voice-over from second 0 of the
// video, cut at its end. onProgress gets 0..1; signal.aborted stops it.
export async function exportVideo({ clips, layout, voice }, { W, H, cool }, onProgress, signal) {
  // Groups of clips shown together, one group after another.
  const rects = slots(layout, W, H);
  const groups = layout === "seq" ? clips.map((c) => [c]) : [clips.slice(0, 2)];
  const used = groups.flat();

  const output = new Output({ format: new Mp4OutputFormat({ fastStart: "in-memory" }), target: new BufferTarget() });
  const vcodec = await getFirstEncodableVideoCodec(output.format.getSupportedVideoCodecs(), { width: W, height: H });
  if (!vcodec) throw new Error("Trình duyệt này không mã hoá được video. Hãy dùng Chrome hoặc Edge bản mới.");

  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d", { alpha: false });
  const video = new CanvasSource(canvas, { codec: vcodec, bitrate: QUALITY_HIGH });
  output.addVideoTrack(video, { frameRate: FPS });

  const inputs = new Map(used.map((c) => [c, new Input({ source: new BlobSource(c.file), formats: ALL_FORMATS })]));
  const audible = await Promise.all(used.map(async (c) => !c.muted && Boolean(await inputs.get(c).getPrimaryAudioTrack())));
  let audio = null;
  if (audible.some(Boolean) || voice) {
    const acodec = await getFirstEncodableAudioCodec(output.format.getSupportedAudioCodecs(), { numberOfChannels: 2, sampleRate: SR });
    if (acodec) {
      audio = new AudioBufferSource({ codec: acodec, bitrate: QUALITY_HIGH });
      output.addAudioTrack(audio);
    }
  }
  await output.start();

  const groupFrames = (g) => Math.max(...g.map(framesOf));
  const total = groups.reduce((s, g) => s + groupFrames(g), 0);
  let done = 0;
  const iterators = [];
  try {
    for (const group of groups) {
      const n = groupFrames(group);
      // Each clip's pictures, read alongside the others'; a clip shorter than the group holds its last picture.
      const members = [];
      for (const clip of group) {
        const input = inputs.get(clip);
        const track = await input.getPrimaryVideoTrack();
        if (!track) throw new Error(`"${clip.name}" không có hình.`);
        if (!(await track.canDecode())) throw new Error(`Trình duyệt không đọc được hình của "${clip.name}". Thử đổi video sang MP4 (H.264).`);
        const first = await input.getFirstTimestamp([track]).catch(() => 0);
        const nc = framesOf(clip);
        const times = Array.from({ length: nc }, (_, i) => Math.max(first, clip.start + i / FPS));
        const it = new CanvasSink(track, { poolSize: 2 }).canvasesAtTimestamps(times)[Symbol.asyncIterator]();
        iterators.push(it);
        members.push({ clip, it, times, nc, last: null, rect: rects[group.indexOf(clip)] });
      }

      // The group's sound goes in a second at a time between its frames, so the file grows evenly.
      let sound = null;
      if (audio) {
        const actx = new OfflineAudioContext(2, Math.round((n / FPS) * SR), SR);
        for (const m of members) await addClipAudio(actx, inputs.get(m.clip), m.clip);
        const at = done / FPS; // where this group starts in the video
        if (voice && at < voice.buffer.duration) {
          const src = actx.createBufferSource();
          src.buffer = voice.buffer;
          const gain = actx.createGain();
          gain.gain.value = voice.volume;
          src.connect(gain).connect(actx.destination);
          src.start(0, at, n / FPS);
        }
        sound = await actx.startRendering();
      }
      let soundAt = 0;
      const addSound = async (upTo) => {
        const end = Math.min(sound.length, upTo);
        if (end <= soundAt) return;
        const part = new AudioBuffer({ length: end - soundAt, numberOfChannels: 2, sampleRate: SR });
        for (let ch = 0; ch < 2; ch++) part.copyToChannel(sound.getChannelData(ch).subarray(soundAt, end), ch);
        soundAt = end;
        await audio.add(part);
      };

      for (let f = 0; f < n; f++) {
        if (signal?.aborted) throw new DOMException("Đã huỷ", "AbortError");
        const layers = [];
        for (const m of members) {
          if (f < m.nc) {
            const r = await m.it.next();
            if (!r.done && r.value) m.last = r.value.canvas;
          }
          const t = m.times[Math.min(f, m.nc - 1)];
          layers.push({ rect: m.rect, img: m.last, iw: m.last?.width, ih: m.last?.height, tf: tfAt(m.clip, t), crop: m.clip.crop });
        }
        drawFrame(ctx, W, H, layers, cool);
        await video.add(done / FPS, 1 / FPS);
        done++;
        if (sound && (f + 1) % FPS === 0) await addSound(Math.round(((f + 1) / FPS) * SR));
        onProgress(done / total);
      }
      if (sound) await addSound(sound.length);
    }
    await output.finalize();
  } catch (e) {
    await output.cancel().catch(() => {});
    throw e;
  } finally {
    await Promise.all(iterators.map((it) => it.return?.().catch(() => {})));
    inputs.forEach((i) => i.dispose?.());
  }
  return new Blob([output.target.buffer], { type: "video/mp4" });
}

// count small pictures (canvases height px tall) spread evenly over the file, for the trim bar; [] if unreadable.
export async function thumbnails(file, count, height) {
  const input = new Input({ source: new BlobSource(file), formats: ALL_FORMATS });
  try {
    const track = await input.getPrimaryVideoTrack();
    if (!track || !(await track.canDecode())) return [];
    const first = await track.getFirstTimestamp();
    const dur = await track.computeDuration();
    const times = Array.from({ length: count }, (_, i) => first + ((i + 0.5) / count) * (dur - first));
    const out = [];
    for await (const wc of new CanvasSink(track, { height }).canvasesAtTimestamps(times)) out.push(wc?.canvas ?? out[out.length - 1] ?? null);
    return out.filter(Boolean);
  } catch {
    return [];
  } finally {
    input.dispose?.();
  }
}
