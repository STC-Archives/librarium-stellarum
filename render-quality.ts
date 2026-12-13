export const QUALITY_LABELS = { ultra: '超清', high: '高画质', balanced: '均衡', performance: '流畅节能' };
export type QualityPreset = keyof typeof QUALITY_LABELS;

export function initialQuality(saved: string | null, coarsePointer: boolean): QualityPreset {
  if (saved && Object.hasOwn(QUALITY_LABELS, saved)) return saved as QualityPreset;
  return coarsePointer ? 'balanced' : 'high';
}

/** Pixel budgets limit HDR and multisample buffers on large and scaled displays. */
export function scenePixelRatio(
  quality: QualityPreset, width: number, height: number, dpr: number, maxDimension: number,
) {
  const native = dpr || 1;
  const [target, pixels] = {
    ultra: [Math.min(4, Math.max(2, native * 1.5)), 12_000_000],
    high: [Math.min(3, native), 8_500_000],
    balanced: [Math.min(2, native), 5_500_000],
    performance: [Math.min(1, native), 4_000_000],
  }[quality];
  return Math.min(target, Math.sqrt(pixels / (width * height)), maxDimension / Math.max(width, height));
}

/** Keep a usable horizontal field of view on portrait screens. */
export function galleryFov(aspect: number) {
  return Math.min(92, Math.max(62, 360 / Math.PI * Math.atan(.42 / aspect)));
}
