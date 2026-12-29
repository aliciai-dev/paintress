# SPEC: 1.0 前的安全与正确性收口（8 项 + 顺手三项）

## Context

1.0 就绪度调研（2026-12-30）在 0.11.0 上复现出一批「打开一份不可信设计稿 / 预设文件就能执行脚本」「结构错误与重复 id 静默通过」「root 读写语义不一致」「查看器把项目任意文件当静态资源发出去且 auto 绑定时静默升 0.0.0.0」「chokidar 无 error 监听会打死 daemon」「shutdown 可能抱锁挂死」「CI 不查 ui 类型」的问题，详见本轮调研报告。

崔总决定按报告「建议的 1.0 路径」里编号 1–8 的八项**全修**，并同步把报告「顺手可以做」的三项（R3 备份/保留/fsync、R4 预设文件损坏可恢复、R5 README 重排声明）一起收进来。本轮只写规格，不动代码；发布版本号由崔总决定，spec 不含 bump。

## Goal

修完之后：打开一份恶意或损坏的 `.ptr` / `.pen` / `__preset.ptr` 不会在查看器 origin 上执行任何脚本；结构不合法的已知类型节点、重复 id、保留 id `root` 在写入前被挡下并给出字段级错误，读路径仍能看；查看器 `/files` 不再外发项目里的任意文件，`--bind auto` 在 WSL 之外不再绑 `0.0.0.0`；daemon 遇到 watcher 错误或未捕获异常不再丢锁挂死；每次写入的备份真正可撤销；CI 能挡住 ui 的类型错误。

## Scope

**本轮做：**
- S1 渲染页注入面：图标名白名单、`<style>` 转义、渲染页零脚本、iframe 去 `allow-scripts`、`/render*` CSP、探针移到父页面。
- S2 节点 schema 严格化：unknown 兜底互斥、整棵树逐节点校验、写严读松。
- S3 重复 id：`insert` 自动重排/补齐子树 id 并返回对照；重复 id 升 error；`remove` 精确定位。
- S4 `root` 保留给文档根；`demo/hello.ptr` 画板改名。
- S5 `/files` 白名单 + 标题头；`--bind auto` 的 WSL 兜底改绑网卡单 IP。
- S6 `/api/marks`（POST/DELETE）与 `/api/fonts`（POST）补 `x-paintress: 1` 门槛。
- R1 watcher `error` 监听与重建；R2 daemon 进程级未捕获异常优雅退出、shutdown 超时兜底。
- 顺手三项：R3 备份搬到 `PAINTRESS_HOME` + 保留策略 + 真 fsync；R4 预设损坏的错误带文件名、设计稿读写降级、`seed --force` 重建；R5 README 双语写明首次写入会重排格式。
- CI：`ci.yml` 增加 `pnpm --dir ui typecheck` 步骤。
- 随改动同步测试、usage/help、README 双语、FUTURE/ARCHITECTURE。

**本轮不做（明确留在外面）：**
- 渲染保真清单（`path` 非纯色填充、尖角 polygon 描边、`textGrowth`、填充叠放顺序、变量二级解析、渐变描边无警告、截图 `<base>` 相对图片、无超时等）——另一份规格。
- 查看器前端审计里与探针无关的条目（项目切换竞态、预设面板跨项目写入、空格吞按钮、Escape 双处理、跨文件标记不选中、导出导航走 JSON、SSE 断线静默、无障碍、`localStorage` 上限等）。
- `isWsl()` 的环境变量佐证（报告 F12）、`/files` 之外的通用安全头（X-Frame-Options 等）、mtime 竞态与符号链接、key 重排本身的行为改变、`install`/`doctor` 退出码、MCP annotations、`prepare` 脚本、prerelease 发布路径。
- 版本号变更、tag、发布、全局安装（崔总的动作）。

## Decisions

- **D1（S1）渲染页零脚本。** iframe 的 `sandbox` 只留 `allow-same-origin`；`renderDocument` 输出不含任何 `<script>`；字体外链改为声明式 `<link rel="stylesheet">`；字体可用性探针改由父页面用同源 DOM 执行并上报（POST 带 `x-paintress`，与 D8 同源）。理由：同源 + 脚本的 sandbox 等于没有；去掉脚本比给脚本打 nonce 更彻底，顺带把组件画廊 tile（本来就 `allow-same-origin` 无脚本）的字体加载不一致一起理平。
- **D2（S1）图标名与 CSS 插值都走白名单/转义。** `getLucideIcon` 只接受 `/^[a-z0-9][a-z0-9-]*$/i` 并把解析路径断言在 icons 目录内；`<style>` 里插入的 family / src / 默认栈统一转义，`<` 一律转成 `\u003c`。理由：这两条是已复现的两条注入链。
- **D3（S2）写严读松。** unknown 分支只接 `type` 不在 `KNOWN_NODE_TYPES` 里的节点；已知类型节点在 `validate` 报 **error**（整棵树逐节点，不只顶层）；写路径（`write()` 的 validate 门槛、`update`、`insert`、`batch`）拒绝落盘；`loadDoc` 只在根形状坏掉时抛错（带路径），节点级违规不阻断读取，记进 `validation.errors`。理由：不能把一部字段写错的旧稿一夜变成打不开，但也不能再静默写进去。
- **D4（S3）`insert` 自动重排 + 重复 id 升 error。** `insert` 对要插入的子树递归处理：缺 id 的补新 id，与文档已有 id 或子树内重复的换新 id，返回 `{ id, renamed }`；`validate` 把重复 id 报 error；`remove` 按索引解析出的那个节点对象删除，不再按 id 在兄弟里过滤。理由：复制子树（`get` 再 `insert`）是正常用法，自动改 id 让它变安全；旧文档的重复 id 挡在写门槛上。
- **D5（S4）`root` 永远指文档根。** `get('root')` / `insert`、`move` 的 `parent:'root'` 无论文档里有没有真节点都指向文档根；`update`/`remove` 的 `id:'root'` 报「root 是文档根」；节点 id 不允许是 `root`（`insert` 拒绝、`validate` error、insert 的子树重排也避开它）；`demo/hello.ptr` 的画板 id 改为 `demo`。理由：读写不对称已经在坑里一次，保留字是唯一能同时对所有入口讲清的规则。
- **D6（S5）`/files` 白名单。** 只放行位图（png/jpg/jpeg/gif/webp/ico/avif）+ svg + 字体（woff/woff2/ttf/otf）；路径任一段以 `.` 开头（隐藏文件/目录）或扩展名不在表内一律 404；所有响应带 `X-Content-Type-Options: nosniff`；svg 额外带 `Content-Security-Policy: sandbox`（`<img>` 引用照常显示，直接打不能跑脚本）。理由：白名单而不是黑名单，漏一个扩展名是 404 不是泄露。
- **D7（S5）`auto` 的兜底改绑 WSL 网卡地址。** `--bind auto` 不再出现 `0.0.0.0`：非 WSL 只有 loopback 候选；WSL 里 loopback 三连都不可达时，绑 `defaultRouteIpv4()` 解析出的那一个网卡地址（`access.bind: 'host'`，`access.url` 用该 IP）；显式 `--bind all` 仍是 `0.0.0.0`（输出与 README 明示暴露面）。理由：WSL 可用性不丢，局域网暴露面收掉；D-012 的阶梯语义在本条上被修订。
- **D8（S6）三个漏网写路由补门槛。** `POST /api/marks`、`DELETE /api/marks`、`POST /api/fonts` 都要 `x-paintress: 1`，缺头 403；`ui/src/api.ts` 的 `addMark`/`clearMarks` 补 `WRITE_HEADERS`，父页面上报字体也用同一头。理由：门槛本来就有，只是漏了这三条；`text/plain` POST 不触发预检。
- **D9（R1/R2）daemon 不因一次错误死也不抱锁挂死。** `WatchManager.acquire` 与 `watchDesigns` 都挂 `error` 监听：`acquire` 记日志不再抛；`watchDesigns` 记日志后按同 root/depth 重建 watcher（保留监听者）；daemon 进程安装 `uncaughtException`/`unhandledRejection`：写日志 → 调 `shutdown()` → 2s 后强制 `process.exit(1)`；`shutdown()` 用 `try/finally` 保证 `releaseLock()`，control socket 与 http 关闭各给 2s 超时后强制 `destroy`。理由：实测一条无 error 监听的 EventEmitter 错误、一次拒绝的 Promise 都能留下 `web.lock`。
- **D10（R3）备份可撤销。** 默认备份目录改为 `PAINTRESS_HOME/backups/<时间戳>/<路径短 hash>/<basename>`，保留最近 200 份（自动清理最旧）；临时文件用 `openSync/writeSync/fsyncSync/closeSync` 写完 fsync 再 `rename`，rename 后对父目录 fsync（失败忽略）；备份失败不阻断写入，但通过 `saveDoc` 的新可选 `warn` 回调冒泡进写响应 `warnings`，不再静默吞掉。理由：写前备份是项目规则，现在它在 `/tmp`、会被覆盖、从不清理、没 fsync。
- **D11（R4）预设文件坏了不再一坏全废。** `loadDoc` 的结构错误一律带文件路径；`__preset.ptr` 读不出时，设计稿的读、校验、写**降级为无预设**并把「预设文件损坏，已按无预设处理」作为 warning 返回（不静默）；`preset`/`font`/`audit`/`establish`/`adjust` 本身要读预设的动作直接失败，错误里给重建提示；`paintress_preset seed` 增 `force: true`（CLI `--force`）：先把坏文件改名为 `__preset.ptr.bak-<时间戳>` 再写一份种子。理由：「坏一个文件全项目所有操作全废」比损坏本身更糟。
- **D12（R5）README 双语写明格式重排。** 在「文件与格式」一节加一段：任何一次写入会把整个文件按 schema 重排键序、统一 2 空格缩进并刷新 `x-paintress.updated_at`，第一笔写入就是整文件 diff。理由：告而不改——重排是 zod parse/stringify 的确定性结果，改它不在本轮。
- **D13（CI）ui 类型检查进 CI。** `ci.yml` 在 `pnpm check` 之后加一步 `pnpm --dir ui typecheck`。理由：`pnpm check` 只覆盖根 tsconfig，`pnpm build` 的 vite 不查类型；现在只有 release 的 gates 在守这一个面。
- **D14（预算）提示面字节预算不动。** 新增的 `force` 参数不加 `.describe()`（字段描述只剩 44B 余量），说明写进 `usage.ts` / README；SKILL不新增句子（只剩 189B）或只做等量替换。理由：`docs.spec.ts` 的预算断言是守门员，不为这一批放宽。

## Approach

**渲染页去脚本（S1）。** `renderDocument` 不再拼 `fontLoaderScript` 与 `probeScript`：`fonts.links` 变成 `<head>` 里一行行 `<link rel="stylesheet" href="...">`（`escapeAttr`），`fonts.faces` 的 `@font-face` 与 `.ptr-canvas` 的默认栈经统一的 `cssEscape()`（把 `<`、`>`、`"`、换行、`{`、`}`、`;` 转义/剔除，`JSON.stringify` 后 `<` → `\u003c`）；`opts.probeFonts` 语义从「注入脚本」变成「输出 `<meta name="paintress-fonts" content="<家族列表 JSON>">`」。daemon 的 `/render` 与 `/render-component` 对 `embed=1` 一律发严格 CSP（见 Data & contracts）且不注入任何脚本；非 embed 的直接访问保留 EventSource 热重载脚本，但给每次响应生成 nonce、脚本带 `nonce` 属性、CSP 只放行该 nonce。`/render` 里 `PAINTRESS_FONT_URL` 的注入与 route 的 `PAINTRESS_FONT_URL` 相关代码删除。

**父页面探针（S1）。** `ui/src/App.tsx` 的 iframe `sandbox` 改成只留 `allow-same-origin`；删掉 `message` 监听；`bindFrame` 里读 iframe 文档的 `meta[name=paintress-fonts]`，等 `frameEl.contentWindow.document.fonts.ready`（与 3s 超时赛跑），用 iframe 文档创建的 canvas 做现有的宽度法探测，结果同时写入 `fontReport` 信号并 `POST /api/fonts?project=…&path=…`（带 `x-paintress` 头）。截图路径的 `fontsScript` 不再等 `window.__paintressFontsReady`，直接等 `document.fonts.ready`（3s 超时）；它的链路本来就不带脚本，`<link>` 声明式加载对 `file://` 与 `http://` 都成立。

**图标与样式转义（S1）。** `src/render/icons.ts` 在 `getLucideIcon` 入口拒绝非白名单名字（warning + 占位框），并按 `relative(dir, resolve(dir, file))` 断言不逃出目录；`src/render/entry.ts` 的 `faceCss` 与默认栈走 `cssEscape`。

**校验（S2）。** `src/schema/nodes.ts` 的 union 中 unknown 分支改为只接受 `type` 不在 `KNOWN_NODE_TYPES` 的节点（对 `type` 加 refine）；`src/doc/validate.ts` 先把根对象按 `DocumentObjectSchema` 形状（`children` 接受任意数组）解析，再递归遍历每个节点：已知类型按 `schemaForType` 收 error（路径到字段，如 `children/0/children/1: width`），未知类型保持 warning，然后跑既有的语义 warning。`src/doc/io.ts` 的 `loadDoc` 改用同一条路径：JSON 语法错与根形状错抛带路径的 `Error`，节点级 error 放进 `validation.errors` 并照常返回可用的 `doc`。`src/ops/index.ts` 的 `update` 先在副本上合并、用 `schemaForType`（含子树递归）校验通过才写回；`insert` 对整棵子树做同样的校验。

**重复 id 与 root（S3/S4）。** `insert` 在顶层 id 检查之后遍历子树：缺 id 的补 `genId`，与 `collectIds(doc.children)` 或子树内已分配 id 冲突的（含 `root`）换新 id，收集 `{ from?, to }` 对照；`remove` 改成按索引里的节点引用找到所在父节点数组并只删这一个；`buildIndex` 不受影响。`get` 的伪根不再被真节点遮蔽；`insert`/`move` 在解析 parent 前先判 `root`；`update`/`remove` 对 `root` 直接报错；`validate` 对 `id === 'root'` 与重复 id 都出 error。`demo/hello.ptr` 的顶层画板 id 由 `root` 改为 `demo`。

**查看器网络面（S5/S6）。** `daemon.ts` 的 `/files` 分支在 `safeJoin` 之后加扩展名白名单与隐藏段判定，命中白名单才读文件，响应带 `nosniff`，svg 追加 `CSP: sandbox`；`/render*` 的 `send` 加 CSP 头；`send` 与 `sendJson` 全体带 `nosniff`。`bind.ts` 的 `candidatesFor` 接收 `wsl` 与 `ipv4`：`auto` 在非 WSL 只列 loopback，在 WSL 追加「网卡地址 × 端口」候选（`bind: 'host'`，`host: ipv4`），`--bind all` 仍是 `0.0.0.0`；`AccessInfo.bind`、`AccessInfo.url`、`attempts`、错误提示与 README 同步。`/api/marks` 的 POST/DELETE 与 `/api/fonts` 的 POST 在解析 body 之前先 `isTrustedWrite`。

**韧性（R1/R2）。** `watcher.ts` 两处 watcher 都挂 `error`：`acquire` 的只记日志；`watchDesigns` 记日志后调用重建（新建 chokidar 实例，沿用同一 `handled` 监听转发），旧实例关闭失败忽略。`daemon.ts` 的 `shutdown()` 体包 `try/finally`（`finally` 里 `releaseLock()`）；`sockServer.close` 与 `httpServer.close` 都套 2s 超时，超时后对 `controlClients` / 连接 `destroy`；daemon 启动时注册 `process.on('uncaughtException' | 'unhandledRejection')`：`daemonLog` 记录 → `shutdown()` → 最长等 2s 后 `process.exit(1)`。

**备份与预设损坏（R3/R4）。** `saveDoc` 默认备份根改为 `PAINTRESS_HOME`（缺省 `~/.paintress`）下的 `backups/`；写入流程改用 fd + fsync；`SaveOptions` 增 `warn?: (message: string) => void`；`write()`（`src/mcp/tools.ts`）收集这些 warning。`project.ts` 增一个容错的预设读取：损坏时返回 `null` + 一条 warning，设计稿读写路径用它；需要预设本身的命令照旧抛，`loadDoc` 的错带路径。`seedDesignSystem` 增 `force`：现有预设读不出时把原文件改名到 `.bak-<时间戳>` 后重建。CLI/usage/MCP 同步 `--force` / `force`。

**CI（D13）。** `ci.yml` 在 Typecheck 之后加 `Typecheck (ui)` 步骤跑 `pnpm --dir ui typecheck`；release 的 `GATES` 不变。

## Data & contracts

`paintress_insert` 响应（MCP/CLI 同形）从 `result: "<id>"` 变为：

```json
{ "ok": true, "result": { "id": "Z9CJy", "renamed": [{ "from": "title", "to": "k2Xq" }] }, "warnings": [], "hints": [] }
```

`renamed[].from` 缺省表示该节点原来没有 id、这次补上。`paintress_batch` 的 `insert` 动作同样重排，但不单列对照（以执行后的文档为准）。

`AccessInfo.bind` 新增取值 `'host'`：

```ts
type BindMode = 'loopback' | 'host' | 'all';
// host = 单个网卡地址（WSL 的 defaultRouteIpv4）；all = 0.0.0.0（仅显式 --bind all）
```

`paintress_preset` 的 `seed` 接受 `force?: boolean`（CLI `preset seed --force`）；无 `.describe()`。

`/render` 与 `/render-component` 响应的 CSP：

```text
# embed=1（iframe）与 /render-component：
Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline' https: http:; img-src 'self' data: https: http:; font-src 'self' data: https: http:; script-src 'none'; base-uri 'self'
# 非 embed（直接打开 /render/...，保留热重载脚本）：
Content-Security-Policy: …同前，仅改 script-src 'nonce-<一次性 nonce>' 并加 connect-src 'self'
```

`/files` 的响应规则：

```text
allow: .png .jpg .jpeg .gif .webp .ico .avif .svg .woff .woff2 .ttf .otf（大小写不敏感）
deny : 任一路径段以 '.' 开头，或扩展名不在上表 → 404 text/plain
headers: X-Content-Type-Options: nosniff（全部）；.svg 额外 Content-Security-Policy: sandbox
```

`POST /api/marks`、`DELETE /api/marks`、`POST /api/fonts`：缺 `x-paintress: 1` → `403 {"ok":false,"error":"缺少 x-paintress 头"}`。

`SaveOptions` 新增 `warn?: (message: string) => void`；默认备份路径 `PAINTRESS_HOME/backups/<ISO 时间戳>/<abs 路径短 hash>/<basename>`，保留最近 200 个备份目录。

## Files

- `src/render/icons.ts`：图标名白名单与路径 containment。
- `src/render/entry.ts`：移除脚本输出、`<link>` 声明式字体、`<meta name="paintress-fonts">`、CSS 转义函数。
- `src/schema/nodes.ts`：unknown 分支改为互斥。
- `src/doc/validate.ts`：整树逐节点结构校验出 error；重复 id 与 `id:'root'` 升 error。
- `src/doc/io.ts`：`loadDoc` 根形状严/节点级松、错误带路径；`saveDoc` 备份位置/保留/fsync/`warn`。
- `src/doc/project.ts`：容错预设读取（损坏降级 warning）；`seedDesignSystem` 的 `force`。
- `src/ops/index.ts`：`insert` 子树补 id/重排并返回 `{ id, renamed }`；`remove` 按引用删除；`root` 语义统一；`update` 与子树 schema 校验。
- `src/shot/screenshot.ts`：字体等待改等 `document.fonts.ready`（3s 超时）。
- `src/web/daemon.ts`：`/files` 白名单与头；`/render*` CSP 与 nonce、删 `PAINTRESS_FONT_URL`；marks/fonts 补 CSRF 门槛；shutdown `try/finally` + 超时；进程级异常 handler。
- `src/web/bind.ts`：`BindMode` 增 `host`；auto 候选按 WSL 决定、WSL 兜底绑网卡 IP。
- `src/web/watcher.ts`：`error` 监听与 `watchDesigns` 重建。
- `src/mcp/tools.ts`：`insert`/`force` 接线、写响应收集备份 warning、`preset` 路径容错。
- `src/cli.ts`、`src/usage.ts`：`preset seed --force`、insert 新响应、`root` 保留说明。
- `ui/src/App.tsx`、`ui/src/api.ts`：iframe 去 `allow-scripts`、父页面字体探针与上报、`addMark`/`clearMarks` 带头、删 message 监听。
- `.github/workflows/ci.yml`：加 `pnpm --dir ui typecheck`。
- `demo/hello.ptr`：顶层画板 id `root` → `demo`。
- `README.md`、`README.zh-CN.md`、`skills/paintress/SKILL.md`：绑定/root/备份/重排说明；SKILL 等量替换不超预算。
- `test/ops.spec.ts`、`test/io.spec.ts`、`test/mcp.spec.ts`、`test/render.spec.ts`、`test/fonts.spec.ts`、`test/web.spec.ts`、`test/bind-ladder.spec.ts`、`test/ui-interaction.spec.ts`、`test/docs.spec.ts`：新增与改写的断言（见 Verification）。
- `.agents/memory/ARCHITECTURE.md`（D-012 修订 + 新决策）、`.agents/memory/FUTURE.md`（去掉已做项）、`.agents/implementations/`（变更记录）。

## Milestones

**M1 — 渲染页注入面（S1）。** 图标白名单 + 路径断言；`<style>` 全转义；`renderDocument` 输出去脚本（字体 `<link>`、`paintress-fonts` meta）；`/render*` CSP（embed `script-src 'none'`，非 embed nonce）；iframe 只留 `allow-same-origin`；父页面探针 + 上报（带 `x-paintress`）；截图字体等待改口。验收：恶意 `icon` 名与 `fontFamily` 注入复现用例渲染无 `<script>`、无越界读、有占位 warning；`/render?embed=1` 响应带 `script-src 'none'` 且正文无 `<script`；真实浏览器查看看器：点选、高亮、字体徽章与缺字体提示照常。

**M2 — 结构校验写严读松（S2）。** unknown 互斥；整树逐节点 `schemaForType`；`validate` 报 error；`loadDoc` 根严节点松；`update` 与 `insert` 对子树校验。验收：顶层与嵌套节点写 `width:"33%"` / `fontSize:"big"`：`validate` 出 error 带字段路径；`update`/`insert` 拒写且文件 mtime 不变；`loadDoc` 仍能读该文件、`doc_info` 能看；仓库自带 8 份 `.pen`/`.ptr` 全无 error。

**M3 — 重复 id 与 insert 重排（S3）。** `insert` 递归补/换 id 返回 `{ id, renamed }`；`validate` 重复 id 升 error；`remove` 按引用只删一个。验收：`get` 一块画板再 `insert` 回去 → validate 0 error、新旧 id 不重叠、`renamed` 有对照；旧文档里两个同 id 节点 → validate error；`delete` 只删索引命中的那一个。

**M4 — root 保留（S4）。** `get`/`insert`/`move`/`update`/`remove` 的 `root` 语义统一；子树重排避开 `root`；`demo/hello.ptr` 改名；usage/README/SKILL 同步。验收：旧文档节点 id 叫 `root` 时 `insert parent:'root'` 仍进文档根；`get('root')` 永为伪根；`insert` 显式 `id:'root'` 拒绝；`validate` 对 `id:'root'` 报 error；`demo/hello.ptr` validate 0 error 且 `doc_info.boards` 正常。

**M5 — 查看器网络面（S5 + S6）。** `/files` 白名单 + 隐藏段 + `nosniff` + svg `sandbox`；`bind auto` 改绑网卡 IP（`bind:'host'`）；marks/fonts 补 CSRF 门槛；前端请求补头；README 绑定段同步。验收：`.env/.html` 走 `/files` → 404，`.png` → 200、`.svg` → 200 带 `CSP: sandbox`；无头的 `POST /api/marks`、`DELETE /api/marks`、`POST /api/fonts` → 403，带头 → 200；ladder 测试：非 WSL auto 无 `all` 候选，WSL loopback 全失败落到网卡 IP 且 `access.bind==='host'`，显式 `--bind all` 才绑 `0.0.0.0`。

**M6 — daemon 韧性（R1/R2）。** watcher `error` 监听与重建；进程级 handler + 优雅退出；shutdown `try/finally` + 2s 超时强断。验收：watcher 发 `error` 不再抛未捕获且重建后仍收到新事件；daemon 遇未捕获异常后 `web.lock`/`web.pid`/`web.sock` 被清理且退出码非 0；控制 socket 挂着不读时 `shutdown()` 约 2s 内返回且锁已释放。

**M7 — 备份、预设损坏与 README（R3/R4/R5）。** 备份落 `PAINTRESS_HOME/backups` + 保留 200 份 + fsync + `warn` 冒泡；预设损坏降级 warning + `seed --force` 重建；README 双语重排说明。验收：连续写入产生分级备份且超限裁旧、同名不同目录不互相覆盖；损坏 `__preset.ptr` 时 `update` 设计稿成功并带 warning、`preset list` 报错含文件名、`preset seed --apply --force` 把坏文件改名为 `.bak-<ts>` 后写出完整种子；README 双语都有重排段。

**M8 — CI、文档与收尾。** `ci.yml` 加 ui typecheck；双语 README / usage / FUTURE / ARCHITECTURE（D-012 修订）/ 变更记录；`docs.spec.ts` 预算断言仍绿。验收：`pnpm check`、`pnpm --dir ui typecheck`、`pnpm test`、`pnpm build`、`pnpm verify:pkg` 全绿；提示面四项预算不超。

## Verification

- `pnpm check`；`pnpm --dir ui typecheck`；`pnpm test`；`pnpm build`；`pnpm verify:pkg` —— 全绿，缺一不算完成。
- 新增单测：恶意图标名/路径逃逸、`<style>` 注入字符串、`/render?embed=1` 无 `<script` 且 CSP 含 `script-src 'none'`、非 embed 有 nonce 脚本；已知类型坏字段的顶层与嵌套 validate error、update/insert 拒写、loadDoc 仍可读；insert 自动重排（缺 id、冲突、子树内重复、`root`）、validate 重复 id error、remove 只删命中；root 保留语义各入口；`/files` 白名单/隐藏/svg CSP；marks/fonts 403/200；bind auto 候选集与 `host` 模式；watcher error 不抛并重建；shutdown 释放锁与 2s 超时；备份位置/保留/失败 warning；预设损坏降级与 `seed --force`。
- 改写现有用例：`test/ops.spec.ts` 的「真实节点 id=root 优先」改为「root 保留」；`test/mcp.spec.ts` 的 `paintress_insert` 期望改为对象；`test/web.spec.ts` 的 marks POST/DELETE 补 `x-paintress` 头；`test/bind-ladder.spec.ts` 的 `0.0.0.0` 兜底期望改为网卡地址。
- 真实浏览器回归：`test/ui-interaction.spec.ts` 断言 iframe sandbox 不含 `allow-scripts`、字体探针在父页面仍出徽章；查看器点选/高亮/面板不变。
- 手工一遍：在临时项目用 MCP 做 `get`→`insert` 复制画板，validate 0 error、返回 renamed；改一个 token 值后备份落在 `~/.paintress/backups`；故意写坏 `__preset.ptr`，`update` 设计稿成功带 warning，`preset seed --apply --force` 重建成功。

## Risks

- **渲染页去脚本 + 声明式字体 `<link>` 改变加载时机**：CDN 慢或离线时 iframe load 可能被样式表拖住，字体徽章时序与现在不同。缓解：探针加 3s 超时；`PAINTRESS_NO_WEB_FONTS=1` 与离线测试仍覆盖；真浏览器回归断言徽章路径；如需再看是否要父页面异步注入 link。
- **写严读松改变 validate 结果**：已有不规范文件从「能写」变「只能读」，agent 可能被挡。缓解：错误给到字段路径与修法（delete + 重新 insert 会自动重排）；`insert` 自动重排覆盖复制子树这个最常见来源；SKILL/README 说明。
- **`root` 保留与重复 id 升 error 是对旧文件的破坏性判定**：外部 `.pen` 可能含 `id: "root"` 或重复 id。缓解：报错列明 id 与路径；`demo` 改名；变更记录写清；在 1.0 前发，不留到 1.1。
- **`/files` 白名单可能漏掉真实项目用到的扩展名**（如 bmp、字体子集名、其他图片格式）：漏了就是资源 404、画布裂图。缓解：白名单是显式表且集中在 `daemon.ts` 一处；测试覆盖每个扩展名；README 不必提，但错误（资源 404）在浏览器里可见。
- **CSP 仍放行远程图片与样式**：设计稿引用外网图片/字体的行为不变（tracking pixel 类风险与今天一致），本轮只封脚本。缓解：CSP 白名单只开 img/style/font；`connect-src` 仅非 embed 的 `'self'`。
- **`paintress_insert` 响应从字符串变为 `{ id, renamed }`**：外部脚本或测试按字符串读会坏。缓解：1.0 前改；test/usage/SKILL/README 同批更新；变更记录写明。
- **进程级 `uncaughtException` 处理可能掩盖半坏状态**：选择「记日志 + 优雅退出」而不是继续跑，避免在坏状态上服务。缓解：日志写明错误堆栈与原因，退出码非 0。

## Open questions

（无）
