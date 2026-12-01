# 2026-12-01T14:53+08:00 — 标记标题动作组的按钮间距对齐全站 6px

标记标题动作组（`.section h2 .actions`）的按钮间距原本是我上一轮随手给的 `2px`，明显小于界面里其他并排按钮的间距。

查了全站横向按钮行的间距：

| 规则 | 位置 | gap |
| --- | --- | --- |
| `.tools` | 顶部工具条按钮组 | 6px |
| `.boardbar` | 画板条整体 | 6px |
| `.boardbar-scroll` | 画板索引之间 | 6px |
| `.boardbar-export` | 导出倍率 + 导出按钮 | 6px |
| `.modal-actions` | 弹窗底部按钮 | 8px（对话框专用，留白更宽） |

无分栏（没有竖线分隔）的并排控件统一是 **6px**，所以把 `.actions` 的 gap 从 2px 改成 6px，并在注释里写明引用的是同一套值，避免下次又被单独调小。

验证：`pnpm --dir ui build` 后截图确认准星与「清空」之间有清晰的 6px 间隙；`pnpm check` 0 错误、`pnpm test` 35 文件 482 用例全绿、`pnpm build` 通过。提交 c79ac3a。
