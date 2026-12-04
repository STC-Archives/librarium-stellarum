import { BOOKSHELVES, BUILDING, DESKS, FLOORS, KIOSKS, type FloorIndex } from './architecture-layout';

export type RadarSnapshot = {
  x: number;
  z: number;
  yaw: number;
  floor: FloorIndex;
  target: { x: number; z: number; floor: FloorIndex } | null;
};

/**
 * Lightweight Canvas2D architectural floor radar (bottom-right HUD).
 * Redraws only when pose, floor, or wayfinder target changes.
 */
export function createFloorRadar(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d')!;
  const size = 148;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = size * dpr;
  canvas.height = size * dpr;
  ctx.scale(dpr, dpr);

  const cx = size / 2;
  const cy = size / 2;
  const scale = (size * 0.41) / (BUILDING.outerRadius + 4);
  const toScreen = (wx: number, wz: number): [number, number] => [cx + wx * scale, cy + wz * scale];

  let lastSig = '';
  let visible = true;

  function draw(snap: RadarSnapshot) {
    if (!visible) return;
    const sig = `${snap.floor}|${snap.x.toFixed(1)}|${snap.z.toFixed(1)}|${snap.yaw.toFixed(2)}|${snap.target ? `${snap.target.floor}:${snap.target.x.toFixed(1)}:${snap.target.z.toFixed(1)}` : ''}`;
    if (sig === lastSig) return;
    lastSig = sig;

    ctx.clearRect(0, 0, size, size);

    // Outer circular dial
    ctx.beginPath();
    ctx.arc(cx, cy, size / 2 - 2, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(6, 17, 26, 0.84)';
    ctx.fill();
    ctx.strokeStyle = 'rgba(143, 236, 227, 0.28)';
    ctx.lineWidth = 1.2;
    ctx.stroke();

    // Building outer perimeter
    const floorSpec = FLOORS[snap.floor];
    ctx.beginPath();
    ctx.arc(cx, cy, BUILDING.outerRadius * scale, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(160, 210, 218, 0.42)';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Inner atrium ring on 2F & 3F (or star plinth on 1F)
    ctx.beginPath();
    ctx.arc(cx, cy, (snap.floor === 0 ? 3.8 : floorSpec.innerRadius) * scale, 0, Math.PI * 2);
    ctx.strokeStyle = snap.floor === 0 ? 'rgba(214, 177, 119, 0.55)' : 'rgba(143, 236, 227, 0.26)';
    ctx.lineWidth = 1;
    ctx.stroke();

    // 2F Skybridge
    if (snap.floor === 1) {
      const [bx1, by] = toScreen(-BUILDING.skybridge2F.spanHalfX, BUILDING.skybridge2F.z);
      const [bx2] = toScreen(BUILDING.skybridge2F.spanHalfX, BUILDING.skybridge2F.z);
      ctx.strokeStyle = 'rgba(214, 177, 119, 0.65)';
      ctx.lineWidth = 3.5;
      ctx.beginPath();
      ctx.moveTo(bx1, by);
      ctx.lineTo(bx2, by);
      ctx.stroke();

      // 15 2F Shelf bays
      ctx.fillStyle = 'rgba(143, 236, 227, 0.68)';
      for (const bay of BOOKSHELVES) {
        const [sx, sy] = toScreen(bay.x, bay.z);
        ctx.fillRect(sx - 2, sy - 2, 4, 4);
      }
    }

    // Desks on current floor
    ctx.fillStyle = 'rgba(214, 177, 119, 0.72)';
    for (const desk of DESKS) {
      if (desk.floor !== snap.floor) continue;
      const [dx, dy] = toScreen(desk.x, desk.z);
      ctx.beginPath();
      ctx.arc(dx, dy, 2.4, 0, Math.PI * 2);
      ctx.fill();
    }

    // Kiosks on current floor
    ctx.fillStyle = '#7ff2e8';
    for (const kiosk of KIOSKS) {
      if (kiosk.floor !== snap.floor) continue;
      const [kx, ky] = toScreen(kiosk.x, kiosk.z);
      ctx.fillRect(kx - 2.2, ky - 2.2, 4.4, 4.4);
    }

    // North Panoramic Elevator indicator
    const [ex, ey] = toScreen(BUILDING.elevator.x, BUILDING.elevator.z);
    ctx.strokeStyle = '#7ff2e8';
    ctx.lineWidth = 1.4;
    ctx.strokeRect(ex - 4, ey - 3.5, 8, 7);

    // Wayfinder target beacon
    if (snap.target) {
      const targetPos = snap.target.floor === snap.floor
        ? toScreen(snap.target.x, snap.target.z)
        : [ex, ey] as [number, number];
      ctx.beginPath();
      ctx.arc(targetPos[0], targetPos[1], 5.5, 0, Math.PI * 2);
      ctx.strokeStyle = '#8fece3';
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(targetPos[0], targetPos[1], 2.4, 0, Math.PI * 2);
      ctx.fillStyle = '#e8be7d';
      ctx.fill();
    }

    // Player heading cone & dot (yaw=0 looks toward -Z -> screen UP)
    const [px, py] = toScreen(snap.x, snap.z);
    const angle = -Math.PI / 2 - snap.yaw;
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.arc(px, py, 16, angle - 0.42, angle + 0.42);
    ctx.closePath();
    const grad = ctx.createRadialGradient(px, py, 1, px, py, 16);
    grad.addColorStop(0, 'rgba(143, 236, 227, 0.45)');
    grad.addColorStop(1, 'rgba(143, 236, 227, 0.02)');
    ctx.fillStyle = grad;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(px, py, 3.2, 0, Math.PI * 2);
    ctx.fillStyle = '#ffffff';
    ctx.fill();
    ctx.strokeStyle = '#6fe6dc';
    ctx.lineWidth = 1.4;
    ctx.stroke();

    // Cardinal N label + floor tag
    ctx.fillStyle = 'rgba(214, 177, 119, 0.9)';
    ctx.font = '600 9px ui-monospace, monospace';
    ctx.textAlign = 'center';
    ctx.fillText('N', cx, 13);
    ctx.fillStyle = 'rgba(143, 236, 227, 0.85)';
    ctx.fillText(floorSpec.code, cx, size - 7);
  }

  return {
    draw,
    setVisible(next: boolean) {
      visible = next;
      if (next) lastSig = '';
    },
    get visible() { return visible; },
  };
}
