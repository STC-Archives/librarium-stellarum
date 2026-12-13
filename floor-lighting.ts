import * as THREE from 'three';
import { BUILDING, DESKS, KIOSKS, type FloorSpec } from './architecture-layout';
import { BENCHES } from './reading-furniture';

/**
 * Approximate diffuse light from the fixed fixtures. The tile UVs repeat, so
 * project a second set onto the slab in plan view. The vertical edges and
 * underside sample a black texel. Cutouts are inherited from the mesh itself.
 */
export function floorLighting(geometry: THREE.BufferGeometry, floor: FloorSpec) {
  const canvas = document.createElement('canvas');
  const size = 384;
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#000';
  ctx.fillRect(0, 0, size, size);
  const span = (BUILDING.outerRadius + 1) * 2;
  ctx.translate(size / 2, size / 2);
  ctx.scale(size / span, size / span);
  ctx.globalCompositeOperation = 'lighter';
  function pool(x: number, z: number, r: number, color: string, energy: number) {
    const gradient = ctx.createRadialGradient(x, z, 0, x, z, r);
    gradient.addColorStop(0, color);
    gradient.addColorStop(.4, color + '92');
    gradient.addColorStop(1, color + '00');
    ctx.fillStyle = gradient;
    ctx.globalAlpha = energy;
    ctx.fillRect(x - r, z - r, r * 2, r * 2);
  }

  const amber = '#ff8f40';
  const ice = '#54ccff';
  for (let i = 0; i < 24; i++) {
    const a = i * Math.PI / 12;
    if (floor.index < 2) {
      if (floor.index === 0 && i === 12) continue;
      pool(Math.sin(a) * 18.25, -Math.cos(a) * 18.25, 3.1, amber, .54);
    } else if (i % 2) {
      pool(Math.sin(a) * 18.6, -Math.cos(a) * 18.6, 3.6, ice, .18);
    }
  }
  if (floor.index === 0) {
    for (const { x, z, rotationY } of BENCHES) {
      pool(x + 1.28 * Math.cos(rotationY), z - 1.28 * Math.sin(rotationY), 2.45, amber, .94);
    }
    for (let i = 0; i < 36; i++) {
      const a = i * Math.PI / 18;
      pool(3.9 * Math.cos(a), 3.9 * Math.sin(a), 1.1, ice, .24);
    }
  }
  for (const desk of DESKS) {
    if (desk.floor === floor.index) pool(desk.x, desk.z, 2.9, amber, .72);
  }
  for (const kiosk of KIOSKS) {
    if (kiosk.floor === floor.index) pool(kiosk.x, kiosk.z, 1.9, ice, .69);
  }
  pool(BUILDING.elevator.x, BUILDING.elevator.entryZ, 2.9, ice, .29);

  const { position, normal } = geometry.attributes;
  const lightUV = new THREE.BufferAttribute(new Float32Array(position.count * 2), 2);
  for (let i = 0; i < position.count; i++) {
    if (normal.getY(i) > .95) lightUV.setXY(i, .5 + position.getX(i) / span, .5 - position.getZ(i) / span);
  }
  geometry.setAttribute('uv1', lightUV);
  const lightMap = new THREE.CanvasTexture(canvas);
  lightMap.channel = 1;
  return lightMap;
}
