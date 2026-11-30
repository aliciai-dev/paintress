# 2026-11-30T20:01+08:00 — 标记路径按段存储与显示，标记标题新增「定位画板」按钮

**问题定责**：侧栏标记第二行原是「祖先链用 ` / ` 拼成字符串」。但设计稿里的节点 name 本身就用 ` / ` 表达分组（`Shell / Browse / View`、`Panel / Viewer 中列`），两套层级共用同一个分隔符，一块画板读起来像三层。

核对 `raybend/design`：7 条标记的 path 与 `design/browse.ptr` 的 JSON 祖先链逐字一致，4269 个节点 id 无重复，渲染器也是忠实嵌套（子节点拼在父 div 内）。结论是**稿子的树是对的，错的是展示**，因此按「不改渲染、只改契约与显示」处理。

**改动**

- `Mark.path` 由 `string` 改为段数组 `string[]`（`src/shared/api-types.ts`、`src/web/protocol.ts`）；daemon 两处入口（HTTP `POST /api/marks` 与控制面 `mark`）统一走新增的 `markPath()` 校验：只在「非空字符串数组」时接受，否则回落节点 id。
- 新增 `ui/src/mark-path.ts`（纯函数、无 DOM，根 tsconfig 无 DOM lib 也能被测试直接 import）：`segmentOf` / `segmentsOf`（链 → 段，无名节点记作 `(frame)`）、`locationOf`（去掉末端）、`formatPath`（` › ` 连接）。
- 标记第二行改为「画板 › 中间层」：末端就是第一行的节点名，不重复；整行 `title` 挂完整链，长链折行时悬停仍能拿到全路径；只有画板一段时不渲染该行（仍要标文件名的情况除外）。
- 面包屑分隔符 ` / ` → ` › `，无名 crumb 也用 `segmentOf`（显示 `(frame)`）；`.sep` 颜色从 `--border` 提到 `--muted` + 0.65 透明度，小字号箭头不至于看不见。
- 定位画板：marks 标题右侧、Clear 左下（准星内联 SVG，未新增组件），标题行改成「标题 / 动作组」两段以适配现有 `space-between`。取选中节点 `closest('[data-board]')` 得到画板 id，复用既有 `focusBoard`（与点画板条索引同一动作），并新增 `reveal` 参数把 `.board.active` 索引 `scrollIntoView` 到中间；无选中/选中不在画布时 `disabled`，tooltip 说明「先选中一个组件」。复审确认**不做**键盘快捷键。
- i18n 双语：`findBoard`（定位画板 / Find board）、`findBoardHint`（先选中一个组件 / Select a component first）。

**测试**

- 新增 `test/mark-path.spec.ts`（7 例）：斜杠名不切段、无名节点带括号、`locationOf` 去末端、按分隔符能还原同一串段。
- `test/ui-interaction.spec.ts` 增两例真 Chromium 用例：① `slash.ptr`（新 fixture `test/fixtures/slash-board.pen`）上点深层节点，第二行 = `Shell / Browse / View › Workspace / View › (frame)`、面包屑 3 个 `›`、板级标记无第二行；② 12 画板稿上跳到「板 11」点组件 → `Shift+1` 缩到全图并把画板条滚回最左 → 点定位画板，断言 active 索引为「板 11」、倍率回到「点索引」时的值（`toBeCloseTo`）、`scrollLeft > 0`；点空白后按钮 `disabled` 且 tooltip 变成提示文案。
- `test/web.spec.ts`：marks 用例的 path 改数组并断言原样回传；新增一例「path 不是字符串数组时当作没给，回落 node id」。

**证据**

```text
pnpm check                 → 0 错误
pnpm --dir ui typecheck    → 0 错误
pnpm test                  → 35 文件 482 用例全绿
pnpm build                 → tsdown + vite（ui/dist 晚于所有 ui/src 源文件）

真实稿复核（临时 vitest + 自带 daemon，只读 raybend/design，跑完删除）：
  browse.ptr 点 ViewerCanvas
  → 第二行  Shell / Browse / View › Workspace / View › Panel / Viewer 中列 › ViewerCanvas
  → title   … › ViewerCanvas › Glyph / image
  → 定位画板 active = “Shell / Browse / View 1600×1000”，画板条 scrollLeft 4566 → 199
```

截图复核：标题行「MARKS + 准星 + Clear」三者同一行、高度对齐；面包屑 `Shell / Browse / View › Workspace / View › (frame) › Title`。markdownlint 对 README 的告警是本轮之前就有的（文首居中的 badge HTML），不在 `pnpm check/test/build` 门内。
