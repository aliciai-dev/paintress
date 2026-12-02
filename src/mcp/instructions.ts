/**
 * 连接时交给客户端模型的说明（MCP initialize 的 instructions）。
 *
 * 纪律（operator 2026-11-14 / 2026-12-01）：这里只留**不变量**——每一条都是「不知道就会做错，
 * 而且做错要花钱重来」的那种。细节、参数、坑一律不进这里：它们在 `paintress help`、README 与
 * 工具自己的报错里（拉取式）。改动前先看 `test/docs.spec.ts` 的字节预算。
 */
export const INSTRUCTIONS = `paintress reads and writes JSON design files through its tools; a local viewer renders them for the human.

RULES
- Never touch a .ptr/.pen with native read/write/edit. Read with paintress_doc_info / paintress_query / paintress_get; write with paintress_new / update / insert / move / delete / paintress_batch.
- Run \`paintress web\` before the first write of a drawing session: idempotent, returns at once, opens the window itself; never launch a browser. MCP: paintress_viewer with no \`dir\`.
- One writer per file: never write the same document in parallel. Conflicts are retried, then reported.
- Node ids come from the file (paintress_query), never invented. \`#1\` in the conversation is a viewer click marker: resolve it with paintress_marks.

LOOP: paintress_new → paintress_query → write → paintress_validate → paintress_screenshot to check it with your own eyes.

DESIGN SYSTEM: paintress_preset list before the first shape (reference tokens as \`$key\`), paintress_component list before building a button or card, paintress_font list for families.

WHEN DONE: paintress_clear_changes, so the human sees the final design instead of the highlight.

CLI usage: \`paintress help <command>\`.`;
