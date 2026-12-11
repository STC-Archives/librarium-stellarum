/**
 * Zero-dependency Web Audio procedural spatial feedback:
 * soft footsteps, elevator arrival chime/hum, and book slide rustle.
 * Lazily unlocks on the first user gesture and never throws if audio is unavailable.
 */
export function createSpatialAudio() {
  let ctx: AudioContext | null = null;
  let muted = localStorage.getItem('stellar-sfx:muted') === 'true';

  function ensureContext(): AudioContext | null {
    if (muted) return null;
    if (!ctx) {
      const AudioCtor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtor) return null;
      try { ctx = new AudioCtor(); } catch { return null; }
    }
    if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
    return ctx;
  }

  function playFootstep(onStairs = false) {
    const audio = ensureContext();
    if (!audio) return;
    const now = audio.currentTime;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    const filter = audio.createBiquadFilter();
    osc.type = 'triangle';
    const baseFreq = onStairs ? 132 : 94;
    osc.frequency.setValueAtTime(baseFreq + (Math.random() - 0.5) * 14, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.065);
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(onStairs ? 420 : 280, now);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.linearRampToValueAtTime(0.055, now + 0.008);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.085);
    osc.connect(filter).connect(gain).connect(audio.destination);
    osc.start(now);
    osc.stop(now + 0.09);
  }

  function playBookPull() {
    const audio = ensureContext();
    if (!audio) return;
    const now = audio.currentTime;
    const length = Math.floor(audio.sampleRate * 0.14);
    const buffer = audio.createBuffer(1, length, audio.sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < length; i++) {
      const env = Math.sin((i / length) * Math.PI);
      data[i] = (Math.random() * 2 - 1) * env * 0.32;
    }
    const noise = audio.createBufferSource();
    noise.buffer = buffer;
    const filter = audio.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1400, now);
    filter.Q.setValueAtTime(1.4, now);
    const gain = audio.createGain();
    gain.gain.setValueAtTime(0.08, now);
    noise.connect(filter).connect(gain).connect(audio.destination);
    noise.start(now);
  }

  function playElevatorChime(arrived = false) {
    const audio = ensureContext();
    if (!audio) return;
    const now = audio.currentTime;
    const notes = arrived ? [523.25, 659.25] : [392.0, 493.88];
    notes.forEach((freq, idx) => {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = 'sine';
      const start = now + idx * 0.11;
      osc.frequency.setValueAtTime(freq, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(0.045, start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.42);
      osc.connect(gain).connect(audio.destination);
      osc.start(start);
      osc.stop(start + 0.45);
    });
  }

  function playSoftClick() {
    const audio = ensureContext();
    if (!audio) return;
    const now = audio.currentTime;
    const osc = audio.createOscillator();
    const gain = audio.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(640, now);
    osc.frequency.exponentialRampToValueAtTime(320, now + 0.04);
    gain.gain.setValueAtTime(0.03, now);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.045);
    osc.connect(gain).connect(audio.destination);
    osc.start(now);
    osc.stop(now + 0.05);
  }

  function playAstrolabeChime() {
    const audio = ensureContext();
    if (!audio) return;
    const now = audio.currentTime;
    const partials = [
      { freq: 261.63, peak: 0.045, dur: 1.55 },
      { freq: 392.0, peak: 0.032, dur: 1.35 },
      { freq: 523.25, peak: 0.024, dur: 1.15 },
      { freq: 783.99, peak: 0.012, dur: 0.85 },
    ];
    for (const [idx, p] of partials.entries()) {
      const osc = audio.createOscillator();
      const gain = audio.createGain();
      osc.type = idx % 2 === 0 ? 'sine' : 'triangle';
      const start = now + idx * 0.035;
      osc.frequency.setValueAtTime(p.freq, start);
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.linearRampToValueAtTime(p.peak, start + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + p.dur);
      osc.connect(gain).connect(audio.destination);
      osc.start(start);
      osc.stop(start + p.dur + 0.05);
    }
  }

  return {
    playFootstep,
    playBookPull,
    playElevatorChime,
    playSoftClick,
    playAstrolabeChime,
    get muted() { return muted; },
    setMuted(value: boolean) {
      muted = value;
      try { localStorage.setItem('stellar-sfx:muted', String(muted)); } catch {}
    },
    dispose() {
      void ctx?.close().catch(() => {});
      ctx = null;
    },
  };
}

export type AmbientTrackId = 'rain' | 'hearth' | 'cosmos';

/**
 * Procedural Web Audio ambient soundscape mixer (rain, hearth, cosmos).
 * Never starts automatically on page load; AudioContext is created lazily only when a user moves a slider > 0.
 */
export function createAmbientMixer() {
  let ctx: AudioContext | null = null;
  let masterGain: GainNode | null = null;
  const trackGains: Partial<Record<AmbientTrackId, GainNode>> = {};
  const levels: Record<AmbientTrackId, number> = { rain: 0, hearth: 0, cosmos: 0 };
  let muted = false;
  let running = false;

  function createLoopingNoise(audio: AudioContext, seconds: number, pink: boolean): AudioBufferSourceNode {
    const length = Math.floor(audio.sampleRate * seconds);
    const buffer = audio.createBuffer(1, length, audio.sampleRate);
    const data = buffer.getChannelData(0);
    let b0 = 0, b1 = 0, b2 = 0;
    for (let i = 0; i < length; i++) {
      const white = Math.random() * 2 - 1;
      if (pink) {
        b0 = 0.997 * b0 + white * 0.029;
        b1 = 0.985 * b1 + white * 0.032;
        b2 = 0.950 * b2 + white * 0.048;
        data[i] = (b0 + b1 + b2 + white * 0.015) * 0.55;
      } else {
        data[i] = white * 0.35;
      }
    }
    const src = audio.createBufferSource();
    src.buffer = buffer;
    src.loop = true;
    src.start();
    return src;
  }

  function ensureGraph(): AudioContext | null {
    if (ctx) {
      if (ctx.state === 'suspended' && !document.hidden) void ctx.resume().catch(() => {});
      return ctx;
    }
    const Ctor = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!Ctor) return null;
    const audio = new Ctor();
    ctx = audio;
    masterGain = audio.createGain();
    masterGain.gain.setValueAtTime(muted ? 0 : 1, audio.currentTime);
    masterGain.connect(audio.destination);

    // Rain: soft high-passed / band-passed white noise
    const rainSrc = createLoopingNoise(audio, 4, false);
    const rainFilter = audio.createBiquadFilter();
    rainFilter.type = 'bandpass';
    rainFilter.frequency.setValueAtTime(1650, audio.currentTime);
    rainFilter.Q.setValueAtTime(0.65, audio.currentTime);
    const rainGain = audio.createGain();
    rainGain.gain.setValueAtTime(0, audio.currentTime);
    rainSrc.connect(rainFilter).connect(rainGain).connect(masterGain);
    trackGains.rain = rainGain;

    // Hearth: warm low-passed pink noise rumble
    const hearthSrc = createLoopingNoise(audio, 4, true);
    const hearthFilter = audio.createBiquadFilter();
    hearthFilter.type = 'lowpass';
    hearthFilter.frequency.setValueAtTime(340, audio.currentTime);
    const hearthGain = audio.createGain();
    hearthGain.gain.setValueAtTime(0, audio.currentTime);
    hearthSrc.connect(hearthFilter).connect(hearthGain).connect(masterGain);
    trackGains.hearth = hearthGain;

    // Cosmos: gentle harmonic space drone (two detuned low sine oscillators)
    const cosmosGain = audio.createGain();
    cosmosGain.gain.setValueAtTime(0, audio.currentTime);
    const cosmosFilter = audio.createBiquadFilter();
    cosmosFilter.type = 'lowpass';
    cosmosFilter.frequency.setValueAtTime(420, audio.currentTime);
    cosmosFilter.connect(cosmosGain).connect(masterGain);
    for (const freq of [110, 164.81]) {
      const osc = audio.createOscillator();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, audio.currentTime);
      const sub = audio.createGain();
      sub.gain.setValueAtTime(0.08, audio.currentTime);
      osc.connect(sub).connect(cosmosFilter);
      osc.start();
    }
    trackGains.cosmos = cosmosGain;
    running = true;
    return audio;
  }

  function syncGains() {
    if (!ctx || !masterGain) return;
    const now = ctx.currentTime;
    masterGain.gain.setTargetAtTime(muted ? 0 : 1, now, 0.08);
    trackGains.rain?.gain.setTargetAtTime(levels.rain * 0.28, now, 0.12);
    trackGains.hearth?.gain.setTargetAtTime(levels.hearth * 0.42, now, 0.12);
    trackGains.cosmos?.gain.setTargetAtTime(levels.cosmos * 0.22, now, 0.15);
  }

  function setTrack(track: AmbientTrackId, value: number) {
    const clamped = Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
    levels[track] = clamped;
    const anyActive = levels.rain > 0 || levels.hearth > 0 || levels.cosmos > 0;
    if (anyActive) {
      if (!ensureGraph()) return;
      syncGains();
    } else if (ctx) {
      syncGains();
    }
  }

  function setMuted(next: boolean) {
    muted = next;
    syncGains();
  }

  function onVisibilityChange() {
    if (!ctx || !running) return;
    if (document.hidden) void ctx.suspend().catch(() => {});
    else if (!muted && (levels.rain > 0 || levels.hearth > 0 || levels.cosmos > 0)) void ctx.resume().catch(() => {});
  }
  document.addEventListener('visibilitychange', onVisibilityChange);

  return {
    setTrack,
    setMuted,
    getLevels: () => ({ ...levels }),
    dispose() {
      document.removeEventListener('visibilitychange', onVisibilityChange);
      void ctx?.close().catch(() => {});
      ctx = null;
      masterGain = null;
      running = false;
    },
  };
}
