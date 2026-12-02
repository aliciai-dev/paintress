# SPEC: 使用面收口 —— preset 批量与精简响应、写冲突重试、CLI 帮助、提示词推拉分离

## Context

另一个会话里的 agent 用了 paintress，交了四条反馈。我要先判定哪条成立，因为「按反馈改」和「按病因改」是两件不同的事。

四条逐条核对（证据在括号里）：

| 反馈 | 判定 | 依据 |
| --- | --- | --- |
| ① 连续 9 次 `preset set` 被 read-before-write 守卫打断，每次回吐 3KB+ | **误归因 + 真成本** | `RETRYABLE — File modified since read` 不是 paintress 的文案，它出自 pi-lens 的读守卫，只拦原生 `edit`/`write`；paintress 自己的守卫是「文件在读入后被其他程序修改，拒绝覆盖」（`src/doc/io.ts`）。但「一次只 set 一个 key」「每次都回吐全量 items+groups」「每次 set 都触发一遍全项目 preset blast 扫描」属实 |
| ② 并行 5 个 set 全败，且没写「同文件必须串行」 | **部分属实** | 单个 MCP 进程内 preset 路径全同步，不会互相撞；跨进程/跨会话才会撞上 `expectedMtimeMs`（`src/doc/io.ts`），且**没有重试**，文案也没说下一步。文档确实从未声明单写者 |
| ③ CLI 子命令没有 help | **属实** | `--help` 不在 `FLAG_KEYS` 里 → `parseArgv` 返回 null → 只打一行顶层用法并退出 2；`preset set <dir> <key> <type> <value>` 的位置参数顺序只存在于 `src/cli.ts` 顶部注释里，永不打印 |
| ④ 没有比例尺寸 | **属实** | `Sizing` 只接受数字 / `$var` / `fit_content(…)` / `fill_container(…)`（`src/schema/scalars.ts`）；写 `"33%"` 会让整份文档 `loadDoc` 抛错，不是忽略而是读不进来 |

顺带量到的第二个问题，也是本轮主线：**提示面总量约 26KB（≈6–7k tokens），而且是常驻上下文**。MCP instructions 5085B、23 个工具描述 5679B、55 条字段描述 3401B、`skills/paintress/SKILL.md` 11679B。同时那 2KB 的完整 CLI 用法只躺在源码注释里 —— 该说的没说，不该常驻的全在常驻。

## Goal

agent 学用 paintress 的常驻提示面砍掉一半以上，且不因此多踩坑：细节改成「要的时候一条命令拉出来」。写路径不再因为一次只改一个 key、或两个进程同时写而反复失败。

## Scope

本轮做四件：preset 批量写 + 最小响应、写冲突自动重试与单写者声明、CLI 逐命令 `--help`、提示词推拉分离（含预算测试）。

本轮不做：百分比/比例尺寸（进 `FUTURE.md`，附触发条件）；`establish`/`adjust` 的跨文件事务（FUTURE 已有条目，本轮的重试不覆盖它）；查看器 UI；`Retryable` 之类的协议级错误码（MCP 错误仍是文本）。

## Decisions

- **D1 读守卫那条按误归因处理，但按真因下药**：不改 paintress 的守卫，改为在提示词里写死「设计稿一律只用 paintress 工具，不碰原生 read/write/edit」。理由：守卫本身是对的（人可能在编辑器里改同一份稿），错误在使用方式；换个提示词就能让症状消失。
- **D2 `preset set` 接受数组，一次读一次写**：`action:"set"` 增加 `tokens` 数组，单条 `key`/`type`/`value` 继续可用。理由：9 次调用变 1 次，同时把 9 次全项目 blast 扫描压成 1 次。
- **D3 preset 写操作默认只回「这次动了什么」**，全量列表要显式 `verbose:true`。理由：调用方需要的是确认，不是镜像；要全量本来就该调 `list`。
- **D4 写冲突自动重试 3 次，仍失败才报错，且文案给出下一步**。理由：冲突绝大多数是另一个进程毫秒级抢先，重试一次就好；让 agent 自己处理等于让它猜。
- **D5 CLI 帮助是拉取式的单一事实来源**：命令树写进代码里的 `USAGE` 表，`paintress help`、`paintress <cmd> --help`、`paintress <cmd> <action> --help` 都从它渲染。理由：注释不会漂移，但也不可读；表既能打印又能被测试。
- **D6 提示词按「默认极短 + 细节可拉取」重排**，并给每个面设字节预算，用测试守住。理由：没有人会在加功能时回头删提示词，只有测试会。
- **D7 `paintress_font` 的写动作跟随同一规则**（只回变更，全量走 `list`）。理由：同一个代码模式，同一个 token 成本；只改一处会留下不一致。
- **D8 百分比尺寸不进本轮**。理由：它是能力缺口而非提示成本，且要动 schema 风味分叉、渲染、SVG 几何降级、截图与格式规格，值得单独一份规格。

## Approach

**preset 批量。** `project.ts` 新增 `setPresets(from, inputs[])`：只读一次预设文件、逐条校验（key 形状、type、value 归一化）、**全部通过才**一次 `saveDoc`；`setPreset` 退化成单元素包装，保证两条路径同一套规则。任一条不合法就整体不写，报错指出第几条、哪个字段。

**最小响应。** preset 的写动作统一返回 `{ ok, path, changed, count }`：token 操作 `changed` 是 `[{key,type,value}]`，group 操作是 `[{group,target}]`，remove 是 `[{key}]`。`verbose:true` 时追加 `items` 与 `groups`。`notifyPresetBlast` 对批量调用只发一次，带上全部变更项。

**写冲突重试。** `io.ts` 新增 `retryOnFileChange(fn, {attempts:3, jitterMs:20})`：捕获 `FileChangedError` 后等一个抖动再重跑整个「读→改→写」闭包，因为闭包里每次都会重新 `loadDoc`。接入两处：`tools.ts` 的 `write()`（覆盖 update/insert/delete/move/batch）与 `project.ts` 的 preset/font 写入。重试次数耗尽时抛出的错误带上「另一个进程刚改过这个文件，稍后重试一次即可」，让 agent 知道这是可重试的。`applyEstablish`/`applyAdjust` 不接重试（两文件事务不在本轮）。

**CLI 帮助。** 新增 `src/usage.ts`：`USAGE` 是一张「命令 → 用法行 + 一个例子 + 相关 flag」的表，`preset`/`component`/`font` 按 action 再分一层。`main` 先处理 `help` 命令与 `--help`/`-h` 标志，再进 `parseArgv`；`parseArgv` 遇到未知标志改为抛出携带命令名的错误，`main` 据此打印**该命令**的用法（退出 2），而不是笼统的顶层一行。`preset set` 同时接受位置参数的老形式与 `'[{"key":…}]'` 数组形式，两种都进 help。

**提示词推拉分离。** `INSTRUCTIONS` 只留四条不变量：作画前 `paintress web`、设计稿只用 paintress 工具、`new → query/get → 写 → validate → screenshot` 一条链、收工 `clear_changes`。23 个工具描述统一成「一句职责 +（必要时）一个例子」，参数细节与长解释删掉，因为 `paintress help <cmd>` 与 README 承载它们。字段级 `.describe()` 只留「猜错会写坏」的那几个（`path`、`board`、`scale`、`tokens`）。`SKILL.md` 收缩成决策树 + 踩坑清单 + 一句「细节用 `paintress help`」，删掉与 instructions 重复的 viewer/端口/watch/安装段落。

## Data & contracts

`paintress_preset` 的 `set`（其余 action 不变）：

```json
{ "action": "set", "path": "design/",
  "tokens": [{ "key": "color-brand", "type": "color", "value": "#205080" }],
  "verbose": false }
```

成功响应（默认）：

```json
{ "ok": true, "path": "design/__preset.ptr",
  "changed": [{ "key": "color-brand", "type": "color", "value": "#205080" }],
  "count": 1 }
```

`verbose:true` 追加 `items`（全部 token）与 `groups`（全部谱式组）。批量中任一条非法 → 不写盘，错误文本含 `tokens[2].value` 这类定位。

CLI 对应形态两种都支持：

```bash
paintress preset set design/ color-brand color '#205080'
paintress preset set design/ '[{"key":"color-brand","type":"color","value":"#205080"}]'
```

`paintress help` 输出结构（`--help` 是同一份文本的子集）：

```text
paintress <command> …            一行总览
每命令：
  usage:  paintress preset set <dir> <key> <type> <value> | '<tokens-json>'
  example: paintress preset set design/ color-brand color '#205080'
  flags:   --name
```

## Files

- `src/doc/io.ts`：新增 `retryOnFileChange`，`FileChangedError` 文案补重试指引。
- `src/doc/project.ts`：`setPresets` 批量实现、preset/font 写动作返回形状、单次 blast 通知。
- `src/mcp/tools.ts`：preset/font handler 接批量与最小响应、`write()` 接重试、23 个描述与字段描述重写。
- `src/mcp/server.ts`：`INSTRUCTIONS` 重写为四条不变量。
- `src/usage.ts`（新）：`USAGE` 命令表 + `renderHelp` 渲染。
- `src/cli.ts`：`help` 命令与 `--help` 处理、未知标志的错误路径、`preset set` 双形态。
- `skills/paintress/SKILL.md`：收缩为决策树 + 踩坑 + help 指针。
- `README.md` / `README.zh-CN.md`：单写者与冲突排错、`paintress help` 入口、`verbose` 说明。
- `.agents/memory/FUTURE.md`：百分比尺寸条目（含触发条件与两种可选语法）。
- `test/project-presets.spec.ts`、`test/mcp.spec.ts`、`test/cli.spec.ts`、`test/docs.spec.ts`：见 Verification。

## Milestones

**M1 — preset 批量 + 最小响应（含 font）。** `setPresets` 一次读一次写；MCP 与 CLI 都能收数组；默认响应只含 `changed`/`count`；`verbose:true` 回全量；批量失败零落盘。验收：9 个 token 一次调用写完，响应 <200B；构造一条非法 token，文件 mtime 不变。

**M2 — 写冲突重试 + 单写者声明。** `retryOnFileChange` 接入 `write()` 与 preset/font 写入；耗尽的错误带下一步；SKILL/README 写明同文件单写者。验收：单测里在 load 与 save 之间手动改 mtime，写入仍成功；连续 3 次都冲突时错误文本含「稍后重试」。

**M3 — CLI 帮助。** `src/usage.ts` + `help` 命令 + `--help`/`-h` + 未知标志按命令报错。验收：`paintress help`、`paintress preset --help`、`paintress preset set --help`、`paintress insert --help` 各打印对应块并退出 0；`paintress query a.pen --nope` 打印 query 的用法并退出 2。

**M4 — 提示词重排 + 预算测试。** 三个面按目标重写，`docs.spec.ts` 增加字节预算断言。验收：instructions ≤1500B、工具描述合计 ≤4500B、字段描述合计 ≤1500B、`SKILL.md` ≤7000B、四者合计 ≤15KB（今 25.8KB）；四条不变量仍在 instructions 里逐条可命中。

**M5 — 收尾。** FUTURE 条目、README 双语同步、`.agents/implementations/` 变更记录。验收：`pnpm check`、`pnpm test`、`pnpm build` 三条全绿。

## Verification

- `pnpm check`、`pnpm test`、`pnpm build` 全绿，缺一不算完成。
- 新增用例：批量原子性（坏 token 不落盘）、`verbose` 两种响应形状、`retryOnFileChange` 在 mtime 抖动下最终成功、冲突耗尽时的文案、每个 `--help` 的退出码与输出块、未知标志归属到正确命令。
- `docs.spec.ts` 的字节预算断言按 M4 的五个数字写，超限即失败。
- 手工一遍：在临时项目里用 MCP 一次写 9 个 token，`ls -l` 只变一次 mtime；`paintress preset set --help` 与 `paintress help` 打印内容与代码一致。

## Risks

1. **最小响应是破坏性形状变更**：外部脚本或文档示例可能读 `items`。缓解：`verbose:true` 保留旧形状，README 与 SKILL 明确「要看全量调 `list`」，`docs.spec.ts` 断言 README 提到 `verbose`。
2. **自动重试会掩盖真冲突或形成活锁**：写入从「失败即报」变成「最多 3 次」。缓解：次数与抖动写死，耗尽后必须报错、不静默成功；重试只覆盖单文件闭包，不碰两文件事务。
3. **砍提示词砍掉 agent 真需要的知识**：字节省了，行为退化却要更贵的方式发现。缓解：每条被删的规则必须先有落点（`help`/README/错误文案），并留一条预算测试保证四条不变量在场；改完自己冷读一遍 instructions 判断能否独立开工。

## Open questions

（无）
