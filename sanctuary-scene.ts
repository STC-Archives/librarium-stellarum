import * as THREE from 'three';
import { addReadingFurniture, BENCHES } from './reading-furniture';
import { floorLighting } from './floor-lighting';
import { addArcade, addCompass, addVestibule } from './sanctuary-arcade';
import { createStaticInstances } from './static-instances';
import { createOrrery } from './sanctuary-orrery';
import { createTelescope } from './observatory-telescope';
import { createSanctuarySky } from './sanctuary-sky';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import {
  buildSpineAtlas, createDeskBookGeometry, createVolumeGeometry, makeDeskCover,
  paintNameplateAtlas, PLATE_HEIGHT, PLATE_WIDTH, useAtlasRects,
} from './book-textures';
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
  mesh: THREE.Mesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>;
  baseY: number;
  pullAmount: number;
  book?: LibraryBook;
  worldPos: THREE.Vector3;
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
  bodyInstanced: THREE.InstancedMesh<THREE.BoxGeometry, THREE.MeshStandardMaterial>;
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
  maps: ProceduralMaterialMaps,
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
    if (!stdMat.map && !stdMat.transparent && stdMat.emissive.getHex() === 0) {
      if (srcMat.name === 'Mat_WarmOak') {
        stdMat.color.set('#a06541');
        stdMat.map = maps.walnut;
        stdMat.bumpMap = maps.walnut;
        stdMat.bumpScale = 0.005;
      } else if (srcMat.name === 'Mat_Upholstery') {
        stdMat.bumpMap = maps.clothBump;
        stdMat.bumpScale = 0.012;
      } else if (stdMat.metalness > 0.6) {
        stdMat.bumpMap = maps.brassBump;
        stdMat.bumpScale = 0.008;
      } else if (stdMat.roughness < 0.72) {
        stdMat.bumpMap = maps.brushedMetalBump;
        stdMat.bumpScale = 0.006;
        stdMat.roughnessMap = maps.brushedMetalRoughness;
        stdMat.roughness = 0.84;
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

    // Keep Blender's shared vertices when combining meshes of the same finish.
    const g = node.geometry.clone();
    if (!g.index) g.setIndex(Array.from({ length: g.attributes.position.count }, (_, i) => i));
    g.applyMatrix4(node.matrixWorld);
    if (!g.attributes.normal) g.computeVertexNormals();
    if (!g.attributes.uv) {
      // Blender procedural modules omit UVs. Project onto the dominant face
      // so both vertical timber ribs and horizontal decks have visible grain.
      const { position, normal } = g.attributes;
      const uv = new THREE.BufferAttribute(new Float32Array(position.count * 2), 2);
      const vertical = node.name.includes('Rib') || node.name.includes('Slat');
      for (let i = 0; i < position.count; i++) {
        const x = position.getX(i), y = position.getY(i), z = position.getZ(i);
        const nx = Math.abs(normal.getX(i)), ny = Math.abs(normal.getY(i)), nz = Math.abs(normal.getZ(i));
        const u = nx > Math.max(ny, nz) ? z : x;
        const v = ny > Math.max(nx, nz) ? z : y;
        uv.setXY(i, (vertical ? v : u) * 0.5, vertical ? u : v);
      }
      g.setAttribute('uv', uv);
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
  scene.fog = new THREE.FogExp2('#050a10', 0.009);

  const resources = new Set<{ dispose(): void }>();
  const colliderMeshes: THREE.Mesh[] = [];
  const colliderGeometries: THREE.BufferGeometry[] = [];
  const interactableMeshes: THREE.Object3D[] = [];
  const deskBooks: DeskBookEntry[] = [];
  const shelfBooks: ShelfBookEntry[] = [];
  const bookTextures = new Set<THREE.CanvasTexture>();

  const maps = createProceduralMaps(renderer.capabilities.getMaxAnisotropy());
  resources.add(maps);

  // Local HDR IBL loaded asynchronously after first frame so startup never blocks on synchronous PMREM baking.
  // RoomEnvironment is built lazily ONLY if the local HDR asset fails to load.
  const instances = createStaticInstances(scene);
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
          scene.environmentIntensity = currentAmbience === 'cosmos' ? 0.19 : 0.34;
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
    color: '#b0c0cf',
    map: maps.stoneColor,
    roughness: 0.72,
    metalness: 0.03,
    bumpMap: maps.stoneBump,
    bumpScale: 0.018,
    roughnessMap: maps.stoneRoughness,
    envMapIntensity: 0.27,
  });
  const matTitanium = new THREE.MeshStandardMaterial({
    color: '#42576a',
    roughness: 0.78,
    metalness: 0.56,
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
    color: '#f4af56',
    roughness: 0.24,
    metalness: 0.90,
    bumpMap: maps.brassBump,
    bumpScale: 0.008,
    envMapIntensity: 1.15,
  });
  const matWalnut = new THREE.MeshStandardMaterial({
    color: '#905537', map: maps.walnut, roughness: 0.52, metalness: 0.035,
    bumpMap: maps.walnut, bumpScale: 0.006, envMapIntensity: 0.58,
  });
  const matGlass = new THREE.MeshStandardMaterial({
    color: '#98d2e0',
    roughness: 0.08,
    metalness: 0.14,
    transparent: true,
    opacity: 0.09,
    depthWrite: false,
    side: THREE.FrontSide,
    envMapIntensity: 0.58,
  });
  const matPanoramaGlass = new THREE.MeshStandardMaterial({
    color: '#447699',
    roughness: 0.06,
    metalness: 0.1,
    transparent: true,
    opacity: 0.033,
    depthWrite: false,
    side: THREE.FrontSide,
    envMapIntensity: 0.5,
  });
  const matWarmLed = new THREE.MeshStandardMaterial({
    color: '#e78d48',
    emissive: '#ffad57',
    emissiveIntensity: 3.2,
    roughness: 0.3,
  });
  const matCyanLed = new THREE.MeshStandardMaterial({
    color: '#a4f2ec',
    emissive: '#4dd4ce',
    emissiveIntensity: 1.48,
    roughness: 0.3,
  });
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
  const hemi = new THREE.HemisphereLight();
  scene.add(hemi);
  const keyLight = new THREE.DirectionalLight();
  keyLight.position.set(16, 36, 14);
  keyLight.castShadow = true;
  // Only the static shell and furniture cast shadows. Re-bake after each new
  // set of furniture arrives, not when the eye, elevator or star moves.
  keyLight.shadow.autoUpdate = false;
  keyLight.shadow.needsUpdate = true;
  resources.add(keyLight.shadow);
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
  coreGlowLight.position.set(0, 6.92, 0);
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
    const surface = matConcrete.clone();
    surface.lightMap = floorLighting(slabGeo, floor);
    surface.lightMapIntensity = 5.2;
    resources.add(surface.lightMap);
    const slab = new THREE.Mesh(slabGeo, surface);
    slab.position.y = floor.y;
    slab.castShadow = floor.index > 0;
    slab.receiveShadow = true;
    scene.add(slab);
    colliderMeshes.push(slab);

    if (floor.index === 0) {
      addCompass(scene, matBrass);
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

  const finishes = { dark: matTitanium, wood: matWalnut, brass: matBrass, lamp: matWarmLed };
  resources.add(addArcade(instances.add, finishes));
  // The arcades project into the room by about 65 cm. Keep their front faces
  // and the south entrance in agreement with the navigation mesh.
  for (let i = 0; i < 24; i++) {
    const a = (i + .5) * TAU / 24;
    const portal = i === 11 || i === 12;
    const bottom = portal ? FLOORS[1].y : 0;
    addStaticBox(matCollider, 4.82, 10.8 - bottom, .56, 19.08 * Math.sin(a), (10.8 + bottom) / 2, -19.08 * Math.cos(a), { rotY: -a, collide: true });
  }

  // 2F Cross-Atrium Glass Skybridge
  const bridgeLen = BUILDING.skybridge2F.spanHalfX * 2;
  const bridgeW = BUILDING.skybridge2F.halfWidth * 2;
  // Keep collision continuous under the inset central glazing.
  const bridge = BUILDING.skybridge2F;
  addStaticBox(matCollider, bridgeLen, .24, bridgeW, 0, bridge.y - .12, bridge.z, { collide: true });
  const glassDeck = matGlass.clone();
  glassDeck.opacity = .31;
  addStaticBox(glassDeck, bridgeLen, .06, bridgeW - .72, 0, bridge.y - .04, bridge.z);
  for (let x = -10.5; x < 11; x += 1.5) {
    addStaticBox(matTitanium, .082, .17, bridgeW - .36, x, bridge.y - .14, bridge.z, { shadow: true });
    addStaticBox(matBrass, .035, .015, bridgeW - .36, x, bridge.y - .012, bridge.z);
  }
  for (const side of [-1, 1]) {
    const rz = BUILDING.skybridge2F.z + side * (BUILDING.skybridge2F.halfWidth - 0.04);
    addStaticBox(matTitanium, bridgeLen, .24, .38, 0, bridge.y - .126, rz - side * .145, { shadow: true, receive: true });
    addStaticBox(matBrass, bridgeLen, .044, .045, 0, bridge.y - .03, rz + side * .052);
    addStaticBox(matBrass, bridgeLen, 0.06, 0.08, 0, BUILDING.skybridge2F.y + 1.08, rz);
    for (let x = -10.5; x < 11; x += 3) {
      addStaticBox(matTitanium, .055, 1.09, .072, x, bridge.y + .535, rz);
      addStaticBox(matBrass, .088, .12, .097, x, bridge.y + .065, rz);
    }
    addStaticBox(matGlass, bridgeLen, 1.02, 0.04, 0, BUILDING.skybridge2F.y + 0.54, rz, { collide: true });
    addStaticBox(matWarmLed, bridgeLen - 1.0, 0.02, 0.03, 0, BUILDING.skybridge2F.y - 0.24, rz);
  }

  // Outer perimeter smooth cylindrical architectural wall (colliders stay on static boxes, visual wall is smooth)
  const wallSegs = 36;
  const wallR = BUILDING.outerRadius + 0.12;
  const segArc = (TAU * wallR) / wallSegs + 0.08;
  const vestOpenHalfAngle = Math.asin(BUILDING.vestibule.halfWidth / (wallR - 0.18));
  // Smooth 1F-2F cylindrical wall leaving vestibule portal open around +Z (theta = 0 in Three CylinderGeometry)
  const wallArcStart = vestOpenHalfAngle;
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

    if (i % 3 === 1 && !isVestibuleOpening) {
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
  addStaticBox(matConcrete, vest.halfWidth * 2 + 0.6, 0.36, vestLen + 1.2, 0, -0.185, vestMidZ, { collide: true, receive: true });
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
    // Portal threshold pilasters framing the 1F atrium reveal
    addStaticBox(matTitanium, 0.44, vest.ceilingY + 0.2, 0.44, side * (vest.halfWidth - 0.02), vest.ceilingY / 2, vest.zStart + 0.15, { shadow: true });
    addStaticBox(matBrass, 0.08, vest.ceilingY - 0.2, 0.08, side * (vest.halfWidth - 0.24), vest.ceilingY / 2, vest.zStart + 0.15);
  }
  addStaticBox(matBrass, vest.halfWidth * 2 + 0.2, 0.12, 0.28, 0, vest.ceilingY - 0.06, vest.zStart + 0.15);
  addStaticBox(matTitanium, vest.halfWidth * 2 + 0.6, vest.ceilingY + 0.2, 0.36, 0, vest.ceilingY / 2, vest.zEnd + 0.18, { collide: true });
  resources.add(addVestibule(scene, finishes, addStaticBox));

  // Vaulted Architectural Dome ribs merged into 1 single draw call
  const domeRibGeos: THREE.BufferGeometry[] = [];
  for (let i = 0; i < 12; i++) {
    const a = ((i + 0.5) / 12) * TAU;
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(Math.sin(a) * wallR, BUILDING.wallHeight - 0.2, -Math.cos(a) * wallR),
      new THREE.Vector3(Math.sin(a) * 14.2, 21.4, -Math.cos(a) * 14.2),
      new THREE.Vector3(Math.sin(a) * 6.8, BUILDING.domePeakY, -Math.cos(a) * 6.8),
    ]);
    domeRibGeos.push(new THREE.TubeGeometry(curve, 24, 0.22, 8, false));
  }
  for (const r of [9.1, 14.2, 18.75]) {
    const ringY = r === 9.1 ? 22.67 : r === 14.2 ? 21.4 : 18.11;
    domeRibGeos.push(new THREE.TorusGeometry(r, .067, 6, 96).rotateX(Math.PI / 2).translate(0, ringY, 0));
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
  const oculusLight = new THREE.Mesh(new THREE.TorusGeometry(6.53, .037, 6, 96), matWarmLed);
  oculusLight.rotation.x = Math.PI / 2;
  oculusLight.position.y = BUILDING.domePeakY - .05;
  scene.add(oculusLight);
  for (let i = 0; i < 72; i++) {
    const a = i * TAU / 72;
    const major = i % 6 === 0;
    const r = major ? 6.14 : 6.39;
    addStaticBox(matBrass, major ? .14 : .072, .14, major ? 1.42 : .52, Math.sin(a) * r, BUILDING.domePeakY, -Math.cos(a) * r, { rotY: -a });
  }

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
      const nose = zPos - dirZ * (stepD * .5 + .018);
      addStaticBox(matBrass, flight.width - .12, .021, .045, flight.xCenter, yPos + stepH * .43, nose);
      if (s % 3 === 0) {
        for (const side of [-1, 1]) {
          const x = flight.xCenter + side * flight.width * .5;
          addStaticBox(matTitanium, .065, 1.05, .065, x, yPos + .49, zPos);
          addStaticBox(matBrass, .088, .14, .088, x, yPos + .14, zPos);
        }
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

  // The upper gallery's circular cutout reaches the lift threshold. Bridge
  // that gap with a guarded landing, leaving the two side exits unobstructed.
  const thresholdZ = elev.z + elev.depth / 2;
  const frontZ = elev.entryZ + 1;
  const landingDepth = frontZ - thresholdZ;
  for (const side of [-1, 1]) {
    const x = elev.x + side * (elev.width / 2 + .16);
    addStaticBox(matTitanium, .18, shaftH, .22, x, shaftH / 2, thresholdZ);
    addStaticBox(matBrass, .052, shaftH, .04, x, shaftH / 2, thresholdZ + .12);
    addStaticBox(matGlass, .03, shaftH - .13, elev.depth, x, shaftH / 2, elev.z);
  }
  addStaticBox(matTitanium, elev.width + .52, .16, elev.depth + .32, elev.x, shaftH, elev.z);
  for (const floor of FLOORS) {
    const lintelY = floor.y + elev.cabinHeight + .28;
    addStaticBox(matTitanium, elev.width + .48, .32, .22, elev.x, lintelY, thresholdZ);
    addStaticBox(matWarmLed, elev.width, .036, .035, elev.x, lintelY - .124, thresholdZ + .12);
    if (floor.index === 0) continue;

    const halfWidth = (floor.innerRadius + .14) * Math.sin(TAU / 24);
    const railZ = -(floor.innerRadius + .14) * Math.cos(TAU / 24);
    const width = 2 * halfWidth;
    addStaticBox(matTitanium, width, .21, landingDepth, 0, floor.y - .098, frontZ - landingDepth / 2, { collide: true, receive: true });
    addStaticBox(matWarmLed, width, .028, .028, 0, floor.y - .145, frontZ);
    addStaticBox(matGlass, width, 1.05, .045, 0, floor.y + .56, frontZ, { collide: true });
    addStaticBox(matBrass, width, .05, .082, 0, floor.y + 1.1, frontZ);
    for (const side of [-1, 1]) {
      const x = side * halfWidth;
      addStaticBox(matTitanium, .078, 1.1, .078, x, floor.y + .55, frontZ);
      addStaticBox(matBrass, .082, .05, frontZ - railZ, x, floor.y + 1.1, (frontZ + railZ) / 2);
      addStaticBox(matGlass, .04, 1.05, frontZ - railZ, x, floor.y + .56, (frontZ + railZ) / 2, { collide: true });
    }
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
    if (!gltf || sceneDisposed) return;
    const batches = buildMergedGltfBatches(gltf.scene, maps);
    if (batches.length === 0) return;
    cabinFallback.visible = false;
    // The exported module is 2.50 × 2.50 × 2.85 m, the shaft is 3.0 × 2.8 × 3.1 m.
    const cabinModel = new THREE.Group();
    cabinModel.scale.set(elev.width / 2.5, elev.cabinHeight / 2.85, elev.depth / 2.5);
    elevatorCabin.add(cabinModel);
    for (const batch of batches) {
      const m = new THREE.Mesh(batch.geometry, batch.material);
      m.receiveShadow = true;
      cabinModel.add(m);
    }
    onAssetReady?.();
  });

  // Interior floor selection buttons inside the cabin
  const btnGeo = new THREE.BoxGeometry(0.10, 0.13, 0.24);
  resources.add(btnGeo);
  for (const floor of FLOORS) {
    const btn = new THREE.Mesh(btnGeo, matCollider);
    btn.position.set(1.038 * elev.width / 2.5, (1.14 + floor.index * 0.12) * elev.cabinHeight / 2.85, 0.91 * elev.depth / 2.5);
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

  const orrery = createOrrery(scene, matBrass, matTitanium, matCyanLed);
  resources.add(orrery);
  let astrolabeBoost = 0;
  let astrolabeExtraAngle = 0;
  function pulseAstrolabe() {
    astrolabeBoost = Math.min(4.8, astrolabeBoost + 2.6);
  }

  // 3F Brass Observatory Telescope aimed at the ringed gas giant outside the dome
  const telescopeY = FLOORS[2].y;
  const planetLookWorld = new THREE.Vector3(78, 52, -135);
  const pivot = new THREE.Vector3(6.8, telescopeY + 1.38, -10.8);
  const tubeDir = planetLookWorld.clone().sub(pivot).normalize();
  const telescopeGroup = createTelescope({ brass: matBrass, dark: matTitanium, wood: matWalnut, glass: matGlass }, tubeDir);
  telescopeGroup.position.set(pivot.x, telescopeY, pivot.z);
  scene.add(telescopeGroup);
  pushColliderBox(0.74, 1.2, 0.74, new THREE.Matrix4().makeTranslation(pivot.x, telescopeY + 0.6, pivot.z));

  const telescopeHit = new THREE.Mesh(new THREE.CylinderGeometry(0.85, 0.85, 1.9, 12), matCollider);
  telescopeHit.position.set(6.8, telescopeY + 0.95, -10.8);
  const gazeEye = pivot.clone().addScaledVector(tubeDir, -1.1);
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

  const sky = createSanctuarySky(scene, planetLookWorld);
  resources.add(sky);
  let seed = 9182;
  const rand = () => { seed = (Math.imul(1664525, seed) + 1013904223) >>> 0; return seed / 4294967296; };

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
  const moteSprite = document.createElement('canvas');
  moteSprite.width = moteSprite.height = 32;
  const moteCtx = moteSprite.getContext('2d')!;
  const glow = moteCtx.createRadialGradient(16, 16, 0, 16, 16, 16);
  glow.addColorStop(0, '#fff');
  glow.addColorStop(.34, '#ffffff66');
  glow.addColorStop(1, '#ffffff00');
  moteCtx.fillStyle = glow;
  moteCtx.fillRect(0, 0, 32, 32);
  const moteMap = new THREE.CanvasTexture(moteSprite);
  resources.add(moteMap);
  const moteMat = new THREE.PointsMaterial({
    map: moteMap,
    size: 0.055,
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
  const contactMatrices: THREE.Matrix4[] = [];
  function addContactAo(w: number, d: number, x: number, y: number, z: number, rotY = 0) {
    const orientation = new THREE.Quaternion().setFromEuler(new THREE.Euler(-Math.PI / 2, rotY, 0, 'YXZ'));
    contactMatrices.push(new THREE.Matrix4().compose(new THREE.Vector3(x, y + 0.002, z), orientation, new THREE.Vector3(w, d, 1)));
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
  nameplateCanvas.width = PLATE_WIDTH;
  nameplateCanvas.height = PLATE_HEIGHT * BOOKSHELVES.length;
  const nameplateCtx = nameplateCanvas.getContext('2d')!;
  const nameplateAtlas = new THREE.CanvasTexture(nameplateCanvas);
  nameplateAtlas.colorSpace = THREE.SRGBColorSpace;
  const textAnisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  nameplateAtlas.anisotropy = textAnisotropy;
  resources.add(nameplateAtlas);

  const plateUvRects = new Float32Array(BOOKSHELVES.length * 4);
  const invBayCount = 1 / BOOKSHELVES.length;
  for (let i = 0; i < BOOKSHELVES.length; i++) {
    plateUvRects[i * 4] = 0;
    plateUvRects[i * 4 + 1] = 1 - (i + 1) * invBayCount;
    plateUvRects[i * 4 + 2] = 1;
    plateUvRects[i * 4 + 3] = invBayCount;
  }
  const plateGeo = new THREE.PlaneGeometry(1.88, 0.286);
  plateGeo.setAttribute('aUvRect', new THREE.InstancedBufferAttribute(plateUvRects, 4));
  const plateMat = new THREE.MeshBasicMaterial({ map: nameplateAtlas });
  useAtlasRects(plateMat);
  resources.add(plateGeo);
  resources.add(plateMat);

  const nameplateInstanced = new THREE.InstancedMesh(plateGeo, plateMat, BOOKSHELVES.length);
  const trimGeo = new THREE.BoxGeometry(2.36, 0.022, 0.026);
  const trimMat = new THREE.MeshBasicMaterial({ color: '#ffffff' });
  resources.add(trimGeo);
  resources.add(trimMat);
  const trimInstanced = new THREE.InstancedMesh(trimGeo, trimMat, BOOKSHELVES.length);
  const plateOffsetMat = new THREE.Matrix4().makeTranslation(0, 2.92, 0.395);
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
    if (castShadow) keyLight.shadow.needsUpdate = true;
    for (const batch of batches) {
      const inst = new THREE.InstancedMesh(batch.geometry, batch.material, anchors.length);
      inst.castShadow = castShadow && !batch.material.transparent;
      inst.receiveShadow = true;
      anchors.forEach((anchor, i) => {
        anchor.updateMatrixWorld(true);
        inst.setMatrixAt(i, anchor.matrixWorld);
      });
      inst.instanceMatrix.needsUpdate = true;
      instances.add(inst);
    }
  }

  for (const spec of BOOKSHELVES) {
    addContactAo(3.1, 1.3, spec.x, spec.y, spec.z, spec.rotationY);
  }

  void assets.loadGltf('assets/models/sci-fi-bookshelf.glb').then(gltf => {
    if (!gltf || sceneDisposed) return;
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
    if (spec.floor === 2) chairHit.position.set(0, 0.57, -0.32);
    else chairHit.position.set(0.06, 0.55, 0.88);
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
    addContactAo(2.6, 1.9, spec.x, spec.y + (spec.floor === 0 ? 0.012 : 0), spec.z, spec.rotationY);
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
  const matLeather = new THREE.MeshStandardMaterial({ color: '#6b3822', roughness: 0.64, metalness: 0.02, bumpMap: maps.clothBump, bumpScale: 0.016 });
  resources.add(matWalnut);
  resources.add(matLeather);
  const furniture = addReadingFurniture(instances.add, {
    brass: matBrass, dark: matTitanium, warm: matWarmLed, wood: matWalnut, leather: matLeather,
  });
  for (const { x, z, rotationY } of BENCHES) {
    const bench = new THREE.Matrix4().makeRotationY(rotationY).setPosition(x, 0.28, z);
    addContactAo(2.6, 1.1, x, 0, z, rotationY);
    pushColliderBox(1.9, 0.55, 0.68, bench);
    pushColliderBox(0.29, 1.9, 0.29, bench.multiply(new THREE.Matrix4().makeTranslation(1.28, 0.67, 0)));
  }

  for (const spec of KIOSKS) addContactAo(2, 1.8, spec.x, spec.y, spec.z);
  addContactAo(10.6, 10.6, 0, 0, 0);
  const contacts = new THREE.InstancedMesh(aoPlaneGeo, aoMat, contactMatrices.length);
  contactMatrices.forEach((matrix, i) => contacts.setMatrixAt(i, matrix));
  scene.add(contacts);

  void Promise.all([
    assets.loadGltf('assets/models/sci-fi-desk.glb'),
    assets.loadGltf('assets/models/quiet-pod.glb'),
  ]).then(([deskGltf, podGltf]) => {
    if (sceneDisposed) return;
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
        furniture.addDeskDetails();
      }
    }
    const podSource = podGltf ?? deskGltf;
    if (podSource && floor3Pods.length > 0) {
      const batches = buildMergedGltfBatches(podSource.scene, maps, adjustDeskMat);
      if (batches.length > 0) {
        for (const d of floor3Pods) d.fallback.visible = false;
        mountInstancedBatches(batches, floor3Pods.map(d => d.group), true);
        if (podGltf) furniture.addPodDetails();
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
    if (!gltf || sceneDisposed) return;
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
  const archiveAtlas = buildSpineAtlas([
    '#23494a', '#583d35', '#403544', '#685134', '#263c50', '#374939',
    '#50343b', '#384150', '#422f29', '#455550', '#714b39', '#293d3b',
  ].map(bg => ({ bg, title: '', author: '', accent: '#b49562' })), true);
  const archiveMaterial = new THREE.MeshStandardMaterial({
    map: archiveAtlas.texture, roughness: 0.78, metalness: 0.03,
  });
  useAtlasRects(archiveMaterial);
  resources.add(archiveMaterial);
  resources.add(archiveAtlas.texture);
  const SPINES_PER_ATLAS = 128;
  const deskBookGeometry = createDeskBookGeometry();
  resources.add(deskBookGeometry);

  const bookTempMat = new THREE.Matrix4();
  const bookLocalMat = new THREE.Matrix4();
  const bookPos = new THREE.Vector3();
  const bookQuat = new THREE.Quaternion();
  const bookScale = new THREE.Vector3();

  function setShelfBookMatrix(entry: ShelfBookEntry) {
    const chunk = shelfBookChunks[entry.chunkIndex];
    if (!chunk) return;
    // Lift over the GLB's 65 mm glass guard before the spine crosses it.
    const lift = THREE.MathUtils.smoothstep(entry.pullAmount, 0, 0.40) * 0.069;
    const z = entry.baseLocalZ + entry.pullAmount ** 2 * 0.16;
    bookPos.set(entry.localX, entry.localY + lift, z);
    bookScale.set(entry.thickness, entry.height, entry.depth);
    bookLocalMat.compose(bookPos, bookQuat, bookScale);
    bookTempMat.multiplyMatrices(entry.anchorMatrix, bookLocalMat);
    chunk.bodyInstanced.setMatrixAt(entry.localIndex, bookTempMat);
  }

  function clearPhysicalBooks() {
    if (decorativeBooksInstanced) {
      decorativeBooksInstanced.removeFromParent();
      decorativeBooksInstanced.geometry.dispose();
      decorativeBooksInstanced.dispose();
      decorativeBooksInstanced = null;
    }
    for (const entry of deskBooks) {
      const idx = interactableMeshes.indexOf(entry.mesh);
      if (idx !== -1) interactableMeshes.splice(idx, 1);
      entry.mesh.material.dispose();
      entry.mesh.removeFromParent();
    }
    deskBooks.length = 0;

    for (const chunk of shelfBookChunks) {
      chunk.bodyInstanced.removeFromParent();
      chunk.bodyInstanced.dispose();
      chunk.bodyInstanced.geometry.dispose();
      chunk.bodyInstanced.material.dispose();
      chunk.atlas.dispose();
    }
    shelfBookChunks.length = 0;
    shelfBooks.length = 0;

    for (const tex of bookTextures) tex.dispose();
    bookTextures.clear();
    bookSlotMap.clear();
  }

  function loadDeskCover(url: string, texture: THREE.CanvasTexture) {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      if (sceneDisposed || !bookTextures.has(texture)) return;
      const ctx = (texture.image as HTMLCanvasElement).getContext('2d')!;
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 16, 256, 360);
      ctx.drawImage(img, 0, 16, 256, 360);
      texture.needsUpdate = true;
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

    for (let offset = 0; offset < specs.length; offset += SPINES_PER_ATLAS) {
      const slice = specs.slice(offset, offset + SPINES_PER_ATLAS);
      const chunkIndex = shelfBookChunks.length;
      const { texture, uvRects } = buildSpineAtlas(slice);
      texture.anisotropy = textAnisotropy;

      const bodyMaterial = new THREE.MeshStandardMaterial({
        map: texture,
        emissive: '#ffffff',
        emissiveMap: texture,
        emissiveIntensity: 0.38,
        roughness: 0.64,
        metalness: 0.04,
        bumpMap: maps.clothBump,
        bumpScale: 0.008,
      });
      useAtlasRects(bodyMaterial);
      const bodyInstanced = new THREE.InstancedMesh(createVolumeGeometry(uvRects), bodyMaterial, slice.length);
      bodyInstanced.receiveShadow = true;
      bodyInstanced.instanceMatrix.setUsage(THREE.DynamicDrawUsage);

      const chunkEntries: ShelfBookEntry[] = [];
      const chunk: ShelfBookChunk = {
        bodyInstanced,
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
      });

      bodyInstanced.instanceMatrix.needsUpdate = true;
      bodyInstanced.computeBoundingSphere();
      // A lone book can move beyond the original sphere when pulled out.
      bodyInstanced.boundingSphere!.radius += 0.18;
      scene.add(bodyInstanced);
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
      const exhibit = !books.length ? EXHIBITS[idx] : undefined;
      const accent = exhibit?.color ?? '#749fa6';
      trimTempColor.set(accent);
      trimInstanced.setColorAt(idx, trimTempColor);
      return exhibit
        ? { label: exhibit.title, sublabel: exhibit.document ? '示例典藏 · 可阅读 PDF' : '示例典藏 · 展品', accent }
        : { label: '预留书架', sublabel: '0 / 48 本馆藏 · 装饰陈列', accent };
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
      const cover = makeDeskCover(book.title, book.author, SPINE_PALETTE[idx % SPINE_PALETTE.length]);
      cover.anisotropy = textAnisotropy;
      bookTextures.add(cover);
      loadDeskCover(book.coverUrl, cover);
      const coverMat = new THREE.MeshStandardMaterial({ map: cover, roughness: 0.50, metalness: 0.04 });
      const mesh = new THREE.Mesh(deskBookGeometry, coverMat);
      mesh.scale.set(bw, bh, bd);
      mesh.position.set(-0.455, 0.793, 0.095);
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
      deskBooks.push({ slotId, mesh, baseY: mesh.position.y, pullAmount: 0, book, worldPos });
      bookSlotMap.set(book.id, { floor: 0, position: worldPos.clone(), label: `${deskEntry.spec.label} · 《${book.title}》` });
    });

    // 6B. The GLB deck surfaces sit 19 mm above their centers. Fill the four
    // interactive levels in reach order, reserving the highest for display.
    const tierHeights = [1.239, 1.759, 0.719, 0.199, 2.279];
    let globalIdx = 0;
    const shelfSpecs: Parameters<typeof buildInstancedShelfBooks>[0] = [];

    bayAssignments.forEach((bay, shelfIdx) => {
      const anchor = shelfAnchors[shelfIdx];
      anchor.updateMatrixWorld(true);
      bay.books.forEach((book, localIdx) => {
        const tier = Math.floor(localIdx / 12);
        const slotInTier = localIdx % 12;
        const subBay = slotInTier < 6 ? -1 : 1;
        const subPos = slotInTier % 6;

        const thickness = THREE.MathUtils.clamp(0.094 + Math.log10(Math.max(10, book.pageCount)) * 0.015, 0.11, 0.14);
        const height = 0.372 + (globalIdx % 3) * 0.011;
        const depth = 0.26;
        const bg = SPINE_PALETTE[globalIdx % SPINE_PALETTE.length];
        const accent = bay.accent;
        globalIdx += 1;

        const groupSize = Math.min(6, bay.books.length - localIdx + subPos);
        const localX = subBay * 0.62 + (subPos - (groupSize - 1) / 2) * 0.165;
        const localY = tierHeights[tier] + height / 2;
        const baseLocalZ = 0.12;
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

    // 6C. Curated exhibits occupy the first eye-level compartment.
    if (books.length === 0) {
      EXHIBITS.forEach((exhibit, idx) => {
        const anchor = shelfAnchors[idx % shelfAnchors.length];
        anchor.updateMatrixWorld(true);
        const thickness = 0.124, height = 0.39, depth = 0.26;
        const localX = -0.62;
        const localY = tierHeights[0] + height / 2;
        const baseLocalZ = 0.12;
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
    // Recessed, untitled bindings only fill empty compartments. No dummy
    // entry is added to bookSlotMap, the raycast targets or the bay counts.
    const matrices: THREE.Matrix4[] = [];
    const rects: number[] = [];
    const standing = new THREE.Quaternion();
    const horizontal = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -Math.PI / 2);
    shelfAnchors.forEach((anchor, bay) => {
      const occupied = bayAssignments[bay]?.books.length ?? (!books.length && EXHIBITS[bay] ? 1 : 0);
      for (let tier = 0; tier < tierHeights.length; tier++) {
        for (let half = 0; half < 2; half++) {
          const firstSlot = tier * 12 + half * 6;
          if (firstSlot < occupied) continue;
          // Stable per compartment so returning from the reader never reshuffles the display.
          let seed = 4873 + bay * 97 + firstSlot;
          const random = () => {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            return seed / 4294967296;
          };
          const place = (x: number, y: number, width: number, height: number, rotation: THREE.Quaternion) => {
            bookPos.set(x, y, 0.035 + random() * 0.03);
            bookScale.set(width, height, 0.235);
            bookLocalMat.compose(bookPos, rotation, bookScale);
            matrices.push(new THREE.Matrix4().multiplyMatrices(anchor.matrixWorld, bookLocalMat));
            const start = Math.floor(random() * (archiveAtlas.uvRects.length / 4)) * 4;
            rects.push(...archiveAtlas.uvRects.subarray(start, start + 4));
          };
          const left = half ? 0.06 : -1.14;
          const deck = tierHeights[tier];
          const stacked = (bay * 3 + tier + half * 2) % 5 < 2;
          let cursor = left + random() * 0.075;
          const end = left + (stacked ? 0.67 : 1.08);
          while (cursor + 0.11 <= end) {
            const w = 0.068 + random() * 0.042;
            const h = 0.255 + random() * 0.098;
            place(cursor + w / 2, deck + h / 2, w, h, standing);
            cursor += w + 0.004 + random() * 0.009;
          }
          if (stacked) {
            let y = deck;
            const count = 3 + Math.floor(random() * 2);
            for (let i = 0; i < count; i++) {
              const w = 0.055 + random() * 0.023;
              place(left + 0.87 + random() * 0.032, y + w / 2, w, 0.34 - i * 0.02, horizontal);
              y += w;
            }
          }
        }
      }
    });
    const archive = new THREE.InstancedMesh(createVolumeGeometry(new Float32Array(rects)), archiveMaterial, matrices.length);
    archive.receiveShadow = true;
    archive.name = 'decorative-archive-books';
    matrices.forEach((matrix, i) => archive.setMatrixAt(i, matrix));
    archive.computeBoundingSphere();
    decorativeBooksInstanced = archive;
    scene.add(archive);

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
    const maxDistSq = (raycaster.far + 1.8) ** 2;
    nearCandidates.length = 0;
    for (const obj of interactableMeshes) {
      obj.getWorldPosition(nearWorldPos);
      if (obj === astrolabeHit || nearWorldPos.distanceToSquared(origin) <= maxDistSq) {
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

  const { lerp } = THREE.MathUtils;
  const { background, fog } = scene;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const lighting = {
    night: {
      background: new THREE.Color('#04080e'), fog: new THREE.Color('#050a10'), env: .34, fallback: .45,
      sky: new THREE.Color('#a8d0ee'), ground: new THREE.Color('#182028'), hemi: .43,
      key: new THREE.Color('#bedaff'), sunlight: 2.32, atrium: 75,
      glow: new THREE.Color('#5ce0dc'), core: 58, led: new THREE.Color('#4dd4ce'), star: new THREE.Color('#39dcfa'),
    },
    hearth: {
      background: new THREE.Color('#090705'), fog: new THREE.Color('#0b0806'), env: .38, fallback: .45,
      sky: new THREE.Color('#f4cfa8'), ground: new THREE.Color('#2c221b'), hemi: .62,
      key: new THREE.Color('#ffdfb0'), sunlight: 2.35, atrium: 105,
      glow: new THREE.Color('#f0be7a'), core: 62, led: new THREE.Color('#eab974'), star: new THREE.Color('#ffae62'),
    },
    cosmos: {
      background: new THREE.Color('#02040a'), fog: new THREE.Color('#03060d'), env: .19, fallback: .32,
      sky: new THREE.Color('#7aaee0'), ground: new THREE.Color('#0e141c'), hemi: .36,
      key: new THREE.Color('#c6dcf6'), sunlight: 1.4, atrium: 92,
      glow: new THREE.Color('#4ad8e8'), core: 72, led: new THREE.Color('#44d8e4'), star: new THREE.Color('#6c91ff'),
    },
  };
  let baseCore = coreGlowLight.intensity;
  let fadeRemaining = 0;

  function blendAmbience(alpha: number, dt: number) {
    const target = lighting[currentAmbience];
    background.lerp(target.background, alpha);
    fog.color.lerp(target.fog, alpha);
    hemi.color.lerp(target.sky, alpha);
    hemi.groundColor.lerp(target.ground, alpha);
    hemi.intensity = lerp(hemi.intensity, target.hemi, alpha);
    keyLight.color.lerp(target.key, alpha);
    keyLight.intensity = lerp(keyLight.intensity, target.sunlight, alpha);
    warmAtriumLight.intensity = lerp(warmAtriumLight.intensity, target.atrium, alpha);
    coreGlowLight.color.lerp(target.glow, alpha);
    baseCore = lerp(baseCore, target.core, alpha);
    matCyanLed.emissive.lerp(target.led, alpha);
    orrery.tint.lerp(target.star, alpha);
    sky.setAmbience(currentAmbience, alpha);

    // Three binds one environment at a time. Fade reflections down before
    // switching maps, then bring them back up with the remaining light fade.
    const hdr = currentAmbience === 'hearth' ? warmEnv ?? nightEnv : nightEnv;
    const next = hdr ?? fallbackEnv?.texture;
    if (next && scene.environment !== next) {
      if (scene.environment && alpha < 1) {
        scene.environmentIntensity = Math.max(0, scene.environmentIntensity - dt * 4);
        if (scene.environmentIntensity > 0) return;
      }
      scene.environment = next;
    }
    scene.environmentIntensity = lerp(scene.environmentIntensity, hdr ? target.env : target.fallback, alpha);
  }

  blendAmbience(1, 0);

  function setAmbience(preset: AmbiencePreset) {
    if (preset === currentAmbience) return;
    currentAmbience = preset;
    fadeRemaining = .35;
    if (preset === 'hearth' && !warmEnv && !warmEnvLoading) {
      warmEnvLoading = true;
      void assets.loadEnvironment('assets/env/stellar-warm.hdr').then(loaded => {
        if (sceneDisposed) return;
        warmEnv = loaded?.texture ?? null;
        if (currentAmbience !== 'hearth') return;
        if (!warmEnv && !nightEnv) ensureFallbackEnv();
        // A slow environment load may complete after the light fade.
        fadeRemaining = Math.max(fadeRemaining, .22);
        onAssetReady?.();
      });
    }
  }

  function setWarm(warm: boolean) {
    setAmbience(warm ? 'hearth' : 'night');
  }

  function setShadowsEnabled(enabled: boolean) {
    keyLight.castShadow = enabled;
    if (enabled) keyLight.shadow.needsUpdate = true;
  }

  const dirtyChunks = new Set<number>();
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
      const want = isHovered ? 1 : isTargeted ? 0.88 + (paused ? 0 : 0.12 * Math.sin(time * 5.0)) : 0;
      if ((isTargeted && !paused) || Math.abs(item.pullAmount - want) > 0.005) {
        item.pullAmount += (want - item.pullAmount) * Math.min(1, dt * 12);
        item.mesh.position.y = item.baseY + item.pullAmount * 0.06;
        dirty = true;
      }
    }

    dirtyChunks.clear();
    for (const item of shelfBooks) {
      const isHovered = item.slotId === hoveredSlotId;
      const isTargeted = highlightedBookId !== null && item.book?.id === highlightedBookId;
      const want = isHovered ? 1 : isTargeted ? 0.88 + (paused ? 0 : 0.12 * Math.sin(time * 5.0)) : 0;
      if ((isTargeted && !paused) || Math.abs(item.pullAmount - want) > 0.005) {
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
    }

    if (fadeRemaining > 0) {
      // Ease out from the live values so changing targets mid-fade is continuous.
      const left = paused || reducedMotion.matches ? 0 : Math.max(0, fadeRemaining - dt);
      blendAmbience(1 - (left / fadeRemaining) ** 2, dt);
      fadeRemaining = left;
      dirty ||= left > 0;
    }

    const pulsing = astrolabeBoost > 0;
    if (pulsing && dt > 0) {
      astrolabeExtraAngle += astrolabeBoost * dt;
      astrolabeBoost *= Math.exp(-dt * 1.15);
      if (astrolabeBoost < 0.01) astrolabeBoost = 0;
      dirty = true;
    }
    coreGlowLight.intensity = baseCore + astrolabeBoost * 16;

    if (!paused && dt > 0) {
      time += dt;
      sky.update(time);
      atriumMotes.rotation.y = time * 0.018;
      dirty = true;
    }

    if (pulsing || !paused) orrery.update(time, astrolabeExtraAngle, astrolabeBoost);
    return dirty;
  }

  return {
    scene,
    assets,
    colliderMeshes,
    colliderGeometries,
    interactableMeshes,
    pickInteractable,
    prepareView(camera: THREE.Camera) {
      instances.prepare(camera, keyLight.castShadow && keyLight.shadow.needsUpdate);
    },
    getElevatorState,
    callElevator,
    setOnElevatorArrive(cb: () => void) { onElevatorArrive = cb; },
    setOnAssetReady(cb: () => void) { onAssetReady = cb; },
    setHoveredSlot(slotId: string | null) {
      if (slotId === hoveredSlotId) return;
      hoveredSlotId = slotId;
      onAssetReady?.();
    },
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
        if (obj instanceof THREE.InstancedMesh) resources.add(obj);
        const { geometry, material } = obj as Partial<THREE.Mesh>;
        if (geometry && geometry !== UNIT_BOX) resources.add(geometry);
        for (const m of Array.isArray(material) ? material : material ? [material] : []) resources.add(m);
      });
      for (const r of resources) r.dispose();
    },
  };
}
