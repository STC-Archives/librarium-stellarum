import type { LibraryClient } from './library-client';
import type { LibraryBook } from './library-contract';

export type SpotlightAction = {
  id: string;
  group: string;
  title: string;
  subtitle: string;
  keywords: string;
  run: () => void | Promise<void>;
};

/**
 * Spotlight quick command & cross-book search modal (Ctrl/Cmd + K or /).
 * Searches loaded personal books, spatial navigation commands, and live FTS5 full-text hits.
 */
export function createSpotlight({
  client,
  getBooks,
  getCommands,
  onReadBook,
  onLocateBook,
  onOpen,
  onClose,
}: {
  client: LibraryClient;
  getBooks: () => LibraryBook[];
  getCommands: () => SpotlightAction[];
  onReadBook: (book: LibraryBook, initialPage?: number) => Promise<void>;
  onLocateBook: (book: LibraryBook) => void;
  onOpen: () => void;
  onClose: () => void;
}) {
  const dialog = document.createElement('dialog');
  dialog.id = 'spotlight-dialog';
  dialog.className = 'spotlight-dialog';
  dialog.setAttribute('aria-label', '星穹快速指令与跨书检索');
  dialog.innerHTML = `
    <div class="spotlight-shell">
      <div class="spotlight-input-row">
        <span class="spotlight-icon" aria-hidden="true">⌕</span>
        <input id="spotlight-input" type="search" placeholder="搜索书名、作者、正文关键词，或输入指令（如 2F / 灯光 / 画质 / 雷达）…" autocomplete="off" maxlength="200" />
        <kbd>Esc</kbd>
      </div>
      <div id="spotlight-list" class="spotlight-list" role="listbox"></div>
      <footer class="spotlight-foot">
        <span><kbd>↑</kbd><kbd>↓</kbd> 选择</span>
        <span><kbd>Enter</kbd> 执行 / 阅读</span>
        <span><kbd>Shift+Enter</kbd> 光带寻书</span>
        <span id="spotlight-meta" class="spotlight-meta"></span>
      </footer>
    </div>`;
  document.querySelector('#app')!.append(dialog);

  const input = dialog.querySelector<HTMLInputElement>('#spotlight-input')!;
  const listEl = dialog.querySelector<HTMLElement>('#spotlight-list')!;
  const metaEl = dialog.querySelector<HTMLElement>('#spotlight-meta')!;

  type Item = {
    kind: 'book' | 'fts' | 'command';
    badge: string;
    title: string;
    subtitle: string;
    book?: LibraryBook;
    page?: number;
    run: (locateOnly?: boolean) => void | Promise<void>;
  };

  let items: Item[] = [];
  let selectedIndex = 0;
  let ftsTimer: number | undefined;
  let ftsGen = 0;

  function renderList() {
    listEl.replaceChildren();
    if (items.length === 0) {
      const empty = document.createElement('p');
      empty.className = 'spotlight-empty';
      empty.textContent = '未找到匹配的书籍、正文或快捷指令。';
      listEl.append(empty);
      metaEl.textContent = '0 条结果';
      return;
    }
    selectedIndex = Math.max(0, Math.min(items.length - 1, selectedIndex));
    items.forEach((item, idx) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.role = 'option';
      btn.className = 'spotlight-item';
      btn.setAttribute('aria-selected', String(idx === selectedIndex));
      const badge = document.createElement('span');
      badge.className = `spotlight-badge spotlight-badge--${item.kind}`;
      badge.textContent = item.badge;
      const body = document.createElement('div');
      const title = document.createElement('strong');
      title.textContent = item.title;
      const sub = document.createElement('small');
      sub.textContent = item.subtitle;
      body.append(title, sub);
      btn.append(badge, body);
      btn.addEventListener('mouseenter', () => {
        selectedIndex = idx;
        syncSelection();
      });
      btn.addEventListener('click', e => {
        close();
        void item.run(e.shiftKey);
      });
      listEl.append(btn);
    });
    metaEl.textContent = `${items.length} 条结果`;
  }

  function syncSelection() {
    const buttons = listEl.querySelectorAll<HTMLButtonElement>('.spotlight-item');
    buttons.forEach((b, i) => {
      const active = i === selectedIndex;
      b.setAttribute('aria-selected', String(active));
      if (active) b.scrollIntoView({ block: 'nearest' });
    });
  }

  function buildLocalItems(rawQuery: string): Item[] {
    const q = rawQuery.trim().toLocaleLowerCase();
    const out: Item[] = [];
    const books = getBooks();
    const matchedBooks = q
      ? books.filter(b =>
          `${b.title} ${b.author} ${b.collection} ${b.category} ${b.format}`.toLocaleLowerCase().includes(q),
        )
      : books.slice(0, 6);

    for (const book of matchedBooks.slice(0, 8)) {
      const unit = book.format === 'epub' ? '章' : '页';
      const prog = book.readingPage ? ` · 已读至第 ${book.readingPage}/${book.pageCount} ${unit}` : ` · ${book.pageCount} ${unit}`;
      out.push({
        kind: 'book',
        badge: book.format.toUpperCase(),
        title: book.title,
        subtitle: `${book.author || '作者未填写'}${book.collection ? ` · ${book.collection}` : ''}${prog}`,
        book,
        run: locateOnly => {
          if (locateOnly) { onLocateBook(book); return; }
          return onReadBook(book, book.readingPage ?? undefined);
        },
      });
    }

    const cmds = getCommands();
    const matchedCmds = q
      ? cmds.filter(c => `${c.title} ${c.subtitle} ${c.keywords}`.toLocaleLowerCase().includes(q))
      : cmds.slice(0, 8);
    for (const cmd of matchedCmds.slice(0, 8)) {
      out.push({
        kind: 'command',
        badge: cmd.group,
        title: cmd.title,
        subtitle: cmd.subtitle,
        run: () => cmd.run(),
      });
    }
    return out;
  }

  function refresh() {
    const raw = input.value;
    items = buildLocalItems(raw);
    selectedIndex = 0;
    renderList();

    clearTimeout(ftsTimer);
    const trimmed = raw.trim();
    if (trimmed.length < 2) return;
    const token = ++ftsGen;
    ftsTimer = window.setTimeout(async () => {
      try {
        const res = await client.searchFullText(trimmed);
        if (!dialog.open || token !== ftsGen || !res.hits.length) return;
        const ftsItems: Item[] = res.hits.slice(0, 6).map(hit => ({
          kind: 'fts',
          badge: `P.${hit.page}`,
          title: `${hit.title} · 第 ${hit.page} 页/章`,
          subtitle: hit.snippet,
          page: hit.page,
          run: async locateOnly => {
            const full = await client.book(hit.bookId);
            if (locateOnly) onLocateBook(full);
            else await onReadBook(full, hit.page);
          },
        }));
        items = [...buildLocalItems(input.value), ...ftsItems];
        renderList();
      } catch {
        // Offline/static preview skips remote FTS silently
      }
    }, 180);
  }

  function open() {
    if (dialog.open) return;
    onOpen();
    input.value = '';
    dialog.showModal();
    refresh();
    input.focus({ preventScroll: true });
  }

  function close() {
    if (!dialog.open) return;
    clearTimeout(ftsTimer);
    ++ftsGen;
    dialog.close();
    onClose();
  }

  input.addEventListener('input', refresh);
  input.addEventListener('keydown', e => {
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
      return;
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (items.length) { selectedIndex = (selectedIndex + 1) % items.length; syncSelection(); }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (items.length) { selectedIndex = (selectedIndex - 1 + items.length) % items.length; syncSelection(); }
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const chosen = items[selectedIndex];
      if (!chosen) return;
      close();
      void chosen.run(e.shiftKey);
    }
  });
  dialog.addEventListener('cancel', e => { e.preventDefault(); close(); });
  dialog.addEventListener('click', e => { if (e.target === dialog) close(); });

  return {
    open,
    close,
    get active() { return dialog.open; },
  };
}
