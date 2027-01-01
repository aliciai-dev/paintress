# Changelog

## [1.0.0]

### Stability commitment

paintress 1.0 is the first release with a compatibility promise. Three surfaces stay stable within 1.x:

- **The `.ptr` design-file format, version 1** — the `ptr` layer of `format/spec.yaml` is frozen from 1.0.0 on; documents written by 1.x carry `x-paintress.spec: "1"`.
- **The public API** — the two entry points declared in `package.json` `exports`: the package root (`.`) and `paintress/mcp` (`./mcp`), including their TypeScript declarations.
- **The CLI and MCP tool contracts** — command names and options, and MCP tool names with their input and output shapes.

Anything else is not covered by this promise: internal file paths and modules outside those entry points, viewer internals, and deprecated zod compatibility APIs.

### Changes since 0.12.0

- Upgraded the validation library to zod 4 (`^4.6.6`, resolves to 4.6.7), clearing GHSA-mrhx-c7xc-m3w5 (memory exhaustion while validating oversized arrays), which has no patch on zod 3.
- Refreshed locked transitive dependencies: `cross-spawn` 7.1.2 and `hono` 4.13.28. `pnpm audit --prod` now reports no known vulnerabilities.
- Added this changelog and marked the `.ptr` format layer `stable` in `format/spec.yaml`.
