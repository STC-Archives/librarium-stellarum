import { LibraryClient } from './library-client';
import type { BookSort, DocumentFormat, LibraryBook } from './library-contract';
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
    <p id="library-status" role="status" aria-live="polite"></p>
    <div id="library-results" class="library-results" aria-busy="false"></div>
    <footer class="library-pagination">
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
      const md = await client.exportNotesMarkdown();
      const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = 'stellar-library-notes.md';
      link.click();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      message('已导出全库书签与划线笔记（Markdown）。');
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

  async function load() {
    const request = ++generation;
    choosing = false;
    const isCatalog = scope.value === 'catalog';
    colorWrap.hidden = scope.value !== 'notes';
    formatWrap.hidden = !isCatalog;
    readingWrap.hidden = !isCatalog;
    sortWrap.hidden = !isCatalog;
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
        });
        if (request !== generation || !panel.open) return;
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
