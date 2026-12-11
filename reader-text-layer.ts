import { TextLayer, type PDFDocumentProxy } from 'pdfjs-dist';
import type { Annotation, AnnotationColor, HighlightRect } from './library-contract';
import type { PdfiumTextEngine } from './pdfium-text-engine';
import { openNoteDialog } from './note-dialog';
export type SelectionDraft = {
  page: number;
  rects: HighlightRect[];
  quote: string;
  anchorX: number;
  anchorY: number;
};

export type ProjectedPageRect = {
  pageNumber: number;
  left: number;
  top: number;
  width: number;
  height: number;
};

/** Merge fragmented same-line ClientRects (common in CJK/PDF.js) into clean line-level highlight boxes. */
function mergeLineRects(rawRects: HighlightRect[]): HighlightRect[] {
  if (rawRects.length <= 1) return rawRects;
  const sorted = [...rawRects].sort((a, b) => (Math.abs(a.y - b.y) > 0.008 ? a.y - b.y : a.x - b.x));
  const merged: HighlightRect[] = [];
  for (const r of sorted) {
    const prev = merged[merged.length - 1];
    if (prev) {
      const yOverlap = Math.min(prev.y + prev.h, r.y + r.h) - Math.max(prev.y, r.y);
      const minH = Math.min(prev.h, r.h);
      const sameLine = minH > 0 && yOverlap / minH > 0.5;
      const gapX = r.x - (prev.x + prev.w);
      if (sameLine && gapX <= 0.018 && gapX >= -prev.w) {
        const minX = Math.min(prev.x, r.x);
        const maxX = Math.max(prev.x + prev.w, r.x + r.w);
        const minY = Math.min(prev.y, r.y);
        const maxY = Math.max(prev.y + prev.h, r.y + r.h);
        prev.x = minX;
        prev.y = minY;
        prev.w = maxX - minX;
        prev.h = maxY - minY;
        continue;
      }
    }
    merged.push({ ...r });
  }
  return merged.slice(0, 120);
}

function createSelectionPopover(container: HTMLElement, onAction: (draft: SelectionDraft, action: 'copy' | 'note' | AnnotationColor) => void) {
  const popover = document.createElement('div');
  popover.className = 'clean-selection-bar';
  popover.hidden = true;
  popover.innerHTML = `
    <div class="clean-color-row" role="group" aria-label="高亮颜色">
      <button type="button" data-hl-color="gold" title="金色高亮"></button>
      <button type="button" data-hl-color="cyan" title="青色高亮"></button>
      <button type="button" data-hl-color="mint" title="薄荷高亮"></button>
      <button type="button" data-hl-color="rose" title="玫瑰高亮"></button>
    </div>
    <button type="button" data-hl-action="note">高亮并记笔记</button>
    <button type="button" data-hl-action="copy">复制</button>`;
  container.append(popover);

  let activeDraft: SelectionDraft | null = null;
  function hide() {
    popover.hidden = true;
    activeDraft = null;
  }
  function show(draft: SelectionDraft) {
    activeDraft = draft;
    popover.style.left = `${draft.anchorX}px`;
    popover.style.top = `${draft.anchorY}px`;
    popover.hidden = false;
  }

  popover.addEventListener('pointerdown', event => {
    event.stopPropagation();
  });
  popover.addEventListener('click', event => {
    const target = (event.target as Element | null)?.closest<HTMLButtonElement>('button');
    if (!target || !activeDraft) return;
    const draft = activeDraft;
    if (target.dataset.hlAction === 'copy') {
      void navigator.clipboard?.writeText(draft.quote).catch(() => {});
      window.getSelection()?.removeAllRanges();
      hide();
      onAction(draft, 'copy');
      return;
    }
    if (target.dataset.hlAction === 'note') {
      window.getSelection()?.removeAllRanges();
      hide();
      onAction(draft, 'note');
      return;
    }
    const color = target.dataset.hlColor as AnnotationColor | undefined;
    if (color) {
      window.getSelection()?.removeAllRanges();
      hide();
      onAction(draft, color);
    }
  });

  return { popover, show, hide };
}

function extractSelectionDraft(scope: HTMLElement, container: HTMLElement, pageAttr: string): SelectionDraft | null {
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return null;
  const quote = selection.toString().replace(/\s+/gu, ' ').trim();
  if (!quote) return null;
  const range = selection.getRangeAt(0);
  const common = range.commonAncestorContainer;
  const hostEl = (common instanceof Element ? common : common.parentElement)?.closest<HTMLElement>(`[${pageAttr}]`);
  if (!hostEl || !scope.contains(hostEl)) return null;
  const pageNumber = Number(hostEl.getAttribute(pageAttr));
  const pageRect = hostEl.getBoundingClientRect();
  if (!pageRect.width || !pageRect.height) return null;
  const rawRects: HighlightRect[] = [];
  for (const raw of Array.from(range.getClientRects())) {
    if (raw.width < 1.5 || raw.height < 1.5) continue;
    const x = Math.max(0, Math.min(1, (raw.left - pageRect.left) / pageRect.width));
    const y = Math.max(0, Math.min(1, (raw.top - pageRect.top) / pageRect.height));
    const right = Math.max(0, Math.min(1, (raw.right - pageRect.left) / pageRect.width));
    const bottom = Math.max(0, Math.min(1, (raw.bottom - pageRect.top) / pageRect.height));
    if (right - x > 0.001 && bottom - y > 0.001) {
      rawRects.push({ x, y, w: right - x, h: bottom - y });
    }
  }
  const rects = mergeLineRects(rawRects);
  if (!rects.length) return null;
  const rangeBox = range.getBoundingClientRect();
  const containerBox = container.getBoundingClientRect();
  const topCandidate = rangeBox.top - containerBox.top - 48;
  const anchorY = topCandidate >= 12 ? topCandidate : Math.min(containerBox.height - 52, rangeBox.bottom - containerBox.top + 8);
  return {
    page: pageNumber,
    rects,
    quote,
    anchorX: Math.max(12, Math.min(containerBox.width - 256, rangeBox.left - containerBox.left)),
    anchorY: Math.max(10, anchorY),
  };
}

function createHighlightActionPopover(container: HTMLElement, onEdit: (item: Annotation) => void, onDelete: (id: string) => void) {
  const bar = document.createElement('div');
  bar.className = 'clean-selection-bar';
  bar.hidden = true;
  bar.innerHTML = `
    <button type="button" data-ann-action="edit">编辑笔记</button>
    <button type="button" data-ann-action="copy">复制摘录</button>
    <button type="button" data-ann-action="delete">删除高亮</button>`;
  container.append(bar);
  let targetItem: Annotation | null = null;

  function hide() { bar.hidden = true; targetItem = null; }
  function show(item: Annotation, clientX: number, clientY: number) {
    targetItem = item;
    const box = container.getBoundingClientRect();
    bar.style.left = `${Math.max(12, Math.min(box.width - 230, clientX - box.left - 80))}px`;
    bar.style.top = `${Math.max(10, Math.min(box.height - 52, clientY - box.top - 48))}px`;
    bar.hidden = false;
  }

  bar.addEventListener('pointerdown', e => e.stopPropagation());
  bar.addEventListener('click', e => {
    const btn = (e.target as Element | null)?.closest<HTMLButtonElement>('button');
    if (!btn || !targetItem) return;
    const item = targetItem;
    hide();
    if (btn.dataset.annAction === 'copy') {
      void navigator.clipboard?.writeText(item.quote).catch(() => {});
    } else if (btn.dataset.annAction === 'edit') {
      onEdit(item);
    } else if (btn.dataset.annAction === 'delete') {
      onDelete(item.id);
    }
  });
  return { bar, show, hide };
}

function paintHighlights(layer: HTMLElement, pageNumber: number, annotations: Annotation[], onClickAnnotation?: (item: Annotation, event: MouseEvent) => void) {
  layer.replaceChildren();
  for (const item of annotations) {
    if (item.page !== pageNumber) continue;
    for (const rect of item.rects) {
      const mark = document.createElement('div');
      mark.className = `clean-highlight clean-highlight--${item.color}`;
      mark.dataset.annotationId = item.id;
      mark.style.left = `${rect.x * 100}%`;
      mark.style.top = `${rect.y * 100}%`;
      mark.style.width = `${rect.w * 100}%`;
      mark.style.height = `${rect.h * 100}%`;
      mark.title = item.note ? `${item.note}（点击编辑或删除）` : '点击编辑笔记或删除高亮';
      if (onClickAnnotation) {
        mark.addEventListener('pointerdown', e => e.stopPropagation());
        mark.addEventListener('click', e => {
          e.stopPropagation();
          onClickAnnotation(item, e);
        });
      }
      layer.append(mark);
    }
  }
}

/**
 * Clean 2D PDF study surface with official PDF.js v6 transparent TextLayer and persistent highlight overlays.
 */
export function createCleanPdfView(container: HTMLElement, { onCreateAnnotation, onUpdateAnnotation, onDeleteAnnotation, getSuggestedTags }: {
  onCreateAnnotation: (draft: SelectionDraft, color: AnnotationColor, note: string, tags: string[]) => Promise<void>;
  onUpdateAnnotation?: (id: string, note: string, tags?: string[]) => Promise<void>;
  onDeleteAnnotation?: (id: string) => Promise<void>;
  getSuggestedTags?: () => string[];
}) {
  const scroll = document.createElement('div');
  scroll.className = 'clean-pdf-scroll';
  const stage = document.createElement('div');
  stage.className = 'clean-pdf-stage';
  scroll.append(stage);
  container.append(scroll);

  const popover = createSelectionPopover(container, (draft, action) => {
    if (action === 'copy') return;
    if (action === 'note') {
      void openNoteDialog({
        title: '添加高亮与批注',
        quote: draft.quote,
        color: 'gold',
        suggestedTags: getSuggestedTags?.(),
        allowColorChange: true,
      }).then(res => {
        if (res?.action === 'save') void onCreateAnnotation(draft, res.color, res.note, res.tags);
      });
      return;
    }
    void onCreateAnnotation(draft, action, '', []);
  });
  const annPopover = createHighlightActionPopover(
    container,
    item => {
      void openNoteDialog({
        title: '编辑批注笔记',
        quote: item.quote,
        note: item.note ?? '',
        color: item.color,
        tags: item.tags ?? [],
        suggestedTags: getSuggestedTags?.(),
        allowColorChange: false,
        allowDelete: true,
      }).then(res => {
        if (res?.action === 'save') void onUpdateAnnotation?.(item.id, res.note, res.tags);
        else if (res?.action === 'delete') void onDeleteAnnotation?.(item.id);
      });
    },
    id => { void onDeleteAnnotation?.(id); },
  );

  let renderGeneration = 0;
  let currentAnnotations: Annotation[] = [];
  const pageWrappers = new Map<number, HTMLElement>();

  function setAnnotations(annotations: Annotation[]) {
    currentAnnotations = annotations;
    annPopover.hide();
    for (const [pageNumber, wrapper] of pageWrappers.entries()) {
      const layer = wrapper.querySelector<HTMLElement>('.clean-highlight-layer');
      if (layer) paintHighlights(layer, pageNumber, currentAnnotations, (item, e) => { popover.hide(); annPopover.show(item, e.clientX, e.clientY); });
    }
  }

  const handleMouseUp = () => {
    const draft = extractSelectionDraft(stage, container, 'data-clean-page');
    if (!draft) { popover.hide(); return; }
    popover.show(draft);
  };
  stage.addEventListener('mouseup', handleMouseUp);
  stage.addEventListener('touchend', handleMouseUp);

  async function render(pdf: PDFDocumentProxy, pageNumbers: number[], zoom: number) {
    const token = ++renderGeneration;
    popover.hide();
    stage.replaceChildren();
    pageWrappers.clear();

    const availW = Math.max(320, scroll.clientWidth - 20);
    const availH = Math.max(320, scroll.clientHeight - 16);
    const count = Math.max(1, pageNumbers.length);
    const perPageW = count > 1 ? (availW - 14) / 2 : availW;

    for (const pageNumber of pageNumbers) {
      const page = await pdf.getPage(pageNumber);
      if (token !== renderGeneration) { page.cleanup(); return; }
      const baseViewport = page.getViewport({ scale: 1 });
      const fitScale = Math.min(perPageW / baseViewport.width, availH / baseViewport.height);
      const cssScale = Math.max(0.5, fitScale * zoom);
      const viewport = page.getViewport({ scale: cssScale });
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const renderViewport = page.getViewport({ scale: cssScale * dpr });

      const wrapper = document.createElement('div');
      wrapper.className = 'clean-pdf-page';
      wrapper.dataset.cleanPage = String(pageNumber);
      wrapper.style.width = `${Math.floor(viewport.width)}px`;
      wrapper.style.height = `${Math.floor(viewport.height)}px`;
      wrapper.style.setProperty('--scale-factor', String(cssScale));
      wrapper.style.setProperty('--total-scale-factor', String(cssScale));

      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.floor(renderViewport.width));
      canvas.height = Math.max(1, Math.floor(renderViewport.height));
      canvas.style.width = '100%';
      canvas.style.height = '100%';

      const highlightLayer = document.createElement('div');
      highlightLayer.className = 'clean-highlight-layer';

      const textLayerDiv = document.createElement('div');
      textLayerDiv.className = 'clean-text-layer textLayer';

      wrapper.append(canvas, highlightLayer, textLayerDiv);
      stage.append(wrapper);
      pageWrappers.set(pageNumber, wrapper);
      paintHighlights(highlightLayer, pageNumber, currentAnnotations, (item, e) => { popover.hide(); annPopover.show(item, e.clientX, e.clientY); });

      try {
        await page.render({ canvas, viewport: renderViewport }).promise;
        if (token !== renderGeneration) return;
        const textContent = await page.getTextContent();
        if (token !== renderGeneration) return;
        const textLayer = new TextLayer({
          textContentSource: textContent,
          container: textLayerDiv,
          viewport,
        });
        await textLayer.render();
      } finally {
        page.cleanup();
      }
    }
  }

  function clear() {
    ++renderGeneration;
    popover.hide();
    annPopover.hide();
    stage.replaceChildren();
    pageWrappers.clear();
  }

  return {
    render,
    setAnnotations,
    clear,
    dispose() {
      clear();
      stage.removeEventListener('mouseup', handleMouseUp);
      stage.removeEventListener('touchend', handleMouseUp);
      popover.popover.remove();
      annPopover.bar.remove();
      scroll.remove();
    },
  };
}

/**
 * 3D Mode projected TextLayer overlay: aligns official PDF.js v6 TextLayer & highlights
 * directly onto stationary 3D book leaves while letting empty margins pass through to 3D drag-turn.
 */
export function create3DTextOverlay(container: HTMLElement, { onCreateAnnotation, onUpdateAnnotation, onDeleteAnnotation, getSuggestedTags, getPdfium, onForwardPointerDown, onScannedPage }: {
  onCreateAnnotation: (draft: SelectionDraft, color: AnnotationColor, note: string, tags: string[]) => Promise<void>;
  onUpdateAnnotation?: (id: string, note: string, tags?: string[]) => Promise<void>;
  onDeleteAnnotation?: (id: string) => Promise<void>;
  getSuggestedTags?: () => string[];
  getPdfium: () => PdfiumTextEngine | null;
  onForwardPointerDown?: (event: PointerEvent) => void;
  onScannedPage?: (pageNumber: number) => void;
}) {
  let activePdfiumDraft: SelectionDraft | null = null;
  let activeSelectionLayer: HTMLElement | null = null;
  let pdfiumDrag: {
    pointerId: number;
    pageNumber: number;
    wrapper: HTMLElement;
    selLayer: HTMLElement;
    anchorIndex: number;
    lastIndex: number;
  } | null = null;

  function clearPdfiumSelection() {
    if (activeSelectionLayer) activeSelectionLayer.replaceChildren();
    activeSelectionLayer = null;
    activePdfiumDraft = null;
    pdfiumDrag = null;
  }

  const popover = createSelectionPopover(container, (draft, action) => {
    clearPdfiumSelection();
    if (action === 'copy') return;
    if (action === 'note') {
      void openNoteDialog({
        title: '添加高亮与批注',
        quote: draft.quote,
        color: 'gold',
        suggestedTags: getSuggestedTags?.(),
        allowColorChange: true,
      }).then(res => {
        if (res?.action === 'save') void onCreateAnnotation(draft, res.color, res.note, res.tags);
      });
      return;
    }
    void onCreateAnnotation(draft, action, '', []);
  });
  const annPopover = createHighlightActionPopover(
    container,
    item => {
      void openNoteDialog({
        title: '编辑批注笔记',
        quote: item.quote,
        note: item.note ?? '',
        color: item.color,
        tags: item.tags ?? [],
        suggestedTags: getSuggestedTags?.(),
        allowColorChange: false,
        allowDelete: true,
      }).then(res => {
        if (res?.action === 'save') void onUpdateAnnotation?.(item.id, res.note, res.tags);
        else if (res?.action === 'delete') void onDeleteAnnotation?.(item.id);
      });
    },
    id => { void onDeleteAnnotation?.(id); },
  );

  let renderGeneration = 0;
  let lastSignature = '';
  let currentAnnotations: Annotation[] = [];
  const pageWrappers = new Map<number, HTMLElement>();

  function setAnnotations(annotations: Annotation[]) {
    currentAnnotations = annotations;
    annPopover.hide();
    for (const [pageNumber, wrapper] of pageWrappers.entries()) {
      const layer = wrapper.querySelector<HTMLElement>('.overlay-highlight-layer');
      if (layer) paintHighlights(layer, pageNumber, currentAnnotations, (item, e) => { popover.hide(); annPopover.show(item, e.clientX, e.clientY); });
    }
  }
  function paintPdfiumSelection(selLayer: HTMLElement, rects: HighlightRect[]) {
    selLayer.replaceChildren();
    for (const rect of rects) {
      const box = document.createElement('div');
      box.className = 'pdfium-selection-rect';
      box.style.left = `${rect.x * 100}%`;
      box.style.top = `${rect.y * 100}%`;
      box.style.width = `${rect.w * 100}%`;
      box.style.height = `${rect.h * 100}%`;
      selLayer.append(box);
    }
  }

  function buildDraftFromPdfium(pageNumber: number, wrapper: HTMLElement, quote: string, rects: HighlightRect[]): SelectionDraft {
    const pageBox = wrapper.getBoundingClientRect();
    const containerBox = container.getBoundingClientRect();
    let minX = 1, minY = 1, maxY = 0;
    for (const r of rects) {
      if (r.x < minX) minX = r.x;
      if (r.y < minY) minY = r.y;
      if (r.y + r.h > maxY) maxY = r.y + r.h;
    }
    const leftPx = pageBox.left + minX * pageBox.width - containerBox.left;
    const topPx = pageBox.top + minY * pageBox.height - containerBox.top - 48;
    const bottomPx = pageBox.top + maxY * pageBox.height - containerBox.top + 8;
    const anchorY = topPx >= 12 ? topPx : Math.min(containerBox.height - 52, bottomPx);
    return {
      page: pageNumber,
      rects,
      quote,
      anchorX: Math.max(12, Math.min(containerBox.width - 256, leftPx)),
      anchorY: Math.max(10, anchorY),
    };
  }

  const handleCopy = (event: ClipboardEvent) => {
    if (!activePdfiumDraft) return;
    event.preventDefault();
    event.clipboardData?.setData('text/plain', activePdfiumDraft.quote);
  };
  document.addEventListener('copy', handleCopy);

  const handleMouseUp = () => {
    if (pdfiumDrag) return;
    const draft = extractSelectionDraft(container, container, 'data-overlay-page');
    if (!draft) {
      if (!activePdfiumDraft) popover.hide();
      return;
    }
    popover.show(draft);
  };
  document.addEventListener('mouseup', handleMouseUp);
  document.addEventListener('touchend', handleMouseUp);

  function attachPdfiumHandlers(pageNumber: number, wrapper: HTMLElement, selLayer: HTMLElement, hitLayer: HTMLElement) {
    const toNorm = (event: PointerEvent | MouseEvent) => {
      const box = wrapper.getBoundingClientRect();
      return {
        nx: (event.clientX - box.left) / Math.max(1, box.width),
        ny: (event.clientY - box.top) / Math.max(1, box.height),
      };
    };

    hitLayer.addEventListener('pointermove', event => {
      const engine = getPdfium();
      if (!engine) return;
      const { nx, ny } = toNorm(event);
      if (pdfiumDrag && pdfiumDrag.pointerId === event.pointerId && pdfiumDrag.pageNumber === pageNumber) {
        const idx = engine.charIndexAt(pageNumber, nx, ny, 24);
        if (idx >= 0 && idx !== pdfiumDrag.lastIndex) {
          pdfiumDrag.lastIndex = idx;
          const sel = engine.getSelection(pageNumber, pdfiumDrag.anchorIndex, idx);
          if (sel) {
            paintPdfiumSelection(selLayer, sel.rects);
            activeSelectionLayer = selLayer;
            activePdfiumDraft = buildDraftFromPdfium(pageNumber, wrapper, sel.quote, sel.rects);
          }
        }
        return;
      }
      const hitIdx = engine.charIndexAt(pageNumber, nx, ny, 10);
      hitLayer.dataset.overText = hitIdx >= 0 ? 'true' : 'false';
    });

    hitLayer.addEventListener('pointerdown', event => {
      if (event.button !== 0) return;
      const engine = getPdfium();
      if (!engine) return;
      const { nx, ny } = toNorm(event);
      const idx = engine.charIndexAt(pageNumber, nx, ny, 10);
      if (idx < 0) {
        // Clicked empty margin: clear selection and forward gesture to 3D drag-turn!
        clearPdfiumSelection();
        popover.hide();
        onForwardPointerDown?.(event);
        return;
      }
      event.stopPropagation();
      event.preventDefault();
      clearPdfiumSelection();
      popover.hide();
      hitLayer.setPointerCapture(event.pointerId);
      pdfiumDrag = { pointerId: event.pointerId, pageNumber, wrapper, selLayer, anchorIndex: idx, lastIndex: idx };
      const sel = engine.getSelection(pageNumber, idx, idx);
      if (sel) {
        paintPdfiumSelection(selLayer, sel.rects);
        activeSelectionLayer = selLayer;
        activePdfiumDraft = buildDraftFromPdfium(pageNumber, wrapper, sel.quote, sel.rects);
      }
    });

    const finishDrag = (event: PointerEvent) => {
      if (!pdfiumDrag || pdfiumDrag.pointerId !== event.pointerId) return;
      if (hitLayer.hasPointerCapture(event.pointerId)) hitLayer.releasePointerCapture(event.pointerId);
      const moved = pdfiumDrag.anchorIndex !== pdfiumDrag.lastIndex;
      pdfiumDrag = null;
      if (moved && activePdfiumDraft) {
        popover.show(activePdfiumDraft);
      } else {
        clearPdfiumSelection();
        popover.hide();
      }
    };
    hitLayer.addEventListener('pointerup', finishDrag);
    hitLayer.addEventListener('pointercancel', finishDrag);

    hitLayer.addEventListener('dblclick', event => {
      const engine = getPdfium();
      if (!engine) return;
      const { nx, ny } = toNorm(event);
      const idx = engine.charIndexAt(pageNumber, nx, ny, 12);
      if (idx < 0) return;
      const range = engine.wordRangeAt(pageNumber, idx);
      if (!range) return;
      const sel = engine.getSelection(pageNumber, range[0], range[1]);
      if (!sel) return;
      clearPdfiumSelection();
      paintPdfiumSelection(selLayer, sel.rects);
      activeSelectionLayer = selLayer;
      activePdfiumDraft = buildDraftFromPdfium(pageNumber, wrapper, sel.quote, sel.rects);
      popover.show(activePdfiumDraft);
    });
  }

  async function sync(pdf: PDFDocumentProxy, projected: ProjectedPageRect[]) {
    const pdfium = getPdfium();
    const engineTag = pdfium ? 'pdfium' : 'pdfjs';
    const signature = `${engineTag}|` + projected
      .map(p => `${p.pageNumber}:${Math.round(p.left)},${Math.round(p.top)},${Math.round(p.width)}x${Math.round(p.height)}`)
      .join('|');
    if (signature === lastSignature) return;
    lastSignature = signature;

    const token = ++renderGeneration;
    clearPdfiumSelection();
    popover.hide();
    for (const wrapper of pageWrappers.values()) wrapper.remove();
    pageWrappers.clear();
    if (!projected.length) return;

    for (const rect of projected) {
      if (rect.width < 40 || rect.height < 40) continue;
      const wrapper = document.createElement('div');
      wrapper.className = 'overlay-pdf-page';
      wrapper.dataset.overlayPage = String(rect.pageNumber);
      wrapper.dataset.engine = engineTag;
      wrapper.style.left = `${rect.left}px`;
      wrapper.style.top = `${rect.top}px`;
      wrapper.style.width = `${rect.width}px`;
      wrapper.style.height = `${rect.height}px`;

      const highlightLayer = document.createElement('div');
      highlightLayer.className = 'overlay-highlight-layer';
      paintHighlights(highlightLayer, rect.pageNumber, currentAnnotations, (item, e) => { popover.hide(); annPopover.show(item, e.clientX, e.clientY); });

      if (pdfium) {
        if (pdfium.pageCharCount(rect.pageNumber) === 0) onScannedPage?.(rect.pageNumber);
        const selLayer = document.createElement('div');
        selLayer.className = 'pdfium-selection-layer';
        const hitLayer = document.createElement('div');
        hitLayer.className = 'pdfium-hit-layer';
        attachPdfiumHandlers(rect.pageNumber, wrapper, selLayer, hitLayer);
        wrapper.append(highlightLayer, selLayer, hitLayer);
        container.append(wrapper);
        pageWrappers.set(rect.pageNumber, wrapper);
        continue;
      }

      // Automatic fallback to PDF.js v6 TextLayer while PDFium WASM is loading or unavailable
      const page = await pdf.getPage(rect.pageNumber);
      if (token !== renderGeneration) { page.cleanup(); return; }
      const baseViewport = page.getViewport({ scale: 1 });
      const cssScale = Math.min(rect.width / baseViewport.width, rect.height / baseViewport.height);
      const viewport = page.getViewport({ scale: cssScale });
      wrapper.style.setProperty('--scale-factor', String(cssScale));
      wrapper.style.setProperty('--total-scale-factor', String(cssScale));

      const textLayerDiv = document.createElement('div');
      textLayerDiv.className = 'textLayer';
      textLayerDiv.addEventListener('pointerdown', event => {
        if ((event.target as Element | null)?.matches('span, br')) {
          event.stopPropagation();
        }
      });

      wrapper.append(highlightLayer, textLayerDiv);
      container.append(wrapper);
      pageWrappers.set(rect.pageNumber, wrapper);

      try {
        const textContent = await page.getTextContent();
        if (token !== renderGeneration) return;
        const textLayer = new TextLayer({
          textContentSource: textContent,
          container: textLayerDiv,
          viewport,
        });
        await textLayer.render();
      } finally {
        page.cleanup();
      }
    }
  }

  function clear() {
    ++renderGeneration;
    lastSignature = '';
    clearPdfiumSelection();
    popover.hide();
    annPopover.hide();
    for (const wrapper of pageWrappers.values()) wrapper.remove();
    pageWrappers.clear();
  }

  return {
    sync,
    setAnnotations,
    clear,
    dispose() {
      clear();
      document.removeEventListener('copy', handleCopy);
      document.removeEventListener('mouseup', handleMouseUp);
      document.removeEventListener('touchend', handleMouseUp);
      popover.popover.remove();
      annPopover.bar.remove();
    },
  };
}
