import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { DESKS } from './architecture-layout.ts';

type Finish = 'brass' | 'dark' | 'warm' | 'wood' | 'leather';
type Placement = { x: number; y: number; z: number; rotationY: number };
type Parts = Map<Finish, THREE.BufferGeometry[]>;

export const BENCHES = [45, 135, 225, 315].map(degrees => {
  const angle = THREE.MathUtils.degToRad(degrees);
  return { x: Math.sin(angle) * 9.8, y: 0, z: -Math.cos(angle) * 9.8, rotationY: -angle };
});

function add(parts: Parts, finish: Finish, geometry: THREE.BufferGeometry, x: number, y: number, z: number) {
  // RoundedBoxGeometry is non-indexed. Keep the indices on the other parts when merging.
  if (!geometry.index) geometry.setIndex(Array.from({ length: geometry.attributes.position.count }, (_, i) => i));
  if (!parts.has(finish)) parts.set(finish, []);
  parts.get(finish)!.push(geometry.translate(x, y, z));
}

function turned(profile: [radius: number, height: number][], segments = 20) {
  return new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), segments);
}

/** The intersecting diagonal seams pull the leather down most where the stitches meet. */
function cushion() {
  const pad = new THREE.BoxGeometry(1.76, 0.10, 0.56, 36, 2, 12);
  // The flat underside sits flush on the walnut frame and is never visible.
  const normals = pad.attributes.normal;
  pad.setIndex(Array.from(pad.index!.array).filter(i => normals.getY(i) !== -1));
  pad.clearGroups();
  const p = pad.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    const u = x / 0.88, v = z / 0.28;
    const corner = Math.pow(u * v, 12);
    const edge = Math.max(Math.abs(u) ** 24, Math.abs(v) ** 8);
    const seamA = Math.cos(Math.PI * (3 * u + v)) ** 6;
    const seamB = Math.cos(Math.PI * (3 * u - v)) ** 6;
    const loft = y > 0 ? (0.018 - (seamA + seamB) * 0.014) * (1 - edge) - edge * 0.016 : 0;
    const inset = Math.abs(y) * 0.28 + corner * 0.024;
    p.setXYZ(i, x - inset * u, y + loft, z - inset * v);
  }
  pad.computeVertexNormals();
  return pad;
}

function lounge() {
  const parts: Parts = new Map();
  add(parts, 'wood', new RoundedBoxGeometry(1.85, 0.072, 0.62, 2, 0.018), 0, 0.358, 0);
  add(parts, 'leather', cushion(), 0, 0.444, 0);
  add(parts, 'brass', new THREE.BoxGeometry(1.852, 0.008, 0.622), 0, 0.347, 0);
  for (const end of [-1, 1]) {
    const x = end * 0.78;
    add(parts, 'wood', new RoundedBoxGeometry(0.10, 0.045, 0.55, 1, 0.009), x, 0.302, 0);
    for (const side of [-1, 1]) {
      const z = side * 0.22;
      add(parts, 'brass', new THREE.CylinderGeometry(0.034, 0.042, 0.044, 12), x, 0.022, z);
      add(parts, 'wood', turned([[0.03, 0.04], [0.046, 0.06], [0.032, 0.10], [0.053, 0.284]], 12), x, 0, z);
      add(parts, 'brass', new THREE.CylinderGeometry(0.056, 0.053, 0.018, 12), x, 0.272, z);
    }
    add(parts, 'wood', new THREE.BoxGeometry(0.045, 0.043, 0.44), x, 0.129, 0);
  }
  add(parts, 'brass', new THREE.CylinderGeometry(0.013, 0.013, 1.55, 10).rotateZ(Math.PI / 2), 0, 0.13, 0);

  // Weighted foot, flared brass ferrules and dark central spindle.
  const lampX = 1.28;
  add(parts, 'dark', new THREE.CylinderGeometry(0.208, 0.224, 0.036, 24), lampX, 0.018, 0);
  add(parts, 'brass', turned([
    [0.218, 0.02], [0.218, 0.032], [0.195, 0.047], [0.13, 0.05], [0.08, 0.08],
    [0.046, 0.145], [0.046, 0.168], [0.024, 0.182], [0.024, 0.31], [0.031, 0.318],
    [0.031, 0.336], [0.018, 0.342], [0.018, 1.47], [0.035, 1.49], [0.035, 1.51],
    [0.024, 1.518], [0.024, 1.61], [0.062, 1.676], [0.062, 1.70],
  ]), lampX, 0, 0);
  add(parts, 'wood', new THREE.CylinderGeometry(0.022, 0.023, 1.14, 14), lampX, 0.91, 0);

  // A fluted silk shade, folded between the top and bottom gallery rings.
  const shade = new THREE.CylinderGeometry(0.147, 0.242, 0.316, 72);
  const pos = shade.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const a = Math.atan2(pos.getX(i), pos.getZ(i));
    const scale = 1 + 0.027 * Math.cos(a * 18);
    pos.setXYZ(i, pos.getX(i) * scale, pos.getY(i), pos.getZ(i) * scale);
  }
  shade.computeVertexNormals();
  add(parts, 'warm', shade, lampX, 1.85, 0);
  add(parts, 'brass', turned([[0.232, 1.689], [0.254, 1.684], [0.252, 1.702], [0.231, 1.702]], 32), lampX, 0, 0);
  add(parts, 'brass', turned([
    [0.158, 1.994], [0.157, 2.008], [0.136, 2.019], [0.056, 2.026],
    [0.024, 2.048], [0.031, 2.066], [0.001, 2.113],
  ], 24), lampX, 0, 0);
  for (let i = 0; i < 6; i++) {
    const a = i * Math.PI / 3;
    const rib = new THREE.CylinderGeometry(0.004, 0.005, 0.33, 6).rotateX(-0.30).rotateY(a);
    add(parts, 'brass', rib, lampX + Math.sin(a) * 0.20, 1.85, Math.cos(a) * 0.20);
  }
  return parts;
}

function writingDesk() {
  const parts: Parts = new Map();
  // A brass-edged pen rest to the right of the folio, clear of the touch strip.
  add(parts, 'brass', new RoundedBoxGeometry(0.254, 0.01, 0.095, 1, 0.004), 0.43, 0.777, 0.188);
  add(parts, 'leather', new RoundedBoxGeometry(0.243, 0.005, 0.084, 1, 0.002), 0.43, 0.784, 0.188);
  add(parts, 'dark', new THREE.CylinderGeometry(0.008, 0.006, 0.143, 12).rotateZ(-Math.PI / 2), 0.438, 0.794, 0.188);
  add(parts, 'brass', new THREE.CylinderGeometry(0.006, 0.0007, 0.024, 10).rotateZ(-Math.PI / 2), 0.355, 0.794, 0.188);
  add(parts, 'brass', new THREE.CylinderGeometry(0.009, 0.009, 0.007, 12).rotateZ(-Math.PI / 2), 0.462, 0.794, 0.188);
  add(parts, 'brass', new THREE.BoxGeometry(0.044, 0.003, 0.004), 0.486, 0.803, 0.188);
  add(parts, 'dark', turned([[0.046, 0], [0.048, 0.009], [0.039, 0.052], [0.023, 0.059], [0.023, 0.067]], 10), 0.674, 0.772, 0.184);
  add(parts, 'brass', new THREE.CylinderGeometry(0.029, 0.029, 0.013, 16), 0.674, 0.843, 0.184);
  // Connect the lamp elbow, chair arms and castors of the desk model.
  add(parts, 'brass', new THREE.CylinderGeometry(0.022, 0.022, 0.077, 14).rotateX(Math.PI / 2), -0.68, 1.204, -0.198);
  for (const side of [-1, 1]) {
    add(parts, 'brass', new THREE.CylinderGeometry(0.014, 0.014, 0.18, 10), 0.05 + side * 0.26, 0.537, 0.91);
  }
  for (let i = 0; i < 5; i++) {
    const a = i * Math.PI * 2 / 5;
    const wheel = new THREE.CylinderGeometry(0.018, 0.018, 0.034, 12).rotateZ(Math.PI / 2).rotateY(a);
    add(parts, 'dark', wheel, 0.05 + Math.sin(a) * 0.3, 0.03, 0.88 + Math.cos(a) * 0.3);
  }
  return parts;
}

function readingPod() {
  const parts: Parts = new Map();
  // The side table is 0.658 m high. Seat the cup ahead of the tilted holographic panel.
  add(parts, 'brass', new THREE.CylinderGeometry(0.321, 0.321, 0.008, 48, 1, true), 0.68, 0.64, 0.12);
  add(parts, 'brass', new THREE.CylinderGeometry(0.08, 0.067, 0.008, 24), 0.55, 0.662, 0.25);
  add(parts, 'dark', turned([
    [0.031, 0], [0.032, 0.008], [0.042, 0.024], [0.047, 0.079], [0.042, 0.079],
    [0.04, 0.042], [0.001, 0.042],
  ]), 0.55, 0.666, 0.25);
  add(parts, 'brass', new THREE.CylinderGeometry(0.0475, 0.0475, 0.006, 20, 1, true), 0.55, 0.7415, 0.25);
  add(parts, 'brass', new THREE.TorusGeometry(0.021, 0.004, 6, 12, Math.PI).rotateZ(-Math.PI / 2), 0.59, 0.71, 0.25);
  return parts;
}

export function addReadingFurniture(mountBatch: (batch: THREE.InstancedMesh) => void, materials: Record<Finish, THREE.MeshStandardMaterial>) {
  // One indexed draw per finish and suite, regardless of the number of placements.
  function mount(name: string, parts: Parts, placements: Placement[]) {
    for (const [finish, geometries] of parts) {
      const geometry = mergeGeometries(geometries, false);
      for (const part of geometries) part.dispose();
      const mesh = new THREE.InstancedMesh(geometry, materials[finish], placements.length);
      mesh.name = `${name}-${finish}`;
      mesh.castShadow = finish !== 'warm';
      mesh.receiveShadow = finish !== 'warm';
      const matrix = new THREE.Matrix4();
      placements.forEach(({ x, y, z, rotationY }, i) => {
        mesh.setMatrixAt(i, matrix.makeRotationY(rotationY).setPosition(x, y, z));
      });
      mountBatch(mesh);
    }
  }

  mount('lounge', lounge(), BENCHES);
  return {
    addDeskDetails() { mount('writing-desk', writingDesk(), DESKS.filter(d => d.floor === 0)); },
    addPodDetails() { mount('reading-pod', readingPod(), DESKS.filter(d => d.floor === 2)); },
  };
}
