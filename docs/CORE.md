# 核心产品与架构规范

> 本文定义 Stellar Library（星穹档案馆）的内容边界、资源准入、本机书库数据契约与阅读交互不变量。安装、命令与日常操作见 [README](../README.md)。

## 一、产品目标与边界

**在一座可第一人称自由探索的三层星穹档案馆里，管理个人数字藏书并在立体或精读书页上流畅阅读真实 PDF 与 EPUB。**

- **核心闭环**：导入/整理个人 PDF 与 EPUB → 在三层档案馆漫游、书架取书、入座或打开书库检索 → 3D 翻页 / 2D 精读 / EPUB 重排阅读 → 选字高亮、记录笔记、跨书全文检索 → 关闭后无缝回到原空间位置。
- **架构边界**：前端保持原生 DOM + Three.js + Vite 多页应用（`index.html` 与 `admin.html`）；后端采用 Node.js (`>=24`) 原生 TypeScript HTTP 服务 + `node:sqlite` + 仓库外磁盘存储。
- **非目标**：不建设多用户账号、云端同步、公开外网分享、任意远程 URL 抓取或内置 OCR 引擎；3D 空间音效、钢琴背景音乐与漫游交互均独立于阅读核心，任何辅助模块异常不得阻塞阅读。

## 二、内容分层与静态资产准入

| 内容层 | 位置与归属 | 准入与行为准则 |
| --- | --- | --- |
| 公开静态示例与资产 | `public/books/`、`public/music/`、`public/assets/` | 随仓库分发，必须具备明确可再分发许可并附同目录 `RIGHTS.md` / `*.rights.md` |
| 锁定运行时支持文件 | `public/pdfjs/`、`public/vendor/draco/` | 由 `scripts/copy-pdf-assets.mjs` 从锁定 npm 包复制，严禁手改或运行时依赖外部 CDN |
| 第三方字体源码与通知 | `public/vendor/` | 随站点保留 PDF.js 标准字体（Liberation Sans 1.07.4 / GPLv2 + 字体例外）源码包与依赖许可说明 |
| 个人私有书库 | `~/.stellar-library/`（或 `STELLAR_DATA_DIR`） | 仅保存在用户本机磁盘，经 `127.0.0.1` API 访问；绝不写入 Git、`public/` 或 `dist/` |

### 内置公开资源记录

- **示例中文 PDF**：`public/books/zh-0087_read.pdf`（《我喜欢看书》，Letta Machoga 著，10 页，CC BY 3.0），权利记录见 [public/books/zh-0087_read.rights.md](../public/books/zh-0087_read.rights.md)。
- **钢琴声景**：`public/music/meditation-01.mp3` 与 `meditation-02.mp3`（Kevin MacLeod，CC BY 4.0，原始字节未转码），作品/录音哈希与许可全文见 [public/music/RIGHTS.md](../public/music/RIGHTS.md)。
- **3D 建筑资产**：Blender 模块化 GLB 资产及环境贴图权利说明见 [public/assets/RIGHTS.md](../public/assets/RIGHTS.md)，装配坐标契约见 `assets-src/blender/out/full_library/INTEGRATION_CONTRACT.md`。

更新或新增任何公开静态资源时，必须分别核验原作、译文/插图与具体录音/模型文件的再分发权利，并同步更新对应权利文件。

## 三、本机个人书库契约

`library-contract.ts` 为前后端唯一共享契约，`server/store.ts` 中的 SQLite 数据库为事实来源：

- **身份、不可变存储与空间回收**：书目 UUID 与版本 UUID 独立于文件名和对象哈希。上传原件按 SHA-256 存入 `objects/` 实现去重与不可变保留；封面 WebP、PDF 按页提取文本、EPUB 章节 JSON 与安全光栅插图存入 `derived/`；未完成或失败原件留在 `incoming/` 供重试。提供 `/api/storage` 与 `/api/storage/cleanup` 在不影响当前在用版本的前提下安全回收历史替换版本与失败记录。
- **格式支持**：同时支持 `pdf`（`server/pdf-worker.ts`，`pdfjs-dist` + `@napi-rs/canvas`）与 `epub`（`server/epub-worker.ts`，章节安全清洗、内嵌 PNG/JPEG/GIF/WebP 插图与表格提取、封面生成）。
- **草稿与原子换版**：新导入书籍默认为草稿（`published: false`），支持直接预览；上架仅控制其在主馆阅读目录与实体书架槽位中的展示。上传新版本时保留旧版本可读，仅当新文件后台解析成功后才原子切换当前版本。
- **全文检索、阅读工作台与持久化**：利用 SQLite FTS5 索引提取的 PDF 页文本与 EPUB 章节文本，支持跨书全文搜索并返回命中片段与页码/章节直达跳转。阅读进度（`ReadingState`）、书签（`Bookmark`）与多色高亮笔记（`Annotation`）均按书籍持久化，支持跨书筛选（`/api/annotations`）及单书/全库 Markdown 书摘导出（`/api/notes/export`）。
- **并发、锁与回环安全**：启动时获取独占 SQLite 文件锁，防止多实例损坏同一数据目录；重启后自动清理残留临时派生文件并恢复排队任务。HTTP 层仅绑定 `127.0.0.1`，校验同源 `Host` / `Origin`，所有写请求须携带当前进程会话令牌。

## 四、3D 空间、声景与阅读交互不变量

### 1. 三层空间与第一人称控制（`sanctuary-scene.ts` / `fps-controller.ts`）

- 档案馆由 **1F 迎宾中庭（y=0）**、**2F 环形主书廊（y=5.4，15 组书架 720 册实体书槽，按集合自动分架并同步色标铭牌）** 与 **3F 穹顶观星静读区（y=10.8）** 组成，通过西/东两侧楼梯与北侧全景电梯连通；开启全息光带寻路时目标实体书自动呼吸弹出。
- 玩家移动由 `three-mesh-bvh` 胶囊体碰撞驱动，支持楼梯平滑攀爬、墙面滑动、电梯随动升降与阅览桌入座镜头过渡；指针锁定（Pointer Lock）与拖拽环顾互为后备。
- 打开书库面板、管理抽屉或进入阅读器时，立即清空移动按键并释放/暂停第一人称控制，避免后台输入残留；关闭后恢复原空间位置与朝向。
- 按需渲染循环（`render-loop.ts`）：异步加载、相机移动、动画或翻页必须调用 `invalidate()` 唤醒绘制，静止状态下不空转消耗 GPU。

### 2. PDF 3D 翻页、精读选字与有界缓存（`reader.ts` / `reader-text-layer.ts` / `pdf-pages.ts`）

- **真实页码与比例**：页码严格采用 `1..N`；双页跨页按 `[空白, 1]`、`[2, 3]` 排列，窄屏（`<900px`）自动优先单页，切换单/双页保留当前阅读锚点。严格按原页宽高比与旋转角等比排入纸面。
- **双模式与沉浸控件**：支持 **3D 立体翻页模式**（24 段弯曲纸张、正反面独立纹理与背面 UV 镜像修正、鼠标/触屏拖页、双指捏合高清重绘、翻页期间镜头固定）与 **2D 精读选字模式** 一键切换；快捷键 `H` 可隐藏上下工具栏进入沉浸模式。
- **像素级选字与高亮标注**：叠加 PDF.js v6 透明 `TextLayer`，并在 3D 与精读模式下结合 `@embedpdf/pdfium` WASM 引擎提供像素级字符框选、同行碎片矩形合并、四色高亮与批注气泡（点击已有高亮可编辑笔记或删除）；无内嵌文本层的扫描件给出明确提示，不伪造 OCR。
- **有界内存预算**：`PdfPages` 维护单串行渲染队列与双约束 LRU——最多 **6 个非空页槽位 / 48 MiB RGBA 基础像素**（单页上限 `2,097,152` 像素 / 8 MiB，无 mipmap，单边安全尺寸 `1–14400 pt`、长宽比 `≤12:1`）。切换书籍或关闭阅读器时取消在途任务、释放拥有的纹理与 Canvas 并销毁 PDF worker，不误释放主场景共享资源。
- **异常可恢复**：对 404、损坏文件、密码保护与超限页面给出清晰中文原因、重试按钮与原始文件入口，不使应用卡死。

### 3. EPUB 可重排阅读（`reader-epub.ts`）

- 独立全屏阅读层，支持星夜/羊皮纸/日间白三种主题、字号调节、目录跳转、内嵌插图与表格展示、正文中拖选文字四色高亮与批注编辑/删除、章节书签与 Markdown 书摘导出，阅读进度与标注同步写回本机 SQLite。

### 4. 声景与无障碍（`music-player.ts` / `spatial-audio.ts`）

- **钢琴声景**：全局复用单个 `HTMLAudioElement`，初次加载绝不自动请求或播放音频；仅在用户主动点击播放后按需加载 MP3。静音与音量保存在 `localStorage`，页面切入后台时自动暂停并在返回前台时仅恢复此前正在播放的状态。
- **无障碍与动画偏好**：所有交互提供可聚焦 DOM 控件、清晰标签与 `aria-live` 状态播报；系统开启 `prefers-reduced-motion` 时默认暂停环境动画并跳过翻页过渡直达终态，完整保留阅读与漫游可达性。
