import assert from 'node:assert/strict';
import { test } from 'node:test';
import { galleryFov, initialQuality, scenePixelRatio } from '../render-quality.ts';

const presets = ['performance', 'balanced', 'high', 'ultra'] as const;

test('saved presets override pointer defaults, invalid storage values fall back safely', () => {
  for (const coarse of [false, true]) {
    for (const preset of presets) assert.equal(initialQuality(preset, coarse), preset);
    for (const saved of [null, '', 'legacy', '__proto__', 'constructor', 'toString']) {
      assert.equal(initialQuality(saved, coarse), coarse ? 'balanced' : 'high');
    }
  }
});

test('high preserves native resolution, ultra supersamples, and each tier caps DPR', () => {
  const ratios = (dpr: number) => presets.map(preset => scenePixelRatio(preset, 800, 480, dpr, 8192));
  assert.deepEqual(ratios(1), [1, 1, 1, 2]);
  assert.deepEqual(ratios(1.5), [1, 1.5, 1.5, 2.25]);
  assert.deepEqual(ratios(2), [1, 2, 2, 3]);
  assert.deepEqual(ratios(4), [1, 2, 3, 4]);
});

test('a 4K viewport on a high-DPI display respects each pixel budget', () => {
  const pixels = presets.map(preset => {
    const ratio = scenePixelRatio(preset, 3840, 2160, 3, 8192);
    return Math.round(3840 * 2160 * ratio ** 2);
  });
  assert.deepEqual(pixels, [4_000_000, 5_500_000, 8_500_000, 12_000_000]);
});

test('the longer side stays within the GPU dimension limit in either orientation', () => {
  for (const [width, height] of [[5000, 375], [375, 5000]]) {
    assert.equal(scenePixelRatio('ultra', width, height, 2, 4096), 4096 / 5000);
  }
});

test('portrait view widens the vertical FOV while keeping an upper limit', () => {
  assert.equal(galleryFov(16 / 9), 62);
  const portrait = galleryFov(9 / 16);
  assert.ok(portrait > 73 && portrait < 74);
  assert.equal(galleryFov(1 / 3), 92);
});
