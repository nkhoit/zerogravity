import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Pace } from '../src/pace.ts';

const run = (steps: number[]) => { const p = new Pace(); return steps.map((s) => p.step(s)); };
const repeat = (pattern: number[], n: number) => Array.from({ length: n }, (_, i) => pattern[i % pattern.length]);

test('stamps that alternate while the display runs evenly come out even', () => {
  // Firefox: a 359 Hz clock, a 239 Hz screen.
  const out = run(repeat([2.78, 5.56], 400)).slice(100);
  assert.ok(Math.max(...out) / Math.min(...out) < 1.15, `${Math.min(...out)} to ${Math.max(...out)}`);
});

test('the world never strays far from the clock or runs backwards, whatever the frames do', () => {
  let seed = 3;
  const rough = () => 3 + ((seed = (seed * 16807) % 2147483647) % 1000) / 1000 * 36;
  const steps = [...repeat([2.78, 5.56], 200), 90, ...repeat([4.17], 50), 8.34, 4.17, ...Array.from({ length: 600 }, rough), ...repeat([8, 9, 8], 90), ...repeat([33, 2.8], 60)];
  const out = run(steps);
  let clock = 0, world = 0;
  steps.forEach((s, i) => {
    clock += s; world += out[i];
    assert.ok(out[i] >= 0, `step ${i} is ${out[i]}`);
    assert.ok(Math.abs(clock - world) < 20, `${(clock - world).toFixed(1)} ms off at step ${i}`);
  });
});

test('a late frame counts in full, and steady frames are left as they are', () => {
  const out = run([...repeat([4.17], 60), 12.5, ...repeat([4.17], 10)]);
  assert.ok(Math.abs(out[59] - 4.17) < 1e-9 && Math.abs(out[60] - 12.5) < 1e-9 && Math.abs(out[61] - 4.17) < 0.6, `${out[59]} ${out[60]} ${out[61]}`);
});
