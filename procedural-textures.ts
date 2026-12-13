import * as THREE from 'three';

export type ProceduralMaterialMaps = {
  walnut: THREE.CanvasTexture;
  stoneColor: THREE.CanvasTexture;
  stoneBump: THREE.CanvasTexture;
  stoneRoughness: THREE.CanvasTexture;
  wallColor: THREE.CanvasTexture;
  wallBump: THREE.CanvasTexture;
  wallRoughness: THREE.CanvasTexture;
  brushedMetalBump: THREE.CanvasTexture;
  brushedMetalRoughness: THREE.CanvasTexture;
  brassBump: THREE.CanvasTexture;
  clothBump: THREE.CanvasTexture;
  dispose: () => void;
};

function makeSeededRandom(initialSeed: number) {
  let seed = initialSeed >>> 0;
  return () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
}

function tileTexture(
  canvas: HTMLCanvasElement,
  repeatX: number,
  repeatY: number,
  maxAnisotropy: number,
  srgb = false,
): THREE.CanvasTexture {
  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(repeatX, repeatY);
  texture.anisotropy = Math.min(4, maxAnisotropy);
  if (srgb) texture.colorSpace = THREE.SRGBColorSpace;
  texture.needsUpdate = true;
  return texture;
}

function smoothNoise2D(x: number, y: number, period: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const hash = (ix: number, iy: number) => {
    const wx = ((ix % period) + period) % period;
    const wy = ((iy % period) + period) % period;
    let h = Math.imul(wx * 374761393 + wy * 668265263 + seed * 1442695041, 1274126177) >>> 0;
    h = ((h ^ (h >>> 16)) * 2246822519) >>> 0;
    return ((h ^ (h >>> 13)) >>> 0) / 4294967295;
  };
  const a = hash(xi, yi);
  const b = hash(xi + 1, yi);
  const c = hash(xi, yi + 1);
  const d = hash(xi + 1, yi + 1);
  return (a + (b - a) * u) + ((c + (d - c) * u) - (a + (b - a) * u)) * v;
}

function tileableFbm(u: number, v: number, baseFreq: number, seed: number): number {
  let val = 0;
  let amp = 0.55;
  let freq = baseFreq;
  for (let o = 0; o < 3; o++) {
    val += smoothNoise2D(u * freq, v * freq, freq, seed + o * 97) * amp;
    freq *= 2;
    amp *= 0.45;
  }
  return val;
}

export function createProceduralMaps(maxAnisotropy: number): ProceduralMaterialMaps {
  const rand = makeSeededRandom(4219);
  const owned: THREE.CanvasTexture[] = [];

  // 1. Honed Architectural Slate-Terrazzo Stone (512x512, 2x2 large slabs with subtle mineral veining).
  // Designed for repeat (1, 1) with world-space UVs (1 UV unit = ~3.6m -> 1.8m architectural slabs).
  const stoneSize = 512;
  const stoneColorCanvas = document.createElement('canvas');
  const stoneBumpCanvas = document.createElement('canvas');
  const stoneRoughCanvas = document.createElement('canvas');
  stoneColorCanvas.width = stoneBumpCanvas.width = stoneRoughCanvas.width = stoneSize;
  stoneColorCanvas.height = stoneBumpCanvas.height = stoneRoughCanvas.height = stoneSize;

  const colorCtx = stoneColorCanvas.getContext('2d')!;
  const bumpCtx = stoneBumpCanvas.getContext('2d')!;
  const roughCtx = stoneRoughCanvas.getContext('2d')!;

  const colorImg = colorCtx.createImageData(stoneSize, stoneSize);
  const bumpImg = bumpCtx.createImageData(stoneSize, stoneSize);
  const roughImg = roughCtx.createImageData(stoneSize, stoneSize);
  const cData = colorImg.data;
  const bData = bumpImg.data;
  const rData = roughImg.data;

  const tiles = 2;
  const tileStep = stoneSize / tiles;
  const tileTone = [-4, 3, 2, -3];
  const tileRough = [174, 184, 178, 188];

  for (let y = 0; y < stoneSize; y++) {
    const v = y / stoneSize;
    const ty = (y / tileStep) | 0;
    const localY = y - ty * tileStep;
    const jointY = localY <= 1 || localY >= tileStep - 1;
    const chamferY = !jointY && (localY === 2 || localY === tileStep - 2);
    for (let x = 0; x < stoneSize; x++) {
      const u = x / stoneSize;
      const tx = (x / tileStep) | 0;
      const localX = x - tx * tileStep;
      const joint = jointY || localX <= 1 || localX >= tileStep - 1;
      const chamfer = !joint && (chamferY || localX === 2 || localX === tileStep - 2);
      const off = (y * stoneSize + x) * 4;

      if (joint) {
        // Fine dark recessed joint with subtle warm mineral grout
        cData[off] = 20; cData[off + 1] = 28; cData[off + 2] = 36; cData[off + 3] = 255;
        bData[off] = bData[off + 1] = bData[off + 2] = 70; bData[off + 3] = 255;
        rData[off] = rData[off + 1] = rData[off + 2] = 225; rData[off + 3] = 255;
      } else {
        const ti = ty * tiles + tx;
        const fbm = tileableFbm(u + ti * 0.17, v + ti * 0.23, 6, 311);
        const veinCoord = (u * 3.0 + v * 2.0 + fbm * 1.45) * Math.PI * 2;
        const vein = Math.pow(Math.max(0, 1.0 - Math.abs(Math.sin(veinCoord)) * 5.5), 2.0);
        const micro = (rand() - 0.5) * 3.5;
        const shade = tileTone[ti] + (fbm - 0.5) * 18 + vein * 14 + micro - (chamfer ? 6 : 0);

        // Honed slate-limestone base (balanced mid-dark albedo, never pitch black, never chalky)
        cData[off] = Math.max(0, Math.min(255, (52 + shade * 0.9) | 0));
        cData[off + 1] = Math.max(0, Math.min(255, (68 + shade) | 0));
        cData[off + 2] = Math.max(0, Math.min(255, (82 + shade * 1.05) | 0));
        cData[off + 3] = 255;

        const bVal = Math.max(0, Math.min(255, (132 + (fbm - 0.5) * 28 - vein * 12 - (chamfer ? 22 : 0)) | 0));
        bData[off] = bData[off + 1] = bData[off + 2] = bVal; bData[off + 3] = 255;

        // Calibrated honed roughness (0.66..0.78 -> soft architectural sheen, no blinding mirror streaks)
        const rVal = Math.max(0, Math.min(255, (tileRough[ti] + (0.5 - fbm) * 26 - vein * 16) | 0));
        rData[off] = rData[off + 1] = rData[off + 2] = rVal; rData[off + 3] = 255;
      }
    }
  }
  colorCtx.putImageData(colorImg, 0, 0);
  bumpCtx.putImageData(bumpImg, 0, 0);
  roughCtx.putImageData(roughImg, 0, 0);

  // 2. Architectural Fluted Acoustic Slate Wall (256x256, vertical micro-reeding + matte mineral plaster).
  const wallSize = 256;
  const wallColorCanvas = document.createElement('canvas');
  const wallBumpCanvas = document.createElement('canvas');
  const wallRoughCanvas = document.createElement('canvas');
  wallColorCanvas.width = wallBumpCanvas.width = wallRoughCanvas.width = wallSize;
  wallColorCanvas.height = wallBumpCanvas.height = wallRoughCanvas.height = wallSize;
  const wcCtx = wallColorCanvas.getContext('2d')!;
  const wbCtx = wallBumpCanvas.getContext('2d')!;
  const wrCtx = wallRoughCanvas.getContext('2d')!;
  const wcImg = wcCtx.createImageData(wallSize, wallSize);
  const wbImg = wbCtx.createImageData(wallSize, wallSize);
  const wrImg = wrCtx.createImageData(wallSize, wallSize);

  for (let y = 0; y < wallSize; y++) {
    const v = y / wallSize;
    const panelSeam = y <= 1 || y >= wallSize - 1;
    for (let x = 0; x < wallSize; x++) {
      const u = x / wallSize;
      const off = (y * wallSize + x) * 4;
      // 8 architectural vertical flutes per repeat
      const flutePhase = (u * 8) % 1;
      const flute = Math.sin(flutePhase * Math.PI);
      const groove = flutePhase < 0.08 || flutePhase > 0.92;
      const plaster = (tileableFbm(u, v, 8, 709) - 0.5) * 10;
      const tone = panelSeam ? -14 : groove ? -10 : (flute - 0.5) * 12 + plaster;

      wcImg.data[off] = Math.max(0, Math.min(255, (44 + tone * 0.85) | 0));
      wcImg.data[off + 1] = Math.max(0, Math.min(255, (58 + tone) | 0));
      wcImg.data[off + 2] = Math.max(0, Math.min(255, (72 + tone * 1.05) | 0));
      wcImg.data[off + 3] = 255;

      const bv = panelSeam ? 60 : groove ? 82 : Math.max(0, Math.min(255, (110 + flute * 72 + plaster) | 0));
      wbImg.data[off] = wbImg.data[off + 1] = wbImg.data[off + 2] = bv; wbImg.data[off + 3] = 255;

      const rv = groove || panelSeam ? 225 : Math.max(0, Math.min(255, (186 - flute * 22 + plaster) | 0));
      wrImg.data[off] = wrImg.data[off + 1] = wrImg.data[off + 2] = rv; wrImg.data[off + 3] = 255;
    }
  }
  wcCtx.putImageData(wcImg, 0, 0);
  wbCtx.putImageData(wbImg, 0, 0);
  wrCtx.putImageData(wrImg, 0, 0);

  // 3. Brushed architectural metal: smooth directional hairline polish (256x256).
  const metalSize = 256;
  const metalBumpCanvas = document.createElement('canvas');
  const metalRoughCanvas = document.createElement('canvas');
  metalBumpCanvas.width = metalRoughCanvas.width = metalSize;
  metalBumpCanvas.height = metalRoughCanvas.height = metalSize;
  const mbCtx = metalBumpCanvas.getContext('2d')!;
  const mrCtx = metalRoughCanvas.getContext('2d')!;
  const mbImg = mbCtx.createImageData(metalSize, metalSize);
  const mrImg = mrCtx.createImageData(metalSize, metalSize);
  for (let y = 0; y < metalSize; y++) {
    const rowBrush = (rand() - 0.5) * 20;
    const baseB = 128 + rowBrush;
    const baseR = 132 + rowBrush * 1.2;
    for (let x = 0; x < metalSize; x++) {
      const wave = Math.sin((x / metalSize) * Math.PI * 2 + y * 0.13) * 4;
      const micro = (rand() - 0.5) * 5;
      const off = (y * metalSize + x) * 4;
      const bv = Math.max(0, Math.min(255, (baseB + wave + micro) | 0));
      const rv = Math.max(0, Math.min(255, (baseR - wave + micro) | 0));
      mbImg.data[off] = mbImg.data[off + 1] = mbImg.data[off + 2] = bv; mbImg.data[off + 3] = 255;
      mrImg.data[off] = mrImg.data[off + 1] = mrImg.data[off + 2] = rv; mrImg.data[off + 3] = 255;
    }
  }
  mbCtx.putImageData(mbImg, 0, 0);
  mrCtx.putImageData(mrImg, 0, 0);

  // 4. Satin brass bump: fine directional satin polish lines.
  const brassCanvas = document.createElement('canvas');
  brassCanvas.width = brassCanvas.height = 128;
  const brassCtx = brassCanvas.getContext('2d')!;
  const brassImg = brassCtx.createImageData(128, 128);
  for (let y = 0; y < 128; y++) {
    const v = (120 + rand() * 16) | 0;
    for (let x = 0; x < 128; x++) {
      const off = (y * 128 + x) * 4;
      const m = Math.max(0, Math.min(255, v + (((rand() - 0.5) * 4) | 0)));
      brassImg.data[off] = brassImg.data[off + 1] = brassImg.data[off + 2] = m; brassImg.data[off + 3] = 255;
    }
  }
  brassCtx.putImageData(brassImg, 0, 0);

  // 5. Woven bookbinding cloth bump.
  const clothCanvas = document.createElement('canvas');
  clothCanvas.width = clothCanvas.height = 64;
  const clothCtx = clothCanvas.getContext('2d')!;
  const clothImg = clothCtx.createImageData(64, 64);
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      const off = (y * 64 + x) * 4;
      const v = 124 + (y % 4 === 0 ? 16 : -8) + (x % 4 === 0 ? 12 : -6);
      clothImg.data[off] = clothImg.data[off + 1] = clothImg.data[off + 2] = v; clothImg.data[off + 3] = 255;
    }
  }
  clothCtx.putImageData(clothImg, 0, 0);

  // Long, slightly wandering growth rings with fine open pores. Use a neutral
  // grain so the same map works with the warm oak and dark walnut finishes.
  const board = document.createElement('canvas');
  board.width = 512;
  board.height = 256;
  const wood = board.getContext('2d')!;
  const grain = wood.createImageData(board.width, board.height);
  for (let y = 0; y < board.height; y++) {
    for (let x = 0; x < board.width; x++) {
      const u = x / board.width, v = y / board.height;
      const warp = smoothNoise2D(u * 3, v * 3, 3, 73);
      const ring = 2 * Math.PI * (v * 18 + 1.7 * warp + 0.18 * Math.sin(u * 2 * Math.PI));
      const pores = smoothNoise2D(u * 12, v * 220, 12, 124);
      const tone = 202 + 24 * Math.sin(ring) + 12 * Math.sin(3 * ring) + 22 * (warp - 0.5)
        + 24 * (pores - 0.5) - 29 * Math.pow(pores, 6) + (rand() - 0.5) * 11;
      const off = (y * board.width + x) * 4;
      grain.data[off] = tone + 9;
      grain.data[off + 1] = tone;
      grain.data[off + 2] = tone - 8;
      grain.data[off + 3] = 255;
    }
  }
  wood.putImageData(grain, 0, 0);
  const walnut = tileTexture(board, 1, 1, maxAnisotropy, true);
  owned.push(walnut);
  const stoneColor = tileTexture(stoneColorCanvas, 1, 1, maxAnisotropy, true);
  const stoneBump = tileTexture(stoneBumpCanvas, 1, 1, maxAnisotropy);
  const stoneRoughness = tileTexture(stoneRoughCanvas, 1, 1, maxAnisotropy);
  const wallColor = tileTexture(wallColorCanvas, 24, 3, maxAnisotropy, true);
  const wallBump = tileTexture(wallBumpCanvas, 24, 3, maxAnisotropy);
  const wallRoughness = tileTexture(wallRoughCanvas, 24, 3, maxAnisotropy);
  const brushedMetalBump = tileTexture(metalBumpCanvas, 3, 3, maxAnisotropy);
  const brushedMetalRoughness = tileTexture(metalRoughCanvas, 3, 3, maxAnisotropy);
  const brassBump = tileTexture(brassCanvas, 3, 3, maxAnisotropy);
  const clothBump = tileTexture(clothCanvas, 4, 4, maxAnisotropy);
  owned.push(
    stoneColor, stoneBump, stoneRoughness,
    wallColor, wallBump, wallRoughness,
    brushedMetalBump, brushedMetalRoughness, brassBump, clothBump,
  );

  return {
    walnut,
    stoneColor,
    stoneBump,
    stoneRoughness,
    wallColor,
    wallBump,
    wallRoughness,
    brushedMetalBump,
    brushedMetalRoughness,
    brassBump,
    clothBump,
    dispose() {
      for (const tex of owned) tex.dispose();
    },
  };
}
