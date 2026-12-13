import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createRenderLoop } from '../render-loop.ts';

function frameClock(t: TestContext) {
  const queue = new Map<number, FrameRequestCallback>();
  let id = 0;
  const { requestAnimationFrame, cancelAnimationFrame } = globalThis;
  globalThis.requestAnimationFrame = callback => {
    queue.set(++id, callback);
    return id;
  };
  globalThis.cancelAnimationFrame = handle => { queue.delete(handle); };
  t.after(() => {
    if (requestAnimationFrame) globalThis.requestAnimationFrame = requestAnimationFrame;
    else Reflect.deleteProperty(globalThis, 'requestAnimationFrame');
    if (cancelAnimationFrame) globalThis.cancelAnimationFrame = cancelAnimationFrame;
    else Reflect.deleteProperty(globalThis, 'cancelAnimationFrame');
  });
  return {
    get pending() { return queue.size; },
    tick(timestamp: number) {
      assert.ok(queue.size <= 1, 'multiple renders queued for one refresh');
      const callbacks = [...queue.values()];
      queue.clear();
      for (const callback of callbacks) callback(timestamp);
    },
  };
}

for (const hz of [60, 120, 144]) {
  test(`sustains a 60 fps cadence on a ${hz} Hz display with rounded timestamps`, t => {
    const clock = frameClock(t);
    const deltas: number[] = [];
    const loop = createRenderLoop({ draw(dt) { deltas.push(dt); return true; } });
    loop.invalidate();
    for (let i = 0; i <= 10 * hz; i++) clock.tick(Math.round(i * 10000 / hz) / 10);
    assert.equal(deltas.length, 601, 'first frame plus ten seconds of animation');
    assert.ok(Math.abs(deltas.slice(1).reduce((sum, dt) => sum + dt, 0) - 10) < 1e-6);
    for (const dt of deltas) {
      assert.ok(dt >= 0.013 && dt <= 0.021, `irregular frame interval ${dt}`);
    }
    loop.dispose();
  });
}

test('coalesces invalidations, preserves changes during draw and stops when idle', t => {
  const clock = frameClock(t);
  const deltas: number[] = [];
  const loop = createRenderLoop({ draw(dt) {
    deltas.push(dt);
    if (deltas.length === 1) loop.invalidate();
    return false;
  } });
  loop.invalidate();
  loop.invalidate();
  clock.tick(0);
  clock.tick(8.3);
  assert.equal(deltas.length, 1);
  clock.tick(16.7);
  assert.equal(deltas.length, 2);
  assert.equal(clock.pending, 0);
  loop.invalidate();
  clock.tick(60000);
  assert.equal(deltas[2], 1 / 60);
  assert.equal(clock.pending, 0);
});

test('caps simulation time after a stall without drawing catch-up frames', t => {
  const clock = frameClock(t);
  const deltas: number[] = [];
  const loop = createRenderLoop({ fps: 30, draw(dt) { deltas.push(dt); return true; } });
  loop.invalidate();
  clock.tick(0);
  clock.tick(500);
  clock.tick(516.7);
  clock.tick(533.3);
  assert.equal(deltas.length, 3);
  assert.equal(deltas[1], 0.05);
  assert.ok(Math.abs(deltas[2] - 0.0333) < 1e-6);
  loop.dispose();
});

test('suspension cancels work, resume starts fresh, disposal is terminal', t => {
  const clock = frameClock(t);
  const deltas: number[] = [];
  const loop = createRenderLoop({ draw(dt) { deltas.push(dt); return true; } });
  loop.invalidate();
  clock.tick(0);
  loop.setActive(false);
  loop.invalidate();
  assert.equal(clock.pending, 0);
  loop.setActive(true);
  clock.tick(60000);
  assert.deepEqual(deltas, [1 / 60, 1 / 60]);
  loop.dispose();
  loop.setActive(true);
  loop.invalidate();
  assert.equal(clock.pending, 0);
});
