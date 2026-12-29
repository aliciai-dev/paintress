import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WatchManager } from '../src/web/watcher.js';

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await delay(20);
  }
  expect(predicate()).toBe(true);
}

describe('设计稿目录监听', () => {
  let root: string;
  let manager: WatchManager;
  let events: string[];

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paintress-design-watch-'));
    manager = new WatchManager();
    events = [];
  });

  afterEach(async () => {
    await manager.closeAll();
    rmSync(root, { recursive: true, force: true });
  });

  it('只推 .ptr/.pen 的新增，不因普通文件改动刷新', async () => {
    await manager.watchDesigns(root, 3, (file) => events.push(file)).ready;
    writeFileSync(join(root, 'notes.txt'), 'not a design');
    await delay(250);
    expect(events).toEqual([]);

    writeFileSync(join(root, 'new.ptr'), '{}');
    await waitFor(() => events.some((file) => file.endsWith('new.ptr')));
  });

  it('改一份已存在的稿推 change（带 kind），新增推 add', async () => {
    const target = join(root, 'existing.ptr');
    writeFileSync(target, '{}');
    const kinds: string[] = [];
    await manager.watchDesigns(root, 3, (file, kind) => kinds.push(`${kind}:${file.split('/').pop()}`)).ready;

    // 只改内容：列表没变，但时间戳得跟着走（侧栏的「刚刚」靠它）
    writeFileSync(target, '{"version":"2.22"}');
    await waitFor(() => kinds.includes('change:existing.ptr'));

    writeFileSync(join(root, 'fresh.pen'), '{}');
    await waitFor(() => kinds.includes('add:fresh.pen'));
  });

  it('跳过隐藏/构建目录，遵守项目扫描深度', async () => {
    mkdirSync(join(root, 'node_modules/pkg'), { recursive: true });
    mkdirSync(join(root, 'nested/deep'), { recursive: true });
    await manager.watchDesigns(root, 1, (file) => events.push(file)).ready;
    writeFileSync(join(root, 'node_modules/pkg/ignored.ptr'), '{}');
    writeFileSync(join(root, 'nested/deep/too-deep.ptr'), '{}');
    await delay(250);
    expect(events).toEqual([]);

    writeFileSync(join(root, 'nested/allowed.pen'), '{}');
    await waitFor(() => events.some((file) => file.endsWith('allowed.pen')));
  });
});

describe('watcher 出错不杀进程（R1）', () => {
  let root: string;
  let manager: WatchManager;

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'paintress-watch-err-'));
  });

  afterEach(async () => {
    await manager.closeAll();
    rmSync(root, { recursive: true, force: true });
  });

  it('acquire 的 watcher 收到 error 只记日志，不抛未捕获异常', async () => {
    const logs: string[] = [];
    manager = new WatchManager({ log: (line) => logs.push(line) });
    const target = join(root, 'a.ptr');
    writeFileSync(target, '{}');
    const release = manager.acquire(target, () => {});
    // SAFETY: 测试通过私有表拿到真实 chokidar 实例来注入一次 error 事件
    const entries = (manager as unknown as { entries: Map<string, { watcher: { emit(event: string, err: unknown): void } }> }).entries;
    const watcher = entries.get(target)?.watcher;
    expect(watcher).toBeDefined();
    expect(() => watcher!.emit('error', new Error('boom'))).not.toThrow();
    expect(logs.some((line) => line.includes('文件监听出错'))).toBe(true);
    release();
  });

  it('watchDesigns 收到 error 后重建，后续新增仍会推送', async () => {
    const logs: string[] = [];
    const events: string[] = [];
    manager = new WatchManager({ log: (line) => logs.push(line) });
    const handle = manager.watchDesigns(root, 3, (file) => events.push(file));
    await handle.ready;
    // SAFETY: 测试通过私有表拿到该 root 的 handle（带 currentWatcher 诊断入口）来注入 error
    const designs = (manager as unknown as { designs: Map<string, { currentWatcher(): { emit(event: string, err: unknown): void } | null }> }).designs;
    const watcher = designs.get(root)?.currentWatcher();
    expect(watcher).toBeDefined();
    watcher!.emit('error', new Error('boom'));
    expect(logs.some((line) => line.includes('目录监听出错'))).toBe(true);
    await delay(1300); // 重建窗口 1s
    writeFileSync(join(root, 'after.ptr'), '{}');
    await waitFor(() => events.some((file) => file.endsWith('after.ptr')));
  });
});
