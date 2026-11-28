// User preferences (small, per-device) stored in localStorage.

import { DEFAULT_TUNING, GameplayTuning } from '../engine/tuning';

export type BoardBackground = 'linen' | 'stone' | 'sage' | 'slate' | 'charcoal' | 'night';
export type TraySize = 'small' | 'medium' | 'large';

export interface AppSettings {
  sound: boolean;
  showProgress: boolean;
  shadows: boolean;
  background: BoardBackground;
  traySize: TraySize;
}

/** Board colours. Each offers a calm, neutral surface with a slightly deeper puzzle frame. */
export const BOARD_BACKGROUNDS: Record<BoardBackground, { name: string; board: number; frame: number; frameEdge: number; tray: string; dark: boolean }> = {
  linen:    { name: 'Linen',    board: 0xe9e4da, frame: 0xdcd6ca, frameEdge: 0xc9c2b4, tray: 'rgba(250, 248, 244, 0.86)', dark: false },
  stone:    { name: 'Stone',    board: 0xd4d2cd, frame: 0xc5c3bd, frameEdge: 0xb3b0a9, tray: 'rgba(246, 245, 242, 0.86)', dark: false },
  sage:     { name: 'Sage',     board: 0xc9d1c2, frame: 0xbac3b2, frameEdge: 0xa7b19e, tray: 'rgba(244, 246, 241, 0.86)', dark: false },
  slate:    { name: 'Slate',    board: 0x5d6570, frame: 0x535a64, frameEdge: 0x474e57, tray: 'rgba(52, 57, 64, 0.88)', dark: true },
  charcoal: { name: 'Charcoal', board: 0x2e3034, frame: 0x26282b, frameEdge: 0x1f2124, tray: 'rgba(30, 31, 34, 0.9)', dark: true },
  night:    { name: 'Night',    board: 0x1d2430, frame: 0x18202a, frameEdge: 0x131a22, tray: 'rgba(20, 25, 33, 0.9)', dark: true },
};

export const TRAY_SIZE_FACTOR: Record<TraySize, number> = { small: 0.82, medium: 1, large: 1.22 };

const KEY = 'jigsaw.settings.v1';
const TUNING_KEY = 'jigsaw.tuning.v1';

const DEFAULTS: AppSettings = { sound: true, showProgress: true, shadows: true, background: 'linen', traySize: 'medium' };

type Listener = (s: AppSettings) => void;
const listeners = new Set<Listener>();
let current: AppSettings = load();

function load(): AppSettings {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return { ...DEFAULTS, ...JSON.parse(raw) };
  } catch { /* private mode or corrupted: fall back to defaults */ }
  return { ...DEFAULTS };
}

export const Settings = {
  get(): AppSettings { return current; },
  update(patch: Partial<AppSettings>): void {
    current = { ...current, ...patch };
    try { localStorage.setItem(KEY, JSON.stringify(current)); } catch { /* ignore */ }
    listeners.forEach((l) => l(current));
  },
  subscribe(listener: Listener): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

/** Live-tunable gameplay parameters (defaults + overrides saved by the tuning panel). */
let tuning: GameplayTuning = loadTuning();
const tuningListeners = new Set<(t: GameplayTuning) => void>();

function loadTuning(): GameplayTuning {
  try {
    const raw = localStorage.getItem(TUNING_KEY);
    if (raw) return { ...DEFAULT_TUNING, ...JSON.parse(raw) };
  } catch { /* ignore */ }
  return { ...DEFAULT_TUNING };
}

export const Tuning = {
  get(): GameplayTuning { return tuning; },
  update(patch: Partial<GameplayTuning>): void {
    tuning = { ...tuning, ...patch };
    try { localStorage.setItem(TUNING_KEY, JSON.stringify(tuning)); } catch { /* ignore */ }
    tuningListeners.forEach((l) => l(tuning));
  },
  reset(): void {
    tuning = { ...DEFAULT_TUNING };
    try { localStorage.removeItem(TUNING_KEY); } catch { /* ignore */ }
    tuningListeners.forEach((l) => l(tuning));
  },
  subscribe(listener: (t: GameplayTuning) => void): () => void {
    tuningListeners.add(listener);
    return () => tuningListeners.delete(listener);
  },
  /** Tuning UI is shown only when the app is opened with ?tuning. */
  get panelEnabled(): boolean {
    try { return new URLSearchParams(location.search).has('tuning'); } catch { return false; }
  },
};
