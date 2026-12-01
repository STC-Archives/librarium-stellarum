import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { createAssetPipeline } from './assets-loader';
import { createProceduralMaps } from './procedural-textures';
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
  | { kind: 'kiosk'; label: string; floor: FloorIndex };

type PhysicalBookMesh = {
  slotId: string;
  mesh: THREE.Mesh;
  baseLocalZ: number;
  pullAmount: number;
  book?: LibraryBook;
  exhibit?: ExhibitRecord;
  floor: FloorIndex;
  worldPos: THREE.Vector3;
  materials: THREE.Material[];
};

const TAU = Math.PI * 2;
const SPINE_PALETTE = ['#2b545e', '#324861', '#5a4332', '#3c4c47', '#5b3940', '#484d69', '#2b4a42', '#64543d'];

function makeSpineTexture(title: string, author: string, accent: string, bg: string): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 128;
  canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, 128, 512);
  ctx.fillStyle = 'rgba(255,255,255,0.06)';
  ctx.fillRect(0, 0, 12, 512);
  ctx.fillStyle = 'rgba(0,0,0,0.22)';
  ctx.fillRect(114, 0, 14, 512);
  ctx.fillStyle = accent;
  ctx.fillRect(10, 32, 108, 12);
  ctx.fillRect(10, 468, 108, 12);

  // Vertical title text on the spine
  ctx.save();
  ctx.translate(64, 256);
  ctx.rotate(Math.PI / 2);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#edf5f2';
  ctx.font = '600 28px "PingFang SC", "Microsoft YaHei", sans-serif';
  const clean = title.length > 16 ? `${title.slice(0, 15)}…` : title;
  ctx.fillText(clean, 0, -6);
  if (author) {
    ctx.fillStyle = accent;
    ctx.font = '16px "PingFang SC", "Microsoft YaHei", sans-serif';
    ctx.fillText(author.slice(0, 14), 0, 26);
  }
  ctx.restore();

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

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

function makeNameplateTexture(label: string, sublabel: string, accent = '#8be9df'): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 80;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#0c1b24';
  ctx.fillRect(0, 0, 512, 80);
  ctx.fillStyle = accent;
  ctx.fillRect(14, 14, 5, 52);
  ctx.fillStyle = '#eaf4f2';
  ctx.font = '600 26px "PingFang SC", "Microsoft YaHei", sans-serif';
  ctx.fillText(label.slice(0, 18), 32, 42);
  ctx.fillStyle = accent;
  ctx.font = '15px monospace';
  ctx.fillText(sublabel.slice(0, 32), 32, 66);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/**
 * Builds an annular floor slab with rectangular cutouts for stair openings and elevator shafts.
 */
function buildFloorSlabGeometry(innerRadius: number, outerRadius: number, thickness: number, holes: Array<{ minX: number; maxX: number; minZ: number; maxZ: number }>): THREE.BufferGeometry {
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
  // Note: ExtrudeGeometry rotates by -PI/2 around X, so shape Y maps to -worldZ.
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
  geo.computeVertexNormals();
  return geo;
}

export function createSanctuaryScene({ renderer }: { renderer: THREE.WebGLRenderer }) {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#050b12');
  scene.fog = new THREE.FogExp2('#07121c', 0.0085);

  const resources = new Set<{ dispose(): void }>();
  const colliderMeshes: THREE.Mesh[] = [];
  const interactableMeshes: THREE.Object3D[] = [];
  const physicalBooks: PhysicalBookMesh[] = [];
  const bookTextures = new Set<THREE.Texture>();
  const shelfNameplates: THREE.Mesh[] = [];
  const shelfTrims: THREE.MeshBasicMaterial[] = [];

  const maps = createProceduralMaps(renderer.capabilities.getMaxAnisotropy());
  resources.add(maps);

  // Local HDR IBL with synchronous RoomEnvironment fallback
  const assets = createAssetPipeline(renderer);
  resources.add(assets);
  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const fallbackEnv = pmrem.fromScene(room, 0.04);
  scene.environment = fallbackEnv.texture;
  scene.environmentIntensity = 0.45;
  resources.add(fallbackEnv);
  room.dispose();
  pmrem.dispose();

  let envWarm = false;
  let nightEnv: THREE.Texture | null = null;
  let warmEnv: THREE.Texture | null = null;
  let onAssetReady: (() => void) | null = null;

  void assets.loadEnvironment('assets/env/stellar-night.hdr').then(loaded => {
    if (!loaded) return;
    nightEnv = loaded.texture;
    if (!envWarm) {
      scene.environment = nightEnv;
      scene.environmentIntensity = 0.65;
      onAssetReady?.();
    }
  });
  void assets.loadEnvironment('assets/env/stellar-warm.hdr').then(loaded => {
    if (!loaded) return;
    warmEnv = loaded.texture;
    if (envWarm) {
      scene.environment = warmEnv;
      scene.environmentIntensity = 0.72;
      onAssetReady?.();
    }
  });

  // Architectural PBR Palette (V2 Bright-Tech Aero-Ceramic, Cool Micro-Stone, Satin Slate, Champagne Brass)
  const matConcrete = new THREE.MeshStandardMaterial({
    color: '#c8d5de',
    map: maps.stoneColor,
    roughness: 0.56,
    metalness: 0.04,
    bumpMap: maps.stoneBump,
    bumpScale: 0.025,
    roughnessMap: maps.stoneRoughness,
  });
  const matTitanium = new THREE.MeshStandardMaterial({
    color: '#889aa8',
    roughness: 0.42,
    metalness: 0.14,
    bumpMap: maps.brushedMetalBump,
    bumpScale: 0.015,
    roughnessMap: maps.brushedMetalRoughness,
  });
  const matCharcoal = new THREE.MeshStandardMaterial({
    color: '#2c3d4b',
    roughness: 0.48,
    metalness: 0.24,
  });
  const matBrass = new THREE.MeshStandardMaterial({
    color: '#c7a26b',
    roughness: 0.28,
    metalness: 0.88,
    bumpMap: maps.brassBump,
    bumpScale: 0.015,
  });
  const matGlass = new THREE.MeshPhysicalMaterial({
    color: '#88c6d4',
    roughness: 0.08,
    metalness: 0.06,
    transparent: true,
    opacity: 0.14,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const matPanoramaGlass = new THREE.MeshPhysicalMaterial({
    color: '#8ecae0',
    roughness: 0.05,
    metalness: 0.04,
    transparent: true,
    opacity: 0.07,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const matWarmLed = new THREE.MeshStandardMaterial({
    color: '#ffe8c2',
    emissive: '#f5be72',
    emissiveIntensity: 2.2,
    roughness: 0.25,
  });
  const matCyanLed = new THREE.MeshStandardMaterial({
    color: '#98efe8',
    emissive: '#58d8d2',
    emissiveIntensity: 2.1,
    roughness: 0.3,
  });
  const matPaper = new THREE.MeshStandardMaterial({ color: '#ddd6c5', roughness: 0.88, metalness: 0.0 });
  const matCollider = new THREE.MeshBasicMaterial({ visible: false });

  function addBox(
    parent: THREE.Object3D,
    material: THREE.Material,
    w: number,
    h: number,
    d: number,
    x: number,
    y: number,
    z: number,
    options?: { collide?: boolean; shadow?: boolean; receive?: boolean; rotY?: number; rotX?: number },
  ) {
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), material);
    mesh.position.set(x, y, z);
    if (options?.rotY) mesh.rotation.y = options.rotY;
    if (options?.rotX) mesh.rotation.x = options.rotX;
    if (options?.shadow) mesh.castShadow = true;
    if (options?.receive) mesh.receiveShadow = true;
    parent.add(mesh);
    if (options?.collide) colliderMeshes.push(mesh);
    return mesh;
  }

  // Lighting: bright airy skylight + warm architectural reading pools + 2F/3F perimeter wash
  const hemi = new THREE.HemisphereLight('#c4e0f4', '#314252', 1.85);
  scene.add(hemi);
  const keyLight = new THREE.DirectionalLight('#f2f7fc', 3.1);
  keyLight.position.set(14, 34, 18);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(1024, 1024);
  keyLight.shadow.camera.near = 4;
  keyLight.shadow.camera.far = 75;
  keyLight.shadow.camera.left = -24;
  keyLight.shadow.camera.right = 24;
  keyLight.shadow.camera.top = 24;
  keyLight.shadow.camera.bottom = -24;
  keyLight.shadow.bias = -0.0006;
  keyLight.shadow.normalBias = 0.03;
  scene.add(keyLight);

  const warmAtriumLight = new THREE.PointLight('#ffe0b2', 145, 48, 1.6);
  warmAtriumLight.position.set(0, 4.4, 5.5);
  scene.add(warmAtriumLight);

  const coreGlowLight = new THREE.PointLight('#74ece8', 165, 48, 1.6);
  coreGlowLight.position.set(0, 11.2, 0);
  scene.add(coreGlowLight);

  const upperWarmLight = new THREE.PointLight('#ffe2bc', 125, 44, 1.6);
  upperWarmLight.position.set(0, 14.2, -3.5);
  scene.add(upperWarmLight);

  // Architectural gallery wash lights around 2F shelves & 3F dome pods
  for (const [lx, lz] of [[-12.5, 9], [12.5, 9], [-12.5, -9], [12.5, -9]]) {
    const wash = new THREE.PointLight('#ffe6be', 68, 26, 1.7);
    wash.position.set(lx, FLOORS[1].y + 3.2, lz);
    scene.add(wash);
  }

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
    slab.receiveShadow = true;
    scene.add(slab);
    colliderMeshes.push(slab);

    // Brass inner atrium fascia & glass safety balustrade on 2F & 3F
    if (floor.index > 0) {
      const fascia = new THREE.Mesh(
        new THREE.TorusGeometry(floor.innerRadius + 0.04, 0.075, 10, 96),
        matBrass,
      );
      fascia.rotation.x = Math.PI / 2;
      fascia.position.y = floor.y - 0.08;
      scene.add(fascia);

      const ledRing = new THREE.Mesh(
        new THREE.TorusGeometry(floor.innerRadius + 0.14, 0.022, 6, 96),
        matWarmLed,
      );
      ledRing.rotation.x = Math.PI / 2;
      ledRing.position.y = floor.y - BUILDING.slabThickness - 0.02;
      scene.add(ledRing);

      // Segmented glass balustrade leaving openings for the 2F skybridge and North elevator
      const railSegs = 48;
      for (let i = 0; i < railSegs; i++) {
        const a0 = (i / railSegs) * TAU;
        const aMid = ((i + 0.5) / railSegs) * TAU;
        const x = Math.sin(aMid) * (floor.innerRadius + 0.14);
        const z = -Math.cos(aMid) * (floor.innerRadius + 0.14);
        // Leave elevator entry clear on North (-Z)
        if (z < -9.5 && Math.abs(x) < 2.2) continue;
        // Leave 2F skybridge junctions clear
        if (floor.index === 1 && Math.abs(z - BUILDING.skybridge2F.z) < 1.9) continue;

        const segLen = (TAU * (floor.innerRadius + 0.14)) / railSegs + 0.02;
        addBox(scene, matGlass, segLen, 1.05, 0.04, x, floor.y + 0.56, z, { rotY: -aMid, collide: true });
        addBox(scene, matBrass, segLen + 0.02, 0.05, 0.08, x, floor.y + 1.10, z, { rotY: -aMid });
        if (i % 3 === 0) {
          addBox(scene, matTitanium, 0.06, 1.12, 0.08, Math.sin(a0) * (floor.innerRadius + 0.14), floor.y + 0.56, -Math.cos(a0) * (floor.innerRadius + 0.14), { rotY: -a0 });
        }
      }
    }
  }

  // 2F Cross-Atrium Glass Skybridge (connecting West and East 2F galleries at Z = +8.4)
  const bridgeLen = BUILDING.skybridge2F.spanHalfX * 2;
  const bridgeW = BUILDING.skybridge2F.halfWidth * 2;
  addBox(scene, matConcrete, bridgeLen, 0.24, bridgeW, 0, BUILDING.skybridge2F.y - 0.12, BUILDING.skybridge2F.z, { collide: true, receive: true });
  for (const side of [-1, 1]) {
    const rz = BUILDING.skybridge2F.z + side * (BUILDING.skybridge2F.halfWidth - 0.04);
    addBox(scene, matBrass, bridgeLen, 0.06, 0.08, 0, BUILDING.skybridge2F.y + 1.08, rz);
    addBox(scene, matGlass, bridgeLen, 1.02, 0.04, 0, BUILDING.skybridge2F.y + 0.54, rz, { collide: true });
    addBox(scene, matWarmLed, bridgeLen - 1.0, 0.02, 0.03, 0, BUILDING.skybridge2F.y - 0.24, rz);
  }

  // Outer perimeter curved architectural wall (solid on 1F & 2F, panoramic space windows on 3F!)
  const wallSegs = 36;
  const wallR = BUILDING.outerRadius + 0.12;
  const segArc = (TAU * wallR) / wallSegs + 0.08;
  for (let i = 0; i < wallSegs; i++) {
    const a = ((i + 0.5) / wallSegs) * TAU;
    const x = Math.sin(a) * wallR;
    const z = -Math.cos(a) * wallR;
    const rotY = -a;

    // Leave South vestibule opening clear on 1F (x near 0, z > 18)
    const isVestibuleOpening = z > 17.8 && Math.abs(x) < BUILDING.vestibule.halfWidth + 0.2;

    if (!isVestibuleOpening) {
      // 1F + 2F solid architectural wall with titanium ribs
      addBox(scene, matCharcoal, segArc, 10.8, 0.36, x, 5.4, z, { rotY, collide: true, receive: true });
    } else {
      // Upper wall above vestibule lintel (3.35m .. 10.8m)
      addBox(scene, matCharcoal, segArc, 10.8 - BUILDING.vestibule.ceilingY, 0.36, x, BUILDING.vestibule.ceilingY + (10.8 - BUILDING.vestibule.ceilingY) / 2, z, { rotY, collide: true });
    }

    // 3F Panoramic Space Window Wall (waist sill + ultra-clear low-iron glass to see stars & planet)
    addBox(scene, matTitanium, segArc, 0.85, 0.36, x, FLOORS[2].y + 0.425, z, { rotY, collide: true });
    addBox(scene, matPanoramaGlass, segArc, 5.4, 0.06, x, FLOORS[2].y + 3.55, z, { rotY, collide: true });
    addBox(scene, matTitanium, segArc, 0.5, 0.42, x, FLOORS[2].y + 6.5, z, { rotY });

    // Structural vertical rib columns every 3rd segment
    if (i % 3 === 0) {
      const rx = Math.sin(a) * (wallR - 0.32);
      const rz = -Math.cos(a) * (wallR - 0.32);
      addBox(scene, matTitanium, 0.46, BUILDING.wallHeight, 0.65, rx, BUILDING.wallHeight / 2, rz, { rotY, collide: true, shadow: true });
      addBox(scene, matBrass, 0.06, BUILDING.wallHeight - 1.2, 0.08, Math.sin(a) * (wallR - 0.64), BUILDING.wallHeight / 2, -Math.cos(a) * (wallR - 0.64), { rotY });
    }
  }

  // Entry Vestibule (compression -> release spatial drama on South side Z = 18.6 .. 27.4)
  const vest = BUILDING.vestibule;
  const vestLen = vest.zEnd - vest.zStart;
  const vestMidZ = (vest.zStart + vest.zEnd) / 2;
  addBox(scene, matConcrete, vest.halfWidth * 2 + 0.6, 0.36, vestLen + 1.2, 0, -0.18, vestMidZ, { collide: true, receive: true });
  addBox(scene, matTitanium, vest.halfWidth * 2 + 0.6, 0.28, vestLen + 0.6, 0, vest.ceilingY + 0.14, vestMidZ, { collide: true });
  addBox(scene, matWarmLed, vest.halfWidth * 1.4, 0.03, vestLen - 1.2, 0, vest.ceilingY - 0.02, vestMidZ);
  for (const side of [-1, 1]) {
    addBox(scene, matCharcoal, 0.36, vest.ceilingY + 0.2, vestLen + 0.4, side * (vest.halfWidth + 0.18), vest.ceilingY / 2, vestMidZ, { collide: true });
    addBox(scene, matBrass, 0.05, 0.05, vestLen - 0.8, side * (vest.halfWidth - 0.05), 0.95, vestMidZ);
  }
  // Back entrance portal wall (closes vestibule behind spawn)
  addBox(scene, matTitanium, vest.halfWidth * 2 + 0.6, vest.ceilingY + 0.2, 0.36, 0, vest.ceilingY / 2, vest.zEnd + 0.18, { collide: true });

  // Vaulted Architectural Dome & Space Oculus (frames stars overhead)
  for (let i = 0; i < 12; i++) {
    const a = (i / 12) * TAU;
    const curve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(Math.sin(a) * wallR, BUILDING.wallHeight - 0.2, -Math.cos(a) * wallR),
      new THREE.Vector3(Math.sin(a) * 14.2, 21.4, -Math.cos(a) * 14.2),
      new THREE.Vector3(Math.sin(a) * 6.8, BUILDING.domePeakY, -Math.cos(a) * 6.8),
    ]);
    const rib = new THREE.Mesh(new THREE.TubeGeometry(curve, 28, 0.22, 8, false), matTitanium);
    scene.add(rib);
  }
  const oculusRing = new THREE.Mesh(new THREE.TorusGeometry(6.8, 0.22, 12, 72), matBrass);
  oculusRing.rotation.x = Math.PI / 2;
  oculusRing.position.y = BUILDING.domePeakY;
  scene.add(oculusRing);

  // =========================================================================
  // 2. REAL WALKABLE SWITCHBACK STAIRS (1F -> 2F West, 2F -> 3F East)
  // =========================================================================
  for (const landing of STAIR_LANDINGS) {
    const w = landing.maxX - landing.minX;
    const d = landing.maxZ - landing.minZ;
    addBox(scene, matConcrete, w, 0.24, d, (landing.minX + landing.maxX) / 2, landing.y - 0.12, (landing.minZ + landing.maxZ) / 2, { collide: true, receive: true });
    // Guard rail along outer edge of mid-landing
    addBox(scene, matGlass, w, 1.05, 0.05, (landing.minX + landing.maxX) / 2, landing.y + 0.54, landing.minZ + 0.05, { collide: true });
    addBox(scene, matBrass, w, 0.05, 0.08, (landing.minX + landing.maxX) / 2, landing.y + 1.08, landing.minZ + 0.05);
  }

  for (const flight of STAIR_FLIGHTS) {
    const dz = flight.zEnd - flight.zStart;
    const dy = flight.yEnd - flight.yStart;
    const horizLen = Math.abs(dz);
    const slopeLen = Math.hypot(horizLen, dy);
    const stepD = horizLen / flight.steps;
    const stepH = dy / flight.steps;
    const dirZ = Math.sign(dz);

    // Visual architectural treads with recessed warm step lights
    for (let s = 0; s < flight.steps; s++) {
      const zPos = flight.zStart + dirZ * (s + 0.5) * stepD;
      const yPos = flight.yStart + (s + 0.5) * stepH;
      addBox(scene, matTitanium, flight.width - 0.08, stepH, stepD + 0.04, flight.xCenter, yPos, zPos, { receive: true });
      if (s % 3 === 0) {
        addBox(scene, matWarmLed, flight.width - 0.4, 0.015, 0.02, flight.xCenter, yPos + stepH * 0.45, zPos - dirZ * (stepD * 0.48));
      }
    }

    // Smooth invisible BVH collision ramp aligned along the tread nosings for silky stair walking
    const pitchAngle = Math.atan2(dy, horizLen) * (dirZ > 0 ? -1 : 1);
    const ramp = addBox(
      scene,
      matCollider,
      flight.width,
      0.24,
      slopeLen + 0.35,
      flight.xCenter,
      (flight.yStart + flight.yEnd) / 2 - 0.06,
      (flight.zStart + flight.zEnd) / 2,
      { rotX: pitchAngle, collide: true },
    );
    ramp.name = `stair-ramp-${flight.id}`;

    // Side stringers & glass balustrades
    for (const side of [-1, 1]) {
      const sx = flight.xCenter + side * (flight.width / 2);
      addBox(scene, matTitanium, 0.09, 0.28, slopeLen + 0.2, sx, (flight.yStart + flight.yEnd) / 2 - 0.04, (flight.zStart + flight.zEnd) / 2, { rotX: pitchAngle });
      addBox(scene, matBrass, 0.05, 0.06, slopeLen + 0.2, sx, (flight.yStart + flight.yEnd) / 2 + 1.02, (flight.zStart + flight.zEnd) / 2, { rotX: pitchAngle });
      addBox(scene, matCollider, 0.08, 1.15, slopeLen + 0.2, sx, (flight.yStart + flight.yEnd) / 2 + 0.55, (flight.zStart + flight.zEnd) / 2, { rotX: pitchAngle, collide: true });
    }
  }

  // =========================================================================
  // 3. PANORAMIC GLASS ELEVATOR (NORTH ATRIUM, SMOOTH 1F <-> 2F <-> 3F)
  // =========================================================================
  const elev = BUILDING.elevator;
  const shaftH = FLOORS[2].y + 4.4;
  // Twin vertical guide rails & glass back shaft
  for (const sx of [-1, 1]) {
    addBox(scene, matTitanium, 0.18, shaftH, 0.22, elev.x + sx * (elev.width / 2 + 0.16), shaftH / 2, elev.z - elev.depth / 2 - 0.06);
    addBox(scene, matCyanLed, 0.03, shaftH - 0.8, 0.04, elev.x + sx * (elev.width / 2 + 0.05), shaftH / 2, elev.z - elev.depth / 2 + 0.02);
  }
  // Shaft back & side collision walls (so player doesn't walk off the shaft edge when cabin is away)
  addBox(scene, matCollider, elev.width + 0.3, shaftH, 0.16, elev.x, shaftH / 2, elev.z - elev.depth / 2 - 0.14, { collide: true });
  for (const sx of [-1, 1]) {
    addBox(scene, matCollider, 0.16, shaftH, elev.depth + 0.3, elev.x + sx * (elev.width / 2 + 0.14), shaftH / 2, elev.z, { collide: true });
  }

  // Elevator cabin group (moves smoothly on Y)
  const elevatorCabin = new THREE.Group();
  elevatorCabin.position.set(elev.x, FLOORS[0].y, elev.z);
  scene.add(elevatorCabin);

  const cabinFallback = new THREE.Group();
  addBox(cabinFallback, matConcrete, elev.width, 0.18, elev.depth, 0, -0.09, 0, { receive: true });
  addBox(cabinFallback, matBrass, elev.width + 0.06, 0.04, elev.depth + 0.06, 0, -0.01, 0);
  addBox(cabinFallback, matTitanium, elev.width + 0.06, 0.14, elev.depth + 0.06, 0, elev.cabinHeight, 0);
  addBox(cabinFallback, matGlass, elev.width - 0.2, elev.cabinHeight - 0.3, 0.03, 0, elev.cabinHeight / 2, -elev.depth / 2 + 0.05);
  elevatorCabin.add(cabinFallback);

  void assets.loadGltf('assets/models/elevator-cabin.glb').then(gltf => {
    if (!gltf) return;
    cabinFallback.visible = false;
    elevatorCabin.add(gltf.scene.clone(true));
    onAssetReady?.();
  });

  // Interior floor selection buttons inside the cabin (interactable with reticle + E)
  for (const floor of FLOORS) {
    const btn = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.22, 0.22), matCyanLed);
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
  for (const floor of FLOORS) {
    const callPost = addBox(scene, matTitanium, 0.22, 1.25, 0.18, elev.x + elev.width / 2 + 0.42, floor.y + 0.625, elev.z + elev.depth / 2 + 0.36);
    const callBtn = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.26, 0.22), matCyanLed);
    callBtn.position.set(elev.x + elev.width / 2 + 0.42, floor.y + 1.08, elev.z + elev.depth / 2 + 0.46);
    callBtn.userData.interactable = {
      kind: 'elevator-call',
      floor: floor.index,
      label: `呼叫全景电梯至 ${floor.code}`,
    } satisfies InteractableKind;
    scene.add(callBtn);
    interactableMeshes.push(callBtn);
    void callPost;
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
  // 4. CENTRAL HOLOGRAPHIC STAR SCULPTURE (REFINED, RESTRAINED CENTERPIECE)
  // =========================================================================
  const plinth = new THREE.Mesh(new THREE.CylinderGeometry(3.4, 3.85, 0.72, 64), matTitanium);
  plinth.position.set(0, 0.36, 0);
  plinth.receiveShadow = true;
  scene.add(plinth);
  colliderMeshes.push(plinth);

  const plinthBrass = new THREE.Mesh(new THREE.TorusGeometry(3.5, 0.06, 8, 64), matBrass);
  plinthBrass.rotation.x = Math.PI / 2;
  plinthBrass.position.y = 0.74;
  scene.add(plinthBrass);

  const starGroup = new THREE.Group();
  starGroup.position.set(0, 8.6, 0);
  scene.add(starGroup);

  const hologramMat = new THREE.ShaderMaterial({
    uniforms: { time: { value: 0 }, color: { value: new THREE.Color('#7be8e2') } },
    vertexShader: `varying vec3 vNormal; varying vec3 vView; varying vec3 vPos;
      void main(){ vec4 mv = modelViewMatrix * vec4(position,1.0); vView = -mv.xyz; vNormal = normalize(normalMatrix * normal); vPos = position; gl_Position = projectionMatrix * mv; }`,
    fragmentShader: `uniform float time; uniform vec3 color; varying vec3 vNormal; varying vec3 vView; varying vec3 vPos;
      void main(){
        float rim = pow(1.0 - abs(dot(normalize(vNormal), normalize(vView))), 2.4);
        float scan = pow(0.5 + 0.5 * sin(vPos.y * 12.0 - time * 1.4), 16.0);
        gl_FragColor = vec4(color * (0.45 + rim * 2.1 + scan * 0.5), 0.08 + rim * 0.48 + scan * 0.08);
      }`,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  });
  starGroup.add(new THREE.Mesh(new THREE.SphereGeometry(2.15, 40, 28), new THREE.MeshStandardMaterial({ color: '#0a222c', emissive: '#083a4a', emissiveIntensity: 0.55, roughness: 0.35, metalness: 0.45 })));
  starGroup.add(new THREE.Mesh(new THREE.SphereGeometry(2.35, 48, 32), hologramMat));

  const orbitalRings: THREE.Group[] = [];
  for (let i = 0; i < 3; i++) {
    const orbit = new THREE.Group();
    orbit.rotation.set(0.45 + i * 0.72, i * 0.8, i * 0.5);
    const radius = 3.05 + i * 0.62;
    const torus = new THREE.Mesh(new THREE.TorusGeometry(radius, 0.032, 8, 96, TAU * 0.85), i === 1 ? matCyanLed : matBrass);
    torus.rotation.x = Math.PI / 2;
    orbit.add(torus);
    starGroup.add(orbit);
    orbitalRings.push(orbit);
  }

  // Subtle floating dust + deep space sky outside 3F panoramic dome
  let seed = 9182;
  const rand = () => { seed = (Math.imul(1664525, seed) + 1013904223) >>> 0; return seed / 4294967296; };
  const starPts: number[] = [];
  for (let i = 0; i < 1800; i++) {
    const a = rand() * TAU;
    const c = -0.15 + rand() * 1.15;
    const r = 95 + rand() * 240;
    const s = Math.sqrt(Math.max(0, 1 - c * c));
    starPts.push(r * s * Math.sin(a), r * c, r * s * Math.cos(a));
  }
  const starFieldGeo = new THREE.BufferGeometry();
  starFieldGeo.setAttribute('position', new THREE.Float32BufferAttribute(starPts, 3));
  const starField = new THREE.Points(starFieldGeo, new THREE.PointsMaterial({ size: 0.42, color: '#cfe4f2', transparent: true, opacity: 0.85, depthWrite: false, fog: false }));
  scene.add(starField);

  const planetMat = new THREE.ShaderMaterial({
    vertexShader: `varying vec3 vN; varying vec3 vL; void main(){ vN = normal; vL = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: `varying vec3 vN; varying vec3 vL; void main(){
      float sun = max(0.0, dot(normalize(vN), normalize(vec3(-0.9, 0.55, 0.45))));
      float band = 0.94 + 0.06 * sin(vL.y * 0.55);
      vec3 c = mix(vec3(0.015, 0.03, 0.05), vec3(0.22, 0.36, 0.44), pow(sun, 1.7)) * band;
      gl_FragColor = vec4(c, 1.0);
    }`,
  });
  const planet = new THREE.Mesh(new THREE.SphereGeometry(22, 40, 28), planetMat);
  planet.position.set(78, 52, -135);
  scene.add(planet);

  // =========================================================================
  // 5. MODULAR BLENDER ASSETS: 2F BOOKSHELVES, 1F/3F READING DESKS, HOLO KIOSKS
  // =========================================================================
  const shelfAnchors: THREE.Group[] = [];
  for (const spec of BOOKSHELVES) {
    const anchor = new THREE.Group();
    anchor.name = spec.id;
    anchor.position.set(spec.x, spec.y, spec.z);
    anchor.rotation.y = spec.rotationY;
    scene.add(anchor);
    shelfAnchors.push(anchor);

    // Lightweight collision box for the shelf carcass
    addBox(anchor, matCollider, 2.62, 2.95, 0.66, 0, 1.475, 0, { collide: true });

    // Category nameplate plane + glowing collection trim bar mounted on shelf crown
    const plateMat = new THREE.MeshBasicMaterial({ map: makeNameplateTexture(`书廊 ${String(spec.bayIndex + 1).padStart(2, '0')}`, 'COLLECTION / ARCHIVE') });
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(1.36, 0.17), plateMat);
    plate.position.set(0, 2.84, 0.365);
    anchor.add(plate);
    shelfNameplates.push(plate);

    const trimMat = new THREE.MeshBasicMaterial({ color: '#3b6d72' });
    resources.add(trimMat);
    const trimGeo = new THREE.BoxGeometry(2.36, 0.022, 0.026);
    resources.add(trimGeo);
    const trimBar = new THREE.Mesh(trimGeo, trimMat);
    trimBar.position.set(0, 2.73, 0.36);
    anchor.add(trimBar);
    shelfTrims.push(trimMat);
    const fallback = new THREE.Group();
    fallback.name = 'shelf-fallback';
    addBox(fallback, matTitanium, 2.6, 2.95, 0.56, 0, 1.475, -0.04, { shadow: true, receive: true });
    anchor.add(fallback);
  }

  void assets.loadGltf('assets/models/sci-fi-bookshelf.glb').then(gltf => {
    if (!gltf) return;
    for (const anchor of shelfAnchors) {
      const fb = anchor.getObjectByName('shelf-fallback');
      if (fb) fb.visible = false;
      const clone = gltf.scene.clone(true);
      clone.traverse(node => {
        if (node instanceof THREE.Mesh) {
          node.castShadow = true;
          node.receiveShadow = true;
        }
      });
      anchor.add(clone);
    }
    onAssetReady?.();
  });

  // 1F & 3F Reading Desk Suites (with sit-down chair interactables + tabletop book slots)
  const deskAnchors: Array<{ group: THREE.Group; spec: typeof DESKS[number] }> = [];
  for (const spec of DESKS) {
    const group = new THREE.Group();
    group.name = spec.id;
    group.position.set(spec.x, spec.y, spec.z);
    group.rotation.y = spec.rotationY;
    scene.add(group);
    deskAnchors.push({ group, spec });

    // Desk collision volume
    addBox(group, matCollider, 1.92, 0.80, 0.96, 0, 0.40, 0, { collide: true });

    // Chair interactable hit box (press E to sit smoothly!)
    const chairHit = new THREE.Mesh(new THREE.BoxGeometry(0.88, 1.05, 0.88), matCollider);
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
    fb.name = 'desk-fallback';
    addBox(fb, matTitanium, 1.9, 0.08, 0.92, 0, 0.74, 0, { shadow: true, receive: true });
    addBox(fb, matCharcoal, 0.56, 0.82, 0.56, 0.06, 0.42, 0.88);
    group.add(fb);
  }

  void Promise.all([
    assets.loadGltf('assets/models/sci-fi-desk.glb'),
    assets.loadGltf('assets/models/quiet-pod.glb'),
  ]).then(([deskGltf, podGltf]) => {
    if (!deskGltf && !podGltf) return;
    for (const { group, spec } of deskAnchors) {
      const sourceGltf = spec.floor === 2 && podGltf ? podGltf : deskGltf;
      if (!sourceGltf) continue;
      const fb = group.getObjectByName('desk-fallback');
      if (fb) fb.visible = false;
      const clone = sourceGltf.scene.clone(true);
      clone.traverse(node => {
        if (node instanceof THREE.Mesh) {
          node.castShadow = true;
          node.receiveShadow = true;
          if (node.material instanceof THREE.MeshStandardMaterial && node.material.emissiveIntensity > 1.2 && node.name.includes('Holo')) {
            node.material = node.material.clone();
            node.material.emissiveIntensity = 0.65;
          }
        }
      });
      group.add(clone);
    }
    onAssetReady?.();
  });

  // Holographic Search Kiosks on 1F & 2F
  const kioskAnchors: THREE.Group[] = [];
  for (const spec of KIOSKS) {
    const group = new THREE.Group();
    group.name = spec.id;
    group.position.set(spec.x, spec.y, spec.z);
    group.rotation.y = spec.rotationY;
    scene.add(group);
    kioskAnchors.push(group);

    addBox(group, matCollider, 1.32, 1.85, 0.86, 0, 0.92, 0, { collide: true });
    const hit = new THREE.Mesh(new THREE.BoxGeometry(1.36, 1.92, 0.96), matCollider);
    hit.position.set(0, 0.96, 0);
    hit.userData.interactable = {
      kind: 'kiosk',
      floor: spec.floor,
      label: `打开 ${spec.label}（检索并光带导航）`,
    } satisfies InteractableKind;
    group.add(hit);
    interactableMeshes.push(hit);

    const fb = new THREE.Group();
    fb.name = 'kiosk-fallback';
    addBox(fb, matTitanium, 0.9, 1.1, 0.55, 0, 0.55, 0, { shadow: true });
    addBox(fb, matCyanLed, 0.95, 0.5, 0.04, 0, 1.48, -0.18);
    group.add(fb);
  }

  void assets.loadGltf('assets/models/holo-kiosk.glb').then(gltf => {
    if (!gltf) return;
    for (const anchor of kioskAnchors) {
      const fb = anchor.getObjectByName('kiosk-fallback');
      if (fb) fb.visible = false;
      const clone = gltf.scene.clone(true);
      clone.traverse(node => {
        if (node instanceof THREE.Mesh && node.material instanceof THREE.MeshStandardMaterial) {
          if (node.material.emissiveIntensity > 1.0) {
            node.material = node.material.clone();
            node.material.emissiveIntensity = 0.72;
            node.material.opacity = 0.82;
          }
        }
      });
      anchor.add(clone);
    }
    onAssetReady?.();
  });

  // =========================================================================
  // 6. PHYSICAL BOOKS ON 2F SHELVES + 1F/2F FEATURE TABLES (DATA-DRIVEN!)
  // =========================================================================
  const physicalBooksGroup = new THREE.Group();
  physicalBooksGroup.name = 'physical-library-books';
  scene.add(physicalBooksGroup);

  const bookSlotMap = new Map<string, { floor: FloorIndex; position: THREE.Vector3; label: string }>();

  function clearPhysicalBooks() {
    for (const entry of physicalBooks) {
      const idx = interactableMeshes.indexOf(entry.mesh);
      if (idx !== -1) interactableMeshes.splice(idx, 1);
      entry.mesh.geometry.dispose();
      for (const m of entry.materials) m.dispose();
      entry.mesh.removeFromParent();
    }
    physicalBooks.length = 0;
    for (const tex of bookTextures) tex.dispose();
    bookTextures.clear();
    bookSlotMap.clear();
  }

  function loadCoverIntoMaterial(url: string, material: THREE.MeshStandardMaterial) {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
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

  function populateLibraryBooks(books: LibraryBook[]) {
    clearPhysicalBooks();

    const COLLECTION_ACCENTS = ['#8be9df', '#e8be7d', '#b4a0e6', '#8cceac', '#e88799', '#7eb8ef'];
    const SLOTS_PER_BAY = 48; // 4 tiers × 12 books per tier (6 left + 6 right)

    // Group real books by collection and spill large collections into adjacent shelf bays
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

    // Update shelf electronic nameplates & LED trim bars with collection accents
    shelfNameplates.forEach((plate, idx) => {
      const assigned = bayAssignments[idx];
      const mat = plate.material as THREE.MeshBasicMaterial;
      mat.map?.dispose();
      if (assigned) {
        mat.map = makeNameplateTexture(assigned.colName, assigned.partLabel, assigned.accent);
        shelfTrims[idx]?.color.set(assigned.accent);
      } else {
        mat.map = makeNameplateTexture(`书廊 ${String(idx + 1).padStart(2, '0')}`, 'AVAILABLE BAY · 空闲书架', '#567c82');
        shelfTrims[idx]?.color.set('#2c4b52');
      }
      mat.needsUpdate = true;
    });

    // 6A. Place real books on 1F open reading desks (up to 4 most recent books lying on the walnut tabletop)
    const deskBooks = books.slice(0, 4);
    deskBooks.forEach((book, idx) => {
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
      const mesh = new THREE.Mesh(new THREE.BoxGeometry(bw, bh, bd), mats);
      mesh.position.set(-0.34, 0.80, 0.08);
      mesh.rotation.y = 0.16;
      mesh.castShadow = true;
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
      physicalBooks.push({ slotId, mesh, baseLocalZ: mesh.position.z, pullAmount: 0, book, floor: 0, worldPos, materials: [coverMat, spineMat] });
      bookSlotMap.set(book.id, { floor: 0, position: worldPos.clone(), label: `${deskEntry.spec.label} · 《${book.title}》` });
    });

    // 6B. Place real books standing upright on 2F modular bookshelves (up to 720 volumes across 15 bays)
    const tierHeights = [1.26, 1.78, 0.74, 0.22];
    let globalIdx = 0;

    bayAssignments.forEach((bay, shelfIdx) => {
      const anchor = shelfAnchors[shelfIdx];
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

        const spineTex = makeSpineTexture(book.title, book.author, accent, bg);
        const coverTex = makeFallbackCoverTexture(book.title, book.author, accent, bg);
        bookTextures.add(spineTex);
        bookTextures.add(coverTex);

        const spineMat = new THREE.MeshStandardMaterial({ map: spineTex, roughness: 0.48, metalness: 0.1 });
        const coverMat = new THREE.MeshStandardMaterial({ map: coverTex, roughness: 0.45, metalness: 0.08 });
        const bodyMat = new THREE.MeshStandardMaterial({ color: bg, roughness: 0.62 });
        loadCoverIntoMaterial(book.coverUrl, coverMat);

        const mats = [coverMat, bodyMat, matPaper, bodyMat, spineMat, matPaper];
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(thickness, height, depth), mats);

        const localX = subBay * 0.62 + (subPos - 2.5) * 0.165;
        const localY = tierHeights[tier] + height / 2 + 0.025;
        const baseLocalZ = 0.16;
        mesh.position.set(localX, localY, baseLocalZ);
        mesh.castShadow = true;
        anchor.add(mesh);

        const worldPos = new THREE.Vector3();
        anchor.updateMatrixWorld(true);
        mesh.getWorldPosition(worldPos);
        const slotId = `shelf-book-${book.id}`;
        mesh.userData.interactable = {
          kind: 'book',
          book,
          label: `抽出《${book.title}》(${book.format.toUpperCase()} · ${book.pageCount}${book.format === 'epub' ? '章' : '页'})`,
          floor: 1,
          slotId,
          worldPos,
        } satisfies InteractableKind;
        interactableMeshes.push(mesh);
        physicalBooks.push({ slotId, mesh, baseLocalZ, pullAmount: 0, book, floor: 1, worldPos, materials: [spineMat, coverMat, bodyMat] });

        bookSlotMap.set(book.id, {
          floor: 1,
          position: worldPos.clone(),
          label: `2F ${bay.colName} · 《${book.title}》`,
        });
      });
    });
    // 6C. If the user has no personal books yet (or in static preview), place the 6 curated exhibits on 2F & 1F desks
    if (books.length === 0) {
      EXHIBITS.forEach((exhibit, idx) => {
        const anchor = shelfAnchors[idx % shelfAnchors.length];
        const thickness = 0.062, height = 0.38, depth = 0.27;
        const spineTex = makeSpineTexture(exhibit.title, exhibit.id, exhibit.color, '#162c38');
        const coverTex = makeFallbackCoverTexture(exhibit.title, exhibit.english, exhibit.color, '#132732');
        bookTextures.add(spineTex);
        bookTextures.add(coverTex);
        const spineMat = new THREE.MeshStandardMaterial({ map: spineTex, roughness: 0.44, metalness: 0.15 });
        const coverMat = new THREE.MeshStandardMaterial({ map: coverTex, roughness: 0.42, metalness: 0.12 });
        const bodyMat = new THREE.MeshStandardMaterial({ color: '#162c38', roughness: 0.56 });
        const mesh = new THREE.Mesh(new THREE.BoxGeometry(thickness, height, depth), [coverMat, bodyMat, matPaper, bodyMat, spineMat, matPaper]);
        const baseLocalZ = 0.18;
        mesh.position.set(-0.62, 1.26 + height / 2 + 0.025, baseLocalZ);
        anchor.add(mesh);

        const worldPos = new THREE.Vector3();
        anchor.updateMatrixWorld(true);
        mesh.getWorldPosition(worldPos);
        const slotId = `curated-${exhibit.id}`;
        mesh.userData.interactable = {
          kind: 'book',
          exhibit,
          label: exhibit.document ? `抽出典藏《${exhibit.title}》（可阅读示例 PDF）` : `查看典藏《${exhibit.title}》`,
          floor: 1,
          slotId,
          worldPos,
        } satisfies InteractableKind;
        interactableMeshes.push(mesh);
        physicalBooks.push({ slotId, mesh, baseLocalZ, pullAmount: 0, exhibit, floor: 1, worldPos, materials: [spineMat, coverMat, bodyMat] });
      });
    }
    onAssetReady?.();
  }

  // Initial curated fallback until personal library loads
  populateLibraryBooks([]);

  let hoveredSlotId: string | null = null;
  let highlightedBookId: string | null = null;
  let time = 0;

  function setWarm(warm: boolean) {
    envWarm = warm;
    const preferred = warm ? warmEnv : nightEnv;
    scene.environment = preferred ?? fallbackEnv.texture;
    scene.environmentIntensity = preferred ? (warm ? 0.74 : 0.65) : 0.45;
    keyLight.color.set(warm ? '#ffe1b5' : '#d8e6f2');
    keyLight.intensity = warm ? 2.9 : 2.4;
    warmAtriumLight.intensity = warm ? 120 : 85;
    coreGlowLight.color.set(warm ? '#f0be7a' : '#6ce0dc');
    matCyanLed.emissive.set(warm ? '#eab974' : '#58d8d2');
  }

  function update(dt: number, paused: boolean): boolean {
    let dirty = false;

    // Panoramic elevator motion runs even if ambient star rotation is paused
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

    // Smooth pull-out animation for hovered or wayfinder-targeted physical books on the shelves
    for (const item of physicalBooks) {
      const isHovered = item.slotId === hoveredSlotId;
      const isTargeted = highlightedBookId !== null && item.book?.id === highlightedBookId;
      const want = isHovered ? 1 : isTargeted ? 0.88 + 0.12 * Math.sin(time * 5.0) : 0;
      if (isTargeted || Math.abs(item.pullAmount - want) > 0.005) {
        item.pullAmount += (want - item.pullAmount) * Math.min(1, dt * 12);
        if (item.floor === 1) {
          item.mesh.position.z = item.baseLocalZ + item.pullAmount * 0.16;
        } else {
          item.mesh.position.y = 0.80 + item.pullAmount * 0.06;
        }
        dirty = true;
      }
    }

    if (!paused && dt > 0) {
      time += dt;
      hologramMat.uniforms.time.value = time;
      orbitalRings.forEach((orbit, i) => {
        orbit.rotation.y = i * 0.8 + time * (0.06 + i * 0.03);
      });
      starField.rotation.y = time * 0.004;
      planet.rotation.y = time * 0.012;
      dirty = true;
    }

    return dirty;
  }

  return {
    scene,
    assets,
    colliderMeshes,
    interactableMeshes,
    getElevatorState,
    callElevator,
    setOnElevatorArrive(cb: () => void) { onElevatorArrive = cb; },
    setOnAssetReady(cb: () => void) { onAssetReady = cb; },
    setHoveredSlot(slotId: string | null) { hoveredSlotId = slotId; },
    setHighlightedBook(bookId: string | null) { highlightedBookId = bookId; },
    getShelfCapacity() { return shelfAnchors.length * 48; },
    populateLibraryBooks,
    getBookLocation(bookId: string) { return bookSlotMap.get(bookId) ?? null; },
    setWarm,
    update,
    dispose() {
      clearPhysicalBooks();
      scene.traverse(obj => {
        const { geometry, material } = obj as Partial<THREE.Mesh>;
        if (geometry) resources.add(geometry);
        for (const m of Array.isArray(material) ? material : material ? [material] : []) resources.add(m);
      });
      for (const r of resources) r.dispose();
    },
  };
}
