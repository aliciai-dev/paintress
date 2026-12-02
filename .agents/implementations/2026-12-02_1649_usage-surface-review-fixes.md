# 2026-12-02T16:49+08:00 — 复审修复 preset 批量删除边界与写路径缺口

第三方复审本轮使用面收口后，直接修复了确认属于本轮改动的问题：

- `src/cli.ts`：`preset remove` 改用完整的 `positionals.slice(2)`，不再只读前三个 key；只有目录而没有 key 时返回用法错误，不再成功返回 `count:0`。
- `src/mcp/tools.ts` / `src/doc/project.ts`：空 `keys` / 空字符串 key 明确拒绝；重复删除 key 去重；单元素 `tokens` 数组的非法值也带 `tokens[0].value` 定位，库内单条 `setPreset` 保留旧错误文案。
- `src/doc/project.ts`：抽出内存文档到 token 列表的共用逻辑，`setPresets` / `removePresets` 与 preset group 写入不再为回执进行写后重读，真正一轮读改写、一次落盘；`writePresets` 返回实际写入的内存文档供回执复用。
- `src/doc/project.ts`：`seedDesignSystem(apply:true)` 整段读、计划、写进入 `retryOnFileChange`，重试时重新计算 created/skipped，覆盖此前漏掉的 preset/font 写路径。
- `skills/paintress/SKILL.md`：恢复“两个设计系统文件由 viewer 创建，不要自行创建”的关键防踩坑提示，仍在字节预算内。
- 测试：新增 CLI 缺 key / 四 key 删除、单元素批量错误定位 / 空 keys、font 写动作最小回执共 4 个用例。

证据：`pnpm check` 通过；`pnpm test` 35 文件、500 passed + 1 skipped（501 total）通过；`pnpm build` 成功。构建后的 CLI 实测四个 key 全删除，缺 key 退出码 1。LSP 未发现本轮代码错误；输出中的 no-console 等均为既有/CLI 设计风格提示。
