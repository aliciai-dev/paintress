import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  applyProjectPresets,
  listPresets,
  PRESET_FILE,
  projectFontRegistry,
  seedDesignSystem,
} from '../src/doc/project.js';
import { loadDoc } from '../src/doc/io.js';
import { TOOLS } from '../src/mcp/tools.js';

/** 预设文件损坏的降级与重建（R4） */

let root: string;
let designPath: string;
let presetPath: string;
const prevHome = process.env['PAINTRESS_HOME'];

beforeAll(() => {
  root = mkdtempSync(join(tmpdir(), 'paintress-preset-corrupt-'));
  process.env['PAINTRESS_HOME'] = join(root, 'home');
  designPath = join(root, 'a.ptr');
  presetPath = join(root, PRESET_FILE);
  writeFileSync(
    designPath,
    JSON.stringify({
      version: '2.22',
      children: [
        {
          type: 'frame',
          id: 'b',
          width: 100,
          height: 100,
          children: [{ type: 'text', id: 'title', content: 'hi', fontFamily: 'Inter' }],
        },
      ],
    }),
    'utf8',
  );
  // 截断的 __preset.ptr：JSON 解析直接失败
  writeFileSync(presetPath, '{"version":"2.22","children": [', 'utf8');
});

afterAll(() => {
  if (prevHome === undefined) delete process.env['PAINTRESS_HOME'];
  else process.env['PAINTRESS_HOME'] = prevHome;
  rmSync(root, { recursive: true, force: true });
});

describe('预设损坏不再一坏全废（R4）', () => {
  it('设计稿路径容错：applyProjectPresets 返回 warning 且按无预设降级', () => {
    const loaded = loadDoc(designPath);
    const applied = applyProjectPresets(loaded.doc, designPath);
    expect(applied.warnings.some((w) => w.includes('项目预设文件损坏') && w.includes(PRESET_FILE))).toBe(true);
    const warnings: string[] = [];
    const { items } = listPresets(designPath, warnings);
    expect(items).toEqual([]);
    expect(warnings[0]).toContain(PRESET_FILE);
    expect(projectFontRegistry(designPath, warnings).registry.families).toEqual({});
  });

  it('预设命令的严格路径：报错带文件名与重建指引', () => {
    expect(() => listPresets(designPath)).toThrow(/项目预设文件损坏/);
    expect(() => listPresets(designPath)).toThrow(PRESET_FILE);
    expect(() => listPresets(designPath)).toThrow(/--force/);
  });

  it('设计稿写入降级成功并带 warning，预设文件保持原样', async () => {
    const res = (await TOOLS['paintress_update']!.run({
      path: designPath,
      id: 'title',
      patch: { content: 'changed' },
    })) as { ok: boolean; warnings: { message: string }[] };
    expect(res.ok).toBe(true);
    expect(res.warnings.some((w) => w.message.includes('项目预设文件损坏'))).toBe(true);
    expect(readFileSync(presetPath, 'utf8')).toBe('{"version":"2.22","children": [');
    expect(readFileSync(designPath, 'utf8')).toContain('changed');
  });

  it('seed 默认拒绝重建；--apply --force 把坏文件改名并写出完整种子', () => {
    expect(() => seedDesignSystem(root, { apply: true })).toThrow(/--force/);
    const before = readdirSync(root).filter((f) => f.startsWith(`${PRESET_FILE}.bak-`));
    expect(before).toEqual([]);

    const plan = seedDesignSystem(root, { apply: true, force: true });
    expect(plan.applied).toBe(true);
    expect(plan.created.tokens.length).toBeGreaterThan(0);
    expect(plan.replaced).toBeDefined();
    expect(existsSync(plan.replaced!)).toBe(true);

    const bak = readdirSync(root).filter((f) => f.startsWith(`${PRESET_FILE}.bak-`));
    expect(bak).toHaveLength(1);
    expect(readFileSync(join(root, bak[0]!), 'utf8')).toBe('{"version":"2.22","children": [');

    const reloaded = loadDoc(presetPath);
    expect(reloaded.validation.ok).toBe(true);
    expect(Object.keys(reloaded.doc.variables ?? {}).length).toBeGreaterThan(0);

    // 重建后正常读写：预设名可见
    const warnings: string[] = [];
    expect(listPresets(designPath, warnings).items.length).toBeGreaterThan(0);
    expect(warnings).toEqual([]);
  });
});
