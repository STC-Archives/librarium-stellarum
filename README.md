# Stellar Library · 星穹档案馆

基于 Vite 8、Three.js、TypeScript 与 Node.js (`>=24`) 原生 TypeScript 后端构建的 3D 星穹图书馆与本机个人数字书库。

在三层连通的科幻档案馆中支持第一人称漫游（楼梯、全景电梯、实体书架取书、入座静读与全息寻路），支持真实 PDF（3D 翻页 + 精读选字 + PDFium WASM 像素级选字与高亮标注）与 EPUB 可重排阅读、SQLite FTS5 跨书全文检索，以及两首 CC BY 4.0 授权钢琴声景与空间音效。

## 核心能力

| 模块 | 当前能力 |
| --- | --- |
| 三层 3D 星穹档案馆 | 1F 迎宾中庭 / 2F 环形主书廊（15 组书架共 720 实体书槽、按集合自动溢出与色标铭牌）/ 3F 穹顶观星静读区；Blender 模块化 Draco GLB 资产与 `three-mesh-bvh` 胶囊体碰撞 |
| 第一人称漫游与空间交互 | Pointer Lock / 拖拽环顾、`WASD` + `Shift` 轻跑、真实楼梯攀爬、全景电梯直达三层、入座静读、实体书架取书、全息寻路光带（目标书籍呼吸弹出）、移动端触控盘 |
| 真实 PDF 阅读 | 3D 立体翻页（单/双页、鼠标/触屏拖页、捏合与高清重绘、固定镜头）与 2D 精读模式切换；原生 TextLayer + `@embedpdf/pdfium` WASM 像素级选字、多色高亮与笔记编辑/删除、Markdown 导出、扫描件提示、沉浸模式（隐藏上下栏） |
| EPUB 阅读 | 服务端章节清洗、内嵌光栅插图与表格提取、封面生成；前端可重排阅读器（星夜/羊皮纸/日间白主题、字号、目录、四色选字高亮、批注、书签与 Markdown 导出） |
| 阅读工作台与本机书库管理 | 馆内工作台含「继续阅读」横栏、进度条、FTS5 全文检索与全库划线笔记筛选；`/admin.html` 支持全屏拖拽批量导入、元数据整理、原子换版、全库/单书 Markdown 书摘导出与冗余存储一键回收 |
| 声景与空间音效 | 两首 Kevin MacLeod CC BY 4.0 钢琴录音（单实例按需加载，不自动播放），外加脚步、电梯、翻页等可开关空间音效 |

详细的产品边界、资源准入与交互契约见 [docs/CORE.md](docs/CORE.md)。

## 环境与快速开始

- **Node.js `>=24.0.0`** 与 npm（后端直接使用 Node 原生 TypeScript 与 `node:sqlite`，无需额外编译步骤）。
- 支持 WebGL 2 的现代浏览器（建议启用硬件加速）。
- Python 3 + Playwright（仅在运行 `npm test` 浏览器场景测试时需要，见 `tests/requirements.txt`）。

```sh
npm ci
npm run dev
```

访问 `http://127.0.0.1:4178/`（书库管理页面位于 `/admin.html`）。本机服务仅监听回环地址 `127.0.0.1`，端口占用时直接退出；可通过 `PORT` 指定其他端口。

> `npm run dev` 与 `npm run build` 会自动运行 `scripts/copy-pdf-assets.mjs`，从锁定依赖复制 `pdfjs-dist`（CMap / 标准字体 / WASM）、`@embedpdf/pdfium`（`pdfium.wasm`）与 Three.js Draco 解码器到 `public/pdfjs/` 和 `public/vendor/draco/`。请勿手改这些生成目录。

## 常用命令

```sh
npm run dev           # 复制支持资源并启动本机服务 + Vite 开发中间件（默认 127.0.0.1:4178）
npm run build         # 复制支持资源并构建多页应用（index.html + admin.html）至 dist/
npm start             # 启动生产服务，提供 dist/ 静态页面与 /api/* 书库接口
npm run preview       # 纯静态预览 dist/（不含个人书库 /api/*）
npm run typecheck     # 分别检查前端（tsconfig.json）与后端（tsconfig.server.json）
npm run test:render   # 帧调度、实例裁剪、画质和第一人称相机测试
npm run test:library  # 运行 Node 原生后端与 SQLite/FTS5/EPUB/PDF 测试（tests/library.test.ts）
npm test              # 运行 Playwright 浏览器场景回归（python3 tests/check_scene.py）
```

## 本机书库运行、存储与备份

- **数据目录**：默认位于 `~/.stellar-library/`，可通过绝对路径环境变量覆盖：
  ```sh
  STELLAR_DATA_DIR="$HOME/Documents/StellarLibrary" npm start
  ```
- **目录结构**：`library.sqlite`（书目、版本、任务、阅读进度、书签、高亮笔记与 FTS5 索引）、`objects/`（按 SHA-256 不可变存储的原件）、`derived/`（封面与派生文本/章节）、`incoming/`（上传中或失败待重试文件）。个人书库内容不写入 Git、`public/` 或 `dist/`。
- **导入与管理**：在首页点“书库管理 ↗”或从“我的书库”进入 `/admin.html`，支持单本/批量导入 PDF 与 EPUB。新书默认草稿，可先预览再上架；换版时保留旧版本，新版本解析成功后原子切换。
- **安全边界**：本机 HTTP API 校验回环 `Host` / `Origin`，写操作要求服务会话令牌；不提供多用户账号、公开分享或磁盘加密。单文件上传上限 250 MiB，单 PDF 上限 5000 页、处理超时 2 分钟。
- **单实例锁与备份**：同一数据目录同时只允许一个服务实例运行（OS 文件锁保护）。备份前请先 `Ctrl+C` 停止服务，再复制**整个数据目录**（确保 `library.sqlite`、WAL 与 `objects/`、`derived/` 一致），恢复时将 `STELLAR_DATA_DIR` 指向副本启动。

## 交互操作

进入主馆时从 1F 中庭望向浑天仪。右上角“楼层与设置”可返回入口廊道，或直接抵达任一楼层。通过快搜输入“望远镜”可前往 3F 观星位，按 `E` 观测，按 `Esc` 返回。书架上的装饰册仅作陈列，准星对准可读藏书时会显示书名。

桌面端首次使用高画质，触屏设备默认均衡。设置会记住手动选择的画质，并显示当前渲染像素尺寸和实际启用的 MSAA 倍数。超清档在显卡和画面尺寸允许时开启超采样。分辨率受 GPU 纹理尺寸及像素预算限制，超清最高约 1200 万像素。低帧率时可按 `P` 查看性能，再切回均衡或流畅节能。

| 操作 | 效果 |
| --- | --- |
| 点击画面 / 按住左键拖动 | 激活准星目标，空白处点击锁定鼠标 / 拖拽环顾 |
| `WASD` / `Shift` | 第一人称移动 / 轻跑（移动端使用屏幕方向盘） |
| `E` | 靠近书架、座椅、检索台或电梯按钮时交互 |
| `1` / `2` / `3`（在电梯内） | 选择 1F / 2F / 3F 全景电梯目标楼层 |
| `Tab` / “我的书库”按钮 | 打开个人书库与跨书全文检索面板 |
| “楼层与设置”抽屉 | 切换画质、星夜/暖炉/深空氛围，传送楼层、呼叫电梯、开关空间音效、暂停星核动画、全屏 |
| 阅读器内 `←` / `→` / `PageUp` / `PageDown` / `Space` | 翻页（3D 模式支持鼠标/触屏拖页与双指捏合缩放） |
| 阅读器内 `H` / `F` / `B` / `Escape` | 切换沉浸模式 / 全屏 / 书签 / 关闭阅读器 |
| “声景” | 打开钢琴背景音乐面板（阅读时同步保留入口） |

## 项目结构

| 路径 | 职责 |
| --- | --- |
| `index.html` / `main.ts` / `style.css` | 3D 档案馆主入口、HUD、键盘/交互编排与按需渲染调度 |
| `settings-drawer.ts` / `scene-hud.css` / `render-quality.ts` | 空间设置、快捷操作与画质预算 |
| `sanctuary-arcade.ts` / `sanctuary-orrery.ts` / `sanctuary-sky.ts` | 拱廊、门厅与地面罗盘，浑天仪、星空及行星 |
| `reading-furniture.ts` / `observatory-telescope.ts` / `book-textures.ts` | 阅览家具、望远镜和书架图集 |
| `static-instances.ts` / `floor-lighting.ts` | 静态实例裁剪、楼面局部光照 |
| `sanctuary-scene.ts` / `architecture-layout.ts` / `assets-loader.ts` | 三层档案馆几何、Blender Draco GLB 装配、楼层坐标与电梯/书架/座椅布局 |
| `fps-controller.ts` / `wayfinder.ts` / `spatial-audio.ts` | `three-mesh-bvh` 胶囊体物理漫游、全息寻路光带与空间音效 |
| `reader.ts` / `reader-text-layer.ts` / `pdf-pages.ts` / `pdfium-text-engine.ts` / `pdf-limits.ts` | 3D 翻页与 2D 精读 PDF 阅读器、PDF.js + PDFium WASM 选字、高亮标注与缓存边界 |
| `reader-epub.ts` | 可重排 EPUB 阅读器（主题、字号、选字高亮标注、书签与 Markdown 导出） |
| `library-panel.ts` / `library-client.ts` / `library-contract.ts` | 个人书库与全文检索 UI、类型化 API 客户端、前后端共享类型契约 |
| `admin.html` / `admin.ts` / `admin.css` | 独立的拖拽导入、书目元数据、Markdown 书摘导出与存储空间回收管理页面 |
| `server/` | Node >=24 原生 TS 后端：`main.ts`、`http.ts`、`library.ts`、`store.ts`、`pdf-worker.ts`、`epub-worker.ts` |
| `rigs/post-stack.ts` | 场景 Bloom 后处理与色调映射栈 |
| `music-player.ts` / `render-loop.ts` / `dom.ts` | 单实例钢琴声景、按需渲染循环与 DOM 辅助 |
| `scripts/` | 依赖资源复制（`copy-pdf-assets.mjs`）、模型/环境生成脚本与字体源码打包工具 |
| `assets-src/blender/` | Blender 源脚本、`.blend` 与模块化导出资产（集成契约见 `assets-src/blender/out/full_library/INTEGRATION_CONTRACT.md`） |
| `tests/` | 后端单测（`library.test.ts`）、Playwright 场景回归（`check_scene.py`）与 PDF 边界测试夹具（`fixtures/`） |

## 静态资产与许可

- **内置示例中文 PDF**：《我喜欢看书》（CC BY 3.0，10 页原文件未修改），来源与署名见 [public/books/zh-0087_read.rights.md](public/books/zh-0087_read.rights.md)。
- **钢琴声景**：Kevin MacLeod 的 *Meditation Impromptu 01* 与 *Meditation Impromptu 02*（CC BY 4.0，原 MP3 未转码），权利与哈希记录见 [public/music/RIGHTS.md](public/music/RIGHTS.md)。
- **3D 资产与第三方组件**：Blender 资产来源见 [public/assets/RIGHTS.md](public/assets/RIGHTS.md)；PDF.js 附带字体（Liberation Sans 1.07.4 / GPLv2 + 字体例外）及第三方组件许可见 [public/vendor/README.md](public/vendor/README.md)。

## 验证与开发约束

运行修改前的基线检查：

```sh
npm run typecheck && npm run test:render && npm run test:library
```

运行浏览器端到端验证前需先构建最新 `dist/`（Playwright 依赖见 `tests/requirements.txt`）：

```sh
npm run typecheck && npm run build && npm test
```

- 保持前端（`tsconfig.json`）与后端（`tsconfig.server.json`，`erasableSyntaxOnly: true`）双配置类型检查通过。
- `server/` 使用 Node 原生 TypeScript，相对导入必须带 `.ts` 扩展名，且仅监听 `127.0.0.1`。
- 新增分发到 `public/` 的 PDF、音频或 3D 资产前，须同步核验并记录具体资源许可（见 [docs/CORE.md](docs/CORE.md)）。
