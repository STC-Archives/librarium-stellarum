# 阅读足迹与知识沉淀工作台设计规格（Sub-project A）

> 日期：2026-12-08  
> 适用范围：Stellar Library（星穹档案馆）第一轮体验打磨与核心功能深化（Sub-project A）

## 1. 目标与边界

### 目标
在现有单书阅读（PDF 3D/精读、EPUB 重排/3D）与四色高亮笔记的基础上，补齐**无感阅读足迹统计**与**轻量知识沉淀闭环**，使 Stellar Library 从“可读可搜的数字书架”升级为“有持续阅读反馈、可按主题沉淀并反复唤醒书摘的个人书房”。

### 产品约束与非目标
- **入口统一**：所有统计与回顾功能融入现有 `#library-panel`（「我的书库 · 阅读工作台」），不新增顶层 HUD 按钮或独立全屏入口。
- **零打扰采集**：仅做无感自动阅读计时，不加入番茄钟或强制打卡提醒；任何网络或统计上报异常绝不阻塞阅读。
- **温和复盘**：书摘回顾采用“未回顾 / 最久未回顾优先 + 换一批 / 已重温”的轻抽卡机制，不引入 SM-2 间隔重复算法或待办队列压力。
- **零新依赖**：保持原生 DOM + Node `node:sqlite` + TypeScript，不引入外部图表库或状态管理框架。

---

## 2. 数据模型演进（`server/store.ts`）

所有结构变更在 `LibraryStore` 初始化时幂等迁移，完全向后兼容既有 `~/.stellar-library/library.db`。

### 2.1 新增表：`reading_daily`
按“本地日期 × 书籍”聚合每日阅读增量，避免高频写入明细流水表：

```sql
CREATE TABLE IF NOT EXISTS reading_daily (
  day TEXT NOT NULL,           -- 本地日期 YYYY-MM-DD
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  seconds INTEGER NOT NULL DEFAULT 0 CHECK (seconds >= 0),
  pages_turned INTEGER NOT NULL DEFAULT 0 CHECK (pages_turned >= 0),
  updated_at TEXT NOT NULL,
  PRIMARY KEY (day, book_id)
) STRICT;

CREATE INDEX IF NOT EXISTS reading_daily_book ON reading_daily(book_id, day DESC);
CREATE INDEX IF NOT EXISTS reading_daily_day ON reading_daily(day DESC);
```

### 2.2 扩展表：`annotations`
启动时通过 `PRAGMA table_info(annotations)` 检查并幂等追加两列：
- `tags_json TEXT NOT NULL DEFAULT '[]'`：规范化标签 JSON 字符串数组。
- `reviewed_at TEXT`：可空 ISO-8601 时间戳，记录最近一次点击「已重温」的时间。

### 2.3 标签规范化不变量
服务端与客户端共用同一套规范化规则（由服务端作为最终事实来源强制执行）：
1. 对每项执行 `trim()`，剥离前导 `#` 字符，将内部连续空白压缩为单个空格，转为小写（`toLowerCase()`）。
2. 过滤空字符串，按首次出现顺序去重。
3. 单条批注最多保留 **8** 个标签；单个标签最长 **24** 个字符（超长截断）。

---

## 3. API 契约扩展（`library-contract.ts` / `server/http.ts` / `server/library.ts`）

### 3.1 阅读时长上报与统计
1. **`POST /api/books/:id/reading-time`**（需会话令牌）
   - 请求体：`{ day: string; seconds: number; pagesTurned?: number }`
   - 校验：`day` 匹配 `/^\d{4}-\d{2}-\d{2}$/`；`seconds` 取整并钳制到 `[1, 600]`（防止系统休眠时钟跳变导致异常大值）；`pagesTurned` 取整并钳制到 `[0, 500]`。
   - 行为：`INSERT INTO reading_daily ... ON CONFLICT(day, book_id) DO UPDATE SET seconds = seconds + excluded.seconds, pages_turned = pages_turned + excluded.pages_turned, updated_at = excluded.updated_at`。
   - 返回：`{ ok: true; day: string; totalBookSeconds: number }`。

2. **`GET /api/reading/stats?days=84&today=YYYY-MM-DD`**
   - 参数：`days` 默认 `84`（12 周，钳制 `[7, 365]`）；`today` 可选（客户端传入本地日期 `YYYY-MM-DD`，缺省则由服务端当前日期兜底，确保热力图和连读天数按用户本地自然日计算）。
   - 返回 `ReadingStatsSummary`：
     - `todaySeconds: number`
     - `weekSeconds: number`（近 7 天，含今天）
     - `totalSeconds: number`
    - `totalPagesTurned: number`
     - `currentStreakDays: number`（从 `today` 往前连续有阅读记录的天数；若今天尚未阅读但昨天有，则从昨天起算）
     - `longestStreakDays: number`
     - `activeBooks: number`（有阅读进度且未读完的已上架书籍数）
     - `finishedBooks: number`（当前页 ≥ 总页数且总页数 > 0 的已上架书籍数）
     - `daily: Array<{ day: string; seconds: number; pagesTurned: number }>`（按日期升序，补齐近 `days` 天）
     - `topBooks: Array<{ bookId: string; title: string; author: string; format: DocumentFormat; coverUrl: string; totalSeconds: number; lastReadDay: string; currentPage?: number; pageCount: number }>`（按总阅读时长降序，最多 8 本）

### 3.2 批注标签与回顾
3. **扩展 `Annotation` / `AnnotationCreate` / `AnnotationUpdate` / `AnnotationHit`**
   - `Annotation` 与 `AnnotationHit` 增加 `tags: string[]` 与 `reviewedAt?: string`。
   - `AnnotationCreate` 与 `AnnotationUpdate` 增加可选 `tags?: string[]`。
4. **扩展 `GET /api/annotations`**
   - 新增可选查询参数 `tag`（按单个规范化标签精确过滤）。
   - 响应 `AnnotationSearchResult` 增加 `availableTags: Array<{ tag: string; count: number }>`（按频次降序、标签名升序，反映全库已上架书籍批注中出现的所有标签）。
5. **扩展 `GET /api/notes/export`**
   - 新增可选查询参数 `tag`，按标签过滤导出的批注；Markdown 导出中若批注含标签，则在元信息行输出 `` `#tag1` `#tag2` ``。
6. **新增 `GET /api/annotations/review?limit=5&tag=&exclude=id1,id2&today=YYYY-MM-DD`**
   - 从已上架书籍批注中抽取最多 `limit`（默认 5，上限 20）条回顾卡片：
     - 排序策略：`reviewed_at IS NULL` 优先于已回顾；已回顾按 `reviewed_at ASC`（最久未回顾优先）；为避免每次顺序僵化，在候选池（前 `limit * 4` 条）内随机洗牌后取前 `limit` 条。
     - 支持 `tag` 过滤与 `exclude` 排除当前屏幕已展示的 ID（用于「换一批」）。
   - 返回：`{ items: AnnotationHit[]; totalMatching: number; reviewedToday: number }`（`reviewedToday` 按客户端传入 `today` 或服务端当日计算）。
7. **新增 `POST /api/books/:bookId/annotations/:annotationId/review`**（需会话令牌）
   - 将对应批注的 `reviewed_at` 设为当前 ISO 时间，返回更新后的 `Annotation`。

---

## 4. 无感阅读追踪器（`reading-tracker.ts`）

新建独立前端模块 `reading-tracker.ts`，供 `reader.ts`（PDF）与 `reader-epub.ts`（EPUB）共同接入：

- **公开接口**：
  ```ts
  export interface ReadingTracker {
    start(bookId: string | undefined): void;
    recordPageTurn(): void;
    flush(): Promise<void>;
    stop(): void;
  }
  ```
- **计时规则**：
  - 仅在 `bookId` 存在、且 `document.visibilityState === 'visible'`、且距上次用户活跃事件（`pointerdown`、`wheel`、`keydown`、`recordPageTurn()`）不超过 **60 秒** 时累计秒数。
  - 使用 `1000ms` 节拍器或时间戳差分累计（仅累计单次 tick ≤ 5s 的有效活跃时长，避免休眠唤醒误差）。
- **上报策略**：
  - 每 30 秒检查一次待上报增量：若 `pendingSeconds >= 2` 或 `pendingPages > 0`，调用 `LibraryClient.recordReadingTime(bookId, { day: localDateKey(), seconds, pagesTurned })`。
  - 发生 `stop()`（关闭阅读器/切换书籍）、`visibilitychange` 切为隐藏、或 `pagehide` 事件时，立即以 `keepalive: true` flush 剩余增量。
  - 上报失败时仅静默丢弃或合入下一次重试（不超过上限），绝不弹窗或影响阅读状态。

---

## 5. 前端交互与工作台三大视图

### 5.1 批注标签交互（`note-dialog.ts` / `reader.ts` / `reader-epub.ts`）
- `openNoteDialog()` 新增可选入参 `tags?: string[]`、`suggestedTags?: string[]`，返回值 `save` 分支扩展为 `{ action: 'save'; note: string; color: AnnotationColor; tags: string[] }`。
- 对话框内新增「标签」输入行（支持逗号/空格分隔输入，例如 `宇宙学, 哲学`），下方展示至多 8 个高频历史标签芯片，点击即可切换追加/移除。
- PDF 侧边栏（`reader.ts`）与 EPUB 侧边栏（`reader-epub.ts`）的批注卡片在笔记下方渲染 `#tag` 芯片，点击编辑时透传已有 `tags` 与可选建议标签。

### 5.2 工作台顶层模式切换（`library-panel.ts` / `library-panel.css`）
在 `#library-stats` 下方新增原生无障碍标签栏（`role="tablist"`）：
1. **藏书与检索**（默认，保持现有全部能力）
   - 在 `scope === 'notes'`（「我的划线与书摘」）时显示标签筛选芯片条（`全部标签` + 高频标签列表）。
   - 选中标签后实时过滤结果，且顶部「导出全库书摘 ↓」按钮文案自动同步为「导出当前标签书摘 ↓」并透传 `tag` 参数。
2. **阅读足迹**
   - **关键指标条（4 卡）**：今日阅读（分钟）、近 7 天阅读、累计时长与翻页数、当前连读天数（Streak）与完读册数。
   - **12 周阅读热力图**：纯 CSS Grid（7 行 × 12 列），按阅读时长分为 5 档星穹暖金色阶（0 / 1–9m / 10–29m / 30–59m / 60m+），每个格子带 `title` 与 `aria-label`（日期 + 分钟数 + 翻页数）。
   - **单书阅读时长排行**：展示 Top 8 书籍封面缩略图、书名、累计时长与进度条，点击直接打开该书继续阅读。
   - **空态**：尚无阅读记录时给出简明引导与一键回到「藏书与检索」按钮。
3. **书摘回顾**
   - **顶部控制栏**：标签下拉/芯片限定回顾范围、「换一批」按钮、「今日已重温 N 条」计数。
   - **书摘卡片流（至多 5 张）**：按批注颜色带左侧色标条，展示原文摘录、个人笔记、`#tag` 芯片、书名与页码/章节，以及上次重温时间。
   - **卡片动作**：
     - **已重温**：调用 review API，卡片标记已重温并柔和移出，更新「今日已重温」计数。
     - **编辑**：弹出 `openNoteDialog` 直接修改颜色、笔记与标签，保存后原地刷新卡片。
     - **直达原页**：关闭工作台并调用 `onRead(book, trigger, item.page)` 跳至对应书页。
   - **空态**：全库暂无高亮批注时，引导用户在 PDF/EPUB 中划选文字创建书摘。

---

## 6. 错误处理与验证方案

### 错误处理
- `reading-time` 上报静默容错；非法 `day` 或负数由服务端返回 `400`。
- 工作台切换「阅读足迹」或「书摘回顾」时采用递增 generation 令牌防竞态覆盖；API 失败时在面板状态栏显示清晰中文错误提示并提供刷新重试。

### 验证清单
1. **后端回归测试（`tests/library.test.ts`）**：
   - `reading_daily` 同日同书累加、单次 600s 上限钳制、跨天 `currentStreakDays` / `longestStreakDays` 计算（含今日未读但昨日已读边界）、删书级联清理。
   - `annotations.tags` 规范化（去 `#`、小写、去重、最多 8 个）、按 `tag` 过滤与 `availableTags` 统计、`GET /api/notes/export?tag=...` 输出格式。
   - `GET /api/annotations/review` 未回顾优先排序、`exclude` 去重、`POST .../review` 更新 `reviewed_at` 与 `reviewedToday` 计数。
2. **静态与构建验证**：`npm run typecheck`（双 `tsconfig`）、`npm run build`（0 >500kB chunk 警告）。
3. **端到端交互验证**：启动真实应用，在浏览器中验证工作台三视图切换、PDF/EPUB 批注打标签、按标签筛选、书摘回顾「已重温」与直达原页、以及阅读时长累计显示。
