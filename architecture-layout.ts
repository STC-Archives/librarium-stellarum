export type FloorIndex = 0 | 1 | 2;

export type FloorSpec = {
  index: FloorIndex;
  code: '1F' | '2F' | '3F';
  label: string;
  subtitle: string;
  y: number;
  innerRadius: number;
  outerRadius: number;
};

export type StairOpening = {
  floor: FloorIndex;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
};

export type StairFlight = {
  id: string;
  fromFloor: FloorIndex;
  toFloor: FloorIndex;
  xCenter: number;
  width: number;
  zStart: number;
  yStart: number;
  zEnd: number;
  yEnd: number;
  steps: number;
};

export type StairLanding = {
  id: string;
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
  y: number;
};

export type BookshelfPlacement = {
  id: string;
  bayIndex: number;
  floor: FloorIndex;
  x: number;
  y: number;
  z: number;
  rotationY: number;
};

export type DeskPlacement = {
  id: string;
  floor: FloorIndex;
  label: string;
  x: number;
  y: number;
  z: number;
  rotationY: number;
  /** World-space seated eye position and look target when sitting at this desk. */
  seatEye: [number, number, number];
  seatLook: [number, number, number];
};

export type KioskPlacement = {
  id: string;
  floor: FloorIndex;
  label: string;
  x: number;
  y: number;
  z: number;
  rotationY: number;
};

export const FLOORS: readonly FloorSpec[] = [
  { index: 0, code: '1F', label: '1F · 迎宾中庭', subtitle: '入口廊道、全息检索台与开放阅览区', y: 0.0, innerRadius: 3.7, outerRadius: 19.5 },
  { index: 1, code: '2F', label: '2F · 环形主书廊', subtitle: '分类实体书架区与跨中庭玻璃连廊', y: 5.4, innerRadius: 10.6, outerRadius: 19.5 },
  { index: 2, code: '3F', label: '3F · 穹顶观星静读区', subtitle: '全景星空长廊与独立静读舱', y: 10.8, innerRadius: 11.6, outerRadius: 19.5 },
] as const;

export const BUILDING = {
  outerRadius: 19.5,
  wallHeight: 17.6,
  domePeakY: 23.0,
  slabThickness: 0.36,
  vestibule: {
    halfWidth: 3.4,
    zStart: 18.6,
    zEnd: 27.4,
    ceilingY: 3.35,
  },
  spawn: {
    x: -5.8,
    y: 0,
    z: 9.0,
    yaw: -0.57,
    pitch: 0.305,
  },
  entrance: {
    x: 0,
    y: 0,
    z: 24.4,
    yaw: 0,
    pitch: 0.04,
  },
  elevator: {
    x: 0,
    z: -13.2,
    width: 3.0,
    depth: 2.8,
    cabinHeight: 3.1,
    speed: 3.4,
    entryZ: -11.2,
  },
  skybridge2F: {
    y: 5.4,
    z: 8.4,
    halfWidth: 1.55,
    spanHalfX: 11.4,
  },
} as const;

export const STAIR_OPENINGS: readonly StairOpening[] = [
  // Cutout in 2F slab for the West 1F -> 2F switchback stair
  { floor: 1, minX: -17.1, maxX: -11.5, minZ: -2.6, maxZ: 6.3 },
  // Cutout in 3F slab for the East 2F -> 3F switchback stair
  { floor: 2, minX: 11.5, maxX: 17.1, minZ: -2.6, maxZ: 6.3 },
];

export const STAIR_FLIGHTS: readonly StairFlight[] = [
  // West 1F -> 2F switchback
  { id: 'west-lower', fromFloor: 0, toFloor: 1, xCenter: -15.6, width: 2.4, zStart: 6.2, yStart: 0.0, zEnd: -0.2, yEnd: 2.7, steps: 15 },
  { id: 'west-upper', fromFloor: 0, toFloor: 1, xCenter: -13.0, width: 2.4, zStart: -0.2, yStart: 2.7, zEnd: 6.2, yEnd: 5.4, steps: 15 },
  // East 2F -> 3F switchback
  { id: 'east-lower', fromFloor: 1, toFloor: 2, xCenter: 15.6, width: 2.4, zStart: 6.2, yStart: 5.4, zEnd: -0.2, yEnd: 8.1, steps: 15 },
  { id: 'east-upper', fromFloor: 1, toFloor: 2, xCenter: 13.0, width: 2.4, zStart: -0.2, yStart: 8.1, zEnd: 6.2, yEnd: 10.8, steps: 15 },
];

export const STAIR_LANDINGS: readonly StairLanding[] = [
  { id: 'west-mid', minX: -17.0, maxX: -11.6, minZ: -2.4, maxZ: -0.1, y: 2.7 },
  { id: 'east-mid', minX: 11.6, maxX: 17.0, minZ: -2.4, maxZ: -0.1, y: 8.1 },
];

// 15 modular sci-fi bookshelves on 2F perimeter (radius 18.2m, facing center; 48 volumes/bay = 720 physical slots).
// Angles avoid the North elevator shaft (angle ~0), West stairwell (around -PI/2), and East stairwell (around +PI/2).
const BOOKSHELF_ANGLES_2F = [
  -2.92, -2.62, -2.32, -2.02,
  -1.02, -0.74, -0.48, -0.24,
  0.24, 0.48, 0.74, 1.02,
  2.02, 2.38, 2.78,
];
export const BOOKSHELVES: readonly BookshelfPlacement[] = BOOKSHELF_ANGLES_2F.map((angle, index) => {
  const radius = 18.2;
  const x = Math.sin(angle) * radius;
  const z = -Math.cos(angle) * radius;
  return {
    id: `shelf-2f-${String(index + 1).padStart(2, '0')}`,
    bayIndex: index,
    floor: 1,
    x,
    y: FLOORS[1].y,
    z,
    // Shelf front (+Z in local model) faces inward toward origin (0, y, 0).
    rotationY: -angle,
  };
});

function makeDesk(id: string, floor: FloorIndex, label: string, radius: number, angle: number, faceOutward = false): DeskPlacement {
  const y = FLOORS[floor].y;
  const x = Math.sin(angle) * radius;
  const z = -Math.cos(angle) * radius;
  // The desk chair faces local -Z. The 3F lounge chair and its open side
  // face +Z, with the curved walnut screen behind the seat at local -Z.
  const rotationY = Math.PI - angle;
  const sinR = Math.sin(rotationY);
  const cosR = Math.cos(rotationY);
  const seatX = faceOutward ? 0 : 0.06;
  const seatZ = faceOutward ? -0.32 : 0.88;
  const eyeX = x + seatX * cosR + seatZ * sinR;
  const eyeZ = z - seatX * sinR + seatZ * cosR;
  const lookZLocal = faceOutward ? 2.4 : -2.4;
  const lookX = x + lookZLocal * sinR;
  const lookZ = z + lookZLocal * cosR;
  return {
    id,
    floor,
    label,
    x,
    y,
    z,
    rotationY,
    seatEye: [eyeX, y + 1.18, eyeZ],
    seatLook: [lookX, y + (faceOutward ? 1.7 : 1.02), lookZ],
  };
}

export const DESKS: readonly DeskPlacement[] = [
  // 1F open reading alcoves (facing central atrium)
  makeDesk('desk-1f-w1', 0, '1F 西侧阅览桌', 11.6, -2.28, false),
  makeDesk('desk-1f-e1', 0, '1F 东侧阅览桌', 11.6, 2.28, false),
  makeDesk('desk-1f-w2', 0, '1F 西北阅览桌', 12.2, -0.78, false),
  makeDesk('desk-1f-e2', 0, '1F 东北阅览桌', 12.2, 0.78, false),
  // 3F stargazing quiet reading pods (facing outward toward the panoramic space dome!)
  makeDesk('desk-3f-nw', 2, '3F 北西观星静读舱', 15.6, -0.58, true),
  makeDesk('desk-3f-ne', 2, '3F 北东观星静读舱', 15.6, 0.29, true),
  makeDesk('desk-3f-sw', 2, '3F 南西观星静读舱', 15.6, -2.42, true),
  makeDesk('desk-3f-se', 2, '3F 南东观星静读舱', 15.6, 2.42, true),
];

export const KIOSKS: readonly KioskPlacement[] = [
  { id: 'kiosk-1f', floor: 0, label: '1F 全息检索终端', x: 0, y: FLOORS[0].y, z: 12.6, rotationY: 0 },
  { id: 'kiosk-2f', floor: 1, label: '2F 书廊检索终端', x: 3.6, y: FLOORS[1].y, z: -11.8, rotationY: -0.32 },
];

export function floorForY(y: number): FloorSpec {
  if (y >= 8.2) return FLOORS[2];
  if (y >= 3.0) return FLOORS[1];
  return FLOORS[0];
}
