import * as THREE from 'three';
import { HtmlCanvasTexture, supportsHtmlInCanvas, type DrawableCanvasElement } from './html-in-canvas';
import { LibraryClient } from './library-client';
import type { Annotation, AnnotationColor, Bookmark, EpubBookContent, LibraryBook } from './library-contract';
import { openNoteDialog } from './note-dialog';
import { createReadingTracker } from './reading-tracker';

export type EpubTheme = 'night' | 'sepia' | 'paper';
export type EpubViewMode = '2d' | '3d';

type EpubSelectionDraft = {
  quote: string;
  anchorX: number;
  anchorY: number;
};

const COLORS: AnnotationColor[] = ['gold', 'cyan', 'mint', 'rose'];

/**
 * Reflowable EPUB reader with progressive Chrome 157+ HTML-in-Canvas 3D book mode.
 * Shares bookmarks, reading progress, highlight annotations, and Markdown export
 * with the local SQLite backend.
 */
export function createEpubReader({ renderer, camera, invalidate, onClose, onViewModeChange }: {
  renderer: THREE.WebGLRenderer;
  camera: THREE.PerspectiveCamera;
  invalidate: () => void;
  onClose: () => void;
  onViewModeChange?: (mode: EpubViewMode) => void;
}) {
  const client = new LibraryClient();
  const readingTracker = createReadingTracker(client);
  let firstChapterShown = false;
  function collectSuggestedTags(): string[] {
    const seen = new Set<string>();
    for (const ann of annotations) {
      for (const tag of ann.tags ?? []) seen.add(tag);
    }
    return [...seen];
  }
  const htmlInCanvasSupported = supportsHtmlInCanvas();
  const canvas = renderer.domElement as DrawableCanvasElement;
  const root = document.createElement('section');
  root.id = 'epub-reader';
  root.className = 'epub-reader';
  root.dataset.theme = 'night';
  root.dataset.mode = '2d';
  root.dataset.htmlInCanvas = String(htmlInCanvasSupported);
  root.hidden = true;
  root.innerHTML = `
    <header class="epub-header">
      <div class="epub-heading">
        <p class="eyebrow">READING ROOM / EPUB 流式精读</p>
        <h2 id="epub-title"></h2>
        <p id="epub-credit"></p>
      </div>
      <div class="epub-actions">
        <button id="epub-mode-toggle" type="button" aria-pressed="false" title="${htmlInCanvasSupported ? '在 3D 书页（HTML-in-Canvas）与 2D 精读间切换' : '当前浏览器不支持 Chrome 157+ HTML-in-Canvas，使用 2D 精读模式'}"${htmlInCanvasSupported ? '' : ' hidden'}>3D 书页</button>
        <button id="epub-search-toggle" type="button" aria-expanded="false" title="书内全文搜索（快捷键 /）">书内搜索</button>
        <button id="epub-toc-toggle" type="button" aria-expanded="false" title="章节目录（快捷键 T）">目录</button>
        <button id="epub-bookmark" type="button" aria-pressed="false" title="添加或移除当前章书签（快捷键 B）">☆ 书签</button>
        <button id="epub-notes-toggle" type="button" aria-expanded="false" title="笔记与书摘（快捷键 N）">笔记</button>
        <button id="epub-chrome-toggle" type="button" aria-pressed="false" title="沉浸阅读模式（快捷键 H）">沉浸</button>
        <label class="epub-control">字号
          <select id="epub-font-size">
            <option value="16">16px</option>
            <option value="18" selected>18px</option>
            <option value="21">21px</option>
            <option value="24">24px</option>
          </select>
        </label>
        <label class="epub-control">排版
          <select id="epub-typography" aria-label="字体与行距">
            <option value="sans:1.88" selected>无衬线 · 舒展</option>
            <option value="serif:1.95">衬线书体 · 精读</option>
            <option value="sans:1.6">无衬线 · 紧凑</option>
            <option value="serif:2.18">衬线书体 · 宽松</option>
          </select>
        </label>
        <label class="epub-control">主题
          <select id="epub-theme">
            <option value="night" selected>星夜</option>
            <option value="sepia">羊皮纸</option>
            <option value="paper">日间白</option>
          </select>
        </label>
        <button id="epub-close" type="button">关闭 ×</button>
      </div>
    </header>
    <div class="epub-progress-track" aria-hidden="true"><span id="epub-progress-fill"></span></div>
    <button id="epub-chrome-restore" class="epub-chrome-restore" type="button" hidden title="恢复菜单栏（快捷键 H）">显示菜单 (H)</button>
    <div class="epub-body">
      <aside id="epub-toc" class="epub-toc" hidden></aside>
      <aside id="epub-search-panel" class="epub-search-panel" aria-label="书内全文搜索" hidden>
        <form id="epub-search-form" class="epub-search-form">
          <input id="epub-search-input" type="search" placeholder="搜索本书全部章节关键词…" maxlength="160" />
          <button type="submit">搜索</button>
        </form>
        <p id="epub-search-status" class="epub-notes-empty" role="status" aria-live="polite"></p>
        <div id="epub-search-results" class="epub-search-results"></div>
      </aside>
      <article id="epub-content" class="epub-content" tabindex="0"></article>
      <aside id="epub-notes" class="epub-notes" aria-label="EPUB 笔记与书签" hidden></aside>
    </div>
    <div id="epub-selection-bar" class="epub-selection-bar" hidden>
      <span class="epub-color-row">
        ${COLORS.map(c => `<button type="button" data-epub-color="${c}" aria-label="使用 ${c} 高亮"></button>`).join('')}
      </span>
      <button type="button" data-epub-action="note">笔记</button>
      <button type="button" data-epub-action="copy">复制</button>
    </div>
    <footer class="epub-footer">
      <button id="epub-prev" type="button">← 上一章</button>
      <span id="epub-progress"></span>
      <button id="epub-next" type="button">下一章 →</button>
      <span id="epub-status" class="epub-status" role="status" aria-live="polite"></span>
      <a id="epub-original" target="_blank" rel="noopener">原始 EPUB ↗</a>
    </footer>`;
  document.querySelector('#app')!.append(root);

  const titleEl = root.querySelector<HTMLElement>('#epub-title')!;
  const creditEl = root.querySelector<HTMLElement>('#epub-credit')!;
  const modeToggle = root.querySelector<HTMLButtonElement>('#epub-mode-toggle')!;
  const searchToggle = root.querySelector<HTMLButtonElement>('#epub-search-toggle')!;
  const searchPanel = root.querySelector<HTMLElement>('#epub-search-panel')!;
  const searchForm = root.querySelector<HTMLFormElement>('#epub-search-form')!;
  const searchInput = root.querySelector<HTMLInputElement>('#epub-search-input')!;
  const searchStatus = root.querySelector<HTMLElement>('#epub-search-status')!;
  const searchResults = root.querySelector<HTMLElement>('#epub-search-results')!;
  const tocEl = root.querySelector<HTMLElement>('#epub-toc')!;
  const tocToggle = root.querySelector<HTMLButtonElement>('#epub-toc-toggle')!;
  const bookmarkBtn = root.querySelector<HTMLButtonElement>('#epub-bookmark')!;
  const notesEl = root.querySelector<HTMLElement>('#epub-notes')!;
  const notesToggle = root.querySelector<HTMLButtonElement>('#epub-notes-toggle')!;
  const chromeToggle = root.querySelector<HTMLButtonElement>('#epub-chrome-toggle')!;
  const chromeRestore = root.querySelector<HTMLButtonElement>('#epub-chrome-restore')!;
  const progressFill = root.querySelector<HTMLElement>('#epub-progress-fill')!;
  const bodyEl = root.querySelector<HTMLElement>('.epub-body')!;
  const contentEl = root.querySelector<HTMLElement>('#epub-content')!;
  const progressEl = root.querySelector<HTMLElement>('#epub-progress')!;
  const statusEl = root.querySelector<HTMLElement>('#epub-status')!;
  const prevBtn = root.querySelector<HTMLButtonElement>('#epub-prev')!;
  const nextBtn = root.querySelector<HTMLButtonElement>('#epub-next')!;
  const fontSelect = root.querySelector<HTMLSelectElement>('#epub-font-size')!;
  const typographySelect = root.querySelector<HTMLSelectElement>('#epub-typography')!;
  const themeSelect = root.querySelector<HTMLSelectElement>('#epub-theme')!;
  const originalLink = root.querySelector<HTMLAnchorElement>('#epub-original')!;
  const selectionBar = root.querySelector<HTMLElement>('#epub-selection-bar')!;

  let active = false;
  let chromeHidden = false;
  let viewMode: EpubViewMode = '2d';
  let currentBook: LibraryBook | null = null;
  let content: EpubBookContent | null = null;
  let chapterIndex = 1;
  let generation = 0;
  let returnFocus: HTMLElement | null = null;
  let bookmarks: Bookmark[] = [];
  let annotations: Annotation[] = [];
  let activeDraft: EpubSelectionDraft | null = null;

  // Dedicated 3D book scene for HTML-in-Canvas EPUB reading (same planar book aesthetic as PDF 3D).
  const PAGE_HEIGHT = 6;
  const PAGE_ASPECT = 0.78;
  const scene = new THREE.Scene();
  scene.background = new THREE.Color('#08131b');
  const bookGroup = new THREE.Group();
  scene.add(bookGroup);

  const pageWidth = PAGE_HEIGHT * PAGE_ASPECT;
  const planeGeo = new THREE.PlaneGeometry(1, 1);
  const boxGeo = new THREE.BoxGeometry(1, 1, 1);
  const boardMat = new THREE.MeshBasicMaterial({ color: '#17353e', toneMapped: false });
  const edgeMat = new THREE.MeshBasicMaterial({ color: '#d8d3c1', toneMapped: false });
  const pageMat = new THREE.MeshBasicMaterial({ color: '#ffffff', toneMapped: false, fog: false });

  const boardMesh = new THREE.Mesh(boxGeo, boardMat);
  boardMesh.scale.set(pageWidth + 0.28, PAGE_HEIGHT + 0.26, 0.06);
  boardMesh.position.set(0, 0, -0.22);
  const blockMesh = new THREE.Mesh(boxGeo, edgeMat);
  blockMesh.scale.set(pageWidth + 0.04, PAGE_HEIGHT + 0.04, 0.18);
  blockMesh.position.set(0, 0, -0.11);
  const spineMesh = new THREE.Mesh(boxGeo, boardMat);
  spineMesh.scale.set(0.14, PAGE_HEIGHT + 0.26, 0.28);
  spineMesh.position.set(-pageWidth / 2 - 0.12, 0, -0.11);
  const pageMesh = new THREE.Mesh(planeGeo, pageMat);
  pageMesh.scale.set(pageWidth, PAGE_HEIGHT, 1);
  pageMesh.position.set(0, 0, 0.002);
  bookGroup.add(boardMesh, blockMesh, spineMesh, pageMesh);

  let htmlSurface: HtmlCanvasTexture | null = null;
  let htmlTextureDirty = false;
  let cameraSnapshot: { position: THREE.Vector3; quaternion: THREE.Quaternion; fov: number } | null = null;

  const onCanvasPaint = () => {
    if (!active || viewMode !== '3d' || !htmlSurface) return;
    htmlTextureDirty = true;
    invalidate();
  };

  function sync3DPageTheme() {
    const theme = root.dataset.theme as EpubTheme | undefined;
    if (theme === 'sepia') {
      scene.background = new THREE.Color('#201911');
      boardMat.color.set('#3d2c1b');
    } else if (theme === 'paper') {
      scene.background = new THREE.Color('#13202a');
      boardMat.color.set('#223b4a');
    } else {
      scene.background = new THREE.Color('#08131b');
      boardMat.color.set('#17353e');
    }
    contentEl.dataset.theme = theme ?? 'night';
  }

  function frame3D() {
    if (!active || viewMode !== '3d') return;
    const tan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const distance = Math.max(PAGE_HEIGHT, pageWidth / camera.aspect) / (2 * tan) * 1.12;
    camera.position.set(0, 0, distance);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    if (htmlSurface) {
      htmlSurface.syncGeometry(canvas, pageMesh, camera);
    }
    invalidate();
  }

  function enter3DMode() {
    if (!htmlInCanvasSupported || viewMode === '3d') return;
    viewMode = '3d';
    root.dataset.mode = '3d';
    modeToggle.setAttribute('aria-pressed', 'true');
    modeToggle.textContent = '2D 精读';
    if (!cameraSnapshot) {
      cameraSnapshot = {
        position: camera.position.clone(),
        quaternion: camera.quaternion.clone(),
        fov: camera.fov,
      };
    }
    contentEl.classList.add('epub-content-3d');
    contentEl.dataset.theme = root.dataset.theme ?? 'night';
    canvas.append(contentEl);
    htmlSurface = new HtmlCanvasTexture(contentEl);
    pageMat.map = htmlSurface.texture;
    pageMat.needsUpdate = true;
    htmlTextureDirty = true;
    canvas.addEventListener('paint', onCanvasPaint);
    sync3DPageTheme();
    onViewModeChange?.('3d');
    frame3D();
    canvas.requestPaint?.();
  }

  function exit3DMode(notify = true) {
    if (viewMode !== '3d') return;
    viewMode = '2d';
    root.dataset.mode = '2d';
    modeToggle.setAttribute('aria-pressed', 'false');
    modeToggle.textContent = '3D 书页';
    canvas.removeEventListener('paint', onCanvasPaint);
    htmlSurface?.dispose(canvas);
    htmlSurface = null;
    htmlTextureDirty = false;
    pageMat.map = null;
    pageMat.needsUpdate = true;
    contentEl.classList.remove('epub-content-3d');
    contentEl.removeAttribute('drawable');
    delete contentEl.dataset.theme;
    bodyEl.insertBefore(contentEl, notesEl);
    if (cameraSnapshot) {
      camera.position.copy(cameraSnapshot.position);
      camera.quaternion.copy(cameraSnapshot.quaternion);
      camera.fov = cameraSnapshot.fov;
      camera.updateProjectionMatrix();
      cameraSnapshot = null;
    }
    if (notify) onViewModeChange?.('2d');
  }

  function setViewMode(next: EpubViewMode) {
    if (next === '3d' && htmlInCanvasSupported) enter3DMode();
    else exit3DMode(true);
  }

  function update3D(): boolean {
    if (!active || viewMode !== '3d' || !htmlSurface) return false;
    if (htmlTextureDirty) {
      htmlSurface.upload(renderer);
      htmlTextureDirty = false;
    }
    htmlSurface.syncGeometry(canvas, pageMesh, camera);
    return false;
  }

  function resize() {
    if (active && viewMode === '3d') {
      frame3D();
      htmlTextureDirty = true;
      canvas.requestPaint?.();
    }
  }
  function setStatus(message: string) {
    statusEl.textContent = message;
  }

  function hideSelectionBar() {
    activeDraft = null;
    selectionBar.hidden = true;
  }

  function applyTypography(value: string) {
    const [family, lineH] = value.split(':');
    contentEl.dataset.font = family === 'serif' ? 'serif' : 'sans';
    contentEl.style.lineHeight = lineH || '1.88';
  }

  function applyPreferences() {
    const size = localStorage.getItem('stellar-epub:font') || '18';
    const theme = (localStorage.getItem('stellar-epub:theme') as EpubTheme | null) || 'night';
    const typo = localStorage.getItem('stellar-epub:typo') || 'sans:1.88';
    fontSelect.value = size;
    themeSelect.value = theme;
    typographySelect.value = [...typographySelect.options].some(o => o.value === typo) ? typo : 'sans:1.88';
    root.dataset.theme = theme;
    contentEl.style.fontSize = `${size}px`;
    applyTypography(typographySelect.value);
  }

  function setChromeHidden(hidden: boolean) {
    chromeHidden = hidden;
    root.dataset.chrome = hidden ? 'hidden' : 'shown';
    chromeToggle.setAttribute('aria-pressed', String(hidden));
    chromeRestore.hidden = !hidden;
    setStatus(hidden ? '已进入沉浸模式，按 H 恢复菜单栏。' : '');
  }

  function updateProgressBar() {
    if (!content || content.chapters.length === 0) return;
    const maxScroll = Math.max(0, contentEl.scrollHeight - contentEl.clientHeight);
    const inChapter = maxScroll > 4 ? contentEl.scrollTop / maxScroll : 1;
    const pct = ((chapterIndex - 1 + inChapter) / content.chapters.length) * 100;
    progressFill.style.width = `${Math.max(2, Math.min(100, pct)).toFixed(1)}%`;
  }

  function stripHtml(html: string): string {
    return html.replace(/<[^>]+>/gu, ' ').replace(/\s+/gu, ' ').trim();
  }

  function runInBookSearch(queryStr: string) {
    const q = queryStr.trim();
    searchResults.replaceChildren();
    if (!content || !q) {
      searchStatus.textContent = '输入关键词，即时检索全书所有章节。';
      return;
    }
    const needle = q.toLocaleLowerCase();
    const hits: Array<{ chapter: number; title: string; snippet: string }> = [];
    for (const ch of content.chapters) {
      const plain = stripHtml(ch.html);
      const lower = plain.toLocaleLowerCase();
      let from = 0;
      let perChapter = 0;
      while (perChapter < 4) {
        const idx = lower.indexOf(needle, from);
        if (idx === -1) break;
        const start = Math.max(0, idx - 26);
        const end = Math.min(plain.length, idx + q.length + 48);
        hits.push({
          chapter: ch.index,
          title: ch.title,
          snippet: `${start > 0 ? '…' : ''}${plain.slice(start, end)}${end < plain.length ? '…' : ''}`,
        });
        from = idx + needle.length;
        perChapter += 1;
        if (hits.length >= 60) break;
      }
      if (hits.length >= 60) break;
    }
    searchStatus.textContent = hits.length ? `在全书中找到 ${hits.length} 处匹配` : '未在本书章节中找到匹配文字。';
    for (const hit of hits) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'reader-search-hit';
      const head = document.createElement('strong');
      head.textContent = `第 ${hit.chapter} 章 · ${hit.title}`;
      const body = document.createElement('span');
      body.textContent = hit.snippet;
      btn.append(head, body);
      btn.addEventListener('click', () => {
        showChapter(hit.chapter, q);
      });
      searchResults.append(btn);
    }
  }

  function syncBookmarkButton() {
    const has = bookmarks.some(b => b.page === chapterIndex);
    bookmarkBtn.setAttribute('aria-pressed', String(has));
    bookmarkBtn.textContent = has ? '★ 已书签' : '☆ 书签';
  }

  function renderToc() {
    tocEl.replaceChildren();
    if (!content) return;
    const list = document.createElement('ul');
    list.className = 'epub-toc-list';
    for (const chapter of content.chapters) {
      const item = document.createElement('li');
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.textContent = `${chapter.index}. ${chapter.title}`;
      btn.setAttribute('aria-current', String(chapter.index === chapterIndex));
      btn.addEventListener('click', () => showChapter(chapter.index));
      item.append(btn);
      list.append(item);
    }
    tocEl.append(list);
  }

  /** Wrap matching quote text in <mark class="epub-mark"> inside current chapter DOM. */
  function highlightChapterMarks() {
    // Strip existing marks first by re-rendering only when called right after innerHTML set, or unwrap cleanly.
    const existingMarks = contentEl.querySelectorAll('mark.epub-mark');
    for (const mark of existingMarks) {
      const parent = mark.parentNode;
      if (!parent) continue;
      while (mark.firstChild) parent.insertBefore(mark.firstChild, mark);
      parent.removeChild(mark);
      parent.normalize();
    }

    const chapterNotes = annotations.filter(a => a.page === chapterIndex && a.quote.trim().length > 0);
    if (chapterNotes.length === 0) return;

    for (const ann of chapterNotes) {
      const needle = ann.quote.trim();
      const walker = document.createTreeWalker(contentEl, NodeFilter.SHOW_TEXT);
      let node: Node | null;
      let matched = false;
      while (!matched && (node = walker.nextNode())) {
        const textNode = node as Text;
        if (!textNode.nodeValue || textNode.parentElement?.closest('mark.epub-mark')) continue;
        const idx = textNode.nodeValue.indexOf(needle);
        if (idx === -1) continue;
        const range = document.createRange();
        range.setStart(textNode, idx);
        range.setEnd(textNode, idx + needle.length);
        const mark = document.createElement('mark');
        mark.className = 'epub-mark';
        mark.dataset.color = ann.color;
        mark.dataset.annotationId = ann.id;
        mark.title = ann.note ? `批注：${ann.note}（点击编辑）` : '点击编辑批注或删除高亮';
        try {
          range.surroundContents(mark);
          matched = true;
        } catch {
          // Cross-element selection falls back to note panel visibility without mutating DOM tree.
        }
      }
    }
  }

  function downloadMarkdown(filename: string, md: string) {
    const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  async function exportNotesMarkdown() {
    if (!currentBook) return;
    const safeName = `${currentBook.title.replace(/[\\/:*?"<>|]+/gu, '_')}-notes.md`;
    try {
      const md = await client.exportNotesMarkdown(currentBook.id);
      downloadMarkdown(safeName, md);
      setStatus('已导出阅读笔记（Markdown）。');
    } catch {
      const lines: string[] = [`# ${currentBook.title}`, ''];
      if (currentBook.author) lines.push(`> 作者：${currentBook.author}`, '');
      if (bookmarks.length) {
        lines.push('## 书签', '');
        for (const b of bookmarks) lines.push(`- 第 ${b.page} 章：${b.label}`);
        lines.push('');
      }
      if (annotations.length) {
        lines.push('## 划线与笔记', '');
        for (const ann of annotations) {
          lines.push(`### 第 ${ann.page} 章 · [${ann.color}]`, '', `> ${ann.quote}`);
          if (ann.note) lines.push('', ann.note);
          lines.push('');
        }
      }
      downloadMarkdown(safeName, lines.join('\n'));
      setStatus('已导出阅读笔记（Markdown）。');
    }
  }

  function renderNotesPanel() {
    notesEl.replaceChildren();
    const header = document.createElement('div');
    header.className = 'epub-notes-head';
    header.innerHTML = `<strong>笔记与书签</strong><span>${annotations.length} 条划线 · ${bookmarks.length} 书签</span>`;
    notesEl.append(header);

    if (annotations.length > 0 || bookmarks.length > 0) {
      const exportBtn = document.createElement('button');
      exportBtn.type = 'button';
      exportBtn.className = 'epub-export-btn';
      exportBtn.textContent = '导出书签与笔记 (Markdown ↓)';
      exportBtn.addEventListener('click', () => { void exportNotesMarkdown(); });
      notesEl.append(exportBtn);
    }

    if (bookmarks.length > 0) {
      const bmTitle = document.createElement('p');
      bmTitle.className = 'epub-notes-sub';
      bmTitle.textContent = '章节书签';
      notesEl.append(bmTitle);
      const bmList = document.createElement('div');
      bmList.className = 'epub-notes-list';
      for (const bm of bookmarks) {
        const row = document.createElement('div');
        row.className = 'epub-bm-row';
        const jump = document.createElement('button');
        jump.type = 'button';
        jump.textContent = `第 ${bm.page} 章 · ${bm.label}`;
        jump.addEventListener('click', () => showChapter(bm.page));
        const del = document.createElement('button');
        del.type = 'button';
        del.textContent = '×';
        del.setAttribute('aria-label', '删除书签');
        del.addEventListener('click', () => { void removeBookmark(bm.id); });
        row.append(jump, del);
        bmList.append(row);
      }
      notesEl.append(bmList);
    }

    const annTitle = document.createElement('p');
    annTitle.className = 'epub-notes-sub';
    annTitle.textContent = '划线与批注';
    notesEl.append(annTitle);

    if (annotations.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'epub-notes-empty';
      empty.textContent = '在正文中拖选文字即可四色高亮、复制或记录批注。';
      notesEl.append(empty);
      return;
    }

    const list = document.createElement('div');
    list.className = 'epub-notes-list';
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
      jump.type = 'button';
      jump.textContent = `第 ${item.page} 章`;
      jump.addEventListener('click', () => showChapter(item.page));
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.textContent = '编辑';
      editBtn.addEventListener('click', () => {
        void openNoteDialog({
          title: `编辑第 ${item.page} 章批注`,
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
      const delBtn = document.createElement('button');
      delBtn.type = 'button';
      delBtn.textContent = '删除';
      delBtn.addEventListener('click', () => { void removeAnnotation(item.id); });
      actions.append(jump, editBtn, delBtn);
      card.append(actions);
      list.append(card);
    }
    notesEl.append(list);
  }

  async function toggleBookmark() {
    if (!currentBook || !content) return;
    const existing = bookmarks.find(b => b.page === chapterIndex);
    if (existing) {
      await removeBookmark(existing.id);
      return;
    }
    const chapter = content.chapters[chapterIndex - 1];
    try {
      const created = await client.addBookmark(currentBook.id, chapterIndex, chapter?.title || `第 ${chapterIndex} 章`);
      bookmarks = [...bookmarks, created].sort((a, b) => a.page - b.page);
      syncBookmarkButton();
      renderNotesPanel();
      setStatus(`已添加第 ${chapterIndex} 章书签。`);
    } catch {
      setStatus('添加书签失败，请检查本机服务连接。');
    }
  }

  async function removeBookmark(id: string) {
    if (!currentBook) return;
    try {
      await client.deleteBookmark(currentBook.id, id);
      bookmarks = bookmarks.filter(b => b.id !== id);
      syncBookmarkButton();
      renderNotesPanel();
      setStatus('已移除书签。');
    } catch {
      setStatus('移除书签失败。');
    }
  }

  async function createHighlight(quote: string, color: AnnotationColor, note = '', tags: string[] = []) {
    if (!currentBook) return;
    try {
      const created = await client.addAnnotation(currentBook.id, {
        page: chapterIndex,
        rects: [{ x: 0, y: 0, w: 1, h: 0.04 }],
        quote,
        note,
        color,
        tags,
      });
      annotations = [...annotations, created].sort((a, b) => a.page - b.page);
      highlightChapterMarks();
      renderNotesPanel();
      setStatus(note ? '已保存划线与批注。' : '已添加高亮划线。');
    } catch {
      setStatus('保存高亮失败，请检查本机服务连接。');
    }
  }

  async function updateAnnotationNote(id: string, note: string, tags?: string[]) {
    if (!currentBook) return;
    try {
      const updated = await client.updateAnnotation(currentBook.id, id, {
        note,
        ...(tags !== undefined ? { tags } : {}),
      });
      annotations = annotations.map(item => (item.id === id ? updated : item));
      highlightChapterMarks();
      renderNotesPanel();
      setStatus('已更新批注笔记。');
    } catch {
      setStatus('更新批注失败。');
    }
  }

  async function removeAnnotation(id: string) {
    if (!currentBook) return;
    try {
      await client.deleteAnnotation(currentBook.id, id);
      annotations = annotations.filter(item => item.id !== id);
      highlightChapterMarks();
      renderNotesPanel();
      setStatus('已删除划线批注。');
    } catch {
      setStatus('删除批注失败。');
    }
  }

  function showChapter(index: number, focusTerm?: string) {
    if (!content || !currentBook) return;
    hideSelectionBar();
    const clamped = Math.max(1, Math.min(content.chapters.length, index));
    chapterIndex = clamped;
    const chapter = content.chapters[clamped - 1];
    const mediaPrefix = `/api/books/${encodeURIComponent(currentBook.id)}/media/`;
    const mediaSuffix = `?version=${encodeURIComponent(currentBook.versionId)}`;
    const hydratedHtml = chapter.html.replace(
      /\bdata-epub-asset="(img-\d{4}\.(?:png|jpg|gif|webp))"/gu,
      (_, assetName: string) => `src="${mediaPrefix}${assetName}${mediaSuffix}"`,
    );
    const startsWithSameHeading = new RegExp(`^\\s*<h1[^>]*>\\s*${chapter.title.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}\\s*</h1>`, 'iu').test(hydratedHtml);
    contentEl.innerHTML = hydratedHtml;
    if (!startsWithSameHeading) {
      const head = document.createElement('header');
      head.className = 'epub-chapter-head';
      const h1 = document.createElement('h1');
      h1.textContent = chapter.title;
      head.append(h1);
      contentEl.prepend(head);
    }
    contentEl.scrollTop = 0;
    const plainChars = stripHtml(chapter.html).length;
    const estMinutes = Math.max(1, Math.round(plainChars / 420));
    progressEl.textContent = `第 ${clamped} / ${content.chapters.length} 章 · ${chapter.title} · 约 ${estMinutes} 分钟`;
    prevBtn.disabled = clamped <= 1;
    nextBtn.disabled = clamped >= content.chapters.length;
    syncBookmarkButton();
    renderToc();
    highlightChapterMarks();
    if (focusTerm) {
      const needle = focusTerm.toLocaleLowerCase();
      const blocks = contentEl.querySelectorAll<HTMLElement>('p, h1, h2, h3, li, blockquote, td');
      for (const el of blocks) {
        if ((el.textContent ?? '').toLocaleLowerCase().includes(needle)) {
          el.scrollIntoView({ behavior: 'smooth', block: 'center' });
          el.classList.add('epub-search-flash');
          setTimeout(() => el.classList.remove('epub-search-flash'), 1800);
          break;
        }
      }
    }
    updateProgressBar();
    if (viewMode === '3d') { htmlTextureDirty = true; canvas.requestPaint?.(); invalidate(); }
    if (firstChapterShown) readingTracker.recordPageTurn();
    firstChapterShown = true;
    void client.saveReadingState(currentBook.id, { page: clamped, layout: 'single', zoom: 1 }).catch(() => {});
  }

  function inspectSelection() {
    if (!active || !currentBook) return;
    const sel = window.getSelection();
    if (!sel || sel.isCollapsed || sel.rangeCount === 0) {
      hideSelectionBar();
      return;
    }
    const range = sel.getRangeAt(0);
    if (!contentEl.contains(range.commonAncestorContainer)) {
      hideSelectionBar();
      return;
    }
    const quote = sel.toString().replace(/\s+/gu, ' ').trim();
    if (!quote) {
      hideSelectionBar();
      return;
    }
    const rect = range.getBoundingClientRect();
    const rootRect = root.getBoundingClientRect();
    const anchorX = Math.max(12, Math.min(rootRect.width - 260, rect.left - rootRect.left + rect.width / 2 - 110));
    const anchorY = Math.max(64, rect.top - rootRect.top - 48);
    activeDraft = { quote, anchorX, anchorY };
    selectionBar.style.left = `${anchorX}px`;
    selectionBar.style.top = `${anchorY}px`;
    selectionBar.hidden = false;
  }

  async function open(book: LibraryBook, trigger?: HTMLElement | null, initialChapter?: number) {
    const token = ++generation;
    returnFocus = trigger ?? (document.activeElement instanceof HTMLElement ? document.activeElement : null);
    currentBook = book;
    bookmarks = [];
    annotations = [];
    active = true;
    hideSelectionBar();
    applyPreferences();
    root.hidden = false;
    document.documentElement.dataset.reading = 'true';
    titleEl.textContent = book.title;
    creditEl.textContent = [book.author || '作者未填写', book.collection, `${book.pageCount} 章`].filter(Boolean).join(' · ');
    originalLink.href = book.fileUrl;
    tocEl.hidden = true;
    searchPanel.hidden = true;
    notesEl.hidden = true;
    tocToggle.setAttribute('aria-expanded', 'false');
    searchToggle.setAttribute('aria-expanded', 'false');
    notesToggle.setAttribute('aria-expanded', 'false');
    searchInput.value = '';
    searchStatus.textContent = '';
    searchResults.replaceChildren();
    setChromeHidden(false);
    setStatus('');
    contentEl.innerHTML = '<p class="epub-loading">正在加载 EPUB 章节内容…</p>';
    progressEl.textContent = '加载中…';
    prevBtn.disabled = nextBtn.disabled = true;

    try {
      const [loaded, savedState, savedBookmarks, savedAnnotations] = await Promise.all([
        client.epubContent(book.id, book.versionId),
        client.readingState(book.id).catch(() => null),
        client.bookmarks(book.id).catch(() => []),
        client.annotations(book.id).catch(() => []),
      ]);
      if (!active || token !== generation) return;
      content = loaded;
      bookmarks = savedBookmarks;
      annotations = savedAnnotations;
      const start = initialChapter ?? savedState?.page ?? 1;
      firstChapterShown = false;
      readingTracker.start(book.id);
      showChapter(start);
      renderNotesPanel();
      contentEl.focus({ preventScroll: true });
    } catch (error) {
      if (active && token === generation) {
        const message = error instanceof Error ? error.message : 'EPUB 内容加载失败。';
        contentEl.innerHTML = `<p class="epub-loading">${message}</p>`;
      }
    }
  }

  function close() {
    if (!active) return;
    readingTracker.stop();
    firstChapterShown = false;
    exit3DMode(false);
    active = false;
    ++generation;
    hideSelectionBar();
    currentBook = null;
    content = null;
    bookmarks = [];
    annotations = [];
    root.hidden = true;
    setChromeHidden(false);
    delete document.documentElement.dataset.reading;
    returnFocus?.focus({ preventScroll: true });
    returnFocus = null;
    onClose();
  }

  function keydown(event: KeyboardEvent) {
    if (!active) return;
    if (event.key === 'Escape') {
      event.preventDefault();
      if (chromeHidden) { setChromeHidden(false); return; }
      close();
      return;
    }
    if (event.target instanceof HTMLElement && event.target.matches('input,select,textarea')) return;
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    if (event.key === 'ArrowLeft') { event.preventDefault(); showChapter(chapterIndex - 1); }
    if (event.key === 'ArrowRight') { event.preventDefault(); showChapter(chapterIndex + 1); }
    if (event.key === 'b' || event.key === 'B') { event.preventDefault(); void toggleBookmark(); }
    if (event.key === 'h' || event.key === 'H') { event.preventDefault(); setChromeHidden(!chromeHidden); }
    if (event.key === 't' || event.key === 'T') {
      event.preventDefault();
      tocEl.hidden = !tocEl.hidden;
      tocToggle.setAttribute('aria-expanded', String(!tocEl.hidden));
    }
    if (event.key === 'n' || event.key === 'N') {
      event.preventDefault();
      notesEl.hidden = !notesEl.hidden;
      notesToggle.setAttribute('aria-expanded', String(!notesEl.hidden));
    }
    if (event.key === '/') {
      event.preventDefault();
      searchPanel.hidden = false;
      searchToggle.setAttribute('aria-expanded', 'true');
      searchInput.focus({ preventScroll: true });
    }
    if (event.key === 'f' || event.key === 'F') {
      event.preventDefault();
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
      else void document.documentElement.requestFullscreen?.().catch(() => {});
    }
  }

  modeToggle.addEventListener('click', () => {
    setViewMode(viewMode === '3d' ? '2d' : '3d');
  });
  searchToggle.addEventListener('click', () => {
    searchPanel.hidden = !searchPanel.hidden;
    searchToggle.setAttribute('aria-expanded', String(!searchPanel.hidden));
    if (!searchPanel.hidden) {
      tocEl.hidden = true;
      tocToggle.setAttribute('aria-expanded', 'false');
      searchInput.focus({ preventScroll: true });
    }
  });
  searchForm.addEventListener('submit', e => {
    e.preventDefault();
    runInBookSearch(searchInput.value);
  });
  tocToggle.addEventListener('click', () => {
    tocEl.hidden = !tocEl.hidden;
    tocToggle.setAttribute('aria-expanded', String(!tocEl.hidden));
    if (!tocEl.hidden) {
      searchPanel.hidden = true;
      searchToggle.setAttribute('aria-expanded', 'false');
    }
  });
  notesToggle.addEventListener('click', () => {
    notesEl.hidden = !notesEl.hidden;
    notesToggle.setAttribute('aria-expanded', String(!notesEl.hidden));
  });
  chromeToggle.addEventListener('click', () => setChromeHidden(!chromeHidden));
  chromeRestore.addEventListener('click', () => setChromeHidden(false));
  bookmarkBtn.addEventListener('click', () => { void toggleBookmark(); });
  prevBtn.addEventListener('click', () => showChapter(chapterIndex - 1));
  nextBtn.addEventListener('click', () => showChapter(chapterIndex + 1));
  root.querySelector('#epub-close')!.addEventListener('click', close);
  fontSelect.addEventListener('change', () => {
    contentEl.style.fontSize = `${fontSelect.value}px`;
    try { localStorage.setItem('stellar-epub:font', fontSelect.value); } catch {}
    if (viewMode === '3d') { htmlTextureDirty = true; canvas.requestPaint?.(); }
  });
  typographySelect.addEventListener('change', () => {
    applyTypography(typographySelect.value);
    try { localStorage.setItem('stellar-epub:typo', typographySelect.value); } catch {}
    if (viewMode === '3d') { htmlTextureDirty = true; canvas.requestPaint?.(); }
  });
  themeSelect.addEventListener('change', () => {
    root.dataset.theme = themeSelect.value;
    try { localStorage.setItem('stellar-epub:theme', themeSelect.value); } catch {}
    if (viewMode === '3d') { sync3DPageTheme(); htmlTextureDirty = true; canvas.requestPaint?.(); invalidate(); }
  });
  contentEl.addEventListener('mouseup', () => { setTimeout(inspectSelection, 10); });
  contentEl.addEventListener('touchend', () => { setTimeout(inspectSelection, 30); });
  contentEl.addEventListener('scroll', () => { hideSelectionBar(); updateProgressBar(); }, { passive: true });
  contentEl.addEventListener('click', event => {
    const target = event.target instanceof HTMLElement ? event.target.closest<HTMLElement>('mark.epub-mark') : null;
    if (!target) return;
    const id = target.dataset.annotationId;
    const item = annotations.find(a => a.id === id);
    if (!item) return;
    void openNoteDialog({
      title: `编辑第 ${item.page} 章高亮批注`,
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

  selectionBar.addEventListener('mousedown', event => { event.preventDefault(); });
  selectionBar.addEventListener('click', event => {
    const button = event.target instanceof HTMLElement ? event.target.closest<HTMLButtonElement>('button') : null;
    if (!button || !activeDraft) return;
    const draft = activeDraft;
    const color = button.dataset.epubColor as AnnotationColor | undefined;
    const action = button.dataset.epubAction;
    window.getSelection()?.removeAllRanges();
    hideSelectionBar();

    if (color) {
      void createHighlight(draft.quote, color);
      return;
    }
    if (action === 'copy') {
      void navigator.clipboard?.writeText(draft.quote).then(
        () => setStatus('已复制选中文字。'),
        () => setStatus('复制失败。'),
      );
      return;
    }
    if (action === 'note') {
      void openNoteDialog({
        title: '添加高亮与批注',
        quote: draft.quote,
        color: 'gold',
        suggestedTags: collectSuggestedTags(),
        allowColorChange: true,
      }).then(res => {
        if (res?.action === 'save') void createHighlight(draft.quote, res.color, res.note, res.tags);
      });
    }
  });

  return {
    open,
    close,
    keydown,
    resize,
    scene,
    update: update3D,
    setViewMode,
    get active() { return active; },
    get reading3d() { return active && viewMode === '3d'; },
    dispose() {
      close();
      planeGeo.dispose();
      boxGeo.dispose();
      boardMat.dispose();
      edgeMat.dispose();
      pageMat.dispose();
      root.remove();
    },
  };
}
