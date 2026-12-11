import * as THREE from 'three';
import type { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { PdfPages, spreadPages, adjacentPage, pdfErrorMessage, type Layout, type OutlineEntry, type PageTexture } from './pdf-pages';
import { LibraryClient } from './library-client';
import type { Annotation, AnnotationColor, Bookmark, ReadingLayout } from './library-contract';
import { create3DTextOverlay, createCleanPdfView, type ProjectedPageRect, type SelectionDraft } from './reader-text-layer';
import { PdfiumTextEngine } from './pdfium-text-engine';
import { openNoteDialog } from './note-dialog';
import { createReadingTracker } from './reading-tracker';

export type ReadingDocument = {
  bookId?: string;
  initialPage?: number;
  title: string; author: string; file: string; sourceUrl: string;
  license: string; licenseEvidence: string; attribution: string;
};
const element = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const PAGE_HEIGHT = 6;
type PreparedPages = { owner: PdfPages; next: (PageTexture | null)[]; target: number; mode: Layout; width: number; request: number };
type ReadingCover = { texture: THREE.Texture; color: string };
type Gesture = { id: number; x: number; y: number; kind: 'pending' | 'turn' | 'pan'; direction: number; progress: number; panX: number; panY: number; released: boolean };

const documentUrl = (path: string) => new URL(path, new URL(import.meta.env.BASE_URL, location.href)).href;

/** A separate reading root, not a second renderer/camera/render loop. */
export function createReader({ renderer, camera, controls, invalidate, onClose }: {
  renderer: THREE.WebGLRenderer; camera: THREE.PerspectiveCamera; controls: OrbitControls;
  invalidate: () => void; onClose: () => void;
}) {
  const panel = element('reader'), status = element('reader-status');
  const filterSelect = element<HTMLSelectElement>('reader-filter');
  const drawer = element('reader-drawer');
  const drawerToggle = element<HTMLButtonElement>('reader-drawer-toggle');
  const modeToggle = element<HTMLButtonElement>('reader-mode-toggle');
  const chromeToggle = element<HTMLButtonElement>('reader-chrome-toggle');
  const fullscreenToggle = element<HTMLButtonElement>('reader-fullscreen-toggle');
  const miniBar = element('reader-mini-bar');
  const miniPage = element('reader-mini-page');
  const miniBookmark = element<HTMLButtonElement>('reader-mini-bookmark');
  const miniMode = element<HTMLButtonElement>('reader-mini-mode');
  const miniDrawer = element<HTMLButtonElement>('reader-mini-drawer');
  const miniFullscreen = element<HTMLButtonElement>('reader-mini-fullscreen');
  const miniClose = element<HTMLButtonElement>('reader-mini-close');
  const chromeRestore = element<HTMLButtonElement>('reader-chrome-restore');
  const edgePrev = element<HTMLButtonElement>('reader-edge-prev');
  const edgeNext = element<HTMLButtonElement>('reader-edge-next');
  const progressFill = element('reader-progress-fill');
  const overlay3dStage = element('reader-3d-overlay');
  const cleanStage = element('reader-clean-stage');
  const bookmarkButton = element<HTMLButtonElement>('reader-bookmark');
  const outlineContainer = element('reader-tab-outline');
  const bookmarksContainer = element('reader-tab-bookmarks');
  const notesContainer = element('reader-tab-notes');
  const searchResults = element('reader-search-results');
  const searchStatus = element('reader-search-status');
  const searchInput = element<HTMLInputElement>('reader-search-input');
  const libraryClient = new LibraryClient();
  const readingTracker = createReadingTracker(libraryClient);
  let firstOpenPageCommitted = false;
  let bookmarks: Bookmark[] = [];
  let annotations: Annotation[] = [];
  let outlineItems: OutlineEntry[] = [];
  let viewMode: '3d' | 'clean' = '3d';
  let chromeHidden = false;
  let persistTimer: number | undefined;
  let pdfiumEngine: PdfiumTextEngine | null = null;
  let pdfiumReady = false;
  let searchGeneration = 0;

  function collectSuggestedTags(): string[] {
    const seen = new Set<string>();
    for (const ann of annotations) {
      for (const tag of ann.tags ?? []) seen.add(tag);
    }
    return [...seen];
  }

  async function handleCreateAnnotation(draft: SelectionDraft, color: AnnotationColor, note: string, tags: string[] = []) {
    if (!active || !source) return;
    if (source.bookId) {
      try {
        const created = await libraryClient.addAnnotation(source.bookId, {
          page: draft.page,
          rects: draft.rects,
          quote: draft.quote,
          note,
          color,
          tags,
        });
        annotations = [...annotations, created].sort((a, b) => a.page - b.page);
        renderAnnotations();
        status.textContent = '已保存高亮批注。';
      } catch {
        status.textContent = '保存批注失败，请检查本机服务连接。';
      }
      return;
    }
    const now = new Date().toISOString();
    const created: Annotation = {
      id: `${Date.now()}-${draft.page}`,
      bookId: source.file,
      page: draft.page,
      rects: draft.rects,
      quote: draft.quote,
      note,
      color,
      tags,
      createdAt: now,
      updatedAt: now,
    };
    annotations = [...annotations, created].sort((a, b) => a.page - b.page);
    try { localStorage.setItem(storageKey('annotations'), JSON.stringify(annotations)); } catch {}
    renderAnnotations();
    status.textContent = '已保存高亮批注。';
  }

  const cleanView = createCleanPdfView(cleanStage, {
    onCreateAnnotation: handleCreateAnnotation,
    onUpdateAnnotation: updateAnnotationNote,
    onDeleteAnnotation: removeAnnotation,
    getSuggestedTags: collectSuggestedTags,
  });
  const overlay3dView = create3DTextOverlay(overlay3dStage, {
    onCreateAnnotation: handleCreateAnnotation,
    onUpdateAnnotation: updateAnnotationNote,
    onDeleteAnnotation: removeAnnotation,
    getSuggestedTags: collectSuggestedTags,
    getPdfium: () => (pdfiumReady ? pdfiumEngine : null),
    onForwardPointerDown: event => pointerDown(event),
    onScannedPage: pageNumber => {
      if (active && panel.dataset.state === 'ready') {
        status.textContent = `第 ${pageNumber} 页为扫描图像页，暂不含可选文本层。`;
      }
    },
  });
  const scene = new THREE.Scene(); scene.background = new THREE.Color('#08131b');
  const book = new THREE.Group(); scene.add(book);
  const geometry = new THREE.PlaneGeometry(1, 1), boxGeometry = new THREE.BoxGeometry(1, 1, 1);
  const clothMaterial = new THREE.MeshBasicMaterial({ color: '#17353e', toneMapped: false });
  const edgeMaterial = new THREE.MeshBasicMaterial({ color: '#d8d3c1', toneMapped: false });
  const foilMaterial = new THREE.LineBasicMaterial({ color: '#c9af7c', toneMapped: false });
  const cutMaterial = new THREE.LineBasicMaterial({ color: '#9e9b8b', transparent: true, opacity: 0.55, toneMapped: false });
  const spine = new THREE.Mesh(boxGeometry, clothMaterial); book.add(spine);
  let bindingWidth = 0;
  const paperMaterial = new THREE.MeshBasicMaterial({ color: 'white', toneMapped: false, fog: false });
  const leaves = [0, 1].map(() => {
    const root = new THREE.Group();
    const paper = new THREE.Mesh(geometry, paperMaterial);
    const ink = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ toneMapped: false, fog: false }));
    const board = new THREE.Mesh(boxGeometry, clothMaterial); board.position.z = -0.235;
    const block = new THREE.Mesh(boxGeometry, edgeMaterial); block.position.z = -0.12;
    const foil = new THREE.LineLoop(new THREE.BufferGeometry(), foilMaterial);
    const cuts = new THREE.LineSegments(new THREE.BufferGeometry(), cutMaterial);
    // Borrow the existing exhibit cover texture: never dispose the library's shared artwork here.
    const jacket = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ toneMapped: false })); jacket.position.z = -0.264; jacket.rotation.y = Math.PI;
    ink.position.z = 0.002; root.add(board, block, foil, cuts, jacket, paper, ink); book.add(root); root.visible = false;
    return { root, paper, ink, board, block, foil, cuts, jacket };
  });
  const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');
  const turning = new THREE.Group(); book.add(turning); turning.visible = false; turning.position.z = 0.004;
  const flipSurfaces = [THREE.DoubleSide, THREE.FrontSide, THREE.BackSide].map((side, index) => {
    const geometry = new THREE.PlaneGeometry(1, 1, 24, 1);
    if (index === 2) {
      const uv = geometry.attributes.uv;
      for (let i = 0; i < uv.count; i++) uv.setX(i, 1 - uv.getX(i));
    }
    const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ side, toneMapped: false, fog: false }));
    turning.add(mesh);
    return { mesh, base: new Float32Array(geometry.attributes.position.array), page: null as PageTexture | null, offset: index === 0 ? 0 : index === 1 ? 0.002 : -0.002 };
  });
  let motion: (PreparedPages & { direction: number; elapsed: number; progress: number; from: number; to: number; duration: number; accept: boolean; held: boolean }) | null = null;
  let travel: { elapsed: number; out: boolean; fromDistance: number; freezeFold: boolean; fromClosed: number; fromOpacity: number } | null = null;
  let entranceWanted = false, cover: ReadingCover | null = null, drag: Gesture | null = null;
  const pointers = new Set<number>();
  const touchPoints = new Map<number, { x: number; y: number }>();
  let pinch: { startDist: number; startZoom: number } | null = null;
  let zoomCommitTimer: number | undefined;
  let active = false, generation = 0, anchor = 1, total = 0, zoom = 1, aspect = 1;
  let layout: Layout = 'spread';
  let pages: PdfPages | null = null, source: ReadingDocument | null = null;
  let shown: (PageTexture | null)[] = [], rasterWidth = 0;
  let failedTarget: number | null = null;
  let retirement: Promise<unknown> = Promise.resolve();
  let snapshot: { position: THREE.Vector3; target: THREE.Vector3; enabled: boolean; focus: HTMLElement | null; canvasLabel: string; pixelRatio: number } | null = null;

  const visiblePages = () => shown.filter((page): page is PageTexture => page !== null);
  const desiredLayout = (): Layout => {
    const value = element<HTMLSelectElement>('reader-layout').value;
    return value === 'auto' ? (innerWidth < 900 ? 'single' : 'spread') : value as Layout;
  };
  function requestedWidth(mode: Layout) {
    const canvas = renderer.domElement;
    const fit = Math.min(canvas.clientHeight / PAGE_HEIGHT, canvas.clientWidth / (PAGE_HEIGHT * aspect * (mode === 'spread' ? 2 : 1))) / 1.10;
    return Math.max(512, Math.ceil(PAGE_HEIGHT * aspect * fit * zoom * Math.min(devicePixelRatio, 2) / 256) * 256);
  }
  function applyZoom(nextZoom: number, immediate = false) {
    const clamped = Math.round(THREE.MathUtils.clamp(nextZoom, 1, 3) * 100) / 100;
    if (Math.abs(clamped - zoom) < 0.01 && !immediate) return;
    zoom = clamped;
    element('reader-pan').hidden = viewMode === 'clean' || zoom <= 1.01;
    if (zoom <= 1.01) {
      element<HTMLInputElement>('reader-pan-x').value = '0';
      element<HTMLInputElement>('reader-pan-y').value = '100';
    }
    const select = element<HTMLSelectElement>('reader-zoom');
    const nearest = [1, 1.5, 2, 2.5, 3].reduce((best, val) => (Math.abs(val - zoom) < Math.abs(best - zoom) ? val : best), 1);
    if ([...select.options].some(o => Number(o.value) === nearest)) select.value = String(nearest);
    if (viewMode === '3d') frame();
    clearTimeout(zoomCommitTimer);
    const commitSharp = () => {
      if (!active || !pages || !total || panel.dataset.state !== 'ready') return;
      if (viewMode === 'clean') syncCleanStage();
      else if (requestedWidth(layout) > rasterWidth || zoom === 1) void show(anchor);
    };
    if (immediate) commitSharp();
    else zoomCommitTimer = window.setTimeout(commitSharp, 140);
  }

  function syncStats(owner: PdfPages) {
    const stats = owner.stats;
    panel.dataset.textureCount = String(stats.count); panel.dataset.textureBytes = String(stats.bytes);
    panel.dataset.activeRenders = String(stats.active); panel.dataset.pendingTasks = String(stats.pending);
    panel.dataset.peakBytes = String(stats.peakBytes); panel.dataset.peakPages = String(stats.peakPages);
    panel.dataset.rendered = String(stats.rendered);
    element('reader-resource').textContent = `页面缓存 ${stats.count}/6 · ${(stats.bytes / 1048576).toFixed(1)}/48 MiB RGBA`;
    invalidate();
  }
  function setDrawerOpen(openState: boolean) {
    drawer.hidden = !openState;
    drawerToggle.setAttribute('aria-expanded', String(openState));
  }

  function setDrawerTab(tab: 'outline' | 'bookmarks' | 'notes' | 'search') {
    for (const button of drawer.querySelectorAll<HTMLButtonElement>('[data-reader-tab]')) {
      button.setAttribute('aria-selected', String(button.dataset.readerTab === tab));
    }
    outlineContainer.hidden = tab !== 'outline';
    bookmarksContainer.hidden = tab !== 'bookmarks';
    notesContainer.hidden = tab !== 'notes';
    element('reader-tab-search').hidden = tab !== 'search';
    if (tab === 'search') searchInput.focus({ preventScroll: true });
  }

  function exportNotesMarkdown() {
    if (!source) return;
    const lines: string[] = [`# ${source.title}`, ''];
    if (source.author) lines.push(`> 作者：${source.author}`, '');
    if (bookmarks.length) {
      lines.push('## 书签', '');
      for (const b of bookmarks) lines.push(`- P.${b.page}：${b.label}`);
      lines.push('');
    }
    if (annotations.length) {
      lines.push('## 划线与笔记', '');
      for (const item of annotations) {
        lines.push(`### P.${item.page}`, '', `> ${item.quote}`);
        if (item.note) lines.push('', item.note);
        lines.push('');
      }
    }
    const md = lines.join('\n');
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${source.title.replace(/[\\/:*?"<>|]+/gu, '_')}-notes.md`;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    status.textContent = '已导出阅读笔记（Markdown）。';
  }

  function renderAnnotations() {
    overlay3dView.setAnnotations(annotations);
    cleanView.setAnnotations(annotations);
    notesContainer.replaceChildren();
    if (annotations.length || bookmarks.length) {
      const exportBtn = document.createElement('button');
      exportBtn.type = 'button';
      exportBtn.className = 'reader-drawer-item';
      exportBtn.style.marginBottom = '8px';
      exportBtn.textContent = '导出书签与笔记 (Markdown ↓)';
      exportBtn.addEventListener('click', exportNotesMarkdown);
      notesContainer.append(exportBtn);
    }
    if (!annotations.length) {
      const empty = document.createElement('p');
      empty.className = 'reader-drawer-hint';
      empty.textContent = '暂无划线笔记。直接在书页上拖拽选中文字即可复制、高亮或记录笔记。';
      notesContainer.append(empty);
      return;
    }
    const list = document.createElement('div');
    list.className = 'reader-drawer-list';
    for (const item of annotations) {
      const card = document.createElement('article');
      card.className = 'reader-note-card';
      card.dataset.color = item.color;
      const quote = document.createElement('blockquote');
      quote.textContent = item.quote.length > 140 ? `${item.quote.slice(0, 139)}…` : item.quote;
      card.append(quote);
      if (item.note) {
        const noteP = document.createElement('p');
        noteP.textContent = item.note;
        card.append(noteP);
      }
      if (item.tags?.length) {
        const tagRow = document.createElement('div');
        tagRow.className = 'reader-note-tags';
        for (const tag of item.tags) {
          const span = document.createElement('span');
          span.textContent = `#${tag}`;
          tagRow.append(span);
        }
        card.append(tagRow);
      }
      const actions = document.createElement('div');
      actions.className = 'reader-note-actions';
      const jump = document.createElement('button');
      jump.type = 'button'; jump.textContent = `跳转 P.${item.page}`;
      jump.addEventListener('click', () => { if (active) void show(item.page); });
      const editBtn = document.createElement('button');
      editBtn.type = 'button'; editBtn.textContent = '编辑';
      editBtn.addEventListener('click', () => {
        void openNoteDialog({
          title: `编辑 P.${item.page} 批注`,
          quote: item.quote,
          note: item.note ?? '',
          color: item.color,
          tags: item.tags ?? [],
          suggestedTags: collectSuggestedTags(),
          allowColorChange: false,
          allowDelete: true,
        }).then(res => {
          if (res?.action === 'save') void updateAnnotationNote(item.id, res.note, res.tags);
          else if (res?.action === 'delete') void removeAnnotation(item.id);
        });
      });
      const del = document.createElement('button');
      del.type = 'button'; del.textContent = '删除';
      del.addEventListener('click', () => { void removeAnnotation(item.id); });
      actions.append(jump, editBtn, del);
      card.append(actions);
      list.append(card);
    }
    notesContainer.append(list);
  }

  async function updateAnnotationNote(id: string, note: string, tags?: string[]) {
    if (!source) return;
    if (source.bookId) {
      try {
        const updated = await libraryClient.updateAnnotation(source.bookId, id, {
          note,
          ...(tags !== undefined ? { tags } : {}),
        });
        annotations = annotations.map(item => (item.id === id ? updated : item));
        renderAnnotations();
        status.textContent = '已更新批注笔记。';
      } catch {
        status.textContent = '更新批注失败，请检查本机服务连接。';
      }
      return;
    }
    const now = new Date().toISOString();
    annotations = annotations.map(item => (item.id === id ? { ...item, note, ...(tags !== undefined ? { tags } : {}), updatedAt: now } : item));
    try { localStorage.setItem(storageKey('annotations'), JSON.stringify(annotations)); } catch {}
    renderAnnotations();
    status.textContent = '已更新批注笔记。';
  }

  async function removeAnnotation(id: string) {
    if (!source) return;
    if (source.bookId) {
      try { await libraryClient.deleteAnnotation(source.bookId, id); }
      catch { return; }
    }
    annotations = annotations.filter(item => item.id !== id);
    if (!source.bookId) {
      try { localStorage.setItem(storageKey('annotations'), JSON.stringify(annotations)); } catch {}
    }
    renderAnnotations();
  }

  function syncCleanStage() {
    if (!active || viewMode !== 'clean' || !pages || total < 1) {
      cleanStage.hidden = true;
      return;
    }
    cleanStage.hidden = false;
    const currentPages = spreadPages(anchor, total, layout).filter((n): n is number => n !== null);
    const owner = pages;
    void owner.ready.then(pdf => {
      if (active && viewMode === 'clean' && pages === owner) {
        return cleanView.render(pdf, currentPages, zoom);
      }
    }).catch(() => {});
  }
  const projBL = new THREE.Vector3();
  const projTR = new THREE.Vector3();
  function sync3DOverlay() {
    if (!active || viewMode !== '3d' || !pages || total < 1 || travel || motion || panel.dataset.state !== 'ready') {
      overlay3dStage.hidden = true;
      overlay3dView.clear();
      return;
    }
    const canvasRect = renderer.domElement.getBoundingClientRect();
    const panelRect = panel.getBoundingClientRect();
    if (!canvasRect.width || !canvasRect.height) return;
    scene.updateMatrixWorld(true);
    camera.updateMatrixWorld(true);
    const projected: ProjectedPageRect[] = [];
    for (const [index, leaf] of leaves.entries()) {
      const data = shown[index];
      if (!leaf.root.visible || !leaf.ink.visible || !data) continue;
      projBL.set(-0.5, -0.5, 0).applyMatrix4(leaf.ink.matrixWorld).project(camera);
      projTR.set(0.5, 0.5, 0).applyMatrix4(leaf.ink.matrixWorld).project(camera);
      const x1 = (projBL.x * 0.5 + 0.5) * canvasRect.width + (canvasRect.left - panelRect.left);
      const y1 = (-projTR.y * 0.5 + 0.5) * canvasRect.height + (canvasRect.top - panelRect.top);
      const x2 = (projTR.x * 0.5 + 0.5) * canvasRect.width + (canvasRect.left - panelRect.left);
      const y2 = (-projBL.y * 0.5 + 0.5) * canvasRect.height + (canvasRect.top - panelRect.top);
      projected.push({
        pageNumber: data.number,
        left: Math.min(x1, x2),
        top: Math.min(y1, y2),
        width: Math.abs(x2 - x1),
        height: Math.abs(y2 - y1),
      });
    }
    overlay3dStage.hidden = false;
    const owner = pages;
    void owner.ready.then(pdf => {
      if (active && viewMode === '3d' && pages === owner && !travel && !motion && panel.dataset.state === 'ready') {
        return overlay3dView.sync(pdf, projected);
      }
    }).catch(() => {});
  }

  function setViewMode(mode: '3d' | 'clean') {
    viewMode = mode;
    panel.dataset.mode = mode;
    modeToggle.setAttribute('aria-pressed', String(mode === 'clean'));
    modeToggle.textContent = mode === 'clean' ? '返回 3D 翻页' : '精读选字';
    miniMode.setAttribute('aria-pressed', String(mode === 'clean'));
    miniMode.textContent = mode === 'clean' ? '3D' : '精读';
    if (mode === 'clean') {
      overlay3dStage.hidden = true;
      overlay3dView.clear();
      element('reader-pan').hidden = true;
      syncCleanStage();
      if (panel.dataset.state === 'ready') status.textContent = '精读模式 · 可直接拖拽选中文字复制、高亮或写批注。';
    } else {
      cleanView.clear();
      cleanStage.hidden = true;
      element('reader-pan').hidden = zoom === 1;
      if (panel.dataset.state === 'ready') { status.textContent = readingHint(); sync3DOverlay(); }
      invalidate();
    }
  }

  function storageKey(prefix: string) {
    const id = source?.bookId ?? source?.file ?? '';
    return id ? `stellar-reader:${prefix}:${id}` : '';
  }

  function updateBookmarkButton() {
    const activeBookmark = bookmarks.find(item => item.page === anchor);
    bookmarkButton.setAttribute('aria-pressed', String(!!activeBookmark));
    bookmarkButton.textContent = activeBookmark ? '★ 已加书签' : '☆ 书签';
    miniBookmark.setAttribute('aria-pressed', String(!!activeBookmark));
    miniBookmark.textContent = activeBookmark ? '★' : '☆';
  }

  function syncFullscreenButtons() {
    const isFs = Boolean(document.fullscreenElement);
    fullscreenToggle.setAttribute('aria-pressed', String(isFs));
    fullscreenToggle.textContent = isFs ? '退出全屏' : '全屏';
    miniFullscreen.setAttribute('aria-pressed', String(isFs));
    miniFullscreen.textContent = isFs ? '退全屏' : '全屏';
  }

  async function toggleFullscreen() {
    if (!document.fullscreenEnabled) return;
    try {
      if (document.fullscreenElement) await document.exitFullscreen();
      else await document.documentElement.requestFullscreen();
    } catch {}
    syncFullscreenButtons();
  }

  function renderOutline() {
    outlineContainer.replaceChildren();
    if (!outlineItems.length) {
      const empty = document.createElement('p');
      empty.className = 'reader-drawer-hint';
      empty.textContent = '这份 PDF 没有内嵌目录大纲，可直接使用页码跳转或书内搜索。';
      outlineContainer.append(empty);
      return;
    }
    const list = document.createElement('ul');
    list.className = 'reader-drawer-list';
    for (const entry of outlineItems) {
      const item = document.createElement('li');
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'reader-drawer-item';
      button.style.paddingLeft = `${10 + Math.min(entry.level, 4) * 14}px`;
      const title = document.createElement('span'); title.textContent = entry.title;
      const pageNum = document.createElement('small'); pageNum.textContent = `P.${entry.page}`;
      button.append(title, pageNum);
      button.addEventListener('click', () => { if (active) void show(entry.page); });
      item.append(button); list.append(item);
    }
    outlineContainer.append(list);
  }

  function renderBookmarks() {
    updateBookmarkButton();
    bookmarksContainer.replaceChildren();
    if (!bookmarks.length) {
      const empty = document.createElement('p');
      empty.className = 'reader-drawer-hint';
      empty.textContent = '还没有书签。点击顶部“☆ 书签”保存当前页。';
      bookmarksContainer.append(empty);
      return;
    }
    const list = document.createElement('ul');
    list.className = 'reader-drawer-list';
    for (const mark of bookmarks) {
      const item = document.createElement('li');
      item.className = 'reader-bookmark-row';
      const jump = document.createElement('button');
      jump.type = 'button'; jump.className = 'reader-drawer-item';
      const label = document.createElement('span'); label.textContent = mark.label;
      const pageNum = document.createElement('small'); pageNum.textContent = `P.${mark.page}`;
      jump.append(label, pageNum);
      jump.addEventListener('click', () => { if (active) void show(mark.page); });
      const remove = document.createElement('button');
      remove.type = 'button'; remove.className = 'reader-bookmark-del';
      remove.setAttribute('aria-label', `删除第 ${mark.page} 页书签`);
      remove.textContent = '×';
      remove.addEventListener('click', () => { void removeBookmark(mark.id); });
      item.append(jump, remove); list.append(item);
    }
    bookmarksContainer.append(list);
  }

  function schedulePersistReadingState() {
    if (!active || !source || total < 1) return;
    clearTimeout(persistTimer);
    const snapshotState = {
      page: anchor,
      layout: element<HTMLSelectElement>('reader-layout').value as ReadingLayout,
      zoom,
    };
    const bookId = source.bookId;
    const localKey = storageKey('state');
    persistTimer = window.setTimeout(() => {
      if (bookId) {
        void libraryClient.saveReadingState(bookId, snapshotState).catch(() => {});
      } else if (localKey) {
        try { localStorage.setItem(localKey, JSON.stringify(snapshotState)); } catch {}
      }
    }, 280);
  }

  async function toggleBookmark() {
    if (!active || !source || total < 1) return;
    const existing = bookmarks.find(item => item.page === anchor);
    if (existing) {
      await removeBookmark(existing.id);
      return;
    }
    const label = `第 ${anchor} 页`;
    if (source.bookId) {
      try {
        const created = await libraryClient.addBookmark(source.bookId, anchor, label);
        bookmarks = [...bookmarks, created].sort((a, b) => a.page - b.page);
        renderBookmarks();
      } catch {
        status.textContent = '保存书签失败，请检查本机服务连接。';
      }
      return;
    }
    const created: Bookmark = {
      id: `${Date.now()}-${anchor}`,
      bookId: source.file,
      page: anchor,
      label,
      createdAt: new Date().toISOString(),
    };
    bookmarks = [...bookmarks, created].sort((a, b) => a.page - b.page);
    try { localStorage.setItem(storageKey('bookmarks'), JSON.stringify(bookmarks)); } catch {}
    renderBookmarks();
  }

  async function removeBookmark(id: string) {
    if (!source) return;
    if (source.bookId) {
      try {
        await libraryClient.deleteBookmark(source.bookId, id);
      } catch {
        return;
      }
    }
    bookmarks = bookmarks.filter(item => item.id !== id);
    if (!source.bookId) {
      try { localStorage.setItem(storageKey('bookmarks'), JSON.stringify(bookmarks)); } catch {}
    }
    renderBookmarks();
  }

  async function runBookSearch(query: string) {
    const trimmed = query.trim();
    const request = ++searchGeneration;
    searchResults.replaceChildren();
    if (!trimmed) {
      searchStatus.textContent = '输入关键词搜索本书正文。';
      return;
    }
    searchStatus.textContent = '正在搜索…';
    try {
      let matches: Array<{ page: number; snippet: string }> = [];
      if (source?.bookId) {
        const result = await libraryClient.searchBook(source.bookId, trimmed);
        if (request !== searchGeneration || !active) return;
        matches = result.matches;
        if (!result.textAvailable && pages) matches = await pages.searchPages(trimmed);
      } else if (pages) {
        matches = await pages.searchPages(trimmed);
      }
      if (request !== searchGeneration || !active) return;
      searchStatus.textContent = matches.length ? `找到 ${matches.length} 处匹配` : '本书正文中未找到匹配内容。';
      for (const match of matches) {
        const button = document.createElement('button');
        button.type = 'button'; button.className = 'reader-search-hit';
        const header = document.createElement('strong'); header.textContent = `第 ${match.page} 页`;
        const snippet = document.createElement('span'); snippet.textContent = match.snippet;
        button.append(header, snippet);
        button.addEventListener('click', () => { if (active) void show(match.page); });
        searchResults.append(button);
      }
    } catch {
      if (request === searchGeneration && active) searchStatus.textContent = '搜索中断或失败，请重试。';
    }
  }

  function state(value: string, message: string) {
    panel.dataset.state = value; status.textContent = message;
    panel.setAttribute('aria-busy', String(['loading', 'turning', 'dragging', 'opening', 'closing'].includes(value)));
    const ready = value === 'ready';
    for (const id of ['reader-jump', 'reader-submit', 'reader-layout', 'reader-zoom']) element<HTMLInputElement>(id).disabled = !ready;
    element<HTMLButtonElement>('reader-prev').disabled = !ready || adjacentPage(anchor, total, layout, -1) === anchor;
    element<HTMLButtonElement>('reader-next').disabled = !ready || adjacentPage(anchor, total, layout, 1) === anchor;
    element('reader-retry').hidden = value !== 'error';
    if (!ready) { overlay3dStage.hidden = true; overlay3dView.clear(); }
    else sync3DOverlay();
    invalidate();
  }

  function travelFraction() {
    if (!travel) return 1;
    const t = Math.min(1, travel.elapsed / (travel.out ? 0.32 : 0.48));
    return t * t * (3 - 2 * t);
  }
  function closedFraction() {
    if (!travel) return 0;
    return travel.out ? travel.fromClosed + (1 - travel.fromClosed) * travelFraction() : 1 - travelFraction();
  }

  function bindingPose() {
    const width = PAGE_HEIGHT * aspect, folded = closedFraction(), fold = travel?.freezeFold ? 0 : folded * 1.5;
    for (const [index, leaf] of leaves.entries()) {
      const side = layout === 'spread' ? (index === 0 ? -1 : 1) : 0;
      leaf.root.position.set(side * width / 2 * Math.cos(fold), 0, side ? width / 2 * Math.sin(fold) : 0);
      leaf.root.rotation.y = side ? -side * fold : -fold * 0.35;
    }
    spine.visible = shown.length > 0 && (layout === 'spread' || !turning.visible);
    spine.position.set(layout === 'spread' ? 0 : -width / 2 - 0.04, 0, -0.12);
    spine.scale.set(0.13, PAGE_HEIGHT + 0.18, 0.26);
    book.position.y = -0.18 * folded;
    book.rotation.x = travel ? -0.035 * folded : 0;
    if (travel) renderer.domElement.style.opacity = String(travel.out ? travel.fromOpacity * (1 - travelFraction()) : 0.3 + 0.7 * travelFraction());
  }

  function frame() {
    if (!active) return;
    bindingPose(); camera.clearViewOffset();
    const width = PAGE_HEIGHT * aspect * (layout === 'spread' ? 2 : 1);
    const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    // Tight 1.03 framing maximizes reading area instead of leaving oversized dark margins.
    let distance = Math.max(PAGE_HEIGHT, width / camera.aspect) / (2 * tan) * 1.03 / zoom;
    if (travel) distance = travel.out ? travel.fromDistance * (1 + closedFraction() * 0.22)
      : distance * (1 + closedFraction() * 0.12) + PAGE_HEIGHT * aspect * closedFraction() * 0.8;
    const heightInView = distance * tan * 2, widthInView = heightInView * camera.aspect;
    const x = Number(element<HTMLInputElement>('reader-pan-x').value) / 100 * Math.max(0, (width - widthInView) / 2);
    const y = Number(element<HTMLInputElement>('reader-pan-y').value) / 100 * Math.max(0, (PAGE_HEIGHT - heightInView) / 2);
    camera.position.set(x, y, distance); camera.lookAt(x, y, 0); camera.updateProjectionMatrix(); invalidate();
    sync3DOverlay();
  }

  function paint(display = shown) {
    const width = PAGE_HEIGHT * aspect;
    if (bindingWidth !== width) {
      bindingWidth = width;
      for (const [index, leaf] of leaves.entries()) {
        leaf.board.scale.set(width + 0.2, PAGE_HEIGHT + 0.2, 0.055); leaf.block.scale.set(width, PAGE_HEIGHT, 0.2);
        const jacketHeight = Math.min(PAGE_HEIGHT - 0.3, (width - 0.3) / 0.75);
        leaf.jacket.scale.set(jacketHeight * 0.75, jacketHeight, 1);
        leaf.foil.geometry.setFromPoints([[-1,-1], [1,-1], [1,1], [-1,1]].map(([x,y]) => new THREE.Vector3(x * (width / 2 + 0.07), y * (PAGE_HEIGHT / 2 + 0.07), -0.204)));
        const cuts: THREE.Vector3[] = [];
        for (let layer = 0; layer < 8; layer++) {
          const z = -0.035 - layer * 0.023, x = (index === 0 ? -1 : 1) * width / 2;
          cuts.push(new THREE.Vector3(-width / 2, -PAGE_HEIGHT / 2, z), new THREE.Vector3(width / 2, -PAGE_HEIGHT / 2, z),
            new THREE.Vector3(x, -PAGE_HEIGHT / 2, z), new THREE.Vector3(x, PAGE_HEIGHT / 2, z));
        }
        leaf.cuts.geometry.setFromPoints(cuts); leaf.cuts.geometry.computeBoundingSphere(); leaf.foil.geometry.computeBoundingSphere();
      }
    }
    for (const [index, leaf] of leaves.entries()) {
      leaf.root.visible = index < display.length;
      leaf.root.position.set(layout === 'spread' ? (index === 0 ? -1 : 1) * width / 2 : 0, 0, 0);
      leaf.paper.scale.set(width, PAGE_HEIGHT, 1);
      const data = display[index]; leaf.ink.visible = !!data;
      leaf.ink.material.map = data?.texture ?? null; leaf.ink.material.needsUpdate = true;
      if (data) {
        const h = Math.min(PAGE_HEIGHT, width / data.aspect);
        leaf.ink.scale.set(h * data.aspect, h, 1);
      }
    }
    frame();
  }

  async function prefetch(owner: PdfPages, current: number, mode: Layout, width: number) {
    const next = adjacentPage(current, total, mode, 1);
    if (next === current) return;
    try {
      for (const number of spreadPages(next, total, mode)) {
        if (number !== null) await owner.get(number, width);
      }
    } catch { /* Neighbour prefetch is optional; a requested page reports its own error. */ }
  }

  function clearTurn() {
    motion = null; turning.visible = false;
    for (const surface of flipSurfaces) { surface.page = null; surface.mesh.material.map = null; }
  }

  function poseTurn() {
    if (!motion) return;
    const width = PAGE_HEIGHT * aspect, progress = motion.progress;
    const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const distance = Math.max(PAGE_HEIGHT, width * (layout === 'spread' ? 2 : 1) / camera.aspect) / (2 * tan) * 1.10 / zoom;
    // Keep the reader's framing fixed. Flatten only the sheet's depth into the available margin,
    // rather than pulling the camera (and both stationary pages) away during every turn.
    const depth = Math.min(0.18, Math.max(0.05, distance - PAGE_HEIGHT / (2 * tan) * 1.02) / (width * (layout === 'spread' ? 1.1 : 0.6)));
    const cosine = Math.cos(Math.PI * progress), sine = Math.sin(Math.PI * progress);
    for (const [index, surface] of flipSurfaces.entries()) {
      const height = index === 0 ? PAGE_HEIGHT : Math.min(PAGE_HEIGHT, width / (surface.page?.aspect ?? aspect));
      const contentWidth = index === 0 ? width : height * (surface.page?.aspect ?? aspect);
      const position = surface.mesh.geometry.attributes.position;
      for (let i = 0; i < position.count; i++) {
        const x = surface.base[i * 3] * contentWidth + (layout === 'spread' ? width / 2 : 0);
        const u = (x + (layout === 'single' ? width / 2 : 0)) / width;
        const bend = Math.sin(Math.PI * u) * Math.sin(Math.PI * progress) * width * 0.08;
        const z = bend + surface.offset;
        position.setXYZ(i, x * cosine - z * sine, surface.base[i * 3 + 1] * height, (x * sine + z * cosine) * depth);
      }
      position.needsUpdate = true; surface.mesh.geometry.computeVertexNormals();
      surface.mesh.geometry.computeBoundingSphere();
    }
    turning.rotation.y = 0;
    panel.dataset.turnProgress = String(progress);
    frame();
  }

  function commit(prepared: PreparedPages) {
    const { owner, next, target, mode, width, request } = prepared;
    if (!active || request !== generation || pages !== owner) return;
    clearTurn(); failedTarget = null; shown = next; layout = mode; anchor = target; rasterWidth = width;
    owner.pin(visiblePages()); paint();
    panel.dataset.page = String(anchor); panel.dataset.layout = layout;
    panel.dataset.pages = JSON.stringify(shown.map(page => page?.number ?? null));
    panel.dataset.pageAspects = JSON.stringify(shown.map(page => page?.aspect ?? null));
    panel.dataset.resolutions = JSON.stringify(shown.map(page => page ? [page.width, page.height] : null));
    const numbers = shown.map(page => page?.number).filter((number): number is number => number !== undefined);
    const rangeText = numbers.join('–');
    element('reader-page').textContent = `PDF ${rangeText} / ${total} 页`;
    miniPage.textContent = `${rangeText} / ${total}`;
    const pct = total > 0 ? Math.min(100, Math.max(0, (Math.max(...numbers, anchor) / total) * 100)) : 0;
    progressFill.style.width = `${pct.toFixed(1)}%`;
    element<HTMLInputElement>('reader-jump').value = String(anchor);
    element<HTMLInputElement>('reader-jump').removeAttribute('aria-invalid');
    updateBookmarkButton();
    schedulePersistReadingState();
    if (firstOpenPageCommitted) readingTracker.recordPageTurn();
    firstOpenPageCommitted = true;
    syncCleanStage();
    state('ready', viewMode === 'clean' ? '精读模式 · 可直接拖拽选中文字复制、高亮或写批注。' : readingHint());
    if (entranceWanted) {
      entranceWanted = false;
      travel = { elapsed: 0, out: false, fromDistance: camera.position.z, freezeFold: false, fromClosed: 1, fromOpacity: 0.3 };
      state('opening', '正在展开书页…'); frame();
    }
    void prefetch(owner, anchor, layout, width); resize();
  }

  function animate(prepared: PreparedPages, direction: number) {
    const { next } = prepared;
    const front = layout === 'spread' ? (direction > 0 ? shown[1] : next[1]) : (direction > 0 ? shown[0] : next[0]);
    const back = layout === 'spread' ? (direction > 0 ? next[0] : shown[0]) : (direction > 0 ? next[0] : shown[0]);
    flipSurfaces[1].page = front ?? null; flipSurfaces[2].page = back ?? null;
    for (const [index, surface] of flipSurfaces.entries()) {
      surface.mesh.visible = index === 0 || !!surface.page;
      surface.mesh.material.map = surface.page?.texture ?? null; surface.mesh.material.needsUpdate = true;
    }
    if (layout === 'spread') paint(direction > 0 ? [shown[0], next[1]] : [next[0], shown[1]]);
    else for (const leaf of leaves) leaf.root.visible = false;
    const from = direction > 0 ? 0 : 1;
    motion = { ...prepared, direction, elapsed: 0, progress: from, from, to: 1 - from, duration: 0.64, accept: true, held: false };
    panel.dataset.flipFront = String(front?.number ?? 'blank'); panel.dataset.flipBack = String(back?.number ?? 'blank');
    turning.visible = true; state('turning', '正在翻页…页码将在完成后更新。'); poseTurn();
  }

  function readingHint() {
    return zoom > 1 ? '拖动平移放大页面；也可用位置滑块。回到适合页面后可拖动翻页。'
      : `${layout === 'spread' ? '双页' : '单页'} · 向左拖动翻下一页，向右返回；可用按钮或方向键。`;
  }

  function finishCancel() {
    clearTurn(); pages?.pin(visiblePages()); paint();
    state('ready', `已取消翻页，仍在第 ${anchor} 页。`);
  }

  function settleTurn(accept: boolean) {
    if (!motion) return;
    motion.held = false; motion.accept = accept; motion.elapsed = 0; motion.from = motion.progress;
    motion.to = accept ? (motion.direction > 0 ? 1 : 0) : (motion.direction > 0 ? 0 : 1);
    motion.duration = 0.22 + Math.abs(motion.to - motion.from) * 0.35;
    state('turning', accept ? '正在完成翻页…' : '正在恢复原页…');
    if (reducedMotion.matches) { if (accept) commit(motion); else finishCancel(); }
    else invalidate();
  }

  function update(dt: number) {
    if (travel) {
      travel.elapsed += dt;
      if (travelFraction() === 1 || reducedMotion.matches) {
        const out = travel.out; travel = null; renderer.domElement.style.opacity = '1';
        if (out) close(); else { paint(); state('ready', readingHint()); resize(); }
      } else frame();
      return !!travel;
    }
    if (!motion || motion.held) return false;
    motion.elapsed = Math.min(motion.duration, motion.elapsed + dt);
    const t = motion.elapsed / motion.duration, eased = t * t * (3 - 2 * t);
    motion.progress = motion.from + (motion.to - motion.from) * eased;
    if (t === 1 || reducedMotion.matches) { if (motion.accept) commit(motion); else finishCancel(); }
    else poseTurn();
    return !!motion;
  }

  async function show(target: number, direction = 0, gesture?: Gesture) {
    if (!gesture && drag) cancelGesture(true);
    const owner = pages;
    if (!owner || !active) return;
    const request = ++generation, mode = desiredLayout(), width = requestedWidth(mode);
    owner.cancelPending(); owner.pin(visiblePages());
    state('loading', '正在渲染目标页面…');
    const next: (PageTexture | null)[] = [];
    try {
      for (const number of spreadPages(target, total, mode)) {
        const data = number === null ? null : await owner.get(number, width);
        if (!active || request !== generation || pages !== owner) return;
        next.push(data); owner.pin([...visiblePages(), ...next.filter((page): page is PageTexture => page !== null)]);
      }
      const prepared = { owner, next, target, mode, width, request };
      if (gesture && !gesture.released) {
        animate(prepared, direction);
        motion!.held = true; motion!.progress = direction > 0 ? gesture.progress : 1 - gesture.progress;
        if (reducedMotion.matches) { turning.visible = false; paint(); } else poseTurn();
        state('dragging', '松手完成翻页，向起点拖回可取消。');
      } else if (direction && shown.length === next.length && mode === layout && !reducedMotion.matches) animate(prepared, direction);
      else commit(prepared);
    } catch (error) {
      if (!active || request !== generation || pages !== owner) return;
      if (gesture && drag === gesture) { drag = null; gesture.released = true; releasePointer(gesture); }
      failedTarget = target; owner.pin(visiblePages()); state('error', pdfErrorMessage(error));
    }
  }

  let viewportSize = '';
  function measureTools() {
    if (!active) return;
    if (chromeHidden) {
      document.documentElement.style.setProperty('--reader-top', '4px');
      document.documentElement.style.setProperty('--reader-bottom', '4px');
      return;
    }
    for (const [selector, property] of [['.reader-header', '--reader-top'], ['.reader-footer', '--reader-bottom']]) {
      const height = `${Math.ceil(panel.querySelector(selector)!.getBoundingClientRect().height) + 2}px`;
      if (document.documentElement.style.getPropertyValue(property) !== height) document.documentElement.style.setProperty(property, height);
    }
  }
  function setChromeHidden(hidden: boolean) {
    chromeHidden = hidden;
    panel.dataset.chrome = hidden ? 'hidden' : 'shown';
    if (hidden) document.documentElement.dataset.readerChrome = 'hidden';
    else delete document.documentElement.dataset.readerChrome;
    chromeToggle.setAttribute('aria-pressed', String(hidden));
    chromeToggle.textContent = hidden ? '显示菜单' : '沉浸模式';
    miniBar.hidden = !hidden;
    edgePrev.hidden = !hidden;
    edgeNext.hidden = !hidden;
    if (active) {
      if (hidden) {
        document.documentElement.style.setProperty('--reader-top', '4px');
        document.documentElement.style.setProperty('--reader-bottom', '4px');
        renderer.domElement.focus({ preventScroll: true });
      } else {
        measureTools();
      }
      requestAnimationFrame(() => resize());
      status.textContent = hidden ? '已进入沉浸模式：左右边缘按钮、方向键、滚轮或空格均可翻页，按 H 恢复菜单。' : '已显示上下菜单栏。';
    }
  }
  function resize() {
    if (!active) return;
    measureTools();
    const size = `${renderer.domElement.clientWidth}:${renderer.domElement.clientHeight}`;
    if (viewportSize && size !== viewportSize && drag) cancelGesture(true);
    viewportSize = size;
    frame();
    if (pages && total && panel.dataset.state === 'ready' && (desiredLayout() !== layout || requestedWidth(layout) > rasterWidth)) void show(anchor);
    else if (viewMode === 'clean') syncCleanStage();
  }

  function requestClose() {
    if (!active) return;
    if (reducedMotion.matches || !shown.length || travel?.out) { close(); return; }
    if (drag) cancelGesture(true);
    const fromClosed = closedFraction(), fromOpacity = Number(renderer.domElement.style.opacity || 1);
    const freezeFold = !!motion;
    motion = null; pages?.cancelPending(); ++generation; entranceWanted = false;
    travel = { elapsed: 0, out: true, fromDistance: camera.position.z, freezeFold, fromClosed, fromOpacity };
    state('closing', '正在返回档案馆…'); invalidate();
  }

  function close() {
    if (!active) return;
    readingTracker.stop();
    firstOpenPageCommitted = false;
    clearTimeout(persistTimer);
    ++searchGeneration;
    setDrawerOpen(false);
    cleanView.clear();
    cleanStage.hidden = true;
    overlay3dView.clear();
    overlay3dStage.hidden = true;
    viewMode = '3d';
    panel.dataset.mode = '3d';
    modeToggle.setAttribute('aria-pressed', 'false');
    modeToggle.textContent = '精读选字';
    if (drag) cancelGesture(true);
    pointers.clear(); travel = null; entranceWanted = false;
    active = false; ++generation; clearTurn();
    clearTimeout(zoomCommitTimer);
    renderer.domElement.style.opacity = '1';
    pdfiumEngine?.dispose();
    pdfiumEngine = null;
    pdfiumReady = false;
    const owner = pages; pages = null;
    shown = []; for (const leaf of leaves) { leaf.root.visible = false; leaf.ink.material.map = null; }
    if (owner) {
      retirement = Promise.all([retirement, owner.dispose()]).then(() => {
        if (!active) syncStats(owner);
      });
      syncStats(owner);
    }
    panel.hidden = true; panel.dataset.state = 'closed'; panel.setAttribute('aria-busy', 'false');
    delete document.documentElement.dataset.reading;
    delete document.documentElement.dataset.pdfFilter;
    setChromeHidden(false);
    if (snapshot) {
      camera.position.copy(snapshot.position); controls.target.copy(snapshot.target);
      controls.enabled = snapshot.enabled; controls.update();
      renderer.domElement.setAttribute('aria-label', snapshot.canvasLabel);
      renderer.setPixelRatio(snapshot.pixelRatio);
      snapshot.focus?.focus({ preventScroll: true }); snapshot = null;
    }
    onClose(); invalidate();
  }

  function open(documentSource: ReadingDocument, trigger?: HTMLElement | null, artwork?: ReadingCover) {
    const focus = trigger ?? snapshot?.focus ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    close(); source = documentSource; cover = artwork ?? null; active = true; zoom = 1; total = 0; anchor = 1; aspect = 1; rasterWidth = 0;
    entranceWanted = !reducedMotion.matches; bindingWidth = 0; viewportSize = ''; failedTarget = null;
    clothMaterial.color.set(cover ? '#0e2631' : '#17353e');
    if (cover) clothMaterial.color.lerp(new THREE.Color(cover.color), 0.18);
    for (const leaf of leaves) {
      leaf.jacket.material.map = cover?.texture ?? null;
      leaf.jacket.material.color.set(cover ? '#ffffff' : '#17353e');
      leaf.jacket.material.needsUpdate = true;
    }
    const request = ++generation;
    snapshot = { position: camera.position.clone(), target: controls.target.clone(), enabled: controls.enabled,
      canvasLabel: renderer.domElement.getAttribute('aria-label') ?? '', pixelRatio: renderer.getPixelRatio(), focus };
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2)); controls.enabled = false;
    renderer.domElement.setAttribute('aria-label', '真实 PDF 的 3D 书页。左右拖动或方向键翻页；放大后拖动平移，Escape 关闭。');
    panel.hidden = false; document.documentElement.dataset.reading = 'true';
    const savedFilter = (() => { try { return localStorage.getItem('stellar-pdf:filter') || 'normal'; } catch { return 'normal'; } })();
    if (filterSelect) {
      filterSelect.value = ['normal', 'sepia', 'night'].includes(savedFilter) ? savedFilter : 'normal';
      document.documentElement.dataset.pdfFilter = filterSelect.value;
    }
    element('reader-title').textContent = source.title; element('reader-credit').textContent = source.attribution;
    element('reader-credit').title = source.attribution;
    element<HTMLAnchorElement>('reader-original').href = documentUrl(source.file);
    element<HTMLAnchorElement>('reader-source').href = source.sourceUrl;
    element('reader-source').hidden = !source.sourceUrl;
    element<HTMLAnchorElement>('reader-rights').href = documentUrl(source.licenseEvidence);
    element('reader-page').textContent = '页数读取中'; element('reader-resource').textContent = '尚未分配页面纹理';
    element<HTMLSelectElement>('reader-zoom').value = '1'; element<HTMLSelectElement>('reader-layout').value = 'auto';
    element<HTMLInputElement>('reader-pan-x').value = '0'; element<HTMLInputElement>('reader-pan-y').value = '100';
    element('reader-pan').hidden = true; layout = desiredLayout();
    bookmarks = []; annotations = []; outlineItems = []; setDrawerOpen(false); setDrawerTab('outline');
    setViewMode('3d');
    searchInput.value = ''; searchStatus.textContent = ''; searchResults.replaceChildren();
    renderOutline(); renderBookmarks(); renderAnnotations();
    panel.dataset.page = '1'; panel.dataset.total = '0'; panel.dataset.pages = '[]';
    for (const key of ['textureCount', 'textureBytes', 'activeRenders', 'pendingTasks', 'peakBytes', 'peakPages', 'rendered']) panel.dataset[key] = '0';
    state('loading', '正在加载真实 PDF…'); element('reader-close').focus(); measureTools(); frame();
    void (async () => {
      try {
        await retirement;
        if (!active || request !== generation) return;
        const owner = new PdfPages(documentUrl(documentSource.file), renderer.capabilities.maxTextureSize, () => {
          if (pages === owner) syncStats(owner);
        });
        pages = owner;
        const engine = new PdfiumTextEngine(documentUrl(documentSource.file));
        pdfiumEngine = engine;
        pdfiumReady = false;
        void engine.ready.then(ok => {
          if (ok && active && pdfiumEngine === engine) {
            pdfiumReady = true;
            panel.dataset.selectionEngine = 'pdfium';
            sync3DOverlay();
          }
        });
        const pdf = await owner.ready;
        const firstAspect = await owner.firstAspect();
        if (!active || request !== generation || pages !== owner) return;
        total = pdf.numPages; aspect = firstAspect;
        panel.dataset.total = String(total); element<HTMLInputElement>('reader-jump').max = String(total);
        let initialPage = documentSource.initialPage ? THREE.MathUtils.clamp(documentSource.initialPage, 1, total) : 1;
        if (documentSource.bookId) {
          const [savedState, savedBookmarks, savedAnnotations] = await Promise.all([
            libraryClient.readingState(documentSource.bookId).catch(() => null),
            libraryClient.bookmarks(documentSource.bookId).catch(() => []),
            libraryClient.annotations(documentSource.bookId).catch(() => []),
          ]);
          if (!active || request !== generation || pages !== owner) return;
          bookmarks = savedBookmarks;
          annotations = savedAnnotations;
          if (savedState) {
            if (!documentSource.initialPage) initialPage = THREE.MathUtils.clamp(savedState.page, 1, total);
            element<HTMLSelectElement>('reader-layout').value = savedState.layout;
            const zoomSelect = element<HTMLSelectElement>('reader-zoom');
            if ([...zoomSelect.options].some(option => Number(option.value) === savedState.zoom)) {
              zoomSelect.value = String(savedState.zoom);
              zoom = savedState.zoom;
              element('reader-pan').hidden = zoom === 1;
            }
          }
        } else {
          try {
            const rawState = localStorage.getItem(storageKey('state'));
            if (rawState) {
              const parsed = JSON.parse(rawState) as { page?: number; layout?: ReadingLayout };
              if (typeof parsed.page === 'number' && Number.isInteger(parsed.page)) {
                initialPage = THREE.MathUtils.clamp(parsed.page, 1, total);
              }
              if (parsed.layout === 'auto' || parsed.layout === 'single' || parsed.layout === 'spread') {
                element<HTMLSelectElement>('reader-layout').value = parsed.layout;
              }
            }
            const rawBookmarks = localStorage.getItem(storageKey('bookmarks'));
            if (rawBookmarks) bookmarks = JSON.parse(rawBookmarks) as Bookmark[];
            const rawAnnotations = localStorage.getItem(storageKey('annotations'));
            if (rawAnnotations) annotations = JSON.parse(rawAnnotations) as Annotation[];
          } catch {}
        }
        renderBookmarks();
        renderAnnotations();
        void owner.outline().then(items => {
          if (active && request === generation && pages === owner) {
            outlineItems = items;
            renderOutline();
          }
        }).catch(() => {});
        readingTracker.start(documentSource.bookId);
        await show(initialPage);
      } catch (error) {
        if (active && request === generation) {
          entranceWanted = false;
          const failed = pages; pages = null;
          if (failed) {
            retirement = Promise.all([retirement, failed.dispose()]); syncStats(failed);
          }
          state('error', pdfErrorMessage(error));
        }
      }
    })();
  }

  function turn(direction: number) {
    if (!active || panel.dataset.state !== 'ready') return;
    const target = adjacentPage(anchor, total, layout, direction);
    if (target !== anchor) void show(target, direction);
  }
  function releasePointer(gesture: Gesture) {
    pointers.delete(gesture.id);
    if (renderer.domElement.hasPointerCapture(gesture.id)) renderer.domElement.releasePointerCapture(gesture.id);
    renderer.domElement.style.cursor = 'grab';
  }

  function cancelGesture(immediate = false) {
    const gesture = drag;
    if (!gesture) return;
    drag = null; gesture.released = true; releasePointer(gesture);
    if (gesture.kind !== 'turn') return;
    if (motion?.held) { if (immediate) finishCancel(); else settleTurn(false); }
    else {
      ++generation; pages?.cancelPending(); pages?.pin(visiblePages());
      state('ready', `已取消翻页，仍在第 ${anchor} 页。`); paint();
    }
  }

  function pointerDown(event: PointerEvent) {
    if (!active || event.button !== 0) return;
    pointers.add(event.pointerId);
    if (event.pointerType === 'touch') touchPoints.set(event.pointerId, { x: event.clientX, y: event.clientY });
    if (pointers.size >= 2) {
      cancelGesture(true);
      if (touchPoints.size === 2) {
        const [a, b] = [...touchPoints.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (dist > 10) pinch = { startDist: dist, startZoom: zoom };
      }
      return;
    }
    if (panel.dataset.state !== 'ready') return;
    event.preventDefault();
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, kind: zoom > 1 ? 'pan' : 'pending',
      direction: 0, progress: 0, panX: Number(element<HTMLInputElement>('reader-pan-x').value), panY: Number(element<HTMLInputElement>('reader-pan-y').value), released: false };
    renderer.domElement.setPointerCapture(event.pointerId); renderer.domElement.style.cursor = 'grabbing';
  }

  function pointerMove(event: PointerEvent) {
    if (!active) return;
    if (event.pointerType === 'touch' && touchPoints.has(event.pointerId)) {
      touchPoints.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (pinch && touchPoints.size === 2) {
        const [a, b] = [...touchPoints.values()];
        const dist = Math.hypot(a.x - b.x, a.y - b.y);
        if (dist > 10) {
          event.preventDefault();
          applyZoom(pinch.startZoom * (dist / pinch.startDist), false);
        }
        return;
      }
    }
    if (!drag || drag.id !== event.pointerId) return;
    const gesture = drag, dx = event.clientX - gesture.x, dy = event.clientY - gesture.y;
    if (gesture.kind === 'pan') {
      element<HTMLInputElement>('reader-pan-x').value = String(THREE.MathUtils.clamp(gesture.panX - dx / renderer.domElement.clientWidth * 200 / (zoom - 1), -100, 100));
      element<HTMLInputElement>('reader-pan-y').value = String(THREE.MathUtils.clamp(gesture.panY + dy / renderer.domElement.clientHeight * 200 / (zoom - 1), -100, 100));
      frame(); return;
    }
    if (gesture.kind === 'pending') {
      if (Math.max(Math.abs(dx), Math.abs(dy)) < 8) return;
      if (Math.abs(dy) > Math.abs(dx) * 1.2) { cancelGesture(true); return; }
      gesture.direction = dx < 0 ? 1 : -1;
      const target = adjacentPage(anchor, total, layout, gesture.direction);
      if (target === anchor) { cancelGesture(true); return; }
      gesture.kind = 'turn';
      void show(target, gesture.direction, gesture);
    }
    gesture.progress = THREE.MathUtils.clamp(-dx * gesture.direction / (renderer.domElement.clientWidth * (layout === 'single' ? 0.65 : 0.5)), 0, 1);
    if (motion?.held) {
      motion.progress = gesture.direction > 0 ? gesture.progress : 1 - gesture.progress;
      if (!reducedMotion.matches) poseTurn();
    }
  }

  function pointerUp(event: PointerEvent) {
    pointers.delete(event.pointerId);
    touchPoints.delete(event.pointerId);
    if (pinch && touchPoints.size < 2) { pinch = null; applyZoom(zoom, true); }
    if (!drag || drag.id !== event.pointerId) return;
    const gesture = drag;
    if (gesture.kind === 'turn' && gesture.progress < 0.28) { cancelGesture(); return; }
    drag = null; gesture.released = true; releasePointer(gesture);
    if (motion?.held) settleTurn(true);
  }
  function pointerCancel(event: PointerEvent) {
    pointers.delete(event.pointerId);
    touchPoints.delete(event.pointerId);
    if (pinch && touchPoints.size < 2) { pinch = null; applyZoom(zoom, true); }
    if (drag?.id === event.pointerId) cancelGesture();
  }
  const blur = () => { pointers.clear(); touchPoints.clear(); pinch = null; cancelGesture(true); };
  const visibility = () => { if (document.hidden) blur(); };
  let lastWheelTurn = 0;
  function onWheel(event: WheelEvent) {
    if (!active) return;
    // Trackpad pinch-to-zoom (browsers dispatch wheel with ctrlKey=true) -> crisp PDF vector re-rasterization
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      const factor = Math.exp(-event.deltaY * 0.008);
      applyZoom(zoom * factor, false);
      return;
    }
    if (viewMode !== '3d' || panel.dataset.state !== 'ready') return;
    if (zoom > 1.01) {
      // When zoomed in, two-finger scroll pans smoothly across the magnified page
      event.preventDefault();
      const panX = element<HTMLInputElement>('reader-pan-x');
      const panY = element<HTMLInputElement>('reader-pan-y');
      panX.value = String(THREE.MathUtils.clamp(Number(panX.value) + event.deltaX / Math.max(1, renderer.domElement.clientWidth) * 140 / (zoom - 1), -100, 100));
      panY.value = String(THREE.MathUtils.clamp(Number(panY.value) - event.deltaY / Math.max(1, renderer.domElement.clientHeight) * 140 / (zoom - 1), -100, 100));
      frame();
      return;
    }
    if (Math.abs(event.deltaY) < 18 && Math.abs(event.deltaX) < 18) return;
    const now = performance.now();
    if (now - lastWheelTurn < 280) return;
    const delta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
    lastWheelTurn = now;
    event.preventDefault();
    turn(delta > 0 ? 1 : -1);
  }
  const inputEvents = { pointerdown: pointerDown, pointermove: pointerMove, pointerup: pointerUp, pointercancel: pointerCancel, lostpointercapture: pointerCancel };
  for (const [name, handler] of Object.entries(inputEvents)) renderer.domElement.addEventListener(name, handler as EventListener);
  // Capture pinch-to-zoom wheel across both 3D canvas, 3D overlay, and 2D clean stage
  renderer.domElement.addEventListener('wheel', onWheel, { passive: false });
  panel.addEventListener('wheel', onWheel, { passive: false });
  addEventListener('blur', blur); document.addEventListener('visibilitychange', visibility);
  document.addEventListener('fullscreenchange', syncFullscreenButtons);
  filterSelect?.addEventListener('change', () => {
    const mode = filterSelect.value;
    document.documentElement.dataset.pdfFilter = mode;
    try { localStorage.setItem('stellar-pdf:filter', mode); } catch {}
    status.textContent = mode === 'sepia' ? '已切换暖纸护眼滤镜。' : mode === 'night' ? '已切换暗夜柔光滤镜。' : '已恢复原色纸面。';
  });
  const toolObserver = new ResizeObserver(measureTools);
  toolObserver.observe(panel.querySelector('.reader-header')!); toolObserver.observe(panel.querySelector('.reader-footer')!);

  function keydown(event: KeyboardEvent) {
    if (!active) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (chromeHidden) { setChromeHidden(false); return; }
      requestClose();
      return;
    }
    const target = event.target;
    if (target instanceof HTMLElement && (target.matches('input,select,textarea') || target.isContentEditable)) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'ArrowLeft' || event.key === 'PageUp' || event.key === 'k' || event.key === 'K') {
      event.preventDefault(); turn(-1); return;
    }
    if (event.key === 'ArrowRight' || event.key === 'PageDown' || event.key === 'j' || event.key === 'J') {
      event.preventDefault(); turn(1); return;
    }
    if (event.code === 'Space' && !(target instanceof HTMLButtonElement || target instanceof HTMLAnchorElement)) {
      event.preventDefault(); turn(event.shiftKey ? -1 : 1); return;
    }
    if (event.key === 'Home') { event.preventDefault(); if (panel.dataset.state === 'ready' && total > 0) void show(1); return; }
    if (event.key === 'End') { event.preventDefault(); if (panel.dataset.state === 'ready' && total > 0) void show(total); return; }
    if (event.key === 'h' || event.key === 'H') { event.preventDefault(); setChromeHidden(!chromeHidden); return; }
    if (event.key === 'f' || event.key === 'F') { event.preventDefault(); void toggleFullscreen(); return; }
    if (event.key === 'b' || event.key === 'B') { event.preventDefault(); void toggleBookmark(); return; }
    if (event.key === 'm' || event.key === 'M') { event.preventDefault(); setViewMode(viewMode === '3d' ? 'clean' : '3d'); return; }
  }
  element('reader-close').addEventListener('click', requestClose);
  miniClose.addEventListener('click', requestClose);
  modeToggle.addEventListener('click', () => setViewMode(viewMode === '3d' ? 'clean' : '3d'));
  miniMode.addEventListener('click', () => setViewMode(viewMode === '3d' ? 'clean' : '3d'));
  chromeToggle.addEventListener('click', () => setChromeHidden(!chromeHidden));
  chromeRestore.addEventListener('click', () => setChromeHidden(false));
  fullscreenToggle.addEventListener('click', () => { void toggleFullscreen(); });
  miniFullscreen.addEventListener('click', () => { void toggleFullscreen(); });
  drawerToggle.addEventListener('click', () => setDrawerOpen(Boolean(drawer.hidden)));
  miniDrawer.addEventListener('click', () => setDrawerOpen(Boolean(drawer.hidden)));
  element('reader-drawer-close').addEventListener('click', () => setDrawerOpen(false));
  bookmarkButton.addEventListener('click', () => { void toggleBookmark(); });
  miniBookmark.addEventListener('click', () => { void toggleBookmark(); });
  edgePrev.addEventListener('click', () => turn(-1));
  edgeNext.addEventListener('click', () => turn(1));
  syncFullscreenButtons();
  for (const tabButton of drawer.querySelectorAll<HTMLButtonElement>('[data-reader-tab]')) {
    tabButton.addEventListener('click', () => setDrawerTab(tabButton.dataset.readerTab as 'outline' | 'bookmarks' | 'notes' | 'search'));
  }
  element('reader-search-form').addEventListener('submit', event => {
    event.preventDefault();
    void runBookSearch(searchInput.value);
  });
  element('reader-prev').addEventListener('click', () => turn(-1));
  element('reader-next').addEventListener('click', () => turn(1));
  element('reader-jump-form').addEventListener('submit', event => {
    event.preventDefault();
    if (!active || panel.dataset.state !== 'ready') return;
    const input = element<HTMLInputElement>('reader-jump'), value = input.value.trim(), number = Number(value);
    if (!/^\d+$/.test(value) || !Number.isSafeInteger(number) || number < 1 || number > total) {
      input.setAttribute('aria-invalid', 'true'); status.textContent = `请输入 1–${total} 之间的整数页码，当前页面未改变。`; return;
    }
    void show(number);
  });
  element('reader-layout').addEventListener('change', () => { if (active) void show(anchor); });
  element('reader-zoom').addEventListener('change', () => {
    element<HTMLInputElement>('reader-pan-x').value = '0'; element<HTMLInputElement>('reader-pan-y').value = '100';
    applyZoom(Number(element<HTMLSelectElement>('reader-zoom').value), true);
  });
  for (const id of ['reader-pan-x', 'reader-pan-y']) element(id).addEventListener('input', frame);
  element('reader-retry').addEventListener('click', () => {
    if (!active || panel.dataset.state !== 'error') return;
    if (pages && failedTarget !== null) void show(failedTarget);
    else if (source) open(source);
  });
  return { open, close, resize, keydown, update, scene, get active() { return active; },
    dispose() {
      close(); cleanView.dispose(); overlay3dView.dispose(); toolObserver.disconnect();
      for (const [name, handler] of Object.entries(inputEvents)) renderer.domElement.removeEventListener(name, handler as EventListener);
      renderer.domElement.removeEventListener('wheel', onWheel);
      panel.removeEventListener('wheel', onWheel);
      removeEventListener('blur', blur); document.removeEventListener('visibilitychange', visibility);
      geometry.dispose(); boxGeometry.dispose(); paperMaterial.dispose(); clothMaterial.dispose(); edgeMaterial.dispose(); foilMaterial.dispose(); cutMaterial.dispose();
      for (const leaf of leaves) { leaf.ink.material.dispose(); leaf.jacket.material.dispose(); leaf.foil.geometry.dispose(); leaf.cuts.geometry.dispose(); }
      for (const surface of flipSurfaces) { surface.mesh.geometry.dispose(); surface.mesh.material.dispose(); }
    } };
}
