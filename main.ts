import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createSanctuaryScene, type InteractableKind } from './sanctuary-scene';
import { createFpsController } from './fps-controller';
import { createPostStack } from './rigs/post-stack';
import { createRenderLoop, type RenderLoop } from './render-loop';
import { createWayfinder } from './wayfinder';
import { createSpatialAudio } from './spatial-audio';
import { BUILDING, FLOORS, type FloorIndex } from './architecture-layout';
import { $, announce } from './dom';
import { installMusicPlayer } from './music-player';
import { LibraryClient } from './library-client';
import type { createReader } from './reader';
import type { createEpubReader } from './reader-epub';
import type { LibraryBook } from './library-contract';
import type { installLibraryPanel } from './library-panel';

declare global {
  interface Window {
    __sceneReady?: boolean;
    __sanctuary?: {
      getState: () => unknown;
      teleport: (x: number, y: number, z: number, yaw?: number, pitch?: number) => void;
      callElevator: (floor: FloorIndex) => void;
      openLibrary: () => Promise<void>;
    };
  }
}

function start() {
  const canvas = $<HTMLCanvasElement>('#world');
  const viewport = canvas.parentElement!;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const libraryClient = new LibraryClient();

  type QualityPreset = 'high' | 'balanced' | 'performance';
  let quality: QualityPreset = (() => {
    try {
      const saved = localStorage.getItem('stellar-library:quality');
      if (saved === 'high' || saved === 'balanced' || saved === 'performance') return saved;
    } catch {}
    return 'balanced';
  })();

  // Start fetching personal books immediately in parallel with WebGL & BVH initialization
  const initialBooksPromise = libraryClient.books({ published: 'true', page: 1, pageSize: 720 }).catch(() => null);

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.08;
  renderer.shadowMap.enabled = quality !== 'performance';
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.setPixelRatio(Math.min(devicePixelRatio, quality === 'high' ? 2 : quality === 'balanced' ? 1.5 : 1));

  const camera = new THREE.PerspectiveCamera(62, 1, 0.08, 450);
  // Dummy OrbitControls kept disabled during FPS roaming, handed only to the 3D PDF reader snapshot contract.
  const readerControls = new OrbitControls(camera, canvas);
  readerControls.enabled = false;

  const world = createSanctuaryScene({ renderer });
  world.setShadowsEnabled(quality !== 'performance');
  const wayfinder = createWayfinder(world.scene);
  const sfx = createSpatialAudio();
  const post = createPostStack({
    renderer,
    scene: world.scene,
    camera,
    multisampling: quality === 'high' ? 4 : 0,
    bloom: { threshold: 1.35, strength: 0.42, radius: 0.55, resolutionScale: quality === 'high' ? 0.75 : 0.5 },
    vignette: 0.16,
    toneMapping: { mode: 'ACESFilmic', exposure: 1.08 },
  });
  let lastFrameDraws = 0;
  let lastFrameTriangles = 0;

  let loop: RenderLoop | null = null;
  let paused = reducedMotion.matches;
  let warm = false;
  let reader: ReturnType<typeof createReader> | null = null;
  let epubReader: ReturnType<typeof createEpubReader> | null = null;
  let readerRequest = 0;
  let libraryPanel: ReturnType<typeof installLibraryPanel> | null = null;
  let libraryLoading: Promise<ReturnType<typeof installLibraryPanel>> | null = null;
  let libraryBooksCache: LibraryBook[] = [];
  let hoveredInteractable: InteractableKind | null = null;

  const hudDrawer = $('#hud-drawer');
  const hudMenuToggle = $<HTMLButtonElement>('#hud-menu-toggle');
  const reticle = $('#fps-reticle');
  const promptEl = $('#fps-prompt');
  const promptText = $('#fps-prompt-text');
  const elevatorHud = $('#elevator-hud');
  const seatHud = $('#seat-hud');
  const seatHudLabel = $('#seat-hud-label');
  const wayfinderBanner = $('#fps-wayfinder-banner');
  const wayfinderText = $('#fps-wayfinder-text');

  const anyReaderActive = () => !!reader?.active || !!epubReader?.active;
  const uiBlockingFps = () => anyReaderActive() || !!libraryPanel?.active || !hudDrawer.hidden;
  const invalidate = () => loop?.invalidate();

  world.setOnAssetReady(invalidate);
  world.setOnElevatorArrive(() => {
    sfx.playElevatorChime(true);
    invalidate();
  });

  function updateFloorHud(floorIndex: FloorIndex) {
    const spec = FLOORS[floorIndex];
    $('#hud-floor-code').textContent = spec.code;
    $('#hud-floor-name').textContent = spec.label.replace(/^[^·]+·\s*/u, '');
    $('#hud-floor-sub').textContent = spec.subtitle;
  }

  function closeAllReaders() {
    reader?.close();
    epubReader?.close();
  }

  function setDrawerOpen(open: boolean) {
    hudDrawer.hidden = !open;
    hudMenuToggle.setAttribute('aria-expanded', String(open));
    if (open && document.pointerLockElement === canvas) document.exitPointerLock();
    invalidate();
  }

  const fps = createFpsController({
    camera,
    canvas,
    colliderMeshes: world.colliderMeshes,
    colliderGeometries: world.colliderGeometries,
    getElevator: world.getElevatorState,
    blocked: uiBlockingFps,
    reducedMotion,
    invalidate,
    onFootstep: onStairs => sfx.playFootstep(onStairs),
    onFloorChange: floorIndex => {
      updateFloorHud(floorIndex);
      announce(`抵达 ${FLOORS[floorIndex].label}`);
    },
    onInteract: () => {
      if (hoveredInteractable) void activateInteractable(hoveredInteractable);
    },
    onCallElevatorFloor: floorIndex => {
      sfx.playElevatorChime(false);
      world.callElevator(floorIndex);
      announce(`全景电梯前往 ${FLOORS[floorIndex].label}`);
      invalidate();
    },
    onStandUp: () => {
      seatHud.hidden = true;
      sfx.playSoftClick();
    },
  });

  function syncPixelRatio() {
    const cap = quality === 'high' ? 2 : quality === 'balanced' ? 1.5 : 1;
    const ratio = epubReader?.reading3d ? Math.min(devicePixelRatio || 1, 3) : Math.min(devicePixelRatio || 1, cap);
    if (renderer.getPixelRatio() !== ratio) renderer.setPixelRatio(ratio);
  }

  function resize() {
    const { width, height } = viewport.getBoundingClientRect();
    if (!width || !height) return;
    syncPixelRatio();
    renderer.setSize(width, height, false);
    post.setSize(width, height);
    camera.aspect = width / height;
    camera.fov = (reader?.active || epubReader?.reading3d) ? 43 : 62;
    camera.updateProjectionMatrix();
    reader?.resize();
    epubReader?.resize();
    invalidate();
  }

  function readerInstance(create: typeof createReader) {
    return reader ??= create({
      renderer,
      camera,
      controls: readerControls,
      invalidate,
      onClose: () => {
        camera.fov = 62;
        camera.updateProjectionMatrix();
        resize();
      },
    });
  }

  function epubReaderInstance(create: typeof createEpubReader) {
    return epubReader ??= create({
      renderer,
      camera,
      invalidate,
      onViewModeChange: mode => {
        camera.fov = mode === '3d' ? 43 : 62;
        camera.updateProjectionMatrix();
        loop?.setActive(!document.hidden && (mode === '3d' || !epubReader?.active));
        resize();
      },
      onClose: () => {
        camera.fov = 62;
        camera.updateProjectionMatrix();
        loop?.setActive(!document.hidden);
        resize();
      },
    });
  }

  async function readLibraryBook(book: LibraryBook, trigger: HTMLElement | null, initialPage?: number) {
    const request = ++readerRequest;
    if (document.pointerLockElement === canvas) document.exitPointerLock();
    fps.clearInput();
    closeAllReaders();
    setDrawerOpen(false);
    sfx.playBookPull();

    if (book.format === 'epub') {
      const { createEpubReader } = await import('./reader-epub');
      if (request !== readerRequest) return;
      loop?.setActive(false);
      await epubReaderInstance(createEpubReader).open(book, trigger, initialPage);
      return;
    }

    const { createReader } = await import('./reader');
    if (request !== readerRequest) return;
    camera.fov = 43;
    camera.updateProjectionMatrix();
    readerInstance(createReader).open(
      {
        bookId: book.id,
        initialPage,
        title: book.title,
        author: book.author,
        file: book.fileUrl,
        sourceUrl: book.sourceUrl,
        license: book.license,
        licenseEvidence: book.rightsUrl,
        attribution: [book.author || '作者未填写', book.license || '个人使用 · 未审核分发许可', `文档版本 ${book.versionId.slice(0, 8)}`].join(' · '),
      },
      trigger,
    );
    resize();
  }

  function locateBookInSanctuary(book: LibraryBook) {
    const loc = world.getBookLocation(book.id);
    if (!loc) {
      announce(`《${book.title}》尚未上架到实体书槽，可直接开始阅读。`);
      return;
    }
    wayfinder.setTarget({ bookId: book.id, label: loc.label, floor: loc.floor, position: loc.position }, fps.getPosition());
    world.setHighlightedBook(book.id);
    wayfinderText.textContent = `光带导航中 → ${loc.label}`;
    wayfinderBanner.hidden = false;
    sfx.playSoftClick();
    announce(`已开启地面光带导航，前往 ${loc.label}`);
    invalidate();
  }

  async function openLibrary(previewId?: string) {
    if (document.pointerLockElement === canvas) document.exitPointerLock();
    setDrawerOpen(false);
    try {
      libraryLoading ??= import('./library-panel').then(({ installLibraryPanel }) => {
        libraryPanel = installLibraryPanel({
          onRead: readLibraryBook,
          onLocate: locateBookInSanctuary,
          onOpen() {
            ++readerRequest;
            closeAllReaders();
            fps.clearInput();
            loop?.setActive(false);
          },
          onClose() {
            fps.clearInput();
            loop?.setActive(!document.hidden);
            resize();
            void syncPersonalBooks();
          },
        });
        return libraryPanel;
      });
      const panel = await libraryLoading;
      if (previewId) await panel.preview(previewId);
      else await panel.open();
    } catch (error) {
      libraryLoading = null;
      announce(error instanceof Error ? error.message : '书库模块加载失败，请重试。');
    }
  }

  async function activateInteractable(item: InteractableKind) {
    if (item.kind === 'book') {
      if (item.book) {
        await readLibraryBook(item.book, canvas);
        return;
      }
      if (item.exhibit?.document) {
        const request = ++readerRequest;
        if (document.pointerLockElement === canvas) document.exitPointerLock();
        fps.clearInput();
        const { createReader } = await import('./reader');
        if (request !== readerRequest) return;
        camera.fov = 43;
        camera.updateProjectionMatrix();
        readerInstance(createReader).open(item.exhibit.document, canvas);
        resize();
        return;
      }
      announce(`《${item.exhibit?.title ?? '展品'}》为示例典藏，可在书库管理中导入你的真实 PDF 或 EPUB。`);
      return;
    }
    if (item.kind === 'seat') {
      fps.sitAt(item.seat);
      seatHudLabel.textContent = `已入座 · ${item.seat.label}`;
      seatHud.hidden = false;
      sfx.playSoftClick();
      return;
    }
    if (item.kind === 'elevator-call') {
      sfx.playElevatorChime(false);
      world.callElevator(item.floor);
      announce(`正在呼叫全景电梯至 ${FLOORS[item.floor].code}`);
      invalidate();
      return;
    }
    if (item.kind === 'elevator-floor') {
      sfx.playElevatorChime(false);
      world.callElevator(item.targetFloor);
      announce(`全景电梯前往 ${FLOORS[item.targetFloor].label}`);
      invalidate();
      return;
    }
    if (item.kind === 'kiosk') {
      sfx.playSoftClick();
      await openLibrary();
    }
  }

  async function syncPersonalBooks(preloaded?: Promise<Awaited<ReturnType<LibraryClient['books']>> | null>) {
    try {
      const page = preloaded ? await preloaded : await libraryClient.books({ published: 'true', page: 1, pageSize: 720 });
      if (!page) return;
      libraryBooksCache = page.items;
      world.populateLibraryBooks(page.items);
      invalidate();
    } catch {
      // Static preview or offline local service cleanly keeps curated exhibits on shelves.
    }
  }

  // Center-screen reticle raycast for nearby interactables
  const raycaster = new THREE.Raycaster();
  const centerNdc = new THREE.Vector2(0, 0);
  let lastRayCheck = 0;

  function updateReticleRaycast(now: number) {
    if (uiBlockingFps() || fps.seated) {
      hoveredInteractable = null;
      world.setHoveredSlot(null);
      promptEl.hidden = true;
      reticle.dataset.active = 'false';
      return;
    }
    if (now - lastRayCheck < 55) return;
    lastRayCheck = now;

    raycaster.setFromCamera(centerNdc, camera);
    raycaster.far = 4.6;
    const data = world.pickInteractable(raycaster, camera.position);
    hoveredInteractable = data;
    if (data) {
      reticle.dataset.active = 'true';
      promptText.textContent = data.label;
      promptEl.hidden = false;
      world.setHoveredSlot(data.kind === 'book' ? data.slotId : null);
    } else {
      reticle.dataset.active = 'false';
      promptEl.hidden = true;
      world.setHoveredSlot(null);
    }
  }

  // HUD Button Wiring
  $('#library-toggle').addEventListener('click', () => { void openLibrary(); });
  hudMenuToggle.addEventListener('click', () => setDrawerOpen(Boolean(hudDrawer.hidden)));
  $('#hud-drawer-close').addEventListener('click', () => setDrawerOpen(false));
  $('#fps-wayfinder-clear').addEventListener('click', () => {
    wayfinder.clear();
    world.setHighlightedBook(null);
    wayfinderBanner.hidden = true;
    invalidate();
  });
  $('#seat-stand').addEventListener('click', () => fps.standUp());
  $('#seat-open-library').addEventListener('click', () => { void openLibrary(); });

  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-teleport]')) {
    btn.addEventListener('click', () => {
      const target = btn.dataset.teleport;
      setDrawerOpen(false);
      if (target === 'spawn') {
        fps.teleportTo(BUILDING.spawn.x, BUILDING.spawn.y, BUILDING.spawn.z, BUILDING.spawn.yaw, BUILDING.spawn.pitch);
        return;
      }
      const floorIndex = Number(target) as FloorIndex;
      const y = FLOORS[floorIndex].y;
      if (floorIndex === 0) fps.teleportTo(0, y, 16.2, 0, 0.04);
      else if (floorIndex === 1) fps.teleportTo(0, y, BUILDING.skybridge2F.z, 0, -0.05);
      else fps.teleportTo(0, y, 14.5, 0, 0.02);
      sfx.playSoftClick();
    });
  }

  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-elev-floor]')) {
    btn.addEventListener('click', () => {
      const floorIndex = Number(btn.dataset.elevFloor) as FloorIndex;
      setDrawerOpen(false);
      sfx.playElevatorChime(false);
      world.callElevator(floorIndex);
      invalidate();
    });
  }

  const lightingBtn = $<HTMLButtonElement>('#lighting');
  lightingBtn.addEventListener('click', () => {
    warm = !warm;
    world.setWarm(warm);
    lightingBtn.setAttribute('aria-pressed', String(warm));
    lightingBtn.textContent = warm ? '灯光：暖白' : '灯光：星夜';
    invalidate();
  });

  const sfxBtn = $<HTMLButtonElement>('#sfx-toggle');
  const syncSfxButton = () => {
    sfxBtn.setAttribute('aria-pressed', String(sfx.muted));
    sfxBtn.textContent = sfx.muted ? '空间音效：关' : '空间音效：开';
  };
  syncSfxButton();
  sfxBtn.addEventListener('click', () => {
    sfx.setMuted(!sfx.muted);
    syncSfxButton();
  });

  const motionBtn = $<HTMLButtonElement>('#control');
  const syncMotionButton = () => {
    motionBtn.setAttribute('aria-pressed', String(paused));
    motionBtn.textContent = paused ? '星核动画：已暂停' : '星核动画：运行中';
  };
  syncMotionButton();
  motionBtn.addEventListener('click', () => {
    paused = !paused;
    syncMotionButton();
    invalidate();
  });

  $('#fullscreen').addEventListener('click', () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void document.documentElement.requestFullscreen?.().catch(() => {});
  });

  // Mobile touch pad bindings
  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-touch-move]')) {
    const code = btn.dataset.touchMove!;
    const press = (down: boolean) => {
      document.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code }));
    };
    btn.addEventListener('pointerdown', e => { e.preventDefault(); press(true); });
    btn.addEventListener('pointerup', () => press(false));
    btn.addEventListener('pointercancel', () => press(false));
    btn.addEventListener('pointerleave', () => press(false));
  }

  document.addEventListener('keydown', event => {
    if (libraryPanel?.active) return;
    if (epubReader?.active) { epubReader.keydown(event); return; }
    if (reader?.active) { reader.keydown(event); return; }
    if (event.key === 'Tab') {
      event.preventDefault();
      void openLibrary();
      return;
    }
    if (event.key === 'Escape' && !hudDrawer.hidden) {
      event.preventDefault();
      setDrawerOpen(false);
    }
  });

  // Expose lightweight diagnostics for verification
  window.__sanctuary = {
    getState: () => ({
      fps: fps.getState(),
      elevator: { y: world.getElevatorState().y, targetFloor: world.getElevatorState().targetFloor, moving: world.getElevatorState().moving },
      booksOnShelves: libraryBooksCache.length,
      shelfCapacity: world.getShelfCapacity(),
      hovered: hoveredInteractable?.label ?? null,
      wayfinder: wayfinder.getTarget()?.label ?? null,
      draws: lastFrameDraws,
      triangles: lastFrameTriangles,
      textures: renderer.info.memory.textures,
      geometries: renderer.info.memory.geometries,
      quality,
    }),
    teleport: (x, y, z, yaw, pitch) => { fps.teleportTo(x, y, z, yaw, pitch); invalidate(); },
    callElevator: floor => { world.callElevator(floor); invalidate(); },
    openLibrary: () => openLibrary(),
  };

  let ready = false;
  loop = createRenderLoop({
    draw(dt) {
      const readingPdf3d = !!reader?.active;
      const readingEpub3d = !!epubReader?.reading3d;
      let moving = false;
      if (!readingPdf3d && !readingEpub3d) {
        moving = fps.update(dt) || moving;
        moving = world.update(dt, paused) || moving;
        moving = wayfinder.update(dt, fps.getPosition()) || moving;
        if (!wayfinder.getTarget() && !wayfinderBanner.hidden) {
          wayfinderBanner.hidden = true;
          world.setHighlightedBook(null);
        }
        elevatorHud.hidden = !world.getElevatorState().inside(fps.getPosition()) || uiBlockingFps();
        updateReticleRaycast(performance.now());
        renderer.info.autoReset = false;
        renderer.info.reset();
        if (quality === 'performance') {
          renderer.toneMapping = THREE.ACESFilmicToneMapping;
          renderer.render(world.scene, camera);
        } else {
          renderer.toneMapping = THREE.NoToneMapping;
          post.render(dt);
        }
        lastFrameDraws = renderer.info.render.calls;
        lastFrameTriangles = renderer.info.render.triangles;
        renderer.info.autoReset = true;
      } else if (readingPdf3d) {
        moving = reader!.update(dt);
        renderer.render(reader!.scene, camera);
      } else {
        moving = epubReader!.update();
        renderer.render(epubReader!.scene, camera);
      }
      if (!ready) {
        ready = true;
        window.__sceneReady = true;
        $('#loading').hidden = true;
        viewport.setAttribute('aria-busy', 'false');
      }
      return moving;
    },
  });

  const observer = new ResizeObserver(resize);
  observer.observe(viewport);
  document.addEventListener('visibilitychange', () => {
    fps.clearInput();
    loop?.setActive(!document.hidden && !libraryPanel?.active && (!epubReader?.active || epubReader.reading3d));
  });
  addEventListener('pagehide', event => {
    if (event.persisted) { loop?.setActive(false); return; }
    observer.disconnect();
    reader?.dispose();
    epubReader?.dispose();
    fps.dispose();
    wayfinder.dispose();
    sfx.dispose();
    loop?.dispose();
    post.dispose();
    world.dispose();
    renderer.dispose();
  }, { once: true });

  updateFloorHud(0);
  resize();
  loop.setActive(!document.hidden);
  void syncPersonalBooks(initialBooksPromise);

  const previewId = new URLSearchParams(location.search).get('book');
  if (previewId) void openLibrary(previewId);
}

try { installMusicPlayer(); }
catch (error) {
  $('#music-panel').hidden = true;
  for (const button of document.querySelectorAll<HTMLElement>('[data-music-toggle]')) button.hidden = true;
  console.warn('背景音乐控件未能初始化；阅读与场景仍可使用。', error);
}
try { start(); }
catch (error) {
  $('#loading').hidden = true;
  $('#error').hidden = false;
  $('#error').textContent = '星穹档案馆暂时无法启动。请使用启用 WebGL 2 的新版 Chrome、Edge 或 Safari，并刷新重试。';
  console.error(error);
}
