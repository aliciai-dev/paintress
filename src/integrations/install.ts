/**
 * 配置写入：解析 → 合并 → 备份 → 原子落盘。
 * 只动 `rootKey` 下名为 `paintress` 的那一条，其余内容与顺序保持不变（JSON 重新序列化）。
 */
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { buildEntry, resolveRootPath, tomlSnippet, type ClientSpec, type LaunchCommand, type OpenCodeLayout } from './clients.js';

export interface MergeOptions {
  /** OpenCode 布局：auto 按已有文件判断，legacy/v2 强制指定 */
  opencodeLayout?: OpenCodeLayout;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 按路径取出 server 表（不存在或类型不对时返回空对象） */
function readTable(root: Record<string, unknown>, path: string[]): Record<string, unknown> {
  let cursor: unknown = root;
  for (const key of path) {
    if (!isRecord(cursor)) return {};
    cursor = cursor[key];
  }
  return isRecord(cursor) ? { ...cursor } : {};
}

/** 按路径写回 server 表，沿途缺失的层级补建，其余键原样保留 */
function writeTable(root: Record<string, unknown>, path: string[], table: Record<string, unknown>): void {
  let cursor: Record<string, unknown> = root;
  path.forEach((key, index) => {
    if (index === path.length - 1) {
      cursor[key] = table;
      return;
    }
    const next: Record<string, unknown> = isRecord(cursor[key]) ? { ...(cursor[key] as Record<string, unknown>) } : {};
    cursor[key] = next;
    cursor = next;
  });
}

export type PlanStatus = 'create' | 'update' | 'noop' | 'invalid';

export interface InstallPlan {
  spec: ClientSpec;
  path: string;
  status: PlanStatus;
  /** 目标文件内容（invalid 时为 null） */
  next: string | null;
  /** 人类可读的说明 */
  detail: string;
}

/**
 * 在 Codex TOML 里是否已经存在 paintress 声明。
 * 除了 `[mcp_servers.paintress]` 表头，还认：
 * - 根段或 `[mcp_servers]` 段内的行内表 `paintress = {...}` / `mcp_servers.paintress = {...}`
 * - 根段整表行内写法 `mcp_servers = { ... }`（不自动改写，避免破坏内联结构）
 */
export function hasTomlPaintressEntry(text: string): boolean {
  const keyName = '(?:paintress|"paintress"|\'paintress\')';
  const headerRe = new RegExp(`^\\s*\\[\\s*mcp_servers\\s*\\.\\s*${keyName}\\s*\\]\\s*(?:#.*)?$`, 'm');
  if (headerRe.test(text)) return true;

  let section = '';
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.replace(/(^|\s)#.*$/, '').trim();
    if (line === '') continue;
    const sec = /^\[([^\]]+)\]$/.exec(line);
    if (sec) {
      section = sec[1]!.replace(/\s+/g, '');
      continue;
    }
    // 根级 `mcp_servers = {...}` 只有在内联表里确实含 paintress 才算「已存在」；
    // 空表或只有其他 server 时，另行追加 `[mcp_servers.paintress]` 会与内联表冲突（见下面的 invalid 分支）。
    if (/^mcp_servers\s*=\s*\{/.test(line) && section === '') {
      return new RegExp(`(?:^|[,{]\\s*)${keyName}\\s*=`).test(line);
    }
    const dotted = new RegExp(`^mcp_servers\\s*\\.\\s*${keyName}\\s*=`).test(line);
    if (dotted && section === '') return true;
    const local = new RegExp(`^${keyName}\\s*=`).test(line);
    if (local && section === 'mcp_servers') return true;
  }
  return false;
}

/** 纯函数：把 paintress 条目并入现有配置文本 */
export function planJsonMerge(
  spec: ClientSpec,
  path: string,
  existing: string | null,
  launch: LaunchCommand,
  options: MergeOptions = {},
): InstallPlan {
  const base: InstallPlan = { spec, path, status: 'noop', next: null, detail: '' };

  if (spec.format === 'toml') {
    const snippet = tomlSnippet(launch);
    if (existing === null) return { ...base, status: 'create', next: snippet, detail: '将创建配置文件并写入条目' };
    // 已存在任何形式（含行内表/点写法/内联 mcp_servers）时不追加重复表，避免生成非法 TOML。
    if (hasTomlPaintressEntry(existing)) {
      return { ...base, status: 'noop', detail: '条目已存在（TOML 不自动改写）' };
    }
    // 根级内联 mcp_servers 不允许在外部追加 `[mcp_servers.paintress]`（TOML 禁止给内联表补键）。
    // 不能自动改写成普通表（会丢注释/其他键），所以明确失败并给手工合并片段，而不是静默 noop。
    if (/^\s*mcp_servers\s*=\s*\{/m.test(existing)) {
      return { ...base, status: 'invalid', detail: 'mcp_servers 已是内联表，不能安全地在外部追加 paintress 表；请手工合并下方的片段' };
    }
    const next = `${existing.replace(/\s*$/, '')}\n\n${snippet}`;
    return { ...base, status: 'update', next, detail: '将追加条目（TOML 只追加，不改写既有内容）' };
  }

  let root: Record<string, unknown> = {};
  if (existing !== null && existing.trim() !== '') {
    try {
      const parsed: unknown = JSON.parse(existing);
      if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        return { ...base, status: 'invalid', detail: '配置文件不是 JSON 对象，未改动' };
      }
      root = parsed as Record<string, unknown>;
    } catch {
      return { ...base, status: 'invalid', detail: '配置文件不是合法 JSON，未改动' };
    }
  }

  const rootPath = resolveRootPath(spec, root, options.opencodeLayout ?? 'auto');
  const layout = spec.id === 'opencode' && rootPath.length === 1 ? 'legacy' : 'v2';
  const table = readTable(root, rootPath);
  const entry = buildEntry(spec, launch, layout);
  const current = table['paintress'];
  // 保留用户手工加在该条目上的字段（env / disabled 等），只覆盖我们托管的 command/args/type
  const merged = isRecord(current) ? { ...current, ...entry } : entry;
  if (isRecord(current) && JSON.stringify(current) === JSON.stringify(merged)) {
    return { ...base, status: 'noop', next: JSON.stringify(root, null, 2) + '\n', detail: '条目已是最新' };
  }
  const existed = current !== undefined;
  table['paintress'] = merged;
  writeTable(root, rootPath, table);
  return {
    ...base,
    status: existed ? 'update' : existing === null ? 'create' : 'update',
    next: JSON.stringify(root, null, 2) + '\n',
    detail: existed ? '将更新已有条目' : '将新增条目',
  };
}

/** 写入（可 dryRun）：先备份再原子替换 */
export function applyPlan(path: string, content: string, dryRun: boolean): { backup: string | null } {
  if (dryRun) return { backup: null };
  mkdirSync(dirname(path), { recursive: true });
  let backup: string | null = null;
  if (existsSync(path)) {
    backup = `${path}.bak-${new Date().toISOString().replace(/[:.]/g, '-')}`;
    copyFileSync(path, backup);
  }
  const tmp = join(dirname(path), `.paintress-tmp-${process.pid}`);
  writeFileSync(tmp, content, 'utf8');
  // rename 会替换 inode；不保留 mode 会把 0600 的含凭据配置放宽成 0644。
  if (existsSync(path)) chmodSync(tmp, statSync(path).mode & 0o777);
  renameSync(tmp, path);
  return { backup };
}

/** 读取（不存在返回 null） */
export function readConfig(path: string): string | null {
  return existsSync(path) ? readFileSync(path, 'utf8') : null;
}
