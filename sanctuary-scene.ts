import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { createAssetPipeline } from './assets-loader';
import { createProceduralMaps, type ProceduralMaterialMaps } from './procedural-textures';
import {
  BOOKSHELVES,
  BUILDING,
  DESKS,
  FLOORS,
  KIOSKS,
  STAIR_FLIGHTS,
  STAIR_LANDINGS,
  STAIR_OPENINGS,
  type FloorIndex,
} from './architecture-layout';
import type { LibraryBook } from './library-contract';
import { EXHIBITS, type ExhibitRecord } from './exhibits';
import type { ElevatorState, SeatAnchor } from './fps-controller';

export type InteractableKind =
  | { kind: 'book'; book?: LibraryBook; exhibit?: ExhibitRecord; label: string; floor: FloorIndex; slotId: string; worldPos: THREE.Vector3 }
  | { kind: 'seat'; seat: SeatAnchor; label: string; floor: FloorIndex; deskBook?: LibraryBook }
  | { kind: 'elevator-call'; floor: FloorIndex; label: string }
  | { kind: 'elevator-floor'; targetFloor: FloorIndex; label: string }
  | { kind: 'kiosk'; label: string; floor: FloorIndex }
  | { kind: 'astrolabe'; label: string; floor: FloorIndex }
  | { kind: 'stargaze'; seat: SeatAnchor; label: string; floor: FloorIndex };
export type AmbiencePreset = 'night' | 'hearth' | 'cosmos';

type DeskBookEntry = {
  slotId: string;
  mesh: THREE.Mesh;
  baseY: number;
  pullAmount: number;
  book?: LibraryBook;
  worldPos: THREE.Vector3;
  materials: THREE.Material[];
};

type ShelfBookEntry = {
  chunkIndex: number;
  localIndex: number;
  slotId: string;
  book?: LibraryBook;
  exhibit?: ExhibitRecord;
  interactable: InteractableKind;
  anchorMatrix: THREE.Matrix4;
  localX: number;
  localY: number;
  baseLocalZ: number;
  thickness: number;
  height: number;
  depth: number;
  pullAmount: number;
  worldPos: THREE.Vector3;
};

type ShelfBookChunk = {
  bodyInstanced: THREE.InstancedMesh;
  spineInstanced: THREE.InstancedMesh;
  bodyMaterial: THREE.MeshStandardMaterial;
  spineMaterial: THREE.MeshStandardMaterial;
  spineGeometry: THREE.BufferGeometry;
  atlas: THREE.CanvasTexture;
  entries: ShelfBookEntry[];
};

type MergedBatch = {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
};

const TAU = Math.PI * 2;
const SPINE_PALETTE = ['#2b545e', '#324861', '#5a4332', '#3c4c47', '#5b3940', '#484d69', '#2b4a42', '#64543d'];
const UNIT_BOX = new THREE.BoxGeometry(1, 1, 1);

function makeFallbackCoverTexture(title: string, author: string, accent: string, bg: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 256;
  canvas.height = 360;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 256, 360);
  ctx.strokeStyle = accent;
  ctx.lineWidth = 3;
  ctx.strokeRect(14, 14, 228, 332);
  ctx.textAlign = 'center';
  ctx.fillStyle = accent;
  ctx.font = '12px monospace';
  ctx.fillText('ASTRAL ARCHIVE', 128, 48);
  ctx.fillStyle = '#edf5f2';
  ctx.font = '600 22px "PingFang SC", "Microsoft YaHei", sans-serif';
  const lines = (title || '藏书').slice(0, 24).match(/.{1,8}/gu) ?? [title];
  lines.forEach((line, i) => ctx.fillText(line, 128, 136 + i * 32));
  if (author) {
    ctx.fillStyle = '#b4cbc8';
    ctx.font = '14px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(author.slice(0, 18), 128, 304);
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/**
 * Draws all 15 shelf bay nameplates into one single 512x1200 CanvasTexture atlas
 * (15 rows of 512x80), eliminating 14 textures and 14 draw calls.
 */
function paintNameplateAtlas(
  ctx: CanvasRenderingContext2D,
  entries: Array<{ label: string; sublabel: string; accent: string }>,
) {
  const rowH = 80;
  const width = 512;
  ctx.fillStyle = '#0c1b24';
  ctx.fillRect(0, 0, width, rowH * entries.length);
  entries.forEach((entry, idx) => {
    const oy = idx * rowH;
    ctx.fillStyle = entry.accent;
    ctx.fillRect(14, oy + 14, 5, 52);
    ctx.fillStyle = '#eaf4f2';
    ctx.font = '600 26px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(entry.label.slice(0, 18), 32, oy + 42);
    ctx.fillStyle = entry.accent;
    ctx.font = '15px monospace';
    ctx.fillText(entry.sublabel.slice(0, 32), 32, oy + 66);
  });
}

/**
 * Packs up to 128 vertical book spines into one 1024x2048 CanvasTexture atlas
 * (16 columns x 8 rows, 64x256 per spine), cutting 720-book texture count from 1,440 to 1.
 */
function buildSpineAtlas(
  entries: Array<{ title: string; author: string; accent: string; bg: string; progress?: number; notes?: number }>,
): { texture: THREE.CanvasTexture; uvRects: Float32Array } {
  const cols = 16;
  const rows = 8;
  const maxSlots = cols * rows;
  const cellW = 64;
  const cellH = 256;
  const width = cols * cellW;
  const height = rows * cellH;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#1b3540';
  ctx.fillRect(0, 0, width, height);

  const uniqueCount = Math.min(entries.length, maxSlots);
  for (let i = 0; i < uniqueCount; i++) {
    const item = entries[i];
    const col = i % cols;
    const row = Math.floor(i / cols);
    const ox = col * cellW;
    const oy = row * cellH;

    ctx.fillStyle = item.bg;
    ctx.fillRect(ox, oy, cellW, cellH);
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fillRect(ox, oy, 6, cellH);
    ctx.fillStyle = 'rgba(0,0,0,0.25)';
    ctx.fillRect(ox + cellW - 7, oy, 7, cellH);
    ctx.fillStyle = item.accent;
    ctx.fillRect(ox + 5, oy + 16, cellW - 10, 6);
    ctx.fillRect(ox + 5, oy + cellH - 22, cellW - 10, 6);

    // Living personal imprint: golden bottom progress ribbon + luminous annotation pips
    const prog = THREE.MathUtils.clamp(item.progress ?? 0, 0, 1);
    if (prog > 0) {
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.fillRect(ox + 7, oy + cellH - 13, cellW - 14, 5);
      ctx.fillStyle = prog >= 0.98 ? '#7ce8c2' : '#f4c26b';
      ctx.fillRect(ox + 7, oy + cellH - 13, Math.max(4, Math.round((cellW - 14) * prog)), 5);
    }
    const noteCount = Math.min(5, Math.max(0, item.notes ?? 0));
    if (noteCount > 0) {
      ctx.fillStyle = '#ffe29a';
      for (let d = 0; d < noteCount; d++) {
        ctx.beginPath();
        ctx.arc(ox + 12 + d * 10, oy + 9, 2.6, 0, TAU);
        ctx.fill();
      }
    }

    ctx.save();
    ctx.translate(ox + cellW / 2, oy + cellH / 2);
    ctx.rotate(Math.PI / 2);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#edf5f2';
    ctx.font = '600 15px "PingFang SC", "Microsoft YaHei", sans-serif';
    const clean = item.title.length > 13 ? `${item.title.slice(0, 12)}…` : item.title;
    ctx.fillText(clean, 0, -4);
    if (item.author) {
      ctx.fillStyle = item.accent;
      ctx.font = '10px "PingFang SC", "Microsoft YaHei", sans-serif';
      ctx.fillText(item.author.slice(0, 12), 0, 14);
    }
    ctx.restore();
  }

  const uvRects = new Float32Array(entries.length * 4);
  const invCols = 1 / cols;
  const invRows = 1 / rows;
  const padU = 1 / width;
  const padV = 1 / height;
  for (let i = 0; i < entries.length; i++) {
    const slot = i % Math.max(1, uniqueCount);
    const col = slot % cols;
    const row = Math.floor(slot / cols);
    // Canvas Y=0 is top; WebGL texture V=1 is top (flipY = true default on CanvasTexture).
    const u0 = col * invCols + padU;
    const v0 = 1 - (row + 1) * invRows + padV;
    uvRects[i * 4] = u0;
    uvRects[i * 4 + 1] = v0;
    uvRects[i * 4 + 2] = invCols - padU * 2;
    uvRects[i * 4 + 3] = invRows - padV * 2;
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = false;
  texture.minFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  return { texture, uvRects };
}

/**
 * Builds an annular floor slab with rectangular cutouts for stair openings and elevator shafts.
 */
function buildFloorSlabGeometry(
  innerRadius: number,
  outerRadius: number,
  thickness: number,
  holes: Array<{ minX: number; maxX: number; minZ: number; maxZ: number }>,
): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  const segs = 96;
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * TAU;
    const x = Math.cos(a) * outerRadius;
    const y = Math.sin(a) * outerRadius;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  if (innerRadius > 0.1) {
    const hole = new THREE.Path();
    for (let i = segs; i >= 0; i--) {
      const a = (i / segs) * TAU;
      const x = Math.cos(a) * innerRadius;
      const y = Math.sin(a) * innerRadius;
      if (i === segs) hole.moveTo(x, y);
      else hole.lineTo(x, y);
    }
    shape.holes.push(hole);
  }
  for (const h of holes) {
    const hole = new THREE.Path();
    const yMin = -h.maxZ;
    const yMax = -h.minZ;
    hole.moveTo(h.minX, yMin);
    hole.lineTo(h.minX, yMax);
    hole.lineTo(h.maxX, yMax);
    hole.lineTo(h.maxX, yMin);
    hole.closePath();
    shape.holes.push(hole);
  }

  const geo = new THREE.ExtrudeGeometry(shape, { depth: thickness, bevelEnabled: false, steps: 1 });
  geo.rotateX(-Math.PI / 2);
  geo.translate(0, -thickness, 0);
  // ExtrudeGeometry uses raw world coordinates for top/bottom UVs; scale to ~3.6m per tile repeat.
  const uvAttr = geo.attributes.uv;
  if (uvAttr) {
    for (let i = 0; i < uvAttr.count; i++) {
      uvAttr.setXY(i, uvAttr.getX(i) * 0.28, uvAttr.getY(i) * 0.28);
    }
    uvAttr.needsUpdate = true;
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Simplifies heavy clearcoat MeshPhysicalMaterials from Blender exports into fast
 * MeshStandardMaterials and merges sub-meshes sharing the same material properties.
 */
function buildMergedGltfBatches(
  root: THREE.Object3D,
  maps: Pick<ProceduralMaterialMaps, 'brassBump' | 'brushedMetalBump' | 'brushedMetalRoughness'>,
  adjustMaterial?: (mat: THREE.MeshStandardMaterial, meshName: string) => void,
): MergedBatch[] {
  root.updateMatrixWorld(true);
  const buckets = new Map<string, { material: THREE.Material; geometries: THREE.BufferGeometry[] }>();

  root.traverse(node => {
    if (!(node instanceof THREE.Mesh) || !node.geometry) return;
    const srcMat = Array.isArray(node.material) ? node.material[0] : node.material;
    let stdMat: THREE.MeshStandardMaterial;
    if (srcMat instanceof THREE.MeshStandardMaterial) {
      stdMat = new THREE.MeshStandardMaterial({
        color: srcMat.color.clone(),
        roughness: srcMat.roughness,
        metalness: srcMat.metalness,
        emissive: srcMat.emissive.clone(),
        emissiveIntensity: srcMat.emissiveIntensity,
        map: srcMat.map,
        transparent: srcMat.transparent,
        opacity: srcMat.opacity,
        side: srcMat.side,
        depthWrite: srcMat.depthWrite,
      });
    } else {
      stdMat = new THREE.MeshStandardMaterial({ color: '#8ea3b0', roughness: 0.45, metalness: 0.2 });
    }
    adjustMaterial?.(stdMat, node.name);
    // Apply subtle procedural micro-surface detail to opaque non-textured GLTF metals & trims.
    if (!stdMat.map && !stdMat.transparent && stdMat.emissiveIntensity < 0.2) {
      if (stdMat.metalness > 0.6) {
        stdMat.bumpMap = maps.brassBump;
        stdMat.bumpScale = 0.008;
      } else if (stdMat.roughness < 0.72) {
        stdMat.bumpMap = maps.brushedMetalBump;
        stdMat.bumpScale = 0.006;
        stdMat.roughnessMap = maps.brushedMetalRoughness;
      }
    }
    const key = [
      stdMat.color.getHexString(),
      stdMat.roughness.toFixed(2),
      stdMat.metalness.toFixed(2),
      stdMat.emissive.getHexString(),
      stdMat.emissiveIntensity.toFixed(2),
      stdMat.transparent ? 'T' : 'O',
      stdMat.opacity.toFixed(2),
      stdMat.map?.uuid ?? '',
      stdMat.side,
    ].join('|');

    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { material: stdMat, geometries: [] };
      buckets.set(key, bucket);
    } else {
      stdMat.dispose();
    }

    const g = node.geometry.index ? node.geometry.toNonIndexed() : node.geometry.clone();
    g.applyMatrix4(node.matrixWorld);
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) {
      const count = g.attributes.position.count;
      g.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(count * 2), 2));
    }
    for (const attr of Object.keys(g.attributes)) {
      if (attr !== 'position' && attr !== 'normal' && attr !== 'uv') g.deleteAttribute(attr);
    }
    bucket.geometries.push(g);
  });

  const batches: MergedBatch[] = [];
  for (const { material, geometries } of buckets.values()) {
    if (geometries.length === 0) continue;
    const merged = mergeGeometries(geometries, false);
    for (const g of geometries) g.dispose();
    if (merged) batches.push({ geometry: merged, material });
  }
  return batches;
}

export function createSanctuaryScene({ renderer }: { renderer: THREE.WebGLRenderer }) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#04080e');
  scene.fog = new THREE.FogExp2('#050a10', 0.0028);

  const resources = new Set<{ dispose(): void }>();
  const colliderMeshes: THREE.Mesh[] = [];
  const colliderGeometries: THREE.BufferGeometry[] = [];
  const interactableMeshes: THREE.Object3D[] = [];
  const deskBooks: DeskBookEntry[] = [];
  const shelfBooks: ShelfBookEntry[] = [];
  const bookTextures = new Set<THREE.Texture>();

  const maps = createProceduralMaps(renderer.capabilities.getMaxAnisotropy());
  resources.add(maps);

  // Local HDR IBL loaded asynchronously after first frame so startup never blocks on synchronous PMREM baking.
  // RoomEnvironment is built lazily ONLY if the local HDR asset fails to load.
  const assets = createAssetPipeline(renderer);
  resources.add(assets);

  let currentAmbience: AmbiencePreset = 'night';
  let sceneDisposed = false;
  let nightEnv: THREE.Texture | null = null;
  let warmEnv: THREE.Texture | null = null;
  let fallbackEnv: THREE.WebGLRenderTarget | null = null;
  let warmEnvLoading = false;
  let onAssetReady: (() => void) | null = null;
  let envIdleHandle: number | null = null;

  function ensureFallbackEnv(): THREE.Texture {
    if (!fallbackEnv) {
      const pmrem = new THREE.PMREMGenerator(renderer);
      const room = new RoomEnvironment();
      fallbackEnv = pmrem.fromScene(room, 0.04);
      resources.add(fallbackEnv);
      room.dispose();
      pmrem.dispose();
    }
    return fallbackEnv.texture;
  }

  function startAsyncEnvironment() {
    envIdleHandle = null;
    if (sceneDisposed) return;
    void assets.loadEnvironment('assets/env/stellar-night.hdr').then(loaded => {
      if (sceneDisposed) return;
      if (loaded) {
        nightEnv = loaded.texture;
        if (currentAmbience !== 'hearth') {
          scene.environment = nightEnv;
          scene.environmentIntensity = currentAmbience === 'cosmos' ? 0.56 : 0.80;
          onAssetReady?.();
        }
      } else if (!scene.environment) {
        scene.environment = ensureFallbackEnv();
        scene.environmentIntensity = 0.65;
        onAssetReady?.();
      }
    });
  }
  if (typeof requestIdleCallback === 'function') {
    envIdleHandle = requestIdleCallback(() => startAsyncEnvironment(), { timeout: 250 });
  } else {
    envIdleHandle = window.setTimeout(startAsyncEnvironment, 60);
  }

  // Architectural PBR Palette (calibrated roughness/metalness + subtle micro-bump maps)
  const matConcrete = new THREE.MeshStandardMaterial({
    color: '#8ea0ae',
    map: maps.stoneColor,
    roughness: 0.72,
    metalness: 0.03,
    bumpMap: maps.stoneBump,
    bumpScale: 0.018,
    roughnessMap: maps.stoneRoughness,
    envMapIntensity: 0.65,
  });
  const matTitanium = new THREE.MeshStandardMaterial({
    color: '#9aaab8',
    roughness: 0.44,
    metalness: 0.42,
    bumpMap: maps.brushedMetalBump,
    bumpScale: 0.01,
    roughnessMap: maps.brushedMetalRoughness,
    envMapIntensity: 1.05,
  });
  const matCharcoal = new THREE.MeshStandardMaterial({
    color: '#8f9faa',
    map: maps.wallColor,
    roughness: 0.82,
    metalness: 0.08,
    bumpMap: maps.wallBump,
    bumpScale: 0.024,
    roughnessMap: maps.wallRoughness,
    envMapIntensity: 0.7,
  });
  const matBrass = new THREE.MeshStandardMaterial({
    color: '#d4aa6a',
    roughness: 0.24,
    metalness: 0.90,
    bumpMap: maps.brassBump,
    bumpScale: 0.008,
    envMapIntensity: 1.35,
  });
  const matGlass = new THREE.MeshStandardMaterial({
    color: '#98d2e0',
    roughness: 0.08,
    metalness: 0.14,
    transparent: true,
    opacity: 0.16,
    depthWrite: false,
    side: THREE.DoubleSide,
    envMapIntensity: 1.3,
  });
  const matPanoramaGlass = new THREE.MeshStandardMaterial({
    color: '#92cce2',
    roughness: 0.06,
    metalness: 0.1,
    transparent: true,
    opacity: 0.09,
    depthWrite: false,
    side: THREE.FrontSide,
    envMapIntensity: 1.25,
  });
  const matWarmLed = new THREE.MeshStandardMaterial({
    color: '#ffe5be',
    emissive: '#f0b264',
    emissiveIntensity: 1.55,
    roughness: 0.3,
  });
  const matCyanLed = new THREE.MeshStandardMaterial({
    color: '#a4f2ec',
    emissive: '#4dd4ce',
    emissiveIntensity: 1.48,
    roughness: 0.3,
  });
  const matPaper = new THREE.MeshStandardMaterial({ color: '#ddd6c5', roughness: 0.88, metalness: 0.0 });
  const matCollider = new THREE.MeshBasicMaterial({ visible: false });
  resources.add(matCollider);

  // Batch static world-space architectural boxes by (material + shadow flags) -> ~8 draw calls instead of ~500!
  type BatchKey = { material: THREE.Material; shadow: boolean; receive: boolean; geometries: THREE.BufferGeometry[] };
  const staticBatches = new Map<string, BatchKey>();
  const batchMat4 = new THREE.Matrix4();
  const batchPos = new THREE.Vector3();
  const batchQuat = new THREE.Quaternion();
  const batchEuler = new THREE.Euler();
  const batchScale = new THREE.Vector3();

  function pushColliderBox(
    w: number,
    h: number,
    d: number,
    worldMatrix: THREE.Matrix4,
  ) {
    const g = UNIT_BOX.clone();
    const scaleM = new THREE.Matrix4().makeScale(w, h, d);
    g.applyMatrix4(new THREE.Matrix4().multiplyMatrices(worldMatrix, scaleM));
    colliderGeometries.push(g);
  }

  function addStaticBox(
    material: THREE.Material,
    w: number,
    h: number,
    d: number,
    x: number,
    y: number,
    z: number,
    options?: { collide?: boolean; shadow?: boolean; receive?: boolean; rotY?: number; rotX?: number },
  ) {
    batchEuler.set(options?.rotX ?? 0, options?.rotY ?? 0, 0, 'XYZ');
    batchQuat.setFromEuler(batchEuler);
    batchPos.set(x, y, z);
    batchScale.set(w, h, d);
    batchMat4.compose(batchPos, batchQuat, batchScale);

    if (options?.collide) {
      const cg = UNIT_BOX.clone();
      cg.applyMatrix4(batchMat4);
      colliderGeometries.push(cg);
    }
    if (material === matCollider) return;

    const shadow = Boolean(options?.shadow);
    const receive = Boolean(options?.receive);
    const key = `${material.uuid}:${shadow ? 1 : 0}:${receive ? 1 : 0}`;
    let bucket = staticBatches.get(key);
    if (!bucket) {
      bucket = { material, shadow, receive, geometries: [] };
      staticBatches.set(key, bucket);
    }
    const g = UNIT_BOX.clone();
    g.applyMatrix4(batchMat4);
    bucket.geometries.push(g);
  }

  function addDynamicBox(
    parent: THREE.Object3D,
    material: THREE.Material,
    w: number,
    h: number,
    d: number,
    x: number,
    y: number,
    z: number,
    options?: { shadow?: boolean; receive?: boolean; rotY?: number; rotX?: number },
  ) {
    const mesh = new THREE.Mesh(UNIT_BOX, material);
    mesh.scale.set(w, h, d);
    mesh.position.set(x, y, z);
    if (options?.rotY) mesh.rotation.y = options.rotY;
    if (options?.rotX) mesh.rotation.x = options.rotX;
    if (options?.shadow) mesh.castShadow = true;
    if (options?.receive) mesh.receiveShadow = true;
    parent.add(mesh);
    return mesh;
  }

  // Lighting: crisp high-clarity architectural lighting (tight physical decay, zero indoor floodlight haze)
  const hemi = new THREE.HemisphereLight('#a8d0ee', '#182028', 0.58);
  scene.add(hemi);
  const keyLight = new THREE.DirectionalLight('#f4f7fc', 3.25);
  keyLight.position.set(16, 36, 14);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  keyLight.shadow.camera.near = 4;
  keyLight.shadow.camera.far = 78;
  keyLight.shadow.camera.left = -24;
  keyLight.shadow.camera.right = 24;
  keyLight.shadow.camera.top = 24;
  keyLight.shadow.camera.bottom = -24;
  keyLight.shadow.bias = -0.00035;
  keyLight.shadow.normalBias = 0.02;
  scene.add(keyLight);

  const warmAtriumLight = new THREE.PointLight('#ffd294', 75, 34, 2.0);
  warmAtriumLight.position.set(0, 4.4, 3.8);
  scene.add(warmAtriumLight);

  const coreGlowLight = new THREE.PointLight('#5ce0dc', 58, 30, 2.0);
  coreGlowLight.position.set(0, 10.6, 0);
  scene.add(coreGlowLight);
  // =========================================================================
  // 1. ARCHITECTURAL SHELL: 3 CONNECTED FLOORS + LOW-CEILING ENTRY VESTIBULE
  // =========================================================================
  const elevHole = {
    minX: BUILDING.elevator.x - BUILDING.elevator.width / 2 - 0.15,
    maxX: BUILDING.elevator.x + BUILDING.elevator.width / 2 + 0.15,
    minZ: BUILDING.elevator.z - BUILDING.elevator.depth / 2 - 0.15,
    maxZ: BUILDING.elevator.z + BUILDING.elevator.depth / 2 + 0.15,
  };

  for (const floor of FLOORS) {
    const openings = STAIR_OPENINGS.filter(o => o.floor === floor.index).map(o => ({
      minX: o.minX, maxX: o.maxX, minZ: o.minZ, maxZ: o.maxZ,
    }));
    if (floor.index > 0) openings.push(elevHole);

    const slabGeo = buildFloorSlabGeometry(
      floor.index === 0 ? 0 : floor.innerRadius,
      floor.outerRadius + 0.25,
      BUILDING.slabThickness,
      openings,
    );
    const slab = new THREE.Mesh(slabGeo, matConcrete);
    slab.position.y = floor.y;
    slab.castShadow = floor.index > 0;
    slab.receiveShadow = true;
    scene.add(slab);
    colliderMeshes.push(slab);

    if (floor.index === 0) {
      // 1F concentric brass astrolabe floor inlays & radial compass lines
      for (const r of [5.2, 9.8, 14.6]) {
        const inlay = new THREE.Mesh(new THREE.RingGeometry(r - 0.035, r + 0.035, 96), matBrass);
        inlay.rotation.x = -Math.PI / 2;
        inlay.position.y = 0.004;
        scene.add(inlay);
      }
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * TAU;
        if (Math.abs(Math.sin(a)) < 0.05 && Math.cos(a) < 0) continue; // skip vestibule path overlap
        addStaticBox(matBrass, 0.045, 0.006, 9.2, Math.sin(a) * 10.0, 0.003, -Math.cos(a) * 10.0, { rotY: -a });
      }
    } else {
      const fascia = new THREE.Mesh(
        new THREE.TorusGeometry(floor.innerRadius + 0.04, 0.075, 10, 84),
        matBrass,
      );
      fascia.rotation.x = Math.PI / 2;
      fascia.position.y = floor.y - 0.08;
      scene.add(fascia);

      const ledRing = new THREE.Mesh(
        new THREE.TorusGeometry(floor.innerRadius + 0.14, 0.022, 6, 84),
        matWarmLed,
      );
      ledRing.rotation.x = Math.PI / 2;
      ledRing.position.y = floor.y - BUILDING.slabThickness - 0.02;
      scene.add(ledRing);

      // Radial structural soffit beams under 2F & 3F slabs for architectural ceiling rhythm
      for (let i = 0; i < 12; i++) {
        const a = (i / 12) * TAU;
        const span = floor.outerRadius - floor.innerRadius - 0.6;
        const midR = floor.innerRadius + 0.3 + span / 2;
        const bx = Math.sin(a) * midR;
        const bz = -Math.cos(a) * midR;
        if (floor.index === 1 && bz > 15.0 && Math.abs(bx) < 4.2) continue;
        if (bz < -9.5 && Math.abs(bx) < 2.6) continue;
        addStaticBox(matTitanium, 0.24, 0.16, span, bx, floor.y - BUILDING.slabThickness - 0.08, bz, { rotY: -a, shadow: true, receive: true });
        addStaticBox(matBrass, 0.04, 0.03, span - 0.3, bx, floor.y - BUILDING.slabThickness - 0.17, bz, { rotY: -a });
      }
      const railSegs = 48;
      for (let i = 0; i < railSegs; i++) {
        const a0 = (i / railSegs) * TAU;
        const aMid = ((i + 0.5) / railSegs) * TAU;
        const x = Math.sin(aMid) * (floor.innerRadius + 0.14);
        const z = -Math.cos(aMid) * (floor.innerRadius + 0.14);
        if (z < -9.5 && Math.abs(x) < 2.2) continue;
        if (floor.index === 1 && Math.abs(z - BUILDING.skybridge2F.z) < 1.9) continue;

        const segLen = (TAU * (floor.innerRadius + 0.14)) / railSegs + 0.02;
        addStaticBox(matGlass, segLen, 1.05, 0.04, x, floor.y + 0.56, z, { rotY: -aMid, collide: true });
        addStaticBox(matBrass, segLen + 0.02, 0.05, 0.08, x, floor.y + 1.10, z, { rotY: -aMid });
        if (i % 3 === 0) {
          addStaticBox(
            matTitanium,
            0.06,
            1.12,
            0.08,
            Math.sin(a0) * (floor.innerRadius + 0.14),
            floor.y + 0.56,
            -Math.cos(a0) * (floor.innerRadius + 0.14),
            { rotY: -a0 },
          );
        }
      }
    }
  }

  // 2F Cross-Atrium Glass Skybridge
  const bridgeLen = BUILDING.skybridge2F.spanHalfX * 2;
  const bridgeW = BUILDING.skybridge2F.halfWidth * 2;
  addStaticBox(matConcrete, bridgeLen, 0.24, bridgeW, 0, BUILDING.skybridge2F.y - 0.12, BUILDING.skybridge2F.z, { collide: true, shadow: true, receive: true });
  for (const side of [-1, 1]) {
    const rz = BUILDING.skybridge2F.z + side * (BUILDING.skybridge2F.halfWidth - 0.04);
    addStaticBox(matBrass, bridgeLen, 0.06, 0.08, 0, BUILDING.skybridge2F.y + 1.08, rz);
    addStaticBox(matGlass, bridgeLen, 1.02, 0.04, 0, BUILDING.skybridge2F.y + 0.54, rz, { collide: true });
    addStaticBox(matWarmLed, bridgeLen - 1.0, 0.02, 0.03, 0, BUILDING.skybridge2F.y - 0.24, rz);
  }

  // Outer perimeter smooth cylindrical architectural wall (colliders stay on static boxes, visual wall is smooth)
  const wallSegs = 36;
  const wallR = BUILDING.outerRadius + 0.12;
  const segArc = (TAU * wallR) / wallSegs + 0.08;
  const vestOpenHalfAngle = Math.atan2(BUILDING.vestibule.halfWidth, wallR);
  // Smooth 1F-2F cylindrical wall leaving vestibule portal open around +Z (theta = PI in Three CylinderGeometry)
  const wallArcStart = Math.PI + vestOpenHalfAngle;
  const wallArcLen = TAU - vestOpenHalfAngle * 2;
  const smoothWallGeo = new THREE.CylinderGeometry(wallR - 0.18, wallR - 0.18, 10.8, 72, 1, true, wallArcStart, wallArcLen);
  const smoothWallMat = matCharcoal.clone();
  smoothWallMat.side = THREE.BackSide;
  const smoothWallMesh = new THREE.Mesh(smoothWallGeo, smoothWallMat);
  smoothWallMesh.position.y = 5.4;
  smoothWallMesh.receiveShadow = true;
  scene.add(smoothWallMesh);
  // Architectural dado & plinth brass/titanium bands along smooth perimeter wall
  for (const [bandY, bandH, bandMat] of [
    [0.14, 0.28, matTitanium],
    [1.15, 0.06, matBrass],
    [5.4, 0.36, matTitanium],
    [6.55, 0.06, matBrass],
  ] as const) {
    const bandGeo = new THREE.CylinderGeometry(wallR - 0.21, wallR - 0.21, bandH, 72, 1, true, wallArcStart, wallArcLen);
    const bandM = bandMat.clone();
    bandM.side = THREE.BackSide;
    const bandMesh = new THREE.Mesh(bandGeo, bandM);
    bandMesh.position.y = bandY;
    scene.add(bandMesh);
  }
  // Header wall above vestibule portal
  addStaticBox(matCharcoal, BUILDING.vestibule.halfWidth * 2 + 0.4, 10.8 - BUILDING.vestibule.ceilingY, 0.36, 0, BUILDING.vestibule.ceilingY + (10.8 - BUILDING.vestibule.ceilingY) / 2, wallR - 0.18, { collide: true });

  for (let i = 0; i < wallSegs; i++) {
    const a = ((i + 0.5) / wallSegs) * TAU;
    const x = Math.sin(a) * wallR;
    const z = -Math.cos(a) * wallR;
    const rotY = -a;
    const isVestibuleOpening = z > 17.8 && Math.abs(x) < BUILDING.vestibule.halfWidth + 0.2;

    if (!isVestibuleOpening) {
      addStaticBox(matCollider, segArc, 10.8, 0.36, x, 5.4, z, { rotY, collide: true });
    }

    addStaticBox(matTitanium, segArc, 0.85, 0.36, x, FLOORS[2].y + 0.425, z, { rotY, collide: true });
    addStaticBox(matPanoramaGlass, segArc, 5.4, 0.06, x, FLOORS[2].y + 3.55, z, { rotY, collide: true });
    addStaticBox(matTitanium, segArc, 0.5, 0.42, x, FLOORS[2].y + 6.5, z, { rotY });

    if (i % 3 === 0 && !isVestibuleOpening) {
      const rx = Math.sin(a) * (wallR - 0.34);
      const rz = -Math.cos(a) * (wallR - 0.34);
      addStaticBox(matTitanium, 0.48, BUILDING.wallHeight, 0.56, rx, BUILDING.wallHeight / 2, rz, { rotY, collide: true, shadow: true });
      addStaticBox(matBrass, 0.06, BUILDING.wallHeight - 1.2, 0.08, Math.sin(a) * (wallR - 0.64), BUILDING.wallHeight / 2, -Math.cos(a) * (wallR - 0.64), { rotY });
    }
  }

  // Entry Vestibule: coffered dark ceiling + recessed warm cove strips + portal arch framing
  const vest = BUILDING.vestibule;
  const vestLen = vest.zEnd - vest.zStart;
  const vestMidZ = (vest.zStart + vest.zEnd) / 2;
  addStaticBox(matConcrete, vest.halfWidth * 2 + 0.6, 0.36, vestLen + 1.2, 0, -0.18, vestMidZ, { collide: true, receive: true });
  addStaticBox(matTitanium, vest.halfWidth * 2 + 0.6, 0.28, vestLen + 0.6, 0, vest.ceilingY + 0.14, vestMidZ, { collide: true });
  // Coffered crossbeams & recessed side warm LED coves (replaces harsh giant glowing ceiling rectangle)
  for (let b = 0; b < 4; b++) {
    const bz = vest.zStart + 1.1 + b * ((vestLen - 2.2) / 3);
    addStaticBox(matCharcoal, vest.halfWidth * 2, 0.16, 0.28, 0, vest.ceilingY - 0.06, bz);
    addStaticBox(matBrass, vest.halfWidth * 1.9, 0.03, 0.05, 0, vest.ceilingY - 0.15, bz);
  }
  for (const side of [-1, 1]) {
    addStaticBox(matCharcoal, 0.36, vest.ceilingY + 0.2, vestLen + 0.4, side * (vest.halfWidth + 0.18), vest.ceilingY / 2, vestMidZ, { collide: true });
    addStaticBox(matWarmLed, 0.05, 0.04, vestLen - 1.0, side * (vest.halfWidth - 0.18), vest.ceilingY - 0.04, vestMidZ);
    addStaticBox(matBrass, 0.05, 0.05, vestLen - 0.8, side * (vest.halfWidth - 0.05), 0.95, vestMidZ);
    // Portal threshold pilasters framing the 1F atrium reveal
    addStaticBox(matTitanium, 0.44, vest.ceilingY + 0.2, 0.44, side * (vest.halfWidth - 0.02), vest.ceilingY / 2, vest.zStart + 0.15, { shadow: true });
    addStaticBox(matBrass, 0.08, vest.ceilingY - 0.2, 0.08, side * (vest.halfWidth - 0.24), vest.ceilingY / 2, vest.zStart + 0.15);
  }
  addStaticBox(matBrass, vest.halfWidth * 2 + 0.2, 0.12, 0.28, 0, vest.ceilingY - 0.06, vest.zStart + 0.15);
  addStaticBox(matTitanium, vest.halfWidth * 2 + 0.6, vest.ceilingY + 0.2, 0.36, 0, vest.ceilingY / 2, vest.zEnd + 0.18, { collide: true });
  // Vaulted Architectural Dome ribs merged into 1 single draw call
  const domeRibGeos: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU;
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(Math.sin(a) * wallR, BUILDING.wallHeight - 0.2, -Math.cos(a) * wallR),
      new THREE.Vector3(Math.sin(a) * 14.2, 21.4, -Math.cos(a) * 14.2),
      new THREE.Vector3(Math.sin(a) * 6.8, BUILDING.domePeakY, -Math.cos(a) * 6.8),
    ]);
    domeRibGeos.push(new THREE.TubeGeometry(curve, 24, 0.22, 8, false));
  }
  const mergedDomeRibs = mergeGeometries(domeRibGeos, false);
  for (const g of domeRibGeos) g.dispose();
  if (mergedDomeRibs) {
    const ribsMesh = new THREE.Mesh(mergedDomeRibs, matTitanium);
    ribsMesh.castShadow = true;
    ribsMesh.receiveShadow = true;
    scene.add(ribsMesh);
  }

  const oculusRing = new THREE.Mesh(new THREE.TorusGeometry(6.8, 0.22, 10, 64), matBrass);
  oculusRing.rotation.x = Math.PI / 2;
  oculusRing.position.y = BUILDING.domePeakY;
  scene.add(oculusRing);

  // =========================================================================
  // 2. REAL WALKABLE SWITCHBACK STAIRS (1F -> 2F West, 2F -> 3F East)
  // =========================================================================
  for (const landing of STAIR_LANDINGS) {
    const w = landing.maxX - landing.minX;
    const d = landing.maxZ - landing.minZ;
    addStaticBox(matConcrete, w, 0.24, d, (landing.minX + landing.maxX) / 2, landing.y - 0.12, (landing.minZ + landing.maxZ) / 2, { collide: true, shadow: true, receive: true });
    addStaticBox(matGlass, w, 1.05, 0.05, (landing.minX + landing.maxX) / 2, landing.y + 0.54, landing.minZ + 0.05, { collide: true });
    addStaticBox(matBrass, w, 0.05, 0.08, (landing.minX + landing.maxX) / 2, landing.y + 1.08, landing.minZ + 0.05);
  }

  for (const flight of STAIR_FLIGHTS) {
    const dz = flight.zEnd - flight.zStart;
    const dy = flight.yEnd - flight.yStart;
    const horizLen = Math.abs(dz);
    const slopeLen = Math.hypot(horizLen, dy);
    const stepD = horizLen / flight.steps;
    const stepH = dy / flight.steps;
    const dirZ = Math.sign(dz);

    for (let s = 0; s < flight.steps; s++) {
      const zPos = flight.zStart + dirZ * (s + 0.5) * stepD;
      const yPos = flight.yStart + (s + 0.5) * stepH;
      addStaticBox(matTitanium, flight.width - 0.08, stepH, stepD + 0.04, flight.xCenter, yPos, zPos, { receive: true });
      if (s % 3 === 0) {
        addStaticBox(matWarmLed, flight.width - 0.4, 0.015, 0.02, flight.xCenter, yPos + stepH * 0.45, zPos - dirZ * (stepD * 0.48));
      }
    }

    const pitchAngle = Math.atan2(dy, horizLen) * (dirZ > 0 ? -1 : 1);
    addStaticBox(
      matCollider,
      flight.width,
      0.24,
      slopeLen + 0.35,
      flight.xCenter,
      (flight.yStart + flight.yEnd) / 2 - 0.06,
      (flight.zStart + flight.zEnd) / 2,
      { rotX: pitchAngle, collide: true },
    );

    for (const side of [-1, 1]) {
      const sx = flight.xCenter + side * (flight.width / 2);
      addStaticBox(matTitanium, 0.09, 0.28, slopeLen + 0.2, sx, (flight.yStart + flight.yEnd) / 2 - 0.04, (flight.zStart + flight.zEnd) / 2, { rotX: pitchAngle });
      addStaticBox(matBrass, 0.05, 0.06, slopeLen + 0.2, sx, (flight.yStart + flight.yEnd) / 2 + 1.02, (flight.zStart + flight.zEnd) / 2, { rotX: pitchAngle });
      addStaticBox(matCollider, 0.08, 1.15, slopeLen + 0.2, sx, (flight.yStart + flight.yEnd) / 2 + 0.55, (flight.zStart + flight.zEnd) / 2, { rotX: pitchAngle, collide: true });
    }
  }

  // =========================================================================
  // 3. PANORAMIC GLASS ELEVATOR (NORTH ATRIUM, SMOOTH 1F <-> 2F <-> 3F)
  // =========================================================================
  const elev = BUILDING.elevator;
  const shaftH = FLOORS[2].y + 4.4;
  for (const sx of [-1, 1]) {
    addStaticBox(matTitanium, 0.18, shaftH, 0.22, elev.x + sx * (elev.width / 2 + 0.16), shaftH / 2, elev.z - elev.depth / 2 - 0.06);
    addStaticBox(matCyanLed, 0.03, shaftH - 0.8, 0.04, elev.x + sx * (elev.width / 2 + 0.05), shaftH / 2, elev.z - elev.depth / 2 + 0.02);
  }
  addStaticBox(matCollider, elev.width + 0.3, shaftH, 0.16, elev.x, shaftH / 2, elev.z - elev.depth / 2 - 0.14, { collide: true });
  for (const sx of [-1, 1]) {
    addStaticBox(matCollider, 0.16, shaftH, elev.depth + 0.3, elev.x + sx * (elev.width / 2 + 0.14), shaftH / 2, elev.z, { collide: true });
  }

  // Call posts (static visual)
  for (const floor of FLOORS) {
    addStaticBox(matTitanium, 0.22, 1.25, 0.18, elev.x + elev.width / 2 + 0.42, floor.y + 0.625, elev.z + elev.depth / 2 + 0.36);
  }

  // Flush all static architecture boxes into ~8 merged meshes!
  for (const bucket of staticBatches.values()) {
    if (bucket.geometries.length === 0) continue;
    const merged = mergeGeometries(bucket.geometries, false);
    for (const g of bucket.geometries) g.dispose();
    if (!merged) continue;
    const mesh = new THREE.Mesh(merged, bucket.material);
    mesh.castShadow = bucket.shadow;
    mesh.receiveShadow = bucket.receive;
    scene.add(mesh);
  }
  staticBatches.clear();

  // Elevator cabin group (moves smoothly on Y)
  const elevatorCabin = new THREE.Group();
  elevatorCabin.position.set(elev.x, FLOORS[0].y, elev.z);
  scene.add(elevatorCabin);

  const cabinFallback = new THREE.Group();
  addDynamicBox(cabinFallback, matConcrete, elev.width, 0.18, elev.depth, 0, -0.09, 0, { receive: true });
  addDynamicBox(cabinFallback, matBrass, elev.width + 0.06, 0.04, elev.depth + 0.06, 0, -0.01, 0);
  addDynamicBox(cabinFallback, matTitanium, elev.width + 0.06, 0.14, elev.depth + 0.06, 0, elev.cabinHeight, 0);
  addDynamicBox(cabinFallback, matGlass, elev.width - 0.2, elev.cabinHeight - 0.3, 0.03, 0, elev.cabinHeight / 2, -elev.depth / 2 + 0.05);
  elevatorCabin.add(cabinFallback);

  void assets.loadGltf('assets/models/elevator-cabin.glb').then(gltf => {
    if (!gltf) return;
    const batches = buildMergedGltfBatches(gltf.scene, maps);
    if (batches.length === 0) return;
    cabinFallback.visible = false;
    for (const batch of batches) {
      const m = new THREE.Mesh(batch.geometry, batch.material);
      m.receiveShadow = true;
      elevatorCabin.add(m);
    }
    onAssetReady?.();
  });

  // Interior floor selection buttons inside the cabin
  const btnGeo = new THREE.BoxGeometry(0.14, 0.22, 0.22);
  resources.add(btnGeo);
  for (const floor of FLOORS) {
    const btn = new THREE.Mesh(btnGeo, matCyanLed);
    btn.position.set(elev.width / 2 - 0.18, 1.05 + floor.index * 0.28, elev.depth / 2 - 0.36);
    btn.userData.interactable = {
      kind: 'elevator-floor',
      targetFloor: floor.index,
      label: `乘坐电梯前往 ${floor.label}`,
    } satisfies InteractableKind;
    elevatorCabin.add(btn);
    interactableMeshes.push(btn);
  }

  // Floor call buttons outside the elevator on 1F, 2F, 3F
  const callBtnGeo = new THREE.BoxGeometry(0.16, 0.26, 0.22);
  resources.add(callBtnGeo);
  for (const floor of FLOORS) {
    const callBtn = new THREE.Mesh(callBtnGeo, matCyanLed);
    callBtn.position.set(elev.x + elev.width / 2 + 0.42, floor.y + 1.08, elev.z + elev.depth / 2 + 0.46);
    callBtn.userData.interactable = {
      kind: 'elevator-call',
      floor: floor.index,
      label: `呼叫全景电梯至 ${floor.code}`,
    } satisfies InteractableKind;
    scene.add(callBtn);
    interactableMeshes.push(callBtn);
  }

  let elevatorY: number = FLOORS[0].y;
  let elevatorTargetFloor: FloorIndex = 0;
  let elevatorMoving = false;
  let onElevatorArrive: (() => void) | null = null;

  function callElevator(targetFloor: FloorIndex) {
    elevatorTargetFloor = targetFloor;
    elevatorMoving = Math.abs(FLOORS[targetFloor].y - elevatorY) > 0.02;
  }

  function getElevatorState(): ElevatorState {
    return {
      y: elevatorY,
      targetFloor: elevatorTargetFloor,
      moving: elevatorMoving,
      inside(pos: THREE.Vector3) {
        return (
          Math.abs(pos.x - elev.x) <= elev.width / 2 - 0.12 &&
          Math.abs(pos.z - elev.z) <= elev.depth / 2 - 0.12 &&
          Math.abs(pos.y - elevatorY) <= 1.25
        );
      },
    };
  }

  // =========================================================================
  // 4. CENTRAL ASTROLABE SCULPTURE & TIERED PLINTH
  // =========================================================================
  const plinth = new THREE.Mesh(new THREE.CylinderGeometry(3.45, 3.95, 0.44, 64), matCharcoal);
  plinth.position.set(0, 0.22, 0);
  plinth.receiveShadow = true;
  plinth.castShadow = true;
  scene.add(plinth);
  colliderMeshes.push(plinth);

  const plinthUpper = new THREE.Mesh(new THREE.CylinderGeometry(2.65, 3.0, 0.32, 64), matTitanium);
  plinthUpper.position.set(0, 0.60, 0);
  plinthUpper.receiveShadow = true;
  plinthUpper.castShadow = true;
  scene.add(plinthUpper);

  const plinthBrass = new THREE.Mesh(new THREE.TorusGeometry(3.52, 0.055, 10, 64), matBrass);
  plinthBrass.rotation.x = Math.PI / 2;
  plinthBrass.position.y = 0.44;
  scene.add(plinthBrass);

  const plinthUpperBrass = new THREE.Mesh(new THREE.TorusGeometry(2.68, 0.045, 10, 64), matBrass);
  plinthUpperBrass.rotation.x = Math.PI / 2;
  plinthUpperBrass.position.y = 0.77;
  scene.add(plinthUpperBrass);

  const plinthCove = new THREE.Mesh(new THREE.TorusGeometry(3.96, 0.024, 6, 64), matCyanLed);
  plinthCove.rotation.x = Math.PI / 2;
  plinthCove.position.y = 0.025;
  scene.add(plinthCove);
  // Interactive plinth trigger for pulsing the central astrolabe armillary rings
  const astrolabeHit = new THREE.Mesh(new THREE.CylinderGeometry(4.05, 4.1, 1.65, 24), matCollider);
  astrolabeHit.position.set(0, 0.85, 0);
  astrolabeHit.userData.interactable = {
    kind: 'astrolabe',
    floor: 0,
    label: '拨动中央浑天仪星环 (E / 点击)',
  } satisfies InteractableKind;
  scene.add(astrolabeHit);
  interactableMeshes.push(astrolabeHit);

  const starGroup = new THREE.Group();
  starGroup.position.set(0, 8.6, 0);
  scene.add(starGroup);

  // Custom Nebula Core Shader (eliminates harsh specular hotspots from point lights)
  const starCoreMat = new THREE.ShaderMaterial({
    uniforms: { time: { value: 0 }, cDeep: { value: new THREE.Color('#091c2a') }, cGlow: { value: new THREE.Color('#5ee2dc') }, cGold: { value: new THREE.Color('#e6b468') } },
    vertexShader: `varying vec3 vN; varying vec3 vView; varying vec3 vPos;
      void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); vView = normalize(-mv.xyz); vN = normalize(normalMatrix * normal); vPos = position; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform float time; uniform vec3 cDeep; uniform vec3 cGlow; uniform vec3 cGold; varying vec3 vN; varying vec3 vView; varying vec3 vPos;
      void main(){
        float ndotv = clamp(dot(normalize(vN), normalize(vView)), 0.0, 1.0);
        float fres = pow(1.0 - ndotv, 2.8);
        float lat = smoothstep(0.978, 0.996, abs(sin(vPos.y * 5.5)));
        float lon = smoothstep(0.982, 0.997, abs(sin(atan(vPos.z, vPos.x) * 6.0 + time * 0.12)));
        float grid = max(lat, lon) * 0.65;
        float swirl = 0.5 + 0.5 * sin(vPos.y * 3.2 - time * 0.45 + sin(vPos.x * 2.5) * 1.4);
        vec3 col = mix(cDeep, cGlow, swirl * 0.36 + fres * 0.78) + cGold * grid;
        gl_FragColor = vec4(col, 1.0);
      }`,
  });
  const hologramMat = new THREE.ShaderMaterial({
    uniforms: { time: { value: 0 }, color: { value: new THREE.Color('#7be8e2') } },
    vertexShader: `varying vec3 vNormal; varying vec3 vView; varying vec3 vPos;
      void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); vView = -mv.xyz; vNormal = normalize(normalMatrix * normal); vPos = position; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform float time; uniform vec3 color; varying vec3 vNormal; varying vec3 vView; varying vec3 vPos;
      void main(){
        float rim = pow(1.0 - abs(dot(normalize(vNormal), normalize(vView))), 2.6);
        float scan = pow(0.5 + 0.5 * sin(vPos.y * 12.0 - time * 1.4), 16.0);
        gl_FragColor = vec4(color * (0.32 + rim * 1.65 + scan * 0.42), 0.06 + rim * 0.42 + scan * 0.06);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  starGroup.add(new THREE.Mesh(new THREE.SphereGeometry(2.08, 48, 32), starCoreMat));
  starGroup.add(new THREE.Mesh(new THREE.SphereGeometry(2.32, 40, 28), hologramMat));

  const orbitalRings: THREE.Group[] = [];
  for (let i = 0; i < 4; i++) {
    const orbit = new THREE.Group();
    orbit.rotation.set(0.35 + i * 0.62, i * 0.78, i * 0.44);
    const radius = 2.85 + i * 0.52;
    const isCyan = i === 1;
    const torus = new THREE.Mesh(new THREE.TorusGeometry(radius, isCyan ? 0.024 : 0.042, 10, 96, isCyan ? TAU * 0.85 : TAU), isCyan ? matCyanLed : matBrass);
    torus.rotation.x = Math.PI / 2;
    orbit.add(torus);
    // Astrolabe node spheres along each brass armillary ring
    if (!isCyan) {
      const node = new THREE.Mesh(new THREE.SphereGeometry(0.11, 16, 12), matBrass);
      node.position.set(radius, 0, 0);
      orbit.add(node);
    }
    starGroup.add(orbit);
    orbitalRings.push(orbit);
  }
  let astrolabeBoost = 0;
  let astrolabeExtraAngle = 0;
  function pulseAstrolabe() {
    astrolabeBoost = Math.min(4.8, astrolabeBoost + 2.6);
  }

  // 3F Brass Observatory Telescope aimed at the ringed gas giant outside the dome
  const telescopeY = FLOORS[2].y;
  const telescopeGroup = new THREE.Group();
  telescopeGroup.position.set(6.8, telescopeY, -10.8);
  const planetLookWorld = new THREE.Vector3(78, 52, -135);
  const tripodCollar = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.22, 0.14, 16), matBrass);
  tripodCollar.position.y = 1.18;
  telescopeGroup.add(tripodCollar);
  for (let leg = 0; leg < 3; leg++) {
    const a = (leg / 3) * TAU + 0.35;
    const legMesh = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.042, 1.32, 10), matCharcoal);
    legMesh.position.set(Math.cos(a) * 0.28, 0.6, Math.sin(a) * 0.28);
    legMesh.rotation.z = Math.cos(a) * 0.34;
    legMesh.rotation.x = -Math.sin(a) * 0.34;
    telescopeGroup.add(legMesh);
  }
  const tubePivot = new THREE.Group();
  tubePivot.position.set(0, 1.38, 0);
  const tubeDir = planetLookWorld.clone().sub(new THREE.Vector3(6.8, telescopeY + 1.38, -10.8)).normalize();
  tubePivot.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), tubeDir);
  const mainTube = new THREE.Mesh(new THREE.CylinderGeometry(0.115, 0.075, 1.68, 20), matBrass);
  tubePivot.add(mainTube);
  const dewShield = new THREE.Mesh(new THREE.CylinderGeometry(0.132, 0.12, 0.28, 20), matTitanium);
  dewShield.position.y = 0.88;
  tubePivot.add(dewShield);
  const lensGlow = new THREE.Mesh(new THREE.CylinderGeometry(0.105, 0.105, 0.02, 16), matCyanLed);
  lensGlow.position.y = 1.01;
  tubePivot.add(lensGlow);
  const eyepiece = new THREE.Mesh(new THREE.CylinderGeometry(0.036, 0.045, 0.24, 12), matCharcoal);
  eyepiece.position.y = -0.92;
  tubePivot.add(eyepiece);
  telescopeGroup.add(tubePivot);
  scene.add(telescopeGroup);

  const telescopeHit = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 0.85, 1.9, 12), matCollider);
  telescopeHit.position.set(6.8, telescopeY + 0.95, -10.8);
  const gazeEye = new THREE.Vector3(6.8, telescopeY + 1.45, -10.8).addScaledVector(tubeDir, -0.95);
  telescopeHit.userData.interactable = {
    kind: 'stargaze',
    floor: 2,
    label: '通过黄铜望远镜观测星环巨行星 (E / 点击)',
    seat: {
      id: '3f-brass-telescope',
      label: '3F 黄铜天文望远镜 · 凝望星环巨行星',
      eye: gazeEye,
      look: planetLookWorld.clone(),
    },
  } satisfies InteractableKind;
  scene.add(telescopeHit);
  interactableMeshes.push(telescopeHit);

  // Deep space starfield & ringed gas giant outside 3F panoramic dome
  let seed = 9182;
  const rand = () => { seed = (Math.imul(1664525, seed) + 1013904223) >>> 0; return seed / 4294967296; };
  const starPts: number[] = [];
  for (let i = 0; i < 2000; i++) {
    const a = rand() * TAU;
    const c = -0.15 + rand() * 1.15;
    const r = 95 + rand() * 240;
    const s = Math.sqrt(Math.max(0, 1 - c * c));
    starPts.push(r * s * Math.sin(a), r * c, r * s * Math.cos(a));
  }
  const starFieldGeo = new THREE.BufferGeometry();
  starFieldGeo.setAttribute('position', new THREE.Float32BufferAttribute(starPts, 3));
  const starField = new THREE.Points(starFieldGeo, new THREE.PointsMaterial({ size: 0.45, color: '#cfe4f2', transparent: true, opacity: 0.88, depthWrite: false, fog: false }));
  scene.add(starField);

  const planetMat = new THREE.ShaderMaterial({
    vertexShader: `varying vec3 vN; varying vec3 vL; varying vec3 vV;
      void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); vV = normalize(-mv.xyz); vN = normalize(normalMatrix * normal); vL = position; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `varying vec3 vN; varying vec3 vL; varying vec3 vV; void main(){
      float sun = max(0.0, dot(normalize(vN), normalize(vec3(-0.85, 0.55, 0.45))));
      float rim = pow(1.0 - max(0.0, dot(normalize(vN), normalize(vV))), 3.2);
      float band = 0.85 + 0.15 * sin(vL.y * 0.48 + sin(vL.x * 0.18) * 1.5);
      vec3 nightCol = vec3(0.02, 0.04, 0.07);
      vec3 dayCol = mix(vec3(0.18, 0.34, 0.46), vec3(0.45, 0.58, 0.64), band);
      vec3 c = mix(nightCol, dayCol, pow(sun, 1.45)) + vec3(0.32, 0.66, 0.84) * rim * (0.25 + 0.75 * sun);
      gl_FragColor = vec4(c, 1.0);
    }`,
  });
  const planetGroup = new THREE.Group();
  planetGroup.position.set(78, 52, -135);
  const planet = new THREE.Mesh(new THREE.SphereGeometry(22, 48, 32), planetMat);
  planetGroup.add(planet);
  const ringMat = new THREE.ShaderMaterial({
    vertexShader: `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `varying vec2 vUv; void main(){
      float d = length(vUv - 0.5) * 2.0;
      float mask = smoothstep(0.54, 0.58, d) * (1.0 - smoothstep(0.94, 0.99, d));
      float gap = 1.0 - 0.65 * exp(-pow((d - 0.78) / 0.025, 2.0));
      float stripes = 0.75 + 0.25 * sin(d * 55.0);
      vec3 col = mix(vec3(0.35, 0.48, 0.58), vec3(0.72, 0.64, 0.52), stripes);
      gl_FragColor = vec4(col, mask * gap * 0.48);
    }`,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const planetRing = new THREE.Mesh(new THREE.RingGeometry(27, 46, 96), ringMat);
  planetRing.rotation.set(Math.PI * 0.42, 0.25, 0.18);
  planetGroup.add(planetRing);
  scene.add(planetGroup);

  // Subtle floating dust motes in the central atrium light shaft
  const moteCount = 160;
  const motePos = new Float32Array(moteCount * 3);
  for (let i = 0; i < moteCount; i++) {
    const a = rand() * TAU;
    const r = 1.4 + rand() * 8.2;
    motePos[i * 3] = Math.cos(a) * r;
    motePos[i * 3 + 1] = 1.2 + rand() * 14.5;
    motePos[i * 3 + 2] = Math.sin(a) * r;
  }
  const moteGeo = new THREE.BufferGeometry();
  moteGeo.setAttribute('position', new THREE.BufferAttribute(motePos, 3));
  const moteMat = new THREE.PointsMaterial({
    size: 0.065,
    color: '#e8d8b8',
    transparent: true,
    opacity: 0.42,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  const atriumMotes = new THREE.Points(moteGeo, moteMat);
  scene.add(atriumMotes);

  // Ground-contact AO decal texture for furniture & shelf grounding
  const aoCanvas = document.createElement('canvas');
  aoCanvas.width = aoCanvas.height = 64;
  const aoCtx = aoCanvas.getContext('2d')!;
  const aoGrad = aoCtx.createRadialGradient(32, 32, 4, 32, 32, 31);
  aoGrad.addColorStop(0, 'rgba(4, 8, 14, 0.52)');
  aoGrad.addColorStop(0.65, 'rgba(4, 8, 14, 0.22)');
  aoGrad.addColorStop(1, 'rgba(4, 8, 14, 0)');
  aoCtx.fillStyle = aoGrad;
  aoCtx.fillRect(0, 0, 64, 64);
  const aoTex = new THREE.CanvasTexture(aoCanvas);
  resources.add(aoTex);
  const aoMat = new THREE.MeshBasicMaterial({ map: aoTex, transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1 });
  const aoPlaneGeo = new THREE.PlaneGeometry(1, 1);
  resources.add(aoMat);
  resources.add(aoPlaneGeo);
  function addContactAo(w: number, d: number, x: number, y: number, z: number, rotY = 0) {
    const m = new THREE.Mesh(aoPlaneGeo, aoMat);
    m.scale.set(w, d, 1);
    m.position.set(x, y + 0.002, z);
    m.rotation.set(-Math.PI / 2, 0, rotY);
    scene.add(m);
  }
  // =========================================================================
  // 5. INSTANCED MODULAR BLENDER ASSETS: 15 BOOKSHELVES, 8 DESKS, 2 KIOSKS
  // =========================================================================
  const shelfAnchors: THREE.Group[] = [];
  const shelfFallbackMeshes: THREE.Object3D[] = [];

  for (const spec of BOOKSHELVES) {
    const anchor = new THREE.Group();
    anchor.name = spec.id;
    anchor.position.set(spec.x, spec.y, spec.z);
    anchor.rotation.y = spec.rotationY;
    anchor.updateMatrixWorld(true);
    scene.add(anchor);
    shelfAnchors.push(anchor);

    const colMat = new THREE.Matrix4().makeTranslation(0, 1.475, 0);
    pushColliderBox(2.62, 2.95, 0.66, new THREE.Matrix4().multiplyMatrices(anchor.matrixWorld, colMat));

    const fb = addDynamicBox(anchor, matTitanium, 2.6, 2.95, 0.56, 0, 1.475, -0.04, { receive: true });
    shelfFallbackMeshes.push(fb);
  }

  // Pack all 15 shelf nameplates into 1 atlas texture + 1 InstancedMesh, and all 15 trims into 1 InstancedMesh!
  const nameplateCanvas = document.createElement('canvas');
  nameplateCanvas.width = 512;
  nameplateCanvas.height = 80 * BOOKSHELVES.length;
  const nameplateCtx = nameplateCanvas.getContext('2d')!;
  const nameplateAtlas = new THREE.CanvasTexture(nameplateCanvas);
  nameplateAtlas.colorSpace = THREE.SRGBColorSpace;
  nameplateAtlas.generateMipmaps = false;
  nameplateAtlas.minFilter = THREE.LinearFilter;
  resources.add(nameplateAtlas);

  const plateUvRects = new Float32Array(BOOKSHELVES.length * 4);
  const invBayCount = 1 / BOOKSHELVES.length;
  for (let i = 0; i < BOOKSHELVES.length; i++) {
    plateUvRects[i * 4] = 0;
    plateUvRects[i * 4 + 1] = 1 - (i + 1) * invBayCount;
    plateUvRects[i * 4 + 2] = 1;
    plateUvRects[i * 4 + 3] = invBayCount;
  }
  const plateGeo = new THREE.PlaneGeometry(1.36, 0.17);
  plateGeo.setAttribute('aUvRect', new THREE.InstancedBufferAttribute(plateUvRects, 4));
  const plateMat = new THREE.MeshBasicMaterial({ map: nameplateAtlas });
  plateMat.customProgramCacheKey = () => 'instanced-nameplate-atlas-v2';
  plateMat.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec4 aUvRect;')
      .replace(
        '#include <uv_vertex>',
        '#include <uv_vertex>\n#ifdef USE_MAP\n  vMapUv = aUvRect.xy + MAP_UV * aUvRect.zw;\n#endif',
      );
  };
  resources.add(plateGeo);
  resources.add(plateMat);

  const nameplateInstanced = new THREE.InstancedMesh(plateGeo, plateMat, BOOKSHELVES.length);
  const trimGeo = new THREE.BoxGeometry(2.36, 0.022, 0.026);
  const trimMat = new THREE.MeshBasicMaterial({ color: '#ffffff' });
  resources.add(trimGeo);
  resources.add(trimMat);
  const trimInstanced = new THREE.InstancedMesh(trimGeo, trimMat, BOOKSHELVES.length);
  const plateOffsetMat = new THREE.Matrix4().makeTranslation(0, 2.84, 0.395);
  const trimOffsetMat = new THREE.Matrix4().makeTranslation(0, 2.73, 0.36);
  const instTempMat = new THREE.Matrix4();
  const trimTempColor = new THREE.Color('#3b6d72');
  shelfAnchors.forEach((anchor, i) => {
    instTempMat.multiplyMatrices(anchor.matrixWorld, plateOffsetMat);
    nameplateInstanced.setMatrixAt(i, instTempMat);
    instTempMat.multiplyMatrices(anchor.matrixWorld, trimOffsetMat);
    trimInstanced.setMatrixAt(i, instTempMat);
    trimInstanced.setColorAt(i, trimTempColor);
  });
  nameplateInstanced.instanceMatrix.needsUpdate = true;
  trimInstanced.instanceMatrix.needsUpdate = true;
  if (trimInstanced.instanceColor) trimInstanced.instanceColor.needsUpdate = true;
  scene.add(nameplateInstanced, trimInstanced);

  function mountInstancedBatches(batches: MergedBatch[], anchors: THREE.Object3D[], castShadow = false) {
    for (const batch of batches) {
      const inst = new THREE.InstancedMesh(batch.geometry, batch.material, anchors.length);
      inst.castShadow = castShadow;
      inst.receiveShadow = true;
      anchors.forEach((anchor, i) => {
        anchor.updateMatrixWorld(true);
        inst.setMatrixAt(i, anchor.matrixWorld);
      });
      inst.instanceMatrix.needsUpdate = true;
      inst.computeBoundingSphere();
      scene.add(inst);
    }
  }

  for (const spec of BOOKSHELVES) {
    addContactAo(3.1, 1.3, spec.x, spec.y, spec.z, spec.rotationY);
  }

  void assets.loadGltf('assets/models/sci-fi-bookshelf.glb').then(gltf => {
    if (!gltf) return;
    const batches = buildMergedGltfBatches(gltf.scene, maps, (mat, meshName) => {
      if (mat.emissiveIntensity > 1.0 || meshName.includes('Led') || meshName.includes('Strip')) {
        mat.emissiveIntensity = Math.min(mat.emissiveIntensity, 0.85);
      }
    });
    if (batches.length === 0) return;
    for (const fb of shelfFallbackMeshes) fb.visible = false;
    mountInstancedBatches(batches, shelfAnchors, true);
    onAssetReady?.();
  });

  // 1F & 3F Reading Desk Suites
  const deskAnchors: Array<{ group: THREE.Group; spec: typeof DESKS[number]; fallback: THREE.Group }> = [];
  const chairHitGeo = new THREE.BoxGeometry(0.88, 1.05, 0.88);
  resources.add(chairHitGeo);

  for (const spec of DESKS) {
    const group = new THREE.Group();
    group.name = spec.id;
    group.position.set(spec.x, spec.y, spec.z);
    group.rotation.y = spec.rotationY;
    group.updateMatrixWorld(true);
    scene.add(group);

    const colMat = new THREE.Matrix4().makeTranslation(0, 0.4, 0);
    pushColliderBox(1.92, 0.8, 0.96, new THREE.Matrix4().multiplyMatrices(group.matrixWorld, colMat));

    const chairHit = new THREE.Mesh(chairHitGeo, matCollider);
    chairHit.position.set(0.06, 0.55, 0.88);
    chairHit.userData.interactable = {
      kind: 'seat',
      floor: spec.floor,
      label: `入座阅读 · ${spec.label}`,
      seat: {
        id: spec.id,
        label: spec.label,
        eye: new THREE.Vector3(...spec.seatEye),
        look: new THREE.Vector3(...spec.seatLook),
      },
    } satisfies InteractableKind;
    group.add(chairHit);
    interactableMeshes.push(chairHit);

    const fb = new THREE.Group();
    addDynamicBox(fb, matTitanium, 1.9, 0.08, 0.92, 0, 0.74, 0, { receive: true });
    addDynamicBox(fb, matCharcoal, 0.56, 0.82, 0.56, 0.06, 0.42, 0.88);
    group.add(fb);
    addContactAo(2.6, 1.9, spec.x, spec.y, spec.z, spec.rotationY);
    // Add woven sanctuary area rug beneath each 1F reading desk cluster
    if (spec.floor === 0) {
      const rugMat = new THREE.MeshStandardMaterial({
        color: '#1b2836',
        roughness: 0.92,
        metalness: 0.02,
        bumpMap: maps.clothBump,
        bumpScale: 0.018,
      });
      resources.add(rugMat);
      const rug = new THREE.Mesh(new THREE.BoxGeometry(3.4, 0.012, 2.8), rugMat);
      rug.position.set(spec.x, 0.006, spec.z);
      rug.rotation.y = spec.rotationY;
      rug.receiveShadow = true;
      scene.add(rug);
      const rugBorder = new THREE.Mesh(new THREE.BoxGeometry(3.46, 0.008, 2.86), matBrass);
      rugBorder.position.set(spec.x, 0.004, spec.z);
      rugBorder.rotation.y = spec.rotationY;
      rugBorder.receiveShadow = true;
      scene.add(rugBorder);
    }
    deskAnchors.push({ group, spec, fallback: fb });
  }

  // 1F Human-scale reading lounge benches & standing brass floor lamps on the 4 diagonal axes
  const matWalnut = new THREE.MeshStandardMaterial({ color: '#4d2e1b', roughness: 0.46, metalness: 0.04, bumpMap: maps.brushedMetalBump, bumpScale: 0.008 });
  const matLeather = new THREE.MeshStandardMaterial({ color: '#6b3822', roughness: 0.64, metalness: 0.02, bumpMap: maps.clothBump, bumpScale: 0.016 });
  resources.add(matWalnut);
  resources.add(matLeather);
  for (const deg of [45, 135, 225, 315]) {
    const a = (deg * Math.PI) / 180;
    const bx = Math.sin(a) * 9.8;
    const bz = -Math.cos(a) * 9.8;
    const rotY = -a;
    const benchGroup = new THREE.Group();
    benchGroup.position.set(bx, 0, bz);
    benchGroup.rotation.y = rotY;
    scene.add(benchGroup);
    addDynamicBox(benchGroup, matWalnut, 1.85, 0.08, 0.62, 0, 0.36, 0, { shadow: true, receive: true });
    addDynamicBox(benchGroup, matLeather, 1.72, 0.09, 0.54, 0, 0.44, 0, { shadow: true, receive: true });
    addDynamicBox(benchGroup, matCharcoal, 0.08, 0.34, 0.52, -0.78, 0.17, 0, { shadow: true });
    addDynamicBox(benchGroup, matCharcoal, 0.08, 0.34, 0.52, 0.78, 0.17, 0, { shadow: true });
    // Standing brass torchiere floor lamp beside each bench
    const lampX = 1.28;
    const lampBase = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 0.04, 24), matBrass);
    lampBase.position.set(lampX, 0.02, 0);
    lampBase.receiveShadow = true;
    benchGroup.add(lampBase);
    const lampPole = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.024, 1.78, 12), matBrass);
    lampPole.position.set(lampX, 0.91, 0);
    lampPole.castShadow = true;
    benchGroup.add(lampPole);
    const lampShade = new THREE.Mesh(new THREE.CylinderGeometry(0.16, 0.24, 0.26, 24), matWarmLed);
    lampShade.position.set(lampX, 1.86, 0);
    benchGroup.add(lampShade);
    addContactAo(2.6, 1.1, bx, 0, bz, rotY);
    benchGroup.updateMatrixWorld(true);
    pushColliderBox(1.9, 0.55, 0.68, new THREE.Matrix4().multiplyMatrices(benchGroup.matrixWorld, new THREE.Matrix4().makeTranslation(0, 0.28, 0)));
  }

  void Promise.all([
    assets.loadGltf('assets/models/sci-fi-desk.glb'),
    assets.loadGltf('assets/models/quiet-pod.glb'),
  ]).then(([deskGltf, podGltf]) => {
    const adjustDeskMat = (mat: THREE.MeshStandardMaterial, meshName: string) => {
      if (mat.emissiveIntensity > 1.2 && meshName.includes('Holo')) {
        mat.emissiveIntensity = 0.65;
      } else if (mat.emissiveIntensity > 1.0) {
        mat.emissiveIntensity = 0.92;
      }
    };
    const floor1Desks = deskAnchors.filter(d => d.spec.floor !== 2);
    const floor3Pods = deskAnchors.filter(d => d.spec.floor === 2);

    if (deskGltf && floor1Desks.length > 0) {
      const batches = buildMergedGltfBatches(deskGltf.scene, maps, adjustDeskMat);
      if (batches.length > 0) {
        for (const d of floor1Desks) d.fallback.visible = false;
        mountInstancedBatches(batches, floor1Desks.map(d => d.group), true);
      }
    }
    const podSource = podGltf ?? deskGltf;
    if (podSource && floor3Pods.length > 0) {
      const batches = buildMergedGltfBatches(podSource.scene, maps, adjustDeskMat);
      if (batches.length > 0) {
        for (const d of floor3Pods) d.fallback.visible = false;
        mountInstancedBatches(batches, floor3Pods.map(d => d.group), true);
      }
    }
    onAssetReady?.();
  });

  // Holographic Search Kiosks on 1F & 2F
  const kioskAnchors: THREE.Group[] = [];
  const kioskFallbacks: THREE.Group[] = [];
  const kioskHitGeo = new THREE.BoxGeometry(1.36, 1.92, 0.96);
  resources.add(kioskHitGeo);

  for (const spec of KIOSKS) {
    const group = new THREE.Group();
    group.name = spec.id;
    group.position.set(spec.x, spec.y, spec.z);
    group.rotation.y = spec.rotationY;
    group.updateMatrixWorld(true);
    scene.add(group);
    kioskAnchors.push(group);

    const colMat = new THREE.Matrix4().makeTranslation(0, 0.92, 0);
    pushColliderBox(1.32, 1.85, 0.86, new THREE.Matrix4().multiplyMatrices(group.matrixWorld, colMat));

    const hit = new THREE.Mesh(kioskHitGeo, matCollider);
    hit.position.set(0, 0.96, 0);
    hit.userData.interactable = {
      kind: 'kiosk',
      floor: spec.floor,
      label: `打开 ${spec.label}（检索并光带导航）`,
    } satisfies InteractableKind;
    group.add(hit);
    interactableMeshes.push(hit);

    const fb = new THREE.Group();
    addDynamicBox(fb, matTitanium, 0.9, 1.1, 0.55, 0, 0.55, 0);
    addDynamicBox(fb, matCyanLed, 0.95, 0.5, 0.04, 0, 1.48, -0.18);
    group.add(fb);
    kioskFallbacks.push(fb);
  }

  void assets.loadGltf('assets/models/holo-kiosk.glb').then(gltf => {
    if (!gltf) return;
    const batches = buildMergedGltfBatches(gltf.scene, maps, mat => {
      if (mat.emissiveIntensity > 1.0) {
        mat.emissiveIntensity = 0.72;
        mat.opacity = 0.82;
      }
    });
    if (batches.length === 0) return;
    for (const fb of kioskFallbacks) fb.visible = false;
    mountInstancedBatches(batches, kioskAnchors, false);
    onAssetReady?.();
  });

  // =========================================================================
  // 6. PHYSICAL BOOKS: 4 FULL-COVER DESK BOOKS + CHUNKED 720-SLOT SPINE ATLASES
  // =========================================================================
  const bookSlotMap = new Map<string, { floor: FloorIndex; position: THREE.Vector3; label: string }>();
  const shelfBookChunks: ShelfBookChunk[] = [];
  let decorativeBooksInstanced: THREE.InstancedMesh | null = null;
  let decorativeBooksMaterial: THREE.Material | null = null;
  const SPINES_PER_ATLAS = 128;

  const bookTempMat = new THREE.Matrix4();
  const bookLocalMat = new THREE.Matrix4();
  const bookPos = new THREE.Vector3();
  const bookQuat = new THREE.Quaternion();
  const bookScale = new THREE.Vector3();

  function setShelfBookMatrix(entry: ShelfBookEntry) {
    const chunk = shelfBookChunks[entry.chunkIndex];
    if (!chunk) return;
    const z = entry.baseLocalZ + entry.pullAmount * 0.16;

    // Body box
    bookPos.set(entry.localX, entry.localY, z);
    bookScale.set(entry.thickness, entry.height, entry.depth);
    bookLocalMat.compose(bookPos, bookQuat, bookScale);
    bookTempMat.multiplyMatrices(entry.anchorMatrix, bookLocalMat);
    chunk.bodyInstanced.setMatrixAt(entry.localIndex, bookTempMat);

    // Outward spine label plane flush with +Z face of book
    bookPos.set(entry.localX, entry.localY, z + entry.depth * 0.5 + 0.0015);
    bookScale.set(entry.thickness * 0.96, entry.height * 0.96, 1);
    bookLocalMat.compose(bookPos, bookQuat, bookScale);
    bookTempMat.multiplyMatrices(entry.anchorMatrix, bookLocalMat);
    chunk.spineInstanced.setMatrixAt(entry.localIndex, bookTempMat);
  }

  function clearPhysicalBooks() {
    if (decorativeBooksInstanced) {
      decorativeBooksInstanced.removeFromParent();
      decorativeBooksInstanced.dispose();
      decorativeBooksInstanced = null;
    }
    if (decorativeBooksMaterial) {
      decorativeBooksMaterial.dispose();
      decorativeBooksMaterial = null;
    }
    for (const entry of deskBooks) {
      const idx = interactableMeshes.indexOf(entry.mesh);
      if (idx !== -1) interactableMeshes.splice(idx, 1);
      for (const m of entry.materials) m.dispose();
      entry.mesh.removeFromParent();
    }
    deskBooks.length = 0;

    for (const chunk of shelfBookChunks) {
      chunk.bodyInstanced.removeFromParent();
      chunk.bodyInstanced.dispose();
      chunk.spineInstanced.removeFromParent();
      chunk.spineInstanced.dispose();
      chunk.spineGeometry.dispose();
      chunk.spineMaterial.dispose();
      chunk.bodyMaterial.dispose();
      chunk.atlas.dispose();
    }
    shelfBookChunks.length = 0;
    shelfBooks.length = 0;

    for (const tex of bookTextures) tex.dispose();
    bookTextures.clear();
    bookSlotMap.clear();
  }

  function loadCoverIntoMaterial(url: string, material: THREE.MeshStandardMaterial) {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (sceneDisposed) return;
      const tex = new THREE.Texture(img);
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.needsUpdate = true;
      bookTextures.add(tex);
      material.map = tex;
      material.needsUpdate = true;
      onAssetReady?.();
    };
    img.src = url;
  }

  function buildInstancedShelfBooks(
    specs: Array<{
      slotId: string;
      anchor: THREE.Group;
      localX: number;
      localY: number;
      baseLocalZ: number;
      thickness: number;
      height: number;
      depth: number;
      title: string;
      author: string;
      accent: string;
      bg: string;
      progress?: number;
      notes?: number;
      book?: LibraryBook;
      exhibit?: ExhibitRecord;
      interactable: InteractableKind;
      worldPos: THREE.Vector3;
    }>,
  ) {
    if (specs.length === 0) return;

    const tempColor = new THREE.Color();
    for (let offset = 0; offset < specs.length; offset += SPINES_PER_ATLAS) {
      const slice = specs.slice(offset, offset + SPINES_PER_ATLAS);
      const chunkIndex = shelfBookChunks.length;
      const { texture, uvRects } = buildSpineAtlas(slice);

      const bodyMaterial = new THREE.MeshStandardMaterial({
        color: '#ffffff',
        roughness: 0.68,
        metalness: 0.04,
        bumpMap: maps.clothBump,
        bumpScale: 0.014,
      });

      const spineMaterial = new THREE.MeshStandardMaterial({
        map: texture,
        roughness: 0.52,
        metalness: 0.06,
        bumpMap: maps.clothBump,
        bumpScale: 0.012,
      });
      spineMaterial.customProgramCacheKey = () => 'instanced-spine-atlas-v2';
      spineMaterial.onBeforeCompile = shader => {
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nattribute vec4 aUvRect;')
          .replace(
            '#include <uv_vertex>',
            '#include <uv_vertex>\n#ifdef USE_MAP\n  vMapUv = aUvRect.xy + MAP_UV * aUvRect.zw;\n#endif',
          );
      };

      const spineGeometry = new THREE.PlaneGeometry(1, 1);
      spineGeometry.setAttribute('aUvRect', new THREE.InstancedBufferAttribute(uvRects, 4));

      const bodyInstanced = new THREE.InstancedMesh(UNIT_BOX, bodyMaterial, slice.length);
      bodyInstanced.receiveShadow = true;
      const spineInstanced = new THREE.InstancedMesh(spineGeometry, spineMaterial, slice.length);
      spineInstanced.receiveShadow = true;

      const chunkEntries: ShelfBookEntry[] = [];
      const chunk: ShelfBookChunk = {
        bodyInstanced,
        spineInstanced,
        bodyMaterial,
        spineMaterial,
        spineGeometry,
        atlas: texture,
        entries: chunkEntries,
      };
      shelfBookChunks.push(chunk);

      slice.forEach((s, localIndex) => {
        const entry: ShelfBookEntry = {
          chunkIndex,
          localIndex,
          slotId: s.slotId,
          book: s.book,
          exhibit: s.exhibit,
          interactable: s.interactable,
          anchorMatrix: s.anchor.matrixWorld.clone(),
          localX: s.localX,
          localY: s.localY,
          baseLocalZ: s.baseLocalZ,
          thickness: s.thickness,
          height: s.height,
          depth: s.depth,
          pullAmount: 0,
          worldPos: s.worldPos,
        };
        chunkEntries.push(entry);
        shelfBooks.push(entry);
        setShelfBookMatrix(entry);
        tempColor.set(s.bg);
        bodyInstanced.setColorAt(localIndex, tempColor);
      });

      bodyInstanced.instanceMatrix.needsUpdate = true;
      if (bodyInstanced.instanceColor) bodyInstanced.instanceColor.needsUpdate = true;
      spineInstanced.instanceMatrix.needsUpdate = true;
      bodyInstanced.computeBoundingSphere();
      spineInstanced.computeBoundingSphere();
      scene.add(bodyInstanced, spineInstanced);
    }
  }

  function populateLibraryBooks(books: LibraryBook[]) {
    clearPhysicalBooks();

    const COLLECTION_ACCENTS = ['#8be9df', '#e8be7d', '#b4a0e6', '#8cceac', '#e88799', '#7eb8ef'];
    const SLOTS_PER_BAY = 48;

    const bayAssignments: Array<{ colName: string; books: LibraryBook[]; accent: string; partLabel: string }> = [];
    const grouped = new Map<string, LibraryBook[]>();
    const collectionOrder: string[] = [];
    for (const book of books) {
      const col = book.collection || '个人藏书';
      if (!grouped.has(col)) {
        grouped.set(col, []);
        collectionOrder.push(col);
      }
      grouped.get(col)!.push(book);
    }
    collectionOrder.forEach((colName, colIdx) => {
      const colBooks = grouped.get(colName)!;
      const accent = COLLECTION_ACCENTS[colIdx % COLLECTION_ACCENTS.length];
      const chunks = Math.max(1, Math.ceil(colBooks.length / SLOTS_PER_BAY));
      for (let c = 0; c < chunks && bayAssignments.length < shelfAnchors.length; c++) {
        const slice = colBooks.slice(c * SLOTS_PER_BAY, (c + 1) * SLOTS_PER_BAY);
        const partLabel = chunks > 1 ? `${colName} (${c + 1}/${chunks})` : colName;
        bayAssignments.push({ colName: partLabel, books: slice, accent, partLabel: `${slice.length} / ${SLOTS_PER_BAY} 本馆藏` });
      }
    });

    const plateEntries = shelfAnchors.map((_, idx) => {
      const assigned = bayAssignments[idx];
      if (assigned) {
        trimTempColor.set(assigned.accent);
        trimInstanced.setColorAt(idx, trimTempColor);
        return { label: assigned.colName, sublabel: assigned.partLabel, accent: assigned.accent };
      }
      trimTempColor.set('#2c4b52');
      trimInstanced.setColorAt(idx, trimTempColor);
      return { label: `书廊 ${String(idx + 1).padStart(2, '0')}`, sublabel: 'AVAILABLE BAY · 空闲书架', accent: '#567c82' };
    });
    paintNameplateAtlas(nameplateCtx, plateEntries);
    nameplateAtlas.needsUpdate = true;
    if (trimInstanced.instanceColor) trimInstanced.instanceColor.needsUpdate = true;

    // 6A. Place 4 showcase books lying flat on 1F reading desks with full covers
    const showcaseBooks = books.slice(0, 4);
    showcaseBooks.forEach((book, idx) => {
      const deskEntry = deskAnchors[idx];
      if (!deskEntry) return;
      const bw = 0.24, bh = 0.042, bd = 0.33;
      const coverMat = new THREE.MeshStandardMaterial({
        map: makeFallbackCoverTexture(book.title, book.author, '#8be9df', SPINE_PALETTE[idx % SPINE_PALETTE.length]),
        roughness: 0.45,
        metalness: 0.08,
      });
      bookTextures.add(coverMat.map!);
      loadCoverIntoMaterial(book.coverUrl, coverMat);
      const spineMat = new THREE.MeshStandardMaterial({ color: SPINE_PALETTE[idx % SPINE_PALETTE.length], roughness: 0.55 });
      const mats = [matPaper, spineMat, coverMat, spineMat, matPaper, matPaper];
      const mesh = new THREE.Mesh(UNIT_BOX, mats);
      mesh.scale.set(bw, bh, bd);
      mesh.position.set(-0.34, 0.80, 0.08);
      mesh.rotation.y = 0.16;
      deskEntry.group.add(mesh);

      const worldPos = new THREE.Vector3();
      mesh.updateWorldMatrix(true, false);
      mesh.getWorldPosition(worldPos);
      const slotId = `desk-book-${book.id}`;
      mesh.userData.interactable = {
        kind: 'book',
        book,
        label: `阅读桌藏书《${book.title}》`,
        floor: 0,
        slotId,
        worldPos,
      } satisfies InteractableKind;
      interactableMeshes.push(mesh);
      deskBooks.push({ slotId, mesh, baseY: 0.80, pullAmount: 0, book, worldPos, materials: [coverMat, spineMat] });
      bookSlotMap.set(book.id, { floor: 0, position: worldPos.clone(), label: `${deskEntry.spec.label} · 《${book.title}》` });
    });

    // 6B. Place up to 720 upright volumes across 2F bays using 2 InstancedMeshes + 1 Spine Atlas
    const tierHeights = [1.26, 1.78, 0.74, 0.22];
    let globalIdx = 0;
    const shelfSpecs: Parameters<typeof buildInstancedShelfBooks>[0] = [];

    bayAssignments.forEach((bay, shelfIdx) => {
      const anchor = shelfAnchors[shelfIdx];
      anchor.updateMatrixWorld(true);
      bay.books.forEach((book, localIdx) => {
        const tier = Math.floor(localIdx / 12) % tierHeights.length;
        const slotInTier = localIdx % 12;
        const subBay = slotInTier < 6 ? -1 : 1;
        const subPos = slotInTier % 6;

        const thickness = THREE.MathUtils.clamp(0.036 + Math.log10(Math.max(10, book.pageCount)) * 0.013, 0.036, 0.068);
        const height = 0.34 + (globalIdx % 3) * 0.024;
        const depth = 0.26;
        const bg = SPINE_PALETTE[globalIdx % SPINE_PALETTE.length];
        const accent = bay.accent;
        globalIdx += 1;

        const localX = subBay * 0.62 + (subPos - 2.5) * 0.165;
        const localY = tierHeights[tier] + height / 2 + 0.025;
        const baseLocalZ = 0.16;
        const worldPos = new THREE.Vector3(localX, localY, baseLocalZ).applyMatrix4(anchor.matrixWorld);
        const slotId = `shelf-book-${book.id}`;
        const interactable: InteractableKind = {
          kind: 'book',
          book,
          label: `抽出《${book.title}》(${book.format.toUpperCase()} · ${book.pageCount}${book.format === 'epub' ? '章' : '页'})`,
          floor: 1,
          slotId,
          worldPos,
        };
        shelfSpecs.push({
          slotId,
          anchor,
          localX,
          localY,
          baseLocalZ,
          thickness,
          height,
          depth,
          title: book.title,
          author: book.author,
          accent,
          bg,
          progress: book.readingPage && book.pageCount > 0 ? book.readingPage / book.pageCount : 0,
          notes: book.annotationCount ?? 0,
          book,
          interactable,
          worldPos,
        });
        bookSlotMap.set(book.id, {
          floor: 1,
          position: worldPos.clone(),
          label: `2F ${bay.colName} · 《${book.title}》`,
        });
      });
    });

    // 6C. Curated exhibits fallback + muted decorative archive volumes so shelves feel like a real library
    const decorativeColors = ['#263a47', '#483028', '#2a3e38', '#462e36', '#35384d', '#4d412d'];
    const decorMatrices: THREE.Matrix4[] = [];
    const decorColors: THREE.Color[] = [];
    if (books.length === 0) {
      EXHIBITS.forEach((exhibit, idx) => {
        const anchor = shelfAnchors[idx % shelfAnchors.length];
        anchor.updateMatrixWorld(true);
        const thickness = 0.062, height = 0.38, depth = 0.27;
        const localX = -0.62;
        const localY = 1.26 + height / 2 + 0.025;
        const baseLocalZ = 0.18;
        const worldPos = new THREE.Vector3(localX, localY, baseLocalZ).applyMatrix4(anchor.matrixWorld);
        const slotId = `curated-${exhibit.id}`;
        const interactable: InteractableKind = {
          kind: 'book',
          exhibit,
          label: exhibit.document ? `抽出典藏《${exhibit.title}》（可阅读示例 PDF）` : `查看典藏《${exhibit.title}》`,
          floor: 1,
          slotId,
          worldPos,
        };
        shelfSpecs.push({
          slotId,
          anchor,
          localX,
          localY,
          baseLocalZ,
          thickness,
          height,
          depth,
          title: exhibit.title,
          author: exhibit.id,
          accent: exhibit.color,
          bg: '#162c38',
          exhibit,
          interactable,
          worldPos,
        });
      });
    }
    // Fill remaining open shelf bays with non-interactable decorative archive volumes
    const occupiedBays = books.length > 0 ? bayAssignments.length : 0;
    for (let sIdx = occupiedBays; sIdx < shelfAnchors.length; sIdx++) {
      const anchor = shelfAnchors[sIdx];
      anchor.updateMatrixWorld(true);
      const startSlot = books.length === 0 && sIdx < EXHIBITS.length ? 3 : 0;
      for (let slot = startSlot; slot < 36; slot++) {
        if ((sIdx * 13 + slot * 7) % 5 === 0) continue; // natural reading gaps
        const tier = Math.floor(slot / 12) % tierHeights.length;
        const slotInTier = slot % 12;
        const subBay = slotInTier < 6 ? -1 : 1;
        const subPos = slotInTier % 6;
        const thickness = 0.042 + ((sIdx + slot) % 3) * 0.009;
        const height = 0.31 + ((sIdx * 3 + slot) % 4) * 0.022;
        const depth = 0.25;
        const localX = subBay * 0.62 + (subPos - 2.5) * 0.165;
        const localY = tierHeights[tier] + height / 2 + 0.025;
        bookPos.set(localX, localY, 0.15);
        bookScale.set(thickness, height, depth);
        bookLocalMat.compose(bookPos, bookQuat, bookScale);
        decorMatrices.push(new THREE.Matrix4().multiplyMatrices(anchor.matrixWorld, bookLocalMat));
        decorColors.push(new THREE.Color(decorativeColors[(sIdx + slot) % decorativeColors.length]));
      }
    }
    if (decorMatrices.length > 0) {
      decorativeBooksMaterial = new THREE.MeshStandardMaterial({
        color: '#ffffff',
        roughness: 0.72,
        metalness: 0.05,
        bumpMap: maps.clothBump,
        bumpScale: 0.014,
      });
      decorativeBooksInstanced = new THREE.InstancedMesh(UNIT_BOX, decorativeBooksMaterial, decorMatrices.length);
      decorativeBooksInstanced.receiveShadow = true;
      decorativeBooksInstanced.name = 'decorative-archive-books';
      decorMatrices.forEach((m, i) => {
        decorativeBooksInstanced!.setMatrixAt(i, m);
        decorativeBooksInstanced!.setColorAt(i, decorColors[i]);
      });
      decorativeBooksInstanced.instanceMatrix.needsUpdate = true;
      if (decorativeBooksInstanced.instanceColor) decorativeBooksInstanced.instanceColor.needsUpdate = true;
      decorativeBooksInstanced.computeBoundingSphere();
      scene.add(decorativeBooksInstanced);
    }

    buildInstancedShelfBooks(shelfSpecs);
    onAssetReady?.();
  }

  populateLibraryBooks([]);

  let hoveredSlotId: string | null = null;
  let highlightedBookId: string | null = null;
  let time = 0;

  // Distance-culled raycast across regular interactables + instanced 2F books
  const nearWorldPos = new THREE.Vector3();
  const nearCandidates: THREE.Object3D[] = [];

  function pickInteractable(raycaster: THREE.Raycaster, origin: THREE.Vector3): InteractableKind | null {
    const maxDistSq = (raycaster.far + 1.8) * (raycaster.far + 1.8);
    nearCandidates.length = 0;
    for (const obj of interactableMeshes) {
      obj.getWorldPosition(nearWorldPos);
      if (nearWorldPos.distanceToSquared(origin) <= maxDistSq) {
        nearCandidates.push(obj);
      }
    }
    if (shelfBookChunks.length > 0 && Math.abs(origin.y - (FLOORS[1].y + 1.56)) < 3.4) {
      for (const chunk of shelfBookChunks) nearCandidates.push(chunk.bodyInstanced);
    }
    if (nearCandidates.length === 0) return null;

    const hits = raycaster.intersectObjects(nearCandidates, false);
    const hit = hits[0];
    if (!hit) return null;
    if (typeof hit.instanceId === 'number') {
      const chunk = shelfBookChunks.find(c => c.bodyInstanced === hit.object);
      if (chunk) return chunk.entries[hit.instanceId]?.interactable ?? null;
    }
    return (hit.object.userData.interactable as InteractableKind | undefined) ?? null;
  }

  function setAmbience(preset: AmbiencePreset) {
    currentAmbience = preset;
    const warm = preset === 'hearth';
    if (warm && !warmEnv && !warmEnvLoading) {
      warmEnvLoading = true;
      void assets.loadEnvironment('assets/env/stellar-warm.hdr').then(loaded => {
        if (!loaded) return;
        warmEnv = loaded.texture;
        if (currentAmbience === 'hearth') {
          scene.environment = warmEnv;
          scene.environmentIntensity = 0.88;
          onAssetReady?.();
        }
      });
    }
    const preferred = warm ? warmEnv : nightEnv;
    scene.environment = preferred ?? (fallbackEnv ? fallbackEnv.texture : null);
    if (preset === 'hearth') {
      scene.background = new THREE.Color('#090705');
      (scene.fog as THREE.FogExp2).color.set('#0b0806');
      scene.environmentIntensity = preferred ? 0.88 : 0.60;
      hemi.color.set('#f4cfa8');
      hemi.groundColor.set('#2c221b');
      hemi.intensity = 0.62;
      keyLight.color.set('#ffdfb0');
      keyLight.intensity = 3.1;
      warmAtriumLight.intensity = 105;
      coreGlowLight.color.set('#f0be7a');
      coreGlowLight.intensity = 62;
      matCyanLed.emissive.set('#eab974');
      starField.material.opacity = 0.72;
    } else if (preset === 'cosmos') {
      scene.background = new THREE.Color('#02040a');
      (scene.fog as THREE.FogExp2).color.set('#03060d');
      scene.environmentIntensity = preferred ? 0.56 : 0.45;
      hemi.color.set('#7aaee0');
      hemi.groundColor.set('#0e141c');
      hemi.intensity = 0.36;
      keyLight.color.set('#c6dcf6');
      keyLight.intensity = 2.25;
      warmAtriumLight.intensity = 92;
      coreGlowLight.color.set('#4ad8e8');
      coreGlowLight.intensity = 72;
      matCyanLed.emissive.set('#44d8e4');
      starField.material.opacity = 1.0;
    } else {
      scene.background = new THREE.Color('#04080e');
      (scene.fog as THREE.FogExp2).color.set('#050a10');
      scene.environmentIntensity = preferred ? 0.80 : 0.60;
      hemi.color.set('#a8d0ee');
      hemi.groundColor.set('#182028');
      hemi.intensity = 0.58;
      keyLight.color.set('#f4f7fc');
      keyLight.intensity = 3.25;
      warmAtriumLight.intensity = 75;
      coreGlowLight.color.set('#5ce0dc');
      coreGlowLight.intensity = 58;
      matCyanLed.emissive.set('#4dd4ce');
      starField.material.opacity = 0.88;
    }
  }

  function setWarm(warm: boolean) {
    setAmbience(warm ? 'hearth' : 'night');
  }

  function setShadowsEnabled(enabled: boolean) {
    keyLight.castShadow = enabled;
  }

  function update(dt: number, paused: boolean): boolean {
    let dirty = false;

    const targetY = FLOORS[elevatorTargetFloor].y;
    const dy = targetY - elevatorY;
    if (Math.abs(dy) > 0.004) {
      const step = Math.sign(dy) * Math.min(Math.abs(dy), BUILDING.elevator.speed * dt);
      elevatorY += step;
      elevatorCabin.position.y = elevatorY;
      elevatorMoving = Math.abs(targetY - elevatorY) > 0.004;
      if (!elevatorMoving) {
        elevatorY = targetY;
        elevatorCabin.position.y = elevatorY;
        onElevatorArrive?.();
      }
      dirty = true;
    } else {
      elevatorMoving = false;
    }

    for (const item of deskBooks) {
      const isHovered = item.slotId === hoveredSlotId;
      const isTargeted = highlightedBookId !== null && item.book?.id === highlightedBookId;
      const want = isHovered ? 1 : isTargeted ? 0.88 + 0.12 * Math.sin(time * 5.0) : 0;
      if (isTargeted || Math.abs(item.pullAmount - want) > 0.005) {
        item.pullAmount += (want - item.pullAmount) * Math.min(1, dt * 12);
        item.mesh.position.y = item.baseY + item.pullAmount * 0.06;
        dirty = true;
      }
    }

    const dirtyChunks = new Set<number>();
    for (const item of shelfBooks) {
      const isHovered = item.slotId === hoveredSlotId;
      const isTargeted = highlightedBookId !== null && item.book?.id === highlightedBookId;
      const want = isHovered ? 1 : isTargeted ? 0.88 + 0.12 * Math.sin(time * 5.0) : 0;
      if (isTargeted || Math.abs(item.pullAmount - want) > 0.005) {
        item.pullAmount += (want - item.pullAmount) * Math.min(1, dt * 12);
        setShelfBookMatrix(item);
        dirtyChunks.add(item.chunkIndex);
        dirty = true;
      }
    }
    for (const chunkIdx of dirtyChunks) {
      const chunk = shelfBookChunks[chunkIdx];
      if (!chunk) continue;
      chunk.bodyInstanced.instanceMatrix.needsUpdate = true;
      chunk.spineInstanced.instanceMatrix.needsUpdate = true;
    }

    if (astrolabeBoost > 0.01 && dt > 0) {
      astrolabeExtraAngle += astrolabeBoost * dt;
      astrolabeBoost *= Math.exp(-dt * 1.15);
      if (astrolabeBoost < 0.01) astrolabeBoost = 0;
      const baseCore = currentAmbience === 'cosmos' ? 72 : currentAmbience === 'hearth' ? 62 : 58;
      coreGlowLight.intensity = baseCore + astrolabeBoost * 16;
      dirty = true;
    }

    if (!paused && dt > 0) {
      time += dt;
      starCoreMat.uniforms.time.value = time;
      hologramMat.uniforms.time.value = time;
      orbitalRings.forEach((orbit, i) => {
        orbit.rotation.y = i * 0.8 + time * (0.06 + i * 0.03) + astrolabeExtraAngle * (0.75 + i * 0.35);
      });
      starField.rotation.y = time * 0.004;
      planet.rotation.y = time * 0.012;
      atriumMotes.rotation.y = time * 0.018;
      dirty = true;
    }

    return dirty;
  }

  return {
    scene,
    assets,
    colliderMeshes,
    colliderGeometries,
    interactableMeshes,
    pickInteractable,
    getElevatorState,
    callElevator,
    setOnElevatorArrive(cb: () => void) { onElevatorArrive = cb; },
    setOnAssetReady(cb: () => void) { onAssetReady = cb; },
    setHoveredSlot(slotId: string | null) { hoveredSlotId = slotId; },
    setHighlightedBook(bookId: string | null) { highlightedBookId = bookId; },
    getShelfCapacity() { return shelfAnchors.length * 48; },
    populateLibraryBooks,
    getBookLocation(bookId: string) { return bookSlotMap.get(bookId) ?? null; },
    setAmbience,
    pulseAstrolabe,
    setWarm,
    setShadowsEnabled,
    update,
    dispose() {
      sceneDisposed = true;
      if (envIdleHandle !== null) {
        if (typeof cancelIdleCallback === 'function') cancelIdleCallback(envIdleHandle);
        else clearTimeout(envIdleHandle);
        envIdleHandle = null;
      }
      clearPhysicalBooks();
      scene.traverse(obj => {
        const { geometry, material } = obj as Partial<THREE.Mesh>;
        if (geometry && geometry !== UNIT_BOX) resources.add(geometry);
        for (const m of Array.isArray(material) ? material : material ? [material] : []) resources.add(m);
      });
      for (const r of resources) r.dispose();
    },
  };
}
