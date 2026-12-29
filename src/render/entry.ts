import { makeVarResolver, expandRefs, type Warnings } from './index.js';
import { renderTree, computeCanvas, boardBoxes, escapeAttr, type BoardBox } from './html.js';
import type { PenDocument, PenNode } from '../schema/index.js';
import { applyPresetRefs, presetGroupsOf } from '../doc/presets.js';
import {
  BUILTIN_FONT_STACK,
  isGenericFamily,
  splitFontStack,
  stackWithPreviews,
  type FontMetrics,
  type FontPlan,
} from '../doc/fonts.js';

export type { BoardBox };

export interface RenderResult {
  html: string;
  warnings: Warnings;
  /** 画布尺寸（顶层节点包围盒，px） */
  canvas: { width: number; height: number };
  /** 每个顶层节点的包围盒（画板）：供按画板截图层选择与裁剪 */
  boards: BoardBox[];
}

export interface RenderOptions {
  /** 页面标题（默认 paintress render） */
  title?: string;
  /** 透明画布底（组件 tile 用；默认白底） */
  transparent?: boolean;
  /** 字体计划：URL 由调用方给（查看器 /files，截图 file://） */
  fonts?: FontPlan;
  /** 输出字体可用性探针要用的 family 清单 `<meta name="paintress-fonts">`（查看器父页面读它；静态导出不开） */
  probeFonts?: boolean;
}

/** CSS 十六进制转义（在字符串与标识符里都合法；尾部空格是该转义的终止符） */
function cssHex(ch: string): string {
  return `\\${(ch.codePointAt(0) ?? 0).toString(16)} `;
}

/** CSS 双引号字符串字面量：转义反斜杠、引号、尖括号与控制字符（防 `</style>` 提前闭合） */
function cssString(value: string): string {
  let out = '"';
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (ch === '\\' || ch === '"') out += `\\${ch}`;
    else if (ch === '<' || ch === '>' || ch === '&' || code < 0x20 || code === 0x7f) out += cssHex(ch);
    else out += ch;
  }
  return `${out}"`;
}

/** 允许原样输出的 font-family 名：简单标识符（含 vendor 前缀）；其余（空格、冒号、非常规字符）加引号 */
const SAFE_FAMILY = /^-?[A-Za-z_][A-Za-z0-9_-]*$/;

/** 拼安全 CSS font-family 列表：逐个名字重新编码，不信任调用方拼好的栈 */
function cssFontStack(stack: string, previews?: Record<string, string>): string {
  const effective = previews === undefined ? stack : stackWithPreviews(stack, previews);
  return splitFontStack(effective)
    .map((family) => (SAFE_FAMILY.test(family) ? family : cssString(family)))
    .join(', ');
}

/** 度量覆盖值只接受数字/百分号/常见十六进制单位字符，其余丢弃 */
function metricCssValue(raw: string | undefined): string | undefined {
  if (raw === undefined) return undefined;
  const text = raw.trim();
  return /^[0-9A-Za-z.%+-]+$/.test(text) ? text : undefined;
}

function metricsCss(metrics: FontMetrics | undefined): string {
  if (metrics === undefined) return '';
  const parts: string[] = [];
  for (const [prop, raw] of [
    ['size-adjust', metrics.sizeAdjust],
    ['ascent-override', metrics.ascentOverride],
    ['descent-override', metrics.descentOverride],
    ['line-gap-override', metrics.lineGapOverride],
  ] as const) {
    const value = metricCssValue(raw);
    if (value !== undefined) parts.push(`${prop}:${value}`);
  }
  return parts.length > 0 ? `${parts.join(';')};` : '';
}

function faceCss(face: FontPlan['faces'][number]): string {
  const local = face.src.startsWith('local(') && face.src.endsWith(')');
  const src = local
    ? `local(${cssString(face.src.slice('local('.length, -1).replace(/^["']|[\"']$/g, ''))})`
    : `url(${cssString(face.src)})`;
  const format = face.format !== undefined ? ` format(${cssString(face.format)})` : '';
  return `@font-face{font-family:${cssString(face.family)};src:${src}${format};${metricsCss(face.metrics)}}`;
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 探针要检查的 family：注册表里的、默认栈里的、文档里写死的 */
function collectProbeFamilies(nodes: PenNode[], plan: FontPlan | undefined): string[] {
  const set = new Set<string>();
  for (const family of Object.keys(plan?.previews ?? {})) set.add(family);
  for (const family of splitFontStack(plan?.defaultStack ?? BUILTIN_FONT_STACK)) {
    if (!isGenericFamily(family)) set.add(family);
  }
  const walk = (list: unknown[]): void => {
    for (const raw of list) {
      if (!isRecord(raw)) continue;
      if (raw['type'] === 'text' && typeof raw['fontFamily'] === 'string' && !raw['fontFamily'].startsWith('$')) {
        for (const family of splitFontStack(raw['fontFamily'])) {
          if (!isGenericFamily(family)) set.add(family);
        }
      }
      const kids = raw['children'];
      if (Array.isArray(kids)) walk(kids);
    }
  };
  walk(nodes);
  return [...set];
}

interface PreparedRender {
  nodes: PenNode[];
  vars: ReturnType<typeof makeVarResolver>;
  warnings: Warnings;
}

/** 渲染前的唯一准备路径：项目变量由调用方合并，这里统一铺预设组并展开 ref。 */
function prepareRender(doc: PenDocument): PreparedRender {
  const warnings: Warnings = [];
  const vars = makeVarResolver(doc, warnings);
  const groups = presetGroupsOf(doc);
  // ref 的 target 按原始节点类型校验；先套一次，expandRefs 才会把组属性带到实例根。
  const seeded = applyPresetRefs(doc.children, groups, warnings);
  const expanded = expandRefs({ ...doc, children: seeded }, warnings);
  // 展开后再套一次：覆盖组件定义与 descendants 里新出现的 preset 引用。
  const postWarnings: string[] = [];
  const nodes = applyPresetRefs(expanded, groups, postWarnings);
  for (const message of postWarnings) {
    if (!warnings.includes(message)) warnings.push(message);
  }
  return { nodes, vars, warnings };
}

/**
 * 画板的静态包围盒：与 renderDocument 共用准备路径，但不生成 HTML。
 * 自动尺寸没有回退值时仍是 0；真实内容尺寸只有浏览器测量才知道。
 */
export function resolveBoardBoxes(doc: PenDocument): { boards: BoardBox[]; warnings: Warnings } {
  const { nodes, vars, warnings } = prepareRender(doc);
  return { boards: boardBoxes(nodes, vars), warnings };
}

/**
 * 渲染入口（决策 2/3/4/5 的兑现）：
 * 变量内联解析 → ref 展开 → 树 → HTML（每节点 data-node-id）。
 * 纯函数：不改文档；文件系统仅图标读取（见 render/icons.ts）。
 */
export function renderDocument(doc: PenDocument, opts: RenderOptions = {}): RenderResult {
  const { nodes: withPresets, vars, warnings } = prepareRender(doc);
  const canvas = computeCanvas(withPresets, vars);
  const boards = boardBoxes(withPresets, vars);
  const title = opts.title ?? 'paintress render';
  const body = renderTree(withPresets, vars, warnings, { previews: opts.fonts?.previews ?? {} });

  // 字体：URL 由调用方给（daemon/screenshot 的 planFonts 会把内置 Inter + Noto Sans SC 带上）
  // 渲染页本身不含任何脚本（S1）：字体用声明式 <link>，探针要的 family 清单放进 <meta>，由父页面读走
  const links = [...new Set(opts.fonts?.links ?? [])].map(
    (href) => `<link rel="stylesheet" href="${escapeAttr(href)}">`,
  );
  const defaultStack = cssFontStack(opts.fonts?.defaultStack ?? BUILTIN_FONT_STACK, opts.fonts?.previews ?? {});
  const faces = (opts.fonts?.faces ?? []).map(faceCss);
  const probeFamilies = opts.probeFonts === true ? collectProbeFamilies(withPresets, opts.fonts) : [];
  const probeMeta =
    probeFamilies.length > 0
      ? `<meta name="paintress-fonts" content="${escapeAttr(JSON.stringify(probeFamilies))}">`
      : '';

  const html = [
    '<!DOCTYPE html>',
    '<html lang="zh-CN">',
    '<head>',
    '<meta charset="utf-8">',
    `<title>${escapeAttr(title)}</title>`,
    ...links,
    probeMeta,
    '<style>',
    '* { box-sizing: border-box; margin: 0; padding: 0; }',
    `body { margin: 0; background: ${opts.transparent === true ? 'transparent' : '#ffffff'}; }`,
    `.ptr-canvas { position: relative; font-family: ${defaultStack}; }`,
    ...faces,
    '</style>',
    '</head>',
    '<body>',
    `<div class="ptr-canvas" style="width:${canvas.width}px;height:${canvas.height}px">`,
    body,
    '</div>',
    '</body>',
    '</html>',
    '',
  ].join('\n');
  return { html, warnings, canvas, boards };
}
