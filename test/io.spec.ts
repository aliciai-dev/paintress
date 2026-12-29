import { existsSync, readFileSync, writeFileSync, mkdirSync, readdirSync, rmSync, utimesSync } from 'node:fs';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { loadDoc, saveDoc, serializeDoc, FileChangedError, retryOnFileChange } from '../src/index.js';

const fixtures = join(import.meta.dirname, 'fixtures');
let tmp: string;

const prevHome = process.env['PAINTRESS_HOME'];
beforeAll(() => {
  tmp = mkdtempSync(join(tmpdir(), 'paintress-io-'));
  // 备份默认落 PAINTRESS_HOME：测试统一隔离到临时目录，不写用户的 ~/.paintress
  process.env['PAINTRESS_HOME'] = join(tmp, 'home');
});
afterAll(() => {
  if (prevHome === undefined) delete process.env['PAINTRESS_HOME'];
  else process.env['PAINTRESS_HOME'] = prevHome;
  rmSync(tmp, { recursive: true, force: true });
});

describe('loadDoc', () => {
  it('basic.pen：pen 风味，校验通过，无错误', () => {
    const loaded = loadDoc(join(fixtures, 'basic.pen'));
    expect(loaded.flavor).toBe('pen');
    expect(loaded.validation.ok).toBe(true);
    expect(loaded.validation.errors).toEqual([]);
    expect(loaded.validation.warnings).toEqual([]);
  });

  it('unknown.pen：未知类型保留为 warning，不丢数据', () => {
    const loaded = loadDoc(join(fixtures, 'unknown.pen'));
    expect(loaded.validation.ok).toBe(true);
    const msgs = loaded.validation.warnings.map((w) => w.message);
    expect(msgs.some((m) => m.includes('hologram'))).toBe(true);
    // 未知 $ghost 变量也应出 warning
    expect(msgs.some((m) => m.includes('$ghost'))).toBe(true);
    // 子树仍在
    const host = loaded.doc.children[0] as Record<string, unknown>;
    const kids = host['children'] as Record<string, unknown>[];
    expect(kids[0]?.['type']).toBe('hologram');
    expect(kids[0]?.['intensity']).toBe(7); // 未知字段透传
  });

  it('JSON 语法错误：报错带文件路径', () => {
    const bad = join(tmp, 'bad.pen');
    writeFileSync(bad, '{ not json', 'utf8');
    expect(() => loadDoc(bad)).toThrow(/JSON 解析失败/);
  });

  it('ref.pen：正常解析，无悬空 ref 警告', () => {
    const loaded = loadDoc(join(fixtures, 'ref.pen'));
    expect(loaded.validation.warnings).toEqual([]);
  });
});

describe('round-trip', () => {
  it('serializeDoc(parse(f)) 与 reparse(f) 深度相等', () => {
    for (const name of ['basic.pen', 'ref.pen', 'unknown.pen']) {
      const text = readFileSync(join(fixtures, name), 'utf8');
      const loaded = loadDoc(join(fixtures, name));
      expect(JSON.parse(serializeDoc(loaded.doc)), name).toEqual(JSON.parse(text));
    }
  });

  it('save 后再 load：字节级稳定', () => {
    const dst = join(tmp, 'rt.pen');
    const loaded = loadDoc(join(fixtures, 'basic.pen'));
    saveDoc(dst, loaded.doc, { flavor: 'pen' });
    const first = readFileSync(dst, 'utf8');
    const reloaded = loadDoc(dst);
    saveDoc(dst, reloaded.doc, { flavor: 'pen', expectedMtimeMs: reloaded.mtimeMs });
    expect(readFileSync(dst, 'utf8')).toBe(first);
  });
});

describe('saveDoc：ptr 风味与安全', () => {
  it('另存为 .ptr：注入 x-paintress.spec=1', () => {
    const dst = join(tmp, 'out.ptr');
    const loaded = loadDoc(join(fixtures, 'basic.pen'));
    saveDoc(dst, loaded.doc, { flavor: 'ptr' });
    const saved = JSON.parse(readFileSync(dst, 'utf8')) as Record<string, unknown>;
    const ext = saved['x-paintress'] as Record<string, unknown>;
    expect(ext['spec']).toBe('1');
    expect(typeof ext['updated_at']).toBe('string');
  });

  it('mtime 防覆盖：读入后文件被改动 → FileChangedError', () => {
    const dst = join(tmp, 'guard.pen');
    const loaded = loadDoc(join(fixtures, 'basic.pen'));
    saveDoc(dst, loaded.doc, { flavor: 'pen' });
    const reloaded = loadDoc(dst);
    // 模拟外部修改：触碰 mtime
    const now = new Date(Date.now() + 2000);
    utimesSync(dst, now, now);
    expect(() => saveDoc(dst, reloaded.doc, { flavor: 'pen', expectedMtimeMs: reloaded.mtimeMs })).toThrow(FileChangedError);
  });

  it('createOnly：新建成功；已存在时不覆盖且不丢原文件', () => {
    const dst = join(tmp, 'create-only.ptr');
    const loaded = loadDoc(join(fixtures, 'basic.pen'));
    saveDoc(dst, loaded.doc, { flavor: 'ptr', createOnly: true });
    const before = readFileSync(dst, 'utf8');
    const changed = structuredClone(loaded.doc);
    changed.variables = {};
    expect(() => saveDoc(dst, changed, { flavor: 'ptr', createOnly: true })).toThrow(/已存在/);
    expect(readFileSync(dst, 'utf8')).toBe(before);
  });

  it('备份先行：覆盖前旧内容落备份目录', () => {
    const dir = join(tmp, 'backups');
    mkdirSync(dir, { recursive: true });
    const dst = join(tmp, 'backed.pen');
    const loaded = loadDoc(join(fixtures, 'basic.pen'));
    saveDoc(dst, loaded.doc, { flavor: 'pen' });
    const original = readFileSync(dst, 'utf8');
    const reloaded = loadDoc(dst);
    reloaded.doc.variables = undefined;
    saveDoc(dst, reloaded.doc, { flavor: 'pen', expectedMtimeMs: reloaded.mtimeMs, backupDir: dir });
    expect(readFileSync(join(dir, 'backed.pen'), 'utf8')).toBe(original);
  });
});

describe('写冲突重试（retryOnFileChange）', () => {
  /** 把 mtime 往前推，模拟「另一个进程刚写过」 */
  const touch = (path: string): void => {
    const next = new Date(Date.now() + 2000);
    utimesSync(path, next, next);
  };

  it('别的进程插在 load 与 save 之间：重试后两边改动都在', () => {
    const dst = join(tmp, 'retry-ok.pen');
    const loaded = loadDoc(join(fixtures, 'basic.pen'));
    saveDoc(dst, loaded.doc, { flavor: 'pen' });

    let attempt = 0;
    const rounds = retryOnFileChange(() => {
      attempt += 1;
      const current = loadDoc(dst);
      if (attempt === 1) {
        // 模拟另一个写者：改内容 + 推 mtime，使本次 save 的 expectedMtimeMs 失效
        writeFileSync(dst, serializeDoc({ ...current.doc, variables: { 'from-other': { type: 'string', value: 'x' } } }));
        touch(dst);
      }
      current.doc.children.push({
        type: 'rectangle',
        id: `mine-${attempt}`,
        name: 'mine',
        width: 10,
        height: 10,
      } as never);
      saveDoc(dst, current.doc, { flavor: 'pen', expectedMtimeMs: current.mtimeMs });
      return attempt;
    });

    expect(rounds).toBe(2); // 第一次被拒，第二次成功
    const after = loadDoc(dst).doc;
    expect(after.variables?.['from-other']).toMatchObject({ value: 'x' }); // 别人的改动没被覆盖
    expect(after.children.some((c) => (c as Record<string, unknown>)['id'] === 'mine-2')).toBe(true);
  });

  it('持续被抢写：3 次后放弃，文案给出下一步', () => {
    const dst = join(tmp, 'retry-fail.pen');
    const loaded = loadDoc(join(fixtures, 'basic.pen'));
    saveDoc(dst, loaded.doc, { flavor: 'pen' });

    let attempts = 0;
    expect(() =>
      retryOnFileChange(() => {
        attempts += 1;
        const current = loadDoc(dst);
        touch(dst);
        saveDoc(dst, current.doc, { flavor: 'pen', expectedMtimeMs: current.mtimeMs });
      }),
    ).toThrow(/稍后重试/);
    expect(attempts).toBe(3);
  });

  it('不重试别的错误：校验类错误立刻上抛', () => {
    let attempts = 0;
    expect(() =>
      retryOnFileChange(() => {
        attempts += 1;
        throw new Error('结构校验失败');
      }),
    ).toThrow(/结构校验失败/);
    expect(attempts).toBe(1);
  });
});

describe('写严读松（S2）', () => {
  it('节点字段不合法：loadDoc 仍可读，validation.errors 带字段路径', () => {
    const file = join(tmp, 'broken-nodes.ptr');
    writeFileSync(
      file,
      JSON.stringify({
        version: '2.22',
        children: [
          { type: 'frame', id: 'top', width: '33%', height: 100 },
          { type: 'frame', id: 'a', width: 10, height: 10, children: [{ type: 'text', id: 't', content: 'x', fontSize: 'big' }] },
        ],
      }),
      'utf8',
    );
    const loaded = loadDoc(file);
    expect(loaded.validation.ok).toBe(false);
    const paths = loaded.validation.errors.map((e) => e.path).join('\n');
    expect(paths).toContain('children/0/width');
    expect(paths).toContain('children/1/children/0/fontSize');
    // 读路径仍拿到完整节点
    expect((loaded.doc.children[0] as Record<string, unknown>)['id']).toBe('top');
  });

  it('根形状坏掉（children 不是数组）：抛错带文件路径与字段', () => {
    const file = join(tmp, 'broken-root.ptr');
    writeFileSync(file, JSON.stringify({ version: '2.22', children: 'nope' }), 'utf8');
    expect(() => loadDoc(file)).toThrow(/文档结构不合法/);
    expect(() => loadDoc(file)).toThrow(/children/);
    expect(() => loadDoc(file)).toThrow(file);
  });
});


describe('备份与 fsync（R3）', () => {
  function walkFiles(dir: string): string[] {
    const out: string[] = [];
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walkFiles(abs));
      else out.push(abs);
    }
    return out;
  }

  it('默认备份落 PAINTRESS_HOME/backups，同名不同目录不互相覆盖', () => {
    const home = join(tmp, 'home-backups');
    const prev = process.env['PAINTRESS_HOME'];
    process.env['PAINTRESS_HOME'] = home;
    try {
      const d1 = join(tmp, 'proj-a');
      const d2 = join(tmp, 'proj-b');
      mkdirSync(d1, { recursive: true });
      mkdirSync(d2, { recursive: true });
      const f1 = join(d1, 'home.ptr');
      const f2 = join(d2, 'home.ptr');
      writeFileSync(f1, JSON.stringify({ version: '2.22', children: [] }), 'utf8');
      writeFileSync(f2, JSON.stringify({ version: '2.22', children: [] }), 'utf8');
      const l1 = loadDoc(f1);
      saveDoc(f1, l1.doc, { expectedMtimeMs: l1.mtimeMs, flavor: 'ptr' });
      const l2 = loadDoc(f2);
      saveDoc(f2, l2.doc, { expectedMtimeMs: l2.mtimeMs, flavor: 'ptr' });
      const files = walkFiles(join(home, 'backups'));
      expect(files.length).toBeGreaterThanOrEqual(2);
      expect(files.every((f) => f.endsWith('home.ptr'))).toBe(true);
    } finally {
      if (prev === undefined) delete process.env['PAINTRESS_HOME'];
      else process.env['PAINTRESS_HOME'] = prev;
    }
  });

  it('超过保留份数时自动裁掉最旧的备份目录', () => {
    const home = join(tmp, 'home-retention');
    const prev = process.env['PAINTRESS_HOME'];
    process.env['PAINTRESS_HOME'] = home;
    try {
      const root = join(home, 'backups');
      for (let i = 0; i < 205; i++) {
        mkdirSync(join(root, `19990101-0000${String(i).padStart(2, '0')}-000`), { recursive: true });
      }
      const file = join(tmp, 'retention.ptr');
      writeFileSync(file, JSON.stringify({ version: '2.22', children: [] }), 'utf8');
      const loaded = loadDoc(file);
      saveDoc(file, loaded.doc, { expectedMtimeMs: loaded.mtimeMs, flavor: 'ptr' });
      const dirs = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory());
      expect(dirs.length).toBeLessThanOrEqual(200);
      // 最旧的那批被裁掉了
      expect(existsSync(join(root, '19990101-000000-000'))).toBe(false);
    } finally {
      if (prev === undefined) delete process.env['PAINTRESS_HOME'];
      else process.env['PAINTRESS_HOME'] = prev;
    }
  });

  it('备份失败不阻断写入，但通过 warn 报出来', () => {
    const file = join(tmp, 'warn-backup.ptr');
    writeFileSync(file, JSON.stringify({ version: '2.22', children: [] }), 'utf8');
    const loaded = loadDoc(file);
    const blocker = join(tmp, 'not-a-dir');
    writeFileSync(blocker, 'x', 'utf8');
    const warnings: string[] = [];
    const mtime = saveDoc(file, loaded.doc, {
      expectedMtimeMs: loaded.mtimeMs,
      flavor: 'ptr',
      backupDir: join(blocker, 'sub'),
      warn: (m) => warnings.push(m),
    });
    // 注意上面第二个参数应是文档本身
    expect(mtime).toBeGreaterThan(0);
    expect(warnings.some((m) => m.includes('备份失败'))).toBe(true);
  });
});
