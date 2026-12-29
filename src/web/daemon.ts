import { createServer as createHttpServer, type IncomingMessage, type ServerResponse as NodeServerResponse } from 'node:http';
import { VERSION } from '../shared/version.js';
import { createServer as createNetServer, type Server as NetServer, type Socket } from 'node:net';
import {
  appendFileSync, closeSync, existsSync, openSync, readFileSync, statSync, truncateSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { readFile } from 'node:fs/promises';
import { randomBytes, randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Registry, type ProjectEntry } from './registry.js';
import { MarksStore } from './marks.js';
import { ChangesStore } from './changes.js';
import { LineDecoder, encodeLine, type ClientRequest, type ServerResponse } from './protocol.js';
import type { DesignsEvent } from '../shared/api-types.js';
import { lockPath, pidPath, runtimeDir, safeJoin, socketPath } from './paths.js';
import { guardProjectRoot } from './design-root.js';
import { WatchManager } from './watcher.js';
import { VersionChecker } from './update-check.js';
import { loadDoc, renderDocument } from '../index.js';
import { findBrowser, screenshotPen } from '../shot/screenshot.js';
import type { PenDocument } from '../schema/index.js';
import {
  applyProjectPresets,
  componentsPathFor,
  ensureProjectScaffold,
  findNodeIn,
  isPresetType,
  listComponents,
  listPresets,
  notePathFor,
  listPresetGroups,
  presetPathFor,
  projectFontRegistry,
  readTextIfExists,
  setProjectRoots,
  setPreset,
  type PresetType,
} from '../doc/project.js';
import { planFonts } from '../doc/fonts.js';
import { bindWithFallback, DEFAULT_PORT, type AccessInfo, type BindPreference, type Endpoint } from './bind.js';

/**
 * 渲染页的 CSP（S1）：默认全禁，只放开样式/图片/字体（设计稿可以引用外网资源）
 * 与同源 base（<base href="/files/...">）；脚本由调用方按 embed 决定：
 * iframe 路径 script-src 'none'，直接访问只放行本次响应 nonce 的热重载脚本。
 */
const RENDER_CSP_BASE =
  "default-src 'none'; style-src 'unsafe-inline' https: http:; img-src 'self' data: https: http:; font-src 'self' data: https: http:; base-uri 'self'";

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.avif': 'image/avif',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
};

function mimeOf(filePath: string): string {
  return MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

/**
 * `/files` 的扩展名白名单（D6）：只允许设计稿会引用的图片/矢量/字体。
 * 项目根下的 .env / .git/config / .html 等一律 404——这是资源通道，不是文件浏览器。
 */
const FILE_ALLOW_EXT = new Set([
  '.png', '.jpg', '.jpeg', '.gif', '.webp', '.ico', '.avif',
  '.svg', '.woff', '.woff2', '.ttf', '.otf',
  // 字体注册表的 `source.kind: 'css'` 会把项目内 CSS 作为 <link> 样式表加载；
  // 它不是脚本，属于字体资源的一部分，必须和字体文件一起放行。
  '.css',
]);

/** 隐藏文件/隐藏目录（路径任一段以 `.` 开头）也拒掉 */
function hasHiddenSegment(relPath: string): boolean {
  return relPath.split('/').some((seg) => seg.startsWith('.'));
}

/**
 * 标记路径的入参校验：只认「字符串数组」。
 * 设计稿节点名可以自带 ` / `，所以路径按段传来，不在字符串上再拆（见 specs/marks-path-find-board.md D1）；
 * 不合规就当没给，由 MarksStore 回落成节点 id。
 */
function markPath(raw: unknown): string[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  return raw.every((seg): seg is string => typeof seg === 'string') ? raw : undefined;
}

/** 项目内资源 → /files URL（项目名可能带斜杠，按段编码） */
function filesUrl(project: string, relPath: string): string {
  const projectPart = project.split('/').map(encodeURIComponent).join('/');
  const filePart = relPath
    .split('/')
    .filter((seg) => seg !== '')
    .map(encodeURIComponent)
    .join('/');
  return `/files/${projectPart}/${filePart}`;
}

/** 定位前端产物目录：源码运行 / 构建后 / cwd 三种候选，找不到则回退精简视图 */
function findUiDist(): string | null {
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    resolve(here, '../../ui/dist'), // src/web/daemon.ts（开发/测试）
    resolve(here, '../ui/dist'), // dist/*.js（构建后）
    resolve(process.cwd(), 'ui/dist'),
  ];
  for (const c of candidates) {
    if (existsSync(join(c, 'index.html'))) return c;
  }
  return null;
}

/**
 * 从 URL 路径段里按最长前缀解析项目。
 * 项目 key 现在是目录层级本身（`c-thun/raybend`），所以 `/c-thun/raybend`、
 * `/render/c-thun/raybend/design/editor.pen` 都能在不需要 %2F 转义的情况下命中。
 * 单段名（`paintress watch myname dir`）同样适用。
 */
function resolveProjectPrefix(
  registry: Registry,
  segments: readonly string[],
  maxDepth = 3,
): { entry: ProjectEntry; rest: string[] } | null {
  for (let n = Math.min(maxDepth, segments.length); n >= 1; n--) {
    const key = segments.slice(0, n).map((s) => decodeURIComponent(s)).join('/');
    const entry = registry.get(key);
    if (entry) return { entry, rest: segments.slice(n) };
  }
  return null;
}

export interface DaemonOptions {
  port?: number;
  /**
   * 没有 agent、也没有浏览器、但仍有人手动 watch 的项目时，多久退出（ms），默认 60s。
   * 注意：只要还有 agent attach 或浏览器页面开着，就不会进入 idle。
   */
  idleTimeoutMs?: number;
  /** 无项目、无 agent、无浏览器时的收尾宽限（ms），默认 3s */
  emptyGraceMs?: number;
  /** 浏览器开着但一个项目都没有时，服务端兜底多久退出（ms），默认 30s（正常情况下前端 10s 倒计时会先关） */
  emptyBrowserMs?: number;
  /**
   * 浏览器开着、且本次启动**从未**有过项目（人刚手动 `paintress web`，等 agent 接入）：
   * 服务端兜底多久退出（ms），默认 10 分钟。这条只防「标签页僵尸」，不当催命符。
   */
  manualEmptyMs?: number;
  /** 空闲检查间隔（ms），默认 2s */
  idleCheckMs?: number;
  /**
   * agent 自动注册的项目在连接归零后，宽限多久自动退场（ms），默认 5s。
   * 宽限期用于跨过 agent 崩溃重启的窗口；浏览器看着时不会自动退场。
   */
  autoDetachMs?: number;
  /** 是否向 npm registry 探测新版本（默认关；由 CLI 开启，测试不碰网络） */
  updateCheck?: boolean;
  /**
   * 绑定偏好：auto（默认，走端口阶梯）、loopback（只绑 127.0.0.1）、all（只绑 0.0.0.0）。
   * WSL 里宿主 localhost 转发被保留段挡住时，auto 兜底改绑 WSL 网卡单 IP（`access.bind: 'host'`）；
   * 只有显式 all 才把查看器暴露到整个局域网。
   */
  bind?: BindPreference;
  /** 测试用：不写死端口 */
  quiet?: boolean;
}

export interface DaemonHandle {
  port: number;
  pid: number;
  close(): Promise<void>;
  readonly registry: Registry;
  /** 最终监听在哪儿、宿主能不能访问 —— 要原样交给 agent 和 CLI */
  readonly access: AccessInfo;
}

function isAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** 单实例锁：O_EXCL 原子创建；持锁进程已死则清理重建 */
function acquireLock(): () => void {
  const p = lockPath();
  const tryCreate = (): boolean => {
    try {
      const fd = openSync(p, 'wx', 0o600);
      writeFileSync(fd, String(process.pid));
      closeSync(fd);
      return true;
    } catch (cause) {
      if ((cause as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw cause;
    }
  };
  if (!tryCreate()) {
    let holder = 0;
    try {
      holder = Number(readFileSync(p, 'utf8').trim());
    } catch {
      holder = 0;
    }
    if (isAlive(holder)) {
      throw new Error(`paintress web 已在运行（pid ${holder}）。如需重启请先 paintress stop`);
    }
    // 残留锁（持锁进程已死）→ 清理重建
    // 注：PID 复用可能造成误判为「活着」，此时以 socket 探测为准（frame 会连不上而报错）
    try {
      unlinkSync(p);
    } catch {
      /* ignore */
    }
    if (!tryCreate()) throw new Error('无法获取单实例锁（并发启动冲突），请重试');
  }
  writeFileSync(pidPath(), String(process.pid), { mode: 0o600 });
  return () => {
    for (const f of [lockPath(), pidPath(), socketPath()]) {
      try {
        unlinkSync(f);
      } catch {
        /* ignore */
      }
    }
  };
}

const PAGE_CSS = `
* { box-sizing: border-box; margin: 0; padding: 0; }
body { font: 14px/1.6 system-ui, -apple-system, "Segoe UI", sans-serif; color: #1e293b; background: #f8fafc; padding: 24px; }
h1 { font-size: 20px; margin-bottom: 4px; }
h2 { font-size: 16px; margin: 24px 0 12px; }
a { color: #2563eb; text-decoration: none; }
a:hover { text-decoration: underline; }
.meta { color: #64748b; font-size: 12px; margin-bottom: 20px; }
.card { background: #fff; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px; margin-bottom: 12px; }
ul { list-style: none; }
li { padding: 6px 0; border-bottom: 1px solid #f1f5f9; }
li:last-child { border-bottom: none; }
.empty { color: #94a3b8; font-style: italic; }
code { background: #f1f5f9; padding: 1px 5px; border-radius: 3px; font-size: 12px; }
`;

function layout(title: string, body: string): string {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${title} · paintress</title><link rel="icon" type="image/svg+xml" href="/favicon.svg"><link rel="apple-touch-icon" href="/apple-touch-icon.png"><meta name="theme-color" content="#f6f1ea"><style>${PAGE_CSS}</style></head><body>${body}</body></html>`;
}

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

/**
 * 破坏性写接口的 CSRF 门槛：要求自定义头 `x-paintress: 1`。
 * 跨站 fetch 带自定义头会触发 CORS 预检，而 daemon 从不应答预检 —— 跳站页面发不出该请求。
 * 不做 Origin 白名单：手机经隧道/反代访问时 Origin 是本机看不到的域名，白名单会误伤正常使用。
 */
function isTrustedWrite(req: import('node:http').IncomingMessage): boolean {
  return req.headers['x-paintress'] === '1';
}

/**
 * 浏览器是否还开着：以活跃的浏览器 SSE 连接为准。
 * 旧判据要求「SSE 在 且 30s 内有过 HTTP」，而前端 60s 才轮询一次——结果每周期有一半时间被误判成没浏览器；
 * 后台标签页被浏览器冻结定时器时还会触发 daemon 在页面底下自退。
 * SSE 是常驻连接（服务端每 20s 保活写帧），标签页关掉或网络断开都会触发 close 移除。
 */
export function isBrowserActive(browserSseConnections: number): boolean {
  return browserSseConnections > 0;
}

/**
 * 属性面板用的变量表：项目预设打底、文档本地同名优先。
 * themed 列表取第一个可显示的值（面板只做展示，不替人挑主题）。
 */
function panelVars(fileAbs: string): Record<string, string> {
  const out: Record<string, string> = {};
  const collect = (doc: PenDocument | null): void => {
    for (const [key, def] of Object.entries(doc?.variables ?? {})) {
      const raw = (def as Record<string, unknown>)['value'];
      const first = Array.isArray(raw)
        ? raw
            .map((e) => (e !== null && typeof e === 'object' ? (e as Record<string, unknown>)['value'] : undefined))
            .find((x) => typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean')
        : raw;
      if (typeof first === 'string' || typeof first === 'number' || typeof first === 'boolean') {
        out[key] = String(first);
      }
    }
  };
  try {
    const p = presetPathFor(fileAbs);
    if (p !== null) collect(loadDoc(p).doc);
    collect(loadDoc(fileAbs).doc);
  } catch {
    /* 读不到就只显示已经收集到的 */
  }
  return out;
}

/** 字体报告：查看器 iframe 探针 + 截图共用；只存最近一次，daemon 退出即清空 */
export interface FontReport {
  project: string;
  path: string;
  checked: string[];
  missing: string[];
  substituted: string[];
  at: number;
  source: 'viewer' | 'shot';
}

export class FontReportStore {
  private readonly byFile = new Map<string, FontReport>();

  set(project: string, path: string, report: Omit<FontReport, 'project' | 'path' | 'at'>): void {
    this.byFile.set(`${project}\u0000${path}`, { ...report, project, path, at: Date.now() });
  }

  get(project: string, path: string): FontReport | undefined {
    return this.byFile.get(`${project}\u0000${path}`);
  }

  list(project: string): FontReport[] {
    return [...this.byFile.values()].filter((r) => r.project === project);
  }
}

/** 日志文件上限：超过就从头写，避免常驻 daemon 无限长大 */
const LOG_FILE_MAX = 512 * 1024;

/**
 * daemon 的日志出口：stderr 可能是**已经断开的管道**。
 *
 * 后台 daemon 由 CLI 用 `stdio: [ignore, ignore, pipe]` 拉起，stderr 的读端就是那个 CLI 进程；
 * 它一退出，daemon 再 `process.stderr.write()` 就会拿到 EPIPE —— 未处理的 'error'
 * 会把常驻进程直接打死（解绑项目、建项目文件、绑定降级日志都会走到这里）。
 * 所以一律经开这里：写 stderr 失败就吞掉，同时落一份 `web.log`，
 * 进程真出事后还有现场可查（这次就是这样无从查证的）。
 */
function daemonLog(line: string): void {
  const text = `paintress web: ${line}\n`;
  try {
    process.stderr.write(text);
  } catch {
    /* stderr 已断开：只当不可用，不能影响服务 */
  }
  try {
    const file = join(runtimeDir(), 'web.log');
    try {
      if (statSync(file).size > LOG_FILE_MAX) truncateSync(file, 0);
    } catch {
      /* 文件还不存在 */
    }
    appendFileSync(file, `${new Date().toISOString()} ${text}`);
  } catch {
    /* 落盘是 best-effort：写不了日志不是服务错误 */
  }
}

export async function startDaemon(opts: DaemonOptions = {}): Promise<DaemonHandle> {
  // stderr 失效只该丢一行日志，不该结束进程。写管道是异步报错的，光 try/catch 盖不住。
  if (process.stderr.listenerCount('error') === 0) process.stderr.on('error', () => {});
  const releaseLock = acquireLock();
  const registry = new Registry();
  const marks = new MarksStore();
  /** daemon 自己也是 doc 层的一个调用方：注册根就是它的项目表 */
  const syncProjectRoots = (): void => setProjectRoots(registry.all().map((p) => p.root));
  const fontReports = new FontReportStore();
  const changes = new ChangesStore();
  const watchers = new WatchManager({ log: (line) => daemonLog(line) });
  const versions = new VersionChecker();
  const startedAt = Date.now();
  /** 身份串：宿主侧探测必须回显它，避免「端口上蹲着别的程序」被当成成功 */
  const instanceNonce = randomUUID();
  /** 绑定结果；ping 只能发生在 listen 之后（socket 服务更晚），先用占位值初始化 */
  let port = 0;
  let accessInfo: AccessInfo | null = null;
  let endpoint: Endpoint | null = null;
  const idleTimeoutMs = opts.idleTimeoutMs ?? 60_000;
  // 空仓收尾默认 3s；调用方显式给了更短的 idle 时听它的（否则测试/嵌入场景要白等 3s）
  const emptyGraceMs = opts.emptyGraceMs ?? Math.min(idleTimeoutMs, 3_000);
  const emptyBrowserMs = opts.emptyBrowserMs ?? 30_000;
  const manualEmptyMs = opts.manualEmptyMs ?? 10 * 60_000;
  /** 本次启动有没有过项目：决定「空仓 + 浏览器开着」是等接入还是收工 */
  let everHadProjects = false;
  const idleCheckMs = opts.idleCheckMs ?? 2_000;
  let idleSince: number | null = null;
  let closing = false;
  /** 进行中的关停 Promise：close() 必须等它，不能立刻返回 */
  let closingPromise: Promise<void> | null = null;

  /**
   * 注册表订阅者（浏览器开着的查看器窗口）。
   * 项目列表变化时推 `projects` 事件，避免用户按 F5 才看到新项目。
   */
  const registryClients = new Set<import('node:http').ServerResponse>();
  /** 控制面长连接：shutdown 时必须主动结束，否则 server.close() 会一直等 agent attach */
  const controlClients = new Set<Socket>();
  /**
   * 按「项目 + 文件」索引的浏览器 SSE 连接：agent 说「编辑完了」时，
   * 要能主动推一条 changes-cleared 给正在看这一页的窗口（否则金边要等人刷新才消失）。
   */
  const fileStreams = new Map<string, Set<NodeServerResponse>>();
  const streamKey = (project: string, file: string): string => `${project}\u0000${file}`;
  const broadcastChangesCleared = (project: string, file?: string): void => {
    const payload = JSON.stringify({ project, file: file ?? null, at: Date.now() });
    const buckets: Set<NodeServerResponse>[] = [];
    if (file === undefined) {
      // 没指定文件 = 整个项目：把该项目下所有文件的窗口都通知上
      for (const [key, set] of fileStreams) {
        if (key.startsWith(`${project}\u0000`)) buckets.push(set);
      }
    } else {
      const one = fileStreams.get(streamKey(project, file));
      if (one !== undefined) buckets.push(one);
    }
    for (const clients of buckets) {
      for (const client of clients) {
        try {
          client.write(`event: changes-cleared\ndata: ${payload}\n\n`);
        } catch {
          /* 断开就断开，不需要额外处理 */
        }
      }
    }
  };
  /**
   * 绝对路径 → 已注册项目里的「项目 + 相对文件」。
   * changes / clear-changes 共用：多个项目根互相包含时取最深的那一个，避免记到外层项目上。
   */
  const resolveRegisteredFile = (absPath: string): { project: string; file: string } | null => {
    const abs = resolve(absPath);
    const hit = registry
      .all()
      .map((entry) => ({ entry, rel: relative(entry.rootReal, abs) }))
      .filter(
        (c) =>
          c.rel !== '' &&
          c.rel !== '..' &&
          !c.rel.startsWith('..' + '/') &&
          !c.rel.startsWith('..' + '\\') &&
          !c.rel.startsWith('/'),
      )
      .sort((a, b) => b.entry.rootReal.length - a.entry.rootReal.length)[0];
    if (hit === undefined) return null;
    return { project: hit.entry.name, file: hit.rel.split(/[\\/]/).join('/') };
  };

  /** agent attach 总数 / 浏览器连接总数（注册表 SSE + 设计稿 SSE） */
  const agentCount = (): number => registry.all().reduce((n, p) => n + p.agents.size, 0);
  const browserCount = (): number =>
    registryClients.size + registry.all().reduce((n, p) => n + p.browsers.size, 0);
  /** 将被关闭的长连接数：agent attach + 设计稿 SSE + 项目列表 SSE */
  const connectionCount = (): number => registryClients.size + registry.all().reduce((n, p) => n + p.agents.size + p.browsers.size, 0);
  /**
   * 推注册表快照。事件带全量项目信息：前端不用再拉一次接口，项目增删能同一帧完成，
   * 动画也因此不会晚一步。列表很小（每个项目只扫一次 shallow 目录），频繁推不心疼。
   */
  const notifyRegistry = (): void => {
    const payload = JSON.stringify({
      projects: registry.all().map((p) => registry.info(p)),
      agents: agentCount(),
      browsers: browserCount(),
      at: Date.now(),
    });
    for (const res of registryClients) {
      try {
        res.write(`event: projects\ndata: ${payload}\n\n`);
      } catch {
        registryClients.delete(res);
      }
    }
  };

  /**
   * 目录监听：项目目录里新增/删除设计稿时也推 projects 事件，
   * 让「agent 刚创建的文件」在已开着的窗口里自动出现（不靠 F5）。
   * 合并 150ms：一次批量建多个文件只推一次。
   */
  let registryTimer: ReturnType<typeof setTimeout> | null = null;
  const scheduleRegistryNotify = (): void => {
    if (registryTimer !== null) return;
    registryTimer = setTimeout(() => {
      registryTimer = null;
      notifyRegistry();
    }, 150);
    registryTimer.unref?.();
  };

  /**
   * 单份稿的时间戳/变更记录：只推这一条，不重扫项目目录。
   * 与 projects 事件分工：增删文件改变列表结构，改内容只改变一行的时间。
   */
  const broadcastDesigns = (payload: DesignsEvent): void => {
    const data = JSON.stringify(payload);
    for (const res of registryClients) {
      try {
        res.write(`event: designs\ndata: ${data}\n\n`);
      } catch {
        registryClients.delete(res);
      }
    }
  };

  /**
   * agent 自动注册的项目退场：连接归零且无浏览器在看的宽限期后 unwatch。
   * - 宽限期跨过 agent 崩溃重启的窗口（新进程会重新 watch/attach，定时器随即撤销）
   * - 浏览器 SSE 开着时永不退场
   * - 人手动 watch 的项目（owner=manual）不参与自动退场
   */
  const autoDetachMs = opts.autoDetachMs ?? 5_000;
  const autoDetachTimers = new Map<string, ReturnType<typeof setTimeout>>();

  function cancelAutoDetach(name: string): void {
    const timer = autoDetachTimers.get(name);
    if (timer === undefined) return;
    clearTimeout(timer);
    autoDetachTimers.delete(name);
  }

  /** 移除项目并释放目录监听（与 unwatch 同一套收尾），返回是否真的移除了 */
  function detachProject(entry: ProjectEntry, reason: string): boolean {
    cancelAutoDetach(entry.name);
    const removed = registry.remove(entry.name);
    if (!removed) return false;
    if (!registry.all().some((p) => p.rootReal === entry.rootReal)) {
      watchers.unwatchDesigns(entry.rootReal);
    }
    if (!opts.quiet) daemonLog(`解绑项目 ${entry.name}（${reason}）`);
    notifyRegistry();
    return true;
  }

  function maybeScheduleAutoDetach(name: string): void {
    if (closing) return;
    const entry = registry.get(name);
    if (entry === undefined || entry.owner !== 'agent' || !registry.isIdle(entry)) {
      cancelAutoDetach(name);
      return;
    }
    if (autoDetachTimers.has(name)) return;
    const timer = setTimeout(() => {
      autoDetachTimers.delete(name);
      const current = registry.get(name);
      // 宽限期内可能又有 agent attach、浏览器打开，或被手动 watch 接管
      if (current === undefined || current.owner !== 'agent' || !registry.isIdle(current)) return;
      detachProject(current, 'agent 已退出');
    }, autoDetachMs);
    timer.unref?.();
    autoDetachTimers.set(name, timer);
  }

  /** 控制面：一个连接可同时作为 agent 存活信号 */
  const handleClient = (socket: Socket): void => {
    controlClients.add(socket);
    socket.on('close', () => controlClients.delete(socket));
    const decoder = new LineDecoder();
    let attachToken: { project: string; token: symbol } | null = null;

    const cleanup = (): void => {
      if (!attachToken) return;
      const gone = attachToken.project;
      const entry = registry.get(gone);
      if (entry) entry.agents.delete(attachToken.token);
      attachToken = null;
      // 最后一个 agent 连接断开：自动注册的项目进入宽限退场
      maybeScheduleAutoDetach(gone);
    };
    socket.on('close', cleanup);
    socket.on('error', cleanup);

    const reply = (msg: ServerResponse): void => {
      if (!socket.destroyed) socket.write(encodeLine(msg));
    };

    socket.on('data', (chunk: Buffer) => {
      for (const line of decoder.push(chunk.toString('utf8'))) {
        let req: ClientRequest;
        try {
          req = JSON.parse(line) as ClientRequest;
        } catch {
          reply({ ok: false, error: '请求不是合法 JSON' });
          continue;
        }
        try {
          switch (req.kind) {
            case 'ping':
              reply({ ok: true, pong: true, pid: process.pid, port, uptimeMs: Date.now() - startedAt, projects: registry.all().length, ...(accessInfo === null ? {} : { access: accessInfo }) });
              break;
            case 'status':
              reply({
                ok: true,
                pid: process.pid,
                uptimeMs: Date.now() - startedAt,
                projects: registry.all().map((p) => registry.info(p)),
                version: VERSION,
              });
              break;
            case 'fonts':
              reply({ ok: true, reports: fontReports.list(req.project) });
              break;
            case 'watch': {
              // 硬门槛：项目根（AGENTS.md / package.json / .git …）且本层没有设计稿 → 拒绝注册。
              // 在这里拦，是因为所有入口（cli watch、MCP paintress_viewer、agent 自动注册）都汇到这一处。
              if (req.force !== true) {
                const guard = guardProjectRoot(req.dir);
                if (!guard.ok) {
                  const refusal: { ok: false; error: string; hint?: string; markers?: string[] } = {
                    ok: false,
                    error: guard.error ?? '拒绝把项目根注册为设计根',
                    markers: guard.markers.map((m) => m.file),
                  };
                  if (guard.hint !== undefined) refusal.hint = guard.hint;
                  reply(refusal);
                  break;
                }
              }
              everHadProjects = true;
              const entry = registry.watch(req.project, req.dir, req.depth, req.owner === 'agent' ? { owner: 'agent' } : {});
              // 人显式 watch 的项目撤回待执行的自动退场
              cancelAutoDetach(entry.name);
              // 同目录可以挂多个项目名（MCP 自动注册 + 人工 watch），也都会重复走到这里：
              // watcher 按 root 复用，监听器**只保留第一个**；此处同样不能再按 entry.name 推，
              // 否则另一条通道会把第一个项目的名头扣在别的目录变更上。
              // 正确的 owner 以监听时的 root 为准，逐个已注册项目各自报一遍。
              watchers.watchDesigns(entry.rootReal, entry.depth, (file, kind) => {
                if (kind !== 'change') {
                  // 列表结构变了（新增/删除）：走全量快照，前端会跟着重拉文件列表
                  scheduleRegistryNotify();
                  return;
                }
                // 改了一份已存在的稿：只推它的时间戳，别的稿和目录结构都没变
                let mtime = Date.now();
                try {
                  mtime = statSync(file).mtimeMs;
                } catch {
                  /* change 与 unlink 赛跑：真的没了就交给 projects 事件 */
                }
                const owners = registry.all().filter((p) => p.rootReal === entry.rootReal);
                for (const owner of owners) {
                  broadcastDesigns({
                    project: owner.name,
                    path: relative(owner.rootReal, file).split(sep).join('/'),
                    at: Date.now(),
                    mtime,
                  });
                }
              });
              // 项目级预设 / 组件库：不存在就建（已存在一个字都不动）。失败不影响注册。
              // 自动注册（scaffold: false）不建：agent 的 cwd 未必是设计根，随手建就是仓库根上的脏文件。
              if (req.scaffold !== false) {
                try {
                  const created = ensureProjectScaffold(entry.rootReal).created;
                  if (created.length > 0 && !opts.quiet) {
                    daemonLog(`项目 ${entry.name} 初始化 ${created.map((f) => relative(entry.rootReal, f)).join('、')}`);
                  }
                } catch (cause) {
                  daemonLog(`项目脚手架创建失败（${cause instanceof Error ? cause.message : String(cause)}）`);
                }
              }
              syncProjectRoots();
              reply({ ok: true, watched: true, project: registry.info(entry) });
              notifyRegistry();
              break;
            }
            case 'unwatch': {
              const before = registry.get(req.project);
              const removed = before === undefined ? false : detachProject(before, 'unwatch');
              syncProjectRoots();
              reply({ ok: true, unwatched: removed });
              break;
            }
            case 'attach': {
              const entry = registry.get(req.project);
              if (!entry) throw new Error(`项目未注册：${req.project}`);
              cancelAutoDetach(req.project);
              const token = Symbol(`agent:${req.project}`);
              entry.agents.add(token);
              attachToken = { project: req.project, token };
              reply({ ok: true, attached: true, project: req.project });
              // 让界面立即看到「agent 在位」并撤销倒计时
              notifyRegistry();
              break;
            }
            case 'detach':
              cleanup();
              reply({ ok: true, detached: true, project: req.project });
              break;
            case 'marks':
              reply({ ok: true, marks: marks.list(req.project) });
              break;
            case 'mark':
              reply({
                ok: true,
                mark: marks.add({
                  project: req.project,
                  nodeId: req.nodeId,
                  name: req.name,
                  type: req.type,
                  path: markPath(req.path),
                }),
              });
              break;
            case 'clear-marks':
              reply({ ok: true, cleared: marks.clear(req.project) });
              break;
            case 'clear-changes': {
              // agent 收工后主动撤高亮：清掉记录（刷新也不复活），并提醒开着的窗口立刻去掉金边
              let project = req.project ?? '';
              let file = req.file;
              if (req.path !== undefined) {
                const hit = resolveRegisteredFile(req.path);
                if (hit === null) {
                  reply({ ok: true, cleared: 0 });
                  break;
                }
                project = hit.project;
                file = hit.file;
              }
              if (project === '') {
                reply({ ok: false, error: '需要 project 或 path' });
                break;
              }
              if (file === undefined) {
                // 整项目撤销：先拿名单再清，逐份撤点，开着的窗口不用再问一次接口
                const files = changes.list(project).map((set) => set.file);
                broadcastChangesCleared(project, undefined);
                const cleared = changes.clear(project);
                for (const one of files) broadcastDesigns({ project, path: one, at: Date.now(), cleared: true });
                reply({ ok: true, cleared });
                break;
              }
              broadcastChangesCleared(project, file);
              if (changes.clearFile(project, file)) broadcastDesigns({ project, path: file, at: Date.now(), cleared: true });
              reply({ ok: true, cleared: changes.get(project, file) === undefined ? 1 : 0 });
              break;
            }
            case 'changes': {
              // req.path 应为绝对路径（调用方已 resolve）。若多个项目根互相包含，取最深根，避免记到外层项目
              const hit = resolveRegisteredFile(req.path);
              if (hit !== null && req.ids.length > 0) {
                const set = changes.record(hit.project, hit.file, req.ids);
                // 列表金点与金边同源：写完立刻推一条，别的文件不用等下一次列表刷新
                broadcastDesigns({ project: set.project, path: set.file, at: set.at, ids: set.ids });
              }
              reply({ ok: true, recorded: hit === null ? 0 : req.ids.length });
              break;
            }
            case 'shutdown':
              reply({ ok: true, shutdown: true });
              void shutdown('shutdown-request');
              break;
            default:
              reply({ ok: false, error: `未知请求：${String((req as { kind?: string }).kind)}` });
          }
        } catch (cause) {
          reply({ ok: false, error: cause instanceof Error ? cause.message : String(cause) });
        }
      }
    });
  };

  const sockServer: NetServer = createNetServer(handleClient);

  const uiDist = findUiDist();

  const handleHttp = async (req: IncomingMessage, res: NodeServerResponse): Promise<void> => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const segments = url.pathname.split('/').filter((s) => s !== '');

    const send = (code: number, body: string, type = 'text/html; charset=utf-8', extra: Record<string, string> = {}): void => {
      res.writeHead(code, {
        'content-type': type,
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
        ...extra,
      });
      res.end(body);
    };
    const sendJson = (code: number, payload: unknown): void =>
      send(code, JSON.stringify(payload), 'application/json; charset=utf-8');

    /** 读请求体（仅用于小型 JSON POST） */
    const readBody = async (limit = 64 * 1024): Promise<string> => {
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of req) {
        const buf = chunk as Buffer;
        size += buf.length;
        if (size > limit) throw new Error(`请求体过大（>${limit} 字节）`);
        chunks.push(buf);
      }
      return Buffer.concat(chunks).toString('utf8');
    };

    try {
      // ---------- JSON API ----------
      if (segments[0] === 'api') {
        // 探针：只回答「这个进程还在、且这是它」。宿主侧可达性复核与 doctor 都靠它。
        if (segments[1] === 'ping' && segments.length === 2) {
          sendJson(200, {
            ok: true,
            pong: true,
            pid: process.pid,
            nonce: instanceNonce,
            port,
            bind: endpoint === null ? 'loopback' : endpoint.bind,
          });
          return;
        }
        if (segments[1] === 'projects' && segments.length === 2) {
          sendJson(200, {
            ok: true,
            pid: process.pid,
            uptimeMs: Date.now() - startedAt,
            version: VERSION,
            // 新版本号（后台探测，本次响应先用上次结果；未开启探测时恒为 null）
            latest: opts.updateCheck === true ? versions.peek() : null,
            connections: connectionCount(),
            projects: registry.all().map((p) => registry.info(p)),
          });
          return;
        }
        // 轻量版本/连接数轮询：不列设计稿，避免定时刷新反复扫描项目目录
        if (segments[1] === 'version' && segments.length === 2) {
          sendJson(200, {
            ok: true,
            pid: process.pid,
            version: VERSION,
            latest: opts.updateCheck === true ? versions.peek() : null,
            connections: connectionCount(),
          });
          return;
        }
        // 解绑项目（查看器项目行的「解绑」）：幂等，已不存在也不算错。
        // 项目 key 可含 `/`：优先按路径前缀命中，退回单段解码
        if (segments[1] === 'projects' && req.method === 'DELETE') {
          if (!isTrustedWrite(req)) {
            sendJson(403, { ok: false, error: '缺少 x-paintress 头' });
            return;
          }
          const name = decodeURIComponent(segments[2] ?? '');
          const entry = registry.get(name);
          sendJson(200, { ok: true, unwatched: entry === undefined ? false : detachProject(entry, 'web 界面解绑') });
          return;
        }
        if (segments[1] === 'projects' && segments[3] === 'files') {
          const name = decodeURIComponent(segments[2] ?? '');
          const entry = registry.get(name);
          if (!entry) {
            sendJson(404, { ok: false, error: `未注册的项目：${name}` });
            return;
          }
          entry.lastAccess = Date.now();
          const stats = registry.listDesignStats(entry);
          // meta 与 files 项逐字对齐：前端拿得到每份稿的 mtime，就能画「多久之前改的」
          const meta: Record<string, { mtime: number }> = {};
          for (const file of stats) meta[file.path] = { mtime: file.mtimeMs };
          sendJson(200, {
            ok: true,
            project: entry.name,
            depth: entry.depth,
            files: stats.map((file) => file.path),
            meta,
          });
          return;
        }
        // 关闭 web 进程（查看器侧栏「关闭服务器」）：等响应发完再走已有 shutdown 流程
        if (segments[1] === 'shutdown' && req.method === 'POST') {
          if (!isTrustedWrite(req)) {
            sendJson(403, { ok: false, error: '缺少 x-paintress 头' });
            return;
          }
          res.once('finish', () => {
            setTimeout(() => void shutdown('web 界面关闭'), 0).unref?.();
          });
          sendJson(200, { ok: true, shutdown: true, connections: connectionCount() });
          return;
        }
        if (segments[1] === 'fonts' && segments.length === 2) {
          const qProject = url.searchParams.get('project') ?? '';
          const qFile = url.searchParams.get('path') ?? '';
          if (req.method === 'POST') {
            if (!isTrustedWrite(req)) {
              sendJson(403, { ok: false, error: '缺少 x-paintress 头' });
              return;
            }
            // 查看器父页面的探针结果：只读，不改设计稿
            const raw = await readBody();
            let body: Record<string, unknown>;
            try {
              body = JSON.parse(raw) as Record<string, unknown>;
            } catch {
              sendJson(400, { ok: false, error: '请求体不是合法 JSON' });
              return;
            }
            const project = typeof body['project'] === 'string' ? body['project'] : qProject;
            const path = typeof body['path'] === 'string' ? body['path'] : qFile;
            if (project === '' || path === '') {
              sendJson(400, { ok: false, error: '缺少 project / path' });
              return;
            }
            if (!registry.get(project)) {
              sendJson(404, { ok: false, error: `未注册的项目：${project}` });
              return;
            }
            const checked = Array.isArray(body['checked']) ? body['checked'].map(String) : [];
            const missing = Array.isArray(body['missing']) ? body['missing'].map(String) : [];
            fontReports.set(project, path, { checked, missing, substituted: [], source: 'viewer' });
            sendJson(200, { ok: true });
            return;
          }
          if (req.method !== 'GET') {
            sendJson(405, { ok: false, error: '不支持的方法' });
            return;
          }
          sendJson(200, { ok: true, reports: fontReports.list(qProject) });
          return;
        }
        if (segments[1] === 'changes') {
          const qProject = url.searchParams.get('project') ?? '';
          const qFile = url.searchParams.get('path') ?? '';
          // 不带 path = 项目级：侧栏要一次拿到所有「还带着金边」的稿，不必逐文件问
          if (qFile === '') {
            if (qProject === '') {
              sendJson(400, { ok: false, error: '缺少 project' });
              return;
            }
            const list = changes.list(qProject).map(({ file, at, ids }) => ({ file, at, ids }));
            sendJson(200, { ok: true, changes: list });
            return;
          }
          const set = changes.get(qProject, qFile);
          sendJson(200, { ok: true, ids: set?.ids ?? [], at: set?.at ?? 0 });
          return;
        }
        // ---------- 单帧导出（画板 → PNG，2x/1x/0.5x；8192 单边上限等比压回）----------
        if (segments[1] === 'export' && req.method === 'GET') {
          const qProject = url.searchParams.get('project') ?? '';
          const qFile = url.searchParams.get('path') ?? '';
          const qBoard = url.searchParams.get('board') ?? '';
          const qScale = Number(url.searchParams.get('scale') ?? '1');
          if (qProject === '' || qFile === '' || qBoard === '') {
            sendJson(400, { ok: false, error: '缺少 project / path / board' });
            return;
          }
          if (qScale !== 0.5 && qScale !== 1 && qScale !== 2) {
            sendJson(400, { ok: false, error: 'scale 只支持 0.5 / 1 / 2' });
            return;
          }
          const entry = registry.get(qProject);
          if (!entry) {
            sendJson(404, { ok: false, error: `未注册的项目：${qProject}` });
            return;
          }
          const abs = safeJoin(entry.rootReal, qFile);
          if (!abs) {
            sendJson(400, { ok: false, error: `路径不在项目内：${qFile}` });
            return;
          }
          if (findBrowser() === null) {
            sendJson(501, { ok: false, error: '本机没有 Chromium/Chrome，无法导出 PNG（运行 npx playwright-core install chromium 安装，或用 PTR_BROWSER 指定）' });
            return;
          }
          const tmpPng = join(tmpdir(), `paintress-export-${randomUUID()}.png`);
          try {
            const shot = await screenshotPen(abs, tmpPng, { board: qBoard, scale: qScale });
            const buf = await readFile(tmpPng);
            // 文件名：稿名 + 画板名（缺省用 id）+ 倍率；中文用 RFC 5987 给一份 utf-8 变体
            const base = qFile.split('/').pop() ?? qFile;
            const stem = base.replace(/\.[^.]+$/, '');
            const label = shot.board?.name !== undefined && shot.board.name !== '' ? shot.board.name : (shot.board?.id ?? qBoard);
            const raw = `${stem}-${label}@${qScale}x.png`;
            const ascii = raw.replace(/[^A-Za-z0-9._@-]+/g, '_');
            res.writeHead(200, {
              'content-type': 'image/png',
              'content-disposition': `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(raw)}`,
              'cache-control': 'no-store',
              'x-paintress-scale': String(shot.scale),
            });
            res.end(buf);
            return;
          } catch (cause) {
            sendJson(400, { ok: false, error: cause instanceof Error ? cause.message : String(cause) });
            return;
          } finally {
            try {
              unlinkSync(tmpPng);
            } catch {
              /* 没生成就算了 */
            }
          }
        }
        // ---------- 单节点读取（查看器只读属性面板）----------
        if (segments[1] === 'node' && req.method === 'GET') {
          const qProject = url.searchParams.get('project') ?? '';
          const qFile = url.searchParams.get('path') ?? '';
          const qId = url.searchParams.get('id') ?? '';
          if (qProject === '' || qFile === '' || qId === '') {
            sendJson(400, { ok: false, error: '缺少 project / path / id' });
            return;
          }
          const entry = registry.get(qProject);
          if (!entry) {
            sendJson(404, { ok: false, error: `未注册的项目：${qProject}` });
            return;
          }
          const abs = safeJoin(entry.rootReal, qFile);
          if (!abs) {
            sendJson(400, { ok: false, error: `路径不在项目内：${qFile}` });
            return;
          }
          let doc: PenDocument;
          try {
            doc = loadDoc(abs).doc;
          } catch (cause) {
            sendJson(404, { ok: false, error: cause instanceof Error ? cause.message : String(cause) });
            return;
          }
          const node = findNodeIn(doc.children, qId);
          if (node === null) {
            sendJson(404, { ok: false, error: `节点不存在：${qId}` });
            return;
          }
          entry.lastAccess = Date.now();
          // 面板只展示节点自身属性；children 会让「选中画板」变成整份文档传输
          const { children, ...fields } = node;
          sendJson(200, {
            ok: true,
            node: fields,
            childrenCount: Array.isArray(children) ? children.length : 0,
            vars: panelVars(abs),
          });
          return;
        }
        if (segments[1] === 'marks') {
          const qProject = url.searchParams.get('project') ?? '';
          if (req.method === 'GET') {
            sendJson(200, { ok: true, marks: marks.list(qProject) });
            return;
          }
          if (req.method === 'POST') {
            if (!isTrustedWrite(req)) {
              sendJson(403, { ok: false, error: '缺少 x-paintress 头' });
              return;
            }
            const raw = await readBody();
            let body: Record<string, unknown>;
            try {
              body = JSON.parse(raw) as Record<string, unknown>;
            } catch {
              sendJson(400, { ok: false, error: '请求体不是合法 JSON' });
              return;
            }
            const projectIn = typeof body['project'] === 'string' ? body['project'] : qProject;
            const nodeId = body['nodeId'];
            if (projectIn === '' || typeof nodeId !== 'string' || nodeId === '') {
              sendJson(400, { ok: false, error: '缺少 project 或 nodeId' });
              return;
            }
            if (!registry.get(projectIn)) {
              sendJson(404, { ok: false, error: `未注册的项目：${projectIn}` });
              return;
            }
            const pathIn = markPath(body['path']);
            const mark = marks.add({
              project: projectIn,
              nodeId,
              ...(typeof body['file'] === 'string' && body['file'] !== '' ? { file: body['file'] } : {}),
              ...(typeof body['name'] === 'string' ? { name: body['name'] } : {}),
              ...(typeof body['type'] === 'string' ? { type: body['type'] } : {}),
              ...(pathIn !== undefined ? { path: pathIn } : {}),
            });
            sendJson(200, { ok: true, mark });
            return;
          }
          if (req.method === 'DELETE') {
            if (!isTrustedWrite(req)) {
              sendJson(403, { ok: false, error: '缺少 x-paintress 头' });
              return;
            }
            const nodeId = url.searchParams.get('nodeId');
            const file = url.searchParams.get('file') ?? undefined;
            const cleared = nodeId === null ? marks.clear(qProject) : Number(marks.remove(qProject, nodeId, file));
            sendJson(200, { ok: true, cleared });
            return;
          }
          sendJson(405, { ok: false, error: `不支持的方法：${req.method ?? '?'}` });
          return;
        }
        // 同名设计稿笔记（.md）：只读，供画布左侧抽屉
        if (segments[1] === 'notes' && req.method === 'GET') {
          const name = url.searchParams.get('project') ?? '';
          const relPath = url.searchParams.get('path') ?? '';
          const entry = registry.get(name);
          if (!entry) {
            sendJson(404, { ok: false, error: `未注册的项目：${name}` });
            return;
          }
          const abs = safeJoin(entry.rootReal, relPath);
          const noteAbs = abs === null ? null : notePathFor(abs);
          if (abs === null || noteAbs === null) {
            sendJson(404, { ok: false, error: '文件不存在' });
            return;
          }
          let markdown: string | null;
          try {
            markdown = readTextIfExists(noteAbs);
          } catch (cause) {
            sendJson(413, { ok: false, error: cause instanceof Error ? cause.message : String(cause) });
            return;
          }
          if (markdown === null) {
            sendJson(200, { ok: true, exists: false });
            return;
          }
          const noteRel = relative(entry.rootReal, noteAbs).split(sep).join('/');
          sendJson(200, { ok: true, exists: true, path: noteRel, markdown });
          return;
        }
        // 项目预设：读全部 / 改一条（改完立即回传最新列表，前端据此刷新画布）
        if (segments[1] === 'presets') {
          const qProject = url.searchParams.get('project') ?? '';
          if (req.method === 'GET') {
            const entry = registry.get(qProject);
            if (!entry) {
              sendJson(404, { ok: false, error: `未注册的项目：${qProject}` });
              return;
            }
            try {
              const { path, items } = listPresets(entry.rootReal);
              sendJson(200, { ok: true, path, items, groups: listPresetGroups(entry.rootReal).groups });
            } catch (cause) {
              // 预设文件坏了：这是「读预设」的接口，直接失败并给出 rebuild 提示（不返回半套面板）
              sendJson(409, { ok: false, error: cause instanceof Error ? cause.message : String(cause) });
            }
            return;
          }
          if (req.method === 'PUT' || req.method === 'POST') {
            if (!isTrustedWrite(req)) {
              sendJson(403, { ok: false, error: '缺少 x-paintress 头' });
              return;
            }
            const raw = await readBody();
            let body: Record<string, unknown>;
            try {
              body = JSON.parse(raw) as Record<string, unknown>;
            } catch {
              sendJson(400, { ok: false, error: '请求体不是合法 JSON' });
              return;
            }
            // 写操作的项目名可以放在 body 里（前端就是这么发的），也兼容 query
            const bodyProject = typeof body['project'] === 'string' ? body['project'] : '';
            const name = qProject === '' ? bodyProject : qProject;
            const entry = registry.get(name);
            if (!entry) {
              sendJson(404, { ok: false, error: `未注册的项目：${name}` });
              return;
            }
            const key = typeof body['key'] === 'string' ? body['key'] : '';
            const value = body['value'];
            if (key === '' || (typeof value !== 'string' && typeof value !== 'number')) {
              sendJson(400, { ok: false, error: '缺少 key 或 value' });
              return;
            }
            // 改值可以不传 type：按现有预设类型推断（预设文件坏了就报带重建提示的错）
            let existing: ReturnType<typeof listPresets>['items'][number] | undefined;
            try {
              existing = listPresets(entry.rootReal).items.find((p) => p.key === key);
            } catch (cause) {
              sendJson(409, { ok: false, error: cause instanceof Error ? cause.message : String(cause) });
              return;
            }
            const typeRaw = body['type'] ?? existing?.type;
            if (!isPresetType(typeRaw)) {
              sendJson(400, { ok: false, error: 'type 必须是 color / radius / spacing / fontSize / font' });
              return;
            }
            const label = typeof body['name'] === 'string' && body['name'] !== '' ? body['name'] : undefined;
            try {
              const items = setPreset(entry.rootReal, {
                key,
                type: typeRaw as PresetType,
                value: String(value),
                ...(label === undefined ? {} : { name: label }),
              });
              notifyRegistry();
              sendJson(200, {
                ok: true,
                path: presetPathFor(entry.rootReal),
                items,
                groups: listPresetGroups(entry.rootReal).groups,
              });
            } catch (cause) {
              sendJson(400, { ok: false, error: cause instanceof Error ? cause.message : String(cause) });
            }
            return;
          }
          sendJson(405, { ok: false, error: `不支持的方法：${req.method ?? '?'}` });
          return;
        }
        // 项目组件库：只读列表（尺寸用渲染包围盒，供画廊 tile 等比缩放）
        if (segments[1] === 'components' && req.method === 'GET') {
          const name = url.searchParams.get('project') ?? '';
          const entry = registry.get(name);
          if (!entry) {
            sendJson(404, { ok: false, error: `未注册的项目：${name}` });
            return;
          }
          const compPath = componentsPathFor(entry.rootReal);
          if (compPath === null) {
            sendJson(200, { ok: true, path: null, items: [] });
            return;
          }
          const doc = applyProjectPresets(loadDoc(compPath).doc, compPath).doc;
          const items = listComponents(compPath).map((c) => {
            const node = findNodeIn(doc.children, c.id);
            if (node === null) return c;
            try {
              // SAFETY: node 取自同一份已过 schema 校验的 doc 树，单节点文档与整份文档同构
              const single = renderDocument({ ...doc, children: [node] } as unknown as PenDocument, {
                title: c.id,
                transparent: true,
              });
              return { ...c, width: Math.round(single.canvas.width), height: Math.round(single.canvas.height) };
            } catch {
              return c;
            }
          });
          sendJson(200, { ok: true, path: compPath, items });
          return;
        }
        sendJson(404, { ok: false, error: `未知 API：${url.pathname}` });        return;
      }

      // ---------- SSE 热重载 ----------
      if (segments[0] === 'events') {
        const project = url.searchParams.get('project') ?? '';
        const relPath = url.searchParams.get('path') ?? '';

        // 无 project 参数 = 注册表通道：项目增删时推 projects 事件
        if (project === '') {
          res.writeHead(200, {
            'content-type': 'text/event-stream',
            'cache-control': 'no-cache',
            connection: 'keep-alive',
          });
          res.write(': connected\n\n');
          registryClients.add(res);
          const registryKeepAlive = setInterval(() => res.write(': ping\n\n'), 20_000);
          req.on('close', () => {
            clearInterval(registryKeepAlive);
            registryClients.delete(res);
          });
          return;
        }

        const entry = registry.get(project);
        if (!entry) {
          send(404, 'project not found', 'text/plain; charset=utf-8');
          return;
        }
        const abs = safeJoin(entry.rootReal, relPath);
        if (!abs) {
          send(404, 'file not found', 'text/plain; charset=utf-8');
          return;
        }
        res.writeHead(200, {
          'content-type': 'text/event-stream',
          'cache-control': 'no-cache',
          connection: 'keep-alive',
        });
        res.write(': connected\n\n');
        const token = Symbol('browser');
        entry.browsers.add(token);
        const streamKeyHere = streamKey(entry.name, relPath);
        let streams = fileStreams.get(streamKeyHere);
        if (streams === undefined) {
          streams = new Set();
          fileStreams.set(streamKeyHere, streams);
        }
        streams.add(res);
        // 有人在看：撤销待执行的自动退场
        cancelAutoDetach(entry.name);
        const notifyChange = (): void => {
          res.write(`event: change\ndata: ${JSON.stringify({ path: relPath, at: Date.now() })}\n\n`);
        };
        const releases = [watchers.acquire(abs, notifyChange)];
        // 同名笔记（可能还不存在，创建时也要推）与项目预设：改任何一个，当前画布/抽屉都要更新
        releases.push(watchers.acquire(abs.replace(/\.(ptr|pen)$/i, '.md'), notifyChange));
        const presetAbs = presetPathFor(entry.rootReal);
        if (presetAbs !== null) releases.push(watchers.acquire(presetAbs, notifyChange));
        const keepAlive = setInterval(() => res.write(': ping\n\n'), 20_000);
        const done = (): void => {
          clearInterval(keepAlive);
          for (const release of releases) release();
          entry.browsers.delete(token);
          const bucket = fileStreams.get(streamKeyHere);
          bucket?.delete(res);
          if (bucket !== undefined && bucket.size === 0) fileStreams.delete(streamKeyHere);
          maybeScheduleAutoDetach(entry.name);
        };
        req.on('close', done);
        return;
      }

      // ---------- 渲染页（iframe 用）----------
      // 两种寻址：`/render/<project>/<relpath>`（project 可含 `/`，按最长前缀命中）
      if (segments[0] === 'render' && segments.length >= 3) {
        const hit = resolveProjectPrefix(registry, segments.slice(1));
        if (hit === null || hit.rest.length === 0) {
          send(404, 'project not found', 'text/plain; charset=utf-8');
          return;
        }
        const { entry } = hit;
        entry.lastAccess = Date.now();
        const relPath = hit.rest.map(decodeURIComponent).join('/');
        const abs = safeJoin(entry.rootReal, relPath);
        if (!abs) {
          send(404, 'file not found', 'text/plain; charset=utf-8');
          return;
        }
        const loaded = loadDoc(abs);
        // 项目预设：设计稿里只写 $key，值在 __preset.ptr 里存一份（预设坏了就按无预设降级，不把页面卡死）
        const applied = applyProjectPresets(loaded.doc, abs);
        const merged = applied.doc;
        const { registry: fontRegistry } = projectFontRegistry(abs, []);
        const fontPlan = planFonts(fontRegistry, (source) =>
          source.target === undefined ? null : filesUrl(entry.name, source.target),
        );
        const embed = url.searchParams.get('embed') === '1';
        const rendered = renderDocument(merged, {
          title: relPath,
          fonts: fontPlan,
          // 只有 iframe 嵌入时才输出探测家族清单，由父页面（同源）读走并运行探针
          probeFonts: embed,
        });
        // base href 让图像填充等相对资源解析到 /files/<project>/<dir>/
        const dir = relPath.includes('/') ? relPath.slice(0, relPath.lastIndexOf('/') + 1) : '';
        const baseHref = `/files/${entry.name.split('/').map(encodeURIComponent).join('/')}/${dir
          .split('/')
          .filter((s) => s !== '')
          .map(encodeURIComponent)
          .join('/')}${dir ? '/' : ''}`;
        let html = rendered.html.replace('<head>', `<head>\n<base href="${baseHref}">`);
        // iframe 嵌入（embed=1）时由父页面订阅 SSE，渲染页零脚本；
        // 直接访问时恢复自刷新（旧行为），脚本带本次响应的 nonce，CSP 只放行它
        let csp = `${RENDER_CSP_BASE}; script-src 'none'`;
        if (!embed) {
          const nonce = randomBytes(16).toString('base64');
          csp = `${RENDER_CSP_BASE}; script-src 'nonce-${nonce}'; connect-src 'self'`;
          const liveScript = `<script nonce="${nonce}">\n(function(){\n  var es = new EventSource('/events?project=${encodeURIComponent(entry.name)}&path=${encodeURIComponent(relPath)}');\n  es.addEventListener('change', function(){ location.reload(); });\n})();\n</script>`;
          html = html.replace('</body>', `${liveScript}</body>`);
        }
        send(200, html, 'text/html; charset=utf-8', { 'content-security-policy': csp });
        return;
      }

      // ---------- 单组件渲染（组件画廊 tile 用）----------
      if (segments[0] === 'render-component') {
        const project = url.searchParams.get('project') ?? '';
        const id = url.searchParams.get('id') ?? '';
        const entry = registry.get(project);
        if (!entry) {
          send(404, 'project not found', 'text/plain; charset=utf-8');
          return;
        }
        const compPath = componentsPathFor(entry.rootReal);
        if (compPath === null || id === '') {
          send(404, 'component not found', 'text/plain; charset=utf-8');
          return;
        }
        const doc = applyProjectPresets(loadDoc(compPath).doc, compPath).doc;
        const node = findNodeIn(doc.children, id);
        if (node === null) {
          send(404, 'component not found', 'text/plain; charset=utf-8');
          return;
        }
        // SAFETY: node 取自同一份已过 schema 校验的 doc 树，单节点文档与整份文档同构
        const single = { ...doc, children: [node] } as unknown as PenDocument;
        const { registry: fontRegistry } = projectFontRegistry(compPath, []);
        const fontPlan = planFonts(fontRegistry, (source) =>
          source.target === undefined ? null : filesUrl(entry.name, source.target),
        );
        const rendered = renderDocument(single, {
          title: id,
          transparent: true,
          fonts: fontPlan,
        });
        send(200, rendered.html, 'text/html; charset=utf-8', {
          'content-security-policy': `${RENDER_CSP_BASE}; script-src 'none'`,
        });
        return;
      }

      // ---------- 项目内静态资源（图片、字体等）----------
      if (segments[0] === 'files' && segments.length >= 3) {
        const hit = resolveProjectPrefix(registry, segments.slice(1));
        if (hit === null) {
          send(404, 'project not found', 'text/plain; charset=utf-8');
          return;
        }
        const { entry } = hit;
        const relPath = hit.rest.map(decodeURIComponent).join('/');
        const abs = safeJoin(entry.rootReal, relPath);
        if (!abs) {
          send(404, 'file not found', 'text/plain; charset=utf-8');
          return;
        }
        const ext = extname(abs).toLowerCase();
        if (!FILE_ALLOW_EXT.has(ext) || hasHiddenSegment(relPath)) {
          send(404, 'file not found', 'text/plain; charset=utf-8');
          return;
        }
        const isFont = ext === '.woff' || ext === '.woff2' || ext === '.ttf' || ext === '.otf';
        if (isFont) {
          // 只为防一次请求把内存打爆，不评判项目该放多大字体
          try {
            if (statSync(abs).size > 32 * 1024 * 1024) {
              sendJson(413, { ok: false, error: '字体文件超过 32 MB，拒绝加载' });
              return;
            }
          } catch {
            sendJson(404, { ok: false, error: 'file not found' });
            return;
          }
        }
        const buf = await readFile(abs);
        res.writeHead(200, {
          'content-type': mimeOf(abs),
          // 字体分片很多（raybend 有 105 个），不做长缓存会每次刷新重取
          'cache-control': isFont ? 'public, max-age=31536000, immutable' : 'no-cache',
          'x-content-type-options': 'nosniff',
          // svg 可以被直接打开成文档：sandbox 让脚本不执行；<img> 引用不受影响
          ...(ext === '.svg' ? { 'content-security-policy': 'sandbox' } : {}),
        });
        res.end(buf);
        return;
      }

      // ---------- 前端静态产物（ui/dist）----------
      if (uiDist !== null) {
        const rel = segments.map(decodeURIComponent).join('/');
        const candidate = rel === '' ? join(uiDist, 'index.html') : join(uiDist, rel);
        // 目录边界：relative 判定最稳（Windows 分隔符、dist-evil 前缀都不误判）
        const relInside = relative(uiDist, candidate);
        const within = relInside === '' || (!relInside.startsWith('..') && !relInside.startsWith('/') && !relInside.startsWith('\\'));
        if (within && existsSync(candidate) && statSync(candidate).isFile()) {
          const buf = await readFile(candidate);
          res.writeHead(200, { 'content-type': mimeOf(candidate), 'cache-control': 'no-cache' });
          res.end(buf);
          return;
        }
        // SPA 回退：未知路径一律回 index.html
        const index = join(uiDist, 'index.html');
        if (existsSync(index)) {
          const buf = await readFile(index);
          res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
          res.end(buf);
          return;
        }
      }

      // ---------- 降级：未构建前端时的内嵌页面 ----------
      if (segments.length === 0) {
        const projects = registry.all();
        const items = projects
          .map((p) => {
            const info = registry.info(p);
            const href = `/${p.name.split('/').map(encodeURIComponent).join('/')}`;
            return `<div class="card"><h2 style="margin:0 0 4px"><a href="${href}">${esc(p.label)}</a></h2><div class="meta">${esc(info.root)} · ${info.fileCount} 个设计稿 · agent ${info.agentConns} · 浏览器 ${info.browserConns}</div></div>`;
          })
          .join('');
        const boundHost = endpoint === null ? '127.0.0.1' : endpoint.host;
        send(
          200,
          layout(
            '项目',
            `<h1>paintress</h1><div class="meta">pid ${process.pid} · 端口 ${port} · 绑定 ${boundHost} · 运行 ${Math.round((Date.now() - startedAt) / 1000)}s</div>` +
              `<p class="meta">前端未构建（<code>ui/dist</code> 不存在），当前为精简视图。</p>` +
              (items || '<p class="empty">还没有注册任何项目。用 <code>paintress watch &lt;name&gt; &lt;dir&gt;</code> 注册。</p>'),
          ),
        );
        return;
      }

      const hit = resolveProjectPrefix(registry, segments);
      if (hit === null) {
        send(404, layout('未找到', `<h1>404</h1><p>未注册的项目：<code>${esc(segments.join('/'))}</code></p><p><a href="/">返回</a></p>`));
        return;
      }
      const { entry } = hit;
      entry.lastAccess = Date.now();

      if (hit.rest.length === 0) {
        const files = registry.listDesigns(entry);
        const list = files
          .map((f) => `<li><a href="/render/${entry.name.split('/').map(encodeURIComponent).join('/')}/${f.split('/').map(encodeURIComponent).join('/')}">${esc(f)}</a></li>`)
          .join('');
        send(
          200,
          layout(
            entry.name,
            `<h1>${esc(entry.name)}</h1><div class="meta">${esc(entry.root)} · depth ${entry.depth}</div>` +
              `<h2>设计稿（${files.length}）</h2>` +
              (files.length ? `<ul>${list}</ul>` : '<p class="empty">目录下没有 .ptr / .pen 文件</p>') +
              '<p><a href="/">← 项目列表</a></p>',
          ),
        );
        return;
      }

      send(404, layout('未找到', '<h1>404</h1><p><a href="/">返回</a></p>'));
    } catch (cause) {
      send(500, layout('错误', `<h1>500</h1><pre>${esc(cause instanceof Error ? cause.message : String(cause))}</pre>`));
    }
  };

  let bound: Awaited<ReturnType<typeof bindWithFallback>>;
  try {
    bound = await bindWithFallback({
      create: () => createHttpServer(handleHttp),
      nonce: instanceNonce,
      ...(opts.port === undefined ? {} : { requestedPort: opts.port }),
      ...(opts.bind === undefined ? {} : { bind: opts.bind }),
      ...(opts.quiet === true ? {} : { log: (line: string) => daemonLog(line) }),
    });
  } catch (cause) {
    // 起不来就不能把单实例锁留在地上：否则下一次启动会被「已在运行」挡住
    releaseLock();
    throw cause;
  }
  const httpServer = bound.server;
  port = bound.endpoint.port;
  endpoint = bound.endpoint;
  accessInfo = bound.access;

  const sock = socketPath();
  try {
    if (existsSync(sock)) unlinkSync(sock);
  } catch {
    /* ignore */
  }
  try {
    await new Promise<void>((resolve, reject) => {
      sockServer.once('error', reject);
      sockServer.listen(sock, () => {
        resolve();
      });
    });
  } catch (cause) {
    httpServer.close();
    releaseLock();
    throw cause;
  }

  /**
   * 生命周期策略：控制权在 agent 侧，人不需要管进程在不在。
   *
   * - 有 agent attach → 永远活着（agent 正在干活）。
   * - 没有 agent，但浏览器开着：
   *     · 还有项目 → 活着；项目归零 → 给前端 10s 倒计时自己走（服务端 emptyBrowserMs 兜底）。
   * - 没有 agent 也没有浏览器：
   *     · 还有手动 watch 的项目 → idleTimeoutMs 后关；
   *     · 一个项目都没有 → 立刻（emptyGraceMs）关。
   *
   * 修的是旧逻辑的真 bug：旧代码只在「项目全部 idle」时计数，自动拉起的 daemon
   * 又写死 `--idle 1h`，于是浏览器早就关了、进程还能挂一小时。
   */
  const idleTimer = setInterval(() => {
    const now = Date.now();
    const projects = registry.all().length;
    const agents = agentCount();
    // 浏览器还“在”的判据：活跃浏览器 SSE 连接（不看 HTTP 轮询间隔，避免后台标签页 60s 轮询被误判）
    const browsing = isBrowserActive(browserCount());

    let threshold: number;
    if (agents > 0) {
      idleSince = null;
      changes.prune();
      return;
    }
    if (browsing) {
      if (projects > 0) {
        idleSince = null;
        changes.prune();
        return;
      }
      // 有过项目 → 是收工（前端 10s 倒计时会先关）；从未有过 → 人在等 agent 接入，别催
      threshold = everHadProjects ? emptyBrowserMs : manualEmptyMs;
    } else {
      threshold = projects > 0 ? idleTimeoutMs : emptyGraceMs;
    }

    idleSince = idleSince ?? now;
    if (now - idleSince >= threshold) {
      void shutdown(projects > 0 ? 'idle' : '无项目');
    }
    changes.prune(); // 顺带清理过期变更记录，避免长驻 daemon 下 Map 无限增长
  }, idleCheckMs);
  idleTimer.unref();

  /**
   * 关停：幂等且**可等待**。
   * 已经在关停中时必须返回同一个 Promise —— 否则 `close()` 会立刻 resolve，
   * 调用方以为锁已释放，紧接着 `startDaemon` 就撞上「已在运行」。
   * （v0.6.0 的 release 测试里就是这么连环挂的：idle 关停还在飞，close() 先返回了。）
   */
  /** 关闭一个 net.Server，并给在途连接一个上限；超时就直接销毁，不让 shutdown 卡住锁（R2） */
  function closeControlServer(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      let settled = false;
      const done = (): void => {
        if (settled) return;
        settled = true;
        resolve();
      };
      const timer = setTimeout(() => {
        for (const client of controlClients) client.destroy();
        done();
      }, ms);
      timer.unref?.();
      sockServer.close(() => {
        clearTimeout(timer);
        done();
      });
    });
  }

  function shutdown(reason: string): Promise<void> {
    if (closingPromise !== null) return closingPromise;
    closing = true;
    closingPromise = (async () => {
      try {
        if (!opts.quiet) daemonLog(`退出（${reason}）`);
        clearInterval(idleTimer);
        if (registryTimer !== null) clearTimeout(registryTimer);
        for (const timer of autoDetachTimers.values()) clearTimeout(timer);
        autoDetachTimers.clear();
        // 先告诉开着的页面「要关了」，前端才能把状态停留在一个说得通的画面上（而不是网络错误）
        for (const client of registryClients) {
          try {
            client.write(`event: shutdown\ndata: ${JSON.stringify({ reason, at: Date.now() })}\n\n`);
            client.end();
          } catch {
            /* 已断开 */
          }
        }
        registryClients.clear();
        // end() 而非 destroy()：已排队的 shutdown 响应仍会发完，再关闭各 agent attach
        for (const client of controlClients) client.end();
        // 任何一步抛错都不能跳过 finally 里的 releaseLock：否则会留锁挂死
        try {
          await watchers.closeAll();
        } catch (cause) {
          daemonLog(`关闭文件监听失败：${cause instanceof Error ? cause.message : String(cause)}`);
        }
        await closeControlServer(2000);
        controlClients.clear();
        // HTTP/2 不适用；HTTP/1 的 SSE 是活跃连接，close() 本身不会结束它们
        const httpClosed = new Promise<void>((resolve) => httpServer.close(() => resolve()));
        httpServer.closeAllConnections();
        await Promise.race([
          httpClosed,
          new Promise<void>((resolve) => {
            const timer = setTimeout(resolve, 2000);
            timer.unref?.();
          }),
        ]);
      } catch (cause) {
        daemonLog(`退出时出错：${cause instanceof Error ? cause.message : String(cause)}`);
      } finally {
        releaseLock();
        process.off('uncaughtException', onUncaught);
        process.off('unhandledRejection', onUnhandled);
      }
    })();
    return closingPromise;
  }

  // 进程级兜底（R2）：未捕获异常/未处理拒绝 → 记日志 → 优雅关停（释锁）→ 非零退出
  const onFatal = (kind: string, cause: unknown): void => {
    daemonLog(`${kind}：${cause instanceof Error ? (cause.stack ?? cause.message) : String(cause)}`);
    const hard = setTimeout(() => process.exit(1), 2000);
    hard.unref?.();
    void shutdown(kind).finally(() => process.exit(1));
  };
  const onUncaught = (cause: unknown): void => onFatal('uncaughtException', cause);
  const onUnhandled = (cause: unknown): void => onFatal('unhandledRejection', cause);
  process.on('uncaughtException', onUncaught);
  process.on('unhandledRejection', onUnhandled);

  return { port, pid: process.pid, close: () => shutdown('close'), registry, access: accessInfo ?? {
    url: `http://localhost:${port}/`,
    host: 'localhost',
    bind: 'loopback',
    windows: 'skipped',
    jumped: false,
    requestedPort: opts.port ?? DEFAULT_PORT,
    attempts: [],
  } };
}
