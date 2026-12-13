import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { createSanctuaryScene, type AmbiencePreset, type InteractableKind } from './sanctuary-scene';
import { createFpsController } from './fps-controller';
import { galleryFov, initialQuality, QUALITY_LABELS, scenePixelRatio, type QualityPreset } from './render-quality';
import { createPostStack } from './rigs/post-stack';
import { createRenderLoop, type RenderLoop } from './render-loop';
import { createWayfinder } from './wayfinder';
import { createSpatialAudio } from './spatial-audio';
import { BUILDING, FLOORS, type FloorIndex } from './architecture-layout';
import { $, announce } from './dom';
import { installMusicPlayer } from './music-player';
import { LibraryClient } from './library-client';
import { createFloorRadar } from './floor-radar';
import { createSettingsDrawer } from './settings-drawer';
import { createSpotlight, type SpotlightAction } from './spotlight';
import type { createReader } from './reader';
import type { createEpubReader } from './reader-epub';
import type { BookPage, LibraryBook } from './library-contract';
import type { installLibraryPanel } from './library-panel';

declare global {
  interface Window {
    __sceneReady?: boolean;
    __sanctuary?: {
      getState: () => unknown;
      teleport: (x: number, y: number, z: number, yaw?: number, pitch?: number) => void;
      callElevator: (floor: FloorIndex) => void;
      openLibrary: () => Promise<void>;
      pulseAstrolabe: () => void;
    };
  }
}

function start() {
  const canvas = $<HTMLCanvasElement>('#world');
  const viewport = canvas.parentElement!;
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const libraryClient = new LibraryClient();

  let savedQuality = null;
  try { savedQuality = localStorage.getItem('stellar-library:quality'); } catch {}
  let quality = initialQuality(savedQuality, matchMedia('(pointer: coarse)').matches);

  // Start fetching personal books immediately in parallel with WebGL & BVH initialization
  const initialBooksPromise = libraryClient.books({ published: 'true', page: 1, pageSize: 720 }).catch(() => null);

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.AgXToneMapping;
  renderer.toneMappingExposure = 1;
  renderer.shadowMap.enabled = quality !== 'performance';
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  const gl = renderer.getContext() as WebGL2RenderingContext;
  const maxDimension = Math.min(renderer.capabilities.maxTextureSize, gl.getParameter(gl.MAX_RENDERBUFFER_SIZE));
  const hdr = renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float');
  const sampleCounts: Int32Array = gl.getInternalformatParameter(gl.RENDERBUFFER, hdr ? gl.RGBA16F : gl.RGBA8, gl.SAMPLES);
  const samples = Math.max(0, ...Array.from(sampleCounts).filter(n => n <= 4));
  const resolutionLabel = $('#scene-resolution');

  const camera = new THREE.PerspectiveCamera(62, 1, 0.08, 450);
  // Dummy OrbitControls kept disabled during FPS roaming, handed only to the 3D PDF reader snapshot contract.
  const readerControls = new OrbitControls(camera, canvas);
  readerControls.enabled = false;

  const world = createSanctuaryScene({ renderer });
  world.setShadowsEnabled(quality !== 'performance');
  const wayfinder = createWayfinder(world.scene);
  const sfx = createSpatialAudio();
  const buildPostStack = (preset: QualityPreset) => preset === 'performance' ? null : createPostStack({
    renderer,
    scene: world.scene,
    camera,
    hdr,
    multisampling: preset === 'balanced' ? 0 : samples,
    bloom: hdr ? { threshold: 1.5, strength: 0.21, radius: 0.5, levels: 5 } : undefined,
    vignette: 0.32,
    toneMapping: { mode: 'ACESFilmic', exposure: 1 },
  });
  let post = buildPostStack(quality);
  let lastFrameDraws = 0;
  let lastFrameTriangles = 0;

  let loop: RenderLoop | null = null;
  let paused = reducedMotion.matches;
  let ambience: AmbiencePreset = 'night';
  let reader: ReturnType<typeof createReader> | null = null;
  let epubReader: ReturnType<typeof createEpubReader> | null = null;
  let readerRequest = 0;
  let libraryPanel: ReturnType<typeof installLibraryPanel> | null = null;
  let libraryLoading: Promise<ReturnType<typeof installLibraryPanel>> | null = null;
  let libraryBooksCache: LibraryBook[] = [];
  let hoveredInteractable: InteractableKind | null = null;

  const settings = createSettingsDrawer(reducedMotion, open => {
    if (open && document.pointerLockElement === canvas) document.exitPointerLock();
    fps.clearInput();
    invalidate();
  });
  const reticle = $('#fps-reticle');
  const promptEl = $('#fps-prompt');
  const promptText = $('#fps-prompt-text');
  const elevatorHud = $('#elevator-hud');
  const hudContinueBtn = $<HTMLButtonElement>('#hud-continue-reading');
  const seatHud = $('#seat-hud');
  const seatHudLabel = $('#seat-hud-label');
  const seatContinueBtn = $<HTMLButtonElement>('#seat-continue-reading');
  const seatAmbienceBtn = $<HTMLButtonElement>('#seat-ambience');
  let mostRecentBook: LibraryBook | null = null;
  const wayfinderBanner = $('#fps-wayfinder-banner');
  const wayfinderText = $('#fps-wayfinder-text');
  const radarWidget = $('#radar-widget');
  const radar = createFloorRadar($<HTMLCanvasElement>('#floor-radar'));
  const perfHud = $('#perf-hud');
  const shortcutsDialog = $<HTMLDialogElement>('#shortcuts-dialog');
  let perfHudVisible = false;
  let perfFrameCount = 0;
  let perfLastSample = performance.now();
  let perfFps = 60;

  let spotlight: ReturnType<typeof createSpotlight> | null = null;
  const anyReaderActive = () => !!reader?.active || !!epubReader?.active;
  const uiBlockingFps = () => anyReaderActive() || !!libraryPanel?.active || !!spotlight?.active || shortcutsDialog.open || settings.open;
  const invalidate = () => loop?.invalidate();

  world.setOnAssetReady(() => { rayDirty = true; invalidate(); });
  world.setOnElevatorArrive(() => {
    sfx.playElevatorChime(true);
    invalidate();
  });

  function updateFloorHud(floorIndex: FloorIndex) {
    const spec = FLOORS[floorIndex];
    for (const btn of document.querySelectorAll<HTMLButtonElement>('.hud-floors button')) {
      if (btn.dataset.teleport === String(floorIndex)) btn.setAttribute('aria-current', 'location');
      else btn.removeAttribute('aria-current');
    }
    $('#hud-floor-code').textContent = spec.code;
    $('#hud-floor-name').textContent = spec.label.replace(/^[^·]+·\s*/u, '');
    $('#hud-floor-sub').textContent = spec.subtitle;
  }

  function closeAllReaders() {
    reader?.close();
    epubReader?.close();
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
      updateReticleRaycast();
      if (!hoveredInteractable) return false;
      void activateInteractable(hoveredInteractable);
      return true;
    },
    onCallElevatorFloor: floorIndex => {
      sfx.playElevatorChime(false);
      world.callElevator(floorIndex);
      announce(`全景电梯前往 ${FLOORS[floorIndex].label}`);
      invalidate();
    },
    onStandUp: () => {
      seatHud.hidden = true;
      if (camera.fov !== galleryFov(camera.aspect) && !reader?.active && !epubReader?.reading3d) {
        camera.fov = galleryFov(camera.aspect);
        camera.updateProjectionMatrix();
      }
      sfx.playSoftClick();
    },
  });

  function resize() {
    const { width, height } = viewport.getBoundingClientRect();
    if (!width || !height) return;
    const reading = reader?.active || epubReader?.reading3d;
    const ratio = reading
      ? Math.min(devicePixelRatio || 1, epubReader?.reading3d ? 3 : 2)
      : scenePixelRatio(quality, width, height, devicePixelRatio, maxDimension);
    // Three floors both products. Fractional CSS sizes can leave the buffer
    // one pixel short and force the browser to resample an otherwise native frame.
    const pixelsX = Math.round(width * ratio), pixelsY = Math.round(height * ratio);
    const logicalWidth = (pixelsX + 1e-6) / ratio;
    const logicalHeight = (pixelsY + 1e-6) / ratio;
    if (canvas.width !== pixelsX || canvas.height !== pixelsY || renderer.getPixelRatio() !== ratio) {
      renderer.setDrawingBufferSize(logicalWidth, logicalHeight, ratio);
    }
    if (!reading) {
      post?.setSize(logicalWidth, logicalHeight);
      const aa = post?.composer.multisampling ?? 0;
      resolutionLabel.textContent = [
        canvas.width + ' × ' + canvas.height,
        aa ? aa + '× MSAA' : '',
        ratio > devicePixelRatio + .01 ? '超采样' : '',
      ].filter(Boolean).join(' · ');
    }
    camera.aspect = width / height;
    camera.fov = (reader?.active || epubReader?.reading3d) ? 43 : galleryFov(camera.aspect);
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
        camera.fov = galleryFov(camera.aspect);
        camera.updateProjectionMatrix();
        resize();
        void syncPersonalBooks();
      },
    });
  }

  function epubReaderInstance(create: typeof createEpubReader) {
    return epubReader ??= create({
      renderer,
      camera,
      invalidate,
      onViewModeChange: mode => {
        camera.fov = mode === '3d' ? 43 : galleryFov(camera.aspect);
        camera.updateProjectionMatrix();
        loop?.setActive(!document.hidden && (mode === '3d' || !epubReader?.active));
        resize();
      },
      onClose: () => {
        camera.fov = galleryFov(camera.aspect);
        camera.updateProjectionMatrix();
        loop?.setActive(!document.hidden);
        resize();
        void syncPersonalBooks();
      },
    });
  }

  async function readLibraryBook(book: LibraryBook, trigger: HTMLElement | null, initialPage?: number) {
    const request = ++readerRequest;
    if (document.pointerLockElement === canvas) document.exitPointerLock();
    fps.clearInput();
    closeAllReaders();
    settings.setOpen(false);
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
    settings.setOpen(false);
    try {
      libraryLoading ??= import('./library-panel').then(({ installLibraryPanel }) => {
        libraryPanel = installLibraryPanel({
          onRead: readLibraryBook,
          onLocate: locateBookInSanctuary,
          onLibraryChanged: () => { void syncPersonalBooks(); },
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
      return;
    }
    if (item.kind === 'astrolabe') {
      world.pulseAstrolabe();
      sfx.playAstrolabeChime();
      announce(`中央浑天仪星环加速运转 · 当前馆藏 ${libraryBooksCache.length} 册`);
      invalidate();
      return;
    }
    if (item.kind === 'stargaze') {
      fps.sitAt(item.seat);
      seatHudLabel.textContent = item.seat.label;
      seatHud.hidden = false;
      sfx.playAstrolabeChime();
      announce('已进入 3F 穹顶望远镜凝望模式，按 Esc 或点击起身离开');
      invalidate();
    }
  }

  function syncContinueReadingUi(items: LibraryBook[]) {
    const active = items
      .filter(b => typeof b.readingPage === 'number' && b.readingPage >= 1)
      .sort((a, b) => (b.readingUpdatedAt ?? '').localeCompare(a.readingUpdatedAt ?? ''));
    mostRecentBook = active[0] ?? null;
    if (mostRecentBook) {
      const shortTitle = mostRecentBook.title.length > 10 ? `${mostRecentBook.title.slice(0, 9)}…` : mostRecentBook.title;
      const unit = mostRecentBook.format === 'epub' ? `第 ${mostRecentBook.readingPage} 章` : `P.${mostRecentBook.readingPage}`;
      hudContinueBtn.textContent = `继续《${shortTitle}》· ${unit}`;
      hudContinueBtn.title = `继续上次阅读：《${mostRecentBook.title}》（${unit}）`;
      hudContinueBtn.hidden = false;
      seatContinueBtn.textContent = `继续读《${shortTitle}》(${unit})`;
      seatContinueBtn.hidden = false;
    } else {
      hudContinueBtn.hidden = true;
      seatContinueBtn.hidden = true;
    }
  }

  let catalogRequest = 0;
  async function syncPersonalBooks(preloaded?: Promise<BookPage | null>) {
    try {
      const request = ++catalogRequest;
      const page = preloaded ? await preloaded : await libraryClient.books({ published: 'true', page: 1, pageSize: 720 });
      if (!page || request !== catalogRequest) return;
      // Closing the library or reader often returns an identical catalog. Keep
      // the current GPU atlases and meshes in that case.
      const unchanged = page.items.length === libraryBooksCache.length && page.items.every((book, i) => {
        const old = libraryBooksCache[i];
        return old.id === book.id && old.versionId === book.versionId && old.updatedAt === book.updatedAt
          && old.readingPage === book.readingPage && old.annotationCount === book.annotationCount;
      });
      libraryBooksCache = page.items;
      syncContinueReadingUi(page.items);
      if (unchanged) return;
      world.populateLibraryBooks(page.items);
      invalidate();
    } catch {
      // Static preview or offline local service cleanly keeps curated exhibits on shelves.
    }
  }

  // Center-screen reticle raycast for nearby interactables
  const raycaster = new THREE.Raycaster();
  const centerNdc = new THREE.Vector2(0, 0);
  let rayDirty = true;
  const previousView = new THREE.Matrix4();

  function updateReticleRaycast() {
    const blocked = uiBlockingFps() || fps.seated;
    // Raycaster reads matrixWorld before WebGLRenderer normally updates it.
    camera.updateMatrixWorld();
    if (!blocked && !rayDirty && previousView.equals(camera.matrixWorld) && !world.getElevatorState().moving) return;
    previousView.copy(camera.matrixWorld);
    rayDirty = blocked || world.getElevatorState().moving;
    let data: InteractableKind | null = null;
    if (!blocked) {
      raycaster.setFromCamera(centerNdc, camera);
      raycaster.far = 4.6;
      data = world.pickInteractable(raycaster, camera.position);
    }
    if (data === hoveredInteractable) return;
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

  // Graphics quality switcher (live DPR, shadows & postprocessing toggle)
  const qualityButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-quality]')];
  let qualityFrame: number | null = null;
  function syncQualityButtons() {
    qualityButtons.forEach((btn, index) => {
      const selected = btn.dataset.quality === quality;
      btn.setAttribute('aria-pressed', String(selected));
      if (selected) btn.parentElement!.style.setProperty('--selected', String(index));
    });
  }

  function applyQuality() {
    qualityFrame = null;
    const shadowsOn = quality !== 'performance';
    if (renderer.shadowMap.enabled !== shadowsOn) {
      renderer.shadowMap.enabled = shadowsOn;
      world.setShadowsEnabled(shadowsOn);
    }
    if (!shadowsOn) {
      post?.dispose();
      post = null;
    } else if (!post) {
      post = buildPostStack(quality);
    } else {
      // Reuse shaders and the bloom chain. Only reallocate targets if samples or size change.
      post.composer.multisampling = quality === 'balanced' ? 0 : samples;
    }
    resize();
  }

  function setQuality(next: QualityPreset) {
    if (quality === next) return;
    quality = next;
    syncQualityButtons();
    try { localStorage.setItem('stellar-library:quality', next); } catch {}
    if (qualityFrame === null) qualityFrame = requestAnimationFrame(applyQuality);
    announce('渲染画质已切换为' + QUALITY_LABELS[next]);
  }
  syncQualityButtons();
  for (const btn of qualityButtons) {
    btn.addEventListener('click', () => setQuality(btn.dataset.quality as QualityPreset));
  }

  const radarToggleBtn = $<HTMLButtonElement>('#radar-toggle');
  function setRadarVisible(next: boolean) {
    radar.setVisible(next);
    radarWidget.hidden = !next;
    radarToggleBtn.setAttribute('aria-pressed', String(next));
    invalidate();
  }
  radarToggleBtn.addEventListener('click', () => setRadarVisible(!radar.visible));

  const perfToggleBtn = $<HTMLButtonElement>('#perf-toggle');
  function setPerfHudVisible(next: boolean) {
    perfHudVisible = next;
    perfHud.hidden = !next;
    perfToggleBtn.setAttribute('aria-pressed', String(next));
    perfFrameCount = 0;
    perfLastSample = performance.now();
    if (next) perfHud.textContent = '正在采样…';
    invalidate();
  }
  perfToggleBtn.addEventListener('click', () => setPerfHudVisible(!perfHudVisible));

  $('#shortcuts-toggle').addEventListener('click', () => {
    settings.setOpen(false);
    if (!shortcutsDialog.open) shortcutsDialog.showModal();
  });
  $('#shortcuts-close').addEventListener('click', () => shortcutsDialog.close());
  shortcutsDialog.addEventListener('click', e => { if (e.target === shortcutsDialog) shortcutsDialog.close(); });

  const AMBIENCE_ORDER: readonly AmbiencePreset[] = ['night', 'hearth', 'cosmos'];
  const AMBIENCE_LABELS: Record<AmbiencePreset, string> = {
    night: '星夜',
    hearth: '暖炉',
    cosmos: '深空',
  };
  const ambienceButtons = [...document.querySelectorAll<HTMLButtonElement>('[data-ambience]')];
  function setAmbiencePreset(next: AmbiencePreset) {
    if (next === ambience) return;
    ambience = next;
    world.setAmbience(next);
    for (const btn of ambienceButtons) btn.setAttribute('aria-pressed', String(btn.dataset.ambience === next));
    seatAmbienceBtn.textContent = `氛围：${AMBIENCE_LABELS[next]}`;
    announce('阅读氛围已切换为' + AMBIENCE_LABELS[next]);
    invalidate();
  }
  function cycleAmbience() {
    const idx = AMBIENCE_ORDER.indexOf(ambience);
    const next = AMBIENCE_ORDER[(idx + 1) % AMBIENCE_ORDER.length];
    setAmbiencePreset(next);
  }

  function visitFloor(index: FloorIndex) {
    const { x, y, z, yaw, pitch } = BUILDING.spawn;
    if (index === 0) fps.teleportTo(x, y, z, yaw, pitch);
    else if (index === 1) fps.teleportTo(0, FLOORS[1].y, BUILDING.skybridge2F.z, 0, 0);
    else fps.teleportTo(0, FLOORS[2].y, 14.5, -0.11, 0.18);
    sfx.playSoftClick();
  }

  function getSpotlightCommands(): SpotlightAction[] {
    const cmds: SpotlightAction[] = [];
    if (mostRecentBook) {
      const book = mostRecentBook;
      cmds.push({
        id: 'continue-reading',
        group: '在读',
        title: `继续上次阅读：《${book.title}》`,
        subtitle: `${book.author || '个人藏书'} · 直达上次阅读位置`,
        keywords: 'continue resume reading 继续 上次 在读',
        run: () => readLibraryBook(book, null),
      });
    }
    cmds.push(
      { id: 'f0', group: '楼层', title: '前往 1F 迎宾中庭', subtitle: '入口廊道、全息检索台与开放阅览区', keywords: '1f atrium lobby', run: () => visitFloor(0) },
      { id: 'f1', group: '楼层', title: '前往 2F 环形主书廊', subtitle: '15 组书架 720 册实体馆藏与跨廊天桥', keywords: '2f gallery shelves books', run: () => visitFloor(1) },
      { id: 'f2', group: '楼层', title: '前往 3F 穹顶观星静读区', subtitle: '全景星窗与独立静音阅读舱', keywords: '3f dome observatory stars', run: () => visitFloor(2) },
      { id: 'lib', group: '书库', title: '打开我的书库工作台', subtitle: '筛选、排序、文件夹导入与全文检索 (Tab)', keywords: 'library catalog workbench', run: () => openLibrary() },
      { id: 'amb-night', group: '氛围', title: '氛围预设：星夜（通透冷光）', subtitle: '清澈观星天光与清晰建筑明暗层次', keywords: 'lighting night starlight 星夜', run: () => setAmbiencePreset('night') },
      { id: 'amb-hearth', group: '氛围', title: '氛围预设：暖炉（2700K 琥珀书房）', subtitle: '温润黄铜与胡桃木暖色漫反射', keywords: 'lighting warm hearth 暖炉 暖白', run: () => setAmbiencePreset('hearth') },
      { id: 'amb-cosmos', group: '氛围', title: '氛围预设：深空（静谧观星舱）', subtitle: '压暗环境漫射，凸显穹顶星海与局部台灯', keywords: 'lighting cosmos dark space 深空', run: () => setAmbiencePreset('cosmos') },
      { id: 'q-perf', group: '画质', title: '画质：切换为流畅节能模式', subtitle: '关闭后处理与阴影，最大化帧率', keywords: 'quality performance fps fast', run: () => setQuality('performance') },
      { id: 'q-bal', group: '画质', title: '画质：切换为均衡模式', subtitle: '保留泛光与静态阴影，关闭多重采样', keywords: 'quality balanced default', run: () => setQuality('balanced') },
      { id: 'q-ultra', group: '画质', title: '画质：切换为超清模式', subtitle: '超采样与多重采样抗锯齿，适合高性能显卡', keywords: 'quality ultra supersampling', run: () => setQuality('ultra') },
      { id: 'q-high', group: '画质', title: '画质：切换为高画质模式', subtitle: '优先原生分辨率，最高 4× MSAA', keywords: 'quality high', run: () => setQuality('high') },
      { id: 'radar', group: '界面', title: radar.visible ? '隐藏楼层平面雷达' : '显示楼层平面雷达', subtitle: '右下角建筑平面与朝向指示 (M)', keywords: 'radar minimap map', run: () => setRadarVisible(!radar.visible) },
      { id: 'perf', group: '监测', title: perfHudVisible ? '关闭实时性能监测' : '开启实时性能监测', subtitle: '显示 FPS / Draw Calls / Triangles (P)', keywords: 'perf stats fps telemetry', run: () => setPerfHudVisible(!perfHudVisible) },
      { id: 'keys', group: '帮助', title: '查看快捷键指南', subtitle: '漫游、电梯与双阅读器按键速查 (?)', keywords: 'help shortcuts keys', run: () => { if (!shortcutsDialog.open) shortcutsDialog.showModal(); } },
      { id: 'astrolabe', group: '地标', title: '拨动中央浑天仪星环', subtitle: '赋予黄铜星环瞬态角动量与共鸣钟声', keywords: 'astrolabe ring spin 浑天仪 星环', run: () => { world.pulseAstrolabe(); sfx.playAstrolabeChime(); announce('中央浑天仪星环加速运转'); invalidate(); } },
      { id: 'telescope', group: '地标', title: '前往 3F 黄铜观星望远镜', subtitle: '传送至 3F 东北观星位近距离观测星环巨行星', keywords: 'telescope stargaze planet 望远镜 观星', run: () => { fps.teleportTo(5.6, FLOORS[2].y, -9.2, -0.64, -0.1); sfx.playSoftClick(); } },
    );
    return cmds;
  }

  spotlight = createSpotlight({
    client: libraryClient,
    getBooks: () => libraryBooksCache,
    getCommands: getSpotlightCommands,
    onReadBook: (book, initialPage) => readLibraryBook(book, null, initialPage),
    onLocateBook: locateBookInSanctuary,
    onOpen: () => {
      if (document.pointerLockElement === canvas) document.exitPointerLock();
      settings.setOpen(false);
      fps.clearInput();
    },
    onClose: () => {
      fps.clearInput();
      invalidate();
    },
  });

  // HUD Button Wiring
  hudContinueBtn.addEventListener('click', () => {
    if (mostRecentBook) void readLibraryBook(mostRecentBook, hudContinueBtn);
  });
  $('#spotlight-toggle').addEventListener('click', () => spotlight?.open());
  $('#library-toggle').addEventListener('click', () => { void openLibrary(); });
  $('#fps-wayfinder-clear').addEventListener('click', () => {
    wayfinder.clear();
    world.setHighlightedBook(null);
    wayfinderBanner.hidden = true;
    invalidate();
  });
  $('#seat-stand').addEventListener('click', () => fps.standUp());
  $('#seat-open-library').addEventListener('click', () => { void openLibrary(); });
  seatContinueBtn.addEventListener('click', () => {
    if (mostRecentBook) void readLibraryBook(mostRecentBook, seatContinueBtn);
  });
  seatAmbienceBtn.addEventListener('click', cycleAmbience);
  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-teleport]')) {
    btn.addEventListener('click', () => {
      const target = btn.dataset.teleport;
      settings.setOpen(false);
      if (target === 'spawn') {
        const { x, y, z, yaw, pitch } = BUILDING.entrance;
        fps.teleportTo(x, y, z, yaw, pitch);
        return;
      }
      visitFloor(Number(target) as FloorIndex);
    });
  }

  for (const btn of document.querySelectorAll<HTMLButtonElement>('[data-elev-floor]')) {
    btn.addEventListener('click', () => {
      const floorIndex = Number(btn.dataset.elevFloor) as FloorIndex;
      settings.setOpen(false);
      sfx.playElevatorChime(false);
      world.callElevator(floorIndex);
      invalidate();
    });
  }

  for (const btn of ambienceButtons) {
    btn.addEventListener('click', () => setAmbiencePreset(btn.dataset.ambience as AmbiencePreset));
  }

  const sfxBtn = $<HTMLButtonElement>('#sfx-toggle');
  const syncSfxButton = () => {
    sfxBtn.setAttribute('aria-pressed', String(!sfx.muted));
  };
  syncSfxButton();
  sfxBtn.addEventListener('click', () => {
    sfx.setMuted(!sfx.muted);
    syncSfxButton();
  });

  const motionBtn = $<HTMLButtonElement>('#control');
  const syncMotionButton = () => {
    motionBtn.setAttribute('aria-pressed', String(!paused));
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

  document.addEventListener('fullscreenchange', () => {
    $('#fullscreen span').textContent = document.fullscreenElement ? '退出全屏' : '切换全屏';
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
    if (libraryPanel?.active || spotlight?.active || document.querySelector('dialog[open]')) return;
    if (epubReader?.active) { epubReader.keydown(event); return; }
    if (reader?.active) { reader.keydown(event); return; }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
      event.preventDefault();
      spotlight?.open();
      return;
    }
    const target = event.target as HTMLElement | null;
    if (target?.closest?.('input,select,textarea')) return;
    if (event.key === '/') {
      event.preventDefault();
      spotlight?.open();
      return;
    }
    if (event.key === '?' || (event.shiftKey && event.key === '/')) {
      event.preventDefault();
      if (shortcutsDialog.open) shortcutsDialog.close();
      else shortcutsDialog.showModal();
      return;
    }
    if (event.key === 'm' || event.key === 'M') {
      event.preventDefault();
      setRadarVisible(!radar.visible);
      return;
    }
    if (event.key === 'p' || event.key === 'P') {
      event.preventDefault();
      setPerfHudVisible(!perfHudVisible);
      return;
    }
    if (event.key === 'Tab' && (settings.open || target?.closest('button, a'))) return;
    if (event.key === 'Tab') {
      event.preventDefault();
      void openLibrary();
      return;
    }
    if (event.key === 'Escape' && settings.open) {
      event.preventDefault();
      settings.setOpen(false);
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
      telescopeBlend: fps.telescopeBlend,
      resolution: [canvas.width, canvas.height],
      samples: post?.composer.multisampling ?? 0,
    }),
    teleport: (x, y, z, yaw, pitch) => { fps.teleportTo(x, y, z, yaw, pitch); invalidate(); },
    callElevator: floor => { world.callElevator(floor); invalidate(); },
    openLibrary: () => openLibrary(),
    pulseAstrolabe: () => { world.pulseAstrolabe(); invalidate(); },
  };

  let ready = false;
  loop = createRenderLoop({
    draw(dt) {
      const readingPdf3d = !!reader?.active;
      const readingEpub3d = !!epubReader?.reading3d;
      let moving = false;
      if (!readingPdf3d && !readingEpub3d) {
        moving = world.update(dt, paused) || moving;
        moving = fps.update(dt) || moving;
        moving = wayfinder.update(dt, fps.getPosition()) || moving;
        if (!wayfinder.getTarget() && !wayfinderBanner.hidden) {
          wayfinderBanner.hidden = true;
          world.setHighlightedBook(null);
        }
        elevatorHud.hidden = !world.getElevatorState().inside(fps.getPosition()) || uiBlockingFps();
        // At the eyepiece draw only the celestial layer. Keep enough horizontal
        // field of view for the full rings on narrow phones.
        const gaze = fps.telescopeBlend;
        const field = Math.max(34, THREE.MathUtils.radToDeg(2 * Math.atan(0.34 / camera.aspect)));
        const fov = THREE.MathUtils.lerp(galleryFov(camera.aspect), field, gaze);
        if (camera.fov !== fov) {
          camera.fov = fov;
          camera.updateProjectionMatrix();
        }
        updateReticleRaycast();
        if (gaze > 0.8) camera.layers.set(1);
        else world.prepareView(camera);
        renderer.info.autoReset = false;
        renderer.info.reset();
        if (!post) {
          renderer.toneMapping = THREE.ACESFilmicToneMapping;
          renderer.render(world.scene, camera);
        } else {
          renderer.toneMapping = THREE.NoToneMapping;
          post.render(dt);
        }
        camera.layers.set(0);
        lastFrameDraws = renderer.info.render.calls;
        lastFrameTriangles = renderer.info.render.triangles;
        renderer.info.autoReset = true;

        // Update architectural floor radar & optional perf telemetry HUD
        const st = fps.getState();
        const wfTarget = wayfinder.getTarget();
        radar.draw({
          x: st.position[0],
          z: st.position[2],
          yaw: st.yaw,
          floor: st.floor,
          target: wfTarget ? { x: wfTarget.position.x, z: wfTarget.position.z, floor: wfTarget.floor } : null,
        });
        if (perfHudVisible) {
          perfFrameCount += 1;
          const now = performance.now();
          if (now - perfLastSample >= 450) {
            perfFps = Math.round((perfFrameCount * 1000) / Math.max(1, now - perfLastSample));
            perfFrameCount = 0;
            perfLastSample = now;
          }
          perfHud.textContent = `${perfFps} FPS · ${lastFrameDraws} Draws · ${(lastFrameTriangles / 1000).toFixed(1)}k Tris · ${renderer.info.memory.textures} Tex · ${quality}`;
        }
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

  // Moving a window between displays can change DPR without resizing the CSS viewport.
  let pixelRatioQuery: MediaQueryList;
  function watchPixelRatio() {
    pixelRatioQuery = matchMedia('(resolution: ' + devicePixelRatio + 'dppx)');
    pixelRatioQuery.addEventListener('change', onPixelRatioChanged, { once: true });
  }
  function onPixelRatioChanged() {
    watchPixelRatio();
    resize();
  }
  watchPixelRatio();
  const observer = new ResizeObserver(resize);
  observer.observe(viewport);
  document.addEventListener('visibilitychange', () => {
    fps.clearInput();
    loop?.setActive(!document.hidden && !libraryPanel?.active && (!epubReader?.active || epubReader.reading3d));
  });
  addEventListener('pageshow', event => {
    if (event.persisted) loop?.setActive(!document.hidden && !libraryPanel?.active && (!epubReader?.active || epubReader.reading3d));
  });
  addEventListener('pagehide', event => {
    if (event.persisted) { loop?.setActive(false); return; }
    observer.disconnect();
    if (qualityFrame !== null) cancelAnimationFrame(qualityFrame);
    pixelRatioQuery.removeEventListener('change', onPixelRatioChanged);
    reader?.dispose();
    epubReader?.dispose();
    fps.dispose();
    wayfinder.dispose();
    sfx.dispose();
    ++catalogRequest;
    loop?.dispose();
    post?.dispose();
    world.dispose();
    renderer.dispose();
  });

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
