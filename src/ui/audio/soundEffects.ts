export interface AudioPrefs {
  muted: boolean;
  volume: number; // 0..1
}

const AUDIO_STORAGE_KEY = 'big_world_text_audio_v1';

const DEFAULT_AUDIO_PREFS: AudioPrefs = {
  muted: false,
  volume: 0.45,
};

let cachedPrefs: AudioPrefs | null = null;
let sharedAudioCtx: AudioContext | null = null;

function clampVolume(v: number): number {
  if (!Number.isFinite(v)) return DEFAULT_AUDIO_PREFS.volume;
  return Math.max(0, Math.min(1, Math.round(v * 100) / 100));
}

export function loadAudioPrefs(): AudioPrefs {
  if (cachedPrefs) return { ...cachedPrefs };
  if (typeof window === 'undefined' || typeof window.localStorage === 'undefined') {
    cachedPrefs = { ...DEFAULT_AUDIO_PREFS };
    return { ...cachedPrefs };
  }
  try {
    const raw = window.localStorage.getItem(AUDIO_STORAGE_KEY);
    if (!raw) {
      cachedPrefs = { ...DEFAULT_AUDIO_PREFS };
      return { ...cachedPrefs };
    }
    const parsed = JSON.parse(raw) as Partial<AudioPrefs>;
    cachedPrefs = {
      muted: Boolean(parsed.muted),
      volume: clampVolume(typeof parsed.volume === 'number' ? parsed.volume : DEFAULT_AUDIO_PREFS.volume),
    };
    return { ...cachedPrefs };
  } catch {
    cachedPrefs = { ...DEFAULT_AUDIO_PREFS };
    return { ...cachedPrefs };
  }
}

export function saveAudioPrefs(prefs: AudioPrefs): AudioPrefs {
  const normalized: AudioPrefs = {
    muted: Boolean(prefs.muted),
    volume: clampVolume(prefs.volume),
  };
  cachedPrefs = normalized;
  if (typeof window !== 'undefined' && typeof window.localStorage !== 'undefined') {
    try {
      window.localStorage.setItem(AUDIO_STORAGE_KEY, JSON.stringify(normalized));
    } catch {
      // Ignore quota / privacy mode storage errors
    }
  }
  return { ...normalized };
}

export function setAudioMuted(muted: boolean): AudioPrefs {
  const cur = loadAudioPrefs();
  return saveAudioPrefs({ ...cur, muted });
}

export function setAudioVolume(volume: number): AudioPrefs {
  const cur = loadAudioPrefs();
  return saveAudioPrefs({ ...cur, volume });
}

export function resetAudioPrefsCacheForTests(): void {
  cachedPrefs = null;
}

function getOrUnlockContext(): AudioContext | null {
  const prefs = loadAudioPrefs();
  if (prefs.muted || prefs.volume <= 0) return null;
  if (typeof window === 'undefined') return null;

  const AudioCtxCtor =
    window.AudioContext ||
    (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AudioCtxCtor) return null;

  try {
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
      sharedAudioCtx = new AudioCtxCtor();
    }
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume().catch(() => {});
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

function scheduleTone(
  ctx: AudioContext,
  opts: {
    type: OscillatorType;
    freqStart: number;
    freqEnd?: number;
    startOffset: number;
    duration: number;
    gainPeak: number;
  },
): void {
  const now = ctx.currentTime + opts.startOffset;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = opts.type;
  osc.frequency.setValueAtTime(opts.freqStart, now);
  if (opts.freqEnd !== undefined) {
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, opts.freqEnd), now + opts.duration);
  }
  gain.gain.setValueAtTime(0.0001, now);
  gain.gain.linearRampToValueAtTime(opts.gainPeak, now + Math.min(0.015, opts.duration * 0.25));
  gain.gain.exponentialRampToValueAtTime(0.0001, now + opts.duration);
  osc.connect(gain);
  gain.connect(ctx.destination);
  osc.start(now);
  osc.stop(now + opts.duration + 0.02);
}

function scheduleNoiseBurst(
  ctx: AudioContext,
  opts: {
    startOffset: number;
    duration: number;
    gainPeak: number;
    filterFreq: number;
    filterType?: BiquadFilterType;
  },
): void {
  const sampleRate = ctx.sampleRate || 44100;
  const length = Math.max(1, Math.floor(sampleRate * opts.duration));
  const buffer = ctx.createBuffer(1, length, sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) {
    data[i] = (Math.random() * 2 - 1) * Math.exp((-4 * i) / length);
  }

  const src = ctx.createBufferSource();
  src.buffer = buffer;

  const filter = ctx.createBiquadFilter();
  filter.type = opts.filterType ?? 'bandpass';
  filter.frequency.value = opts.filterFreq;
  filter.Q.value = 1.4;

  const gain = ctx.createGain();
  const now = ctx.currentTime + opts.startOffset;
  gain.gain.setValueAtTime(opts.gainPeak, now);
  gain.gain.exponentialRampToValueAtTime(0.0001, now + opts.duration);

  src.connect(filter);
  filter.connect(gain);
  gain.connect(ctx.destination);
  src.start(now);
  src.stop(now + opts.duration + 0.01);
}

/** Crisp wooden dice clatter (3 short staggered taps). */
export function playDiceRoll(): void {
  const ctx = getOrUnlockContext();
  if (!ctx) return;
  const vol = loadAudioPrefs().volume;
  try {
    const taps = [
      { offset: 0, freq: 920, dur: 0.045, amp: 0.24 },
      { offset: 0.065, freq: 1180, dur: 0.04, amp: 0.2 },
      { offset: 0.135, freq: 780, dur: 0.055, amp: 0.28 },
    ];
    for (const t of taps) {
      scheduleNoiseBurst(ctx, {
        startOffset: t.offset,
        duration: t.dur,
        gainPeak: vol * t.amp,
        filterFreq: t.freq,
        filterType: 'bandpass',
      });
      scheduleTone(ctx, {
        type: 'triangle',
        freqStart: t.freq * 0.45,
        freqEnd: t.freq * 0.28,
        startOffset: t.offset,
        duration: t.dur,
        gainPeak: vol * 0.14,
      });
    }
  } catch {
    // Never throw from optional audio feedback
  }
}

/** Resonant stone chime / qing bell for critical success. */
export function playCritSuccess(): void {
  const ctx = getOrUnlockContext();
  if (!ctx) return;
  const vol = loadAudioPrefs().volume;
  try {
    scheduleTone(ctx, {
      type: 'sine',
      freqStart: 587.33, // D5
      startOffset: 0,
      duration: 0.52,
      gainPeak: vol * 0.28,
    });
    scheduleTone(ctx, {
      type: 'sine',
      freqStart: 880, // A5
      startOffset: 0.07,
      duration: 0.58,
      gainPeak: vol * 0.24,
    });
    scheduleTone(ctx, {
      type: 'triangle',
      freqStart: 1174.66, // D6
      startOffset: 0.14,
      duration: 0.65,
      gainPeak: vol * 0.14,
    });
  } catch {
    // Ignore audio errors
  }
}

/** Muted low drum thump for critical failure. */
export function playCritFailure(): void {
  const ctx = getOrUnlockContext();
  if (!ctx) return;
  const vol = loadAudioPrefs().volume;
  try {
    scheduleTone(ctx, {
      type: 'sine',
      freqStart: 135,
      freqEnd: 48,
      startOffset: 0,
      duration: 0.38,
      gainPeak: vol * 0.42,
    });
    scheduleNoiseBurst(ctx, {
      startOffset: 0,
      duration: 0.14,
      gainPeak: vol * 0.22,
      filterFreq: 220,
      filterType: 'lowpass',
    });
  } catch {
    // Ignore audio errors
  }
}

/** Subtle parchment page-turn / button confirmation sound. */
export function playPageTurn(): void {
  const ctx = getOrUnlockContext();
  if (!ctx) return;
  const vol = loadAudioPrefs().volume;
  try {
    scheduleNoiseBurst(ctx, {
      startOffset: 0,
      duration: 0.055,
      gainPeak: vol * 0.14,
      filterFreq: 2100,
      filterType: 'highpass',
    });
    scheduleTone(ctx, {
      type: 'triangle',
      freqStart: 420,
      freqEnd: 310,
      startOffset: 0,
      duration: 0.045,
      gainPeak: vol * 0.08,
    });
  } catch {
    // Ignore audio errors
  }
}

/** Rhythmic horse hoof clip-clop when departing on travel. */
export function playTravelHooves(): void {
  const ctx = getOrUnlockContext();
  if (!ctx) return;
  const vol = loadAudioPrefs().volume;
  try {
    const beats = [0, 0.11, 0.26, 0.37];
    beats.forEach((offset, idx) => {
      const pitch = idx % 2 === 0 ? 540 : 420;
      scheduleNoiseBurst(ctx, {
        startOffset: offset,
        duration: 0.04,
        gainPeak: vol * 0.22,
        filterFreq: pitch,
        filterType: 'bandpass',
      });
      scheduleTone(ctx, {
        type: 'triangle',
        freqStart: pitch * 0.55,
        freqEnd: pitch * 0.3,
        startOffset: offset,
        duration: 0.045,
        gainPeak: vol * 0.12,
      });
    });
  } catch {
    // Ignore audio errors
  }
}
