import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { BUILDING, FLOORS } from './architecture-layout';

const TAU = Math.PI * 2;
type Finish = 'wood' | 'dark' | 'brass' | 'lamp';
type Finishes = Record<Finish, THREE.MeshStandardMaterial>;

// Recessed, sealed archive stacks on the 1F perimeter. The player-facing
// collection on 2F is separate and uses actual, individually pickable books.
function archiveTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 1536;
  canvas.height = 960;
  const ctx = canvas.getContext('2d')!;
  const palette = ['#895239', '#405456', '#945638', '#385363', '#704236', '#403737', '#946136', '#66413e', '#3a5446'];
  let seed = 92;
  const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);
  ctx.fillStyle = '#160f10';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  for (let row = 0; row < 6; row++) {
    const base = 160 * (row + 1);
    for (let x = 0; x < canvas.width;) {
      const w = Math.floor(15 + rand() * 23);
      const h = Math.floor(108 + rand() * 43);
      const tint = palette[Math.floor(rand() * palette.length)];
      const binding = ctx.createLinearGradient(x, 0, x + w, 0);
      binding.addColorStop(0, '#21191a');
      binding.addColorStop(.23, tint);
      binding.addColorStop(.62, tint);
      binding.addColorStop(1, '#20181a');
      ctx.fillStyle = binding;
      ctx.fillRect(x, base - h, w - 1, h);
      ctx.fillStyle = rand() < .2 ? '#895939' : '#ddb178';
      const band = base - h + 12 + rand() * 14;
      for (const y of [band, band + 5, base - 16]) ctx.fillRect(x + 3, y, w - 7, 1.8);
      if (rand() > .35) {
        ctx.fillRect(x + w / 2 - 1.5, band + 16, 3, 5);
        ctx.fillRect(x + 5, band + 29, w - 11, 1.2);
      }
      x += w + (rand() < .06 ? 15 : 0);
    }
    const light = ctx.createLinearGradient(0, base - 160, 0, base);
    light.addColorStop(0, '#f2984744');
    light.addColorStop(.36, '#ef994c0a');
    light.addColorStop(.85, '#150b1038');
    light.addColorStop(1, '#0f0811ca');
    ctx.fillStyle = light;
    ctx.fillRect(0, base - 160, canvas.width, 160);
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;
  return map;
}

/** Layered joinery in local bay coordinates. +Z faces into the reading hall. */
function arcadeBay() {
  const groups = new Map<Finish, THREE.BufferGeometry[]>();
  function add(finish: Finish, geometry: THREE.BufferGeometry) {
    if (!groups.has(finish)) groups.set(finish, []);
    groups.get(finish)!.push(geometry);
  }
  function block(finish: Finish, x: number, y: number, z: number, w: number, h: number, d: number) {
    add(finish, new THREE.BoxGeometry(w, h, d).translate(x, y, z));
  }
  // Recessed wainscot, stepped sill, crown moulding and bookcase dividers.
  block('wood', 0, .58, .035, 4.64, 1.16, .16);
  for (const x of [-1.48, 0, 1.48]) {
    block('dark', x, .61, .116, 1.31, .67, .025);
    block('wood', x, .61, .132, 1.23, .59, .022);
  }
  for (const y of [.13, 1.085, 3.55, 4.79]) {
    block('wood', 0, y, .115, 4.74, .146, .24);
    block('brass', 0, y + .024, .244, 4.74, .022, .032);
  }
  for (const x of [-.74, .74]) block('wood', x, 2.34, .072, .066, 2.37, .23);
  for (let i = 1; i < 6; i++) block('wood', 0, 1.16 + i * .386, .092, 4.53, .037, .21);
  // One pilaster on each side with a brass cap, reeded shaft and lantern.
  for (const sign of [-1, 1]) {
    const x = sign * 2.245;
    block('wood', x, 2.31, .14, .24, 4.54, .25);
    block('brass', x - sign * .067, 2.28, .275, .021, 4.16, .023);
    for (const y of [.31, 3.38, 4.58]) block('brass', x, y, .16, .31, .068, .30);
    block('dark', x, 2.41, .29, .13, 1.07, .081);
    block('lamp', x, 2.41, .34, .066, .76, .065);
    for (const y of [2, 2.82]) block('brass', x, y, .345, .12, .084, .10);
  }
  for (const [r, thickness, z, finish] of [
    [2.19, .084, .093, 'wood'], [2.105, .023, .16, 'brass'], [1.98, .014, .12, 'lamp'],
  ] as const) {
    const arch = new THREE.TorusGeometry(r, thickness, 5, 24, Math.PI);
    add(finish, arch.scale(1, .47, 1).translate(0, 3.57, z));
  }
  for (let i = 1; i < 8; i++) {
    const a = Math.PI * i / 8;
    const dx = Math.cos(a) * 1.98, dy = Math.sin(a) * .93;
    add('brass', new THREE.BoxGeometry(Math.hypot(dx, dy), .027, .031)
      .rotateZ(Math.atan2(dy, dx)).translate(dx / 2, 3.57 + dy / 2, .09));
  }
  add('brass', new THREE.TorusGeometry(.38, .034, 6, 20, Math.PI).translate(0, 3.57, .14));
  block('lamp', 0, 3.465, .145, 4.18, .024, .035);
  return groups;
}

export function addArcade(mountBatch: (batch: THREE.InstancedMesh) => void, finishes: Finishes) {
  const matrices: THREE.Matrix4[] = [];
  const ground: THREE.Matrix4[] = [];
  const radius = BUILDING.outerRadius - .4;
  for (let i = 0; i < 24; i++) {
    const a = (i + .5) * TAU / 24;
    const doorway = i === 11 || i === 12;
    for (const floor of FLOORS.slice(0, 2)) {
      if (doorway && floor.index === 0) continue;
      const matrix = new THREE.Matrix4().makeRotationY(-a)
        .setPosition(radius * Math.sin(a), floor.y, -radius * Math.cos(a));
      matrices.push(matrix);
      if (floor.index === 0) ground.push(matrix);
    }
  }
  function place(geometry: THREE.BufferGeometry, material: THREE.Material, transforms: THREE.Matrix4[]) {
    const instances = new THREE.InstancedMesh(geometry, material, transforms.length);
    transforms.forEach((matrix, i) => instances.setMatrixAt(i, matrix));
    instances.receiveShadow = true;
    mountBatch(instances);
  }
  for (const [finish, parts] of arcadeBay()) {
    place(mergeGeometries(parts), finishes[finish], matrices);
    parts.forEach(part => part.dispose());
  }
  const map = archiveTexture();
  const volumes = new THREE.MeshStandardMaterial({
    map, emissiveMap: map, emissive: '#ffc888', emissiveIntensity: .65, roughness: .87,
  });
  place(new THREE.PlaneGeometry(4.43, 2.316).translate(0, 2.318, .052), volumes, ground);
  return { dispose() { map.dispose(); } };
}

// A separate set of concentric brass rebates and radial divisions for the
// compass rose. All are on one horizontal surface, merged into a single batch.
export function addCompass(scene: THREE.Scene, brass: THREE.Material) {
  const parts: THREE.BufferGeometry[] = [];
  for (const radius of [4.33, 4.41, 5.12, 5.24, 9.8, 14.6]) {
    parts.push(new THREE.RingGeometry(radius - .018, radius + .018, 128).rotateX(-Math.PI / 2));
  }
  for (let i = 0; i < 144; i++) {
    const a = i * TAU / 144;
    const length = i % 6 === 0 ? .59 : i % 3 === 0 ? .32 : .14;
    parts.push(new THREE.PlaneGeometry(i % 6 === 0 ? .054 : .022, length)
      .rotateX(-Math.PI / 2).translate(0, 0, 5.075 - length / 2).rotateY(a));
    if (i % 9 !== 0) continue;
    const r = i % 18 === 0 ? 8.92 : 6.35;
    const point = new THREE.BufferGeometry();
    point.setAttribute('position', new THREE.Float32BufferAttribute([
      0, 0, 5.32, -.18, 0, 5.67, 0, 0, r, .18, 0, 5.67, 0, 0, 5.94,
    ], 3));
    point.setAttribute('uv', new THREE.Float32BufferAttribute([.5, 0, 0, .16, .5, 1, 1, .16, .5, .25], 2));
    point.setIndex([0, 1, 2, 0, 4, 3]);
    point.computeVertexNormals();
    parts.push(point.rotateY(a));
  }
  const rose = new THREE.Mesh(mergeGeometries(parts), brass);
  rose.position.y = .006;
  scene.add(rose);
  parts.forEach(part => part.dispose());
}

// Recessed barrel vault and backlit seal at the south end of the library.
// Keep the ribs shallow enough to clear the full-width walking route.
export function addVestibule(
  scene: THREE.Scene, finishes: Finishes,
  box: (material: THREE.Material, w: number, h: number, d: number, x: number, y: number, z: number) => void,
) {
  const { wood, dark, brass, lamp } = finishes;
  const { zStart, zEnd, halfWidth, ceilingY } = BUILDING.vestibule;
  const midZ = (zStart + zEnd) / 2;
  const length = zEnd - zStart;
  const arches: THREE.BufferGeometry[] = [];
  const panel = new THREE.MeshStandardMaterial({ color: '#19404b', roughness: .72 });
  for (const side of [-1, 1]) {
    const x = side * (halfWidth - .14);
    box(wood, .17, .86, length, x, .51, midZ);
    for (const y of [.13, .95, 2.47]) {
      box(wood, .28, .13, length, x, y, midZ);
      box(brass, .3, .024, length, x, y + .025, midZ);
    }
    for (let i = 0; i < 4; i++) {
      const z = zStart + (i + .5) * length / 4;
      box(panel, .08, 1.28, 1.74, x, 1.7, z);
      for (const offset of [-.885, .885]) box(brass, .076, 1.28, .028, x - side * .015, 1.7, z + offset);
      box(dark, .26, .83, .18, x, 1.76, z);
      box(lamp, .085, .59, .078, x - side * .16, 1.76, z);
      for (const y of [1.44, 2.08]) box(brass, .17, .056, .162, x - side * .145, y, z);
    }
    for (let i = 0; i <= 4; i++) {
      const z = zStart + i * length / 4;
      box(wood, .31, 2.39, .24, x, 1.25, z);
      box(brass, .03, 2.06, .038, x - side * .16, 1.23, z);
      for (const y of [.18, 2.345]) box(brass, .35, .09, .33, x, y, z);
    }
    for (const dx of [1.18, 1.28]) box(brass, .026, .015, length, side * dx, .004, midZ);
  }
  box(panel, 2.6, .014, length, 0, -.002, midZ);
  for (let i = 0; i <= 4; i++) {
    const z = zStart + i * length / 4;
    for (const [radius, tube] of [[3.14, .062], [2.99, .027]]) {
      arches.push(new THREE.TorusGeometry(radius, tube, 6, 38, Math.PI)
        .scale(1, .24, 1).translate(0, 2.39, z));
    }
    box(brass, .22, .12, .18, 0, ceilingY - .245, z);
  }
  const y = ceilingY * .49;
  const z = zEnd - .12;
  for (const [r, tube] of [[1.43, .052], [1.32, .02], [1.04, .018]]) {
    arches.push(new THREE.TorusGeometry(r, tube, 6, 72).translate(0, y, z));
  }
  for (let i = 0; i < 72; i++) {
    const a = i * TAU / 72;
    arches.push(new THREE.BoxGeometry(.022, i % 6 === 0 ? .218 : .078, .032)
      .translate(0, 1.17, 0).rotateZ(a).translate(0, y, z));
  }
  for (const side of [-1, 1]) {
    box(wood, 1.37, 2.97, .15, side * 2.36, y, zEnd - .01);
    for (const x of [1.68, 3.04]) box(brass, .056, 2.97, .04, x * side, y, z);
    for (const dy of [-.12, 0, .12]) box(brass, 1.68, .03, .04, 2.25 * side, y + dy, z);
  }
  scene.add(new THREE.Mesh(mergeGeometries(arches), brass));
  arches.forEach(part => part.dispose());

  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 512;
  const ctx = canvas.getContext('2d')!;
  ctx.translate(256, 256);
  const enamel = ctx.createRadialGradient(0, -60, 10, 0, 0, 256);
  enamel.addColorStop(0, '#215460');
  enamel.addColorStop(1, '#091524');
  ctx.fillStyle = enamel;
  ctx.fillRect(-256, -256, 512, 512);
  ctx.fillStyle = '#ffdb96';
  ctx.textAlign = 'center';
  ctx.font = 'bold 52px "Songti SC", serif';
  ctx.fillText('星 穹 档 案 馆', 0, 16, 330);
  ctx.font = '21px Georgia, serif';
  ctx.fillText('THE ASTRAL ARCHIVE', 0, 62);
  for (const [x, y, r] of [[0, -89, 54], [-79, -80, 13], [79, -80, 13], [0, 105, 14]]) {
    ctx.beginPath();
    for (let i = 0; i < 16; i++) {
      const a = i * TAU / 16;
      const ri = r * (i % 2 ? .21 : i % 4 ? .59 : 1);
      ctx.lineTo(x + Math.cos(a) * ri, y + Math.sin(a) * ri);
    }
    ctx.closePath();
    ctx.fill();
  }
  const map = new THREE.CanvasTexture(canvas);
  map.colorSpace = THREE.SRGBColorSpace;
  const sign = new THREE.Mesh(new THREE.CircleGeometry(1.43, 72),
    new THREE.MeshStandardMaterial({ map, emissiveMap: map, emissive: '#ffdda8', emissiveIntensity: 1.35 }));
  sign.rotation.y = Math.PI;
  sign.position.set(0, y, z + .025);
  scene.add(sign);
  return map;
}
