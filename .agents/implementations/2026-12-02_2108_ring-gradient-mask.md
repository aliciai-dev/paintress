# 2026-12-02T21:08+08:00 — 环形 / 弧形的非纯色填充改走 CSS mask，色环不再退化成实心盘

崔总贴来一张稿子：本意是色轮，agent 交的是一圈彩色圆点。排查后确认这既不是格式限制、也不完全是 agent 用错：

- 格式侧齐全：`format/spec.yaml` 的 `ellipse.innerRadius`（0 实心 → 1 空心）与 `fills.gradient.gradientType: angular`（锥形）都在 pen_profile 段，`.pen` 一样能表达。
- 渲染器侧堵在组合上：`needsEllipseSvg` 为真时几何走 SVG path，而 SVG 那条路 `solidFillColor()` 只认纯色，非纯色直接 `{ reason: '弧形/圆环只支持纯色填充，暂按整圆/实心渲染' }` 降级 —— 画出来的是一整个彩色饼盘，洞没了。恰好色环需要的就是这一格。
- 提示面也没兜住：`skills/paintress/SKILL.md` 关于几何/渐变一个字都没有，`validate` 又是纯结构校验，只有 `render` / `screenshot` 的 warnings 才看得见降级。

## 改动

`src/render/geometry.ts`
- 新增 `ellipseMaskImage()`：把洞与缺口翻成 CSS mask。`50% 50% at 50% 50%` 的射线长度正好等于半径，所以 `innerRadius=0.7` 的洞直接记作 `70%`；部分弧再叠一层 conic mask（pen 角度 → CSS 角度 `90 - pen`，逆时针 sweep 等价于「从终点起顺时针扫 |sweep|」），两层用 `mask-composite: intersect` 取交集。

`src/render/html.ts`
- `ShapePlan` 增加 `{ masked: MaskedShape }`：几何需要 SVG 且填充非纯色时，颜色继续交给 `fillsToCss` 画在 div 背景（渐变 / 图像 / 网格都能用），洞与缺口交给 mask；纯色环/弧照旧走 SVG path，既有像素不变。
- 描边：mask 路线下不再用 CSS border（空心环只有外沿会被描，内沿没有），改为叠一层只描边的 SVG path，几何与 SVG 路线同源。
- 新增 `warnStrokeGaps()`：逐边描边宽度此前会被 `simpleStroke()` 静默丢掉（一个警告都没有），现在明确报「按无描边渲染」；`inner`/`outer` 的 center 降级警告收进同一个函数。

`skills/paintress/SKILL.md`
- 新增「Shapes that are easy to get wrong」：环/弧/扇形是一个 `ellipse` 节点（别用一圈圆点凑）、色环 = `innerRadius` + `angular`、仍会降级的 `path` 与圆角多边形、环形描边的边界、`render`/`screenshot` warnings 必须看。整段压进 `test/docs.spec.ts` 的 7000B 预算（5892B → 6719B）。

`.agents/memory/`
- `FINISHED.md` 增本批次摘要；`FUTURE.md` 记下 `path` 节点渐变填充这个同族缺口（结构性问题，需 `clipPath` + `foreignObject` 或 mask，本轮不动）。

## 验证

- 视觉：`/tmp/lab` 下的对照稿（整圆环纯色 / 整圆环 angular / 色盘 angular / 90° 弧 + 渐变 / −90° 弧 + 渐变 / 空心环 + 渐变 + 描边 / 椭圆环 + 径向渐变 / 扇形 + 线性渐变）全部正确，弧的角度与同参数的纯色弧重合，2x 下 mask 边缘无锯齿、无接缝。
- `pnpm check` 0 错误。
- `pnpm test` 35 文件 **509 用例全绿**（新增 6 条：整圆环 mask 百分比、弧的 mask 角度换算（含顺时针）、空弧交集为空、渐变环不再降级、弧+渐变两层 mask、渐变环描边叠加、逐边描边显式警告）。
- `pnpm build` 通过（server + ui）。

## 未做

- `path` 节点的渐变填充（仍画成黑色形状 + 背景渐变），已记入 `FUTURE.md`。
- 圆角多边形 + 渐变仍丢圆角（保持原有降级 + 警告）。
