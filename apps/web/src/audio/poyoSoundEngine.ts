/**
 * Procedural Web Audio API Sound Engine for poyo.
 *
 * Distinct daylight Swiss / minimalist aesthetic:
 * - Warm wooden marimba + glass vibraphone ambient progressions in D Lydian
 *   (Dmaj9 -> F#m11 -> Gmaj9#11 -> Bm9) through a soft dotted-eighth stereo echo.
 * - Precision watch-crown mechanical detents and gentle marimba UI pings.
 * - Zero external audio assets; zero continuous static hiss or drone.
 */

const AMBIENT_STORAGE_KEY = 'poyo:ambient:enabled';
const SFX_STORAGE_KEY = 'poyo:sound:enabled';

// Airy daylight D Lydian / B minor 9 voicings (distinct from portfolio's C-major felt piano)
const LYDIAN_CHORDS: number[][] = [
  [146.83, 220.0, 277.18, 329.63, 415.3], // Dmaj9#11 (D3, A3, C#4, E4, G#4)
  [185.0, 246.94, 293.66, 369.99, 440.0], // F#m11    (F#3, B3, D4, F#4, A4)
  [196.0, 246.94, 293.66, 369.99, 493.88], // Gmaj9   (G3, B3, D4, F#4, B4)
  [123.47, 185.0, 220.0, 293.66, 369.99], // Bm9      (B2, F#3, A3, D4, F#4)
];

// Pentatonic crystalline marimba sparks (A4, B4, C#5, E5, F#5, A5)
const SPARK_NOTES = [440.0, 493.88, 554.37, 659.25, 739.99, 880.0];

type StateListener = (state: { ambient: boolean; sfx: boolean }) => void;

class PoyoSoundEngine {
  private ctx: AudioContext | null = null;
  private masterOut: DynamicsCompressorNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;

  private ambienceGain: GainNode | null = null;
  private ambienceInput: GainNode | null = null;
  private ambienceReady = false;

  private chordTimer: number | null = null;
  private sparkTimer: number | null = null;
  private chordIndex = 0;

  private ambientEnabled = false;
  private sfxEnabled = true;
  private lastDetentMs = 0;
  private lastHoverMs = 0;
  private lastNotificationSoundMs = 0;
  private listeners = new Set<StateListener>();

  constructor() {
    this.sfxEnabled = this.readBool(SFX_STORAGE_KEY, true);
    // Ambient starts off until toggled (or resumes automatically on first gesture if saved on)
    this.ambientEnabled = this.readBool(AMBIENT_STORAGE_KEY, false);
  }

  private readBool(key: string, fallback: boolean): boolean {
    if (typeof localStorage === 'undefined') return fallback;
    try {
      const val = localStorage.getItem(key);
      return val === null ? fallback : val === 'true';
    } catch {
      return fallback;
    }
  }

  private writeBool(key: string, value: boolean): void {
    try {
      localStorage.setItem(key, value ? 'true' : 'false');
    } catch {
      // Ignore storage errors
    }
  }

  private notify(): void {
    const snapshot = { ambient: this.ambientEnabled, sfx: this.sfxEnabled };
    this.listeners.forEach((fn) => fn(snapshot));
  }

  subscribe(listener: StateListener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  getState(): { ambient: boolean; sfx: boolean } {
    return { ambient: this.ambientEnabled, sfx: this.sfxEnabled };
  }

  private ensureGraph(): { ctx: AudioContext; out: AudioNode } | null {
    if (typeof window === 'undefined') return null;

    if (!this.ctx) {
      const Ctor =
        window.AudioContext ||
        (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!Ctor) return null;

      const ctx = new Ctor();
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.setValueAtTime(-14, ctx.currentTime);
      compressor.knee.setValueAtTime(16, ctx.currentTime);
      compressor.ratio.setValueAtTime(3.0, ctx.currentTime);
      compressor.attack.setValueAtTime(0.004, ctx.currentTime);
      compressor.release.setValueAtTime(0.2, ctx.currentTime);

      const masterGain = ctx.createGain();
      masterGain.gain.setValueAtTime(0.9, ctx.currentTime);

      compressor.connect(masterGain);
      masterGain.connect(ctx.destination);

      this.ctx = ctx;
      this.masterOut = compressor;
    }

    if (!this.noiseBuffer && this.ctx) {
      const len = Math.floor(this.ctx.sampleRate * 0.04);
      const buf = this.ctx.createBuffer(1, len, this.ctx.sampleRate);
      const ch = buf.getChannelData(0);
      for (let i = 0; i < len; i++) {
        ch[i] = Math.random() * 2 - 1;
      }
      this.noiseBuffer = buf;
    }

    if (!this.ctx || !this.masterOut) return null;
    return { ctx: this.ctx, out: this.masterOut };
  }

  private ensureAmbienceBus(): void {
    if (this.ambienceReady) return;
    const graph = this.ensureGraph();
    if (!graph) return;
    const { ctx, out } = graph;
    const now = ctx.currentTime;

    const ambienceGain = ctx.createGain();
    ambienceGain.gain.setValueAtTime(0.0001, now);
    ambienceGain.connect(out);

    const ambienceInput = ctx.createGain();
    ambienceInput.gain.setValueAtTime(1.0, now);
    ambienceInput.connect(ambienceGain);

    // Dotted-eighth stereo glass delay for airy daylight depth
    const delayL = ctx.createDelay(1.2);
    delayL.delayTime.setValueAtTime(0.42, now);
    const delayR = ctx.createDelay(1.2);
    delayR.delayTime.setValueAtTime(0.63, now);

    const toneFilter = ctx.createBiquadFilter();
    toneFilter.type = 'lowpass';
    toneFilter.frequency.setValueAtTime(1400, now);

    const fbL = ctx.createGain();
    fbL.gain.setValueAtTime(0.28, now);
    const fbR = ctx.createGain();
    fbR.gain.setValueAtTime(0.24, now);

    const wet = ctx.createGain();
    wet.gain.setValueAtTime(0.36, now);

    ambienceInput.connect(toneFilter);
    toneFilter.connect(delayL);
    toneFilter.connect(delayR);

    delayL.connect(fbL);
    fbL.connect(delayR);
    delayR.connect(fbR);
    fbR.connect(delayL);

    if (typeof ctx.createStereoPanner === 'function') {
      const panL = ctx.createStereoPanner();
      panL.pan.setValueAtTime(-0.5, now);
      const panR = ctx.createStereoPanner();
      panR.pan.setValueAtTime(0.5, now);
      delayL.connect(panL);
      delayR.connect(panR);
      panL.connect(wet);
      panR.connect(wet);
    } else {
      delayL.connect(wet);
      delayR.connect(wet);
    }

    wet.connect(ambienceGain);

    this.ambienceGain = ambienceGain;
    this.ambienceInput = ambienceInput;
    this.ambienceReady = true;
  }

  /**
   * Wooden marimba + glass vibraphone voice:
   * - Clean sine body + delicate 4x harmonic wooden-bar strike overtone that decays quickly
   * - Gentle bandpass warmth so it breathes softly behind an architectural UI
   */
  private playMarimbaGlassNote(
    freq: number,
    startOffset: number,
    peakGain: number,
    duration: number
  ): void {
    if (!this.ctx || !this.ambienceInput || this.ctx.state !== 'running') return;
    const ctx = this.ctx;
    const t0 = ctx.currentTime + startOffset;

    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1850, t0);
    filter.frequency.exponentialRampToValueAtTime(420, t0 + duration);
    filter.Q.setValueAtTime(0.7, t0);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, t0);
    env.gain.linearRampToValueAtTime(peakGain, t0 + 0.035);
    env.gain.exponentialRampToValueAtTime(0.0001, t0 + duration);

    filter.connect(env);
    env.connect(this.ambienceInput);

    // Pure sine fundamental
    const body = ctx.createOscillator();
    body.type = 'sine';
    body.frequency.setValueAtTime(freq, t0);

    // Subtle detuned glass shimmer (+3 cents)
    const shimmer = ctx.createOscillator();
    shimmer.type = 'sine';
    shimmer.frequency.setValueAtTime(freq * 1.0018, t0);
    const shimmerGain = ctx.createGain();
    shimmerGain.gain.setValueAtTime(0.28, t0);

    // Marimba 4th-harmonic bar mallet transient
    const mallet = ctx.createOscillator();
    mallet.type = 'sine';
    mallet.frequency.setValueAtTime(freq * 4, t0);
    const malletEnv = ctx.createGain();
    malletEnv.gain.setValueAtTime(0.0001, t0);
    malletEnv.gain.linearRampToValueAtTime(0.075, t0 + 0.008);
    malletEnv.gain.exponentialRampToValueAtTime(0.0001, t0 + 0.14);

    body.connect(filter);
    shimmer.connect(shimmerGain);
    shimmerGain.connect(filter);
    mallet.connect(malletEnv);
    malletEnv.connect(filter);

    body.start(t0);
    shimmer.start(t0);
    mallet.start(t0);
    body.stop(t0 + duration + 0.06);
    shimmer.stop(t0 + duration + 0.06);
    mallet.stop(t0 + 0.18);
  }

  private playNextLydianChord(): void {
    if (!this.ambientEnabled) return;
    const chord = LYDIAN_CHORDS[this.chordIndex % LYDIAN_CHORDS.length];
    this.chordIndex = (this.chordIndex + 1) % LYDIAN_CHORDS.length;

    chord.forEach((freq, i) => {
      const delay = i * 0.18;
      const gain = i === 0 ? 0.14 : 0.095;
      this.playMarimbaGlassNote(freq, delay, gain, 4.8);
    });
  }

  private startAmbientLoops(): void {
    if (typeof window === 'undefined') return;

    if (this.chordTimer === null) {
      this.chordTimer = window.setTimeout(() => {
        this.chordTimer = null;
        if (!this.ambientEnabled) return;
        this.playNextLydianChord();

        const scheduleNext = () => {
          if (!this.ambientEnabled) {
            this.chordTimer = null;
            return;
          }
          this.chordTimer = window.setTimeout(() => {
            this.chordTimer = null;
            if (!this.ambientEnabled) return;
            this.playNextLydianChord();
            scheduleNext();
          }, 5800);
        };
        scheduleNext();
      }, 280);
    }

    if (this.sparkTimer === null) {
      const scheduleSpark = () => {
        if (!this.ambientEnabled) {
          this.sparkTimer = null;
          return;
        }
        const waitMs = 2400 + Math.random() * 3200;
        this.sparkTimer = window.setTimeout(() => {
          this.sparkTimer = null;
          if (!this.ambientEnabled) return;
          const note = SPARK_NOTES[Math.floor(Math.random() * SPARK_NOTES.length)];
          this.playMarimbaGlassNote(note, 0, 0.065, 2.2);
          scheduleSpark();
        }, waitMs);
      };
      scheduleSpark();
    }
  }

  private stopAmbientLoops(): void {
    if (this.chordTimer !== null) {
      window.clearTimeout(this.chordTimer);
      this.chordTimer = null;
    }
    if (this.sparkTimer !== null) {
      window.clearTimeout(this.sparkTimer);
      this.sparkTimer = null;
    }
  }

  private syncAmbience(active: boolean): void {
    if (active) {
      this.ensureAmbienceBus();
      if (this.ctx && this.ambienceGain) {
        const now = this.ctx.currentTime;
        this.ambienceGain.gain.cancelScheduledValues(now);
        this.ambienceGain.gain.setTargetAtTime(0.3, now, 0.35);
      }
      this.startAmbientLoops();
    } else {
      this.stopAmbientLoops();
      if (this.ctx && this.ambienceGain) {
        const now = this.ctx.currentTime;
        this.ambienceGain.gain.cancelScheduledValues(now);
        this.ambienceGain.gain.setTargetAtTime(0.0001, now, 0.12);
      }
    }
  }

  /** Unlocks Web Audio on first user gesture (required by iOS Safari & Android Chrome) */
  unlockAudio(): void {
    const graph = this.ensureGraph();
    if (graph && graph.ctx.state === 'suspended') {
      void graph.ctx.resume().catch(() => undefined);
    }
  }

  async resumeIfNeeded(): Promise<void> {
    this.unlockAudio();
    if (!this.ambientEnabled) return;
    const graph = this.ensureGraph();
    if (!graph) return;
    if (graph.ctx.state === 'suspended') {
      try {
        await graph.ctx.resume();
      } catch {
        return;
      }
    }
    this.syncAmbience(true);
  }

  setAmbientEnabled(enabled: boolean): void {
    this.ambientEnabled = enabled;
    this.writeBool(AMBIENT_STORAGE_KEY, enabled);

    if (enabled) {
      const graph = this.ensureGraph();
      if (graph && graph.ctx.state === 'suspended') {
        void graph.ctx.resume().catch(() => undefined);
      }
      this.syncAmbience(true);
      this.playHoverBlip();
    } else {
      this.syncAmbience(false);
    }

    this.notify();
  }

  toggleAmbient(): boolean {
    this.setAmbientEnabled(!this.ambientEnabled);
    return this.ambientEnabled;
  }

  setSfxEnabled(enabled: boolean): void {
    this.sfxEnabled = enabled;
    this.writeBool(SFX_STORAGE_KEY, enabled);
    if (enabled) {
      this.playDetent(0.8);
    }
    this.notify();
  }

  toggleSfx(): boolean {
    this.setSfxEnabled(!this.sfxEnabled);
    return this.sfxEnabled;
  }

  /** Crisp Swiss watch-crown mechanical detent */
  playDetent(intensity = 1): void {
    if (!this.sfxEnabled) return;
    const nowMs = performance.now();
    if (nowMs - this.lastDetentMs < 40) return;
    this.lastDetentMs = nowMs;

    const graph = this.ensureGraph();
    if (!graph) return;
    const { ctx, out } = graph;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }

    const now = ctx.currentTime;
    const gainLevel = Math.min(Math.max(intensity, 0.4), 1.4) * 0.22;

    const osc = ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(340, now);
    osc.frequency.exponentialRampToValueAtTime(95, now + 0.022);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(gainLevel, now + 0.002);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.024);

    osc.connect(env);
    env.connect(out);
    osc.start(now);
    osc.stop(now + 0.028);

    if (this.noiseBuffer) {
      const noise = ctx.createBufferSource();
      noise.buffer = this.noiseBuffer;

      const hp = ctx.createBiquadFilter();
      hp.type = 'highpass';
      hp.frequency.setValueAtTime(2400, now);

      const nEnv = ctx.createGain();
      nEnv.gain.setValueAtTime(gainLevel * 0.45, now);
      nEnv.gain.exponentialRampToValueAtTime(0.0001, now + 0.01);

      noise.connect(hp);
      hp.connect(nEnv);
      nEnv.connect(out);
      noise.start(now);
      noise.stop(now + 0.014);
    }
  }

  /** Soft crystalline fifth blip on focus/hover */
  playHoverBlip(): void {
    if (!this.sfxEnabled) return;
    const nowMs = performance.now();
    if (nowMs - this.lastHoverMs < 45) return;
    this.lastHoverMs = nowMs;

    const graph = this.ensureGraph();
    if (!graph) return;
    const { ctx, out } = graph;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }

    const now = ctx.currentTime;
    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.12, now + 0.003);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);
    env.connect(out);

    [880, 1318.51].forEach((f, idx) => {
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(f, now);
      const g = ctx.createGain();
      g.gain.setValueAtTime(idx === 0 ? 1 : 0.45, now);
      osc.connect(g);
      g.connect(env);
      osc.start(now);
      osc.stop(now + 0.05);
    });
  }

  /** Airy D-Lydian arrival chord when entering a room */
  playEnterRoom(): void {
    if (!this.sfxEnabled) return;
    const graph = this.ensureGraph();
    if (!graph) return;
    const { ctx, out } = graph;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }

    const now = ctx.currentTime;
    const lp = ctx.createBiquadFilter();
    lp.type = 'lowpass';
    lp.frequency.setValueAtTime(2200, now);
    lp.frequency.exponentialRampToValueAtTime(520, now + 0.48);

    const env = ctx.createGain();
    env.gain.setValueAtTime(0.0001, now);
    env.gain.linearRampToValueAtTime(0.24, now + 0.02);
    env.gain.exponentialRampToValueAtTime(0.0001, now + 0.52);

    lp.connect(env);
    env.connect(out);

    [293.66, 369.99, 440.0, 554.37].forEach((freq, i) => {
      const t = now + i * 0.028;
      const osc = ctx.createOscillator();
      osc.type = i % 2 === 0 ? 'sine' : 'triangle';
      osc.frequency.setValueAtTime(freq, t);
      osc.connect(lp);
      osc.start(t);
      osc.stop(now + 0.56);
    });
  }

  /**
   * Anti-spam notification chime for incoming/sent messages, images, and peer locks.
   * Enforces an 8-second cooldown so rapid message or multi-file bursts never spam sound.
   */
  playEvent(kind: 'note' | 'file' | 'peer', bypassCooldown = false): boolean {
    if (!this.sfxEnabled) return false;

    const nowMs = performance.now();
    const COOLDOWN_MS = 8000;
    if (!bypassCooldown && nowMs - this.lastNotificationSoundMs < COOLDOWN_MS) {
      return false;
    }
    this.lastNotificationSoundMs = nowMs;

    const graph = this.ensureGraph();
    if (!graph) return false;
    const { ctx, out } = graph;
    if (ctx.state === 'suspended') {
      void ctx.resume().catch(() => undefined);
    }

    // Subtle mobile haptic pulse alongside sound (respects same 8s cooldown)
    if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      try {
        navigator.vibrate(kind === 'file' ? [25, 35, 25] : 30);
      } catch {
        // Ignore vibrate restrictions
      }
    }

    const now = ctx.currentTime;
    const notes =
      kind === 'peer'
        ? [440, 659.25]
        : kind === 'file'
          ? [587.33, 880]
          : [739.99, 987.77];

    notes.forEach((freq, idx) => {
      const t = now + idx * 0.065;
      const osc = ctx.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, t);

      const overtone = ctx.createOscillator();
      overtone.type = 'triangle';
      overtone.frequency.setValueAtTime(freq * 2, t);

      const overGain = ctx.createGain();
      overGain.gain.setValueAtTime(0.18, t);

      const env = ctx.createGain();
      env.gain.setValueAtTime(0.0001, t);
      env.gain.linearRampToValueAtTime(0.18, t + 0.008);
      env.gain.exponentialRampToValueAtTime(0.0001, t + 0.22);

      osc.connect(env);
      overtone.connect(overGain);
      overGain.connect(env);
      env.connect(out);

      osc.start(t);
      overtone.start(t);
      osc.stop(t + 0.24);
      overtone.stop(t + 0.24);
    });

    return true;
  }
}

export const poyoSound = new PoyoSoundEngine();
