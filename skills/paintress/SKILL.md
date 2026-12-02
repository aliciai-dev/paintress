---
name: paintress
description: Create, read, query, edit, render and screenshot design files through MCP tools, and drive the local viewer. Use when the user refers to a design file, wants a new design file created, a node in it, a board screenshot, or shorthand ids like #1.
---

# paintress

JSON design files in, MCP tools and a CLI out. paintress writes the file and renders it to HTML for a browser; it never draws on a canvas.

Every command's arguments and examples: `paintress help <command>` (also `paintress <cmd> --help`). Details live there and in the README, not in this file — pull them when you need them.

## Before the first write

```bash
paintress web
```

That is the whole step: idempotent, returns at once, opens the window itself. Then call `paintress_viewer` **without `dir`** — it registers the design root (`paintress.json`, else a `design/` `ui/` `mockups/` style directory) and creates/returns `__preset.ptr` and `__components.ptr`; never create those two yourself. Never pass a directory that has `AGENTS.md` / `package.json` / `.git` but no designs, and never walk the tree looking for one. If the reply is `ok: false`, read its `next`: with `candidates`, ask the user which one; with none, ask whether to create `design/` and create it only after they agree.

## Tools

| Tool | What it does |
| --- | --- |
| `paintress_viewer` | ensure the viewer is up, register the project; returns the project root and its two design-system files |
| `paintress_new` | create a design file with one empty board; returns the `boardId` |
| `paintress_doc_info` | document summary: static board boxes (x/y/w/h; auto can be 0), node counts, variables, design system |
| `paintress_query` | find nodes by type / name (exact or regex) / id / reusable |
| `paintress_get` | one node's subtree; `depth` 0 = the node only; `id: "root"` = the document when no real node owns it |
| `paintress_update` | shallow-merge attributes on one node |
| `paintress_insert` | insert a child node; returns the generated id |
| `paintress_delete` / `paintress_move` | remove a subtree / reparent or reorder |
| `paintress_batch` | several ops in one atomic call |
| `paintress_validate` | structural errors plus semantic warnings |
| `paintress_render` | write the canvas as a standalone HTML file |
| `paintress_screenshot` | PNG for your own review; `scale` 0.2–2 (default 0.8), `board` to capture one board |
| `paintress_marks` | read the user's click markers (`#1 → node id`) |
| `paintress_preset` | project tokens and preset groups: `list` `set` `remove` `seed` `set-group` `remove-group` |
| `paintress_font` | project font registry: `list` `add` `remove` `default` |
| `paintress_audit` | read-only design-system audit |
| `paintress_establish` | propose tokens / groups from repeated literals; dry-run unless `apply` |
| `paintress_adjust` | preview the nodes a token or group-prop change would hit; `apply` writes the preset file |
| `paintress_component` | component library: `list` `insert` (copy) `add` (register a subtree) |
| `paintress_project` | project root + the two design-system files (created if missing) |
| `paintress_convert` | convert a `.pen` file to `.ptr` (source untouched) |
| `paintress_clear_changes` | stop the change highlight when a round is done |

## Decide, in this order

1. **Design file exists?** No → `paintress_new`. Never hand-write design JSON and never rename a file to change formats; a `.pen` file is edited in place, not converted.
2. **Which node?** Ids come from the file — `paintress_doc_info` for boards, `paintress_query` for anything else. Never invent an id. `#1` from the user is a viewer marker: `paintress_marks` resolves it to file + node.
3. **Tokens before pixels.** `paintress_preset list` before the first shape; reference tokens as `$key` (`"fill": "$color-brand"`), never paste a raw hex or radius when a token exists. Empty project → `action: "seed"` (dry-run first) or register values yourself. Writing several tokens? One `tokens` array, not a call per token.
4. **Look before you build.** `paintress_component list` before drawing a button, card or input; `insert` copies it with fresh ids (a copy, not a live link). Same shape a second time → `add` registers it. Never rebuild what already exists.
5. **Text needs a font.** `paintress_font list`; a text node without `fontFamily` is a gap that every read reports — close it, do not ship the fallback.
6. **After a batch, validate.** `paintress_validate` before the user opens the file; then `paintress_screenshot` and look at it yourself.

## Shapes that are easy to get wrong

- **Ring / arc / pie are one `ellipse`, not a pile of dots.** `innerRadius` 0 solid → 1 zero thickness, `startAngle` 0° at 3 o'clock counter-clockwise, `sweepAngle` ±360. Donut = `innerRadius: 0.8`, gauge = `sweepAngle: 270`.
- **A colour wheel = `innerRadius` + `gradientType: "angular"`** (conic: `rotation: 0` starts at 3 o'clock, sweeps clockwise). Ring, arc and gradient combine.
- **Still degrades:** `path` paints one solid colour (a gradient there leaves a black shape on the page background); a rounded `polygon` drops its corners under a gradient.
- **Ring / polygon stroke** renders only centre-aligned, single colour, uniform width — anything else draws no stroke.
- **`render` / `screenshot` warnings list every degradation**; `validate` is structural and misses them.

## Working rules

1. **One writer per file.** Never write the same document in parallel (parallel tool calls, a script while you edit, a second session). Conflicts are retried up to 3 times, then reported — on that error, wait a moment and retry once. Prefer one `paintress_batch` over many writes.
2. **Design files are never touched with native tools.** No `read` / `write` / `edit` on a `.ptr` / `.pen`: read with `paintress_doc_info` / `query` / `get`, write with the paintress tools. Native tools on a design file are what earns a spurious "file modified since read" block on the next call.
3. **`update` is a shallow merge and does not check field names.** A typo silently creates a new key and the render does not change — `paintress_get` the node and read the real field instead of guessing.
4. **Text lives in `content`** (not `text`); `type` and `id` are immutable after creation.
5. **The human's knob is the preset panel.** Do not overwrite a preset value unless asked.
6. **Screenshots are for you, the viewer is for the human.** Several boards → pass `board`; an ambiguous name errors and lists candidates rather than guessing.
7. **Hand the design back when you stop.** `paintress_clear_changes` with the file path, so the human sees the final design instead of a pulsing ring (it also fades after 3 minutes — this is a courtesy on top of the fallback, never leave it to the user).
