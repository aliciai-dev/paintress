import {
  closeSync, copyFileSync, fsyncSync, linkSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync,
  statSync, unlinkSync, writeSync,
} from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { VERSION } from '../shared/version.js';
import { basename, dirname, join, resolve } from 'node:path';
import { DocumentRootSchema, X_PAINTRESS_KEY, PTR_SPEC_VERSION, type PenDocument } from '../schema/index.js';
import { validateDoc, type ValidationResult } from './validate.js';

export type DocFlavor = 'pen' | 'ptr';

export interface LoadedDoc {
  doc: PenDocument;
  flavor: DocFlavor;
  /** 读入时的 mtime（ms）。保存时传入以防并发覆盖。 */
  mtimeMs: number;
  /** 结构校验 + 语义警告 */
  validation: ValidationResult;
}

const GENERATOR = `paintress/${VERSION}`;

export class FileChangedError extends Error {
  /**
   * @param attempts 已经尝试过的次数（含第一次）。给定时按「重试后仍冲突」措词，
   *   文案里必须留下一步：同文件只允许一个写者，冲突是可重试的。
   */
  constructor(public readonly path: string, opts: { attempts?: number } = {}) {
    const retried = opts.attempts !== undefined && opts.attempts > 1;
    super(
      retried
        ? `文件在读入后被其他程序修改，已重试 ${opts.attempts} 次仍拒绝覆盖：${path}\n另一个进程正在写同一份文件（同文件只允许一个写者）；稍后重试一次。`
        : `文件在读入后被其他程序修改，拒绝覆盖：${path}\n另一个进程刚写过它（同文件只允许一个写者）；重试一次即可。`,
    );
    this.name = 'FileChangedError';
  }
}

export interface RetryOptions {
  /** 总尝试次数（含第一次）；默认 3 */
  attempts?: number;
  /** 每次重试前的随机抖动上限（ms）；默认 20 */
  jitterMs?: number;
}

/** 同步睡眠：写路径全同步，改成异步会把 project.ts / album.ts / CLI 一并变 Promise */
function sleepSync(ms: number): void {
  if (ms <= 0) return;
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
  } catch {
    /* 环境不支持 SharedArrayBuffer：不睡，直接重试 */
  }
}

/**
 * 单文件写冲突重试：闭包必须自己重新 loadDoc，重试才有意义（这里不缓存任何文档）。
 * 只重试 FileChangedError —— 校验失败之类的错误照原样立刻上抛。
 */
export function retryOnFileChange<T>(fn: () => T, opts: RetryOptions = {}): T {
  const attempts = Math.max(1, Math.floor(opts.attempts ?? 3));
  const jitter = Math.max(0, Math.floor(opts.jitterMs ?? 20));
  let last: FileChangedError | null = null;
  for (let i = 0; i < attempts; i++) {
    try {
      return fn();
    } catch (cause) {
      if (!(cause instanceof FileChangedError)) throw cause;
      last = cause;
      if (i + 1 < attempts) sleepSync(1 + Math.floor(Math.random() * jitter));
    }
  }
  throw new FileChangedError(last?.path ?? '', { attempts });
}

/** 探测格式风味：.ptr 扩展名或含 x-paintress 键 → ptr */
function detectFlavor(path: string, raw: Record<string, unknown>): DocFlavor {
  if (path.endsWith('.ptr')) return 'ptr';
  if (X_PAINTRESS_KEY in raw) return 'ptr';
  return 'pen';
}

/** 读入并校验。JSON 语法错误与结构错误直接抛出（带文件上下文）；语义问题进 validation.warnings。 */
export function loadDoc(path: string): LoadedDoc {
  const text = readFileSync(path, 'utf8');
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (cause) {
    throw new Error(`JSON 解析失败（${path}）：${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`文档根必须是对象：${path}`);
  }
  const root = DocumentRootSchema.safeParse(raw);
  if (!root.success) {
    const lines = root.error.issues.map((issue) => {
      const where = issue.path.length > 0 ? issue.path.map(String).join('/') : '<root>';
      return `  ${where}: ${issue.message}`;
    });
    throw new Error(`文档结构不合法（${path}）：\n${lines.join('\n')}`);
  }
  // SAFETY: 根形状已过 DocumentRootSchema；节点级结构违规不阻断读取，记入 validation.errors，写路径会拦（S2）
  const doc = root.data as unknown as PenDocument;
  const mtimeMs = statSync(path).mtimeMs;
  return {
    doc,
    flavor: detectFlavor(path, raw as Record<string, unknown>),
    mtimeMs,
    validation: validateDoc(doc),
  };
}

export interface SaveOptions {
  /** 期望的文件 mtime（来自 loadDoc）。不一致则抛 FileChangedError */
  expectedMtimeMs?: number;
  /** 只创建新文件：目标已存在时拒绝（用于 paintress_new 的跨进程覆盖保护） */
  createOnly?: boolean;
  /** 备份目录；默认 PAINTRESS_HOME/backups/<时间戳>/<路径 hash> */
  backupDir?: string;
  /** 覆盖默认风味推断（如另存为 .ptr） */
  flavor?: DocFlavor;
  /** 备份失败等非致命问题（不阻断写入，但不静默吞掉） */
  warn?: (message: string) => void;
}

/** 备份根目录：跟 PAINTRESS_HOME 走（默认 ~/.paintress），不再用会重启丢失且同名互盖的 /tmp */
export function backupRoot(): string {
  return join(process.env['PAINTRESS_HOME'] ?? join(homedir(), '.paintress'), 'backups');
}

/** 备份保留份数：最多留最近 200 次保存的备份目录（D10） */
export const BACKUP_KEEP = 200;

/** 时间戳目录名：yyyyMMdd-HHmmss-SSS（字典序即时间序） */
function backupStamp(now: Date): string {
  const p = (n: number, w = 2): string => String(n).padStart(w, '0');
  return `${now.getUTCFullYear()}${p(now.getUTCMonth() + 1)}${p(now.getUTCDate())}-${p(now.getUTCHours())}${p(now.getUTCMinutes())}${p(now.getUTCSeconds())}-${p(now.getUTCMilliseconds(), 3)}`;
}

/** 同一路径稳定哈希：不同目录的同名文件（home.ptr）不再互相覆盖备份 */
function pathHash(path: string): string {
  return createHash('sha1').update(resolve(path)).digest('hex').slice(0, 8);
}

/** 按保留份数清理最旧的备份目录（尽力而为；失败不影响写入） */
function pruneBackups(root: string, keep: number): void {
  try {
    const dirs = readdirSync(root, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    if (dirs.length <= keep) return;
    for (const old of dirs.slice(0, dirs.length - keep)) {
      rmSync(join(root, old), { recursive: true, force: true });
    }
  } catch {
    /* 清理失败不影响写入 */
  }
}

/** 写入临时文件并 fsync：断电/崩溃后 rename 出来的文件不会是半条 */
function writeTempFsync(tmp: string, text: string): void {
  const fd = openSync(tmp, 'w');
  try {
    writeSync(fd, text, null, 'utf8');
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

/** rename 后对父目录 fsync（尽力而为；Windows 上打不开目录就忽略） */
function fsyncDir(dir: string): void {
  let fd: number | null = null;
  try {
    fd = openSync(dir, 'r');
    fsyncSync(fd);
  } catch {
    /* 尽力而为 */
  } finally {
    if (fd !== null) {
      try {
        closeSync(fd);
      } catch {
        /* ignore */
      }
    }
  }
}

/**
 * 原子保存：备份 → 临时文件 → fsync → rename。
 * flavor=ptr 时注入/刷新 x-paintress（spec=1 必填，见 format/spec.yaml §ptr）。
 */
export function saveDoc(path: string, doc: PenDocument, opts: SaveOptions = {}): number {
  if (opts.expectedMtimeMs !== undefined) {
    let current: number;
    try {
      current = statSync(path).mtimeMs;
    } catch {
      current = -1; // 目标不存在（新建文件），放行
    }
    if (current !== opts.expectedMtimeMs) throw new FileChangedError(path);
  }

  const flavor: DocFlavor = opts.flavor ?? (path.endsWith('.ptr') ? 'ptr' : 'pen');
  const out: Record<string, unknown> = { ...doc };
  if (flavor === 'ptr') {
    const prev = (out[X_PAINTRESS_KEY] ?? {}) as Record<string, unknown>;
    out[X_PAINTRESS_KEY] = {
      ...prev,
      spec: PTR_SPEC_VERSION,
      generator: GENERATOR,
      updated_at: new Date().toISOString(),
      ...(prev['created_at'] ? { created_at: prev['created_at'] } : { created_at: new Date().toISOString() }),
    };
  }

  // 备份已存在的目标：备份失败不阻断写入，但必须告知调用方（不再静默吞掉）
  try {
    statSync(path);
    const root = backupRoot();
    const dir = opts.backupDir ?? join(root, backupStamp(new Date()), pathHash(path));
    mkdirSync(dir, { recursive: true });
    copyFileSync(path, join(dir, basename(path)));
    if (opts.backupDir === undefined) pruneBackups(root, BACKUP_KEEP);
  } catch (cause) {
    // 目标不存在（新建）不需要备份；区分两者：stat 失败就是新建，其余算备份失败
    let exists = false;
    try {
      exists = statSync(path).isFile();
    } catch {
      exists = false;
    }
    if (exists) {
      opts.warn?.(`写前备份失败（${path}）：${cause instanceof Error ? cause.message : String(cause)}`);
    }
  }

  const text = JSON.stringify(out, null, 2);
  const tmp = join(dirname(path), `.${basename(path)}.tmp-${process.pid}`);
  writeTempFsync(tmp, text);
  if (opts.createOnly) {
    // link(2) 原子创建：即使另一个进程恰好在 existsSync 之后写入，也不会覆盖它。
    // 临时文件与目标同目录，文件系统支持硬链接；不先 touch 目标，避免留下空文件。
    try {
      linkSync(tmp, path);
    } catch (cause) {
      try {
        unlinkSync(tmp);
      } catch {
        /* 清理失败不影响原始错误 */
      }
      if ((cause as NodeJS.ErrnoException).code === 'EEXIST') {
        throw new Error(`文件已存在，拒绝覆盖：${path}`);
      }
      throw cause;
    }
    unlinkSync(tmp);
  } else {
    renameSync(tmp, path);
    fsyncDir(dirname(path));
  }
  return statSync(path).mtimeMs;
}

/** round-trip 序列化（不落盘）：用于 diff、快照与测试 */
export function serializeDoc(doc: PenDocument): string {
  return JSON.stringify(doc, null, 2);
}
