import * as THREE from 'three';

const FONT = '"PingFang SC", "Microsoft YaHei", sans-serif';
const TAU = Math.PI * 2;

/** Every desk book uses one material. The top is the cover, the two narrow swatches
 * above it supply the pages and binding on the five remaining box faces. */
export function createDeskBookGeometry() {
  const geometry = new THREE.BoxGeometry();
  const { uv, normal } = geometry.attributes;
  for (let i = 0; i < uv.count; i++) {
    const cover = normal.getY(i) > 0;
    const cloth = normal.getX(i) < 0 || normal.getY(i) < 0;
    uv.setY(i, cover ? (2 + 356 * uv.getY(i)) / 376 : 1 - (cloth ? 12 : 4) / 376);
  }
  return geometry;
}

export function makeDeskCover(title: string, author: string, bg: string) {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 376;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ddd6c5';
  ctx.fillRect(0, 0, 256, 8);
  ctx.fillStyle = bg;
  ctx.fillRect(0, 8, 256, 368);
  ctx.strokeStyle = '#8be9df';
  ctx.lineWidth = 3;
  ctx.strokeRect(14, 30, 228, 332);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#8be9df';
  ctx.font = '12px monospace';
  ctx.fillText('ASTRAL ARCHIVE', 128, 64);
  ctx.fillStyle = '#edf5f2';
  ctx.font = `600 22px ${FONT}`;
  const lines = (title || '藏书').slice(0, 24).match(/.{1,8}/gu) ?? [title];
  lines.forEach((line, i) => ctx.fillText(line, 128, 152 + i * 32));
  if (author) {
    ctx.fillStyle = '#b4cbc8';
    ctx.font = `14px ${FONT}`;
    ctx.fillText(author.slice(0, 18), 128, 320, 210);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export const PLATE_WIDTH = 512;
export const PLATE_HEIGHT = 78;

export function paintNameplateAtlas(
  ctx: CanvasRenderingContext2D,
  entries: Array<{ label: string; sublabel: string; accent: string }>,
) {
  ctx.fillStyle = '#0b1922';
  ctx.fillRect(0, 0, PLATE_WIDTH, PLATE_HEIGHT * entries.length);
  entries.forEach((entry, idx) => {
    const oy = idx * PLATE_HEIGHT;
    ctx.fillStyle = entry.accent;
    ctx.strokeStyle = entry.accent;
    ctx.lineWidth = 2;
    ctx.strokeRect(2, oy + 2, PLATE_WIDTH - 4, PLATE_HEIGHT - 4);
    ctx.fillRect(10, oy + 8, 4, 62);
    ctx.font = 'bold 43px monospace';
    ctx.fillText(String(idx + 1).padStart(2, '0'), 26, oy + 53);
    ctx.fillRect(90, oy + 12, 2, 54);
    ctx.fillStyle = '#f3f7ee';
    ctx.font = `600 31px ${FONT}`;
    const title = Array.from(entry.label);
    ctx.fillText(title.length > 15 ? title.slice(0, 14).join('') + '…' : entry.label, 108, oy + 36, 392);
    ctx.fillStyle = entry.accent;
    ctx.font = `500 21px ${FONT}`;
    ctx.fillText(entry.sublabel, 108, oy + 64, 392);
  });
}

/** UV rectangles are per instance. Keep the original UVs for bump mapping. */
export function useAtlasRects(material: THREE.MeshBasicMaterial | THREE.MeshStandardMaterial) {
  material.customProgramCacheKey = () => 'instanced-atlas-rects-v1';
  material.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aUvRect;')
      .replace('#include <uv_vertex>', `#include <uv_vertex>
        vMapUv = aUvRect.xy + vMapUv * aUvRect.zw;
        #ifdef USE_EMISSIVEMAP
          vEmissiveMapUv = vMapUv;
        #endif`);
  };
}

// Each cell has a page swatch at the top (8 px), a cloth strip to the left
// (8 px) and a 56 x 184 spine. Inset the UVs to keep neighboring titles apart.
const CELL_W = 64;
const CELL_H = 192;

export function createVolumeGeometry(uvRects: Float32Array) {
  const geometry = new THREE.BoxGeometry();
  const { uv, normal } = geometry.attributes;
  for (let i = 0; i < uv.count; i++) {
    const u = uv.getX(i), v = uv.getY(i);
    if (normal.getZ(i) > 0) uv.setXY(i, (10 + 52 * u) / CELL_W, (2 + 180 * v) / CELL_H);
    else if (normal.getX(i)) uv.setXY(i, (2 + 4 * u) / CELL_W, (2 + 180 * v) / CELL_H);
    else uv.setXY(i, (2 + 60 * u) / CELL_W, 1 - (2 + 4 * v) / CELL_H);
  }
  geometry.setAttribute('aUvRect', new THREE.InstancedBufferAttribute(uvRects, 4));
  return geometry;
}

type Binding = {
  title: string;
  author: string;
  accent: string;
  bg: string;
  progress?: number;
  notes?: number;
};

function paintTitle(ctx: CanvasRenderingContext2D, item: Binding) {
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#fff9e8';
  const chars = Array.from(item.title.trim());
  const offset = item.author ? 6 : 0;
  if (/^[\p{Script=Han}]+$/u.test(item.title) && chars.length <= 8) {
    const size = Math.min(27, Math.floor(130 / chars.length));
    ctx.font = `600 ${size}px ${FONT}`;
    chars.forEach((ch, i) => ctx.fillText(ch, offset, (i + 0.5 - chars.length / 2) * size));
    ctx.rotate(Math.PI / 2);
  } else {
    ctx.rotate(Math.PI / 2);
    ctx.font = `600 23px ${FONT}`;
    ctx.fillText(chars.length > 14 ? chars.slice(0, 13).join('') + '…' : item.title, 0, -offset, 128);
  }
  if (item.author) {
    ctx.fillStyle = item.accent;
    ctx.font = `11px ${FONT}`;
    ctx.fillText(item.author.slice(0, 16), 0, 14, 126);
  }
}

/** A partial last chunk only allocates the rows it needs. The smaller cells
 * keep the mipmapped 128-volume atlas at 8 MiB while filtering distant text. */
export function buildSpineAtlas(entries: Binding[], decorative = false) {
  const cols = Math.min(entries.length, 16);
  const rows = Math.ceil(entries.length / cols);
  const canvas = document.createElement('canvas');
  // Give small collections extra glyph detail at arm's length without
  // exceeding the memory budget of a full 128-book atlas.
  const scale = !decorative && rows * cols <= 32 ? 2 : 1;
  canvas.width = cols * CELL_W * scale;
  canvas.height = rows * CELL_H * scale;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);
  const uvRects = new Float32Array(entries.length * 4);
  entries.forEach((item, i) => {
    const col = i % cols;
    const row = Math.floor(i / cols);
    uvRects.set([col / cols, 1 - (row + 1) / rows, 1 / cols, 1 / rows], i * 4);
    ctx.save();
    ctx.translate(col * CELL_W, row * CELL_H);
    ctx.fillStyle = decorative ? '#9d886e' : '#e1cfab';
    ctx.fillRect(0, 0, CELL_W, 8);
    ctx.fillStyle = item.bg;
    ctx.fillRect(0, 8, CELL_W, 184);
    ctx.translate(36, 100);
    // Curved binding highlights, darker joints and foil rules.
    const shade = ctx.createLinearGradient(-28, 0, 28, 0);
    shade.addColorStop(0, '#0009');
    shade.addColorStop(0.14, '#fff2');
    shade.addColorStop(0.38, '#fff0');
    shade.addColorStop(0.82, '#0001');
    shade.addColorStop(1, '#0009');
    ctx.fillStyle = shade;
    ctx.fillRect(-28, -92, 56, 184);

    ctx.fillStyle = item.accent;
    if (decorative) {
      // Decorative bindings are recessed, unlabelled and carry no reading marks.
      for (const y of [-69, 66]) {
        ctx.fillRect(-22, y, 44, 3);
        if (i % 3 !== 0) ctx.fillRect(-22, y + 6, 44, 1.5);
      }
      if (i % 2 === 0) {
        ctx.translate(0, -38);
        ctx.rotate(Math.PI / 4);
        ctx.fillRect(-5, -5, 10, 10);
      }
    } else {
      ctx.fillRect(-25, -75, 50, 6);
      ctx.fillRect(-25, 69, 50, 6);
      const progress = THREE.MathUtils.clamp(item.progress ?? 0, 0, 1);
      if (progress > 0) {
        ctx.fillStyle = '#0008';
        ctx.fillRect(-22, 78, 44, 7);
        ctx.fillStyle = progress >= 0.98 ? '#7ce8c2' : '#f4c26b';
        ctx.fillRect(-22, 78, Math.max(4, Math.round(44 * progress)), 7);
      }
      const notes = Math.min(5, item.notes ?? 0);
      ctx.fillStyle = '#ffe29a';
      for (let d = 0; d < notes; d++) {
        ctx.beginPath();
        ctx.arc((d - (notes - 1) / 2) * 9, -82, 3, 0, TAU);
        ctx.fill();
      }
      paintTitle(ctx, item);
    }
    ctx.restore();
  });
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return { texture, uvRects };
}
