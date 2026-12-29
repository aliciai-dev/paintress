# 2026-12-30T03:17+08:00 — 1.0 前的安全与正确性收口：渲染页零脚本、写严读松校验、/files 白名单、auto 绑定收回、daemon 韧性与可撤销备份

按 `specs/按建议的8项全修的方案出spec.md` 一次收完 1.0 前 8 项 + 顺手三项。

**S1 渲染页注入面**：`getLucideIcon` 只接受字母/数字/连字符的图标名并断言解析路径仍在 icons 目录内；`<style>` 所有插值改走 CSS 字符串/字体栈安全编码；`renderDocument` 不再输出可执行脚本（字体外链改为声明式 `<link>`，探针家族清单进 `<meta name="paintress-fonts">`）；daemon 的 `/render*` 带 CSP（embed `script-src 'none'`，直接访问只放行一次性 nonce 脚本）；查看器 iframe sandbox 只留 `allow-same-origin`，字体探针与 `/api/fonts` 回写移到父页面；截图字体等待改等 `document.fonts.ready` 并用 `domcontentloaded` 起步。

**S2 写严读松**：`unknown` union 分支改为与已知类型互斥；`validateDoc` 改为整棵树逐节点 `schemaForType`（error 带字段路径）；`loadDoc` 只对根形状抛错（带路径），节点级违规进 `validation.errors`；`update`/`insert` 按节点 schema（含子树）校验后才动原件/落盘。

**S3 重复 id**：`insert` 递归补齐缺 id、重排冲突/占用保留字的后代，返回 `{ id, renamed }`；重复 id 升为 error；`remove` 按索引节点引用只删一个。

**S4 root 保留**：`get('root')` / `insert`/`move` 的 `parent:'root'` 永远指文档根；`update`/`remove`/`move` 对 `root` 报错；节点 id `root` 由 validate 报 error；`demo/hello.ptr` 画板 id 改为 `demo`。

**S5/S6 网络面**：`/files` 只放行位图+svg+字体白名单、拒隐藏段，带 `nosniff`，svg 带 `CSP: sandbox`；`--bind auto` 的 WSL 兜底改绑网卡单 IP（`access.bind: 'host'`），非 WSL 只有 loopback，`--bind all` 才绑 `0.0.0.0`；`POST/DELETE /api/marks` 与 `POST /api/fonts` 补 `x-paintress: 1` 门槛，前端请求补头。

**R1/R2 daemon 韧性**：watcher 都挂 `error`（文件监听只记日志；目录监听出错 1s 重建）；进程级未捕获异常/未处理拒绝记日志→优雅 shutdown→2s 强退；shutdown `try/finally` 释锁且 socket/http 关闭各 2s 超时强断。

**R3/R4/R5 顺手三项**：备份改落 `PAINTRESS_HOME/backups/<时间戳>/<路径 hash>/<basename>`、保留 200 份、临时文件 fsync 后 rename、备份失败以 warning 冒泡；预设损坏时设计稿读写降级为无预设+warning，预设命令报带文件名与重建指引的错，`preset seed --apply --force` 把坏文件改名 `.bak-<时间戳>` 后重建；README 双语写明首次写入会重排整个文件。

**CI**：`ci.yml` 增加 `pnpm --dir ui typecheck`。

验证：`pnpm check` 0 错误；`pnpm --dir ui typecheck` 0 错误；`pnpm build` 通过；`pnpm verify:pkg` 通过；`pnpm test` 36 文件 546 用例全绿。手工：demo 复制画板 `get`+`insert` validate 0 error 且返回 25 条 renamed；写入产生 `PAINTRESS_HOME/backups` 层级备份；截断 `__preset.ptr` 时 `update` 成功带 `<preset>` warning，`preset list` 报文件名+重建提示，`preset seed --apply --force` 改名坏文件并重建成功。
