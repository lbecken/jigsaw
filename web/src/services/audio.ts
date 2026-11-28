// Sound effects, synthesised at startup with Web Audio (no audio assets, no licensing issues).
//
// The click is modelled on two pieces of pressed board snapping together: a very short
// broadband transient, two quickly damped "body" resonances and a soft low thump, ~45 ms in
// total. A few slightly detuned variants avoid machine-gun repetition. Buffers are prepared
// ahead of time so playback starts immediately. On iOS the audio session is set to "ambient"
// where supported, so music or podcasts keep playing and the silent switch is respected.

import { Settings, Tuning } from './settings';

export type SoundKind = 'connect' | 'lock' | 'complete';

let ctx: AudioContext | null = null;
let master: GainNode | null = null;
const buffers: Partial<Record<SoundKind, AudioBuffer[]>> = {};
let lastPlay = 0;

function makeClick(context: AudioContext, opts: { body: number; thump: number; decay: number; seed: number }): AudioBuffer {
  const rate = context.sampleRate;
  const length = Math.floor(rate * 0.06);
  const buffer = context.createBuffer(1, length, rate);
  const data = buffer.getChannelData(0);
  let s = opts.seed;
  const noise = () => { s = (s * 1664525 + 1013904223) >>> 0; return (s / 4294967296) * 2 - 1; };
  let previous = 0;
  for (let i = 0; i < length; i++) {
    const t = i / rate;
    const attack = Math.min(1, t / 0.0004);
    // High-passed noise transient (first difference) — the crisp "tick".
    const n = noise();
    const tick = (n - previous) * 0.5 * Math.exp(-t / 0.0011);
    previous = n;
    const body =
      0.55 * Math.sin(2 * Math.PI * opts.body * t) * Math.exp(-t / (0.0052 * opts.decay)) +
      0.28 * Math.sin(2 * Math.PI * opts.body * 1.63 * t + 0.6) * Math.exp(-t / (0.0036 * opts.decay));
    const thump = 0.42 * Math.sin(2 * Math.PI * opts.thump * t) * Math.exp(-t / (0.011 * opts.decay)) * Math.min(1, t / 0.0012);
    data[i] = (tick * 0.9 + body * attack + thump) * 0.8;
  }
  normalise(data, 0.85);
  return buffer;
}

function makeChime(context: AudioContext): AudioBuffer {
  // A soft, unhurried two-tone bloom for completing a puzzle — calm, not a jingle.
  const rate = context.sampleRate;
  const length = Math.floor(rate * 2.2);
  const buffer = context.createBuffer(1, length, rate);
  const data = buffer.getChannelData(0);
  const tones = [{ f: 659.25, delay: 0, a: 0.5 }, { f: 987.77, delay: 0.16, a: 0.36 }, { f: 1318.5, delay: 0.32, a: 0.16 }];
  for (let i = 0; i < length; i++) {
    const t = i / rate;
    let v = 0;
    for (const tone of tones) {
      const u = t - tone.delay;
      if (u < 0) continue;
      const env = Math.min(1, u / 0.05) * Math.exp(-u / 0.75);
      v += tone.a * env * (Math.sin(2 * Math.PI * tone.f * u) + 0.12 * Math.sin(4 * Math.PI * tone.f * u));
    }
    data[i] = v;
  }
  normalise(data, 0.4);
  return buffer;
}

function normalise(data: Float32Array, peak: number) {
  let max = 0;
  for (let i = 0; i < data.length; i++) max = Math.max(max, Math.abs(data[i]));
  if (max > 0) for (let i = 0; i < data.length; i++) data[i] *= peak / max;
}

function ensureContext(): AudioContext | null {
  if (ctx) return ctx;
  const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctor) return null;
  try {
    const session = (navigator as unknown as { audioSession?: { type: string } }).audioSession;
    if (session) session.type = 'ambient';
  } catch { /* not supported */ }
  ctx = new Ctor({ latencyHint: 'interactive' });
  master = ctx.createGain();
  master.connect(ctx.destination);
  buffers.connect = [0, 1, 2].map((i) => makeClick(ctx!, { body: 2050 * (1 + (i - 1) * 0.035), thump: 185, decay: 1, seed: 11 + i }));
  buffers.lock = [0, 1, 2].map((i) => makeClick(ctx!, { body: 1650 * (1 + (i - 1) * 0.03), thump: 150, decay: 1.25, seed: 41 + i }));
  buffers.complete = [makeChime(ctx)];
  return ctx;
}

export const Audio = {
  /** Browsers only allow audio after a user gesture: prepare the context on the first touch. */
  installUnlock(): void {
    const unlock = () => {
      const c = ensureContext();
      if (c && c.state !== 'running') void c.resume();
      if (c && c.state === 'running') {
        window.removeEventListener('pointerdown', unlock, true);
        window.removeEventListener('touchend', unlock, true);
      }
    };
    window.addEventListener('pointerdown', unlock, true);
    window.addEventListener('touchend', unlock, true);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && ctx && ctx.state !== 'running') void ctx.resume();
    });
  },

  /** Plays a sound. Several snaps in one drop should call this once. */
  play(kind: SoundKind): void {
    if (!Settings.get().sound) return;
    const c = ensureContext();
    if (!c || !master) return;
    if (c.state !== 'running') void c.resume();
    const now = performance.now();
    if (kind !== 'complete' && now - lastPlay < 35) return; // never stack clicks
    lastPlay = now;
    const variants = buffers[kind];
    if (!variants?.length) return;
    const source = c.createBufferSource();
    source.buffer = variants[Math.floor(Math.random() * variants.length)];
    const gain = c.createGain();
    gain.gain.value = Tuning.get().soundVolume * (kind === 'complete' ? 0.8 : 1);
    source.connect(gain).connect(master);
    source.start();
  },
};
