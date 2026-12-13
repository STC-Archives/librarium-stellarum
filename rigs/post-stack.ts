// post-stack.ts - pmndrs postprocessing 6.39.4 with three 0.180.0. Change the bloom threshold
// first: it must sit above every diffuse surface and below the emissives, or the whole frame
// glows. Pass dof only when something in the scene is genuinely meant to be out of focus.
//
// TONE MAPPING - this stack owns it. three applies renderer.toneMapping only while drawing to the
// canvas (WebGLRenderer sets NoToneMapping whenever _currentRenderTarget !== null, three 0.180
// src/renderers/WebGLRenderer.js) and every pass here draws into a render target, so a composited
// frame with the tone map left on the renderer comes out flat. Passing `toneMapping` therefore
// sets renderer.toneMapping = NoToneMapping and appends a ToneMappingEffect LAST in the final
// EffectPass - one tone map, applied once, at the end. Exposure still rides on
// renderer.toneMappingExposure: the effect shader includes three's <tonemapping_pars_fragment>,
// whose `toneMappingExposure` uniform the renderer sets on every material it refreshes. Set it
// before the first render; dispose() restores both values. Note: an SRGB scene.background is
// toneMapped=false on the canvas path, but it IS tone mapped here, so the sky reads a shade deeper.
import { HalfFloatType, UnsignedByteType, NoToneMapping, type Camera, type Scene, type WebGLRenderer } from 'three';
import {
  BloomEffect, DepthOfFieldEffect, EffectComposer, EffectPass, RenderPass, ToneMappingEffect,
  ToneMappingMode, VignetteEffect, type Effect
} from 'postprocessing';

const TONE_MAPPING_MODES = { ACESFilmic: ToneMappingMode.ACES_FILMIC, AgX: ToneMappingMode.AGX, Neutral: ToneMappingMode.NEUTRAL };

export type PostStackOptions = {
  renderer: WebGLRenderer; scene: Scene; camera: Camera;
  multisampling?: number;
  hdr?: boolean;
  bloom?: { threshold: number; strength: number; radius: number; levels?: number };
  /** Darkness 0..1; 0 disables the effect. */
  vignette?: number;
  dof?: { focusDistance: number; focusRange: number; bokehScale?: number } | null;
  toneMapping?: { mode: keyof typeof TONE_MAPPING_MODES; exposure: number } | null;
};

export function createPostStack({ renderer, scene, camera, multisampling = 0, hdr = true, bloom, vignette = 0, dof = null, toneMapping = null }: PostStackOptions) {
  const autoClear = renderer.autoClear;
  const composer = new EffectComposer(renderer, { frameBufferType: hdr ? HalfFloatType : UnsignedByteType, multisampling });
  composer.addPass(new RenderPass(scene, camera));
  const effects: { bloom?: BloomEffect; vignette?: VignetteEffect; dof?: DepthOfFieldEffect; toneMapping?: ToneMappingEffect } = {};
  if (bloom) {
    effects.bloom = new BloomEffect({
      luminanceThreshold: bloom.threshold,
      luminanceSmoothing: 0.08,
      intensity: bloom.strength,
      radius: bloom.radius,
      mipmapBlur: true,
      levels: bloom.levels ?? 6,
    });
  }
  if (vignette > 0) effects.vignette = new VignetteEffect({ offset: 0.35, darkness: vignette });
  if (dof) {
    effects.dof = new DepthOfFieldEffect(camera, {
      focusDistance: dof.focusDistance,
      focusRange: dof.focusRange,
      bokehScale: dof.bokehScale ?? 2,
      resolutionScale: 0.5
    });
  }
  const previous = { toneMapping: renderer.toneMapping, exposure: renderer.toneMappingExposure };
  if (toneMapping) {
    const mode = TONE_MAPPING_MODES[toneMapping.mode];
    if (mode === undefined) throw new RangeError(`Unknown tone mapping mode: ${toneMapping.mode}`);
    renderer.toneMapping = NoToneMapping;
    if (Number.isFinite(toneMapping.exposure)) renderer.toneMappingExposure = toneMapping.exposure;
    effects.toneMapping = new ToneMappingEffect({ mode }); // last in, last operator in the shader
  }
  const list: Effect[] = Object.values(effects);
  // One EffectPass merges the shaders; a pass per effect costs a full-screen blit each.
  if (list.length) composer.addPass(new EffectPass(camera, ...list));
  return {
    composer,
    effects,
    /** Call instead of renderer.render; dt drives the effects' own time uniforms. */
    render(dt: number) { composer.render(dt); },
    /** Call from the same ResizeObserver that resizes the renderer. */
    setSize(width: number, height: number) { composer.setSize(width, height); },
    dispose() {
      renderer.toneMapping = previous.toneMapping; renderer.toneMappingExposure = previous.exposure;
      renderer.autoClear = autoClear;
      composer.dispose(); // EffectPass owns and disposes its effects.
    }
  };
}
