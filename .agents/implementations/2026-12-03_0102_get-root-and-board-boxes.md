# 2026-12-03T01:02+08:00 — get 认 root、doc_info 带画板坐标：一次调用拿到全部 board 包围盒

另一个项目（raybend）的 agent 反馈：`paintress_get` 不接受 `root`，想一次拿到所有画板坐标只能逐块 `get`，或者截图反推 bbox，排画板矩阵时多花了好几步。

## 改动

两处都很小，但合起来正好消掉那条绕路：

1. **`get` 认 `root`**（`src/ops/index.ts`）——`root` 在写路径早就是合法伪 id（`insert` 的 `parent: 'root'`），读路径一直不认，属于不一致。现在 `get(doc, 'root', depth)` 返回 `{ id: 'root', type: 'document', children }` 的伪节点，`depth` 语义与普通节点相同：`depth: 1` = 每块画板一层（画板自己的 `x/y/width/height` 都在），子层照常以 `['…']` 省略并标 `truncated`。
2. **`doc_info.boards`**（`src/mcp/tools.ts`）——返回 `[{ id, name, x, y, w, h }]`，坐标走的是 `boardBoxes()` + `makeVarResolver()`，与「截图按板裁切」同一套算法，所以尺寸写成 `fit_content` 或 `$var` 时也不用调用方自己解。`topLevel` 保留不动（纯类型/名字清单）。

CLI 与 MCP 共用同一份 `run`，所以 `paintress info` / `paintress get … root` 同时生效；`paintress help get` 补了 `root` 的示例，README 双语命令表各补一句（`usage.ts` 是唯一事实来源，README 只是展示）。

## 实测（真实稿，37 块板）

- `paintress info editor.ptr` → `boards` 37 条，形如 `{id:'P1JiB', name:'Shell / Editor / Dark-Compact', x:0, y:0, w:1600, h:1120}`，整份响应 7565B。
- `paintress get editor.ptr root --depth 1` → 37 个顶层节点各带 10 个字段，子层省略。
- 纯读操作，没有写任何设计稿。

## 验证

- `pnpm check` 0 错误；`pnpm test` 35 文件 **513 用例全绿**（新增 4 条：`get(root, depth)` 两种截断、MCP 侧 `doc_info.boards`、MCP 侧 `get root`）；`pnpm build` 通过。
