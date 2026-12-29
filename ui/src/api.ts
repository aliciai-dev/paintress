/** 与 daemon 的 JSON API 契约（服务端见 src/web/daemon.ts） */

import type { DesignsEvent, DesignFileMeta, FileChange, Mark, MarkInput } from '../../src/shared/api-types.js';

export type { DesignsEvent, DesignFileMeta, FileChange, Mark, MarkInput };

export interface ProjectInfo {
  name: string;
  /** 人看的展示名；旧 daemon 无此字段，前端回退到 name */
  label?: string;
  root: string;
  depth: number;
  fileCount: number;
  agentConns: number;
  browserConns: number;
  lastAccess: number;
}

export interface DaemonInfo {
  pid?: number;
  version?: string;
  /** npm 上的最新版本号（daemon 后台探测；离线/未开启时为 null） */
  latest?: string | null;
  /** agent attach + 设计稿 SSE + 项目列表 SSE 的长连接总数 */
  connections?: number;
}

export interface ProjectsResponse extends DaemonInfo {
  ok: boolean;
  projects: ProjectInfo[];
  uptimeMs?: number;
}

export interface DaemonInfoResponse extends DaemonInfo {
  ok: boolean;
}

export interface FilesResponse {
  ok: boolean;
  project: string;
  files: string[];
  depth: number;
  /** 每份稿的 stat（旧 daemon 无此字段：前端不画「最近编辑」标识，与 label 缺省回退同一条降级路线） */
  meta?: Record<string, DesignFileMeta>;
}

/** 单节点（属性面板）：磁盘上的原始节点 + 变量表（项目预设打底、本地优先） */
export interface NodeResponse {
  ok: boolean;
  /** 节点自身字段，不含 children（避免选中画板时把整份稿传一遍） */
  node: Record<string, unknown>;
  /** 直接子节点数 */
  childrenCount: number;
  vars: Record<string, string>;
}

export interface MarksResponse {
  ok: boolean;
  marks: Mark[];
}

async function getJson<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { accept: 'application/json' } });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`HTTP ${res.status}${text ? `: ${text.slice(0, 200)}` : ''}`);
  }
  return (await res.json()) as T;
}

export function fetchProjects(): Promise<ProjectsResponse> {
  return getJson<ProjectsResponse>('/api/projects');
}

/** 轻量轮询：只取版本与连接数，不触发项目目录扫描 */
export function fetchDaemonInfo(): Promise<DaemonInfoResponse> {
  return getJson<DaemonInfoResponse>('/api/version');
}

/** 只读：取一个节点的原始字段（属性面板用） */
export function fetchNode(project: string, path: string, id: string): Promise<NodeResponse> {
  return getJson<NodeResponse>(
    `/api/node?project=${encodeURIComponent(project)}&path=${encodeURIComponent(path)}&id=${encodeURIComponent(id)}`,
  );
}

export function fetchFiles(project: string): Promise<FilesResponse> {
  return getJson<FilesResponse>(`/api/projects/${encodeURIComponent(project)}/files`);
}

/** iframe 地址：daemon 返回带 data-node-id 的渲染 HTML；embed=1 时不自刷新（由父页面管 SSE） */
export function renderUrl(project: string, file: string): string {
  return `/render/${encodeURIComponent(project)}/${file.split('/').map(encodeURIComponent).join('/')}?embed=1`;
}

/** 单帧导出地址：画板 → PNG（scale 只认 0.5 / 1 / 2） */
export function exportUrl(project: string, file: string, board: string, scale: number): string {
  const qs = new URLSearchParams({ project, path: file, board, scale: String(scale) });
  return `/api/export?${qs.toString()}`;
}

/**
 * 取导出 PNG（先 fetch 再触发下载）：服务端返回 4xx/5xx 时抛错给横幅，
 * 不让顶层页面导航到 JSON 错误页（也不新增浏览历史）。
 */
export async function fetchExportPng(
  project: string,
  file: string,
  board: string,
  scale: number,
): Promise<{ blob: Blob; filename: string }> {
  const res = await fetch(exportUrl(project, file, board, scale));
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    let message = text.slice(0, 200);
    try {
      const parsed = JSON.parse(text) as { error?: string };
      if (typeof parsed.error === 'string' && parsed.error !== '') message = parsed.error;
    } catch {
      /* 非 JSON 错误体：用截断原文 */
    }
    throw new Error(message || `HTTP ${res.status}`);
  }
  const cd = res.headers.get('content-disposition') ?? '';
  const utf8Name = /filename\*=UTF-8''([^;]+)/i.exec(cd)?.[1];
  const plainName = /filename="?([^";]+)"?/i.exec(cd)?.[1];
  let filename = plainName ?? 'paintress-export.png';
  if (utf8Name !== undefined) {
    try {
      filename = decodeURIComponent(utf8Name);
    } catch {
      /* 编码异常就用 ascii 回落名 */
    }
  }
  return { blob: await res.blob(), filename };
}

/** SSE 地址：文件变更推送 */
export function eventsUrl(project: string, file: string): string {
  return `/events?project=${encodeURIComponent(project)}&path=${encodeURIComponent(file)}`;
}

/** SSE 地址：注册表通道（不传项目）——项目增删、目录里新增设计稿时推 projects 事件 */
export function registryEventsUrl(): string {
  return '/events';
}

export function fetchMarks(project: string): Promise<MarksResponse> {
  return getJson<MarksResponse>(`/api/marks?project=${encodeURIComponent(project)}`);
}

/** 破坏性写接口：daemon 要求自定义头 `x-paintress: 1`（跨站请求会触发预检，daemon 不应答预检） */
const WRITE_HEADERS = { 'x-paintress': '1' };

export async function addMark(input: MarkInput): Promise<Mark> {
  const res = await fetch('/api/marks', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...WRITE_HEADERS },
    body: JSON.stringify(input),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = (await res.json()) as { ok: boolean; mark: Mark; error?: string };
  if (!body.ok) throw new Error(body.error ?? '添加标记失败');
  return body.mark;
}

export async function clearMarks(project: string): Promise<number> {
  const res = await fetch(`/api/marks?project=${encodeURIComponent(project)}`, {
    method: 'DELETE',
    headers: WRITE_HEADERS,
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const body = (await res.json()) as { ok: boolean; cleared: number };
  return body.cleared;
}

/** 父页面字体探针的结果回写（daemon 供 paintress_font list 读取） */
export async function postFontReport(
  project: string,
  file: string,
  checked: string[],
  missing: string[],
): Promise<void> {
  const q = new URLSearchParams({ project, path: file });
  await fetch(`/api/fonts?${q.toString()}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...WRITE_HEADERS },
    body: JSON.stringify({ project, path: file, checked, missing }),
  });
}

export async function unwatchProject(name: string): Promise<boolean> {
  const res = await fetch(`/api/projects/${encodeURIComponent(name)}`, { method: 'DELETE', headers: WRITE_HEADERS });
  const body = (await res.json()) as { ok: boolean; unwatched?: boolean; error?: string };
  if (!res.ok || !body.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body.unwatched === true;
}

/** 关掉 daemon；返回 daemon 报告的连接数（用于二次确认文案） */
export async function shutdownDaemon(): Promise<number> {
  const res = await fetch('/api/shutdown', { method: 'POST', headers: WRITE_HEADERS });
  const body = (await res.json()) as { ok: boolean; connections?: number; error?: string };
  if (!res.ok || !body.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body.connections ?? 0;
}

export interface ChangesResponse {
  ok: boolean;
  ids: string[];
  at: number;
}

/** 最近一次写操作影响到的节点 id（用于变更高亮） */
export function fetchChanges(project: string, file: string): Promise<ChangesResponse> {
  return getJson<ChangesResponse>(
    `/api/changes?project=${encodeURIComponent(project)}&path=${encodeURIComponent(file)}`,
  );
}

export interface ProjectChangesResponse {
  ok: boolean;
  changes: FileChange[];
}

/**
 * 项目内所有未过期的写入记录：侧栏一次问全，不逐文件请求。
 * 这些记录同时决定画布金边与列表金点（同一个 TTL）。
 */
export function fetchProjectChanges(project: string): Promise<ProjectChangesResponse> {
  return getJson<ProjectChangesResponse>(`/api/changes?project=${encodeURIComponent(project)}`);
}

// ---------- 项目预设 / 组件库 / 笔记（规格见 specs/project-presets.md、specs/components.md）----------

export interface PresetItem {
  /** 变量名，设计稿里写 `$key` */
  key: string;
  type: 'color' | 'radius' | 'spacing' | 'fontSize' | 'font';
  name: string;
  value: string;
}

/** 预设组（谱式）：按节点类型生效的一组 $token 属性 */
export interface PresetGroup {
  target: string;
  props: Record<string, string>;
}

export interface PresetsResponse {
  ok: boolean;
  path: string | null;
  items: PresetItem[];
  groups?: Record<string, PresetGroup>;
}

export interface NotesResponse {
  ok: boolean;
  exists: boolean;
  path?: string;
  markdown?: string;
}

export interface ComponentItem {
  id: string;
  name: string;
  type: string;
  /** 渲染包围盒（画廊按它等比缩放）；取不到时退回节点显式尺寸 */
  width?: number;
  height?: number;
}

export interface ComponentsResponse {
  ok: boolean;
  path: string | null;
  items: ComponentItem[];
}

export function fetchNotes(project: string, file: string): Promise<NotesResponse> {
  return getJson<NotesResponse>(`/api/notes?project=${encodeURIComponent(project)}&path=${encodeURIComponent(file)}`);
}

export function fetchPresets(project: string): Promise<PresetsResponse> {
  return getJson<PresetsResponse>(`/api/presets?project=${encodeURIComponent(project)}`);
}

/** 改一条预设值：写回 `__preset.ptr`，返回最新列表 */
export async function setPresetValue(project: string, key: string, value: string): Promise<PresetsResponse> {
  const res = await fetch('/api/presets', {
    method: 'PUT',
    headers: { 'content-type': 'application/json', ...WRITE_HEADERS },
    body: JSON.stringify({ project, key, value }),
  });
  const body = (await res.json()) as PresetsResponse & { error?: string };
  if (!res.ok || !body.ok) throw new Error(body.error ?? `HTTP ${res.status}`);
  return body;
}

export function fetchComponents(project: string): Promise<ComponentsResponse> {
  return getJson<ComponentsResponse>(`/api/components?project=${encodeURIComponent(project)}`);
}

/** 组件 tile 的 iframe 地址：单节点、透明底 */
export function componentRenderUrl(project: string, id: string): string {
  return `/render-component?project=${encodeURIComponent(project)}&id=${encodeURIComponent(id)}`;
}
