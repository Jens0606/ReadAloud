// Background sound while reading or listening: alpha waves (a steady 10 beats a
// second, made fresh by the app) and built-in classical pieces. Everything is
// generated on the tablet, so it works with no internet. Each part has its own
// volume, separate from the reading voice.
import { onSettings, settings } from '../settings';
import { renderScore, TAIL } from './render';
import { scoreById, scores } from './scores';

export type AlphaStyle = 'binaural' | 'pulse';

/** Slider position (0–1) to loudness: slow at the bottom so the quiet end is usable. */
export const alphaLevel = (v: number) => Math.pow(Math.max(0, Math.min(1, v)), 2) * 0.35;
export const pianoLevel = (v: number) => Math.pow(Math.max(0, Math.min(1, v)), 2) * 1.1;

export interface AlphaGraph {
  out: AudioNode;
  stop(): void;
}

/**
 * Alpha waves at 10 Hz. "binaural": a slightly different tone in each ear (the
 * brain makes the 10 Hz difference; needs headphones). "pulse": one tone that
 * swells and fades 10 times a second (works through speakers).
 */
export function buildAlpha(ctx: BaseAudioContext, style: AlphaStyle): AlphaGraph {
  const out = ctx.createGain();
  const oscs: OscillatorNode[] = [];
  const osc = (freq: number, to: AudioNode, amp: number) => {
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.value = amp;
    o.connect(g).connect(to);
    o.start();
    oscs.push(o);
    return o;
  };
  if (style === 'binaural') {
    const merge = ctx.createChannelMerger(2);
    merge.connect(out);
    const left = ctx.createGain();
    const right = ctx.createGain();
    left.connect(merge, 0, 0);
    right.connect(merge, 0, 1);
    osc(200, left, 0.5);
    osc(210, right, 0.5);
    osc(300, left, 0.12); // a soft fifth on top makes the tone warmer
    osc(315, right, 0.12);
  } else {
    const swell = ctx.createGain();
    swell.gain.value = 0.5;
    swell.connect(out);
    osc(200, swell, 0.6);
    osc(300, swell, 0.14);
    const lfo = ctx.createOscillator();
    lfo.frequency.value = 10;
    const depth = ctx.createGain();
    depth.gain.value = 0.5;
    lfo.connect(depth).connect(swell.gain);
    lfo.start();
    oscs.push(lfo);
  }
  return { out, stop: () => oscs.forEach((o) => { try { o.stop(); } catch { /* already stopped */ } }) };
}

interface Bus {
  gain: GainNode;
  sources: AudioBufferSourceNode[];
  /** when (in audio time) the next piece should start */
  next: number;
  piece: string;
  index: number;
}

class Ambient {
  playing = false;
  /** shown while the first piece is being made */
  preparing = false;
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private el: HTMLAudioElement | null = null;
  private alpha: { graph: AlphaGraph; gain: GainNode; style: AlphaStyle } | null = null;
  private bus: Bus | null = null;
  private buffers = new Map<string, Promise<AudioBuffer>>();
  private watcher: ReturnType<typeof setInterval> | null = null;
  private closing: ReturnType<typeof setTimeout> | null = null;
  private listeners = new Set<() => void>();
  private subscribed = false;

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    this.listeners.forEach((l) => l());
  }

  /** Starts the sound that is switched on in the settings. Must come from a tap. */
  async start(): Promise<void> {
    if (this.playing) return this.apply();
    const s = settings();
    if (!s.musicAlpha && !s.musicClassical) return;
    if (this.closing) { clearTimeout(this.closing); this.closing = null; this.dispose(); }
    const Ctx = window.AudioContext ?? (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    const ctx = new Ctx();
    this.ctx = ctx;
    const master = ctx.createGain();
    master.gain.value = 0;
    this.master = master;
    // Played through an <audio> element so it carries on in the background just
    // like the reading voice does (the screen can be off).
    let routed = false;
    try {
      const dest = ctx.createMediaStreamDestination();
      master.connect(dest);
      const el = document.createElement('audio');
      el.srcObject = dest.stream;
      el.setAttribute('data-ambient', '');
      el.style.display = 'none';
      document.body.append(el);
      await el.play();
      this.el = el;
      routed = true;
    } catch {
      this.el?.remove();
      this.el = null;
      try { master.disconnect(); } catch { /* not connected */ }
    }
    if (!routed) master.connect(ctx.destination);
    await ctx.resume().catch(() => {});
    this.playing = true;
    if (!this.subscribed) { this.subscribed = true; onSettings(() => this.apply()); }
    this.emit();
    master.gain.setTargetAtTime(1, ctx.currentTime, 0.6);
    this.watcher = setInterval(() => this.topUp(), 15_000);
    await this.apply();
  }

  /** Fades the sound out and stops. */
  stop() {
    if (!this.playing || !this.ctx || !this.master) return;
    this.playing = false;
    this.preparing = false;
    this.master.gain.setTargetAtTime(0, this.ctx.currentTime, 0.45);
    if (this.watcher) clearInterval(this.watcher);
    this.watcher = null;
    this.closing = setTimeout(() => { this.closing = null; this.dispose(); }, 2200);
    this.emit();
  }

  private dispose() {
    this.alpha?.graph.stop();
    this.alpha = null;
    this.bus?.sources.forEach((s) => { try { s.stop(); } catch { /* ended */ } });
    this.bus = null;
    this.el?.pause();
    this.el?.remove();
    this.el = null;
    this.ctx?.close().catch(() => {});
    this.ctx = null;
    this.master = null;
  }

  toggle() {
    if (this.playing) this.stop();
    else void this.start();
  }

  /** Brings the sound in line with the settings (switches, volumes, style, piece). */
  async apply(): Promise<void> {
    const ctx = this.ctx;
    if (!this.playing || !ctx || !this.master) return;
    const s = settings();
    const now = ctx.currentTime;
    // alpha waves
    if (s.musicAlpha) {
      if (this.alpha && this.alpha.style !== s.alphaStyle) { this.alpha.graph.stop(); this.alpha.gain.disconnect(); this.alpha = null; }
      if (!this.alpha) {
        const gain = ctx.createGain();
        gain.gain.value = 0;
        const graph = buildAlpha(ctx, s.alphaStyle);
        graph.out.connect(gain).connect(this.master);
        this.alpha = { graph, gain, style: s.alphaStyle };
      }
      this.alpha.gain.gain.setTargetAtTime(alphaLevel(s.alphaVolume), now, 0.15);
    } else if (this.alpha) {
      const old = this.alpha;
      this.alpha = null;
      old.gain.gain.setTargetAtTime(0, now, 0.25);
      setTimeout(() => { old.graph.stop(); try { old.gain.disconnect(); } catch { /* gone */ } }, 1500);
    }
    // classical pieces
    if (s.musicClassical) {
      if (this.bus && this.bus.piece !== s.classicalPiece) this.dropBus();
      if (!this.bus) {
        const gain = ctx.createGain();
        gain.gain.value = 0;
        gain.connect(this.master);
        this.bus = { gain, sources: [], next: ctx.currentTime + 0.3, piece: s.classicalPiece, index: 0 };
        await this.topUp();
      }
      this.bus?.gain.gain.setTargetAtTime(pianoLevel(s.classicalVolume), ctx.currentTime, 0.15);
    } else if (this.bus) this.dropBus();
  }

  private dropBus() {
    const bus = this.bus;
    this.bus = null;
    if (!bus || !this.ctx) return;
    bus.gain.gain.setTargetAtTime(0, this.ctx.currentTime, 0.4);
    setTimeout(() => { bus.sources.forEach((x) => { try { x.stop(); } catch { /* ended */ } }); try { bus.gain.disconnect(); } catch { /* gone */ } }, 2500);
  }

  private order(piece: string): string[] {
    return piece === 'all' || !scoreById(piece) ? scores().map((p) => p.id) : [piece];
  }

  private buffer(id: string): Promise<AudioBuffer> {
    let b = this.buffers.get(id);
    if (!b) {
      // only the pieces being played are kept in memory
      const keep = this.bus ? this.order(this.bus.piece) : [id];
      for (const k of this.buffers.keys()) if (!keep.includes(k)) this.buffers.delete(k);
      b = renderScore(scoreById(id)!);
      this.buffers.set(id, b);
      b.catch(() => this.buffers.delete(id));
    }
    return b;
  }

  /** Lines up the next pieces, about ten minutes ahead, back to back on the audio clock. */
  private async topUp(): Promise<void> {
    const bus = this.bus;
    const ctx = this.ctx;
    if (!bus || !ctx) return;
    const ids = this.order(bus.piece);
    let guard = 0;
    while (bus === this.bus && bus.next - ctx.currentTime < 600 && guard++ < 12) {
      const id = ids[bus.index % ids.length];
      if (bus.index === 0) { this.preparing = true; this.emit(); }
      let buf: AudioBuffer;
      try {
        buf = await this.buffer(id);
      } catch {
        this.preparing = false;
        this.emit();
        return;
      }
      if (bus !== this.bus || !this.ctx) return;
      if (this.preparing) { this.preparing = false; this.emit(); }
      const src = ctx.createBufferSource();
      src.buffer = buf;
      src.connect(bus.gain);
      const at = Math.max(bus.next, ctx.currentTime + 0.05);
      src.start(at);
      bus.sources.push(src);
      src.onended = () => { const i = bus.sources.indexOf(src); if (i >= 0) bus.sources.splice(i, 1); };
      bus.next = at + buf.duration - TAIL + 0.15;
      bus.index++;
    }
  }
}

export const ambient = new Ambient();
