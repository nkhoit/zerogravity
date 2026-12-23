import type { RaceTrack } from './audio/audio.ts';
import type { QualityName } from './render/post.ts';
import type { Difficulty, Hull } from './sim/world.ts';

export interface Settings {
  quality: QualityName | 'auto';
  blur: number; shake: number; fov: number; assist: number;
  master: number; music: number; sfx: number; raceTrack: RaceTrack;
  difficulty: Difficulty; hull: Hull;
  adaptive: boolean;
  /** Frame rate and renderer readout. */
  stats: boolean;
  best: number;
}
const KEY = 'zerogravity.v1';
const DEFAULTS: Settings = {
  quality: 'auto', blur: 0.8, shake: 1, fov: 0, assist: 1, master: 0.8, music: 0.7, sfx: 0.9, raceTrack: 'dnb', difficulty: 'standard', hull: 'lance', adaptive: true, stats: false, best: 0,
};

export function loadSettings(): Settings {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Settings>) };
  } catch { return { ...DEFAULTS }; }
}
export function saveSettings(s: Settings) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private mode: settings last for the session */ }
}
