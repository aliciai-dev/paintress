import { existsSync, readFileSync, readdirSync, renameSync, statSync, type Dirent } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';
import { loadDoc, saveDoc, retryOnFileChange } from './io.js';
import { PEN_DOC_VERSION, type PenDocument } from '../schema/index.js';
import { PRESET_TYPES, presetGroupsOf, isNumericPresetValue, isPresetType, type PresetGroup, type PresetType } from './presets.js';
import { fontRegistryOf, isFontSourceKind, type FontEntry, type FontRegistry } from './fonts.js';

export { PRESET_TYPES, presetGroupsOf, isPresetType, type PresetGroup, type PresetType };

/**
 * 项目级预设与组件库（规格见 specs/project-presets.md、specs/components.md）。
 *
 * 约定：项目根 = 从设计稿所在目录向上找、最近的含 `__preset.ptr` / `__components.ptr` 的目录。
 * 两个文件都是**普通设计稿**：预设值走原生 `variables`，组件走 `reusable`；项目级语义只放在
 * `x-paintress` 扩展位里。因此 pen 读取器看到它们仍是合法文档。
 */

export const PRESET_FILE = '__preset.ptr';
export const COMPONENTS_FILE = '__components.ptr';

export interface PresetItem {
  /** 变量名，设计稿里用 `$key` 引用 */
  key: string;
  type: PresetType;
  /** 人看的名称，缺省回退到 key */
  name: string;
  /** 统一用字串对外（color: '#RRGGBB'，radius: '6'） */
  value: string;
}

export interface PresetFile {
  path: string;
  doc: PenDocument;
  mtimeMs: number;
  items: PresetItem[];
}

/** 拼出设计稿旁边那份笔记的绝对路径（只认 .ptr / .pen，其余扩展名返回 null） */
export function notePathFor(designAbsPath: string): string | null {
  if (!/\.(ptr|pen)$/i.test(designAbsPath)) return null;
  return designAbsPath.replace(/\.(ptr|pen)$/i, '.md');
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * 已注册的项目根（`paintress web` / `paintress watch` 的目录）。
 *
 * **注册根优先于「向上找最近的文件」**：设计稿放在 `design/`、而 `design/` 里又有一份
 * 历史遗留的 `__preset.ptr` 时，向上找会命中错的那一份；watch 才是项目的权威定义。
 */
let registeredRoots: string[] = [];

/** 由 daemon / CLI 注入注册根；传空数组等于清空（测试用） */
export function setProjectRoots(roots: readonly string[]): void {
  registeredRoots = [...new Set(roots.map((root) => resolve(root)))];
}

function registeredRootOf(from: string): string | null {
  const abs = resolve(from);
  let best: string | null = null;
  for (const root of registeredRoots) {
    if (abs === root || abs.startsWith(`${root}${sep}`)) {
      if (best === null || root.length > best.length) best = root;
    }
  }
  return best;
}

/** 从 from 向上收集所有「含预设/组件文件」的目录（近 → 远） */
function ancestorRoots(from: string): string[] {
  let dir = resolve(from);
  try {
    if (!statSync(dir).isDirectory()) dir = dirname(dir);
  } catch {
    dir = dirname(dir);
  }
  const out: string[] = [];
  for (;;) {
    if (existsSync(join(dir, PRESET_FILE)) || existsSync(join(dir, COMPONENTS_FILE))) out.push(dir);
    const parent = dirname(dir);
    if (parent === dir || !parent.startsWith(sep)) break;
    dir = parent;
  }
  return out;
}

/** 目录 → 项目根（注册根优先；否则最近的含预设/组件文件的祖先）；找不到返回 null */
export function findProjectRoot(from: string): string | null {
  return registeredRootOf(from) ?? ancestorRoots(from)[0] ?? null;
}

/**
 * 写入用的严格解析：注册根 → 唯一的祖先根 → 显式目录；歧义或无处可写时**直接报错**。
 * 禁止替一个裸设计稿「就地」建项目文件——那正是 `design/__preset.ptr` 这类脏数据的来源。
 */
export function findProjectRootStrict(from: string): string {
  const registered = registeredRootOf(from);
  if (registered !== null) return registered;
  const candidates = ancestorRoots(from);
  if (candidates.length > 1) {
    throw new Error(
      `项目根不唯一：${candidates.join('、')} 都含 ${PRESET_FILE} / ${COMPONENTS_FILE}。\n` +
        '先运行 paintress web 注册项目（注册目录优先），或显式传入项目目录。',
    );
  }
  if (candidates.length === 1) return candidates[0] as string;
  const abs = resolve(from);
  try {
    if (statSync(abs).isDirectory()) return abs;
  } catch {
    /* 不存在：按文件处理 */
  }
  throw new Error(
    `找不到项目根：${from} 不在已注册项目里。\n` +
      '先在该项目目录下运行 paintress web（会自动建立并返回这两个文件的路径），不要自己另建。',
  );
}

/** 传入文件 → 其所在目录；传入目录 → 自身 */
function projectDirOf(from: string): string {
  const abs = resolve(from);
  try {
    return statSync(abs).isDirectory() ? abs : dirname(abs);
  } catch {
    return dirname(abs);
  }
}

/** 从设计稿 / 目录定位预设文件（存在才算命中） */
export function presetPathFor(from: string): string | null {
  const root = findProjectRoot(from);
  if (root === null) return null;
  const p = join(root, PRESET_FILE);
  return existsSync(p) ? p : null;
}

export function componentsPathFor(from: string): string | null {
  const root = findProjectRoot(from);
  if (root === null) return null;
  const p = join(root, COMPONENTS_FILE);
  return existsSync(p) ? p : null;
}

/** 根目录下**嵌套**的预设/组件目录（历史遗留或误建）；只报告，不吞掉 */
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', '.agents', '.paintress', 'coverage']);

export function findNestedProjectFiles(root: string, maxDepth = 4): string[] {
  const abs = resolve(root);
  const out: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > maxDepth) return;
    let entries: Dirent[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
      const child = join(dir, entry.name);
      if (existsSync(join(child, PRESET_FILE)) || existsSync(join(child, COMPONENTS_FILE))) out.push(child);
      walk(child, depth + 1);
    }
  };
  walk(abs, 1);
  return out;
}

export interface ProjectFilesInfo {
  /** 注册/解析出的项目根（绝对路径） */
  root: string;
  presetPath: string;
  componentsPath: string;
  presetExists: boolean;
  componentsExists: boolean;
  presetTokens: number;
  presetGroups: number;
  components: number;
  /** 根下嵌套的另一套（应删除或合并；写入前必须让 agent 知道） */
  conflicts: string[];
}

/** 项目里两个关键文件的现状；`ensure` 为 true 时先按需创建（只在项目根，绝不在子目录） */
export function projectFilesInfo(root: string, opts: { ensure?: boolean } = {}): ProjectFilesInfo {
  const abs = resolve(root);
  if (opts.ensure === true) ensureProjectScaffold(abs);
  const presetPath = join(abs, PRESET_FILE);
  const componentsPath = join(abs, COMPONENTS_FILE);
  const presetExists = existsSync(presetPath);
  const componentsExists = existsSync(componentsPath);
  const file = presetExists ? readPresetFile(presetPath) : null;
  const groups = file === null ? {} : presetGroupsOf(file.doc);
  return {
    root: abs,
    presetPath,
    componentsPath,
    presetExists,
    componentsExists,
    presetTokens: file?.items.length ?? 0,
    presetGroups: Object.keys(groups).length,
    components: componentsExists ? listComponents(componentsPath).length : 0,
    conflicts: findNestedProjectFiles(abs),
  };
}

function presetKindOf(key: string, doc: PenDocument): PresetType | null {
  const meta = (doc as Record<string, unknown>)['x-paintress'];
  const items = isRecord(meta) && isRecord(meta['presets']) ? meta['presets']['items'] : undefined;
  const declared = isRecord(items) && isRecord(items[key]) ? items[key]['type'] : undefined;
  const def = doc.variables?.[key];
  const raw = isRecord(def) ? def['value'] : undefined;
  // 读取归一：2026-11-15 之前 `font` 兼做字体族与字号，数字值一律按字号解释。
  // 文件本身不改；面板与审计报 `fontSize`，第一次编辑时才落新类型。
  if ((declared === 'font' || declared === undefined) && isNumericPresetValue(raw)) return 'fontSize';
  if (isPresetType(declared)) return declared;
  // 无 metadata 的手写文件：按变量类型回退
  const t = isRecord(def) ? def['type'] : undefined;
  if (t === 'color') return 'color';
  if (t === 'number') return 'radius';
  if (t === 'string') return 'font';
  return null;
}

/** 从内存文档生成面板/回执用的 token 列表；与 readPresetFile 共用，避免写后为回执再读一次 */
function presetItemsOf(doc: PenDocument): PresetItem[] {
  const items: PresetItem[] = [];
  const meta = (doc as Record<string, unknown>)['x-paintress'];
  const metaItems = isRecord(meta) && isRecord(meta['presets']) ? meta['presets']['items'] : undefined;
  for (const [key, def] of Object.entries(doc.variables ?? {})) {
    if (!isRecord(def)) continue;
    const type = presetKindOf(key, doc);
    if (type === null) continue;
    const raw = def['value'];
    if (Array.isArray(raw)) continue; // 主题分派的值不进预设面板（一期不做）
    const declared = isRecord(metaItems) && isRecord(metaItems[key]) ? metaItems[key] : undefined;
    items.push({
      key,
      type,
      name: typeof declared?.['name'] === 'string' && declared['name'] !== '' ? declared['name'] : key,
      value: String(raw),
    });
  }
  items.sort((a, b) => (a.type === b.type ? a.key.localeCompare(b.key) : a.type.localeCompare(b.type)));
  return items;
}

/** 预设文件损坏时的统一描述（带文件名；不带「怎么办」——调用方按场景补） */
export function presetDamaged(path: string, cause: unknown): string {
  const detail = cause instanceof Error ? cause.message : String(cause);
  return `项目预设文件损坏（${path}）：${detail}`;
}

/** 预设文件损坏时的重建指引（预置命令/容错路径共用） */
export const PRESET_REBUILD_HINT = '修复：paintress preset seed <dir> --apply --force（坏文件会先改名为 __preset.ptr.bak-<时间戳>）';

/** 解出被 readPresetFile 包过一层的原始错误消息（避免提示文字套两层） */
function underlyingMessage(cause: unknown): string {
  const inner = cause instanceof Error && cause.cause !== undefined ? cause.cause : cause;
  return inner instanceof Error ? inner.message : String(inner);
}

/** 读预设文件；不存在返回 null。结构错误抛出（带文件名与重建指引） */
export function readPresetFile(path: string): PresetFile | null {
  if (!existsSync(path)) return null;
  let loaded: ReturnType<typeof loadDoc>;
  try {
    loaded = loadDoc(path);
  } catch (cause) {
    throw new Error(`${presetDamaged(path, cause)}\n${PRESET_REBUILD_HINT}`, { cause });
  }
  return { path, doc: loaded.doc, mtimeMs: loaded.mtimeMs, items: presetItemsOf(loaded.doc) };
}

export interface PresetView {
  path: string | null;
  presetDoc: PenDocument | null;
  warnings: string[];
}

/**
 * 设计稿读写路径用的容错预设视图（D11）：预设坏了不再一坏全废——
 * 降级为无预设 + 一条 warning（不静默）；预设/字体/审计命令仍走严格读取直接失败。
 */
export function projectPresetView(from: string): PresetView {
  const path = presetPathFor(from);
  if (path === null || !existsSync(path)) return { path, presetDoc: null, warnings: [] };
  try {
    return { path, presetDoc: readPresetFile(path)?.doc ?? null, warnings: [] };
  } catch (cause) {
    return {
      path,
      presetDoc: null,
      warnings: [`${presetDamaged(path, underlyingMessage(cause))}\n已按无预设处理；可用 paintress preset seed <dir> --apply --force 重建`],
    };
  }
}

/** 项目预设（从任意设计稿/目录出发）；没有项目或没有文件都返回空列表。传 warnings 则容错（D11） */
export function listPresets(from: string, warnings?: string[]): { path: string | null; items: PresetItem[] } {
  const path = presetPathFor(from);
  if (path === null) return { path: null, items: [] };
  if (warnings !== undefined) {
    const view = projectPresetView(from);
    warnings.push(...view.warnings);
    return { path, items: view.presetDoc === null ? [] : presetItemsOf(view.presetDoc) };
  }
  const file = readPresetFile(path);
  return { path, items: file?.items ?? [] };
}

/**
 * 读取归一：老文件里 `font` + 数字值的 token 在**合并副本**里按 number 呈现，
 * 让 `resolveNum` 认得它。文件本身一个字都不改，面板与审计报 `fontSize`，
 * 第一次编辑时才落新类型。
 */
function normalizedPresetVariables(presetDoc: PenDocument | null): PenDocument['variables'] {
  const vars = presetDoc?.variables;
  if (vars === undefined) return undefined;
  const meta = (presetDoc as Record<string, unknown>)['x-paintress'];
  const items = isRecord(meta) && isRecord(meta['presets']) ? meta['presets']['items'] : undefined;
  const out: NonNullable<PenDocument['variables']> = { ...vars };
  for (const [key, def] of Object.entries(vars)) {
    if (!isRecord(def)) continue;
    const declared = isRecord(items) && isRecord(items[key]) ? items[key]['type'] : undefined;
    const raw = def['value'];
    if ((declared === 'font' || declared === undefined) && isNumericPresetValue(raw)) {
      out[key] = { ...def, type: 'number', value: Number(raw) };
    }
  }
  return out;
}

/**
 * 渲染/校验用的副本：预设打底，文档本地同名变量优先。
 * **绝不能拿去保存** —— 否则一次写入就把预设值烤进了设计稿。
 */
export function withProjectPresets(doc: PenDocument, presetDoc: PenDocument | null): PenDocument {
  const vars = normalizedPresetVariables(presetDoc);
  const presetGroups = presetGroupsOf(presetDoc);
  const ownGroups = presetGroupsOf(doc);
  const groups = { ...presetGroups, ...ownGroups };
  const hasVars = vars !== undefined && Object.keys(vars).length > 0;
  const hasGroups = Object.keys(groups).length > 0;
  if (!hasVars && !hasGroups) return doc;

  const merged: PenDocument = { ...doc, ...(hasVars ? { variables: { ...vars, ...(doc.variables ?? {}) } } : {}) };
  if (!hasGroups) return merged;
  // 预设组跟着变量一起进「渲染/校验副本」：节点上的 preset 引用才解析得开
  const meta = (doc as Record<string, unknown>)['x-paintress'];
  const metaObj = isRecord(meta) ? meta : {};
  const presets = isRecord(metaObj['presets']) ? metaObj['presets'] : {};
  return {
    ...merged,
    ['x-paintress']: {
      ...metaObj,
      presets: { ...presets, groups },
    },
  } as PenDocument;
}

/**
 * 渲染 / 校验用：按设计稿所在项目的预设补全变量，返回**副本**（绝不可拿去保存）。
 * 这是「预设只在项目里存一份」的唯一兑付点：渲染、截图、校验、写前检查都走这里。
 */
export function applyProjectPresets(
  doc: PenDocument,
  filePath: string,
): { doc: PenDocument; presetNames: Set<string>; warnings: string[] } {
  const view = projectPresetView(filePath);
  return {
    doc: withProjectPresets(doc, view.presetDoc),
    presetNames: presetVarNames(view.presetDoc),
    warnings: view.warnings,
  };
}

/** 项目预设提供的变量名（校验用；只读名字，不做合并）。传 warnings 则容错（D11） */
export function projectPresetNames(filePath: string, warnings?: string[]): Set<string> {
  if (warnings === undefined) {
    const p = presetPathFor(filePath);
    if (p === null) return new Set();
    return presetVarNames(readPresetFile(p)?.doc ?? null);
  }
  const view = projectPresetView(filePath);
  warnings.push(...view.warnings);
  return presetVarNames(view.presetDoc);
}

/** 预设文件对应的变量名集合（校验时用来区分「未定义」与「来自项目预设」） */
export function presetVarNames(presetDoc: PenDocument | null): Set<string> {
  return new Set(Object.keys(presetDoc?.variables ?? {}));
}

const COLOR_RE = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;

/** 值归一：对外字串 → 落盘值；类型不合法时抛出可读错误 */
export function normalizePresetValue(type: PresetType, value: string): string | number {
  const raw = value.trim();
  if (type === 'color') {
    if (!COLOR_RE.test(raw)) throw new Error(`颜色预设只接受 #RGB / #RRGGBB / #RRGGBBAA，收到：${value}`);
    return raw.toUpperCase();
  }
  if (type === 'font') {
    if (raw === '') throw new Error('字体预设不能为空');
    return raw;
  }
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    let what = '倒角';
    if (type === 'spacing') what = '间距';
    else if (type === 'fontSize') what = '字号';
    throw new Error(`${what}预设只接受非负数，收到：${value}`);
  }
  return n;
}

/** 变量表里的 type：color→color，radius/spacing/fontSize→number，font→string */
function varTypeOf(type: PresetType): 'color' | 'number' | 'string' {
  if (type === 'color') return 'color';
  if (type === 'font') return 'string';
  return 'number';
}

/** x-paintress.presets 的两半：items（token 元数据）与 groups（谱式） */
function presetsMeta(doc: PenDocument): {
  items: Record<string, Record<string, unknown>>;
  groups: Record<string, PresetGroup>;
} {
  const meta = (doc as Record<string, unknown>)['x-paintress'];
  const presets = isRecord(meta) ? meta['presets'] : undefined;
  const items = isRecord(presets) ? presets['items'] : undefined;
  return {
    items: isRecord(items) ? (items as Record<string, Record<string, unknown>>) : {},
    groups: presetGroupsOf(doc),
  };
}

/** 写回 __preset.ptr：items 与 groups 必须一起写，否则改一条 token 会把谱式抹掉 */
function writePresets(
  path: string,
  doc: PenDocument,
  mtimeMs: number | undefined,
  items: Record<string, Record<string, unknown>>,
  groups: Record<string, PresetGroup>,
): PenDocument {
  const meta = (doc as Record<string, unknown>)['x-paintress'];
  const metaObj = isRecord(meta) ? meta : {};
  const next = {
    ...doc,
    ['x-paintress']: { ...metaObj, spec: '1', presets: { version: 1, items, groups } },
  } as PenDocument;
  saveDoc(path, next, { flavor: 'ptr', ...(mtimeMs === undefined ? {} : { expectedMtimeMs: mtimeMs }) });
  return next;
}

function emptyDoc(): PenDocument {
  return {
    version: PEN_DOC_VERSION,
    fileToken: randomUUID(),
    variables: {},
    children: [],
  } as PenDocument;
}

export interface ScaffoldResult {
  /** 本次新建的文件（已存在的不会出现在这里） */
  created: string[];
}

/** 注册项目时确保两个文件存在；已存在则一个字都不动 */
export function ensureProjectScaffold(root: string): ScaffoldResult {
  const created: string[] = [];
  const targets: { file: string; doc: PenDocument }[] = [
    { file: PRESET_FILE, doc: { ...emptyDoc(), ['x-paintress']: { spec: '1', presets: { version: 1, items: {} } } } as PenDocument },
    { file: COMPONENTS_FILE, doc: { ...emptyDoc(), ['x-paintress']: { spec: '1', components: { version: 1 } } } as PenDocument },
  ];
  for (const t of targets) {
    const path = join(root, t.file);
    if (existsSync(path)) continue;
    try {
      saveDoc(path, t.doc, { flavor: 'ptr', createOnly: true });
      created.push(path);
    } catch (cause) {
      // 并发创建（另一个 agent/进程刚建好）不算失败
      if (existsSync(path)) continue;
      throw cause;
    }
  }
  return { created };
}

export interface SetPresetInput {
  key: string;
  type: PresetType;
  value: string;
  name?: string;
}

/** 一次 preset 写操作的结果：`changed` 是这次真正动过的，`items`/`groups` 是全量镜像 */
export interface PresetWriteResult {
  path: string;
  changed: PresetItem[];
  items: PresetItem[];
  groups: Record<string, PresetGroup>;
}

/** key 校验（批量时错误要能指到第几条，`where` 就是 `tokens[2].` 这种前缀） */
function presetKeyOf(raw: string, where: string): string {
  const key = raw.trim();
  if (key === '') throw new Error(`${where}预设 key 不能为空`);
  if (!/^[A-Za-z0-9._-]+$/.test(key)) throw new Error(`${where}预设 key 只允许字母数字与 . _ -，收到：${key}`);
  return key;
}

/** 写操作用的预设文件路径：没有就只在项目根初始化（裸设计稿不许就地建） */
function presetPathForWrite(from: string): string {
  const existing = presetPathFor(from);
  if (existing !== null) return existing;
  const root = findProjectRootStrict(from);
  ensureProjectScaffold(root);
  return join(root, PRESET_FILE);
}

export interface SetPresetsOptions {
  /** MCP 的 tokens 数组即使只有一条，也按 tokens[0] 定位错误；库内单条包装保留旧文案 */
  indexedErrors?: boolean;
}

/**
 * 批量写预设：只读一次、只落盘一次。全部条目先校验归一，任一条不合法就整体不写，
 * 回执的全量列表从刚写入的内存文档生成，不为回执再读一次文件。
 */
export function setPresets(from: string, inputs: readonly SetPresetInput[], opts: SetPresetsOptions = {}): PresetWriteResult {
  if (inputs.length === 0) throw new Error('至少要给一条 token');
  const indexed = opts.indexedErrors ?? inputs.length > 1;
  const prepared = inputs.map((input, i) => {
    const at = indexed ? `tokens[${i}].` : '';
    const key = presetKeyOf(input.key, at);
    if (!isPresetType(input.type)) {
      throw new Error(`${at}type 必须是 color / radius / spacing / fontSize / font，收到：${String(input.type)}`);
    }
    let value: string | number;
    try {
      value = normalizePresetValue(input.type, input.value);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : String(cause);
      throw new Error(indexed ? `${at}value：${message}` : message);
    }
    const name = input.name === undefined || input.name === '' ? undefined : input.name;
    return { key, type: input.type, value, ...(name === undefined ? {} : { name }) };
  });

  const path = presetPathForWrite(from);
  // 闭包里每次都重读：重试时改的是最新那份，不会把别人刚写的覆盖掉
  return retryOnFileChange(() => {
    const file = readPresetFile(path);
    const doc: PenDocument = file?.doc ?? emptyDoc();
    const variables: Record<string, unknown> = { ...(doc.variables ?? {}) };
    const { items, groups } = presetsMeta(doc);
    const metaItems = { ...items };
    for (const t of prepared) {
      variables[t.key] = { type: varTypeOf(t.type), value: t.value };
      metaItems[t.key] = { type: t.type, ...(t.name === undefined ? {} : { name: t.name }) };
    }
    const next = { ...doc, variables } as PenDocument;
    const written = writePresets(path, next, file?.mtimeMs, metaItems, groups);
    const allItems = presetItemsOf(written);
    const byKey = new Map(allItems.map((item) => [item.key, item]));
    return {
      path,
      changed: prepared.map(
        (t) => byKey.get(t.key) ?? { key: t.key, type: t.type, name: t.name ?? t.key, value: String(t.value) },
      ),
      items: allItems,
      groups,
    };
  });
}

/** 写一条预设（新建或改值）；返回最新列表。from 可以是设计稿、预设文件或目录 */
export function setPreset(from: string, input: SetPresetInput): PresetItem[] {
  return setPresets(from, [input]).items;
}

/** 批量删预设（不存在的 key 不算改动） */
export function removePresets(from: string, keys: readonly string[]): PresetWriteResult {
  const path = presetPathFor(from);
  const wanted = [...new Set(keys.map((key) => key.trim()).filter((key) => key !== ''))];
  if (path === null || wanted.length === 0) {
    return { path: path ?? '', changed: [], items: listPresets(from).items, groups: listPresetGroups(from).groups };
  }
  return retryOnFileChange(() => {
    const file = readPresetFile(path);
    if (file === null) return { path, changed: [], items: [], groups: {} };
    const variables = { ...(file.doc.variables ?? {}) };
    const { items, groups } = presetsMeta(file.doc);
    const metaItems = { ...items };
    const changed: PresetItem[] = [];
    for (const key of wanted) {
      const hit = file.items.find((item) => item.key === key);
      if (hit === undefined) continue;
      changed.push(hit);
      delete variables[key];
      delete metaItems[key];
    }
    if (changed.length === 0) return { path, changed, items: file.items, groups };
    const next = { ...file.doc, variables } as PenDocument;
    const written = writePresets(path, next, file.mtimeMs, metaItems, groups);
    const allItems = presetItemsOf(written);
    return { path, changed, items: allItems, groups };
  });
}

/** 删一条预设；返回最新列表（不存在时什么都不做） */
export function removePreset(from: string, key: string): PresetItem[] {
  return removePresets(from, [key]).items;
}

export interface PresetGroupsResult {
  path: string | null;
  groups: Record<string, PresetGroup>;
}

/** 预设组列表（谱式）；没有项目文件就返回空。传 warnings 则容错（D11） */
export function listPresetGroups(from: string, warnings?: string[]): PresetGroupsResult {
  const path = presetPathFor(from);
  if (path === null) return { path: null, groups: {} };
  if (warnings !== undefined) {
    const view = projectPresetView(from);
    warnings.push(...view.warnings);
    return { path, groups: presetGroupsOf(view.presetDoc) };
  }
  return { path, groups: presetGroupsOf(readPresetFile(path)?.doc ?? null) };
}

export interface SetPresetGroupInput {
  name: string;
  /** 适用的节点类型 */
  target: string;
  /** 属性 → `$token` 引用 */
  props: Record<string, string>;
}

/** 新建 / 覆盖一个预设组；返回最新列表。from 可以是设计稿、预设文件或目录 */
export function setPresetGroup(from: string, input: SetPresetGroupInput): PresetGroupsResult {
  const name = input.name.trim();
  if (name === '') throw new Error('预设组名字不能为空');
  if (!/^[A-Za-z0-9._-]+$/.test(name)) throw new Error(`预设组名字只允许字母数字与 . _ -，收到：${name}`);
  const target = input.target.trim();
  if (target === '') throw new Error('预设组必须指定 target（节点类型，如 frame / text）');
  const props: Record<string, string> = {};
  for (const [key, value] of Object.entries(input.props)) {
    if (typeof value !== 'string' || value.trim() === '') continue;
    props[key] = value.trim();
  }
  if (Object.keys(props).length === 0) throw new Error('预设组至少要有一个属性');

  const path = presetPathForWrite(from);
  return retryOnFileChange(() => {
    const file = readPresetFile(path);
    const doc: PenDocument = file?.doc ?? emptyDoc();
    const { items, groups } = presetsMeta(doc);
    const nextGroups: Record<string, PresetGroup> = { ...groups, [name]: { target, props } };
    writePresets(path, doc, file?.mtimeMs, items, nextGroups);
    return { path, groups: nextGroups };
  });
}

/** 删一个预设组（不存在时什么都不做） */
export function removePresetGroup(from: string, name: string): PresetGroupsResult {
  const path = presetPathFor(from);
  if (path === null) return { path: null, groups: {} };
  return retryOnFileChange(() => {
    const file = readPresetFile(path);
    if (file === null) return { path, groups: {} };
    const { items, groups } = presetsMeta(file.doc);
    if (!(name in groups)) return { path, groups };
    const nextGroups = { ...groups };
    delete nextGroups[name];
    writePresets(path, file.doc, file.mtimeMs, items, nextGroups);
    return { path, groups: nextGroups };
  });
}

/** 全树按 id 找节点（组件库、复制插入、画廊都用这一处） */
export function findNodeIn(nodes: unknown[], id: string): Record<string, unknown> | null {
  for (const n of nodes) {
    if (!n || typeof n !== 'object') continue;
    const rec = n as Record<string, unknown>;
    if (rec['id'] === id) return rec;
    const kids = rec['children'];
    if (Array.isArray(kids)) {
      const hit = findNodeIn(kids, id);
      if (hit !== null) return hit;
    }
  }
  return null;
}

export interface ComponentEntry {
  id: string;
  name: string;
  type: string;
  /** 节点的显式宽高（布局行为字/缺省时不算出来，交给渲染包围盒） */
  width?: number;
  height?: number;
}

/** 组件库里的所有 reusable 节点（全树扫描） */
export function listComponents(componentsPath: string): ComponentEntry[] {
  const file = readPresetFile(componentsPath); // 复用「读文档」这一层，items 忽略
  const doc = file?.doc ?? loadDoc(componentsPath).doc;
  const out: ComponentEntry[] = [];
  const walk = (nodes: unknown[]): void => {
    for (const n of nodes) {
      if (!isRecord(n)) continue;
      if (n['reusable'] === true && typeof n['id'] === 'string') {
        out.push({
          id: n['id'],
          name: typeof n['name'] === 'string' && n['name'] !== '' ? n['name'] : n['id'],
          type: typeof n['type'] === 'string' ? n['type'] : '?',
          ...(typeof n['width'] === 'number' ? { width: n['width'] } : {}),
          ...(typeof n['height'] === 'number' ? { height: n['height'] } : {}),
        });
      }
      const kids = n['children'];
      if (Array.isArray(kids)) walk(kids);
    }
  };
  walk(doc.children ?? []);
  return out;
}

/** 读组件库文件（含 mtime，供乐观并发写入用） */
export function readComponentsFile(path: string): { doc: PenDocument; mtimeMs: number } | null {
  if (!existsSync(path)) return null;
  const loaded = loadDoc(path);
  return { doc: loaded.doc, mtimeMs: loaded.mtimeMs };
}

/** 备注：`readFileSync` 保留给调用方做小文件快读（笔记接口用） */
export function readTextIfExists(path: string, maxBytes = 512 * 1024): string | null {
  if (!existsSync(path)) return null;
  const st = statSync(path);
  if (!st.isFile()) return null;
  if (st.size > maxBytes) throw new Error(`文件过大（${st.size} 字节，上限 ${maxBytes}）：${path}`);
  return readFileSync(path, 'utf8');
}

// ---------------------------------------------------------------- 字体注册表

export interface FontRegistryFile {
  path: string | null;
  registry: FontRegistry;
}

/** 项目字体注册表（`x-paintress.fonts`）；没有预设文件就是空表。传 warnings 则容错（D11） */
export function projectFontRegistry(from: string, warnings?: string[]): FontRegistryFile {
  const path = presetPathFor(from);
  if (path === null) return { path: null, registry: { families: {} } };
  if (warnings !== undefined) {
    const view = projectPresetView(from);
    warnings.push(...view.warnings);
    return { path, registry: fontRegistryOf(view.presetDoc) };
  }
  return { path, registry: fontRegistryOf(readPresetFile(path)?.doc ?? null) };
}

/** 定位/初始化预设文件（写字体与 seed 共用） */
function presetFileForWrite(from: string): { path: string; file: PresetFile | null } {
  let path = presetPathFor(from);
  if (path === null) {
    const root = findProjectRootStrict(from);
    ensureProjectScaffold(root);
    path = join(root, PRESET_FILE);
  }
  return { path, file: readPresetFile(path) };
}

function writeFontRegistry(path: string, doc: PenDocument, mtimeMs: number | undefined, registry: FontRegistry): void {
  const meta = (doc as Record<string, unknown>)['x-paintress'];
  const metaObj = isRecord(meta) ? meta : {};
  saveDoc(path, { ...doc, ['x-paintress']: { ...metaObj, spec: '1', fonts: registry } } as PenDocument, {
    flavor: 'ptr',
    ...(mtimeMs === undefined ? {} : { expectedMtimeMs: mtimeMs }),
  });
}

export interface FontEntryInput {
  family: string;
  source: { kind: string; target?: string };
  preview?: string;
  metrics?: FontEntry['metrics'];
  note?: string;
}

/** 写一条字体登记；`system`/`bundle` 必须给 preview，`css`/`file` 的路径必须在项目内且存在 */
export function setFontEntry(from: string, input: FontEntryInput): FontRegistry {
  const family = input.family.trim();
  if (family === '') throw new Error('字体 family 不能为空');
  if (family.startsWith('$')) throw new Error('family 写真实字体名，不要写 $token');
  if (!isFontSourceKind(input.source.kind)) throw new Error('source.kind 必须是 web / css / file / system / bundle');
  const kind = input.source.kind;
  const target = input.source.target?.trim();
  if (kind !== 'system' && kind !== 'bundle' && (target === undefined || target === '')) {
    throw new Error(`${kind} 来源必须给 target（web 写 CSS URL，css/file 写项目内相对路径）`);
  }
  if (kind === 'web' && !/^https?:\/\//i.test(target ?? '')) throw new Error('web 来源的 target 必须是 http(s) URL');
  if (kind === 'css' || kind === 'file') {
    const root = findProjectRoot(from) ?? projectDirOf(from);
    const abs = resolve(root, target as string);
    const rel = relative(root, abs);
    if (rel.startsWith('..') || rel.includes(`..${sep}`)) throw new Error(`字体路径越出项目：${target}`);
    if (!existsSync(abs)) throw new Error(`字体文件不存在：${target}（相对项目根 ${root}）`);
  }
  const preview = input.preview?.trim();
  if ((kind === 'system' || kind === 'bundle') && (preview === undefined || preview === '')) {
    throw new Error(`${kind} 来源必须给 preview（设计期替代字体）`);
  }
  const path = presetPathForWrite(from);
  const entry: FontEntry = {
    source: { kind, ...(target === undefined || target === '' ? {} : { target }) },
    ...(preview === undefined || preview === '' ? {} : { preview }),
    ...(input.metrics === undefined ? {} : { metrics: input.metrics }),
    ...(input.note === undefined || input.note === '' ? {} : { note: input.note }),
  };
  return retryOnFileChange(() => {
    const file = readPresetFile(path);
    const registry = fontRegistryOf(file?.doc ?? null);
    const next: FontRegistry = { ...registry, families: { ...registry.families, [family]: entry } };
    writeFontRegistry(path, file?.doc ?? emptyDoc(), file?.mtimeMs, next);
    return next;
  });
}

/** 删一条字体登记（不动设计稿；引用它的节点会在 validate 出 warning） */
export function removeFontEntry(from: string, family: string): FontRegistry {
  const path = presetPathFor(from);
  if (path === null) return { families: {} };
  return retryOnFileChange(() => {
    const file = readPresetFile(path);
    if (file === null) return { families: {} };
    const registry = fontRegistryOf(file.doc);
    if (registry.families[family] === undefined) return registry;
    const families = { ...registry.families };
    delete families[family];
    const next: FontRegistry = { ...registry, families };
    writeFontRegistry(path, file.doc, file.mtimeMs, next);
    return next;
  });
}

/** 设项目默认字体（font token key 或 family） */
export function setDefaultFont(from: string, value: string): FontRegistry {
  const v = value.trim();
  if (v === '') throw new Error('默认字体不能为空');
  const path = presetPathForWrite(from);
  return retryOnFileChange(() => {
    const file = readPresetFile(path);
    const registry = fontRegistryOf(file?.doc ?? null);
    const next: FontRegistry = { ...registry, default: v };
    writeFontRegistry(path, file?.doc ?? emptyDoc(), file?.mtimeMs, next);
    return next;
  });
}

// ---------------------------------------------------------------- 预设种子

export interface SeedPlan {
  applied: boolean;
  created: { tokens: string[]; groups: string[]; fonts: string[]; defaultFont: boolean };
  skipped: { tokens: string[]; groups: string[]; fonts: string[]; defaultFont: boolean };
  /** `--force` 重建时，坏掉的旧预设被改名到的位置 */
  replaced?: string;
}

const SEED_TOKENS: { key: string; type: PresetType; value: string }[] = [
  { key: 'color-text', type: 'color', value: '#111827' },
  { key: 'color-text-muted', type: 'color', value: '#6B7280' },
  { key: 'color-surface', type: 'color', value: '#FFFFFF' },
  { key: 'color-surface-muted', type: 'color', value: '#F3F4F6' },
  { key: 'color-border', type: 'color', value: '#E5E7EB' },
  { key: 'color-brand', type: 'color', value: '#2563EB' },
  { key: 'color-danger', type: 'color', value: '#DC2626' },
  { key: 'color-success', type: 'color', value: '#059669' },
  { key: 'radius-4', type: 'radius', value: '4' },
  { key: 'radius-8', type: 'radius', value: '8' },
  { key: 'radius-12', type: 'radius', value: '12' },
  { key: 'radius-full', type: 'radius', value: '999' },
  { key: 'spacing-4', type: 'spacing', value: '4' },
  { key: 'spacing-8', type: 'spacing', value: '8' },
  { key: 'spacing-12', type: 'spacing', value: '12' },
  { key: 'spacing-16', type: 'spacing', value: '16' },
  { key: 'spacing-24', type: 'spacing', value: '24' },
  { key: 'spacing-32', type: 'spacing', value: '32' },
  { key: 'spacing-48', type: 'spacing', value: '48' },
  { key: 'fontSize-12', type: 'fontSize', value: '12' },
  { key: 'fontSize-14', type: 'fontSize', value: '14' },
  { key: 'fontSize-16', type: 'fontSize', value: '16' },
  { key: 'fontSize-20', type: 'fontSize', value: '20' },
  { key: 'fontSize-24', type: 'fontSize', value: '24' },
  { key: 'fontSize-32', type: 'fontSize', value: '32' },
  { key: 'font-sans', type: 'font', value: 'Inter Variable, Noto Sans SC Variable' },
  { key: 'font-mono', type: 'font', value: 'ui-monospace, SFMono-Regular, monospace' },
];

const SEED_GROUPS: { name: string; target: string; props: Record<string, string> }[] = [
  { name: 'text.body', target: 'text', props: { fontSize: '$fontSize-16', fill: '$color-text' } },
  { name: 'text.muted', target: 'text', props: { fontSize: '$fontSize-14', fill: '$color-text-muted' } },
  { name: 'text.title', target: 'text', props: { fontSize: '$fontSize-24', fill: '$color-text' } },
  { name: 'button', target: 'frame', props: { fill: '$color-brand', cornerRadius: '$radius-8' } },
  { name: 'card', target: 'frame', props: { fill: '$color-surface', cornerRadius: '$radius-12', stroke: '$color-border' } },
  { name: 'input', target: 'frame', props: { fill: '$color-surface', cornerRadius: '$radius-8', stroke: '$color-border' } },
];

const SEED_FONTS: Record<string, FontEntry> = {
  'Inter Variable': {
    source: { kind: 'web', target: 'https://cdn.jsdelivr.net/npm/@fontsource-variable/inter@5.3.0/wght.css' },
    preview: 'system-ui',
  },
  'Noto Sans SC Variable': {
    source: { kind: 'web', target: 'https://cdn.jsdelivr.net/npm/@fontsource-variable/noto-sans-sc@5.3.1/wght.css' },
    preview: 'system-ui',
  },
};

const SEED_DEFAULT_FONT = 'font-sans';

/**
 * 预设种子：一次给出颜色 / 倒角 / 间距 / 字号 / 字体 + 六个常用 preset 组。
 * **只补缺失、永不覆盖**；默认 dry-run（`apply: true` 才落盘），只写一次文件。
 */
export function seedDesignSystem(from: string, opts: { apply?: boolean; force?: boolean } = {}): SeedPlan {
  const apply = opts.apply === true;
  const force = opts.force === true;
  // apply 也必须整段重读重算：另一个进程刚补过 token 时，created/skipped 不能沿用旧计划
  return apply
    ? retryOnFileChange(() => seedDesignSystemOnce(from, true, force))
    : seedDesignSystemOnce(from, false, force);
}

/** 坏预设改名备份：__preset.ptr → __preset.ptr.bak-yyyyMMddHHmmss */
function quarantinePreset(path: string): string {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '');
  const bad = `${path}.bak-${stamp}`;
  renameSync(path, bad);
  return bad;
}

function seedDesignSystemOnce(from: string, apply: boolean, force: boolean): SeedPlan {
  const found = presetPathFor(from);
  const path = found ?? (apply ? presetFileForWrite(from).path : null);
  let file: PresetFile | null = null;
  let replaced: string | undefined;
  if (path !== null) {
    try {
      file = readPresetFile(path);
    } catch (cause) {
      if (!apply || !force) {
        const tail = apply ? '（要重建坏文件请加 --force）' : '（dry-run 需要加 --apply --force 才会重建）';
        throw new Error(`${presetDamaged(path, underlyingMessage(cause))}\n${PRESET_REBUILD_HINT}${tail}`, { cause });
      }
      replaced = quarantinePreset(path);
      file = null;
    }
  }
  const doc = file?.doc ?? emptyDoc();
  const items = file?.items ?? [];
  const groups = presetGroupsOf(doc);
  const registry = fontRegistryOf(doc);

  const existingTokens = new Set(items.map((item) => item.key));
  const existingGroups = new Set(Object.keys(groups));
  const existingFonts = new Set(Object.keys(registry.families));

  const created = { tokens: [] as string[], groups: [] as string[], fonts: [] as string[], defaultFont: false };
  const skipped = { tokens: [] as string[], groups: [] as string[], fonts: [] as string[], defaultFont: false };
  for (const token of SEED_TOKENS) (existingTokens.has(token.key) ? skipped.tokens : created.tokens).push(token.key);
  for (const group of SEED_GROUPS) (existingGroups.has(group.name) ? skipped.groups : created.groups).push(group.name);
  for (const family of Object.keys(SEED_FONTS)) (existingFonts.has(family) ? skipped.fonts : created.fonts).push(family);
  if (registry.default === undefined) created.defaultFont = true;
  else skipped.defaultFont = true;

  if (!apply || path === null) return { applied: false, created, skipped, ...(replaced !== undefined ? { replaced } : {}) };

  const variables = { ...(doc.variables ?? {}) };
  const metaItems = { ...presetsMeta(doc).items };
  for (const token of SEED_TOKENS) {
    if (!created.tokens.includes(token.key)) continue;
    variables[token.key] = { type: varTypeOf(token.type), value: normalizePresetValue(token.type, token.value) };
    metaItems[token.key] = { type: token.type };
  }
  const nextGroups = { ...groups };
  for (const group of SEED_GROUPS) {
    if (created.groups.includes(group.name)) nextGroups[group.name] = { target: group.target, props: group.props };
  }
  const families = { ...registry.families };
  for (const [family, entry] of Object.entries(SEED_FONTS)) {
    if (created.fonts.includes(family)) families[family] = entry;
  }
  const nextRegistry: FontRegistry = {
    ...registry,
    families,
    ...(created.defaultFont ? { default: SEED_DEFAULT_FONT } : {}),
  };
  const meta = (doc as Record<string, unknown>)['x-paintress'];
  const metaObj = isRecord(meta) ? meta : {};
  saveDoc(
    path,
    {
      ...doc,
      variables,
      ['x-paintress']: {
        ...metaObj,
        spec: '1',
        presets: { version: 1, items: metaItems, groups: nextGroups },
        fonts: nextRegistry,
      },
    } as PenDocument,
    { flavor: 'ptr', ...(file?.mtimeMs === undefined ? {} : { expectedMtimeMs: file.mtimeMs }) },
  );
  return { applied: true, created, skipped, ...(replaced !== undefined ? { replaced } : {}) };
}
