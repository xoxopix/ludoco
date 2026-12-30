/**
 * LUDOCO — Procedural Web Audio SFX Engine
 * Tactile foley matched to GSAP dice bounces, sticker slaps, hops, and impacts.
 */

export class SoundFX {
  constructor() {
    this.enabled = true;
    this.ctx = null;
    this._noiseBuf = null;
  }

  _ensureContext() {
    if (!this.enabled || document.hidden) return null;
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      this.ctx = new AudioCtx();
    }
    if (this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  /**
   * Immediately cut any scheduled or in-flight audio (e.g., on exiting match).
   */
  stopAll() {
    if (!this.ctx) return;
    try {
      const oldCtx = this.ctx;
      this.ctx = null;
      this._noiseBuf = null;
      oldCtx.close().catch(() => {});
    } catch (_) {
      // Ignore if AudioContext already closed
    }
  }

  toggle() {
    this.enabled = !this.enabled;
    if (this.enabled) this.uiClick();
    return this.enabled;
  }

  uiClick() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(520, now);
    osc.frequency.exponentialRampToValueAtTime(240, now + 0.045);
    gain.gain.setValueAtTime(0.09, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.05);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.055);
  }

  stickerPop() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(260, now);
    osc.frequency.exponentialRampToValueAtTime(640, now + 0.075);
    gain.gain.setValueAtTime(0.11, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.085);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.09);
  }

  whoosh() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(160, now);
    osc.frequency.exponentialRampToValueAtTime(420, now + 0.12);
    osc.frequency.exponentialRampToValueAtTime(120, now + 0.24);
    gain.gain.setValueAtTime(0.07, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.27);
  }

  diceBounce(strength = 1) {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(210 * strength + 80, now);
    osc.frequency.exponentialRampToValueAtTime(52, now + 0.09);
    gain.gain.setValueAtTime(0.18 * strength, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.1);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.11);
  }

  sixChime() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    [523.25, 659.25, 783.99, 1046.5].forEach((freq, idx) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      const t = now + idx * 0.04;
      o.type = 'triangle';
      o.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(0.09, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.22);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + 0.24);
    });
  }

  hop(stepIndex = 0) {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    const base = 310 + Math.min(stepIndex, 6) * 42;
    osc.type = 'sine';
    osc.frequency.setValueAtTime(base, now);
    osc.frequency.exponentialRampToValueAtTime(base * 1.4, now + 0.06);
    gain.gain.setValueAtTime(0.09, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.075);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.08);
  }

  capture() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(220, now);
    osc.frequency.exponentialRampToValueAtTime(36, now + 0.28);
    gain.gain.setValueAtTime(0.22, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.3);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.32);

    const zing = ctx.createOscillator();
    const zg = ctx.createGain();
    zing.type = 'triangle';
    zing.frequency.setValueAtTime(920, now + 0.03);
    zing.frequency.exponentialRampToValueAtTime(260, now + 0.2);
    zg.gain.setValueAtTime(0.09, now + 0.03);
    zg.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    zing.connect(zg).connect(ctx.destination);
    zing.start(now + 0.03);
    zing.stop(now + 0.24);
  }

  safe() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    [587.33, 880].forEach((freq, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      const t = now + i * 0.06;
      o.type = 'sine';
      o.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(0.09, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.16);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + 0.17);
    });
  }

  powerUp() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    [440, 659.25, 987.77].forEach((freq, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      const t = now + i * 0.045;
      o.type = 'triangle';
      o.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(0.095, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.18);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + 0.19);
    });
  }

  victory() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((freq, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      const t = now + i * 0.075;
      o.type = 'triangle';
      o.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(0.12, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.42);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + 0.44);
    });
  }

  /* ========================================================================
     Bespoke Procedural Foley for Online Player Interactions (Zero MP3 Assets)
     ======================================================================== */

  _getNoiseBuffer(ctx) {
    if (this._noiseBuf && this._noiseBuf.sampleRate === ctx.sampleRate) {
      return this._noiseBuf;
    }
    const len = Math.floor(ctx.sampleRate * 0.7);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    this._noiseBuf = buf;
    return buf;
  }

  _playNoiseBurst(ctx, { startOffset = 0, duration = 0.14, filterType = 'bandpass', freqStart = 1400, freqEnd = null, q = 1.2, gainPeak = 0.3, attack = 0.004 }) {
    const now = ctx.currentTime + startOffset;
    const src = ctx.createBufferSource();
    src.buffer = this._getNoiseBuffer(ctx);
    const filter = ctx.createBiquadFilter();
    filter.type = filterType;
    filter.Q.setValueAtTime(q, now);
    filter.frequency.setValueAtTime(freqStart, now);
    if (freqEnd !== null) {
      filter.frequency.exponentialRampToValueAtTime(Math.max(40, freqEnd), now + duration);
    }
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(gainPeak, now + attack);
    g.gain.exponentialRampToValueAtTime(0.001, now + duration);
    src.connect(filter).connect(g).connect(ctx.destination);
    src.start(now);
    src.stop(now + duration + 0.02);
  }

  // Sandalia: sharp rubbery "¡CHANCLETAZO!" snap + smack
  interactChancla() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    this._playNoiseBurst(ctx, { duration: 0.11, filterType: 'bandpass', freqStart: 1900, freqEnd: 520, q: 1.0, gainPeak: 0.42 });
    const osc = ctx.createOscillator();
    const g = ctx.createGain();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(340, now);
    osc.frequency.exponentialRampToValueAtTime(78, now + 0.085);
    g.gain.setValueAtTime(0.28, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
    osc.connect(g).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.11);
  }

  // Tomate: juicy wet "¡SPLAT!" squish + watery drips
  interactTomato() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    this._playNoiseBurst(ctx, { duration: 0.24, filterType: 'lowpass', freqStart: 2200, freqEnd: 240, q: 2.4, gainPeak: 0.44, attack: 0.008 });
    this._playNoiseBurst(ctx, { startOffset: 0.045, duration: 0.16, filterType: 'bandpass', freqStart: 780, freqEnd: 220, q: 3.0, gainPeak: 0.28, attack: 0.01 });
    const sq = ctx.createOscillator();
    const g = ctx.createGain();
    sq.type = 'sawtooth';
    sq.frequency.setValueAtTime(420, now);
    sq.frequency.exponentialRampToValueAtTime(70, now + 0.14);
    g.gain.setValueAtTime(0.18, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    sq.connect(g).connect(ctx.destination);
    sq.start(now);
    sq.stop(now + 0.18);
  }

  // Huevo: crispy double eggshell "¡CRACK!" + soft wet yolk splat
  interactEgg() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    // Crisp shell crack #1 and #2
    this._playNoiseBurst(ctx, { startOffset: 0, duration: 0.055, filterType: 'highpass', freqStart: 2600, q: 1.5, gainPeak: 0.44, attack: 0.002 });
    this._playNoiseBurst(ctx, { startOffset: 0.042, duration: 0.06, filterType: 'bandpass', freqStart: 3800, freqEnd: 1600, q: 2.0, gainPeak: 0.36, attack: 0.002 });
    // Soft wet yolk plop right after crack
    this._playNoiseBurst(ctx, { startOffset: 0.065, duration: 0.17, filterType: 'lowpass', freqStart: 1300, freqEnd: 220, q: 2.2, gainPeak: 0.3, attack: 0.01 });
    const plop = ctx.createOscillator();
    const g = ctx.createGain();
    plop.type = 'sine';
    plop.frequency.setValueAtTime(280, now + 0.06);
    plop.frequency.exponentialRampToValueAtTime(95, now + 0.18);
    g.gain.setValueAtTime(0.2, now + 0.06);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.2);
    plop.connect(g).connect(ctx.destination);
    plop.start(now + 0.06);
    plop.stop(now + 0.21);
  }

  // Escoba: rhythmic bristle "shhhk" sweep
  interactBroom() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    this._playNoiseBurst(ctx, { duration: 0.19, filterType: 'bandpass', freqStart: 1100, freqEnd: 2400, q: 1.4, gainPeak: 0.32, attack: 0.025 });
  }

  // Té: pouring liquid splash + rising bubbles
  interactTea() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    this._playNoiseBurst(ctx, { duration: 0.34, filterType: 'bandpass', freqStart: 950, freqEnd: 1750, q: 1.8, gainPeak: 0.28, attack: 0.03 });
    [340, 480, 620, 760].forEach((f, idx) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      const t = now + idx * 0.065;
      o.type = 'sine';
      o.frequency.setValueAtTime(f, t);
      o.frequency.exponentialRampToValueAtTime(f * 1.45, t + 0.05);
      g.gain.setValueAtTime(0.14, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.065);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + 0.075);
    });
  }

  // Flores: sparkling harp chime
  interactFlowers() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    [523.25, 659.25, 783.99, 987.77, 1046.5].forEach((freq, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      const t = now + i * 0.045;
      o.type = 'sine';
      o.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(0.14, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.26);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + 0.28);
    });
  }

  // Puño: heavy bass "¡POW!" impact
  interactPunch() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    this._playNoiseBurst(ctx, { duration: 0.12, filterType: 'lowpass', freqStart: 1200, freqEnd: 180, q: 1.0, gainPeak: 0.42 });
    const sub = ctx.createOscillator();
    const g = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(175, now);
    sub.frequency.exponentialRampToValueAtTime(36, now + 0.2);
    g.gain.setValueAtTime(0.36, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.22);
    sub.connect(g).connect(ctx.destination);
    sub.start(now);
    sub.stop(now + 0.24);
  }

  // Nalgada: crisp echoing "¡PLAF!" hand slap
  interactSlap() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    this._playNoiseBurst(ctx, { duration: 0.13, filterType: 'bandpass', freqStart: 2200, freqEnd: 880, q: 1.1, gainPeak: 0.48, attack: 0.002 });
    this._playNoiseBurst(ctx, { startOffset: 0.025, duration: 0.09, filterType: 'bandpass', freqStart: 1200, freqEnd: 420, q: 1.6, gainPeak: 0.26, attack: 0.004 });
  }

  // Silencio: clear soft "¡SHHHH!"
  interactShush() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    this._playNoiseBurst(ctx, { duration: 0.46, filterType: 'bandpass', freqStart: 3400, freqEnd: 2900, q: 2.2, gainPeak: 0.34, attack: 0.05 });
  }

  // Amor: warm double heartbeat + rising love chime
  interactHeart() {
    const ctx = this._ensureContext();
    if (!ctx) return;
    const now = ctx.currentTime;
    [0, 0.13].forEach((off, idx) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      const t = now + off;
      o.type = 'sine';
      o.frequency.setValueAtTime(idx === 0 ? 115 : 138, t);
      o.frequency.exponentialRampToValueAtTime(52, t + 0.09);
      g.gain.setValueAtTime(0.24, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.11);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + 0.12);
    });
    [659.25, 880, 1108.73].forEach((freq, i) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      const t = now + 0.14 + i * 0.055;
      o.type = 'triangle';
      o.frequency.setValueAtTime(freq, t);
      g.gain.setValueAtTime(0.14, t);
      g.gain.exponentialRampToValueAtTime(0.001, t + 0.28);
      o.connect(g).connect(ctx.destination);
      o.start(t);
      o.stop(t + 0.3);
    });
  }
}
