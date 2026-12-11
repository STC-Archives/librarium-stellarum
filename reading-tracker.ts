import { LibraryClient, localDateString } from './library-client';

export interface ReadingTracker {
  start(bookId: string | undefined): void;
  recordPageTurn(): void;
  flush(keepalive?: boolean): Promise<void>;
  stop(): void;
}

const IDLE_TIMEOUT_MS = 60_000;
const FLUSH_INTERVAL_SECONDS = 30;
const MAX_TICK_SECONDS = 5;

/**
 * Passive reading time & page-turn tracker shared by PDF and EPUB readers.
 * Counts only while the tab is visible and the user interacted within the last 60s.
 */
export function createReadingTracker(client: LibraryClient): ReadingTracker {
  let activeBookId: string | null = null;
  let pendingSeconds = 0;
  let pendingPages = 0;
  let lastActivityAt = 0;
  let lastTickAt = 0;
  let timer: number | null = null;
  let listenersAttached = false;

  const markActivity = () => {
    lastActivityAt = Date.now();
  };

  const onVisibilityChange = () => {
    if (document.visibilityState === 'hidden') {
      void flush(true);
    } else {
      lastTickAt = Date.now();
      markActivity();
    }
  };

  const onPageHide = () => {
    void flush(true);
  };

  function attachListeners() {
    if (listenersAttached) return;
    listenersAttached = true;
    window.addEventListener('pointerdown', markActivity, { passive: true });
    window.addEventListener('wheel', markActivity, { passive: true });
    window.addEventListener('keydown', markActivity, { passive: true });
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
  }

  function detachListeners() {
    if (!listenersAttached) return;
    listenersAttached = false;
    window.removeEventListener('pointerdown', markActivity);
    window.removeEventListener('wheel', markActivity);
    window.removeEventListener('keydown', markActivity);
    document.removeEventListener('visibilitychange', onVisibilityChange);
    window.removeEventListener('pagehide', onPageHide);
  }

  async function flush(keepalive = false): Promise<void> {
    const bookId = activeBookId;
    if (!bookId) return;
    if (pendingSeconds < 2 && pendingPages === 0) return;
    const seconds = Math.min(600, Math.max(pendingPages > 0 ? 1 : 0, Math.round(pendingSeconds)));
    const pagesTurned = pendingPages;
    pendingSeconds = 0;
    pendingPages = 0;
    if (seconds < 1) return;
    try {
      await client.recordReadingTime(
        bookId,
        { day: localDateString(), seconds, pagesTurned },
        keepalive,
      );
    } catch {
      // Telemetry is strictly best-effort and must never interrupt reading.
    }
  }

  function tick() {
    const now = Date.now();
    const deltaSec = Math.min(MAX_TICK_SECONDS, Math.max(0, Math.round((now - lastTickAt) / 1000)));
    lastTickAt = now;
    if (!activeBookId || document.visibilityState !== 'visible') return;
    if (now - lastActivityAt > IDLE_TIMEOUT_MS) return;
    pendingSeconds += deltaSec;
    if (pendingSeconds >= FLUSH_INTERVAL_SECONDS) {
      void flush(false);
    }
  }

  function start(bookId: string | undefined) {
    if (activeBookId && activeBookId !== bookId) {
      void flush(true);
    }
    if (timer !== null) {
      window.clearInterval(timer);
      timer = null;
    }
    activeBookId = bookId?.trim() ? bookId.trim() : null;
    pendingSeconds = 0;
    pendingPages = 0;
    if (!activeBookId) {
      detachListeners();
      return;
    }
    const now = Date.now();
    lastActivityAt = now;
    lastTickAt = now;
    attachListeners();
    timer = window.setInterval(tick, 1000);
  }

  function recordPageTurn() {
    if (!activeBookId) return;
    markActivity();
    pendingPages += 1;
  }

  function stop() {
    if (timer !== null) {
      window.clearInterval(timer);
      timer = null;
    }
    void flush(true);
    activeBookId = null;
    pendingSeconds = 0;
    pendingPages = 0;
    detachListeners();
  }

  return { start, recordPageTurn, flush, stop };
}
