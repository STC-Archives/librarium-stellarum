# 3D 空间质感与沉浸交互设计规格（Sub-project B）

> 日期：2026-12-11  
> 适用范围：Stellar Library（星穹档案馆）第二轮沉浸体验与空间交互深化（Sub-project B）

## 1. 目标与边界

在三层星穹档案馆现有建筑、720 槽动态书架、电梯与三套氛围预设（`night / hearth / cosmos`）的基础上，重点强化两类“让空间真正活起来”的沉浸维度：
1. **程序化环境声景混音器（Ambient Soundscape Mixer）**：融入现有 `#music-panel`，零外部音频文件，纯 Web Audio API 实时合成 **细雨（Rain）**、**壁炉暖火（Hearth）**、**星穹深空微风（Cosmos）** 三轨环境声景，支持独立音量混音与氛围预设联动，严格遵守“初次加载绝不自动播放，仅用户交互启动，切后台自动静音并按前态恢复”的不变量。
2. **核心地标真实可交互**：
   - **中央浑天仪（`kind: 'astrolabe'`）**：在 1F 浑天仪基座增加可交互触点，点击或按 `E` 拨动黄铜星环，施加平滑衰减的角动量脉冲、点亮星核瞬态金芒并触发程序化黄铜共鸣钟声（`playAstrolabeChime()`）。
   - **3F 穹顶黄铜观星望远镜（`kind: 'stargaze'`）**：在 3F 观星静读区（面向带环巨行星 `(78, 52, -135)` 的东南/东北观景位）建造一架程序化黄铜三脚天文望远镜，点击或按 `E` 进入「观星凝望」平滑镜头（复用 `fps.sitAt` 锚点过渡 + `camera.fov` 切换至 `34°` 特写带环巨行星与星海，按 `Esc` / 起身按钮平滑退出恢复 `62°`）。

---

## 2. 模块变更切分

- **`spatial-audio.ts`**：
  - 新增 `playAstrolabeChime()`：三音泛音黄铜共鸣钟声（`261.63 / 392.00 / 523.25 Hz` 柔和衰减）。
  - 导出 `createAmbientMixer()`：管理 `rain`、`hearth`、`cosmos` 三轨 Web Audio 合成节点（带通/低通滤波白噪 + 低频暖震 + 慢速漂移双正弦谐波），支持 `setTrackVolume(track, value)`、`applyAmbiencePreset(preset)`、`setMuted(muted)`、`dispose()`，且仅在任一轨道音量 > 0 时延迟创建/启动 `AudioContext`，切后台自动挂起并在返回前台恢复。
- **`index.html` & `music-player.ts` & `style.css`**：
  - 在 `#music-panel` 中扩充「环境声景混音」区域（细雨 / 壁炉 / 深空三组滑块 + 「随氛围同步」按钮），保持钢琴声景独立可控、不破坏既有音频不变量。
- **`sanctuary-scene.ts`**：
  - `InteractableKind` 扩展 `| { kind: 'astrolabe'; label: string; floor: FloorIndex }` 与 `| { kind: 'stargaze'; seat: SeatAnchor; label: string; floor: FloorIndex }`。
  - 在 1F 中央浑天仪基座挂载 `astrolabe` 交互体，新增 `pulseAstrolabe()` 方法：赋予 `astrolabeBoost` 瞬态角速度脉冲（指数衰减）与 `coreGlowLight` 暖金瞬态增亮。
  - 在 3F 观星平台（`y = 10.8`，半径 `11.8m`，朝向带环巨行星 `(78, 52, -135)`）构建程序化黄铜望远镜与可交互体，配置 `SeatAnchor` 精确对准巨行星。
- **`main.ts`**：
  - `activateInteractable` 接入 `astrolabe`（`world.pulseAstrolabe()` + `sfx.playAstrolabeChime()` + 播报）与 `stargaze`（`fps.sitAt(item.seat)` + `camera.fov = 34` + `seatHud` 提示）。
  - `onStandUp` 自动将观星特写 FOV 恢复为 `62°`。
  - `window.__sanctuary` 暴露 `pulseAstrolabe()` 供自动化检查验证。
