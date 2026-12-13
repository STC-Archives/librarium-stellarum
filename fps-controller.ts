import * as THREE from 'three';
import { MeshBVH } from 'three-mesh-bvh';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { BUILDING, FLOORS, floorForY, type FloorIndex } from './architecture-layout.ts';

export type SeatAnchor = {
  id: string;
  label: string;
  eye: THREE.Vector3;
  look: THREE.Vector3;
};

export type ElevatorState = {
  y: number;
  targetFloor: FloorIndex;
  moving: boolean;
  inside: (pos: THREE.Vector3) => boolean;
};

export type FpsStateSnapshot = {
  position: [number, number, number];
  yaw: number;
  pitch: number;
  floor: FloorIndex;
  floorCode: '1F' | '2F' | '3F';
  floorLabel: string;
  seated: boolean;
  pointerLocked: boolean;
  inElevator: boolean;
};

const CAPSULE_RADIUS = 0.36;
const CAPSULE_HEIGHT = 1.68;
const EYE_HEIGHT = 1.56;
const WALK_SPEED = 4.6;
const SPRINT_SPEED = 7.4;
const GRAVITY = 22.0;

/**
 * First-person capsule physics controller backed by three-mesh-bvh.
 * Supports smooth stair climbing, wall sliding, panoramic elevator vertical riding,
 * Pointer Lock + drag-to-look fallback, and smooth sit-down camera transitions.
 */
export function createFpsController({
  camera,
  canvas,
  colliderMeshes,
  colliderGeometries = [],
  getElevator,
  blocked,
  reducedMotion,
  invalidate,
  onFootstep,
  onFloorChange,
  onInteract,
  onCallElevatorFloor,
  onStandUp,
}: {
  camera: THREE.PerspectiveCamera;
  canvas: HTMLCanvasElement;
  colliderMeshes: THREE.Mesh[];
  colliderGeometries?: THREE.BufferGeometry[];
  getElevator: () => ElevatorState;
  blocked: () => boolean;
  reducedMotion: MediaQueryList;
  invalidate: () => void;
  onFootstep?: (onStairs: boolean) => void;
  onFloorChange?: (floor: FloorIndex) => void;
  onInteract?: () => boolean;
  onCallElevatorFloor?: (floor: FloorIndex) => void;
  onStandUp?: () => void;
}) {
  // Build merged static collision BVH from all architectural floor, wall, rail, and stair ramp geometries.
  const worldGeos: THREE.BufferGeometry[] = [];
  for (const mesh of colliderMeshes) {
    mesh.updateWorldMatrix(true, false);
    const cloned = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
    cloned.applyMatrix4(mesh.matrixWorld);
    for (const attr of Object.keys(cloned.attributes)) {
      if (attr !== 'position') cloned.deleteAttribute(attr);
    }
    worldGeos.push(cloned);
  }
  for (const rawGeo of colliderGeometries) {
    const g = rawGeo.index ? rawGeo.toNonIndexed() : rawGeo;
    for (const attr of Object.keys(g.attributes)) {
      if (attr !== 'position') g.deleteAttribute(attr);
    }
    worldGeos.push(g);
    if (g !== rawGeo) rawGeo.dispose();
  }
  colliderGeometries.length = 0;
  const merged = mergeGeometries(worldGeos, false);
  for (const geo of worldGeos) geo.dispose();
  const bvh = new MeshBVH(merged);

  const playerPos = new THREE.Vector3(BUILDING.spawn.x, BUILDING.spawn.y, BUILDING.spawn.z);
  let velocityY = 0;
  let grounded = true;
  let yaw: number = BUILDING.spawn.yaw;
  let pitch: number = BUILDING.spawn.pitch;
  let currentFloor: FloorIndex = 0;
  let stepDistance = 0;
  let bobPhase = 0;
  let lastElevatorY = getElevator().y;

  // Seat transition state
  let seat: SeatAnchor | null = null;
  let standPos = new THREE.Vector3();
  let standYaw = 0;
  let standPitch = 0;
  let seatBlend = 0;
  let seatedStartEye = new THREE.Vector3();
  let seatedStartQuat = new THREE.Quaternion();
  let seatedTargetQuat = new THREE.Quaternion();

  const keys = new Set<string>();
  let dragging = false;
  let lastPointerX = 0;
  let lastPointerY = 0;
  let pointerDownX = 0;
  let pointerDownY = 0;
  let pointerMoved = false;

  // Scratch math objects for zero-GC physics step
  const tempBox = new THREE.Box3();
  const tempMat = new THREE.Matrix4();
  const tempSegment = new THREE.Line3();
  const tempVector = new THREE.Vector3();
  const tempVector2 = new THREE.Vector3();
  const triPoint = new THREE.Vector3();
  const capsulePoint = new THREE.Vector3();
  const forward = new THREE.Vector3();
  const right = new THREE.Vector3();
  const moveVec = new THREE.Vector3();
  const euler = new THREE.Euler(0, 0, 0, 'YXZ');

  function syncCamera(bobOffset = 0) {
    if (seat) {
      const t = seatBlend * seatBlend * (3 - 2 * seatBlend);
      camera.position.lerpVectors(seatedStartEye, seat.eye, t);
      camera.quaternion.slerpQuaternions(seatedStartQuat, seatedTargetQuat, t);
      return;
    }
    camera.position.set(playerPos.x, playerPos.y + EYE_HEIGHT + bobOffset, playerPos.z);
    euler.set(pitch, yaw, 0, 'YXZ');
    camera.quaternion.setFromEuler(euler);
  }

  function resolveCapsuleCollision(pos: THREE.Vector3): boolean {
    let hitGround = false;
    // Segment runs from foot sphere center to head sphere center.
    tempSegment.start.set(pos.x, pos.y + CAPSULE_RADIUS, pos.z);
    tempSegment.end.set(pos.x, pos.y + CAPSULE_HEIGHT - CAPSULE_RADIUS, pos.z);

    tempBox.makeEmpty();
    tempBox.expandByPoint(tempSegment.start);
    tempBox.expandByPoint(tempSegment.end);
    tempBox.min.addScalar(-CAPSULE_RADIUS - 0.06);
    tempBox.max.addScalar(CAPSULE_RADIUS + 0.06);

    bvh.shapecast({
      intersectsBounds: box => box.intersectsBox(tempBox),
      intersectsTriangle: tri => {
        const dist = tri.closestPointToSegment(tempSegment, triPoint, capsulePoint);
        if (dist < CAPSULE_RADIUS) {
          const depth = CAPSULE_RADIUS - dist;
          tempVector.subVectors(capsulePoint, triPoint);
          if (tempVector.lengthSq() < 1e-10) {
            tri.getNormal(tempVector);
          } else {
            tempVector.normalize();
          }
          // Floor / ramp support normal threshold (up to ~48 deg slope)
          if (tempVector.y > 0.62) {
            hitGround = true;
          }
          tempVector.multiplyScalar(depth);
          tempSegment.start.add(tempVector);
          tempSegment.end.add(tempVector);
          tempBox.min.add(tempVector);
          tempBox.max.add(tempVector);
        }
      },
    });

    pos.set(tempSegment.start.x, tempSegment.start.y - CAPSULE_RADIUS, tempSegment.start.z);
    return hitGround;
  }

  function teleportTo(x: number, y: number, z: number, nextYaw = yaw, nextPitch = 0) {
    if (seat) standUp();
    playerPos.set(x, y, z);
    velocityY = 0;
    grounded = true;
    yaw = nextYaw;
    pitch = THREE.MathUtils.clamp(nextPitch, -1.35, 1.35);
    const floor = floorForY(playerPos.y).index;
    if (floor !== currentFloor) {
      currentFloor = floor;
      onFloorChange?.(floor);
    }
    syncCamera(0);
    invalidate();
  }

  function sitAt(anchor: SeatAnchor) {
    if (document.pointerLockElement === canvas) document.exitPointerLock();
    keys.clear();
    if (!seat) {
      standPos.copy(playerPos);
      standYaw = yaw;
      standPitch = pitch;
    }
    seat = anchor;
    seatBlend = reducedMotion.matches ? 1 : 0;
    seatedStartEye.copy(camera.position);
    seatedStartQuat.copy(camera.quaternion);
    tempMat.lookAt(anchor.eye, anchor.look, camera.up);
    seatedTargetQuat.setFromRotationMatrix(tempMat);
    syncCamera(0);
    invalidate();
  }

  function standUp(notify = true) {
    if (!seat) return;
    seat = null;
    playerPos.copy(standPos);
    yaw = standYaw;
    pitch = standPitch;
    syncCamera(0);
    if (notify) onStandUp?.();
    invalidate();
  }

  function update(dt: number): boolean {
    const elevator = getElevator();
    const elevatorDeltaY = elevator.y - lastElevatorY;
    lastElevatorY = elevator.y;

    if (seat) {
      const transitioning = seatBlend < 1;
      seatBlend = Math.min(1, seatBlend + dt * 2.6);
      // The PDF reader borrows this camera and can reset its look target.
      syncCamera(0);
      return transitioning;
    }

    const inElevator = elevator.inside(playerPos);
    if (inElevator && Math.abs(elevatorDeltaY) > 1e-6) {
      playerPos.y += elevatorDeltaY;
      grounded = true;
      velocityY = 0;
    }

    // A menu blocks walking, but the cabin still carries its passengers.
    if (blocked()) {
      keys.clear();
      if (!inElevator) return false;
    }

    // Horizontal movement relative to camera yaw
    const fInput = (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0) - (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0);
    const sInput = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
    const movingInput = fInput !== 0 || sInput !== 0;

    let moved = false;
    if (movingInput) {
      forward.set(-Math.sin(yaw), 0, -Math.cos(yaw)).normalize();
      right.set(Math.cos(yaw), 0, -Math.sin(yaw)).normalize();
      moveVec.set(0, 0, 0).addScaledVector(forward, fInput).addScaledVector(right, sInput);
      if (moveVec.lengthSq() > 1e-6) moveVec.normalize();
      const speed = keys.has('ShiftLeft') || keys.has('ShiftRight') ? SPRINT_SPEED : WALK_SPEED;
      const beforeX = playerPos.x;
      const beforeZ = playerPos.z;

      // Sub-step horizontal + vertical physics for rock-solid stair climbing & wall sliding
      const subSteps = 3;
      const subDt = dt / subSteps;
      for (let i = 0; i < subSteps; i++) {
        playerPos.addScaledVector(moveVec, speed * subDt);
        if (!inElevator) {
          velocityY = Math.max(-18, velocityY - GRAVITY * subDt);
          playerPos.y += velocityY * subDt;
        }
        const hitFloor = resolveCapsuleCollision(playerPos);
        if (inElevator && playerPos.y < elevator.y) {
          playerPos.y = elevator.y;
          grounded = true;
          velocityY = 0;
        } else if (hitFloor) {
          grounded = true;
          velocityY = Math.max(0, velocityY);
        } else {
          grounded = false;
        }
      }

      const travel = Math.hypot(playerPos.x - beforeX, playerPos.z - beforeZ);
      if (travel > 1e-4) {
        moved = true;
        stepDistance += travel;
        bobPhase += dt * (keys.has('ShiftLeft') || keys.has('ShiftRight') ? 12.5 : 8.5);
        if (stepDistance > 1.75) {
          stepDistance = 0;
          const onStairs = Math.abs(playerPos.y - FLOORS[floorForY(playerPos.y).index].y) > 0.25;
          onFootstep?.(onStairs);
        }
      }
    } else if (!grounded || Math.abs(velocityY) > 0.01) {
      const subSteps = 2;
      const subDt = dt / subSteps;
      for (let i = 0; i < subSteps; i++) {
        if (!inElevator) {
          velocityY = Math.max(-18, velocityY - GRAVITY * subDt);
          playerPos.y += velocityY * subDt;
        }
        const hitFloor = resolveCapsuleCollision(playerPos);
        if (inElevator && playerPos.y < elevator.y) {
          playerPos.y = elevator.y;
          grounded = true;
          velocityY = 0;
        } else if (hitFloor) {
          grounded = true;
          velocityY = 0;
        }
      }
      moved = true;
    }

    // Clamp safety floor in case of extreme edge drop
    if (playerPos.y < -2.0) {
      playerPos.set(BUILDING.spawn.x, BUILDING.spawn.y, BUILDING.spawn.z);
      velocityY = 0;
      grounded = true;
    }

    // Keep player smoothly on elevator floor while riding
    if (inElevator) {
      playerPos.y = Math.max(playerPos.y, elevator.y);
      if (elevator.moving) moved = true;
    }

    const nextFloor = floorForY(playerPos.y).index;
    if (nextFloor !== currentFloor) {
      currentFloor = nextFloor;
      onFloorChange?.(nextFloor);
    }

    const bob = movingInput && !reducedMotion.matches ? Math.sin(bobPhase) * 0.032 : 0;
    syncCamera(bob);
    return moved || movingInput || (inElevator && elevator.moving);
  }

  // Input listeners: Pointer Lock (FPS) + Drag fallback (non-locked web users)
  function onPointerDown(event: PointerEvent) {
    if (blocked() || event.button !== 0) return;
    dragging = true;
    pointerMoved = false;
    pointerDownX = lastPointerX = event.clientX;
    pointerDownY = lastPointerY = event.clientY;
    canvas.focus({ preventScroll: true });
  }
  function onPointerMove(event: PointerEvent) {
    if (blocked()) return;
    if (document.pointerLockElement === canvas) {
      if (seat) return;
      yaw -= event.movementX * 0.0022;
      pitch = THREE.MathUtils.clamp(pitch - event.movementY * 0.0022, -1.32, 1.32);
      syncCamera(0);
      invalidate();
      return;
    }
    if (!dragging || seat) return;
    const dx = event.clientX - lastPointerX;
    const dy = event.clientY - lastPointerY;
    lastPointerX = event.clientX;
    lastPointerY = event.clientY;
    if (Math.hypot(event.clientX - pointerDownX, event.clientY - pointerDownY) > 4) pointerMoved = true;
    yaw -= dx * 0.0042;
    pitch = THREE.MathUtils.clamp(pitch - dy * 0.0042, -1.32, 1.32);
    syncCamera(0);
    invalidate();
  }
  function onPointerUp(event: PointerEvent) {
    if (event.button !== 0) return;
    const wasClick = dragging && !pointerMoved && !blocked() && !seat;
    dragging = false;
    if (wasClick && onInteract?.()) return;
    if (wasClick && document.pointerLockElement !== canvas) {
      // Request Pointer Lock on click-without-drag for seamless FPS roaming; drag still works without lock.
      try {
        void canvas.requestPointerLock?.()?.catch(() => {});
      } catch {
        // Browsers may reject pointer lock in synthetic/headless environments; drag fallback stays active.
      }
    }
  }
  function onKeyDown(event: KeyboardEvent) {
    if (blocked()) return;
    if ((event.target as Element | null)?.closest?.('input,select,textarea')) return;
    if (seat) {
      if (event.code === 'KeyE' || event.code === 'Escape' || event.code === 'Space' || event.code === 'KeyW' || event.code === 'KeyS') {
        event.preventDefault();
        standUp();
      }
      return;
    }
    if (event.code === 'KeyE') {
      event.preventDefault();
      onInteract?.();
      return;
    }
    if (event.code === 'Digit1' || event.code === 'Digit2' || event.code === 'Digit3') {
      if (getElevator().inside(playerPos)) {
        event.preventDefault();
        onCallElevatorFloor?.((Number(event.code.slice(-1)) - 1) as FloorIndex);
        return;
      }
    }
    if (['KeyW', 'KeyA', 'KeyS', 'KeyD', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'ShiftLeft', 'ShiftRight'].includes(event.code)) {
      event.preventDefault();
      keys.add(event.code);
      invalidate();
    }
  }
  function onKeyUp(event: KeyboardEvent) {
    keys.delete(event.code);
  }
  function onBlur() {
    keys.clear();
    dragging = false;
  }

  canvas.addEventListener('pointerdown', onPointerDown);
  window.addEventListener('pointermove', onPointerMove);
  window.addEventListener('pointerup', onPointerUp);
  document.addEventListener('keydown', onKeyDown);
  document.addEventListener('keyup', onKeyUp);
  window.addEventListener('blur', onBlur);

  syncCamera(0);

  return {
    update,
    teleportTo,
    sitAt,
    standUp,
    clearInput() { keys.clear(); dragging = false; },
    getPosition: () => playerPos,
    get seated() { return seat !== null; },
    get telescopeBlend() {
      return seat?.id === '3f-brass-telescope' ? seatBlend * seatBlend * (3 - 2 * seatBlend) : 0;
    },
    getState(): FpsStateSnapshot {
      const f = FLOORS[currentFloor];
      return {
        position: [playerPos.x, playerPos.y, playerPos.z],
        yaw,
        pitch,
        floor: currentFloor,
        floorCode: f.code,
        floorLabel: f.label,
        seated: seat !== null,
        pointerLocked: document.pointerLockElement === canvas,
        inElevator: getElevator().inside(playerPos),
      };
    },
    setLook(nextYaw: number, nextPitch: number) {
      yaw = nextYaw;
      pitch = THREE.MathUtils.clamp(nextPitch, -1.32, 1.32);
      syncCamera(0);
      invalidate();
    },
    dispose() {
      canvas.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
      merged.dispose();
    },
  };
}
