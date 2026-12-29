import chokidar, { type FSWatcher } from 'chokidar';
import { extname, relative, sep } from 'node:path';
import { DESIGN_EXT } from './registry.js';

/**
 * 按需文件监听：正在查看的文件有浏览器 SSE 连接时才 watch（引用计数）。
 * 注册表另有 design 目录监听：chokidar 按目录排除规则与深度过滤，
 * 不把 node_modules / .git 等无关目录纳入 watch，避免耗尽 inotify 配额。
 */

const IGNORED_DIRS = new Set(['node_modules', '.git', 'dist', 'build', '.next', 'target', '.venv', 'venv', '__pycache__']);

export interface DesignWatchHandle {
  /** 初次扫描完成，可以开始断言后续文件变更 */
  ready: Promise<void>;
  close(): Promise<void>;
}

/** 目录监听的事件种类：change 只更新单份稿的时间戳，add/unlink 会改变列表本身 */
type DesignChangeKind = 'add' | 'change' | 'unlink';

type DesignListener = (absPath: string, kind: DesignChangeKind) => void;

interface DesignWatchEntry extends DesignWatchHandle {
  depth: number;
  /** 当前这一代 watcher（诊断与测试用；重建后会换成新实例） */
  currentWatcher(): FSWatcher | null;
}

type ChangeListener = (absPath: string) => void;

/** 与 Registry.listDesigns 同一套列举边界：隐藏项、构建目录、深度、扩展名 */
function designIgnored(root: string, depth: number, path: string, stats?: { isDirectory(): boolean }): boolean {
  if (path === root) return false;
  const parts = relative(root, path).split(sep).filter(Boolean);
  if (parts.length === 0) return false;
  if (parts.some((part) => part.startsWith('.') || IGNORED_DIRS.has(part))) return true;
  // 目录层级与文件层级不同：depth=1 时允许 nested/x.ptr（文件路径两段），
  // 但不递归进 nested/deep/（目录路径两段）。
  const maxParts = stats?.isDirectory() === true ? depth : depth + 1;
  if (parts.length > maxParts) return true;
  if (stats?.isDirectory() === true) return false;
  // chokidar 会对已允许的目录再以 stats=undefined 复查；此时无扩展名仍可能是目录，不能忽略。
  // 普通文件由下面的 add/unlink 监听器再次按扩展名过滤。
  if (stats === undefined && extname(path) === '') return false;
  return !DESIGN_EXT.has(extname(path).toLowerCase());
}

interface Entry {
  watcher: FSWatcher;
  refs: number;
  listeners: Set<ChangeListener>;
}

export interface WatchManagerOptions {
  /** 监听出错只记日志，不把错误抛给进程（EventEmitter 无 error 监听会直接抛） */
  log?: (line: string) => void;
}

export class WatchManager {
  private readonly entries = new Map<string, Entry>();
  private readonly designs = new Map<string, DesignWatchEntry>();
  private readonly log: (line: string) => void;

  constructor(opts: WatchManagerOptions = {}) {
    this.log = opts.log ?? ((): void => {});
  }

  /** 取得对某文件的监听；返回释放函数 */
  acquire(absPath: string, onChange: ChangeListener): () => void {
    let entry = this.entries.get(absPath);
    if (!entry) {
      const watcher = chokidar.watch(absPath, {
        ignoreInitial: true,
        awaitWriteFinish: { stabilityThreshold: 80, pollInterval: 20 },
        persistent: true,
      });
      const listeners = new Set<ChangeListener>();
      const created: Entry = { watcher, refs: 0, listeners };
      watcher.on('change', () => {
        for (const cb of created.listeners) cb(absPath);
      });
      // 监听的文件可能还不存在（同名笔记、预设文件）：创建时也要通知
      watcher.on('add', () => {
        for (const cb of created.listeners) cb(absPath);
      });
      watcher.on('unlink', () => {
        for (const cb of created.listeners) cb(absPath);
      });
      // 没有 error 监听时 EventEmitter 会抛未捕获异常，一次 inotify 抖动就能打死 daemon
      watcher.on('error', (err) => {
        this.log(`文件监听出错（${absPath}）：${err instanceof Error ? err.message : String(err)}`);
      });
      entry = created;
      this.entries.set(absPath, entry);
    }
    entry.refs += 1;
    entry.listeners.add(onChange);

    let released = false;
    return () => {
      if (released) return;
      released = true;
      const cur = this.entries.get(absPath);
      if (!cur) return;
      cur.listeners.delete(onChange);
      cur.refs -= 1;
      if (cur.refs <= 0) {
        this.entries.delete(absPath);
        void cur.watcher.close().catch(() => {
          /* 关闭失败不影响其余监听 */
        });
      }
    };
  }

  /** 当前被监听的文件数（诊断用） */
  size(): number {
    return this.entries.size;
  }

  /**
   * 项目设计稿目录监听：仅 .ptr / .pen 的 add / change / unlink 会触发，且遵守项目扫描深度。
   * 相同 root + depth 重复调用复用同一 watcher（监听器只保留第一个，同一目录挂多个项目名时
   * 由调用方在回调里自行 fan-out）；depth 变化时重建。
   */
  watchDesigns(root: string, depth: number, onChange: DesignListener): DesignWatchHandle {
    const existing = this.designs.get(root);
    if (existing?.depth === depth) return existing;
    if (existing) void existing.close();

    let closed = false;
    let current: FSWatcher | null = null;
    let rebuildTimer: NodeJS.Timeout | null = null;
    let readyResolve: () => void = () => {};
    const ready = new Promise<void>((resolve) => {
      readyResolve = resolve;
    });
    let readyDone = false;
    const markReady = (): void => {
      if (readyDone) return;
      readyDone = true;
      readyResolve();
    };
    const onDesignChange = (kind: DesignChangeKind, file: string): void => {
      if (DESIGN_EXT.has(extname(file).toLowerCase())) onChange(file, kind);
    };

    const attach = (): void => {
      const watcher = chokidar.watch(root, {
        ignoreInitial: true,
        ignored: (path, stats) => designIgnored(root, depth, path, stats),
        awaitWriteFinish: { stabilityThreshold: 80, pollInterval: 20 },
        persistent: true,
      });
      current = watcher;
      watcher.once('ready', markReady);
      watcher.on('add', (file) => onDesignChange('add', file));
      // change 也订阅：改一份已存在的稿不会增删文件，但列表的时间戳得跟着走
      watcher.on('change', (file) => onDesignChange('change', file));
      watcher.on('unlink', (file) => onDesignChange('unlink', file));
      // 目录消失：路径不是设计稿，按「列表变了」上报
      watcher.on('unlinkDir', (dir) => onChange(dir, 'unlink'));
      // error 必须挂监听；收到后记日志并重建（保留监听者，不再静默地永久停掉热重载）
      watcher.on('error', (err) => {
        if (closed) return;
        this.log(`目录监听出错（${root}）：${err instanceof Error ? err.message : String(err)}，1s 后重建`);
        if (current === watcher) current = null;
        void watcher.close().catch(() => {
          /* 旧实例关不掉也不影响重建 */
        });
        if (rebuildTimer !== null) return;
        rebuildTimer = setTimeout(() => {
          rebuildTimer = null;
          if (!closed) attach();
        }, 1000);
        rebuildTimer.unref?.();
      });
    };
    attach();

    const handle: DesignWatchEntry = {
      depth,
      ready,
      currentWatcher: () => current,
      close: async () => {
        if (closed) return;
        closed = true;
        if (rebuildTimer !== null) {
          clearTimeout(rebuildTimer);
          rebuildTimer = null;
        }
        if (this.designs.get(root) === handle) this.designs.delete(root);
        const watcher = current;
        current = null;
        if (watcher !== null) {
          await watcher.close().catch(() => {
            /* 关闭失败不影响其余 */
          });
        }
      },
    };
    this.designs.set(root, handle);
    return handle;
  }

  unwatchDesigns(root: string): void {
    void this.designs.get(root)?.close();
  }

  async closeAll(): Promise<void> {
    const all = [...this.entries.values()];
    this.entries.clear();
    await Promise.all(all.map((e) => e.watcher.close()));
    await Promise.all([...this.designs.values()].map((d) => d.close()));
  }
}
