import type { VarResolver, Warnings } from './vars.js';
import {
  fillsToCss, strokeToCss, effectsToCss, textToCss, commonToCss, cornerRadiusToCss,
  type CSSDecl,
} from './style.js';
import { ellipseMaskImage, ellipsePath, needsEllipseSvg, polygonPath, simpleStroke, solidFillColor, type StrokeSpec } from './geometry.js';
import { getLucideIcon, resolveIconName } from './icons.js';
import type { PenNode } from '../schema/index.js';

/**
 * 树 → HTML。每个节点输出 data-node-id / data-node-type / data-node-name（决策 2）。
 * 布局语义（specs/technical-plan.md 决策 2）：
 * - 父 layout=none（或根画布）→ 子节点 absolute 定位
 * - 父 layout=vertical/horizontal → flex 流；子 fill_container 主轴 flex:1、交叉轴 stretch
 * - 绝对定位下 fit_content → max-content，fill_container → 回退值或 100%
 */

type AnyNode = Record<string, unknown>;

export function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

export function escapeAttr(s: string): string {
  return escapeHtml(s).replace(/"/g, '&quot;');
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** 'fit_content(120)' → 120（sizing 字符串内的回退值） */
function sizingFallback(raw: unknown): number | undefined {
  if (typeof raw !== 'string') return undefined;
  const m = /^(?:fit_content|fill_container)\((\d+(?:\.\d+)?)\)$/.exec(raw);
  return m ? Number(m[1]) : undefined;
}

function numericSize(raw: unknown, vars: VarResolver): number | undefined {
  if (typeof raw === 'number') return raw;
  if (typeof raw === 'string' && raw.startsWith('$')) return vars.resolveNum(raw);
  return undefined;
}

interface NodeBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** 节点几何盒：数值尺寸 → sizing 回退值 → 0（与 computeCanvas 同规则） */
function nodeBox(node: AnyNode, vars: VarResolver): NodeBox {
  return {
    x: numericSize(node['x'], vars) ?? 0,
    y: numericSize(node['y'], vars) ?? 0,
    w: numericSize(node['width'], vars) ?? sizingFallback(node['width']) ?? 0,
    h: numericSize(node['height'], vars) ?? sizingFallback(node['height']) ?? 0,
  };
}

/** 属性数值：整数不带小数，其余最多 3 位（避免浮点噪声进 HTML） */
function numStr(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Math.round(n * 1000) / 1000);
}

/** 尺寸映射。axis 仅在 flex 父内有意义（main/cross），绝对定位下两轴同规则 */
function sizeDecls(
  rawW: unknown, rawH: unknown,
  positioned: boolean, parentLayout: 'none' | 'horizontal' | 'vertical',
  vars: VarResolver, warnings: Warnings, what: string,
): CSSDecl[] {
  const decls: CSSDecl[] = [];
  const axis = (raw: unknown, isMain: boolean, prop: string): void => {
    if (raw === undefined) return;
    if (typeof raw === 'number' || (typeof raw === 'string' && raw.startsWith('$'))) {
      const n = numericSize(raw, vars);
      if (n !== undefined) decls.push([prop, `${n}px`]);
      return;
    }
    if (typeof raw !== 'string') return;
    if (raw === 'fit_content') {
      if (positioned) decls.push([prop, 'max-content']);
      return; // flex 流内 = auto
    }
    if (raw.startsWith('fit_content')) {
      const fb = sizingFallback(raw);
      if (positioned) decls.push([prop, fb !== undefined ? `${fb}px` : 'max-content']);
      return;
    }
    if (raw.startsWith('fill_container')) {
      if (positioned) {
        const fb = sizingFallback(raw);
        if (fb !== undefined) decls.push([prop, `${fb}px`]);
        else {
          decls.push([prop, '100%']);
          warnings.push(`${what}: 绝对定位下的 fill_container 无回退值，按 100% 渲染`);
        }
      } else if (isMain) {
        decls.push(['flex', '1 1 0%']);
      } else {
        decls.push(['align-self', 'stretch']);
      }
    }
  };
  const wIsMain = parentLayout === 'horizontal';
  axis(rawW, wIsMain, 'width');
  axis(rawH, !wIsMain, 'height');
  return decls;
}

function layoutDecls(node: AnyNode, vars: VarResolver): { decls: CSSDecl[]; effective: 'none' | 'horizontal' | 'vertical' } {
  const type = node['type'];
  const rawLayout = node['layout'];
  let effective: 'none' | 'horizontal' | 'vertical';
  if (rawLayout === 'vertical' || rawLayout === 'horizontal' || rawLayout === 'none') {
    effective = rawLayout;
  } else {
    effective = type === 'frame' ? 'horizontal' : 'none'; // spec：frame 默认 horizontal；group 无布局块
  }
  const decls: CSSDecl[] = [];
  if (effective === 'vertical' || effective === 'horizontal') {
    decls.push(['display', 'flex']);
    decls.push(['flex-direction', effective === 'vertical' ? 'column' : 'row']);
    const gap = vars.resolveNum(node['gap'] as number | string);
    if (gap !== undefined && gap !== 0) decls.push(['gap', `${gap}px`]);
    const p = node['padding'];
    if (typeof p === 'number' || typeof p === 'string') {
      const n = vars.resolveNum(p);
      if (n !== undefined) decls.push(['padding', `${n}px`]);
    } else if (Array.isArray(p)) {
      const nums = p.map((v) => vars.resolveNum(v as number | string));
      if (nums.every((n) => n !== undefined)) decls.push(['padding', nums.map((n) => `${n}px`).join(' ')]);
    }
    const jc = node['justifyContent'];
    if (jc === 'start' || jc === 'center' || jc === 'end') decls.push(['justify-content', jc]);
    else if (jc === 'space_between') decls.push(['justify-content', 'space-between']);
    else if (jc === 'space_around') decls.push(['justify-content', 'space-around']);
    // spec: alignItems 默认 start；CSS 默认 stretch 会把子节点拉满交叉轴，必须显式覆盖
    const ai = node['alignItems'];
    if (ai === 'start') decls.push(['align-items', 'flex-start']);
    else if (ai === 'center' || ai === 'end') decls.push(['align-items', ai === 'end' ? 'flex-end' : 'center']);
    else decls.push(['align-items', 'flex-start']);
  }
  return { decls, effective };
}

function placeholderBox(label: string, extra: CSSDecl[]): string {
  const css = [
    'border:1px dashed #94a3b8',
    'background:#f1f5f9',
    'color:#64748b',
    'font:11px/1.4 system-ui,sans-serif',
    'display:flex',
    'align-items:center',
    'justify-content:center',
    'overflow:hidden',
    'white-space:nowrap',
    'text-overflow:ellipsis',
    ...extra.map(([p, v]) => `${p}:${v}`),
  ].join(';');
  return `<div style="${css}">${escapeHtml(label)}</div>`;
}

function polygonClip(count: number): string {
  const n = Math.max(3, Math.round(count));
  const pts: string[] = [];
  for (let i = 0; i < n; i++) {
    const a = (-90 + (360 / n) * i) * (Math.PI / 180);
    const x = 50 + 50 * Math.cos(a);
    const y = 50 + 50 * Math.sin(a);
    pts.push(`${x.toFixed(2)}% ${y.toFixed(2)}%`);
  }
  return `polygon(${pts.join(', ')})`;
}

function openTag(node: AnyNode, css: string, extraAttrs: readonly string[] = []): string {
  const id = typeof node['id'] === 'string' ? node['id'] : '';
  const type = typeof node['type'] === 'string' ? node['type'] : '?';
  const name = typeof node['name'] === 'string' ? node['name'] : '';
  const attrs = [
    `data-node-id="${escapeAttr(id)}"`,
    `data-node-type="${escapeAttr(type)}"`,
    ...(name ? [`data-node-name="${escapeAttr(name)}"`] : []),
    ...extraAttrs,
  ];
  return `<div ${attrs.join(' ')}${css ? ` style="${escapeAttr(css)}"` : ''}>`;
}

/** 顶层节点的画布元数据（specs/canvas-interaction.md §2.2） */
function boardAttrs(node: AnyNode, vars: VarResolver): string[] {
  const box = nodeBox(node, vars);
  const name = typeof node['name'] === 'string' ? node['name'] : '';
  return [
    'data-board="1"',
    ...(name ? [`data-board-name="${escapeAttr(name)}"`] : []),
    `data-board-x="${numStr(box.x)}"`,
    `data-board-y="${numStr(box.y)}"`,
    `data-board-w="${numStr(box.w)}"`,
    `data-board-h="${numStr(box.h)}"`,
  ];
}

/** SVG 形状（弧形/圆环/圆角多边形）：路径与颜色都在 SVG 里画，外层 div 只管布局 */
interface SvgShape {
  path: string;
  width: number;
  height: number;
  fill: string | null;
  stroke: StrokeSpec | null;
  evenodd: boolean;
}

/**
 * 环形 / 弧形 + 非纯色填充：颜色由 div 背景（渐变 / 图像 / 网格）画，洞与缺口由 CSS mask 挖。
 * SVG 路径只吃纯色，走 SVG 就等于把色环退化成实心盘，所以非纯色时改走这条路。
 */
interface MaskedShape {
  width: number;
  height: number;
  maskImage: string;
  /** 多层 mask（洞 + 缺口）需要取交集 */
  maskComposite: boolean;
  stroke: StrokeSpec | null;
  strokePath: string | null;
}

/**
 * 矢量形状（`path` 全部、多边形带描边/阴影/圆角非纯色时）：
 * 填充与描边画在 SVG 自己的坐标系里，描边是形状描边而不是外框 border，也不会被 `clip-path` 裁掉。
 * 非纯色/多层填充通过 `<clipPath>` + `<foreignObject>` 复用 `fillsToCss`（渐变/图像/网格/层叠顺序一套逻辑）。
 */
interface VectorShape {
  path: string;
  viewBox: [number, number, number, number];
  solidFill: string | null;
  cssFills: CSSDecl[] | null;
  fillRule: 'nonzero' | 'evenodd';
  stroke: StrokeSpec | null;
  linecap?: string;
  linejoin?: string;
  filter: string;
  /** background_blur 保留在外层 div 上（SVG 没有 backdrop-filter 语义） */
  backdropFilter: string;
}

let vectorClipSeq = 0;

/** 外层阴影 → SVG `<filter:drop-shadow>`（跟随形状轮廓，不会像 box-shadow 那样画矩形外框） */
function outerShadowFilter(effectsRaw: unknown, vars: VarResolver): { filter: string; hasInner: boolean } {
  const entries = Array.isArray(effectsRaw) ? effectsRaw : effectsRaw !== undefined ? [effectsRaw] : [];
  const shadows: string[] = [];
  let hasInner = false;
  for (const e of entries) {
    if (!isRecord(e)) continue;
    if (e['type'] === 'shadow') {
      if (e['shadowType'] === 'inner') {
        hasInner = true;
        continue;
      }
      const off = isRecord(e['offset']) ? e['offset'] : {};
      const x = vars.resolveNum(off['x'] as number | string) ?? 0;
      const y = vars.resolveNum(off['y'] as number | string) ?? 0;
      const b = vars.resolveNum(e['blur'] as number | string) ?? 0;
      const rawColor = e['color'];
      const c =
        typeof rawColor === 'string'
          ? vars.resolve(rawColor)
          : isRecord(rawColor) && typeof rawColor['color'] === 'string'
            ? vars.resolve(rawColor['color'])
            : 'rgba(0,0,0,0.25)';
      shadows.push(`${numStr(x)}px ${numStr(y)}px ${numStr(b)}px ${c}`);
    }
  }
  return { filter: shadows.map((s) => `drop-shadow(${s})`).join(' '), hasInner };
}

function makeVectorShape(
  node: AnyNode,
  d: string,
  viewBox: [number, number, number, number],
  solid: string | null,
  useCss: boolean,
  vars: VarResolver,
  warnings: Warnings,
  label: string,
): VectorShape {
  const fx = outerShadowFilter(node['effect'], vars);
  if (fx.hasInner) warnings.push(`${label}: 矢量形状的内阴影暂不支持，已跳过`);
  // shadow 已转成 SVG drop-shadow；blur / background_blur 也要保留，不能因改走矢量路径而静默消失
  const effectCss = effectsToCss(node['effect'], vars, warnings, label);
  const blur = effectCss.find(([p]) => p === 'filter')?.[1];
  const backdropBlur = effectCss.find(([p]) => p === 'backdrop-filter')?.[1];
  const linecap = typeof node['strokeLinecap'] === 'string' ? node['strokeLinecap'] : undefined;
  const linejoin = typeof node['strokeLinejoin'] === 'string' ? node['strokeLinejoin'] : undefined;
  return {
    path: d,
    viewBox,
    solidFill: useCss ? null : solid,
    cssFills: useCss ? fillsToCss(node['fill'], vars, warnings, label) : null,
    fillRule: node['fillRule'] === 'evenodd' ? 'evenodd' : 'nonzero',
    stroke: simpleStroke(node, vars),
    ...(linecap !== undefined ? { linecap } : {}),
    ...(linejoin !== undefined ? { linejoin } : {}),
    filter: [fx.filter, blur ?? ''].filter((part) => part !== '').join(' '),
    backdropFilter: backdropBlur ?? '',
  };
}

function vectorShapeHtml(v: VectorShape): string {
  const [vx, vy, vw, vh] = v.viewBox;
  const vb = `${numStr(vx)} ${numStr(vy)} ${numStr(vw)} ${numStr(vh)}`;
  const rule = v.fillRule;
  const dAttr = escapeAttr(v.path);
  const style = `display:block;width:100%;height:100%;overflow:visible${v.filter ? `;filter:${v.filter}` : ''}${v.backdropFilter ? `;backdrop-filter:${v.backdropFilter}` : ''}`;
  let fillHtml = '';
  if (v.solidFill !== null) {
    fillHtml = `<path d="${dAttr}" fill="${escapeAttr(v.solidFill)}" fill-rule="${rule}"/>`;
  } else if (v.cssFills !== null && v.cssFills.length > 0) {
    const clipId = `ptr-vclip-${++vectorClipSeq}`;
    const innerCss = ['width:100%', 'height:100%', ...v.cssFills.map(([p, val]) => `${p}:${val}`)].join(';');
    fillHtml =
      `<defs><clipPath id="${clipId}" clipPathUnits="userSpaceOnUse"><path d="${dAttr}" clip-rule="${rule}" /></clipPath></defs>` +
      `<g clip-path="url(#${clipId})"><foreignObject x="${numStr(vx)}" y="${numStr(vy)}" width="${numStr(vw)}" height="${numStr(vh)}">` +
      `<div xmlns="http://www.w3.org/1999/xhtml" style="${escapeAttr(innerCss)}"></div>` +
      `</foreignObject></g>`;
  } else {
    fillHtml = `<path d="${dAttr}" fill="none" fill-rule="${rule}"/>`;
  }
  let strokeHtml = '';
  if (v.stroke !== null) {
    const cap = v.linecap !== undefined ? ` stroke-linecap="${escapeAttr(v.linecap)}"` : '';
    const join = v.linejoin !== undefined ? ` stroke-linejoin="${escapeAttr(v.linejoin)}"` : '';
    strokeHtml =
      `<path d="${dAttr}" fill="none" stroke="${escapeAttr(v.stroke.color)}" stroke-width="${numStr(v.stroke.width)}"` +
      ` vector-effect="non-scaling-stroke"${cap}${join}/>`;
  }
  return `<svg viewBox="${vb}" width="100%" height="100%" preserveAspectRatio="none" style="${escapeAttr(style)}">${fillHtml}${strokeHtml}</svg>`;
}

function hasOuterEffect(raw: unknown): boolean {
  const entries = Array.isArray(raw) ? raw : raw !== undefined ? [raw] : [];
  return entries.some((e) => isRecord(e) && e['type'] === 'shadow' && e['shadowType'] !== 'inner');
}

/** `null` = 走原有渲染；`reason` = 想画但画不了，交给调用方降级并解释一句 */
type ShapePlan = { shape: SvgShape } | { masked: MaskedShape } | { vector: VectorShape } | { reason: string } | null;

function planSvgShape(
  node: AnyNode,
  type: string,
  vars: VarResolver,
  warnings: Warnings,
  label: string,
): ShapePlan {
  if (type === 'ellipse') {
    const sweep = vars.resolveNum(node['sweepAngle'] as number | string);
    const inner = vars.resolveNum(node['innerRadius'] as number | string);
    const start = vars.resolveNum(node['startAngle'] as number | string);
    if (!needsEllipseSvg({ width: 1, height: 1, ...(start !== undefined ? { startAngle: start } : {}), ...(sweep !== undefined ? { sweepAngle: sweep } : {}), ...(inner !== undefined ? { innerRadius: inner } : {}) })) {
      return null; // 整圆实心：沿用 div，既有产物的像素不变
    }
    const w = numericSize(node['width'], vars);
    const h = numericSize(node['height'], vars);
    if (w === undefined || h === undefined) return { reason: '弧形/圆环需要显式宽高，暂按整圆渲染' };
    const rawFill = node['fill'];
    const fill = rawFill === undefined ? null : solidFillColor(rawFill, vars);
    const stroke = simpleStroke(node, vars);
    const geometry = {
      width: w,
      height: h,
      ...(start !== undefined ? { startAngle: start } : {}),
      ...(sweep !== undefined ? { sweepAngle: sweep } : {}),
      ...(inner !== undefined ? { innerRadius: inner } : {}),
    };
    if (rawFill !== undefined && fill === null) {
      // 渐变 / 图像 / 网格：fillsToCss 会把它画到 div 背景上，这里只算 mask 与描边
      const mask = ellipseMaskImage(geometry);
      const path = ellipsePath(geometry);
      return {
        masked: {
          width: w,
          height: h,
          maskImage: mask.image,
          maskComposite: mask.composite,
          // 空心弧的描边落在内外两条边界上，CSS border 只能描外沿 → 叠加一条 SVG 路径
          stroke: path === '' ? null : stroke,
          strokePath: path,
        },
      };
    }
    return {
      shape: {
        path: ellipsePath(geometry),
        width: w,
        height: h,
        fill,
        stroke,
        evenodd: (inner ?? 0) > 0,
      },
    };
  }
  if (type === 'polygon') {
    const radius = Math.max(0, vars.resolveNum(node['cornerRadius'] as number | string) ?? 0);
    const count = vars.resolveNum(node['polygonCount'] as number | string);
    const rawFill = node['fill'];
    const fill = rawFill === undefined ? null : solidFillColor(rawFill, vars);
    const nonSolid = rawFill !== undefined && fill === null;
    const outerFx = hasOuterEffect(node['effect']);
    const hasStroke = node['stroke'] !== undefined;

    if (radius > 0) {
      const w = numericSize(node['width'], vars);
      const h = numericSize(node['height'], vars);
      if (w === undefined || h === undefined) return { reason: '多边形圆角需要显式宽高，暂忽略圆角' };
      const d = polygonPath({ width: w, height: h, ...(count !== undefined ? { count } : {}), cornerRadius: radius });
      if (nonSolid || outerFx) {
        return { vector: makeVectorShape(node, d, [0, 0, w, h], fill, nonSolid, vars, warnings, label) };
      }
      return {
        shape: {
          path: d,
          width: w,
          height: h,
          fill,
          stroke: simpleStroke(node, vars),
          evenodd: false,
        },
      };
    }

    // 尖角无描边且无外层阴影：沿用 clip-path（既有像素产物不变）
    if (!hasStroke && !outerFx) return null;
    const w = numericSize(node['width'], vars);
    const h = numericSize(node['height'], vars);
    if (w === undefined || h === undefined) {
      return { reason: '多边形描边/阴影需要显式宽高，暂按 clip-path 渲染（描边可能被裁切）' };
    }
    const d = polygonPath({ width: w, height: h, ...(count !== undefined ? { count } : {}), cornerRadius: 0 });
    return {
      vector: makeVectorShape(node, d, [0, 0, w, h], fill, nonSolid, vars, warnings, label),
    };
  }
  return null;
}

function maskDecls(masked: MaskedShape): CSSDecl[] {
  const decls: CSSDecl[] = [
    ['-webkit-mask-image', masked.maskImage],
    ['mask-image', masked.maskImage],
  ];
  if (masked.maskComposite) {
    // 标准语法 Chrome 120+；`-webkit-mask-composite: source-in` 管更老的引擎
    decls.push(['-webkit-mask-composite', 'source-in'], ['mask-composite', 'intersect']);
  }
  return decls;
}

/** 只画描边的叠加层：放在渐变背景之上，几何与 SVG 路径那条路完全一致 */
function strokeOverlayHtml(masked: MaskedShape): string {
  const stroke = masked.stroke;
  if (stroke === null) return '';
  return (
    `<svg viewBox="0 0 ${numStr(masked.width)} ${numStr(masked.height)}" width="100%" height="100%" preserveAspectRatio="none" style="position:absolute;inset:0;width:100%;height:100%;display:block;pointer-events:none">` +
    `<path d="${escapeAttr(masked.strokePath ?? '')}" fill="none" stroke="${escapeAttr(stroke.color)}" stroke-width="${numStr(stroke.width)}"/></svg>`
  );
}

/**
 * SVG 几何路径的描边只支持「单一纯色 + 均匀宽度 + 居中」。
 * 其余语义（逐边宽度、内外侧对齐、多要/渐变描边）必须说出来：静默丢描边比画错更难查。
 */
function warnStrokeGaps(node: AnyNode, drawn: StrokeSpec | null, warnings: Warnings, label: string): void {
  if (node['stroke'] === undefined) return;
  if (drawn === null) {
    warnings.push(`${label}: 矢量形状描边只支持单一纯色且四边等宽，本节点按无描边渲染`);
    return;
  }
  const alignment = node['strokeAlignment'];
  if (alignment === 'inner' || alignment === 'outer') {
    // SVG 原生描边居中；不明确说明就会把 inner/outer 的位置悄悄画错
    warnings.push(`${label}: strokeAlignment=${alignment} 在 SVG 形状上暂按 center 渲染`);
  }
}

/** 非纯色环 / 弧：mask 声明 + 可能的描边叠加层 + 相关警告 */
function maskedEllipsePart(
  masked: MaskedShape,
  node: AnyNode,
  vars: VarResolver,
  warnings: Warnings,
  label: string,
): { decls: CSSDecl[]; inner: string } {
  const decls: CSSDecl[] = [...maskDecls(masked), ['border-radius', '50%']];
  warnStrokeGaps(node, masked.stroke, warnings, label);
  if (vars.resolveNum(node['sweepAngle'] as number | string) === 0) {
    warnings.push(`${label}: sweepAngle=0，空弧不绘制`);
  }
  return { decls, inner: strokeOverlayHtml(masked) };
}

function svgShapeHtml(shape: SvgShape): string {
  const fill = shape.fill === null ? ' fill="none"' : ` fill="${escapeAttr(shape.fill)}"`;
  const rule = shape.evenodd ? ' fill-rule="evenodd"' : '';
  const stroke =
    shape.stroke === null
      ? ''
      : ` stroke="${escapeAttr(shape.stroke.color)}" stroke-width="${numStr(shape.stroke.width)}"`;
  return (
    `<svg viewBox="0 0 ${numStr(shape.width)} ${numStr(shape.height)}" width="100%" height="100%" preserveAspectRatio="none" style="display:block;width:100%;height:100%">` +
    `<path d="${escapeAttr(shape.path)}"${fill}${rule}${stroke}/></svg>`
  );
}

export interface FontRenderContext {
  /** family → 设计期替代栈（渲染时拼在真字体后面） */
  previews: Record<string, string>;
}

function renderNode(
  node: AnyNode,
  parentLayout: 'none' | 'horizontal' | 'vertical',
  vars: VarResolver,
  warnings: Warnings,
  extraAttrs: readonly string[] = [],
  fonts?: FontRenderContext,
): string {
  const type = String(node['type'] ?? '?');
  // 节点可以锁主题（`theme: {mode, density}`）：沿子树覆盖，变量取对应主题项
  const scoped = isRecord(node['theme']) ? vars.withTheme(node['theme']) : vars;
  // spec: enabled 默认 true，false = 显隐（设计稿里常用作「开关式」隐藏辅助层）
  if (scoped.resolveBool(node['enabled'] as boolean | string) === false) return '';
  const label = typeof node['name'] === 'string' && node['name'] !== '' ? `${type}: ${String(node['name'])}` : type;
  const positioned = parentLayout === 'none' || node['layoutPosition'] === 'absolute';

  if (type === 'script' || type === 'browser' || !KNOWN_RENDER_TYPES.has(type)) {
    return openTag(node, '', extraAttrs) + placeholderBox(label, []) + '</div>';
  }

  const css: CSSDecl[] = [];
  if (positioned) {
    css.push(['position', 'absolute']);
    const x = numericSize(node['x'], scoped);
    const y = numericSize(node['y'], scoped);
    css.push(['left', `${x ?? 0}px`], ['top', `${y ?? 0}px`]);
  } else {
    // 非绝对定位节点也要成为 containing block：否则子节点的 layoutPosition=absolute
    // 会越过它，锚到最近的祖先（画板），坐标语义整个错位
    css.push(['position', 'relative']);
  }
  const { decls: layoutCss, effective } = layoutDecls(node, scoped);
  css.push(...layoutCss);
  // spec：布局子节点保持自身量出尺寸，不参与收缩（CSS 默认 flex-shrink:1 会把文字压成竖排）
  if (parentLayout !== 'none' && !positioned) css.push(['flex-shrink', '0']);
  // spec（nodes.text.textGrowth）：不设置 textGrowth 时 width 与 height 不生效
  const textNoGrowth = type === 'text' && node['textGrowth'] === undefined;
  css.push(
    ...sizeDecls(
      textNoGrowth ? undefined : node['width'],
      textNoGrowth ? undefined : node['height'],
      positioned,
      parentLayout,
      scoped,
      warnings,
      label,
    ),
  );
  css.push(...commonToCss(node, scoped));

  // 弧形/圆环/圆角多边形：几何与颜色都进 SVG，外层不再画背景和边框
  const plan = planSvgShape(node, type, scoped, warnings, label);
  const svgShape = plan !== null && 'shape' in plan ? plan.shape : null;
  const maskedShape = plan !== null && 'masked' in plan ? plan.masked : null;
  const vectorShape = plan !== null && 'vector' in plan ? plan.vector : null;
  const selfDrawnVector = type === 'path' || vectorShape !== null;

  // 文本节点：fill 即字色（textToCss 内处理），不再走 fillsToCss
  if (type !== 'text' && svgShape === null && !selfDrawnVector) css.push(...fillsToCss(node['fill'], scoped, warnings, label));
  // mask 路线与矢量形状自己画描边（外框 border 画不出形状描边）
  if (svgShape === null && maskedShape === null && !selfDrawnVector) css.push(...strokeToCss(node, scoped, warnings, label));
  if (!selfDrawnVector) css.push(...effectsToCss(node['effect'], scoped, warnings, label));

  let inner = '';
  switch (type) {
    case 'text': {
      css.push(...textToCss(node, scoped, warnings, fonts?.previews));
      const content = typeof node['content'] === 'string' ? scoped.resolve(node['content']) : '';
      inner = escapeHtml(content);
      break;
    }
    case 'icon':
    case 'icon_font': {
      const colorCss = fillsToCss(node['fill'], scoped, warnings, label).find(([p]) => p === 'background-color');
      if (colorCss) css.push(['color', colorCss[1]], ['background', 'transparent']);
      // icon_font 是上游工具的写法（iconFontName / iconFontFamily），与 icon 语义等价
      const fontVariant = type === 'icon_font';
      const libField = fontVariant ? node['iconFontFamily'] : node['library'];
      const nameField = fontVariant ? node['iconFontName'] : node['icon'];
      const lib = typeof libField === 'string' && libField !== '' ? libField : 'lucide';
      const iconName = typeof nameField === 'string' ? scoped.resolve(nameField) : '';
      // 非 lucide 库先做别名映射（Material Symbols → lucide）：
      // 形状略有出入也好过整块虚线占位框——界面里的关键操作图标不该全是空框
      const lucideName = resolveIconName(lib, iconName);
      const svg = iconName === '' ? null : getLucideIcon(lucideName, warnings);
      if (svg === null && lucideName === iconName && lib !== 'lucide' && lib !== 'feather') {
        warnings.push(`${label}: 图标库 "${lib}" 的 "${iconName}" 没有可用的 lucide 等价图标，渲染为占位框`);
      }
      inner = svg
        ? svg.replace('<svg', '<svg style="width:100%;height:100%;display:block"')
        : placeholderBox(`${lib}:${iconName}`, []);
      break;
    }
    case 'note': {
      const color = fillsToCss(node['fill'] ?? node['color'] ?? '#FEE484', scoped, warnings, label);
      const bg = color.find(([p]) => p === 'background-color')?.[1] ?? '#FEE484';
      css.push(['background', bg], ['padding', '8px 10px'], ['color', '#292524'], ['font', '12px/1.5 system-ui,sans-serif'], ['border-radius', '4px'], ['overflow', 'hidden']);
      const content = typeof node['content'] === 'string' ? scoped.resolve(node['content']) : '';
      inner = escapeHtml(content);
      break;
    }
    case 'ellipse': {
      if (svgShape !== null) {
        inner = svgShapeHtml(svgShape);
        if (scoped.resolveNum(node['sweepAngle'] as number | string) === 0) {
          warnings.push(`${label}: sweepAngle=0，空弧不绘制`);
        }
        warnStrokeGaps(node, svgShape.stroke, warnings, label);
        break;
      }
      if (maskedShape !== null) {
        const part = maskedEllipsePart(maskedShape, node, scoped, warnings, label);
        css.push(...part.decls);
        inner = part.inner;
        break;
      }
      if (plan !== null && 'reason' in plan) warnings.push(`${label}: ${plan.reason}`);
      css.push(['border-radius', '50%']);
      break;
    }
    case 'polygon': {
      if (vectorShape !== null) {
        warnStrokeGaps(node, vectorShape.stroke, warnings, label);
        inner = vectorShapeHtml(vectorShape);
        break;
      }
      if (svgShape !== null) {
        inner = svgShapeHtml(svgShape);
        warnStrokeGaps(node, svgShape.stroke, warnings, label);
        break;
      }
      const count = scoped.resolveNum(node['polygonCount'] as number | string);
      const n = count ?? 3;
      if (count === undefined) warnings.push(`${label}: polygonCount 缺省按 3 渲染`);
      if (plan !== null && 'reason' in plan) warnings.push(`${label}: ${plan.reason}`);
      css.push(['clip-path', polygonClip(n)]);
      break;
    }
    case 'path': {
      const d = typeof node['geometry'] === 'string' ? node['geometry'] : '';
      const rawFill = node['fill'];
      const solid = rawFill === undefined ? '#000000' : solidFillColor(rawFill, scoped);
      const nonSolid = rawFill !== undefined && solid === null;
      const vbRaw = node['viewBox'];
      const vb =
        Array.isArray(vbRaw) && vbRaw.length === 4 && vbRaw.every((v) => typeof v === 'number')
          ? (vbRaw as [number, number, number, number])
          : ([0, 0, 100, 100] as [number, number, number, number]);
      const shape = makeVectorShape(node, d, vb, solid, nonSolid, scoped, warnings, label);
      warnStrokeGaps(node, shape.stroke, warnings, label);
      inner = vectorShapeHtml(shape);
      break;
    }
    case 'frame':
    case 'group':
    case 'rectangle':
    default: {
      css.push(...cornerRadiusToCss(node['cornerRadius'], scoped));
      if (type === 'group' && node['effect'] !== undefined) {
        // group 无 fill/stroke，仅效果（spec CanHaveEffects）
      }
      break;
    }
  }

  const kidsRaw = node['children'];
  const childrenHtml = Array.isArray(kidsRaw)
    ? kidsRaw.filter(isRecord).map((k) => renderNode(k, effective, scoped, warnings, [], fonts)).join('')
    : '';

  const cssStr = css.map(([p, v]) => `${p}:${v}`).join(';');
  return openTag(node, cssStr, extraAttrs) + inner + childrenHtml + '</div>';
}

const KNOWN_RENDER_TYPES = new Set(['frame', 'group', 'rectangle', 'ellipse', 'polygon', 'path', 'text', 'note', 'icon', 'icon_font', 'script', 'browser']);

/** 顶层包围盒（数值尺寸参与计算；sizing 回退值兜底；缺省按 0 贡献） */
export function computeCanvas(nodes: PenNode[], vars: VarResolver): { width: number; height: number } {
  let maxW = 0;
  let maxH = 0;
  for (const n of nodes) {
    if (!isRecord(n)) continue;
    const box = nodeBox(n, vars);
    maxW = Math.max(maxW, box.x + box.w);
    maxH = Math.max(maxH, box.y + box.h);
  }
  return { width: Math.max(1, Math.ceil(maxW)), height: Math.max(1, Math.ceil(maxH)) };
}

/** 画板包围盒（顶层节点）：供「只截某个画板」选择与裁剪使用 */
export interface BoardBox {
  id: string;
  name?: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export function boardBoxes(nodes: PenNode[], vars: VarResolver): BoardBox[] {
  const out: BoardBox[] = [];
  for (const n of nodes) {
    if (!isRecord(n)) continue;
    const box = nodeBox(n, vars);
    const name = typeof n['name'] === 'string' && n['name'] !== '' ? n['name'] : undefined;
    out.push({
      id: typeof n['id'] === 'string' ? n['id'] : '',
      ...(name !== undefined ? { name } : {}),
      x: box.x,
      y: box.y,
      w: box.w,
      h: box.h,
    });
  }
  return out;
}

/** 渲染整棵（已展开的）树：顶层节点在画布上绝对定位，并带画布元数据 */
export function renderTree(nodes: PenNode[], vars: VarResolver, warnings: Warnings, fonts?: FontRenderContext): string {
  return nodes
    .filter(isRecord)
    .map((n) => {
      // 画板几何也要按它自己的主题算（light/loose 板子的坐标可能引用主题变量）
      const scoped = isRecord(n['theme']) ? vars.withTheme(n['theme']) : vars;
      return renderNode(n, 'none', vars, warnings, boardAttrs(n, scoped), fonts);
    })
    .join('');
}
