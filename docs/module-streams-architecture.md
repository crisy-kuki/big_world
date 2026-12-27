# 《大世书》模块分流架构治理规范

为保证项目在持续演进中始终保持**轻规则、纯逻辑可测、离线可用、构建体积可控与低耦合**，《大世书》源码采用 **六大模块分流（6 Module Streams）** 架构，并通过自动化单元测试永久守护各分流的依赖边界。

---

## 一、六大分流总览与依赖拓扑

```mermaid
flowchart TD
  UI["Stream 5 · UI 表现与状态流<br/>src/ui/"]
  AI["Stream 4 · AI 协作与护栏流<br/>src/ai/"]
  ST["Stream 3 · 存储与迁移流<br/>src/storage/"]
  EN["Stream 2 · 核心规则引擎流<br/>src/engine/"]
  DA["Stream 1 · 时代数据包流<br/>src/data/"]
  TY["Stream 0 · 契约类型流<br/>src/types/"]

  UI --> AI
  UI --> ST
  UI --> EN
  UI --> DA
  UI --> TY

  AI --> EN
  AI --> TY

  ST --> EN
  ST --> TY

  EN --> TY
  DA --> TY
```

---

## 二、各分流职责与目录规范

| 分流 | 目录与门面入口 | 核心职责 | 禁止事项 |
| :--- | :--- | :--- | :--- |
| **Stream 0 · 契约类型流** | `src/types/`（入口 `index.ts`） | 定义 `WorldSave`、`Character`、`EraPack`、`SceneView`、`GameCommand`、`AiConfig` 等领域契约 | 零运行时逻辑；禁止依赖任何其他流 |
| **Stream 1 · 时代数据包流** | `src/data/`（入口 `index.ts`） | 官方时代包（`ancient` / `folklore` / `republic`）、`eraPackSchema` 校验、内置时代注册表 | 禁止包含游戏状态机逻辑；禁止依赖 `engine` / `ai` / `storage` / `ui` |
| **Stream 2 · 核心规则引擎流** | `src/engine/`（入口 `index.ts`） | 全部纯函数规则：世界生成、PRNG、骰点、场景与探索、支线、关系网、进度钟、内心低语、神谕、流年、传承、编年史、时间轴、命令分发器 | **严禁访问 DOM / `window` / `fetch` / `localStorage` / `indexedDB`**；禁止依赖 `data` / `storage` / `ai` / `ui` |
| **Stream 3 · 存储与迁移流** | `src/storage/`（入口 `index.ts`） | IndexedDB 多槽位读写、分叉复制、JSON 导出/导入校验、旧版存档向后兼容迁移 | 禁止包含玩法裁定或 UI 状态；禁止依赖 `data` / `ai` / `ui` |
| **Stream 4 · AI 协作与护栏流** | `src/ai/`（入口 `index.ts`） | OpenAI 兼容流式客户端、防注入清洗、Zod 输出护栏、流式润色、自由行动翻译、NPC 自由搭话、世界书多轮共创 | **严禁绕过引擎直接改写数值或生死**；禁止依赖 `data` / `storage` / `ui` |
| **Stream 5 · UI 表现与状态流** | `src/ui/`（子流 `store/`、`components/`、`canvas/`、`audio/`、`prefs/`、`styles/`） | Vue 视图渲染、状态编排、异步弹窗、像素画布与粒子、WebAudio 合成音效、日/夜主题与偏好 | 禁止在组件内写核心骰点/经济/死亡裁定公式，必须经 `dispatchGameCommand` 落入 `engine` |

---

## 三、依赖白名单矩阵（自动化测试强制校验）

| 源码所在分流 ↓ \ 允许引用 → | `types` | `data` | `engine` | `storage` | `ai` | `ui` |
| :--- | :---: | :---: | :---: | :---: | :---: | :---: |
| **`types`** | ✅ | ❌ | ❌ | ❌ | ❌ | ❌ |
| **`data`** | ✅ | ✅ | ❌ | ❌ | ❌ | ❌ |
| **`engine`** | ✅ | ❌ | ✅ | ❌ | ❌ | ❌ |
| **`storage`** | ✅ | ❌ | ✅ | ✅ | ❌ | ❌ |
| **`ai`** | ✅ | ❌ | ✅ | ❌ | ✅ | ❌ |
| **`ui`** | ✅ | ✅ | ✅ | ✅ | ✅ | ✅ |

该矩阵已固化在 [moduleStreams.test.ts](../tests/architecture/moduleStreams.test.ts) 中，每次运行 `npm test` 都会静态扫描 `src/` 全部 `.ts` 与 `.vue` 文件，出现越界引用或 `engine` 层误用浏览器/网络全局对象时立即报错拦截。

---

## 四、Vite 构建分包映射（按分流拆包）

在 [vite.config.ts](../vite.config.ts) 中按分流配置了 `manualChunks`，实现首屏瘦身与稳定缓存：

- `vendor-vue` / `vendor-zod` / `vendor-idb`：第三方依赖按库独立缓存；
- `data-ancient` / `data-folklore` / `data-republic`：各时代静态数据包独立拆包；
- `stream-engine`：纯规则引擎核心包；
- `stream-storage`：持久化与存档迁移包；
- `stream-ai`：AI 客户端与共创护栏包；
- 弹窗与次级视图组件（`CharacterPanels`、`RelationGraphView`、`WorldCodexModal`、`LegacyAndSaveModal`、`EraPackWorkshopModal`、`WorldBibleChatDrawer`、`NpcFreeChatDrawer` 等）：通过 `defineAsyncComponent` 按需懒加载。

---

## 五、新增功能落位清单

开发新需求时按以下顺序分流落位：

1. **先改契约 (`src/types/`)**：新增字段一律保持可选（`?`），并在 `src/storage/migrations.ts` 做好旧存档默认兼容。
2. **规则放引擎 (`src/engine/`)**：任何涉及掷骰、数值、状态转移、世界事实或事件日志的逻辑都写成纯函数并补 Vitest 单测。
3. **文案/配置放数据包 (`src/data/`)**：时代相关的地名、营生、事件与任务原型全部进 `EraPack` 并过 `eraPackSchema` 校验。
4. **AI 增强放 AI 流 (`src/ai/`)**：所有用户输入加定界标签防注入，所有输出过 `runValidatedJsonTask` + 规则白名单，必须支持 `AbortSignal` 取消与离线兜底。
5. **交互放 UI 流 (`src/ui/`)**：组件只负责展示与派发命令；大型弹窗默认异步加载，配色一律使用 `main.css` 主题变量以兼容日/夜双主题。
