# SPEC: 标记路径可读性 + 定位画板

## Context

侧栏标记的第二行是点击节点时按 DOM 祖先链拼出来的字符串，分隔符是 ` / `。

但设计稿里节点的 name 本身就用 ` / ` 表达分组（`Shell / Browse / View`、`Panel / Viewer 中列`、`Tile / 5`）。两套层级共用同一个分隔符，一块画板读起来像三层，路径看上去就在几块画板之间跳。

核对过 `raybend/design`：当前 7 条标记的 path 与 `design/browse.ptr` 的 JSON 祖先链**逐字一致**（`#1` = `Shell / Browse / View / Workspace / View / Panel / Viewer 中列 / ViewerCanvas`），4269 个节点 id 无重复，渲染器也是忠实嵌套（子节点拼在父 div 内）。所以稿子的树是对的，错的是展示：一段名字被 `/` 切成了多段。

第二件事与路径无关，是找板子的效率问题：`browse.ptr` 有 27 块画板，画板条上逐块翻找「这块组件属于哪块板」既慢又认不准。

## Goal

标记第二行一眼能读出「哪块板 › 哪些中间层」，且与名字里带的斜杠区分得开；不管名字里有没有 `/`，每一段都对得回唯一一个节点。

选中任意组件后，点标记标题右侧的准星按钮（定位画板），画板条里对应的索引被选中并滚进视野，画布与点该索引一样缩放到整块画板。

## Scope

本次做：`Mark.path` 段化与第二行显示、无名节点的段标记、面包屑分隔符、定位画板按钮（含禁用态与索引滚动）、一个斜杠名 fixture、单测与一条浏览器用例、README 一句话。

本次不做：短号分配与去重、清空、画板条既有行为、导出与缩放控制器都不动；不新增组件文件或依赖；不做「按标记逐条跳画板」的第二个入口；不做键盘快捷键；不从稿子 JSON 反算路径（仍以渲染出的 DOM 为准，与所见一致）。

不同文件的标记点下去仍然只切稿、不自动选中（既有行为），本次也不补。

## Decisions

- D1 层级分隔符用 ` › `，`Mark.path` 改成**段数组**，不在字符串上再拆 —— 只有段数组能保证「一段 = 一个节点」。
- D2 没有 name 的节点记作 `(frame)` / `(text)` …，与真名就叫 `frame` 的节点区分开。
- D3 第二行只显示「画板 › 中间层」，末端（就是第一行的节点名）不重复；`path` 里仍存完整链，AI 读到的仍是全链。
- D4 只有画板一段时（标记本身是画板）不显示第二行；但标记来自别的文件时仍显示，那行要借来说文件名。
- D5 按钮放 marks 标题右侧、Clear 左边，图标按钮；不新增组件，按 `.notes-toggle` 的既有做法在 `App.tsx` 内联 14px 准星 SVG。
- D6 没有选中、或选中的节点不在当前画布 → 按钮禁用，tooltip 写「先选中一个组件」；不隐藏。
- D7 触发后保持节点选中与高亮（在板内还看得见它），只改 `activeBoard` 与视口；并把对应索引滚进画板条中间。
- D8 面包屑分隔符一起从 `/` 换成 `›` —— 同一处歧义，一处改处处一致。
- D9 文案：中文「定位画板」，英文「Find board」。

## Approach

新增 `ui/src/mark-path.ts`（纯函数、无 DOM，根 tsconfig 没有 DOM lib，测试要能直接 import）：`segmentsOf(chain)` 把 `{name?, type}` 祖先链转成段数组，`locationOf(segments)` 去掉末段，`formatPath(segments)` 用 ` › ` 连接。

`selectNode()` 用它构造 `path: segmentsOf(chain)`；标记第二行渲染 `formatPath(locationOf(m.path))`，整行 `title` 挂完整链 —— 长链被折行时，悬停仍能拿到全路径。

定位画板的取值：`selectedBoardId()` 从选中的 DOM 元素上取 `closest('[data-board]')` 的节点 id。它是 memo，依赖 `selectedId()` 与 `boards()`，所以 iframe 重渲染后会自己重算；点击时再查一次 DOM，查不到就什么都不做（不动视口）。

动作直接复用既有 `focusBoard(id)`：它已经做了 `setActiveBoard` + `viewportCtl.focusBox`，就是画板索引的点击行为。只给它加一个可选参数 `reveal`：为真时把 `.board.active` 索引 `scrollIntoView({inline:'center', block:'nearest'})`。手点索引不传这个参数，避免把刚点过的按钮又挪走。

标题行改成两段结构 `<span>标记</span><span class="actions">[定位][清空]</span>`：`.section h2` 现在是 `justify-content: space-between`，三件平铺会把两个按钮推开。

## Data & contracts

```ts
// src/shared/api-types.ts
export interface Mark {
  // …
  /** 祖先链：一站一个节点。首段是画板，无名节点记作 `(frame)` */
  path: string[];
}
export interface MarkInput {
  // …
  path?: string[];
}
```

daemon 只在 `Array.isArray(body.path)` 且每项都是字符串时接受，否则当作没给（既有 `path ?? nodeId` 兜底不变）。控制面 `mark` 请求与 HTTP `POST /api/marks` 两处同规则。

UI 侧对 `path` 用 `Array.isArray` 兜底：老页面 bundle 撞上新 daemon（或反过来）时，字符串按单段处理，不抛错。标记本来只活在 daemon 内存里，重启即清空，这层只是廉价的保险。

## Files

| 文件 | 责任 |
| --- | --- |
| `ui/src/mark-path.ts` | 新增：链 → 段、去末段、格式化（纯函数） |
| `ui/src/App.tsx` | 第二行显示、面包屑分隔符、定位画板按钮与 `selectedBoardId`、`focusBoard` 的 `reveal` |
| `ui/src/i18n.ts` | `findBoard`、`findBoardHint` 两条双语 |
| `ui/src/styles.css` | 标题动作组、图标按钮尺寸（h2 是 11px 大写，图标要独立定尺寸） |
| `ui/src/api.ts` | `addMark` 传段数组（类型仍取自 shared） |
| `src/shared/api-types.ts` | `Mark.path` / `MarkInput.path` 改 `string[]` |
| `src/web/daemon.ts` | 两处 `path` 校验改为接受字符串数组 |
| `src/web/marks.ts` | 复用短号时刷新 `path`（类型变化，逻辑不动） |
| `test/mark-path.spec.ts` | 新增：斜杠名不串段、无名节点记号、去末段 |
| `test/fixtures/slash-board.pen` | 新增：`Shell / Browse / View` 板 → `Workspace / View` → 无名 frame → Title |
| `test/ui-interaction.spec.ts` | 两个浏览器用例：第二行文本、定位画板 |
| `test/web.spec.ts` | marks 用例的 `path` 改成数组 |
| `README.md` / `README.zh-CN.md` | 画布操作段落补一句定位画板 |

## Milestones

M1 — 段化契约：`mark-path.ts` + shared 类型 + daemon 校验 + `mark-path.spec.ts`。验收：`pnpm test test/mark-path.spec.ts` 绿，`pnpm check` 与 `pnpm --dir ui typecheck` 0 错误。

M2 — 显示改造：第二行按新规则渲染、面包屑换 `›`。验收：`slash-board.ptr` 上点 Title，第二行是 `Shell / Browse / View › Workspace / View › (frame)`；点画板本身不出现第二行；顶部面包屑面段之间是 `›`。

M3 — 定位画板：按钮、禁用态、`reveal` 滚动。验收：`boards.ptr` 上点 `详情` 板里的节点 → 点按钮后 `.board.active` 是「详情」、画布缩放到该板、索引滚进视野；点空白取消选中后按钮 `disabled`。

M4 — 收尾：README 双语补齐、`pnpm test` 与 `pnpm build` 全绿（`docs.spec.ts` 的双语小节数不变）。

## Verification

命令：`pnpm check`、`pnpm --dir ui typecheck`、`pnpm test`、`pnpm build`。

单测覆盖 `segmentsOf` / `locationOf` / `formatPath`：名字含 ` / ` 的板与帧各算一段、无名节点出 `(frame)`、`locationOf` 对单段链返回空数组。

浏览器用例走既有 `test/ui-interaction.spec.ts` 的 harness（真 Chromium + `boards.ptr` 与新的 `slash-board.ptr`）：断言第二行文本、面包屑分隔符、`.board.active` 名称、iframe 内 `.ptr-canvas` 的 transform 在点按钮后改变、无选中时按钮 `disabled`。

手工复核用 `raybend/design` 的 `browse.ptr`：点 `#1` 那种深层节点，第二行应是 `Shell / Browse / View › Workspace / View › Panel / Viewer 中列`；点定位画板跳到 View 板，索引高亮且可见。

## Risks

侧栏行会变高：240px 宽里长链可能折成三行。缓解是第二行不再重复节点名；`.section.marks` 本来就有 `overflow-y: auto`，滚得动，M2 用截图确认不挤掉后续条目。

契约从 `string` 变 `string[]`，漏改的消费方会是运行期 `[object Object]` 一类的怪显示。缓解：类型收紧后 `pnpm check` 会把每一处都指出来（`web.spec.ts` 的断言、`addMark` 调用、daemon 校验），`marks` 的 MCP 输出原样透传不需要格式化。

定位画板依赖 DOM 就绪：iframe 重渲染的瞬间 `closest` 取不到画板，按钮会短暂禁用。缓解：memo 依赖 `boards()`（重挂载后更新），点击时再查一次 DOM，查不到就保持原状不动视口。

## Open questions

1. 要不要给定位画板一个键盘快捷键？（默认不做，等崔总提需要时再加）
