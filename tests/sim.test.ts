import assert from 'node:assert/strict';
import { test } from 'node:test';
import { makeRng } from '../src/sim/math.ts';
import { SPECS, Ship, neutralInput, TICK } from '../src/sim/ship.ts';
import { makeFrame, Track } from '../src/sim/track.ts';
import { World } from '../src/sim/world.ts';
import type { Difficulty, Hull } from '../src/sim/world.ts';
import { Human } from '../tools/human.ts';

const track = new Track();
const bot = { skill: 0.9, aggression: 0.7, bias: 0 };

test('the circuit closes smoothly and never runs through itself', () => {
  const a = track.frame(track.length - 0.001, makeFrame()), b = track.frame(0, makeFrame());
  assert.ok(Math.hypot(a.px - b.px, a.py - b.py, a.pz - b.pz) < 0.05);
  assert.ok(a.tx * b.tx + a.ty * b.ty + a.tz * b.tz > 0.99999);
  assert.ok(a.ux * b.ux + a.uy * b.uy + a.uz * b.uz > 0.9999);
  const c = track.c;
  for (let i = 0; i < track.n; i += 8) for (let j = i + 160; j < track.n - Math.max(0, 160 - i); j += 8)
    assert.ok(Math.hypot(c.px[i] - c.px[j], c.py[i] - c.py[j], c.pz[i] - c.pz[j]) > 40, `road overlaps at ${i} and ${j}`);
});

test('the same race unfolds at any refresh rate, including uneven frames', () => {
  const run = (frame: (i: number) => number) => {
    const w = new World(track, { seed: 11, autopilot: bot });
    w.start();
    for (let i = 0; w.time < 20; i++) w.advance(frame(i));
    // Top up to a common tick so only the frame pattern differs.
    while (w.time < 20.2) w.tick();
    return w.ships.map((s) => [s.dist, s.d, s.u, s.energy]);
  };
  const ref = run(() => 1 / 60);
  const rng = makeRng(3);
  for (const [name, f] of [['30', () => 1 / 30], ['144', () => 1 / 144], ['239', () => 1 / 239], ['359', () => 1 / 359], ['uneven', () => 0.001 + rng() * 0.03]] as const) {
    assert.deepEqual(run(f), ref, `${name} Hz diverged`);
  }
});

test('a scripted keyboard run lands in the same place from 30 to 359 Hz', () => {
  const keys = (t: number) => (t < 2 ? 0 : t < 2.6 ? 1 : t < 3.4 ? 0 : t < 4 ? -1 : t < 5 ? 0 : t < 5.5 ? 1 : 0);
  const run = (hz: number) => {
    const w = new World(track, { seed: 5 });
    w.ships.length = 1; w.order.length = 1;
    w.start();
    while (w.time < 7) {
      Object.assign(w.input, neutralInput(), { throttle: 1, digital: true, steer: keys(w.time), boost: w.time > 3 && w.time < 3.2 });
      w.advance(1 / hz);
    }
    while (w.time < 7.05) w.tick();
    return w.player;
  };
  const ref = run(240);
  for (const hz of [30, 60, 144, 239, 359]) {
    const p = run(hz);
    // Keys are read once per frame, so a slow display may see an edge up to a frame late; nothing else may differ.
    assert.ok(Math.abs(p.dist - ref.dist) < 200 / hz + 6, `${hz} Hz distance ${p.dist} vs ${ref.dist}`);
    assert.ok(Math.abs(p.d - ref.d) < 40 / hz + 0.4, `${hz} Hz lateral ${p.d} vs ${ref.d}`);
    assert.ok(Math.abs(p.u - ref.u) < 3, `${hz} Hz speed ${p.u} vs ${ref.u}`);
  }
});

test('interpolated poses move evenly between ticks', () => {
  const w = new World(track, { seed: 2, autopilot: bot });
  w.start();
  while (w.time < 12) w.tick();
  const out = { dist: 0, d: 0, h: 0, psi: 0, roll: 0, pitch: 0 };
  let last = NaN;
  for (let i = 0; i < 700; i++) {
    const a = w.advance(1 / 359), d = w.player.pose(a, out).dist, v = (d - last) * 359;
    if (i > 1) assert.ok(Math.abs(v - w.player.u) < w.player.u * 0.2 + 20, `jump at frame ${i}: ${v} vs ${w.player.u}`);
    last = d;
  }
});

for (const difficulty of ['novice', 'standard', 'expert'] as Difficulty[]) {
  test(`full ${difficulty} races finish cleanly`, () => {
    for (const seed of [1, 2, 3]) {
      const w = new World(track, { difficulty, seed, autopilot: bot });
      w.start();
      let changes = 0, last = '';
      while (w.phase !== 'done') {
        assert.ok(w.time < 240, 'a ship never finished');
        w.tick();
        w.events.length = 0;
        const o = w.order.map((s) => s.index).join('');
        if (o !== last) { changes++; last = o; }
        assert.equal(new Set(w.order.map((s) => s.position)).size, 8);
        for (const s of w.ships) {
          assert.ok(Number.isFinite(s.dist + s.d + s.h + s.u + s.w), 'state went bad');
          assert.ok(Math.abs(s.d) <= track.half(s.dist) - 1.5, `ship ${s.index} outside the walls`);
          assert.ok(s.h > 0 && s.h < 12, `ship ${s.index} height ${s.h}`);
          if (w.time > 8 && s.wreckT <= 0) assert.ok(s.u > 45, `ship ${s.index} stuck at ${s.u}`);
        }
      }
      for (const s of w.ships) assert.equal(s.lapTimes.length, 3);
      const res = w.results();
      for (let i = 1; i < 8; i++) assert.ok(res[i].time >= res[i - 1].time, 'results out of order');
      assert.ok(res[7].time - res[0].time < 25, 'field spread out too far');
      assert.ok(changes > 20, 'no overtaking');
    }
  });
}

test('boost is a big, temporary step up that costs energy', () => {
  const bare = new Track();
  bare.pads.length = bare.recharge.length = 0;
  for (const hull of Object.keys(SPECS) as Hull[]) {
    const s = new Ship(0, SPECS[hull]);
    const inp = { ...neutralInput(), throttle: 1 };
    s.dist = track.section('approach')[0] + 20;
    s.settle = 3; s.assist = 1;
    const go = (sec: number) => { for (let i = 0; i < sec / TICK; i++) s.step(inp, bare, TICK, []); };
    s.u = SPECS[hull].topSpeed * 0.98; go(0.5);
    const cruise = s.speed, e = s.energy;
    inp.boost = true; go(0.02); inp.boost = false; go(1.1);
    assert.ok(s.speed > cruise * 1.3, `${hull}: ${cruise} -> ${s.speed}`);
    assert.ok(s.energy < e - 10);
    go(3.5);
    assert.ok(s.speed < cruise * 1.12, `${hull} boost never ended`);
  }
});

for (const thumbs of [false, true]) test(`a person with human reactions can stay on the road with ${thumbs ? 'two thumbs on a phone' : 'on/off keys'}`, () => {
  let hits = 0, wrecks = 0;
  for (const seed of [1, 2, 3]) {
    const w = new World(track, { seed, autopilot: bot });
    (w as unknown as { autopilot: unknown }).autopilot = new Human(0.18, 0.7, makeRng(seed * 77), false, thumbs);
    w.start();
    while (!w.player.finished && w.time < 200) {
      w.tick();
      for (const e of w.events) if (e.ship === 0) { if (e.type === 'wallHit') hits++; if (e.type === 'wrecked') wrecks++; }
      w.events.length = 0;
    }
    assert.ok(w.player.finished);
  }
  assert.ok(hits / 3 < 10, `${hits / 3} wall hits a race`);
  assert.ok(wrecks <= 2, `${wrecks} wrecks`);
});
