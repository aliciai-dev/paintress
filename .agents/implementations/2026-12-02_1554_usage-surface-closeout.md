# 2026-12-02T15:54+08:00 — 使用面收口：preset 批量与精简回执、写冲突重试、拉取式 CLI 帮助、提示面预算

按 `specs/其他会话里使用paintress发现了一些问题-这些问题会导致agent在使用时.md` 落地（另一会话的四条反馈）。

## 诊断结论（先定责）

- ①「RETRYABLE — File modified since read」是 pi-lens 读守卫的文案，只拦原生 `edit`/`write`，不属于 paintress；真成本另有三处：`preset set` 一次只收一个 key、每次都回吐全量 items+groups、每次写都触发一遍全项目 preset blast 扫描。
- ② 单 MCP 进程内 preset 写路径是同步的，不会互撞；跨进程/跨会话才撞 `expectedMtimeMs`，且原来没有重试、文案不给下一步。
- ③ `--help` 不在 flag 白名单里 → `parseArgv` 返回 null → 只打一行顶层用法；`preset set` 的位置参数顺序只存在于源码注释，永不打印。
- ④ 比例尺寸缺失属实，但属格式层演进，本轮记入 FUTURE（两种候选语法 + 触发条件）。

## 改动

- 写路径：`setPresets` / `removePresets`（一次读一次写，批量原子，坏一条整体不落盘）；`preset set` 收 `tokens` 数组；preset/font 写动作统一回执 `{ok,path,changed,count}`，全量要 `verbose`；`retryOnFileChange`（3 次 + 抖动，只重试 `FileChangedError`）覆盖 `write()` 与 preset/font 写入，耗尽后文案给出「同文件单写者、稍后重试」。
- 帮助：新增 `src/usage.ts` 命令树；`paintress help [cmd]`、`<cmd> --help`、`<action> --help` 从它渲染；未知标志抛 `UnknownFlagError` 并打印该命令用法（退出 2）；删掉 `cli.ts` 顶部永不打印的手册注释。
- 提示面：instructions 走新模块 `src/mcp/instructions.ts`（5085→1370B，只留四条不变量）；23 个工具描述、字段 describe 重写；`SKILL.md` 11679→5801B；README 双语补 `verbose`、`paintress help`、单写者说明；`test/docs.spec.ts` 新增五个字节预算断言 + README 关键信息断言。
- 记忆：FUTURE 增加「比例尺寸」条目；FINISHED 增加本节摘要。

## 证据

- `pnpm check` 0 错误；`pnpm test` 35 文件 497 用例全绿（相邻两轮；全量跑时 `ui-interaction` 笔抽屉偶发 5s 超时，单独与相邻轮均通过）；`pnpm build` 通过。
- 真机：9 个 token 一次 CLI 调用写完 → 响应 858B、`__preset.ptr` mtime 变一次（旧路径 ≈27KB / 9 次调用）；单条 set 响应 182B；`paintress help preset set` 打出两种形态与 `--verbose`。
- 常驻提示面 25.8KB → 9.6KB（四块面各自有上限；`docs.spec` 守住）。
