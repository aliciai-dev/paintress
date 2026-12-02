import { copyFileSync, mkdtempSync, readFileSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { isDirectExecution, parseArgv, main, UnknownFlagError } from '../src/cli.js';
import { findBrowser } from '../src/shot/screenshot.js';

describe('版本输出', () => {
  it('--version / -v / version 都打印包版本', async () => {
    const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
    for (const arg of ['--version', '-v', 'version']) {
      const out: string[] = [];
      const log = vi.spyOn(console, 'log').mockImplementation((v: unknown) => void out.push(String(v)));
      const code = await main([arg]);
      log.mockRestore();
      expect(code).toBe(0);
      expect(out.join('')).toBe(`paintress ${pkg.version}`);
    }
  });
});

describe('parseArgv', () => {
  it('子命令 + 位置参数', () => {
    expect(parseArgv(['get', 'a.pen', 'title'])).toEqual({
      cmd: 'get',
      positionals: ['a.pen', 'title'],
      flags: {},
    });
  });

  it('字符串标志吃掉下一个 token', () => {
    expect(parseArgv(['query', 'a.pen', '--type', 'text'])?.flags).toEqual({ type: 'text' });
  });

  it('布尔标志不吃 token', () => {
    expect(parseArgv(['query', 'a.pen', '--reusable', 'x'])?.positionals).toEqual(['a.pen', 'x']);
  });

  it('dry-run 在客户端名前仍是布尔值，不吞位置参数', () => {
    expect(parseArgv(['install', '--dry-run', 'pi'])).toEqual({
      cmd: 'install',
      positionals: ['pi'],
      flags: { 'dry-run': true },
    });
  });

  it('apply 是布尔标志，不吞后面的设计稿路径', () => {
    expect(parseArgv(['establish', '--apply', 'a.ptr'])).toEqual({
      cmd: 'establish',
      positionals: ['a.ptr'],
      flags: { apply: true },
    });
  });

  it('未知标志抛错，并带上该看哪条命令的帮助', () => {
    expect(() => parseArgv(['query', 'a.pen', '--bogus'])).toThrow(UnknownFlagError);
    try {
      parseArgv(['query', 'a.pen', '--bogus']);
    } catch (cause) {
      expect((cause as UnknownFlagError).flag).toBe('bogus');
      expect((cause as UnknownFlagError).cmd).toBe('query');
    }
    // 子动作优先：`preset set … --bogus` 应该指向 `preset set`，不是光秃的 preset
    try {
      parseArgv(['preset', 'set', 'design/', 'k', 'color', '#fff', '--bogus']);
    } catch (cause) {
      expect((cause as UnknownFlagError).cmd).toBe('preset set');
    }
  });

  it('空参数返回 null', () => {
    expect(parseArgv([])).toBeNull();
  });
});

describe('bin 直接执行判定', () => {
  it('npm 的 bin 符号链接指向当前模块 → true', () => {
    const dir = mkdtempSync(join(tmpdir(), 'paintress-bin-'));
    const link = join(dir, 'paintress');
    symlinkSync(fileURLToPath(new URL('../src/cli.ts', import.meta.url)), link);
    try {
      expect(isDirectExecution(link)).toBe(true);
      expect(isDirectExecution(join(dir, 'missing.js'))).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('main 冒烟（临时副本）', () => {
  let tmp: string;
  let file: string;
  let log: ReturnType<typeof vi.spyOn>;

  beforeAll(() => {
    tmp = mkdtempSync(join(tmpdir(), 'paintress-cli-'));
    file = join(tmp, 'w.pen');
    copyFileSync(join(import.meta.dirname, 'fixtures/basic.pen'), file);
    log = vi.spyOn(console, 'log').mockImplementation(() => {});
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterAll(() => {
    log.mockRestore();
    rmSync(tmp, { recursive: true, force: true });
  });

  it('get 输出节点 JSON，退出码 0', async () => {
    const code = await main(['get', file, 'title']);
    expect(code).toBe(0);
    const printed = log.mock.calls.at(-1)?.[0] as string;
    const node = JSON.parse(printed) as { node: { id: string; content: string } };
    expect(node['node']).toMatchObject({ id: 'title', content: 'Paintress' });
  });

  it('update 落盘，get 复读一致', async () => {
    expect(await main(['update', file, 'title', '{"content":"CLI 改的"}'])).toBe(0);
    expect(await main(['get', file, 'title'])).toBe(0);
    const printed = log.mock.calls.at(-1)?.[0] as string;
    expect(JSON.parse(printed)['node']).toMatchObject({ content: 'CLI 改的' });
    // 磁盘上真的变了
    const onDisk = JSON.parse(readFileSync(file, 'utf8')) as { children: { children: { id: string; content: string }[] }[] };
    const title = onDisk.children[0]?.children.find((c) => c.id === 'title');
    expect(title?.content).toBe('CLI 改的');
  });

  it('错误路径：退出码 1', async () => {
    expect(await main(['get', file, '没有这个'])).toBe(1);
    expect(await main(['bogus-cmd', file])).toBe(2);
    expect(await main([])).toBe(2);
  });

  (findBrowser() !== null ? it : it.skip)('shot --scale 接受小数倍率', async () => {
    const out = join(tmp, 'fractional.png');
    expect(await main(['shot', file, out, '--scale', '0.5'])).toBe(0);
    const printed = log.mock.calls.at(-1)?.[0] as string;
    expect(JSON.parse(printed)['scale']).toBe(0.5);
  }, 60_000);

  it('shot --board 缺值时明确报错，不静默截整张画布', async () => {
    const code = await main(['shot', file, join(tmp, 'missing-board.png'), '--board']);
    expect(code).toBe(1);
    const errors = console.error as unknown as { mock: { calls: unknown[][] } };
    expect(String(errors.mock.calls.at(-1)?.[0])).toContain('--board 需要画板 id 或 name');
  });

  it('watch 参数齐全时进入实际流程（不再误报用法）', async () => {
    const errs = (console.error as unknown as { mock: { calls: unknown[][] } }).mock.calls.map((c) => String(c[0])).join('\n');
    const code = await main(['watch', 'demo', '/tmp/whatever']);
    expect(errs).not.toContain('用法：paintress watch');
    // 无 daemon 时应为连接错误（1），而非用法错误（2）
    expect([0, 1]).toContain(code);
  });

  it('preset remove 缺 key 时明确报用法，不静默成功', async () => {
    expect(await main(['preset', 'remove', tmp])).toBe(1);
    const errors = console.error as unknown as { mock: { calls: unknown[][] } };
    expect(String(errors.mock.calls.at(-1)?.[0])).toContain('paintress preset remove <dir> <key...>');
  });

  it('preset remove 接受任意多个 key，不在第四个截断', async () => {
    const tokens = ['review-a', 'review-b', 'review-c', 'review-d'].map((key) => ({ key, type: 'color', value: '#123456' }));
    expect(await main(['preset', 'set', tmp, JSON.stringify(tokens)])).toBe(0);
    expect(await main(['preset', 'remove', tmp, 'review-a', 'review-b', 'review-c', 'review-d'])).toBe(0);
    const printed = log.mock.calls.at(-1)?.[0] as string;
    const payload = JSON.parse(printed) as { changed: { key: string }[]; count: number };
    expect(payload.count).toBe(4);
    expect(payload.changed.map((item) => item.key)).toEqual(['review-a', 'review-b', 'review-c', 'review-d']);
  });

  it('attach/unwatch 同理：缺参数才报用法', async () => {
    expect(await main(['attach'])).toBe(1);
    expect(await main(['unwatch'])).toBe(1);
  });
});

describe('拉取式帮助（--help / help）', () => {
  const run = async (argv: string[]): Promise<{ code: number; out: string; err: string }> => {
    const out: string[] = [];
    const err: string[] = [];
    const log = vi.spyOn(console, 'log').mockImplementation((v: unknown) => void out.push(String(v)));
    const error = vi.spyOn(console, 'error').mockImplementation((v: unknown) => void err.push(String(v)));
    try {
      const code = await main(argv);
      return { code, out: out.join('\n'), err: err.join('\n') };
    } finally {
      log.mockRestore();
      error.mockRestore();
    }
  };

  it('paintress help：总览列出顶层命令，退出 0', async () => {
    const res = await run(['help']);
    expect(res.code).toBe(0);
    expect(res.out).toContain('paintress <command>');
    expect(res.out).toContain('preset');
    expect(res.out).toContain('shot');
    // 总览只列一级命令，不把子动作铺开
    expect(res.out).not.toContain('preset set');
  });

  it('子命令 --help 打出自己的块，退出 0', async () => {
    for (const argv of [
      ['preset', '--help'],
      ['preset', 'set', '--help'],
      ['insert', '--help'],
      ['new', '--help'],
    ]) {
      const res = await run(argv);
      expect(res.code, argv.join(' ')).toBe(0);
      expect(res.out, argv.join(' ')).toContain('usage:');
    }
    const setHelp = await run(['preset', 'set', '--help']);
    // 两种形态都要在帮助里，否则 agent 还是得猜位置参数顺序
    expect(setHelp.out).toContain('<key> <color|radius|spacing|fontSize|font> <value>');
    expect(setHelp.out).toContain('<tokens-json>');
  });

  it('位置参数不干扰定位：query a.pen --help 看的是 query', async () => {
    const res = await run(['query', 'a.pen', '--help']);
    expect(res.code).toBe(0);
    expect(res.out).toContain('paintress query');
    expect(res.out).not.toContain('paintress new');
  });

  it('未知标志：打该命令的用法，退出 2', async () => {
    const res = await run(['query', 'a.pen', '--nope']);
    expect(res.code).toBe(2);
    expect(res.err).toContain('未知标志：--nope');
    expect(res.err).toContain('paintress query');
  });

  it('未知命令的帮助：明说没有这条命令，退出 2', async () => {
    const res = await run(['help', 'nonsense']);
    expect(res.code).toBe(2);
    expect(res.out).toContain('没有这条命令');
  });
});
