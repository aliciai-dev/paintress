# 已完成

> 只放已收口的工作：摘要、证据指针、历史附录。
> 不在这里重述规格（给指针），也不留未完成项。

## 摘要

### 装框架与格式规格（2026-11-10）

- agent-framework v1 adoption：`AGENTS.md` 索引化、记忆契约落地、6 行覆盖表 0 OPEN。
- 格式规格 `format/spec.yaml` v0.2.0：pen_profile（冻结）/ ptr（演进）双层，17 处 enum_ref 交叉校验。
- 版权调研 `specs/pen-format-licensing.md`：结论「风险低」，三条红线（不复制文档原文 / 不触发竞争条款 / 商标）。
- 证据：`.agents/implementations/2026-11-10-stage1-core.md` 等。

### 阶段 1 — MCP 工具层 + CLI（2026-11-10）

- 9→12 个 MCP 工具；`paintress` CLI 19 个子命令。
- schema（Zod）、doc（原子写 + mtime 防覆盖）、ops（query/get/update/insert/delete/move/batch）。
- 证据：`.agents/implementations/2026-11-10-stage1-core.md`、`-stage1-mcp-cli.md`。

### 阶段 2 — 渲染器 + 截图（2026-11-10）

- `.pen` → HTML（每节点 `data-node-id`）、变量内联、ref 展开、样式/布局映射、Playwright 截图。
- 视觉验收通过（looker 代看 6 项判据全过）。
- 证据：`.agents/implementations/2026-11-10-stage2-render.md`。

### 阶段 3 — 统一 web 进程（2026-11-10）

- 单实例 daemon（lockfile）、UDS 控制面、HTTP 3316、SSE 热重载、按需 chokidar、idle 自动退出。
- 关键修正：连接存活替代 PID 轮询、UDS 优先、路径穿越双重校验。
- 证据：`.agents/implementations/2026-11-10-stage3-web.md`。

### 阶段 3.5 — Solid + Vite 前端（2026-11-10）

- `ui/` 子包：sidebar（项目/设计稿/标记）+ iframe 预览 + URL 状态同步 + SSE 热重载。
- daemon 改为 JSON API + 静态托管（`/api/*`、`/render/*`、`/files/*`、SPA 回退），保留无前端时的降级页。
- 版本：solid-js 1.9.18 + vite 8.3.7 + vite-plugin-solid 2.11.15（唯 4 个直接依赖）。
- 证据：`.agents/implementations/2026-11-10-ui-solid.md`。

### 阶段 4（部分）— 点击选中 + 会话短号 + 变更高亮（2026-11-10）

- 点击节点 → `#1 #2 #3` 短号 → `paintress_marks` 供 AI 读取映射 → 可用短号指代。
- 变更高亮：写工具 mark() → daemon ChangesStore（1.5s 合并 / 60s TTL）→ 前端琥珀色脉动。
- 期间修复：sandbox 缺 allow-scripts 导致回调被拦、hover 盖住选中框、`$` 前缀判断过宽、变更通知路径与最深根匹配。
- 剩余：嵌套层级切换（见 `FUTURE.md#阶段 4 剩余`）。
- 证据：`.agents/implementations/2026-11-10-stage4-marks.md`。

### 当前质量基线（2026-11-11 更新）

- `tsc --noEmit`：root 与 ui 双端 0 错误
- `pnpm test`：10 文件 **137 用例全绿**
- `pnpm build`：daemon 56 kB + ui 28 kB
- 端到端实测：点击三节点得 `#1 #2 #3`、CLI 改节点后前端精确高亮、控制台零错误

### 阶段 6 — 画布交互（2026-11-11）

- 渲染器顶层节点输出 `data-board*`；视口控制器（滚轮锚点缩放 0.1–4 / 空格·中键·空白拖拽平移 / fit）落地在 iframe 内，只变换 `.ptr-canvas`。
- 画板条（≤1 画板时隐藏）+ 平滑聚焦；`Ctrl/Cmd+0` 100%、`Shift+1` fit；视口按「项目+文件」写 localStorage，刷新保持。
- 短号聚焦改为视口居中；拖拽超过 3px 吞掉后续点击，避免误选中。
- 顺带修复：刷新后 `?file=` 丢失（深链只剩 project）。
- 证据：`.agents/implementations/2026-11-11-stage6-canvas.md`（含浏览器实测数字）。

### 仓库迁移到 aliciai-dev（2026-11-11）

- GitHub Transfer 完成，旧地址 `C-Thun/paintress` 自动重定向；迁移时本地与远端均为 14 个 commit。
- 新 clone 重建通过：`pnpm install` / `build` / `test` 全绿（117 用例），基线不变。
- 顺带修复 pnpm 11+ 构建白名单字段失效（`allowBuilds` 取代 `onlyBuiltDependencies`）。
- 证据：`.agents/implementations/2026-11-11-repo-migration.md`、`2026-11-11-pnpm-allow-builds.md`。

### 阶段 4 剩余 — 嵌套层级切换（2026-11-11）

- `Alt`+点击选上一层；`Alt`+滚轮上/下一级（普通滚轮已是缩放，层级导航让给 Alt；裁决理由记录在实现记录里）。
- 顺带修复：焦点类选择（点标记 / 层级切换）面包屑不同步，`chainOf()` 成为唯一来源。
- 证据：`.agents/implementations/2026-11-11-stage4-nesting.md`。

### 阶段 5 前哨 — 发布打包与多客户端接入（2026-11-11）

- 发布产物修整：`exports["./mcp"]` 真实产出、`ui/dist` 入包、`prepack` 跑 `verify:pkg` 自检；tarball 51.4 kB / 11 files。
- 修掉 bin 经 npm 符号链接执行时静默退出（入口判定改 realpath 比对）。
- 新增 `paintress install` / `doctor` / `mcp-config`：五家客户端（Claude Desktop / Cursor / VS Code / Codex / pi）幂等写入，改动前备份，保留他人条目。
- dts 复测仍失败（`NodeSchema` TS7056），0.1.0 不发类型产物。
- 证据：`.agents/implementations/2026-11-11-stage5-publish-prep.md`。

### npm 首发（2026-11-11）

- `paintress@0.1.0` 与 `0.1.1` 已发布，**unscoped 根包名到手**（相似度过滤未拦截），`latest = 0.1.1`。
- 从 registry 安装验证：bin 可用、`ui/dist` 随包、MCP 握手正常、`install`/`doctor`/`mcp-config` 可用。
- 记录：`.agents/implementations/2026-11-11-publish-npm.md`（含 token 范围排障与 `0.0.0-stage` 占位说明）。

### 品牌与文档（2026-11-11）

- logo 矢量化：`assets/logo.svg`（两色 2 个 path，562×884，11.8 KB），与原图轮廓 IoU 92.8%。
- 查看器应用品牌两色（主蓝 `#254E8A`、1964 金 `#97885F`），侧栏嵌入 logo。
- 双语 README（英文主文件 + 中文互链），文末附「给 AI 的安装手册」（先检测后安装、多 agent 幂等注册）。
- 随包 skill `skills/paintress/SKILL.md`；CI 与 OIDC 发布工作流入仓。
- 证据：`.agents/implementations/2026-11-11-brand-docs-skill.md`。

### 发布 0.2.0 / 0.2.1（2026-11-12）

- `0.2.0`：install/doctor/mcp-config、随包 skill、双语 README、品牌图标与米白底界面、CI/发布工作流。
- `0.2.1`：版本号去硬编码（此前 MCP serverInfo、ping、`.ptr` generator 都写死 0.1.0）。
- 安装链路实测通过：全局安装 → `doctor` 解析出裸命令 → `install pi` 写入配置 → MCP 握手报 0.2.1。
- 证据：`.agents/implementations/2026-11-12-version-and-release-0.2.md`、`2026-11-12-icon-and-cream-ui.md`。

### 编码评审与修复（2026-11-12）

- 修复客户端检测、dry-run 布尔解析、配置权限保留、TOML 转义/重复表、超大画布缩放下限、Alt 横向滚轮，以及 OIDC 发布工作流的 npm CLI 与手动触发问题。
- 新增 9 个回归用例；最终 11 文件 170 用例全绿，真实 Chromium 验证通过。
- 记录与剩余风险：`.agents/implementations/2026-11-12-code-review-fixes.md`。

### 客户端覆盖扩到 7 家（2026-11-12，0.3.0）

- 新增 `windsurf`（`~/.codeium/windsurf/mcp_config.json`）与 `opencode`（`~/.config/opencode/opencode.json`）。
- OpenCode 双布局（`mcp.servers` 版本 / `mcp` 旧版）按已有文件探测，`--opencode-layout` 可强制；条目模型从 `rootKey`+`needsType` 泛化为 `rootPath` + `typeValue`/`commandForm`/`extraFields`。
- 双语 README 补「不在列表里怎么接」三步（定位配置 → 对照形状 → 打印片段）与「加一条 spec 即可内置」。
- `0.3.1` 修掉 npm 11 的 `bin` 前缀陷阱（`./dist/cli.js` 会被规范化并每次发版告警）并补 `paintress --version`。
- 证据：`.agents/implementations/2026-11-12-windsurf-opencode.md`（178 用例全绿 + 真实 opencode 配置合并实测 + 从 registry 全新安装验证）。

### 首批六项（2026-11-12）

- 变更通知测试：捕获真实通知 Promise 后用 `until()` 轮询；按本次新生成的节点 id 断言，不再受 1.5s 合并窗口导致的数组长度变化影响。
- 变更高亮：**线宽保持 2px**（1px 会与设计本身的描边混淆，operator 2026-11-12 裁决），1.4s × 3 轮脉动改为 2s 无限透明度往返（100% ↔ 25%），并加 `prefers-reduced-motion` 关动画。
- 项目解绑线：`ProjectEntry` 增 `owner`（agent / manual）；agent 自动注册的项目在最后一条 attach 断开、且无浏览器 SSE 时宽限 45s 后退场；`DELETE /api/projects/:name` + 项目行悬停 ×；`POST /api/shutdown` + 侧栏「关闭服务器」。破坏性接口要求 `x-paintress: 1` 头（跨站请求会触发预检，daemon 不应答预检）。
- 画板级截图：`RenderResult` 增 `boards`（顶层包围盒）；`paintress_screenshot { board }` / `shot --board`，匹配 id → name → 模糊，多命中报歧义并列候选，不猜。
- 版本升级提示：`src/web/update-check.ts` 查 npm latest（成功缓存 6h / 失败 10min，后台刷新永不阻塞、失败静默；`updateCheck` 默认关、CLI 开启）；徽章变上下两层（下层锈红加粗），点击弹窗给可复制提示词 + GitHub。
- 新增 `ui/src/confirm.tsx`：`Modal`（壳）+ `Confirm`（危险动作），解绑与关停两处复用。
- 评审补强（2026-11-13）：移除高亮 `box-shadow` 的 `!important`（它会使透明度关键帧失效）；关停时结束 agent/socket 与 SSE 活跃连接并准确计数；新增轻量 `/api/version` 轮询让首次后台探测结果自动出现；`shot --board` 缺值改为明确报错。
- 新增 `ui/src/frame-style.ts` 作为 iframe 样式唯一来源，`test/viewer-style.spec.ts` 用真实 Chromium 约束透明度确实变化。
- 质量基线：`tsc` 双端 0 错误，**16 文件 228 用例连续两轮全绿**，`pnpm build` 通过（dist 5 文件 148.6 kB、ui 42.3 kB）；查看器实测（Chromium / zh-CN）确认徽章自动出现、2 条长连接计数与关停后进程退出码 0。
- 证据：`.agents/implementations/2026-11-12_2*_*.md`（首批六条）与 `.agents/implementations/2026-11-13_*review-fixes*.md`（评审修正）。

### 0.5.0 发版排障与 --retag 恢复路径（2026-11-13）

- `v0.5.0` 首推 tag 时 publish 与 ci 同时失败，根因是**测试钩子的时间预算**而不是代码：`viewer-style.spec` 的 `beforeAll` 用 vitest 默认 10s `hookTimeout` 启动 chromium，而 CI runner 上的冷启动实测约 26s（同一次运行里 `shot.spec` 首用例耗时即为此）；钩子超时后 `afterAll` 又对 `undefined` 调 `close()`，把根因盖成 TypeError。
- 修法：该钩子抬到 60s 并判空；`shot.spec` 6 个用例的 30s 抬到 60s（首启占 26s，余量太薄）。
- 新增 `pnpm release --retag`：确认版本未上 registry → 跑同一套 gates → 把同名 tag 移到 HEAD 并 force push，用同一版本号重发；已发布版本拒绝移 tag。publish 失败时脚本直接打印这条恢复命令。
- 结果：tag 落在 `a5b38e8`，publish success（run 43282146161），`paintress@0.5.0` 在 registry 上且带 provenance attestation；本地 17 文件 233 用例全绿。
- 重复门禁与 CI 成本（publish 重跑同一 SHA 的测试、无 Playwright 缓存）已记入 `FUTURE.md#发布工作流的重复门禁与 runner 成本（2026-11-13）`。
- 证据：`.agents/implementations/2026-11-13_0242_release-retag-and-hook-timeout.md`。

### 发布链路提速：publish 校验 ci 结论而非重跑（2026-11-13）

- `publish.yml` 不再跑测试、不再装 Chromium：改为轮询「同一提交的 ci 结论」（`gh api`，上限 10 分钟），success 才 build + `verify:pkg` + `npm publish --provenance`。同一套用例在两条流水线上各跑一遍只是把抖动概率翻倍。
- 逃生口：`workflow_dispatch` 勾 `skip_ci_check`（仅在 ci 自身故障时用，记录在 run 里）；dispatch 时若该版本已上架则跳过发布（用于不改版本号验证流水线），tag 推送不跳。
- `ci.yml` 加 `actions/cache@v4`（钉 v4.3.0 SHA）缓存 `~/.cache/ms-playwright`：命中时安装 22s → 13s。
- 实测（2026-11-13）：ci 单 job 62s；publish **71s → 29s**（dispatch 复跑）；门禁抓到的是正确的那次 ci run。
- 校验：门禁脚本用桩 `gh` 跑 6 个场景、发布步骤用桩 `npm` 跑 3 个场景，全部符合预期；`shellcheck` 干净。
- 证据：`.agents/implementations/2026-11-13_0314_publish-gate-and-ci-cache.md`。

### 查看器「画前必起」：幂等 ensure + 写前兜底（2026-11-13）

- `paintress web` / `web --daemon` 幂等：已在跑就复用（打印真实 pid/端口/URL），并发启动只留一个进程；`ping` 增 `port`，`queryDaemon()` 成为唯一存活判据；子进程早退报退出码而非干等超时。
- MCP initialize 下发 `instructions`（查看器优先 + 幂等声明 + 工作流），新增第 14 个工具 `paintress_viewer`；写工具执行前 best-effort 再 ensure 一次（仅 stdio 入口开启）。
- `SKILL.md` 增「Start the viewer before you draw」；README 双语同步。质量基线：双端 `tsc` 0 错误、**18 文件 257 用例全绿**、`pnpm build` 通过。
- 证据：`.agents/implementations/2026-11-13_2138_idempotent-viewer-ensure.md`。

### 设计稿笔记 + 项目预设 + 组件画廊（2026-11-13）

- 笔记：同名 `.md` → 画布左上角按钮 → 左侧固定宽抽屉（画布收窄），marked 懒加载 + 输出策略（原样 HTML 转义、链接白名单）；`/events` 同时监听笔记与预设文件。
- 预设：`__preset.ptr`（值走原生 `variables`，类型/名称走 `x-paintress.presets`）；渲染/截图/校验/写前检查共用合并副本，保存永远写原文档（不烤值）；`paintress_preset` + CLI `preset` + `GET/PUT /api/presets`。
- 组件：`__components.ptr`（`reusable` 节点）+ 只读画廊（148px tile）；`paintress_component insert` 复制时展开 ref、重排 id，复制件自包含。
- 界面：新增 `panel` / `tool-rail` / `notes-drawer` / `preset-panel` / `component-gallery` 五个组件与 `markdown.ts`；图标内联，不新增图标库。
- README 双语重写（不再以 `.ptr`/格式术语开头，用户文档里拿掉 `.ptr`）；`server.json` 入仓并在 `verify:pkg` 校验版本。
- 质量基线：双端 `tsc` 0 错误、**22 文件 286 用例全绿**、`pnpm build` + `verify:pkg` 通过；新增真实 Chromium 交互回归。
- 证据：`.agents/implementations/2026-11-14_0127_notes-presets-components.md`。

### 弹窗落到宿主浏览器 + 提示词只说「跑 paintress web」（2026-11-14）

- 根因两个：`openBrowser` 在 WSL 里走 `xdg-open`（WSLg 下有 `DISPLAY`，于是开 WSL 内的 Linux 浏览器）；提示词里还写着让 agent 自己开浏览器 / 把 URL 交给用户。
- 修：WSL 判定（`WSL_DISTRO_NAME`/`WSL_INTEROP`/内核 release）→ `wslview` → `powershell.exe Start-Process` → `cmd.exe start` → `explorer.exe`；一个都没有就不弹，绝不回退 `xdg-open`。
- 提示词：MCP `instructions`、`paintress_viewer` 描述、`SKILL.md` 统一成「作画前跑 `paintress web`，到此为止」；去掉 `openedBrowser` 字段与「把人指向 URL」的 hint。
- CLI：裸 `paintress web` 改成幂等且立刻返回（窗口由它自己开），占住终端的形态改名 `--foreground`，`--daemon` 留作别名；`ensureViewer` 用 `--no-open` 拉起子进程并用项目深链弹一次（只有一个窗口、落在本项目）。
- 实测（本机 WSL2 + WSLg）：`paintress web` → Windows 侧 Firefox 窗口带 paintress 标题；裸 `web` 幂等复用、`ping`/`stop` 正常。
- 质量基线：双端 `tsc` 0 错误、**22 文件 297 用例全绿**、`pnpm build` 通过。
- 证据：`.agents/implementations/2026-11-14_0428_wsl-host-browser-and-minimal-viewer-prompt.md`。

### 全收工后窗口自己关 + 倒计时卡片重做（2026-11-14）

- 根因：10s 倒计时只挂在「项目归零」路径上，daemon `shutdown` 直接进静态「服务已关闭」页；且没人验证过 `window.close()` 能不能关。
- 实测结论：Chrome 允许脚本关闭 **history.length === 1** 的标签（与谁打开无关，`--headless=new` 同样成立）；`pushState` 到 2 就被拒。查看器路由只用 `replaceState`，故正常路径关得掉。
- 改：项目归零 / SSE `shutdown` / 手动关服务器三个入口统一进 `startLeave()`（idle | closed，10s，不重置秒数）；归零后 `window.close()`，600ms 仍活着 → 明说「浏览器不允许自动关闭」；agent 重新接入撤销。
- 视觉：细线进度条换成 72px 环形进度 + 居中秒数，顶部 2px 蓝→金发丝线，最后 3 秒转金；`prefers-reduced-motion` 全关；秒数只出现一次，读屏用 `sr-only` 播报。
- 质量基线：双端 `tsc` 0 错误、**23 文件 300 用例全绿**、`pnpm build` 通过；新增 `test/viewer-leave.spec.ts`（3 用例，真实 Chromium，含「关不掉」分支）。
- 证据：`.agents/implementations/2026-11-14_1443_autoclose-window.md`；决策见 `.agents/memory/ARCHITECTURE.md#D-009`。

### 查看器三件：属性面板 / 快速切换 / 单帧导出（2026-11-14）

- `GET /api/node` 返回磁盘原始节点 + 变量表（预设打底、本地优先）；`InspectorPanel` 复用 Panel 壳，
  分标识/几何/布局/外观/文本/其它，颜色出色块、`$var` 出解析值，**只读**。点空白现在会取消选中。
- `QuickSwitch`（`Ctrl/Cmd+K`）：过滤 + ↑↓ + Enter，侧栏保留；iframe 换稿改用 `location.replace`，
  不再给标签加浏览历史（否则自动关窗失效，D-009）。
- `GET /api/export`：画板级 PNG，2x/1x/0.5x；1x = 查看器 `1:1`；单边超 8192 等比压回；
  `X-Paintress-Scale` 报告实际倍率；无 Chromium 501。
- 截图倍率统一：MCP/CLI `scale` 0.2–2 连续、**默认 0.8**（agent 自审图），与查看器同一套 1x 定义。
- 证据：`.agents/implementations/2026-11-14_2050_viewer-a-batch.md`。

### 渲染器 C1–C3：弧形/圆环、圆角多边形、网格渐变（2026-11-14）

- 椭圆弧形/圆环改内联 SVG（画板像素坐标系，viewBox = w×h），整圆实心仍走 div；填充只支持纯色，否则降级并说明。
- 多边形 `cornerRadius` 用「内切圆退让 + 二次贝塞尔」；需要数值宽高，否则回退 clip-path。
- `mesh_gradient` 每格一层径向渐变 + 平均底色，超过 144 格或网格不完整时保持旧的单色降级。
- 证据：`.agents/implementations/2026-11-14_2052_renderer-c-batch.md`。

### 画谱 B1–B6：token 分类、preset 组、audit/establish/adjust（2026-11-14）

- token 类型扩到 color/radius/spacing/font；preset 组存 `x-paintress.presets.groups`，节点 `preset` 引用在渲染时叠加。
- `paintress_audit`（只读）、`paintress_establish`（默认 dry-run）、`paintress_adjust`（默认 dry-run，apply 只写预设文件）；
  `paintress_preset` 增 set-group / remove-group；预设面板按 kind 分组 + 组只读展示。
- 工具数 16 → 19；质量基线：双端 `tsc` 0 错误、**27 文件 350 用例全绿**、`pnpm build` 通过。
- 证据：`.agents/implementations/2026-11-14_2054_album-b-batch.md`；决策 `ARCHITECTURE.md#D-010`。

### A/B/C 批次审查与边界修复（2026-11-14）

- 审查范围为该批次的六个提交；确认并修复：空弧整圆、非正多边形圆角角度、iframe 焦点快捷键、ref descendants 计数、节点接口整树回传、CLI 小数倍率与 --apply、文档内 preset 组校验、establish 的字段越界/非法 key/类型混淆/覆盖与 mtime 风险、adjust 嵌套引用与空属性名、audit 的文本误判与数值类型混淆、ref 实例的 preset target。
- 同步 README、SKILL 与单元规格；剩余跨文件事务、SVG 描边对齐、精确 mesh、导出并发/内存、全项目 dry-run 范围记录在审查报告中。
- 质量基线：双端 `tsc` 0 错误、**28 文件 371 用例全绿**、`pnpm build` 通过。
- 证据：`.agents/implementations/2026-11-14_2140_review-abc-batch.md`。

### 设计系统引导 + 字体（Stage D/F，2026-11-15）

- 字号 token 单列（D0）：`fontSize` 落盘 number，老 `font` + 数字值读取归一；`PROP_TOKEN_KIND` 成为唯一映射，validate 加引用类型校验。
- 引导闭环：写路径 `hints`（等值 token / 缺字体 / 未登记 family）、`doc_info`/`new` 的 `designSystem`、预设种子（27 token + 6 组 + 2 个网络字体）、组件 `add` 上收。
- 字体：`__preset.ptr#x-paintress.fonts`（web/css/file/system/bundle + preview + metrics）；渲染按注册表注入并异步加载 CSS；截图等 `fonts.ready` 并回 loaded/missing/substituted；查看器出字体徽章；缺口进 validate/audit。
- 提示词：MCP `INSTRUCTIONS` 增设计系统段，20 个工具描述与 48 个参数说明改英文；SKILL/README 双语与 `TERMS.md` 同步；`test/docs.spec.ts` 锁文档。
- 质量基线：双端 `tsc` 0 错误、**30 文件 397 用例全绿**、`pnpm build` 通过。
- 证据：`.agents/implementations/2026-11-15_0101_fontsize-token.md`、`2026-11-15_0132_font-registry.md`、`2026-11-15_0132_design-system-guidance.md`；决策 `ARCHITECTURE.md#D-011`。

### 评审修复：字体栈顺序、查看器报告、CLI 接线、pen→ptr（2026-11-15）

- 替代字体紧跟它替代的真字体；generic 判断不再误判 `system-ui`。
- 查看器探针写回 daemon，`paintress_font list` 返回 loaded/missing 与来源稿。
- CLI 补齐 `component add`、`preset seed`、`font`、`render --embed-fonts`。
- 新增 `paintress_convert`（MCP + CLI）：`.pen` → `.ptr`，新 fileToken，源文件不动。
- 质量基线：双端 `tsc` 0 错误、30 文件 397 用例全绿。
- 证据：`.agents/implementations/2026-11-15_0224_font-review-fixes.md`。

### 查看器端口阶梯：默认 6033 + WSL 宿主可达性闭环（2026-11-15）

- 现场：`paintress web` 在 WSL 内自测 200，宿主浏览器「连接失败」——Windows 保留段 `3228–3327` 含 3316，`wslrelay` 绑不上就不建转发；这类失败在发行版内部完全不可见。
- 默认端口 3316 → **6033**。启动顺序固定为「宿主体检（保留段 + 独占可绑）→ 真正 listen → 端到端 nonce 复核」；候选 `127.0.0.1 × [6033,6133,6233]` → `0.0.0.0 × 同三端口`，六选一，本机占用/宿主保留段/宿主占用/转发不通一律换下一个。
- 显式 `--port` 不跳级（被占即报错）；`--bind auto|loopback|all` 钉死绑定面；`port: 0` 跳过宿主校验。
- `access{url,host,bind,windows,jumped,attempts}` 随 `pong` 上报，贯穿 `paintress_viewer`（含 `note`）/ `paintress web` / `paintress doctor`（新增 `net` 段）；旧版 daemon 不回该字段时按本机 loopback 兜底。
- 审查补齐：后台启动保留失败明细、并发启动复用胜者且不重复弹窗、`--bind` 冲突不再静默、all 模式无网卡地址不假成功、跳级后精简页显示实际端口；`open-browser` 真正复用 `shared/wsl.ts` 的 `isWsl`。
- 质量基线：双端 `tsc` 0 错误、**32 文件 417 用例全绿**、`pnpm build` 通过。
- 证据：`specs/web-bind-ladder.md`；`.agents/implementations/2026-11-15_0412_6033-wsl-0-0-0-0-agent.md`、`2026-11-15_0426_review-startup-reuse-diagnostics.md`；决策 `ARCHITECTURE.md#D-012`。

### 类型产物（2026-11-15）

- `dts` 债务收口：`tsdown` 恢复声明产出，包终于带 `.d.ts`（此前 0.1.x 干脆不发）。
- 做法：`src/schema/` 分出**手写公共类型面**（`*Node` / `PenDocument` / `PtrDocument`），schema 用 `TypedSchema<T>` / `TypedObject<T>` 显式标注输出；一致性由 `AssertSame` 编译期断言把关（断言不导出、不进声明）；`GraphicsBlock` / `StrokeBlock` 按 `typeof Fills` 引用标注，避免 union 内联多份。
- 产物名固定（`hash: false`）→ `dist/index.d.ts`，`exports` 同时给 `types` 与 `import`；`verify:pkg` 增加「声明文件存在 + 相对引用可解析 + 体积上限」三项。
- 体积：`index.d.ts` 1548 KB → **110 KB**（gzip 13 KB）；整包 tarball 从 164 KB 级上升到 ~330 KB，仍远小于注解前的 1.67 MB。
- 质量基线：`pnpm check` 0 错误、**34 文件 440 用例全绿**、`pnpm build` + `verify:pkg` 通过；另用一个独立 TS 消费方工程编译验证 `PenDocument` / `PenNode` / `FrameSchema.shape` 等公共面可用。
- 证据：`.agents/implementations/2026-11-15_1539_dts-debt.md`；决策 `ARCHITECTURE.md#D-013`。

### 变更高亮补齐 establish / adjust / preset（2026-11-15）

- 现象：只有 `update` / `batch` 这类走 `write()` 的操作会亮金边；`establish --apply`（在 `applyEstablish` 里直接 `saveDoc` 重写设计稿）与 `adjust` / `preset set`（只写 `__preset.ptr`）会改渲染却一条变更都不记 —— 页面刷新了但没有任何金边，看起来像高亮坏了。
- 做法：`applyEstablish` / `applyAdjust` 返回 `touched`（被改写节点 + 经 preset 组间接受影响的节点，见 `src/doc/album.ts#nodesAffectedByPreset`）；tools 侧统一 `notifyChanges`；预设工具按「传文件就用它、传目录就扫根下每张设计稿」登记。**daemon 协议不动** —— 页面刷新本来就由 preset watcher 触发（`src/web/daemon.ts#/events` 同时监听 `__preset.ptr`）。
- 仍缺：`paintress_font` 的 `add/remove/default`（见 `FUTURE.md#Improvements`）。
- 质量基线：`pnpm check` 0 错误、**34 文件 454 用例全绿**、`pnpm build` 通过（ui 产物 hash 未变，本轮没动前端）。
- 证据：`.agents/implementations/2026-11-15_1854_highlight-covers-establish-adjust-and-preset-writes.md`。

### 高亮评审补漏：子目录与 seed（2026-11-15）

- `preset` 传目录时从只扫根目录改为递归：枚举逻辑提取成 `src/web/registry.ts#listDesignFiles`，与查看器共用深度、隐藏目录与项目文件过滤规则。
- `preset seed apply:true` 也接入通知；新增的 `nodesAffectedByPresets` 合并计算新建 token / 组，只遍历每份设计稿一次。dry-run 不通知。
- 两条都先有失败回归再修；`pnpm check` 0 错误、**34 文件 455 用例全绿**、`pnpm build` 通过。
- 证据：`.agents/implementations/2026-11-15_2050_review-highlight-nested-designs-and-seed.md`。

### 标记路径分段 + 定位画板（2026-11-30）

- 现象：侧栏标记的第二行是祖先链用 ` / ` 拼成的字符串，而设计稿里的节点 name 本来就带 ` / `（`Shell / Browse / View`、`Panel / Viewer 中列`）。两种信息撞同一个分隔符：一块画板读起来像三层，路径看着像在几块板之间跳。
- 先定责：`raybend/design` 当前 7 条标记的 path 与 `design/browse.ptr` 的 JSON 祖先链**逐字一致**，4269 个节点 id 无重复，渲染器也是忠实嵌套 —— 树是对的，错的是展示。
- 做法：`Mark.path` 由 `string` 改为**段数组**（`string[]`），新增 `ui/src/mark-path.ts`（`segmentsOf` / `locationOf` / `formatPath`，纯函数无 DOM）；显示用 ` › `，无名节点记作 `(frame)`；第二行只说「画板 › 中间层」（末端不重复，就是第一行的节点名），整行 `title` 挂全链；面包屑分隔符同步换 `›`、无名 crumb 也带括号。daemon 两处只在字符串数组时接受 `path`，否则回落节点 id。
- 定位画板（复审定名「定位画板」/“Find board”）：标记标题右侧、Clear 左边的准星按钮（内联 SVG，无新组件）；取选中节点 `closest('[data-board]')` 得到画板 id，复用 `focusBoard`（= 点索引的同一动作），并把 `.board.active` 索引滚进画板条中间；无选中/选中不在画布时禁用并提示「先选中一个组件」。键盘快捷键不做（operator 复审确认）。
- 质量基线：双端 `tsc` 0 错误、**35 文件 482 用例全绿**、`pnpm build` 通过。
- 真实稿复核（browse.ptr，27 块板）：`ViewerCanvas` 的第二行 = `Shell / Browse / View › Workspace / View › Panel / Viewer 中列 › ViewerCanvas`；点定位画板后 active = `Shell / Browse / View`，画板条 `scrollLeft` 4566 → 199。
- 证据：`specs/marks-path-find-board.md`；`.agents/implementations/2026-11-30_2001_marks-path-and-find-board.md`。

### 使用面收口：preset 批量、写冲突重试、CLI 帮助、提示词推拉分离（2026-12-02）

- 起因：另一个会话的 agent 交了四条反馈（`specs/其他会话里使用paintress发现了一些问题-这些问题会导致agent在使用时.md`）。四条都核过一遍：① 的报错文案（`RETRYABLE — File modified since read`）出自 pi-lens 的读守卫、不属于 paintress，但「一次一个 key + 每次回吐全量 + 每次全项目 blast 扫描」属实；② 单进程内 preset 写路径同步、不会互撞，跨进程才会撞 `expectedMtimeMs`，且没有重试；③④ 属实。
- 写路径：`setPresets` / `removePresets` 一次读一次写（批量原子，坏一条整体不落盘），`preset set` 收 `tokens` 数组；preset/font 写动作回执统一成 `{ok,path,changed,count}`，全量要 `verbose`；`retryOnFileChange` 覆盖 `write()` 与 preset/font 写入（3 次 + 抖动，耗尽后文案给出下一步，只重试 `FileChangedError`）。
- 帮助：新增 `src/usage.ts` 命令树（唯一事实来源），`paintress help [cmd]`、`<cmd> --help`、`<action> --help` 都从它渲染；未知标志改为抛 `UnknownFlagError` 并打印**该命令**的用法（退出 2）。`cli.ts` 顶部那段永不打印的手册注释删掉。
- 提示面：常驻上下文 25.8KB → 约 9.7KB（instructions 5085→1370B、工具描述 5679→约 2.2KB、字段描述 3401→约 1.4KB、SKILL.md 11679→5892B），四个面各自有字节上限并由 `test/docs.spec.ts` 守住；细节改走 `paintress help` / README / 错误文案（拉取式）。
- 复审修正：`preset remove` 缺 key 不再静默成功、任意多个 key 不再从第四个截断；单元素 `tokens` 错误也有下标定位；空 `keys` 明确拒绝；token/group 回执改为复用写入时的内存文档，不再写后重读；`seed --apply` 也纳入整段冲突重试；补回「两个设计系统文件不要自行创建」的提示。
- 质量基线：`pnpm check` 0 错误、复审后 `pnpm test` **35 文件 500 passed + 1 skipped（501 total）**、`pnpm build` 通过。真机核对：9 个 token 一次 CLI 调用写完（响应 858B，旧路径约 27KB/9 次调用），单条 set 响应 182B；4 个 key 批量删除全部进入回执，缺 key 退出码 1。
- 已知噪音：真实浏览器用例在全量跑时会偶发 5s 超时（`ui-interaction` 笔记抽屉），单独跑与相邻两轮全量均通过，与本轮改动无关。
- 证据：`.agents/implementations/2026-12-02_1554_usage-surface-closeout.md`、`.agents/implementations/2026-12-02_1649_usage-surface-review-fixes.md`。

### 色环：环形 / 弧形的非纯色填充改走 mask（2026-12-02）

- 起因：崔总贴了一张稿子 —— 想画色轮，agent 交的是一圈彩色圆点。核过一层：格式没错（`ellipse.innerRadius` 与 `gradientType: "angular"` 都在 pen_profile 里），是渲染器把「环 + 渐变」这一格堵死了：环的几何走 SVG path，而 SVG 那条路只吃纯色，于是降级成实心盘，agent 只好用圆点凑。
- 改：`planSvgShape` 在「几何需要 SVG 且填充非纯色」时改出 mask 计划 —— 颜色仍交给 `fillsToCss` 画在 div 背景上（渐变/图像/网格都能用），洞与缺口交给 CSS mask（`innerRadius` 折成径向 mask 百分比；部分弧再叠一层 conic mask 用 `mask-composite: intersect` 取交集，附 `-webkit-mask-composite: source-in` 兜老引擎）。纯色环/弧照旧走 SVG path，像素不变。
- 描边：mask 路线不动 CSS border（空心环只有外沿会被描），改为叠一层只描边的 SVG path；同时把「逐边描边宽度会被静默丢掉」改成显式警告（`warnStrokeGaps`），不再比画错更难查。
- 提示面：`SKILL.md` 增「Shapes that are easy to get wrong」（环/弧是一个节点、色环的写法、仍会降级的 `path` 与圆角多边形、`render`/`screenshot` 的 warning 要看），在 7000B 预算内；`FUTURE.md` 记下 `path` 节点渐变填充这个同族缺口。
- 质量基线：`pnpm check` 0 错误、`pnpm test` **35 文件 508 用例全绿**、`pnpm build` 通过；新增 5 条 `test/geometry.spec.ts` 用例（整圆环 mask 百分比、弧的 mask 角度换算、渐变环不再降级、弧+渐变两层 mask、渐变环描边叠加、逐边描边警告）。
- 证据：`.agents/implementations/2026-12-02_2108_ring-gradient-mask.md`。

### 1.0 前安全与正确性收口（第一轮，2026-12-30）

- 按 `specs/按建议的8项全修的方案出spec.md` 收掉 1.0 前 8 项 + 顺手三项：渲染页零脚本（iframe 只留 `allow-same-origin`、`/render*` 带 CSP、图标名白名单、`<style>` 转义）；写严读松（`validate` 逐节点报 error、`loadDoc` 只对根形状抛错、`update`/`insert` 按节点 schema 校验）；重复 id 与保留字 `root` 的读写语义；`/files` 资源白名单 + `nosniff`；`--bind auto` 的 WSL 兜底改绑网卡单 IP；daemon 韧性（watcher `error`、未捕获异常优雅退出、shutdown 释锁超时）；备份落 `PAINTRESS_HOME/backups` 保留 200 份并 fsync；预设损坏可降级/可重建；CI 增加 ui typecheck。
- 评审修复：`/files` 白名单补 `.css`（项目 CSS 字体恢复可加载）；补 daemon 致命异常退出回归；bind/daemon 注释与 FUTURE 的 auto 描述同步。
- 证据：`.agents/implementations/2026-12-30_0317_1-0-files-auto-daemon.md`、`.agents/implementations/2026-12-30_0333_css-daemon.md`；决策 `ARCHITECTURE.md#D-014`。

### 1.0 前核心正确性收口（第二轮，2026-12-30）

- 按 `specs/1.0-pre-hardening.md` 收掉 P0-1..P0-3 与 P1 选定项：切项目清空预设/组件状态并校验异步回写；`fillsToCss` 叠放顺序、`path`/多边形矢量 SVG 绘制、`textGrowth` 未设忽略宽高、变量多级解析与环检测、渐变/图像描边 warning、截图 `<base>` 与字体等待；`findBrowser` 跨平台与数字版本排序；`install`/`doctor` 退出码、Codex 内联 TOML 识别、CLI 与 MCP 同用 `z.object(inputSchema)` 校验、未知命令退出码 2；查看器键盘/跨文件标记/导出失败不导航/SSE 重连补同步；`shouldEnsureViewer` 覆盖全部会改项目文件的调用；浏览存活判据改为「SSE 连接或 90s 内有 HTTP」。
- 评审修复：矢量 SVG `style` 属性整体转义（防恶意颜色注入属性）；Codex 根级内联 `mcp_servers` 空表不再误判 noop；`preset seed` dry-run 不拉起查看器；按钮聚焦时 Ctrl+K 仍开快速切换；矢量绘制保留 `blur`/`background_blur`。
- 质量基线：`pnpm check`、`pnpm --dir ui typecheck`、`pnpm build`、`pnpm verify:pkg` 全过；`pnpm test` 38 文件 578 用例全绿。
- 证据：`.agents/implementations/2026-12-30_0404_1-0-cli-mcp.md`、`.agents/implementations/2026-12-30_0417_codex-dry-run.md`；决策 `ARCHITECTURE.md#D-015`。
