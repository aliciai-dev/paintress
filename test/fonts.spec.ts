import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  ensureProjectScaffold,
  listPresetGroups,
  listPresets,
  PRESET_FILE,
  projectFontRegistry,
  removeFontEntry,
  seedDesignSystem,
  setDefaultFont,
  setFontEntry,
} from '../src/doc/project.js';
import {
  BUILTIN_FONT_STACK,
  fontRegistryOf,
  planFonts,
  stackWithPreviews,
  textFontGaps,
  type FontRegistry,
} from '../src/doc/fonts.js';
import { renderDocument } from '../src/render/index.js';
import { validateDoc } from '../src/doc/validate.js';
import { loadDoc } from '../src/doc/io.js';
import { TOOLS } from '../src/mcp/tools.js';
import type { PenDocument } from '../src/schema/index.js';

/** 字体注册表、渲染计划、缺口统计与预设种子（F1/F2/D4） */

let root: string;
let design: string;

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'paintress-fonts-'));
  ensureProjectScaffold(root);
  design = join(root, 'screen.ptr');
  writeFileSync(
    design,
    JSON.stringify({
      version: '2.22',
      fileToken: '00000000-0000-4000-8000-0000000000f1',
      variables: {},
      children: [
        {
          type: 'frame',
          id: 'board',
          width: 300,
          height: 200,
          children: [
            { type: 'text', id: 'with-font', content: 'A', fontFamily: 'Inter', fontSize: 16 },
            { type: 'text', id: 'no-font', content: 'B', fontSize: 14 },
          ],
        },
      ],
    }),
  );
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('字体注册表', () => {
  it('web 来源落盘并在读回时保留 preview', () => {
    const registry = setFontEntry(root, {
      family: 'Inter',
      source: { kind: 'web', target: 'https://cdn.example.com/inter.css' },
      preview: 'system-ui',
    });
    expect(registry.families['Inter']).toMatchObject({
      source: { kind: 'web', target: 'https://cdn.example.com/inter.css' },
      preview: 'system-ui',
    });
    expect(projectFontRegistry(root).registry.families['Inter']).toBeDefined();
    expect(loadDoc(join(root, PRESET_FILE)).doc['x-paintress']).toMatchObject({ fonts: { families: { Inter: {} } } });
  });

  it('system / bundle 必须给 preview；css / file 的路径必须在项目内且存在；web 必须是 http(s)', () => {
    expect(() => setFontEntry(root, { family: 'YaHei', source: { kind: 'system' } })).toThrow(/preview/);
    expect(() => setFontEntry(root, { family: 'Bundled', source: { kind: 'bundle' } })).toThrow(/preview/);
    expect(() => setFontEntry(root, { family: 'Missing', source: { kind: 'file', target: 'nope.woff2' } })).toThrow(
      /不存在/,
    );
    expect(() => setFontEntry(root, { family: 'Out', source: { kind: 'file', target: '../x.woff2' } })).toThrow(
      /越出项目|不存在/,
    );
    expect(() => setFontEntry(root, { family: 'Bad', source: { kind: 'web', target: 'ftp://x' } })).toThrow(/http/);
  });

  it('file 来源：项目内相对路径 + 消失后的 remove', () => {
    mkdirSync(join(root, 'assets'), { recursive: true });
    writeFileSync(join(root, 'assets', 'ray.woff2'), '');
    setFontEntry(root, {
      family: 'Raybend Display',
      source: { kind: 'file', target: 'assets/ray.woff2' },
      preview: 'Inter',
      metrics: { sizeAdjust: '96%' },
    });
    const registry = projectFontRegistry(root).registry;
    expect(registry.families['Raybend Display']?.metrics?.sizeAdjust).toBe('96%');
    removeFontEntry(root, 'Raybend Display');
    expect(projectFontRegistry(root).registry.families['Raybend Display']).toBeUndefined();
  });

  it('default 可以指向 token key', () => {
    setDefaultFont(root, 'font-ui');
    expect(projectFontRegistry(root).registry.default).toBe('font-ui');
  });

  it('font 工具写动作只回 changed，不回吐整个注册表', async () => {
    const family = 'Reply Review Font';
    const added = (await TOOLS['paintress_font']!.run({
      action: 'add',
      path: root,
      family,
      kind: 'system',
      preview: 'system-ui',
    })) as { changed: { action: string; family: string }[]; count: number; families?: unknown };
    expect(added.changed).toEqual([{ action: 'add', family }]);
    expect(added.count).toBe(1);
    expect(added.families).toBeUndefined();

    const defaulted = (await TOOLS['paintress_font']!.run({ action: 'default', path: root, value: family })) as {
      changed: unknown[];
      families?: unknown;
    };
    expect(defaulted.changed).toEqual([{ action: 'default', family }]);
    expect(defaulted.families).toBeUndefined();

    const removed = (await TOOLS['paintress_font']!.run({ action: 'remove', path: root, family })) as {
      changed: unknown[];
      families?: unknown;
    };
    expect(removed.changed).toEqual([{ action: 'remove', family }]);
    expect(removed.families).toBeUndefined();
    expect(projectFontRegistry(root).registry.families[family]).toBeUndefined();
  });
});

describe('渲染计划', () => {
  it('web 进 links、file 进 faces、preview 与默认栈拼进 CSS', () => {
    const registry = fontRegistryOf({
      'x-paintress': {
        fonts: {
          default: 'font-ui',
          families: {
            Inter: { source: { kind: 'web', target: 'https://cdn.example.com/inter.css' }, preview: 'Noto Sans SC' },
            Ray: {
              source: { kind: 'file', target: 'assets/ray.woff2' },
              preview: 'Inter',
              metrics: { sizeAdjust: '96%', ascentOverride: '92%' },
            },
          },
        },
      },
      variables: { 'font-ui': { type: 'string', value: 'Inter, sans-serif' } },
    } as unknown as PenDocument);

    const plan = planFonts(
      registry,
      (source) => (source.target === undefined ? null : `/files/proj/${source.target}`),
      { variables: { 'font-ui': { type: 'string', value: 'Inter, sans-serif' } } } as unknown as PenDocument,
    );
    expect(plan.links).toContain('https://cdn.example.com/inter.css');
    expect(plan.faces.find((f) => f.family === 'Ray')).toMatchObject({ src: '/files/proj/assets/ray.woff2', format: 'woff2' });
    // 带 metrics 的 preview 用别名 family，排在替代之前
    expect(plan.faces.find((f) => f.family === 'Preview: Ray')?.src).toBe('local("Inter")');
    expect(plan.previews['Ray']).toContain('"Preview: Ray"');
    expect(plan.defaultStack).toBe('Inter, sans-serif');
  });

  it('栈拼接：真字体在前、替代在后、generic 兜底，不重复', () => {
    expect(stackWithPreviews('Inter, Inter', { Inter: 'Noto Sans SC' })).toBe('Inter, "Noto Sans SC", sans-serif');
    // 替代紧跟它替代的真字体：不能越过栈里已有的兜底 family
    expect(stackWithPreviews('Inter, sans-serif', { Inter: 'Noto Sans SC' })).toBe(
      'Inter, "Noto Sans SC", sans-serif',
    );
    // 显式写了 generic 就不再追加；system-ui 也算 generic，不能被误判成普通 family
    expect(stackWithPreviews('Inter, system-ui', { Inter: 'Noto Sans SC' })).toBe(
      'Inter, "Noto Sans SC", system-ui',
    );
  });
});

describe('缺口与校验', () => {
  it('textFontGaps 统计没写字体 / 未登记的 family', () => {
    const doc = loadDoc(design).doc;
    const registry = fontRegistryOf({ 'x-paintress': { fonts: { families: {} } } } as unknown as PenDocument);
    const gaps = textFontGaps(doc, registry);
    expect(gaps.textNodes).toBe(1);
    expect(gaps.ids).toEqual(['no-font']);
    expect(gaps.unregistered).toEqual(['Inter']);
    expect(gaps.defaultStack.length).toBeGreaterThan(0);
  });

  it('validate 给字体三类 warning（缺字体 / 未登记 / system 无 preview）', () => {
    const doc = loadDoc(design).doc;
    const registry: FontRegistry = { families: {} };
    const messages = validateDoc(doc, { fontRegistry: registry }).warnings.map((w) => w.message);
    expect(messages.some((m) => m.includes('没有 fontFamily'))).toBe(true);
    expect(messages.some((m) => m.includes('字体未登记：Inter'))).toBe(true);

    const system = fontRegistryOf({
      'x-paintress': { fonts: { families: { YaHei: { source: { kind: 'system' } } } } },
    } as unknown as PenDocument);
    expect(validateDoc({ version: '2.22', children: [] }, { fontRegistry: system }).warnings.some((m) =>
      m.message.includes('没有 preview'),
    )).toBe(true);
  });

  it('渲染把 preview 拼在真字体后面（并在 .ptr-canvas 上给默认栈）', () => {
    const doc = loadDoc(design).doc;
    const plan = planFonts(
      fontRegistryOf({
        'x-paintress': { fonts: { families: { Inter: { source: { kind: 'system' }, preview: 'Noto Sans SC' } } } },
      } as unknown as PenDocument),
      () => null,
      doc,
    );
    const out = renderDocument(doc, { fonts: plan });
    expect(out.html).toContain('.ptr-canvas');
    expect(out.html).toContain('font-family:Inter, &quot;Noto Sans SC&quot;, sans-serif');
    expect(out.html).toContain(BUILTIN_FONT_STACK.split(',')[0]?.replace(/"/g, '') as string);
  });
});

describe('预设种子（D4）', () => {
  it('一次补齐 27 token + 6 组 + 2 个字体，默认 font-sans；连跑两次不重复', () => {
    const seedRoot = mkdtempSync(join(tmpdir(), 'paintress-seed-apply-'));
    try {
      ensureProjectScaffold(seedRoot);
      const second = seedDesignSystem(seedRoot, { apply: true });
      expect(second.applied).toBe(true);
      expect(second.created.tokens.length).toBe(27);
      expect(second.created.groups.length).toBe(6);
      expect(second.created.fonts.sort()).toEqual(['Inter Variable', 'Noto Sans SC Variable']);
      expect(second.created.defaultFont).toBe(true);

      const items = listPresets(seedRoot).items;
      expect(items.length).toBe(27);
      expect(items.find((p) => p.key === 'fontSize-16')?.type).toBe('fontSize');
      expect(items.find((p) => p.key === 'color-brand')?.value).toBe('#2563EB');
      expect(Object.keys(listPresetGroups(seedRoot).groups).sort()).toEqual([
        'button',
        'card',
        'input',
        'text.body',
        'text.muted',
        'text.title',
      ]);
      const registry = projectFontRegistry(seedRoot).registry;
      expect(registry.default).toBe('font-sans');
      expect(Object.keys(registry.families).sort()).toEqual(['Inter Variable', 'Noto Sans SC Variable']);

      const again = seedDesignSystem(seedRoot, { apply: true });
      expect(again.created).toEqual({ tokens: [], groups: [], fonts: [], defaultFont: false });
      expect(again.skipped.tokens.length).toBe(27);
    } finally {
      rmSync(seedRoot, { recursive: true, force: true });
    }
  });

  it('dry-run 一个字节都不写', () => {
    const fresh = mkdtempSync(join(tmpdir(), 'paintress-seed-'));
    try {
      const plan = seedDesignSystem(fresh, {});
      expect(plan.applied).toBe(false);
      expect(plan.created.tokens.length).toBe(27);
      expect(() => loadDoc(join(fresh, PRESET_FILE))).toThrow();
    } finally {
      rmSync(fresh, { recursive: true, force: true });
    }
  });
});

describe('MCP：写入提示与设计系统概览', () => {
  it('insert 裸色值命中 token → hints 给出 $key；text 没写字体 → 提示补', async () => {
    await TOOLS['paintress_preset']!.run({ action: 'set', path: root, key: 'color-brand', type: 'color', value: '#2563EB' });
    const inserted = (await TOOLS['paintress_insert']!.run({
      path: design,
      parent: 'board',
      node: { type: 'rectangle', id: 'lit', width: 20, height: 20, fill: '#2563EB' },
    })) as { hints: string[] };
    expect(inserted.hints.some((h) => h.includes('$color-brand'))).toBe(true);

    const text = (await TOOLS['paintress_insert']!.run({
      path: design,
      parent: 'board',
      node: { type: 'text', id: 'plain', content: 'C' },
    })) as { hints: string[] };
    expect(text.hints.some((h) => h.includes('没有 fontFamily'))).toBe(true);
  });

  it('doc_info 带 designSystem 概览（token 计数 / 字体 / 缺口）', async () => {
    const info = (await TOOLS['paintress_doc_info']!.run({ path: design })) as {
      designSystem: { tokens: Record<string, number>; fonts: { families: string[] }; gaps: { textNodes: number } };
    };
    expect(info.designSystem.tokens.color).toBeGreaterThan(0);
    expect(info.designSystem.fonts.families.length).toBe(1);
    expect(info.designSystem.gaps.textNodes).toBeGreaterThan(0);
  });
});

describe('pen → ptr 转换', () => {
  it('把 .pen 转成 .ptr：新 fileToken、x-paintress 元数据、源文件不动', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'paintress-convert-'));
    try {
      const source = join(dir, 'a.pen');
      const target = join(dir, 'a.ptr');
      const original = {
        version: '2.22',
        fileToken: '00000000-0000-4000-8000-0000000000ab',
        variables: {},
        children: [{ type: 'frame', id: 'b', name: 'Board', width: 100, height: 100 }],
      };
      writeFileSync(source, JSON.stringify(original));
      const before = readFileSync(source, 'utf8');

      const res = (await TOOLS['paintress_convert']!.run({ path: source })) as {
        out: string;
        fileToken: string;
        version: string;
      };
      expect(res.out).toBe(target);
      expect(res.fileToken).not.toBe(original.fileToken);
      expect(res.version).toBe('2.22');
      expect(readFileSync(source, 'utf8')).toBe(before);

      const written = JSON.parse(readFileSync(target, 'utf8')) as Record<string, unknown>;
      expect(written['fileToken']).toBe(res.fileToken);
      expect(written['x-paintress']).toMatchObject({ spec: '1' });
      expect(written['children']).toEqual(JSON.parse(JSON.stringify(original.children)));

      // 默认拒绝覆盖；--force 才替换
      expect(() => TOOLS['paintress_convert']!.run({ path: source })).toThrow(/exists/);
      const again = (await TOOLS['paintress_convert']!.run({ path: source, overwrite: true })) as { out: string };
      expect(again.out).toBe(target);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('非 .pen 源文件与源=目标都被拒绝', async () => {
    expect(() => TOOLS['paintress_convert']!.run({ path: 'a.ptr' })).toThrow(/\.pen/);
    expect(() => TOOLS['paintress_convert']!.run({ path: 'a.pen', out: 'a.pen' })).toThrow(/differ/);
  });
});
