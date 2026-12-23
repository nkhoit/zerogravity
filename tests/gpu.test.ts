import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ENOUGH, guessQuality, isIntegrated, tidyGpuName } from '../src/gpu.ts';

const never = () => assert.fail('measured a GPU whose name settles it');
const guess = (renderer: string, speed: () => number = never, mobile = false) => guessQuality(tidyGpuName(renderer), mobile, speed);

test('browsers that name the GPU get their preset from the name, without measuring', () => {
  for (const [renderer, preset] of [
    ['ANGLE (NVIDIA, NVIDIA GeForce RTX 5090 (0x00002B85) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'high'],
    ['ANGLE (NVIDIA, NVIDIA GeForce GTX 980 (0x000013C0) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'medium'],
    ['ANGLE (AMD, AMD Radeon RX 7800 XT (0x0000747E) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'high'],
    ['ANGLE (AMD, AMD Radeon(TM) Graphics (0x000013C0) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'low'],
    ['ANGLE (Intel, Intel(R) UHD Graphics 770 (0x00004680) Direct3D11 vs_5_0 ps_5_0, D3D11)', 'low'],
    ['ANGLE (Apple, ANGLE Metal Renderer: Apple M4 Pro, Unspecified Version)', 'high'],
    ['ANGLE (Apple, ANGLE Metal Renderer: Apple M2, Unspecified Version)', 'medium'],
    ['Apple GPU', 'low'],
  ]) assert.equal(guess(renderer), preset, renderer);
  assert.equal(guess('Apple GPU', never, true), 'phone');
});

test('a Firefox family name is measured, because it covers slow and fast cards alike', () => {
  for (const renderer of [
    'ANGLE (NVIDIA, NVIDIA GeForce GTX 980 Direct3D11 vs_5_0 ps_5_0), or similar',
    'ANGLE (NVIDIA, NVIDIA GeForce 8800 GTX Direct3D11 vs_5_0 ps_5_0), or similar',
    'ANGLE (AMD, Radeon R9 200 Series Direct3D11 vs_5_0 ps_5_0), or similar',
    'ANGLE (Apple, ANGLE Metal Renderer: Apple M1), or similar',
    'GeForce GTX 980, or similar', 'Generic Renderer', 'Mozilla',
  ]) {
    assert.equal(guess(renderer, () => ENOUGH.high), 'high', renderer);
    assert.equal(guess(renderer, () => ENOUGH.high - 1), 'medium', renderer);
    assert.equal(guess(renderer, () => ENOUGH.medium - 1), 'low', renderer);
  }
});

test('the integrated GPU warning survives Firefox renaming the chip', () => {
  const warned = (renderer: string) => isIntegrated(tidyGpuName(renderer));
  assert.ok(warned('ANGLE (AMD, Radeon HD 3200 Graphics Direct3D11 vs_5_0 ps_5_0), or similar'), 'current AMD processors');
  assert.ok(warned('ANGLE (Intel, Intel(R) HD Graphics 400 Direct3D11 vs_5_0 ps_5_0), or similar'));
  // Covers graphics cards too, so a warning could be wrong.
  assert.ok(!warned('ANGLE (AMD, Radeon R9 200 Series Direct3D11 vs_5_0 ps_5_0), or similar'));
  assert.ok(!warned('ANGLE (NVIDIA, NVIDIA GeForce GTX 980 Direct3D11 vs_5_0 ps_5_0), or similar'));
  assert.equal(tidyGpuName('ANGLE (NVIDIA, NVIDIA GeForce GTX 980 Direct3D11 vs_5_0 ps_5_0), or similar'), 'NVIDIA GeForce GTX 980, or similar');
});
