import { LibraryClient } from './library-client';
import type { AnnotationHit, BookSort, DocumentFormat, LibraryBook, ReadingStatsSummary, TagCount } from './library-contract';
import { openNoteDialog } from './note-dialog';
import './library-panel.css';

export function installLibraryPanel({ onRead, onLocate, onLibraryChanged, onOpen, onClose }: {
  onRead: (book: LibraryBook, trigger: HTMLElement, initialPage?: number) => Promise<void>;
  onLocate?: (book: LibraryBook) => void;
  onLibraryChanged?: () => void;
  onOpen: () => void;
  onClose: () => void;
}) {
  const client = new LibraryClient();
  const trigger = document.querySelector<HTMLButtonElement>('#library-toggle')!;
  const panel = document.createElement('dialog');
  panel.id = 'library-panel';
  panel.setAttribute('aria-labelledby', 'library-title');
  panel.innerHTML = `
    <header class="library-heading">
      <div>
        <p>PERSONAL ARCHIVE / READING WORKBENCH</p>
        <h2 id="library-title">我的书库 · 阅读工作台</h2>
        <small>支持继续上次阅读、跨书正文 FTS5 检索、全库划线书摘汇总，或直接拖入 PDF/EPUB 文件及文件夹自动归类上架。</small>
      </div>
      <div class="library-heading-actions">
        <label class="library-quick-upload" for="library-quick-file" title="上传 PDF 或 EPUB 并自动上架至 2F 书廊">
          <span>+ 导入文件</span>
          <input id="library-quick-file" type="file" accept="application/pdf,.pdf,application/epub+zip,.epub" multiple hidden />
        </label>
        <label class="library-quick-upload" for="library-quick-folder" title="选择文件夹批量导入 PDF/EPUB 并按目录名自动归入集合">
          <span>+ 导入文件夹</span>
          <input id="library-quick-folder" type="file" webkitdirectory multiple hidden />
        </label>
        <button id="library-export-md" type="button">导出全库书摘 ↓</button>
        <a href="admin.html">书库管理 ↗</a>
        <button id="library-close" type="button" aria-label="关闭我的书库">×</button>
      </div>
    </header>
    <div id="library-stats" class="library-stats" aria-label="书库概览统计"></div>
    <div class="library-tabs" role="tablist" aria-label="工作台视图">
      <button id="library-tab-catalog" type="button" role="tab" aria-selected="true" data-tab="catalog">藏书与检索</button>
      <button id="library-tab-stats" type="button" role="tab" aria-selected="false" data-tab="stats">阅读足迹</button>
      <button id="library-tab-review" type="button" role="tab" aria-selected="false" data-tab="review">书摘回顾</button>
    </div>
    <section id="library-recent" class="library-recent" aria-label="继续阅读" hidden>
      <p class="library-section-eyebrow">CONTINUE READING / 最近在读</p>
      <div id="library-recent-list" class="library-recent-list"></div>
    </section>
    <form id="library-search-form" class="library-filters">
      <label>检索
        <input id="library-query" type="search" placeholder="标题、作者、正文关键词或笔记内容（实时检索）" maxlength="300" />
      </label>
      <label>范围
        <select id="library-scope">
          <option value="catalog">搜书目</option>
          <option value="fulltext">搜正文全文</option>
          <option value="notes">我的划线与书摘</option>
        </select>
      </label>
      <label id="library-format-wrap">格式
        <select id="library-format">
          <option value="">全部格式</option>
          <option value="pdf">PDF</option>
          <option value="epub">EPUB</option>
        </select>
      </label>
      <label id="library-reading-wrap">状态
        <select id="library-reading">
          <option value="">全部藏书</option>
          <option value="active">在读中</option>
        </select>
      </label>
      <label id="library-sort-wrap">排序
        <select id="library-sort">
          <option value="added">最近入库</option>
          <option value="recent">最近阅读</option>
          <option value="progress">阅读进度</option>
          <option value="title">书名 A–Z</option>
        </select>
      </label>
      <label id="library-color-wrap" hidden>颜色
        <select id="library-color">
          <option value="">全部颜色</option>
          <option value="gold">暖金 (Gold)</option>
          <option value="cyan">星青 (Cyan)</option>
          <option value="mint">薄荷 (Mint)</option>
          <option value="rose">暮粉 (Rose)</option>
        </select>
      </label>
      <label>集合
        <select id="library-collection"><option value="">全部集合</option></select>
      </label>
      <button type="submit">搜索</button>
    </form>
    <div id="library-tag-bar" class="library-tag-bar" hidden></div>
    <p id="library-status" role="status" aria-live="polite"></p>
    <div id="library-results" class="library-results" aria-busy="false"></div>
    <section id="library-footprint" class="library-footprint" hidden></section>
    <section id="library-review" class="library-review" hidden></section>
    <footer id="library-pagination" class="library-pagination">
      <button id="library-prev" type="button">上一页</button>
      <span id="library-page"></span>
      <button id="library-next" type="button">下一页</button>
      <button id="library-refresh" type="button">刷新</button>
    </footer>`;
  document.querySelector('#app')!.append(panel);

  const query = panel.querySelector<HTMLInputElement>('#library-query')!;
  const scope = panel.querySelector<HTMLSelectElement>('#library-scope')!;
  const formatWrap = panel.querySelector<HTMLElement>('#library-format-wrap')!;
  const formatSelect = panel.querySelector<HTMLSelectElement>('#library-format')!;
  const readingWrap = panel.querySelector<HTMLElement>('#library-reading-wrap')!;
  const readingSelect = panel.querySelector<HTMLSelectElement>('#library-reading')!;
  const sortWrap = panel.querySelector<HTMLElement>('#library-sort-wrap')!;
  const sortSelect = panel.querySelector<HTMLSelectElement>('#library-sort')!;
  const colorWrap = panel.querySelector<HTMLElement>('#library-color-wrap')!;
  const colorSelect = panel.querySelector<HTMLSelectElement>('#library-color')!;
  const collection = panel.querySelector<HTMLSelectElement>('#library-collection')!;
  const statsBar = panel.querySelector<HTMLElement>('#library-stats')!;
  const recentSection = panel.querySelector<HTMLElement>('#library-recent')!;
  const recentList = panel.querySelector<HTMLElement>('#library-recent-list')!;
  const status = panel.querySelector<HTMLElement>('#library-status')!;
  const results = panel.querySelector<HTMLElement>('#library-results')!;
  const pageLabel = panel.querySelector<HTMLElement>('#library-page')!;
  const previous = panel.querySelector<HTMLButtonElement>('#library-prev')!;
  const next = panel.querySelector<HTMLButtonElement>('#library-next')!;
  const exportBtn = panel.querySelector<HTMLButtonElement>('#library-export-md')!;
  const quickFileInput = panel.querySelector<HTMLInputElement>('#library-quick-file')!;
  const quickFolderInput = panel.querySelector<HTMLInputElement>('#library-quick-folder')!;
  const searchForm = panel.querySelector<HTMLFormElement>('#library-search-form')!;
  const tagBar = panel.querySelector<HTMLElement>('#library-tag-bar')!;
  const footprintSection = panel.querySelector<HTMLElement>('#library-footprint')!;
  const reviewSection = panel.querySelector<HTMLElement>('#library-review')!;
  const paginationFooter = panel.querySelector<HTMLElement>('#library-pagination')!;
  const tabButtons = [...panel.querySelectorAll<HTMLButtonElement>('.library-tabs [role="tab"]')];
  let activeTab: 'catalog' | 'stats' | 'review' = 'catalog';
  let activeTag = '';
  let reviewTag = '';
  let reviewShownIds: string[] = [];
  let availableTagCounts: TagCount[] = [];
  let page = 1, total = 0, generation = 0, choosing = false, opened = false, uploading = false;
  let searchDebounce: number | undefined;
  const pageSize = 24;

  function renderStats(items: LibraryBook[], totalCount: number, filtered: boolean) {
    const inProgress = items.filter(b => typeof b.readingPage === 'number' && b.readingPage >= 1).length;
    const totalNotes = items.reduce((sum, b) => sum + (b.annotationCount ?? 0), 0);
    const scopeSuffix = totalCount > items.length ? '（当前页）' : '';
    const shelfChip = filtered
      ? `<span>当前筛选匹配 <strong>${totalCount}</strong> 本</span>`
      : `<span>2F 书架占用 <strong>${Math.min(720, totalCount)} / 720</strong></span>`;
    statsBar.innerHTML = `
      <span><strong>${totalCount}</strong> 本${filtered ? '符合条件' : '已上架馆藏'}</span>
      <span><strong>${inProgress}</strong> 本在读${scopeSuffix}</span>
      <span><strong>${totalNotes}</strong> 条划线笔记${scopeSuffix}</span>
      ${shelfChip}`;
  }

  type QuickImportCandidate = { file: File; collectionHint?: string };

  async function readDroppedEntries(dataTransfer: DataTransfer): Promise<QuickImportCandidate[]> {
    const out: QuickImportCandidate[] = [];
    const walkEntry = async (entry: FileSystemEntry, parentFolder: string): Promise<void> => {
      if (entry.isFile) {
        const { promise, resolve } = Promise.withResolvers<File | null>();
        (entry as FileSystemFileEntry).file(resolve, () => resolve(null));
        const file = await promise;
        if (file && /\.(?:pdf|epub)$/iu.test(file.name)) {
          out.push({ file, collectionHint: parentFolder || undefined });
        }
      } else if (entry.isDirectory) {
        const reader = (entry as FileSystemDirectoryEntry).createReader();
        const children: FileSystemEntry[] = [];
        while (true) {
          const { promise, resolve } = Promise.withResolvers<FileSystemEntry[]>();
          reader.readEntries(resolve, () => resolve([]));
          const batch = await promise;
          if (batch.length === 0) break;
          children.push(...batch);
        }
        const nextFolder = parentFolder || entry.name;
        for (const child of children) await walkEntry(child, nextFolder);
      }
    };

    const items = [...(dataTransfer.items ?? [])];
    const entries = items.map(it => it.webkitGetAsEntry?.()).filter((e): e is FileSystemEntry => Boolean(e));
    if (entries.length > 0) {
      for (const entry of entries) await walkEntry(entry, entry.isDirectory ? entry.name : '');
      if (out.length > 0) return out;
    }
    return [...dataTransfer.files]
      .filter(f => /\.(?:pdf|epub)$/iu.test(f.name))
      .map(file => ({ file }));
  }

  function candidatesFromFileList(files: FileList | File[]): QuickImportCandidate[] {
    return [...files]
      .filter(f => /\.(?:pdf|epub)$/iu.test(f.name))
      .map(file => {
        const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || '';
        const topFolder = rel.includes('/') ? rel.split('/')[0]?.trim() : '';
        return { file, collectionHint: topFolder || undefined };
      });
  }

  async function quickImportCandidates(list: QuickImportCandidate[]) {
    if (list.length === 0) {
      message('请拖入或选择包含 .pdf / .epub 的文件或文件夹。', true);
      return;
    }
    if (uploading) return;
    uploading = true;
    let imported = 0;
    try {
      for (const { file, collectionHint } of list) {
        message(`正在上传《${file.name}》…`);
        const created = await client.createImport({ filename: file.name, bytes: file.size });
        await client.upload(created.id, file, frac => {
          message(`正在上传《${file.name}》 ${Math.round(frac * 100)}%…`);
        });
        message(`正在解析并索引《${file.name}》…`);
        const deadline = Date.now() + 90_000;
        let current = await client.importJob(created.id);
        while ((current.status === 'queued' || current.status === 'processing') && Date.now() < deadline) {
          const { promise: waitTick, resolve: doneTick } = Promise.withResolvers<void>();
          setTimeout(doneTick, 250);
          await waitTick;
          current = await client.importJob(created.id);
        }
        if (current.status === 'ready' && current.bookId) {
          await client.updateBook(current.bookId, {
            published: true,
            ...(collectionHint ? { collection: collectionHint } : {}),
          });
          imported += 1;
        } else if (current.status === 'duplicate') {
          message(`《${file.name}》已存在于本地书库中。`);
        } else {
          message(`《${file.name}》导入失败：${current.error || current.status}`, true);
        }
      }
      if (imported > 0) {
        onLibraryChanged?.();
        page = 1;
        await load();
        message(`已成功导入并自动归类上架 ${imported} 本新书至 2F 书廊！`);
      }
    } catch (error) {
      message(error instanceof Error ? error.message : '快速导入失败，请检查本地书库服务。', true);
    } finally {
      uploading = false;
      quickFileInput.value = '';
      quickFolderInput.value = '';
    }
  }

  function message(text: string, error = false) {
    status.textContent = text;
    status.dataset.error = String(error);
  }

  function release() {
    if (!opened) return;
    opened = false;
    ++generation;
    choosing = false;
    trigger.setAttribute('aria-expanded', 'false');
    onClose();
    trigger.focus({ preventScroll: true });
  }

  function close() {
    if (!panel.open) return;
    panel.close();
    release();
  }

  panel.addEventListener('close', () => { if (!panel.open) release(); });
  panel.querySelector('#library-close')!.addEventListener('click', close);

  exportBtn.addEventListener('click', async () => {
    try {
      const tagToExport = activeTab === 'catalog' && scope.value === 'notes' && activeTag ? activeTag : undefined;
      const md = await client.exportNotesMarkdown(undefined, tagToExport);
      const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = tagToExport ? `stellar-library-notes-${tagToExport}.md` : 'stellar-library-notes.md';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      message(tagToExport ? `已导出标签 #${tagToExport} 的书摘（Markdown）。` : '已导出全库书签与划线笔记（Markdown）。');
    } catch (error) {
      message(error instanceof Error ? error.message : '导出书摘失败。', true);
    }
  });

  async function choose(id: string, initialPage?: number) {
    if (choosing || !panel.open) return;
    choosing = true;
    const request = ++generation;
    let handedOff = false;
    message('正在取得书目和文档版本…');
    try {
      const book = await client.book(id);
      if (request !== generation || !panel.open) return;
      handedOff = true;
      close();
      await onRead(book, trigger, initialPage);
    } catch (error) {
      if (!handedOff && request !== generation) return;
      if (!panel.open) await open();
      message(error instanceof Error ? error.message : '书籍暂时无法打开。', true);
    } finally { if (request === generation) choosing = false; }
  }

  function renderRecentBar(items: LibraryBook[]) {
    const inProgress = items
      .filter(b => typeof b.readingPage === 'number' && b.readingPage >= 1 && b.readingUpdatedAt)
      .sort((a, b) => (b.readingUpdatedAt ?? '').localeCompare(a.readingUpdatedAt ?? ''))
      .slice(0, 4);

    if (inProgress.length === 0 || scope.value !== 'catalog' || query.value.trim() !== '') {
      recentSection.hidden = true;
      recentList.replaceChildren();
      return;
    }

    recentList.replaceChildren();
    for (const book of inProgress) {
      const unit = book.format === 'epub' ? '章' : '页';
      const cur = Math.min(book.pageCount, Math.max(1, book.readingPage ?? 1));
      const pct = Math.round((cur / Math.max(1, book.pageCount)) * 100);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'library-recent-chip';
      btn.innerHTML = `
        <img src="${book.coverUrl}" alt="" width="38" height="52" loading="lazy" />
        <div>
          <strong></strong>
          <small>读至第 ${cur} / ${book.pageCount} ${unit} (${pct}%)</small>
        </div>`;
      btn.querySelector('strong')!.textContent = book.title;
      btn.addEventListener('click', () => { void choose(book.id, cur); });
      recentList.append(btn);
    }
    recentSection.hidden = false;
  }

  function syncExportLabel() {
    exportBtn.textContent = activeTab === 'catalog' && scope.value === 'notes' && activeTag
      ? `导出 #${activeTag} 书摘 ↓`
      : '导出全库书摘 ↓';
  }

  function renderTagBar(tags: TagCount[]) {
    availableTagCounts = tags;
    if (activeTab !== 'catalog' || scope.value !== 'notes' || tags.length === 0) {
      tagBar.hidden = true;
      tagBar.replaceChildren();
      return;
    }
    tagBar.replaceChildren();
    const allBtn = document.createElement('button');
    allBtn.type = 'button';
    allBtn.className = 'library-tag-chip';
    allBtn.setAttribute('aria-pressed', String(activeTag === ''));
    allBtn.textContent = '全部标签';
    allBtn.addEventListener('click', () => { activeTag = ''; syncExportLabel(); void load(); });
    tagBar.append(allBtn);
    for (const entry of tags) {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'library-tag-chip';
      chip.setAttribute('aria-pressed', String(activeTag === entry.tag));
      chip.textContent = `#${entry.tag} (${entry.count})`;
      chip.addEventListener('click', () => {
        activeTag = activeTag === entry.tag ? '' : entry.tag;
        syncExportLabel();
        void load();
      });
      tagBar.append(chip);
    }
    tagBar.hidden = false;
  }

  function formatDuration(seconds: number): string {
    if (seconds < 60) return `${seconds} 秒`;
    const mins = Math.round(seconds / 60);
    if (mins < 60) return `${mins} 分钟`;
    const hours = Math.floor(mins / 60);
    const rem = mins % 60;
    return rem > 0 ? `${hours} 小时 ${rem} 分` : `${hours} 小时`;
  }

  function heatLevel(seconds: number): number {
    if (seconds <= 0) return 0;
    if (seconds < 600) return 1;
    if (seconds < 1800) return 2;
    if (seconds < 3600) return 3;
    return 4;
  }

  function renderFootprint(stats: ReadingStatsSummary) {
    footprintSection.replaceChildren();
    const cards = document.createElement('div');
    cards.className = 'footprint-kpis';
    cards.innerHTML = `
      <article class="footprint-kpi"><span>今日阅读</span><strong>${formatDuration(stats.todaySeconds)}</strong><small>${stats.today}</small></article>
      <article class="footprint-kpi"><span>近 7 天</span><strong>${formatDuration(stats.weekSeconds)}</strong><small>本周累计专注</small></article>
      <article class="footprint-kpi"><span>累计足迹</span><strong>${formatDuration(stats.totalSeconds)}</strong><small>共翻阅 ${stats.totalPagesTurned} 页/章</small></article>
      <article class="footprint-kpi"><span>连续阅读</span><strong>${stats.currentStreakDays} 天</strong><small>最长 ${stats.longestStreakDays} 天 · 完读 ${stats.finishedBooks} 本</small></article>`;
    footprintSection.append(cards);

    const heatBox = document.createElement('div');
    heatBox.className = 'footprint-heatmap-box';
    const heatHead = document.createElement('div');
    heatHead.className = 'footprint-section-head';
    heatHead.innerHTML = `<strong>近 12 周阅读热力图</strong><div class="footprint-legend"><span>少</span><i data-level="0"></i><i data-level="1"></i><i data-level="2"></i><i data-level="3"></i><i data-level="4"></i><span>多</span></div>`;
    const heatGrid = document.createElement('div');
    heatGrid.className = 'footprint-heatmap';
    for (const day of stats.daily) {
      const cell = document.createElement('span');
      cell.className = 'footprint-cell';
      cell.dataset.level = String(heatLevel(day.seconds));
      const label = `${day.day}：阅读 ${formatDuration(day.seconds)}，翻页 ${day.pagesTurned}`;
      cell.title = label;
      cell.setAttribute('aria-label', label);
      heatGrid.append(cell);
    }
    heatBox.append(heatHead, heatGrid);
    footprintSection.append(heatBox);

    if (stats.totalSeconds === 0) {
      const empty = document.createElement('div');
      empty.className = 'footprint-empty';
      empty.innerHTML = '<p>还没有阅读时长记录。打开任意 PDF 或 EPUB 开始阅读，系统会无感累计你的专注足迹。</p>';
      const backBtn = document.createElement('button');
      backBtn.type = 'button';
      backBtn.textContent = '去藏书与检索选一本书 →';
      backBtn.addEventListener('click', () => setTab('catalog'));
      empty.append(backBtn);
      footprintSection.append(empty);
      return;
    }

    if (stats.topBooks.length > 0) {
      const topBox = document.createElement('div');
      topBox.className = 'footprint-top-box';
      const head = document.createElement('div');
      head.className = 'footprint-section-head';
      head.innerHTML = '<strong>单书阅读时长排行</strong><small>点击直达上次阅读位置</small>';
      const list = document.createElement('div');
      list.className = 'footprint-top-list';
      for (const book of stats.topBooks) {
        const unit = book.format === 'epub' ? '章' : '页';
        const cur = book.currentPage ? Math.min(book.pageCount, Math.max(1, book.currentPage)) : 0;
        const pct = cur > 0 ? Math.round((cur / Math.max(1, book.pageCount)) * 100) : 0;
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'footprint-book-row';
        btn.innerHTML = `
          <img src="${book.coverUrl}" alt="" width="38" height="52" loading="lazy" />
          <div class="footprint-book-meta">
            <strong></strong>
            <small>${book.format.toUpperCase()} · 最近 ${book.lastReadDay}${cur > 0 ? ` · 第 ${cur}/${book.pageCount} ${unit} (${pct}%)` : ''}</small>
          </div>
          <span class="footprint-book-time">${formatDuration(book.totalSeconds)}</span>`;
        btn.querySelector('strong')!.textContent = book.title;
        btn.addEventListener('click', () => { void choose(book.bookId, cur > 0 ? cur : undefined); });
        list.append(btn);
      }
      topBox.append(head, list);
      footprintSection.append(topBox);
    }
  }

  function renderReviewCards(items: AnnotationHit[], totalMatching: number, reviewedToday: number) {
    reviewSection.replaceChildren();
    const bar = document.createElement('div');
    bar.className = 'review-toolbar';
    const tagSelect = document.createElement('select');
    tagSelect.setAttribute('aria-label', '按标签筛选回顾');
    tagSelect.append(new Option('全部标签书摘', ''));
    for (const entry of availableTagCounts) {
      tagSelect.append(new Option(`#${entry.tag} (${entry.count})`, entry.tag));
    }
    tagSelect.value = reviewTag;
    tagSelect.addEventListener('change', () => {
      reviewTag = tagSelect.value;
      reviewShownIds = [];
      void loadReview();
    });

    const shuffleBtn = document.createElement('button');
    shuffleBtn.type = 'button';
    shuffleBtn.textContent = '换一批 ↻';
    shuffleBtn.addEventListener('click', () => { void loadReview(); });

    const counter = document.createElement('span');
    counter.className = 'review-today-badge';
    counter.textContent = `今日已重温 ${reviewedToday} 条 · 候选池 ${totalMatching} 条`;
    bar.append(tagSelect, shuffleBtn, counter);
    reviewSection.append(bar);

    if (items.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'footprint-empty';
      empty.innerHTML = '<p>暂无可回顾的划线书摘。在阅读 PDF 或 EPUB 时划选正文并保存高亮，这里会自动沉淀为你可随时重温的知识卡片。</p>';
      reviewSection.append(empty);
      return;
    }

    const grid = document.createElement('div');
    grid.className = 'review-cards';
    for (const item of items) {
      const unitLabel = item.format === 'epub' ? `第 ${item.page} 章` : `第 ${item.page} 页`;
      const card = document.createElement('article');
      card.className = 'review-card';
      card.dataset.color = item.color;
      const meta = document.createElement('div');
      meta.className = 'review-card-meta';
      meta.textContent = `${item.title} · ${unitLabel}${item.reviewedAt ? ` · 上次重温 ${item.reviewedAt.slice(0, 10)}` : ' · 尚未重温'}`;
      const quote = document.createElement('blockquote');
      quote.textContent = item.quote;
      card.append(meta, quote);
      if (item.note) {
        const noteP = document.createElement('p');
        noteP.className = 'review-card-note';
        noteP.textContent = item.note;
        card.append(noteP);
      }
      if (item.tags.length > 0) {
        const tagRow = document.createElement('div');
        tagRow.className = 'reader-note-tags';
        for (const t of item.tags) {
          const span = document.createElement('span');
          span.textContent = `#${t}`;
          tagRow.append(span);
        }
        card.append(tagRow);
      }
      const actions = document.createElement('div');
      actions.className = 'review-card-actions';
      const markBtn = document.createElement('button');
      markBtn.type = 'button';
      markBtn.className = 'review-mark-btn';
      markBtn.textContent = '已重温 ✓';
      markBtn.addEventListener('click', async () => {
        markBtn.disabled = true;
        try {
          await client.markAnnotationReviewed(item.bookId, item.id);
          card.classList.add('is-reviewed');
          reviewedToday += 1;
          counter.textContent = `今日已重温 ${reviewedToday} 条 · 候选池 ${totalMatching} 条`;
          message('已标记为今日重温。');
        } catch {
          markBtn.disabled = false;
          message('标记重温失败，请重试。', true);
        }
      });
      const editBtn = document.createElement('button');
      editBtn.type = 'button';
      editBtn.textContent = '编辑笔记/标签';
      editBtn.addEventListener('click', () => {
        void openNoteDialog({
          title: `编辑《${item.title}》书摘`,
          quote: item.quote,
          note: item.note,
          color: item.color,
          tags: item.tags,
          suggestedTags: availableTagCounts.map(t => t.tag),
          allowColorChange: true,
        }).then(async res => {
          if (res?.action !== 'save') return;
          try {
            const updated = await client.updateAnnotation(item.bookId, item.id, {
              note: res.note,
              color: res.color,
              tags: res.tags,
            });
            item.note = updated.note;
            item.color = updated.color;
            item.tags = updated.tags;
            renderReviewCards(items, totalMatching, reviewedToday);
            message('已更新书摘笔记与标签。');
          } catch {
            message('更新书摘失败。', true);
          }
        });
      });
      const jumpBtn = document.createElement('button');
      jumpBtn.type = 'button';
      jumpBtn.textContent = `直达${unitLabel}`;
      jumpBtn.addEventListener('click', () => { void choose(item.bookId, item.page); });
      actions.append(markBtn, editBtn, jumpBtn);
      card.append(actions);
      grid.append(card);
    }
    reviewSection.append(grid);
  }

  async function loadFootprint() {
    const request = ++generation;
    message('正在汇总近 12 周阅读足迹…');
    try {
      const stats = await client.readingStats(84);
      if (request !== generation || !panel.open || activeTab !== 'stats') return;
      renderFootprint(stats);
      message(stats.totalSeconds > 0 ? `累计已专注阅读 ${formatDuration(stats.totalSeconds)}。` : '尚未记录到阅读时长。');
    } catch (error) {
      if (request === generation && panel.open) {
        message(error instanceof Error ? error.message : '读取阅读统计失败。', true);
      }
    }
  }

  async function loadReview() {
    const request = ++generation;
    message('正在抽取待重温书摘…');
    try {
      const [reviewRes, tagsRes] = await Promise.all([
        client.reviewAnnotations({ limit: 5, tag: reviewTag, exclude: reviewShownIds }),
        availableTagCounts.length === 0 ? client.allAnnotations({ limit: 1 }) : Promise.resolve(null),
      ]);
      if (request !== generation || !panel.open || activeTab !== 'review') return;
      if (tagsRes) availableTagCounts = tagsRes.availableTags;
      reviewShownIds = reviewRes.items.map(i => i.id);
      renderReviewCards(reviewRes.items, reviewRes.totalMatching, reviewRes.reviewedToday);
      message(reviewRes.items.length ? `已抽取 ${reviewRes.items.length} 条书摘卡片供重温。` : '暂无匹配的书摘卡片。');
    } catch (error) {
      if (request === generation && panel.open) {
        message(error instanceof Error ? error.message : '读取书摘回顾失败。', true);
      }
    }
  }

  function setTab(nextTab: 'catalog' | 'stats' | 'review') {
    activeTab = nextTab;
    for (const btn of tabButtons) {
      btn.setAttribute('aria-selected', String(btn.dataset.tab === nextTab));
    }
    const isCatalog = nextTab === 'catalog';
    searchForm.hidden = !isCatalog;
    results.hidden = !isCatalog;
    paginationFooter.hidden = !isCatalog;
    if (!isCatalog) {
      recentSection.hidden = true;
      tagBar.hidden = true;
    }
    footprintSection.hidden = nextTab !== 'stats';
    reviewSection.hidden = nextTab !== 'review';
    syncExportLabel();
    if (nextTab === 'stats') void loadFootprint();
    else if (nextTab === 'review') void loadReview();
    else void load();
  }

  async function load() {
    if (activeTab !== 'catalog') {
      if (activeTab === 'stats') await loadFootprint();
      else await loadReview();
      return;
    }
    const request = ++generation;
    choosing = false;
    const isCatalog = scope.value === 'catalog';
    colorWrap.hidden = scope.value !== 'notes';
    formatWrap.hidden = !isCatalog;
    readingWrap.hidden = !isCatalog;
    sortWrap.hidden = !isCatalog;
    syncExportLabel();
    results.setAttribute('aria-busy', 'true');
    results.replaceChildren();
    previous.disabled = next.disabled = true;
    const trimmed = query.value.trim();

    if (scope.value === 'notes') {
      recentSection.hidden = true;
      message('正在汇总全库划线与笔记…');
      try {
        const res = await client.allAnnotations({
          q: trimmed,
          color: colorSelect.value,
          collection: collection.value,
          tag: activeTag,
        });
        if (request !== generation || !panel.open) return;
        renderTagBar(res.availableTags);
        for (const hit of res.items) {
          const unitLabel = hit.format === 'epub' ? `第 ${hit.page} 章` : `第 ${hit.page} 页`;
          const card = document.createElement('article');
          card.className = 'library-card library-note-hit';
          card.dataset.color = hit.color;
          const image = document.createElement('img');
          image.src = hit.coverUrl; image.alt = ''; image.loading = 'lazy'; image.width = 160; image.height = 210;
          const info = document.createElement('div');
          const title = document.createElement('h3'); title.textContent = hit.title;
          const meta = document.createElement('p'); meta.className = 'library-hit-page';
          meta.textContent = `${unitLabel} · ${hit.format.toUpperCase()}${hit.collection ? ` · ${hit.collection}` : ''}`;
          const quote = document.createElement('blockquote');
          quote.className = 'library-note-quote';
          quote.textContent = hit.quote.length > 160 ? `${hit.quote.slice(0, 159)}…` : hit.quote;
          info.append(title, meta, quote);
          if (hit.note) {
            const note = document.createElement('small');
            note.className = 'library-note-body';
            note.textContent = `批注：${hit.note}`;
            info.append(note);
          }
          if (hit.tags.length > 0) {
            const tagRow = document.createElement('div');
            tagRow.className = 'reader-note-tags';
            for (const tag of hit.tags) {
              const tagBtn = document.createElement('button');
              tagBtn.type = 'button';
              tagBtn.className = 'library-inline-tag';
              tagBtn.textContent = `#${tag}`;
              tagBtn.addEventListener('click', () => {
                activeTag = activeTag === tag ? '' : tag;
                syncExportLabel();
                void load();
              });
              tagRow.append(tagBtn);
            }
            info.append(tagRow);
          }
          const actionRow = document.createElement('div');
          actionRow.className = 'library-card-actions';
          const read = document.createElement('button');
          read.type = 'button';
          read.textContent = `直达${unitLabel}`;
          read.addEventListener('click', () => { void choose(hit.bookId, hit.page); });
          actionRow.append(read);
          info.append(actionRow);
          card.append(image, info);
          results.append(card);
        }
        pageLabel.textContent = `共 ${res.items.length} 条书摘`;
        message(res.items.length ? `找到 ${res.items.length} 条划线笔记` : '暂无匹配的划线或笔记。阅读时拖选正文即可添加四色高亮。');
      } catch (error) {
        if (request === generation && panel.open) {
          message(error instanceof Error ? error.message : '读取划线笔记失败。', true);
          pageLabel.textContent = '—';
        }
      } finally { if (request === generation) results.setAttribute('aria-busy', 'false'); }
      return;
    }
    tagBar.hidden = true;
    if (scope.value === 'fulltext') {
      recentSection.hidden = true;
      if (!trimmed) {
        pageLabel.textContent = '全文检索';
        message('请输入要搜索的正文关键词（支持中文短语跨书检索）。');
        results.setAttribute('aria-busy', 'false');
        return;
      }
      message('正在执行跨书全文检索…');
      try {
        const search = await client.searchFullText(trimmed, collection.value);
        if (request !== generation || !panel.open) return;
        for (const hit of search.hits) {
          const card = document.createElement('article');
          card.className = 'library-card';
          card.dataset.bookId = hit.bookId;
          const image = document.createElement('img');
          image.src = hit.coverUrl; image.alt = ''; image.loading = 'lazy'; image.width = 160; image.height = 210;
          const info = document.createElement('div');
          const title = document.createElement('h3'); title.textContent = hit.title;
          const pageBadge = document.createElement('p'); pageBadge.className = 'library-hit-page';
          pageBadge.textContent = `命中第 ${hit.page} 页/章${hit.author ? ` · ${hit.author}` : ''}`;
          const snippet = document.createElement('small'); snippet.className = 'library-hit-snippet';
          snippet.textContent = hit.snippet;
          const actionRow = document.createElement('div');
          actionRow.className = 'library-card-actions';
          const read = document.createElement('button'); read.type = 'button'; read.textContent = `直达第 ${hit.page} 页/章`;
          read.addEventListener('click', () => { void choose(hit.bookId, hit.page); });
          actionRow.append(read);
          if (onLocate) {
            const locate = document.createElement('button'); locate.type = 'button'; locate.className = 'library-locate-btn'; locate.textContent = '馆内光带定位';
            locate.addEventListener('click', async () => {
              try {
                const fullBook = await client.book(hit.bookId);
                close();
                onLocate(fullBook);
              } catch {}
            });
            actionRow.append(locate);
          }
          info.append(title, pageBadge, snippet, actionRow); card.append(image, info); results.append(card);
        }
        pageLabel.textContent = `共 ${search.hits.length} 条命中`;
        message(search.hits.length ? `在已上架藏书正文中找到 ${search.hits.length} 处匹配` : '未在已上架藏书正文中找到匹配段落。');
      } catch (error) {
        if (request === generation && panel.open) {
          message(error instanceof Error ? error.message : '全文检索失败，请重试。', true);
          pageLabel.textContent = '—';
        }
      } finally { if (request === generation) results.setAttribute('aria-busy', 'false'); }
      return;
    }

    message('正在读取本地书目…');
    try {
      const response = await client.books({
        q: trimmed,
        collection: collection.value,
        format: formatSelect.value as '' | DocumentFormat,
        reading: readingSelect.value as '' | 'active',
        sort: sortSelect.value as BookSort,
        page,
        pageSize,
      });
      if (request !== generation || !panel.open) return;
      if (page > 1 && !response.items.length && response.total) { page = Math.ceil(response.total / pageSize); await load(); return; }
      total = response.total;
      const selectedCollection = collection.value;
      const options = [new Option('全部集合', ''), ...response.collections.map(name => new Option(name, name))];
      collection.replaceChildren(...options);
      collection.value = selectedCollection;

      const filtered = Boolean(trimmed || collection.value || formatSelect.value || readingSelect.value);
      renderStats(response.items, response.total, filtered);
      renderRecentBar(response.items);

      for (const book of response.items) {
        const unit = book.format === 'epub' ? '章' : '页';
        const hasProgress = typeof book.readingPage === 'number' && book.readingPage >= 1;
        const curPage = hasProgress ? Math.min(book.pageCount, book.readingPage!) : 0;
        const pct = hasProgress ? Math.round((curPage / Math.max(1, book.pageCount)) * 100) : 0;

        const card = document.createElement('article');
        card.className = 'library-card';
        card.dataset.bookId = book.id;
        const image = document.createElement('img');
        image.src = book.coverUrl; image.alt = ''; image.loading = 'lazy'; image.width = 160; image.height = 210;
        const info = document.createElement('div');
        const headRow = document.createElement('div');
        headRow.className = 'library-card-title-row';
        const title = document.createElement('h3'); title.textContent = book.title;
        const fmtBadge = document.createElement('span');
        fmtBadge.className = 'library-format-badge';
        fmtBadge.textContent = book.format.toUpperCase();
        headRow.append(title, fmtBadge);

        const author = document.createElement('p'); author.textContent = book.author || '作者未填写';
        const noteTag = (book.annotationCount ?? 0) > 0 ? `✎ ${book.annotationCount} 笔记` : '';
        const detail = document.createElement('small');
        detail.textContent = [book.collection, book.category, `${book.pageCount} ${unit}`, noteTag].filter(Boolean).join(' · ');

        info.append(headRow, author, detail);

        if (hasProgress) {
          const progWrap = document.createElement('div');
          progWrap.className = 'library-card-progress';
          progWrap.innerHTML = `<div class="library-card-progress-bar"><span style="width:${pct}%"></span></div><small>已读至第 ${curPage} ${unit} (${pct}%)</small>`;
          info.append(progWrap);
        }

        const actionRow = document.createElement('div');
        actionRow.className = 'library-card-actions';
        const read = document.createElement('button');
        read.type = 'button';
        read.textContent = hasProgress ? `继续阅读 (第 ${curPage} ${unit})` : '开始阅读';
        read.addEventListener('click', () => { void choose(book.id, hasProgress ? curPage : undefined); });
        actionRow.append(read);
        if (onLocate) {
          const locate = document.createElement('button'); locate.type = 'button'; locate.className = 'library-locate-btn'; locate.textContent = '光带寻书';
          locate.addEventListener('click', () => { close(); onLocate(book); });
          actionRow.append(locate);
        }
        info.append(actionRow);
        card.append(image, info);
        results.append(card);
      }
      const pages = Math.max(1, Math.ceil(total / pageSize));
      pageLabel.textContent = `${page} / ${pages}`;
      previous.disabled = page <= 1; next.disabled = page >= pages;
      message(total ? `${total} 本藏书 · 每页最多 ${pageSize} 本` : query.value || collection.value ? '没有匹配的已上架书籍。' : '书库还没有已上架的书。前往“导入 / 管理书库”，导入 PDF 或 EPUB 并上架。');
    } catch (error) {
      if (request === generation && panel.open) {
        message(error instanceof Error ? error.message : '书库请求失败，请重试。', true);
        pageLabel.textContent = '—';
      }
    } finally { if (request === generation) results.setAttribute('aria-busy', 'false'); }
  }

  async function open() {
    if (!panel.open) {
      onOpen();
      panel.showModal();
      opened = true;
      trigger.setAttribute('aria-expanded', 'true');
    }
    await load();
    if (panel.open) query.focus({ preventScroll: true });
  }

  panel.querySelector('#library-search-form')!.addEventListener('submit', event => { event.preventDefault(); clearTimeout(searchDebounce); page = 1; void load(); });
  query.addEventListener('input', () => {
    clearTimeout(searchDebounce);
    searchDebounce = window.setTimeout(() => { page = 1; void load(); }, 220);
  });
  scope.addEventListener('change', () => { page = 1; void load(); });
  for (const btn of tabButtons) {
    btn.addEventListener('click', () => {
      const tab = btn.dataset.tab as 'catalog' | 'stats' | 'review';
      if (tab && tab !== activeTab) setTab(tab);
    });
  }
  formatSelect.addEventListener('change', () => { page = 1; void load(); });
  readingSelect.addEventListener('change', () => { page = 1; void load(); });
  sortSelect.addEventListener('change', () => { page = 1; void load(); });
  colorSelect.addEventListener('change', () => { page = 1; void load(); });
  collection.addEventListener('change', () => { page = 1; void load(); });
  quickFileInput.addEventListener('change', () => {
    if (quickFileInput.files?.length) void quickImportCandidates(candidatesFromFileList(quickFileInput.files));
  });
  quickFolderInput.addEventListener('change', () => {
    if (quickFolderInput.files?.length) void quickImportCandidates(candidatesFromFileList(quickFolderInput.files));
  });
  panel.addEventListener('dragover', e => {
    if (e.dataTransfer?.types.includes('Files')) {
      e.preventDefault();
      panel.dataset.dragover = 'true';
    }
  });
  panel.addEventListener('dragleave', e => {
    if (e.target === panel) delete panel.dataset.dragover;
  });
  panel.addEventListener('drop', e => {
    delete panel.dataset.dragover;
    if (e.dataTransfer) {
      e.preventDefault();
      void readDroppedEntries(e.dataTransfer).then(list => quickImportCandidates(list));
    }
  });
  previous.addEventListener('click', () => { --page; void load(); });
  next.addEventListener('click', () => { ++page; void load(); });
  panel.querySelector('#library-refresh')!.addEventListener('click', () => { void load(); });

  return {
    open, close,
    async preview(id: string) { await open(); if (panel.open) await choose(id); },
    get active() { return panel.open; },
  };
}
