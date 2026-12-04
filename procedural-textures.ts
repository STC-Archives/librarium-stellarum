import * as THREE from 'three';

export type ProceduralMaterialMaps = {
  stoneColor: THREE.CanvasTexture;
  stoneBump: THREE.CanvasTexture;
  stoneRoughness: THREE.CanvasTexture;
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

export function createProceduralMaps(maxAnisotropy: number): ProceduralMaterialMaps {
  const rand = makeSeededRandom(4219);
  const owned: THREE.CanvasTexture[] = [];

  // Stone deck: direct ImageData pixel fill avoids thousands of per-grain Canvas2D draw calls.
  const stoneSize = 256;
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

  const tiles = 4;
  const tileStep = stoneSize / tiles;
  const tileShades = new Int16Array(tiles * tiles);
  const tileRoughs = new Uint8Array(tiles * tiles);
  for (let i = 0; i < tiles * tiles; i++) {
    tileShades[i] = Math.floor((rand() - 0.5) * 14);
    tileRoughs[i] = Math.floor(124 + rand() * 44);
  }

  for (let y = 0; y < stoneSize; y++) {
    const ty = (y / tileStep) | 0;
    const localY = y - ty * tileStep;
    const jointY = localY <= 1 || localY >= tileStep - 1;
    for (let x = 0; x < stoneSize; x++) {
      const tx = (x / tileStep) | 0;
      const localX = x - tx * tileStep;
      const joint = jointY || localX <= 1 || localX >= tileStep - 1;
      const off = (y * stoneSize + x) * 4;
      if (joint) {
        cData[off] = 10; cData[off + 1] = 20; cData[off + 2] = 28; cData[off + 3] = 255;
        bData[off] = bData[off + 1] = bData[off + 2] = 50; bData[off + 3] = 255;
        rData[off] = rData[off + 1] = rData[off + 2] = 200; rData[off + 3] = 255;
      } else {
        const ti = ty * tiles + tx;
        const shade = tileShades[ti];
        const grain = ((rand() - 0.5) * 10) | 0;
        cData[off] = Math.max(0, Math.min(255, 23 + shade + grain));
        cData[off + 1] = Math.max(0, Math.min(255, 42 + shade + grain));
        cData[off + 2] = Math.max(0, Math.min(255, 53 + shade + grain));
        cData[off + 3] = 255;
        const bVal = Math.max(0, Math.min(255, 136 + grain * 3));
        bData[off] = bData[off + 1] = bData[off + 2] = bVal; bData[off + 3] = 255;
        const rVal = Math.max(0, Math.min(255, tileRoughs[ti] + grain * 2));
        rData[off] = rData[off + 1] = rData[off + 2] = rVal; rData[off + 3] = 255;
      }
    }
  }
  colorCtx.putImageData(colorImg, 0, 0);
  bumpCtx.putImageData(bumpImg, 0, 0);
  roughCtx.putImageData(roughImg, 0, 0);

  // Brushed architectural metal: single-pass horizontal scanline ImageData.
  const metalSize = 128;
  const metalBumpCanvas = document.createElement('canvas');
  const metalRoughCanvas = document.createElement('canvas');
  metalBumpCanvas.width = metalRoughCanvas.width = metalSize;
  metalBumpCanvas.height = metalRoughCanvas.height = metalSize;
  const mbCtx = metalBumpCanvas.getContext('2d')!;
  const mrCtx = metalRoughCanvas.getContext('2d')!;
  const mbImg = mbCtx.createImageData(metalSize, metalSize);
  const mrImg = mrCtx.createImageData(metalSize, metalSize);
  for (let y = 0; y < metalSize; y++) {
    const baseB = (112 + rand() * 34) | 0;
    const baseR = (96 + rand() * 48) | 0;
    for (let x = 0; x < metalSize; x++) {
      const streak = ((rand() - 0.5) * 14) | 0;
      const off = (y * metalSize + x) * 4;
      const bv = Math.max(0, Math.min(255, baseB + streak));
      const rv = Math.max(0, Math.min(255, baseR + streak));
      mbImg.data[off] = mbImg.data[off + 1] = mbImg.data[off + 2] = bv; mbImg.data[off + 3] = 255;
      mrImg.data[off] = mrImg.data[off + 1] = mrImg.data[off + 2] = rv; mrImg.data[off + 3] = 255;
    }
  }
  mbCtx.putImageData(mbImg, 0, 0);
  mrCtx.putImageData(mrImg, 0, 0);

  // Satin brass bump: finer horizontal polish lines.
  const brassCanvas = document.createElement('canvas');
  brassCanvas.width = brassCanvas.height = 64;
  const brassCtx = brassCanvas.getContext('2d')!;
  const brassImg = brassCtx.createImageData(64, 64);
  for (let y = 0; y < 64; y++) {
    const v = (118 + rand() * 22) | 0;
    for (let x = 0; x < 64; x++) {
      const off = (y * 64 + x) * 4;
      brassImg.data[off] = brassImg.data[off + 1] = brassImg.data[off + 2] = v; brassImg.data[off + 3] = 255;
    }
  }
  brassCtx.putImageData(brassImg, 0, 0);

  // Woven bookbinding cloth bump.
  const clothCanvas = document.createElement('canvas');
  clothCanvas.width = clothCanvas.height = 64;
  const clothCtx = clothCanvas.getContext('2d')!;
  const clothImg = clothCtx.createImageData(64, 64);
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 64; x++) {
      const off = (y * 64 + x) * 4;
      const v = 124 + (y % 4 === 0 ? 18 : -10) + (x % 4 === 0 ? 14 : -8);
      clothImg.data[off] = clothImg.data[off + 1] = clothImg.data[off + 2] = v; clothImg.data[off + 3] = 255;
    }
  }
  clothCtx.putImageData(clothImg, 0, 0);

  const stoneColor = tileTexture(stoneColorCanvas, 18, 18, maxAnisotropy, true);
  const stoneBump = tileTexture(stoneBumpCanvas, 18, 18, maxAnisotropy);
  const stoneRoughness = tileTexture(stoneRoughCanvas, 18, 18, maxAnisotropy);
  const brushedMetalBump = tileTexture(metalBumpCanvas, 4, 4, maxAnisotropy);
  const brushedMetalRoughness = tileTexture(metalRoughCanvas, 4, 4, maxAnisotropy);
  const brassBump = tileTexture(brassCanvas, 3, 3, maxAnisotropy);
  const clothBump = tileTexture(clothCanvas, 4, 4, maxAnisotropy);
  owned.push(stoneColor, stoneBump, stoneRoughness, brushedMetalBump, brushedMetalRoughness, brassBump, clothBump);

  return {
    stoneColor,
    stoneBump,
    stoneRoughness,
    brushedMetalBump,
    brushedMetalRoughness,
    brassBump,
    clothBump,
    dispose() {
      for (const tex of owned) tex.dispose();
    },
  };
}
