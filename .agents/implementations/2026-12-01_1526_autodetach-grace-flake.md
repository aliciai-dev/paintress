# 2026-12-01T15:26+08:00 — 自动退场用例改为量宽限期时长，消除满载时的假失败

发布脚本在 `pnpm test` 上中止，失败项是 `test/autodetach.spec.ts > 最后一条 attach 断开 → 宽限期内仍在，超时后解绑`：`expected [] to include 'auto1'`。

**定责：测试侧的时序假设，不是产品缺陷。** 证据：

1. 产品侧只有四条退场路径（`unwatch`、web `DELETE /api/projects/:name`、宽限计时器、浏览器 SSE 关闭后的宽限），没有任何「断开即退场」的路径；计时器到点后还会二次校验 `owner === 'agent' && isIdle`（`src/web/daemon.ts#maybeScheduleAutoDetach`）。attach 一个未注册项目会直接抛错，所以 `watch` 当时是成功的。
2. 用例原本是「断开 → `sleep(80ms)` → 断言还在」，而宽限期是 400ms：它要求"这 80ms 睡眠 + 一次 HTTP 往返"必须在 400ms 内跑完。跑全量时 35 个文件并行 + 真浏览器，事件循环会被推迟 —— 失败那次 `collect` 从平时 64s 涨到 127s，`duration` 28s（平时 21s）。
3. 把宽限期从 400ms 缩到 10ms 的临时副本能精确复现同一句断言失败（`expected [] to include 'auto1'`），说明这条消息的含义就是"检查跑起来时宽限期已经过完"，与产品是否提前退场无关。
4. 单文件连跑 10 次全过；40 个 CPU 占满进程时该用例自身耗时从 ~500ms 涨到 ~973ms，同一窗口的余量在明显缩水。

**修法（只改测试）**：

- 不再抽样"中途某一刻还在"，改为量「从断开到消失」的时长，断言 `goneAt - closedAt >= GRACE_MS - 5`。忙的时候只会测得更久，方向上安全；而且比原来更严格 —— 它直接验证宽限期真的被兑现。断开后立即断言一次仍在，保留"不是立刻退场"这一事实。
- 第二个用例 `sleep(50)` 后重新 attach 有同一类风险（宽限期过完会 attach 到已解绑项目），改为 `waitFor(agentConns === 0)`：既保证 daemon 已排上计时器，又不依赖固定睡眠。

**反向验证（证明没变成恒真断言）**：把 `autoDetachMs` 改成 0（模拟"断开即退场"的真实回归）后，新断言如期失败：`expected 145 to be greater than or equal to 395`。

验证：单文件 15 次全过（含 40 进程满载下连跑 5 次）；`pnpm check` 0 错误、`pnpm --dir ui typecheck` 0 错误、完整 `pnpm test` 连跑 2 次均 35 文件 482 用例全绿、`pnpm build` 通过。提交 adb8935。
