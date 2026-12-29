# 远期与延期

> 每条必须写清：**是什么 / 为什么等 / 什么条件会把它拉回来（触发条件）**。
> 分两半：**Features** 是用户能看见的新能力；**Improvements** 是已有能力做得更对、更稳、更省。
> 已排进当前批次的见 `specs/PLAN.md`；已完成的见 `FINISHED.md`，这里不留正文。
> 判断归类的尺子：**要不要改「这东西能做什么」？** 要 → Features；只是「做得更好的」→ Improvements。

## Features（能力缺口）

### 渲染器

| 条目 | 是什么 | 为什么等 | 触发条件 |
| --- | --- | --- | --- |
| shader 填充与效果 | 用 GLSL 着色器画填充 / 背景效果 | 需要 WebGL 渲染后端，成本远超其余项；HTML/CSS 输出是地基（D-002） | 真实稿里出现且降级成纯色之后不可读 |
| 比例尺寸（百分比宽高） | `width` / `height` 只接受数字、`$var`、`fit_content` / `fill_container`；进度条这类「填充 = 33%」只能写死像素，数据一变就要重算。两种可选语法：`"33%"` 字符串（最接近 CSS 与设计工具习惯，但与既有的 `$var` / 行为字并列，schema 要认第三种形态），或只给行为字加比值 `fill_container(0.33)`（复用既有语法，但不覆盖「绝对定位下按父宽取比例」） | 这是格式层演进：`.pen` 层已冻结（D-006），只能进 `.ptr` 层 → schema 需按风味分叉、渲染要出 CSS `%`、SVG 几何与截图必须退化成数值、validate 要新增「父级没有确定宽高」告警。它是能力缺口而非提示成本，单独一份规格（见 `specs/其他会话里使用paintress发现了一些问题-这些问题会导致agent在使用时.md` §D8） | 真实稿里出现按比例的条形/环形进度或分栏，且不想每次改数据都重算像素；或第二个会话再报同一处 |
| 图标库扩展 | lucide / feather 之外的图标集 | 每套图标数据数百 KB～MB，包体与首屏都受影响；现在非 lucide 库先做别名映射 | 真实稿大量使用某套图标，别名映射糊不上 |
| 离线文字度量 | 不启动浏览器也能算文字排版 | 浏览器测量已覆盖渲染与截图；离线要自带字形度量与缓存 | 需要在不启动 Chromium 的环境出像素级结果 |
| imports 跨文件引用 | 按 `document.imports` 解析外部组件 | 格式语法自身是 TBD（`format/spec.yaml §known_gaps`）；先定语法再实现 | 规格补齐 + 出现跨文件复用的真实稿 |

### 单帧导出

| 条目 | 是什么 | 为什么等 | 触发条件 |
| --- | --- | --- | --- |
| SVG 出口 | 导出矢量而不是 PNG | 矢量要另一套渲染（文本转路径 / 字体嵌入），当前 PNG 已够发文档 | 需要把某一帧贴进矢量文档或做二次编辑 |

### 画谱（Album）后续层

| 条目 | 是什么 | 为什么等 | 触发条件 |
| --- | --- | --- | --- |
| 变体 / 参数化插槽 | 同一组件按 `variant=primary` 或参数化槽位出不同形态 | 组件量还小，先看真实复用形态再定语法（命名变体 vs 参数） | 同一组件出现 3 个以上真实变体 |
| 跨文档 / 跨项目继承 | 一个项目组的 tokens/preset 共享一份 | 依赖 `imports`（TBD）与项目根规则；单项目已够用 | 第二个真实项目要复用同一套颜色/组件 |
| 自定义 / 多套种子包 | `paintress_preset seed` 目前只有一套固定 v1（`specs/design-system.md#D4`） | 一套包能让新项目有共同尺度就够了；多套要先把「包从哪来、怎么选」定下来 | 第二类项目（如暗色为主、或移动端密度）反复手改同一批 token |
| 组件使用率与复用视图 | 看清一个组件被哪些稿引用、哪些页面还在重复造同一个东西 | 现在 `list` 只报组件自身；要跨稿统计得先定义「引用」的边界（复制件无回指） | 组件数超过约 20 个，或出现「同一个按钮三个版本」的真实稿 |

### 设计系统（Stage D 之后）

| 条目 | 是什么 | 为什么等 | 触发条件 |
| --- | --- | --- | --- |
| 主题化 token 的面板编辑与 `adjust` | `readPresetFile` 遇到 themed 数组直接跳过（`src/doc/project.ts#readPresetFile`），暗色/紧凑主题的 token 在面板里看不见也改不了 | 面板要按主题上下文出双列，`adjust` 要指定改哪一条；先把单值链路跑顺 | 真实稿用 themed 变量做明暗两套 |
| `lineHeight` / `fontWeight` 的 token 种类 | 两者现在不能进预设：`lineHeight` 是 fontSize 的倍数、`fontWeight` 是字符串，塞进现有五类都是错语义（`specs/design-system.md#数据模型增量`） | 字号/字体族先单列；再加两种要动面板分组与校验表 | 真实稿的字体系统需要统一行高或字重 |
| 组件改名 / 删除 / 更新 | 上收后只能 `insert` 复制，组件库本身没有维护入口 | 组件库还小，手改 JSON 可接受；真要做要先把「复制件不联动」讲清 | 组件库出现改名需求，或某组件需要全量替换 |
| `establish` 的语义化键名 | 现有建议键由值推导（`color-3b82f6` / `radius-8`），语义弱于 `color-brand` | 先有种子包后，等值匹配会命中已有语义键；只剩「无 token 可匹配」时才需要起名 | 种子包落地后仍有大量值推导键名留在真实项目里 |

## Improvements（正确性 / 健壮性 / 成本）

### 渲染保真

| 条目 | 是什么 | 为什么等 | 触发条件 |
| --- | --- | --- | --- |
| SVG 形状的描边对齐与线帽 | 弧形 / 圆环 / 圆角多边形目前只用 SVG 原生居中描边，`inner`/`outer` 只给警告，`strokeLinecap`/`strokeLinejoin` 未映射（`src/render/html.ts#svgShapeHtml`） | 要正确表达内外侧描边得用 clip/mask 双层路径，属于渲染器结构性改动 | 真实稿里出现非默认对齐/线帽的弧形或圆角多边形 |
| `path` 节点的渐变 / 图像填充 | `path` 只把纯色画进 SVG，其余填充在 SVG 底下看得见而形状本身是黑的（`src/render/html.ts#renderNode` 的 `case 'path'`） | 形状与填充分在两层：要让渐变进形状得用 `clipPath` + `foreignObject` 或 `mask`，属结构性改动；环形/弧形的同类问题已按 mask 路线修掉（2026-12-02） | 真实稿用 `path` 画图标底板或曲线装饰，且填充不是纯色 |
| 逐边描边宽度 + outer/center | 四边不同线宽且 `strokeAlignment` 非 inner（`src/render/style.ts#strokeToCss`） | CSS outline 不支持逐边；现在退回 border + 警告 | 真实稿出现该组合 |
| 网格渐变精度 | 多层径向渐变只是近似，不是严格双线性 mesh；`points` 控制点仍按均匀网格处理（`src/render/style.ts#meshLayers`） | 精确 mesh 需要独立渲染后端；当前近似在大色块上够用 | 设计稿依赖网格控制点，或渐变色带明显穿帮 |
| 画板的静态包围盒不套自身 theme | `boardBoxes` 用根解析器，`renderTree` 按画板自身 `theme` 作用域；主题化宽高时 `doc_info.boards` 与浏览器实际尺寸可能不同 | 要让静态盒计算与节点渲染共享主题作用域，并核对截图裁切 | 出现主题化宽高的画板，且按 board 截图/排矩阵对不上 |

### 查看器

| 条目 | 是什么 | 为什么等 | 触发条件 |
| --- | --- | --- | --- |
| 深度变化触发 watcher 重建时的瞬时盲区 | `watchDesigns` 在 depth 不同时先 `close()` 旧 watcher 再建新的，重建窗口内的 change 会丢（`src/web/watcher.ts#watchDesigns`） | 只有「同一目录已注册后又用不同 depth 再注册」才会走重建；属既有行为，与 owner 归属无关（2026-11-26 已把 owner 改为按 root 在事件时查表，重建后两个名字都能收到） | 出现一次真实的漏更新，或 depth 需要支持运行时升温 |
| 列表「最近编辑」的深度未达时事件乱入 | watcher 报的 `change` 可能落在扫描深度之外，`designs` 直接广播，前端会给未列出的路径插一行 `fileMeta`（不可见，无害） | 列表只渲染 `files()`，多余 key 不显示 | 后续做「最近优先」排序/筛选时要先按 `files()` 过滤 |
| 写入热点的 150ms 合并未做 | `designs` 事件每次写盘都发，没有 debounce（规格 Risks 里承诺的 150ms 合并未实现） | chokidar `awaitWriteFinish` 已消掉多数抖动；一次 batch 会重排整个文件键序但只写一次 | 实测写一次产生多条推送，或 SSE 带宽明显吃紧 |

### 写入安全

| 条目 | 是什么 | 为什么等 | 触发条件 |
| --- | --- | --- | --- |
| establish / adjust 的跨文件事务 | 设计稿与 `__preset.ptr` 是两份文件，写一半崩溃会留下半套状态（`src/doc/album.ts#applyEstablish`） | 已加写前 mtime + 同名冲突预检，覆盖了绝大多数情况；真正事务要临时文件 staging + 失败回滚 | 出现一次真实的半写事故，或有两个进程同时改同一项目 |
| adjust 的全项目影响面与本地组写回 | dry-run 只统计传入的这一份设计稿；文档内定义的 preset 组能预览但 apply 只写项目级 `__preset.ptr`（`src/doc/album.ts#planAdjust`） | 枚举项目全部稿件会放大每次 dry-run 的 I/O；本地组的写回位置（文档还是项目文件）需要先定规则 | 项目里出现多份稿件共用同一套 token，或有人要求在文档内改组 |

### 资源与性能

| 条目 | 是什么 | 为什么等 | 触发条件 |
| --- | --- | --- | --- |
| 导出的流式与并发控制 | `GET /api/export` 把 PNG 整个读进内存再返回，并发请求各自启动一个 Chromium（`src/web/daemon.ts#/api/export`） | 8192 单边上限已控制单图尺寸；单机单人使用很难撞上并发 | 出现批量导出需求，或导出把内存 / CPU 打满 |

### 质量

| 条目 | 是什么 | 为什么等 | 触发条件 |
| --- | --- | --- | --- |
| 拖拽平移等交互的浏览器回归 | 平移 / 修饰键 / 快捷键 / 视口持久化 / 层级切换没有端到端用例（只有纯数学单测） | 复用 daemon + fixture 约半天；写完能省掉每次手测 | 下次改 `ui/src/frame-viewport.ts` 或 `App.tsx` 的交互逻辑时一并补；或出现一次漏到发布版的交互回归 |
| 变更高亮强保证 | `notifyChanges` 非阻塞 + 2s 超时，极端情况丢一次高亮 | 高亮是尽力而为、不影响写入；改 `await` 会拖慢写路径 | 出现「改完没高亮」导致误判的真实事故 |
| 字体注册表写入的金边 | `paintress_font add/remove/default` 改 `__preset.ptr` 后页面会刷新（preset watcher），但不登记受影响节点 | 字体族可能经 `$font-*` token 间接引用，要先定「算不算受影响」的解析规则；文字节点动辄成百，全亮也不好读 | 出现「改了字体却没看到变化来源」的反馈 |

### 平台接入

| 条目 | 是什么 | 为什么等 | 触发条件 |
| --- | --- | --- | --- |
| VS Code `mcp.json` 的 JSONC | `install` 用严格 JSON 解析，带注释的配置判 invalid 后跳过 | 正确做法是 jsonc-parser 定点插入（重新序列化会丢注释），属行为变更 | 有因注释配置接入失败的反馈；或新增第 6 家客户端 |
| Windows `.cmd` 垫片判定 | win32 上 PATH 里有 `paintress.cmd` 就当作自己，不校验它指向哪个包 | 仓库 CI 只有 Linux，Windows 未实测 | 宣布支持 Windows；或出现「写到配置里的裸命令指向别的包」的报告 |
| 显式 `--bind all` 的 `0.0.0.0` 暴露面 | 显式绑全接口时局域网内也能打开查看器（没有鉴权）；auto 的 WSL 兜底已于 2026-12-30 改为只绑网卡单 IP | 本地看图工具的既有立场是不做 Origin 白名单/鉴权（`src/web/daemon.ts` 注释），要加得先定通道（一次性 token 或 Host 白名单） | 有人在不可信网络里显式使用 `--bind all`，或要求默认禁用该入口 |
| interop 不可用时的宿主可达性 | `WSLInterop` 未注册或 `/mnt/c` 不可用时只能报 `windows: unavailable`（未验证） | 唯一真相是「从宿主发一个请求」，没有 interop 就没有执行通道 | 出现「interop 被策略禁用但仍需保证宿主可访问」的环境 |
| 运行中端口状态漂移 | 阶梯只在启动时评估；daemon 常驻数小时后宿主侧保留段/转发变化不会被发现 | 需要周期探测 + 主动迁移已开页面，成本与收益不匹配 | 出现「跑一段时间后宿主连不上」的真实报告 |
| Codex 陈旧路径 | 已有 `[mcp_servers.paintress]` 一律 noop，命令过期也不修 | 改 TOML 要引解析器并重写 section，风险高于 JSON 合并 | 用户报告 Codex 走旧路径；或 install 需要「更新已有条目」语义 |

### 发布与工具链

| 条目 | 是什么 | 为什么等 | 触发条件 |
| --- | --- | --- | --- |
| tsdown `define` 警告 | `pnpm build` 打出 `Invalid input options … "define"`，产物与自检正常 | 属构建配置与 tsdown 版本兼容，非端口梯次改动引入；先记录不动 | tsdown 升级时一并核对；或构建输出开始真正异常 |
| Vitest → `node:test` | 换测试运行时 | 项目只用 `describe`/`it`/`expect`，迁移约半天；纯偏好 | operator 认为依赖体积/供应链复杂度是问题时 |

## 已否决

- **检测 agent 存活用 PID 轮询**：PID 会被内核复用，必然误判；已改为连接存活（socket 断开即事件）。
- **用 `pen` CLI 或官方 MCP 作为运行依赖**：见 `ARCHITECTURE.md#D-001`。
- **发明新格式后缀 `.penx`**：与活跃项目 PenX 撞名且带 `pen` 前缀；已选 `.ptr`。
- **用 SolidStart**：peerDeps 要求 solid-js ^1.9.15，不支持 2.0；SSR 对本地工具无价值。已选纯 Solid + Vite。
- **前端叠加第二套变更过期阈值**：过期判定统一由 daemon TTL 负责。
- **重建「必须手动关标签页」的静态关闭页**：改为倒计时自动关窗（`ARCHITECTURE.md#D-009`）。
