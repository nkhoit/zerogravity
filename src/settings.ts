import type { QualityName } from './render/post.ts';
import type { Difficulty, Hull } from './sim/world.ts';

export interface Settings {
  quality: QualityName | 'auto';
  blur: number; shake: number; fov: number; assist: number;
  master: number; music: number; sfx: number;
  difficulty: Difficulty; hull: Hull;
  adaptive: boolean;
  best: number;
}
const KEY = 'zerogravity.v1';
const DEFAULTS: Settings = {
  quality: 'auto', blur: 0.8, shake: 1, fov: 0, assist: 1, master: 0.8, music: 0.7, sfx: 0.9, difficulty: 'standard', hull: 'lance', adaptive: true, best: 0,
};

export function loadSettings(): Settings {
  try {
    return { ...DEFAULTS, ...(JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<Settings>) };
  } catch { return { ...DEFAULTS }; }
}
export function saveSettings(s: Settings) {
  try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private mode: settings last for the session */ }
}

export function guessQuality(gpu: string): QualityName {
  if (/RTX (40|50|60)|RX (79|90)|M[2-9] (Max|Ultra)/i.test(gpu)) return 'high';
  if (/RTX|RX (6|7)\d{3}|Arc|M\d/i.test(gpu)) return 'high';
  if (/GTX|RX \d/i.test(gpu)) return 'medium';
  return 'low';
}
export const isIntegrated = (gpu: string) => /Radeon\(TM\) Graphics|Radeon Graphics|UHD|Iris|HD Graphics|SwiftShader|Basic Render/i.test(gpu);
