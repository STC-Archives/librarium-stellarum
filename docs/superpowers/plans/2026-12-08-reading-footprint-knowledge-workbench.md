# 阅读足迹与知识沉淀工作台实施计划（Sub-project A）

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 为 Stellar Library 补齐无感阅读时长统计（按日/按书/12周热力图/连读天数）与批注标签归类、书摘回顾抽卡闭环。

**Architecture:** 后端在 `server/store.ts` 增加 `reading_daily` 表与 `annotations` 的 `tags_json`/`reviewed_at` 迁移列，通过 `server/library.ts` 与 `server/http.ts` 暴露阅读时长上报、统计汇总、标签检索/导出及书摘回顾 API；前端新增无感 `reading-tracker.ts` 接入 PDF 与 EPUB 阅读器，升级 `note-dialog.ts` 支持标签编辑，并在 `library-panel.ts` 顶部集成「藏书与检索｜阅读足迹｜书摘回顾」三视图。

**Tech Stack:** TypeScript 7.0 (`erasableSyntaxOnly` on server), Node.js `>=24` (`node:sqlite`, `node:test`), Vite 8, 原生 DOM & CSS Grid。

---

## 文件职责切分
- `library-contract.ts` — 共享类型：`ReadingTimeReport`、`ReadingStatsSummary`、`AnnotationReviewResult`、`Annotation` / `AnnotationHit` 的 `tags` 与 `reviewedAt`。
- `server/store.ts` — `reading_daily` 表与 `annotations` 列迁移、标签规范化存储、日统计/streak 聚合、按标签过滤/统计、回顾抽卡与标记已重温。
- `server/library.ts` — 参数校验（`day`、`seconds` 钳制、标签规范化）、`exportNotesMarkdown` 标签过滤与输出、统计与回顾业务封装。
- `server/http.ts` — 新路由 `/api/reading/stats`、`/api/annotations/review`、`/api/books/:id/reading-time`、`/api/books/:id/annotations/:annId/review` 及 `/api/annotations` / `/api/notes/export` 的 `tag` 参数。
- `library-client.ts` — 新增对应客户端方法与 `recordReadingTime(..., keepalive)`。
- `reading-tracker.ts`（新建）— 无感活跃计时器（可见性 + 60s 交互闲置检测 + 30s 批量 flush + `pagehide` keepalive）。
- `note-dialog.ts` — 新增标签输入与历史高频标签快选芯片。
- `reader.ts`、`reader-text-layer.ts`、`reader-epub.ts` — 接入 `reading-tracker` 与批注 `tags` 传递/渲染。
- `library-panel.ts`、`library-panel.css` — 顶层三视图切换（「藏书与检索｜阅读足迹｜书摘回顾」）、12 周热力图、排行、标签筛选条、书摘抽卡与已重温交互。
- `tests/library.test.ts` — 后端统计、streak、标签规范化/过滤/导出、回顾排序与重温的完整回归测试。

---

### Task 1: 共享契约扩展（`library-contract.ts`）

**Files:**
- Modify: `library-contract.ts:138-193`

- [ ] **Step 1: 在 `library-contract.ts` 中扩展 `Annotation` 相关类型并新增阅读统计/回顾契约**

在 `Annotation`（`library-contract.ts:138-159`）与 `AnnotationSearchResult`（`175-193`）处更新并追加：

```ts
export type Annotation = {
  id: string;
  bookId: string;
  page: number;
  rects: HighlightRect[];
  quote: string;
  note: string;
  color: AnnotationColor;
  tags: string[];
  reviewedAt?: string;
  createdAt: string;
  updatedAt: string;
};
export type AnnotationCreate = {
  page: number;
  rects: HighlightRect[];
  quote: string;
  note?: string;
  color?: AnnotationColor;
  tags?: string[];
};
export type AnnotationUpdate = {
  note?: string;
  color?: AnnotationColor;
  tags?: string[];
};

export type TagCount = {
  tag: string;
  count: number;
};

export type AnnotationHit = {
  id: string;
  bookId: string;
  title: string;
  author: string;
  collection: string;
  format: DocumentFormat;
  coverUrl: string;
  page: number;
  quote: string;
  note: string;
  color: AnnotationColor;
  tags: string[];
  reviewedAt?: string;
  createdAt: string;
  updatedAt: string;
};
export type AnnotationSearchResult = {
  items: AnnotationHit[];
  availableTags: TagCount[];
};

export type AnnotationReviewResult = {
  items: AnnotationHit[];
  totalMatching: number;
  reviewedToday: number;
};

export type ReadingTimeReport = {
  day: string;
  seconds: number;
  pagesTurned?: number;
};

export type ReadingTimeAck = {
  ok: true;
  day: string;
  totalBookSeconds: number;
};

export type ReadingDailyEntry = {
  day: string;
  seconds: number;
  pagesTurned: number;
};

export type ReadingTopBook = {
  bookId: string;
  title: string;
  author: string;
  format: DocumentFormat;
  coverUrl: string;
  totalSeconds: number;
  lastReadDay: string;
  currentPage?: number;
  pageCount: number;
};

export type ReadingStatsSummary = {
  today: string;
  todaySeconds: number;
  weekSeconds: number;
  totalSeconds: number;
  totalPagesTurned: number;
  currentStreakDays: number;
  longestStreakDays: number;
  activeBooks: number;
  finishedBooks: number;
  daily: ReadingDailyEntry[];
  topBooks: ReadingTopBook[];
};
```

- [ ] **Step 2: 运行类型检查确认报错位置仅在尚未适配的实现文件**

Run: `npm run typecheck`
Expected: 提示 `server/store.ts`、`reader.ts` 等缺少 `tags` / `availableTags`（将在后续任务补齐）。

---

### Task 2: SQLite 存储层演进与统计/标签/回顾查询（`server/store.ts`）

**Files:**
- Modify: `server/store.ts:1-40, 210-245, 620-670, 791-845`
- Test: `tests/library.test.ts`

- [ ] **Step 1: 先在 `tests/library.test.ts` 编写覆盖新契约的失败测试**

在 `tests/library.test.ts` 末尾追加两个独立测试用例（使用 `isolated(...)` 与 `json(...)` helper）：

```ts
test('Reading time tracking aggregates daily minutes, computes streaks, and cascades on delete', async () => {
  await isolated(async app => {
    const job = await upload(app, 'cosmos.pdf', sample);
    assert.equal(job.status, 'ready');
    const bookId = job.bookId!;
    await json<LibraryBook>(app, `/api/books/${bookId}`, 'PATCH', { published: true });

    // 模拟连续三天：前天 120s、昨天 300s、今天 90s + 超限裁剪 999 -> 600
    await json(app, `/api/books/${bookId}/reading-time`, 'POST', { day: '2026-12-06', seconds: 120, pagesTurned: 4 });
    await json(app, `/api/books/${bookId}/reading-time`, 'POST', { day: '2026-12-07', seconds: 300, pagesTurned: 10 });
    const ack = await json<{ ok: boolean; totalBookSeconds: number }>(
      app,
      `/api/books/${bookId}/reading-time`,
      'POST',
      { day: '2026-12-08', seconds: 999, pagesTurned: 5 },
    );
    assert.equal(ack.ok, true);
    assert.equal(ack.totalBookSeconds, 1020); // 120 + 300 + 600

    const stats = await json<ReadingStatsSummary>(app, '/api/reading/stats?days=14&today=2026-12-08');
    assert.equal(stats.todaySeconds, 600);
    assert.equal(stats.weekSeconds, 1020);
    assert.equal(stats.totalSeconds, 1020);
    assert.equal(stats.totalPagesTurned, 19);
    assert.equal(stats.currentStreakDays, 3);
    assert.equal(stats.longestStreakDays, 3);
    assert.equal(stats.daily.length, 14);
    assert.equal(stats.topBooks[0]?.bookId, bookId);

    // 若今天未读但昨天读过，连读天数仍保留为 2
    const statsNextDay = await json<ReadingStatsSummary>(app, '/api/reading/stats?days=14&today=2026-12-09');
    assert.equal(statsNextDay.todaySeconds, 0);
    assert.equal(statsNextDay.currentStreakDays, 3);
  });
});

test('Annotation tags normalize, filter, export to Markdown, and power review queue', async () => {
  await isolated(async app => {
    const job = await upload(app, 'notes.epub', makeSampleEpub(false));
    assert.equal(job.status, 'ready');
    const bookId = job.bookId!;
    await json<LibraryBook>(app, `/api/books/${bookId}`, 'PATCH', { published: true });

    const a1 = await json<Annotation>(app, `/api/books/${bookId}/annotations`, 'POST', {
      page: 1,
      rects: [{ x: 0, y: 0, w: 1, h: 0.04 }],
      quote: '群星在静默中运转。',
      note: '开篇意象',
      color: 'gold',
      tags: ['#宇宙学', ' 哲学 ', '宇宙学', 'Philosophy'],
    });
    assert.deepEqual(a1.tags, ['宇宙学', '哲学', 'philosophy']);

    const a2 = await json<Annotation>(app, `/api/books/${bookId}/annotations`, 'POST', {
      page: 2,
      rects: [{ x: 0, y: 0, w: 1, h: 0.04 }],
      quote: '观测者改变了测量结果。',
      note: '',
      color: 'cyan',
      tags: ['量子'],
    });

    const filtered = await json<AnnotationSearchResult>(app, `/api/annotations?tag=${encodeURIComponent('宇宙学')}`);
    assert.equal(filtered.items.length, 1);
    assert.equal(filtered.items[0].id, a1.id);
    assert.ok(filtered.availableTags.some(t => t.tag === '宇宙学' && t.count === 1));

    const mdResp = await fetch(`${app.base}/api/notes/export?tag=${encodeURIComponent('宇宙学')}`);
    assert.equal(mdResp.status, 200);
    const md = await mdResp.text();
    assert.match(md, /群星在静默中运转/u);
    assert.doesNotMatch(md, /观测者改变了测量结果/u);
    assert.match(md, /`#宇宙学`/u);

    const review1 = await json<AnnotationReviewResult>(app, '/api/annotations/review?limit=1&today=2026-12-08');
    assert.equal(review1.items.length, 1);
    assert.equal(review1.totalMatching, 2);
    assert.equal(review1.reviewedToday, 0);

    const reviewed = await json<Annotation>(app, `/api/books/${bookId}/annotations/${a1.id}/review`, 'POST', {});
    assert.ok(reviewed.reviewedAt);

    // a1 已重温，下一次抽卡应优先未重温的 a2
    const review2 = await json<AnnotationReviewResult>(app, '/api/annotations/review?limit=1&today=2026-12-08');
    assert.equal(review2.items[0]?.id, a2.id);
    assert.equal(review2.reviewedToday, 1);
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `npm run typecheck`
Expected: FAIL，尚未实现新类型与路由。

- [ ] **Step 3: 在 `server/store.ts` 中新增迁移、标签规范化与统计/回顾方法**

1. 在顶部导入 `ReadingDailyEntry`, `ReadingStatsSummary`, `ReadingTopBook`, `TagCount` 等类型。
2. 在 `LibraryStore` 构造函数 `this.#db.exec(...)` 中增加 `reading_daily` 建表与索引，并在 `versions` 列迁移之后追加 `annotations` 列迁移：

```ts
const annCols = (this.#db.prepare('PRAGMA table_info(annotations)').all() as SqlRow[]).map(row => text(row, 'name'));
if (!annCols.includes('tags_json')) {
  this.#db.exec("ALTER TABLE annotations ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'");
}
if (!annCols.includes('reviewed_at')) {
  this.#db.exec('ALTER TABLE annotations ADD COLUMN reviewed_at TEXT');
}
```

3. 新增纯函数工具：
- `normalizeTags(raw: unknown): string[]`：处理数组或非数组输入，trim、去前导 `#`、压缩空白、小写、去重、单条最多 8 个、单标签截断 24 字符。
- `parseTagsJson(raw: string): string[]`：安全 `JSON.parse` 兜底 `[]`。
- `shiftIsoDay(day: string, deltaDays: number): string`：基于 `Date.UTC(y, m - 1, d + deltaDays)` 输出 `YYYY-MM-DD`。

4. 更新 `listAnnotations`、`createAnnotation`、`updateAnnotation`、`listAllAnnotations` 返回 `tags` 与 `reviewedAt`，并在 `listAllAnnotations` 支持 `tag?: string` 过滤。
5. 新增 `tagCounts(publishedOnly: boolean): TagCount[]`：遍历可见批注 `tags_json` 统计频次（`count DESC, tag ASC`）。
6. 新增 `recordReadingTime(bookId: string, day: string, seconds: number, pagesTurned: number): number`（`INSERT ... ON CONFLICT DO UPDATE` 并返回该书累计秒数）。
7. 新增 `readingStats(days: number, today: string): ReadingStatsSummary`：
   - 查询近 `days` 天每日合计、全部历史有阅读日期集合（计算 `currentStreakDays` 与 `longestStreakDays`）、`activeBooks` / `finishedBooks`、以及 `topBooks`（前 8 本）。
8. 新增 `reviewAnnotations(options: { limit: number; tag: string; excludeIds: string[]; today: string }): { items: AnnotationHit[]; totalMatching: number; reviewedToday: number }` 与 `markAnnotationReviewed(bookId: string, annotationId: string): Annotation | undefined`。

- [ ] **Step 4: 在 `server/library.ts` 中暴露方法并更新 `exportNotesMarkdown(bookId?: string, tag?: string)`**

- `recordReadingTime(bookId, body)`：校验 `day`（`/^\d{4}-\d{2}-\d{2}$/u`）、`seconds` 钳制 `[1, 600]`、`pagesTurned` 钳制 `[0, 500]`。
- `getReadingStats(days, today)`：校验 `days` 钳制 `[7, 365]`，若未传 `today` 则取本地日期 `localTodayIso()`。
- `createAnnotation` / `updateAnnotation`：透传并规范化 `tags`。
- `searchAnnotations`：透传 `tag`，附带 `availableTags`。
- `reviewAnnotations` / `markAnnotationReviewed`：参数校验并委托 `#store`。
- `exportNotesMarkdown(bookId?: string, tag?: string)`：若传入 `tag`，只保留含该规范化标签的批注，并在有标签时于笔记行输出 `` `标签：#a #b` ``。

- [ ] **Step 5: 在 `server/http.ts` 与 `library-client.ts` 中接入全部新路由**

`server/http.ts` 新增路由：
- `GET /api/reading/stats`
- `GET /api/annotations/review`
- `POST /api/books/:id/reading-time`
- `POST /api/books/:id/annotations/:annId/review`
- 更新 `GET /api/annotations` 与 `GET /api/notes/export` 读取 `url.searchParams.get('tag')`。

`library-client.ts` 新增：
- `recordReadingTime(id, report, keepalive = false)`（在 `request` 中支持 `keepalive`）
- `readingStats(days = 84)`（自动附带客户端本地 `today`）
- `allAnnotations({ q, color, collection, tag })`
- `reviewAnnotations({ limit, tag, exclude })`（自动附带 `today`）
- `markAnnotationReviewed(bookId, annotationId)`
- `exportNotesMarkdown(bookId?: string, tag?: string)`

- [ ] **Step 6: 运行类型检查与后端测试**

Run: `npm run typecheck && npm run test:library`
Expected: 先补齐 `reader.ts` 构造本地 fallback `Annotation` 的 `tags: []` 后，`typecheck` 与 `test:library` 全部 PASS。

---

### Task 3: 无感阅读追踪器（`reading-tracker.ts`）与双阅读器接入

**Files:**
- Create: `reading-tracker.ts`
- Modify: `reader.ts`
- Modify: `reader-epub.ts`

- [ ] **Step 1: 创建 `reading-tracker.ts`**

实现 `createReadingTracker(client: LibraryClient)`：
- 内部维护 `activeBookId: string | null`、`pendingSeconds = 0`、`pendingPages = 0`、`lastActivityAt = 0`、`lastTickAt = 0`。
- `start(bookId?: string)`：若切换书籍先 `void flush(true)`；若 `bookId` 有效则绑定监听（`pointerdown`、`wheel`、`keydown`、`visibilitychange`、`pagehide`）并启动 1000ms 定时器。
- 每秒 tick：仅当 `!document.hidden` 且 `Date.now() - lastActivityAt <= 60_000` 时，累加 `Math.min(5, Math.max(0, Math.round((now - lastTickAt) / 1000)))` 到 `pendingSeconds`；每累计 ≥ 30s 自动 `void flush(false)`。
- `recordPageTurn()`：刷新 `lastActivityAt` 并 `pendingPages += 1`。
- `stop()`：先 `void flush(true)`，再解绑事件并清零状态。
- 导出 `localDateKey(date = new Date()): string`（格式化本地 `YYYY-MM-DD`）。

- [ ] **Step 2: 接入 `reader.ts`（PDF）与 `reader-epub.ts`（EPUB）**

- 在 `reader.ts` 中：实例化 `const readingTracker = createReadingTracker(libraryClient);`；在 `open()` 成功加载后调用 `readingTracker.start(documentSource.bookId)`；在翻页完成 `commit()`（非首次打开）调用 `readingTracker.recordPageTurn()`；在 `close()` 中调用 `readingTracker.stop()`。
- 在 `reader-epub.ts` 中：实例化 `const readingTracker = createReadingTracker(client);`；在 `open()` 成功加载后调用 `readingTracker.start(book.id)`；在 `showChapter()` 切换章节时调用 `readingTracker.recordPageTurn()`；在 `close()` 中调用 `readingTracker.stop()`。

---

### Task 4: 批注标签交互升级（`note-dialog.ts` + PDF/EPUB 阅读器）

**Files:**
- Modify: `note-dialog.ts`
- Modify: `reader-text-layer.ts`
- Modify: `reader.ts`
- Modify: `reader-epub.ts`
- Modify: `style.css`

- [ ] **Step 1: 升级 `note-dialog.ts`**

- `NoteDialogResult` 的 `save` 分支新增 `tags: string[]`。
- `openNoteDialog` 入参新增 `tags?: string[]`、`suggestedTags?: string[]`。
- 弹窗内增加 `<input id="note-dialog-tags" type="text" placeholder="标签（逗号或空格分隔，如：宇宙学 哲学）" />` 与 `#note-dialog-tag-chips` 快选芯片区。
- 解析输入为规范化标签数组（trim、去 `#`、小写、去重、最多 8 个），点击芯片切换标签的增删并同步输入框。

- [ ] **Step 2: 升级 `reader-text-layer.ts`、`reader.ts`、`reader-epub.ts`**

- `onCreateAnnotation` 回调签名新增 `tags: string[]`；`onUpdateAnnotation` 回调签名新增 `tags?: string[]`。
- `reader.ts` 与 `reader-epub.ts` 收集当前书已有标签作为 `suggestedTags` 传入 `openNoteDialog`，保存/编辑时透传 `tags` 到后端，并在侧边栏 `.reader-note-card` 中渲染 `.reader-note-tags` 芯片。

---

### Task 5: 工作台三大视图（「藏书与检索｜阅读足迹｜书摘回顾」）

**Files:**
- Modify: `library-panel.ts`
- Modify: `library-panel.css`

- [ ] **Step 1: 在 `library-panel.ts` 顶部加入模式标签栏**

在 `#library-stats` 下方插入：
```html
<div class="library-tabs" role="tablist" aria-label="工作台视图">
  <button id="library-tab-catalog" type="button" role="tab" aria-selected="true" data-tab="catalog">藏书与检索</button>
  <button id="library-tab-stats" type="button" role="tab" aria-selected="false" data-tab="stats">阅读足迹</button>
  <button id="library-tab-review" type="button" role="tab" aria-selected="false" data-tab="review">书摘回顾</button>
</div>
```

- [ ] **Step 2: 增强「藏书与检索」下的书摘标签筛选**

- 当 `scope === 'notes'` 时显示标签芯片条 `#library-tag-bar`（默认「全部标签」+ `availableTags`），点击标签实时带 `tag` 参数刷新列表。
- 顶部「导出全库书摘 ↓」按钮在选中标签时改为「导出当前标签书摘 ↓」，并调用 `client.exportNotesMarkdown(undefined, activeTag)`。
- 每张书摘卡片渲染 `tags` 芯片（点击芯片可直接按该标签过滤）。

- [ ] **Step 3: 实现「阅读足迹」视图**

- 调用 `client.readingStats(84)`，渲染：
  1. 4 张指标卡：今日阅读（`XX 分钟`）、近 7 天阅读、累计时长与翻页数、当前连读天数（`Streak`）与完读册数。
  2. 12 周阅读热力图（7 行 × 12 列 CSS Grid，5 档星穹暖金透明度，格子含 `title` / `aria-label`）。
  3. 单书阅读时长排行（封面、书名、累计时长、当前页/总页数进度条，点击直接 `choose(bookId, currentPage)` 继续阅读）。
  4. 无阅读记录时显示友好空态与返回「藏书与检索」按钮。

- [ ] **Step 4: 实现「书摘回顾」视图**

- 顶部栏：标签过滤 `<select>`、「换一批」按钮、「今日已重温 N 条」徽章。
- 调用 `client.reviewAnnotations({ limit: 5, tag, exclude })` 渲染至多 5 张大字号回顾卡片，每张带：
  - **已重温**：调用 `client.markAnnotationReviewed(item.bookId, item.id)`，更新今日重温计数并柔和移出/补位。
  - **编辑**：弹出 `openNoteDialog`（含 `note` 与 `tags`），保存后原地更新卡片并调用 `client.updateAnnotation`。
  - **直达原页**：调用 `choose(item.bookId, item.page)` 关闭工作台并跳转至对应页码/章节。

- [ ] **Step 5: 在 `library-panel.css` 添加标签栏、热力图、标签芯片与回顾卡片样式**

保持星穹档案馆现有的深海夜空底色与暖金点缀体系，确保在桌面与窄屏（`<720px`）下均有良好响应式布局。

---

### Task 6: 全面验证与提交

- [ ] **Step 1: 运行静态类型检查与生产构建**

Run: `npm run typecheck && npm run build`
Expected: `typecheck` 零错误，`build` 零 `>500 kB` chunk 警告。

- [ ] **Step 2: 运行后端测试与 Playwright 场景测试**

Run: `npm run test:library && npm test`
Expected: `test:library` 与 `check_scene.py` 全部通过。

- [ ] **Step 3: 真实浏览器端到端交互验证**

启动真实服务，使用 Playwright 打开主页 → 打开书库工作台 → 切换「藏书与检索 / 阅读足迹 / 书摘回顾」三个标签页 → 打开一本书验证阅读与批注弹窗标签输入 → 确认热力图、排行与回顾卡片无控制台报错、布局正常。

- [ ] **Step 4: 提交代码**

使用 `commit.draft()` 分批或整洁提交代码变更。
