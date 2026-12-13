export type RenderLoop = { invalidate(): void; setActive(value: boolean): void; dispose(): void };

/** Draw only on demand, keeping an animation's target cadence across display refresh rates. */
export function createRenderLoop({ draw, fps = 60 }: { draw: (dt: number) => boolean; fps?: number }): RenderLoop {
  let pending: number | null = null, previous: number | null = null, nextDue: number | null = null;
  let active = true, drawing = false, dirty = false, disposed = false;
  const step = 1000 / fps;
  // Rounded rAF timestamps often put a 60 Hz refresh just shy of 16.667 ms.
  const tolerance = Math.min(1, step * 0.05);

  function frame(timestamp: number) {
    pending = null;
    if (!active) return;
    if (nextDue !== null && timestamp + tolerance < nextDue) {
      pending = requestAnimationFrame(frame);
      return;
    }
    // Carry fractional refreshes forward (e.g. 2 or 3 ticks at 144 Hz), but
    // discard missed frames after a stall. Physics uses actual elapsed time.
    if (nextDue === null || timestamp + tolerance >= nextDue + step) nextDue = timestamp;
    nextDue += step;
    const elapsed = previous === null ? step : timestamp - previous;
    previous = timestamp;
    dirty = false;
    drawing = true;
    let moving = false;
    try { moving = draw(Math.min(elapsed / 1000, 0.05)); } finally { drawing = false; }
    if (active && (moving || dirty)) pending = requestAnimationFrame(frame);
    else previous = null;
  }

  const api: RenderLoop = {
    invalidate() {
      if (!active) return;
      dirty = true;
      if (!drawing && pending === null) pending = requestAnimationFrame(frame);
    },
    setActive(value) {
      if (disposed) return;
      active = value;
      if (active) return api.invalidate();
      if (pending !== null) cancelAnimationFrame(pending);
      pending = previous = nextDue = null;
    },
    dispose() {
      api.setActive(false);
      disposed = true;
    },
  };
  return api;
}
