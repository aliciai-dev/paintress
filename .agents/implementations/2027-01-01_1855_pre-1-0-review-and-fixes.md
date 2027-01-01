# 2027-01-01T18:55+08:00 — 1.0 前的调研复核与即刻修补：zod 4 迁移、锁文件刷新、1.0 稳定承诺与记忆补口

按 `specs/根据上面的调研结果-看下调研分析哪些是正确的-是否需要现在就修补掉.md` 完成 1.0 前的复核与修补。

**复核**：上轮评估 16 个可核点里 14 项属实、2 项更正（zod advisory 的机制是无长度约束数组逐元素累积 issue，暴露面含设计稿 schema，属本地 DoS；tsdown `define` 警告与 8 条 dev advisory 无关）。复核依据写在规格 §复核结论。

**zod 3→4 迁移**：`package.json` 的 `zod` 从 `^3.25.0` 升到 `^4.6.6`（锁文件解析到 4.6.7）；`src/schema/typed.ts` 的 `TypedSchema<T>` 改为 `z.ZodType<T, unknown>`（v4 的 `ZodType<Output, Input>` 不再有 `ZodTypeDef`）；17 处单参 `z.record(X)` 改为 `z.record(z.string(), X)`（styles 2、document 7、nodes 3、tools 5）；`.passthrough()`、`z.ZodIssueCode`、`z.ZodTypeAny`、`z.ZodRawShape`、`z.ZodOptional` 保持原样（v4 compat 仍导出）。编译期 `AssertSame` 断言未改，578 用例全绿；`dist/index.d.ts` 从 111 KB 降到 63 KB。

**锁文件刷新**：`cross-spawn` 7.0.6 → 7.1.2、`hono` 4.13.17 → 4.13.28（都在 SDK 依赖范围内，未改依赖声明、未加 `pnpm.overrides`）。`pnpm audit --prod` 从 5 条（1 low / 3 high / 1 critical）清零；`pnpm audit` 剩 8 条 dev-only，不在本轮。

**文档与格式状态**：新增 `CHANGELOG.md`（`## [1.0.0]`：稳定承诺三条面 —— `.ptr` 格式 v1、`exports` 的两个入口、CLI/MCP 契约；自 0.12.0 以来的变更）；`format/spec.yaml` 的 `meta.ptr.status` 从 `draft` 改为 `stable`。

**记忆补口**：`FINISHED.md` 补 12-30 两轮（D-014 / D-015）收口摘要与四个变更记录指针；`ARCHITECTURE.md`「分层」节改写为现状（2027-01-01）。

**验证**：`pnpm install --frozen-lockfile` 通过；`pnpm check` 0 错误；`pnpm --dir ui typecheck` 0 错误；`pnpm build` 通过（仅剩已知的 tsdown `define` 警告）；`pnpm test` 38 文件 578 用例全绿；`pnpm verify:pkg` 16 项通过；`pnpm audit --prod` 输出 No known vulnerabilities found；`git diff --check` 通过。

**未做**：未 bump 版本号、未打 tag、未 push/publish、未创建 GitHub Release（发布动作归崔总）。UAT 验收需崔总发起 `/ask-uat`（`uat_item` 只在那个回合激活），本记录进入账本后账本为 55 条 candidate。

## GitHub Release 文本（供崔总发版时粘贴，同 CHANGELOG 的 1.0.0 条目）

# paintress 1.0.0

### Stability commitment

paintress 1.0 is the first release with a compatibility promise. Three surfaces stay stable within 1.x:

- **The `.ptr` design-file format, version 1** — the `ptr` layer of `format/spec.yaml` is frozen from 1.0.0 on; documents written by 1.x carry `x-paintress.spec: "1"`.
- **The public API** — the two entry points declared in `package.json` `exports`: the package root (`.`) and `paintress/mcp` (`./mcp`), including their TypeScript declarations.
- **The CLI and MCP tool contracts** — command names and options, and MCP tool names with their input and output shapes.

Anything else is not covered by this promise: internal file paths and modules outside those entry points, viewer internals, and deprecated zod compatibility APIs.

### Changes since 0.12.0

- Upgraded the validation library to zod 4 (`^4.6.6`, resolves to 4.6.7), clearing GHSA-mrhx-c7xc-m3w5 (memory exhaustion while validating oversized arrays), which has no patch on zod 3.
- Refreshed locked transitive dependencies: `cross-spawn` 7.1.2 and `hono` 4.13.28. `pnpm audit --prod` now reports no known vulnerabilities.
- Added this changelog and marked the `.ptr` format layer `stable` in `format/spec.yaml`.
