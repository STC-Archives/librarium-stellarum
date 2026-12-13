import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { BoxGeometry, PerspectiveCamera, Vector3 } from 'three';
import { BUILDING, FLOORS } from '../architecture-layout.ts';
import { createFpsController, type ElevatorState } from '../fps-controller.ts';

function setup(t: TestContext) {
  // Only the input listeners need DOM targets. Keep the real camera and BVH.
  const globals = ['window', 'document'].map(key => {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value: new EventTarget() });
    return { key, original };
  });
  const camera = new PerspectiveCamera();
  const menu = { open: false };
  const elevator: ElevatorState = {
    y: FLOORS[0].y, targetFloor: 1, moving: false,
    inside: pos => Math.abs(pos.y - elevator.y) <= 1.25 && pos.z === BUILDING.elevator.z,
  };
  const fps = createFpsController({
    camera,
    canvas: new EventTarget() as HTMLCanvasElement,
    colliderMeshes: [],
    colliderGeometries: [new BoxGeometry()],
    getElevator: () => elevator,
    blocked: () => menu.open,
    reducedMotion: { matches: true } as MediaQueryList,
    invalidate() {},
  });
  t.after(() => {
    fps.dispose();
    for (const { key, original } of globals) {
      if (original) Object.defineProperty(globalThis, key, original);
      else Reflect.deleteProperty(globalThis, key);
    }
  });
  return { camera, fps, menu, elevator };
}

test('a settled telescope seat restores the sight line after the PDF reader releases the camera', t => {
  const { camera, fps } = setup(t);
  const eye = new Vector3(6.8, FLOORS[2].y + 1.38, -10.8);
  const look = new Vector3(78, 52, -135);
  fps.sitAt({ id: '3f-brass-telescope', label: 'Telescope', eye, look });
  camera.lookAt(0, 0, 0); // OrbitControls resets the target on PDF close.
  assert.equal(fps.update(1 / 60), false, 'restoring the view should not keep rendering');
  assert.equal(fps.telescopeBlend, 1);
  assert.ok(camera.getWorldDirection(new Vector3()).angleTo(look.clone().sub(eye)) < 1e-6);
});

test('opening a menu during an elevator ride keeps the passenger and camera in the cabin', t => {
  const { camera, fps, menu, elevator } = setup(t);
  const { x, z, speed } = BUILDING.elevator;
  fps.teleportTo(x, elevator.y, z);
  const eyeHeight = camera.position.y - elevator.y;
  const destination = FLOORS[elevator.targetFloor].y;
  const frames = Math.ceil((destination - elevator.y) / speed * 60);
  for (let frame = 1; frame <= frames; frame++) {
    if (frame === 2) menu.open = true;
    elevator.y = Math.min(destination, FLOORS[0].y + frame * speed / 60);
    elevator.moving = frame < frames;
    fps.update(1 / 60);
    assert.ok(Math.abs(camera.position.y - elevator.y - eyeHeight) < 1e-6);
  }
  menu.open = false;
  fps.update(1 / 60);
  assert.equal(fps.getState().floor, elevator.targetFloor);
  assert.equal(fps.getState().inElevator, true);
});
