import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { TOOLS } from '../src/mcp/tools.js';
import { INSTRUCTIONS } from '../src/mcp/instructions.js';

/** 对外文档漂移：工具清单、格式与项目文件、双语小节数量 */

const read = (name: string): string => readFileSync(new URL(`../${name}`, import.meta.url), 'utf8');

describe('对外文档', () => {
  const en = read('README.md');
  const zh = read('README.zh-CN.md');

  it('每个 MCP 工具都在两份 README 里出现', () => {
    for (const name of Object.keys(TOOLS)) {
      expect(en.includes(name), `README.md 缺 ${name}`).toBe(true);
      expect(zh.includes(name), `README.zh-CN.md 缺 ${name}`).toBe(true);
    }
  });

  it('格式、项目文件与环境变量在两个 README 里都有说明', () => {
    for (const needle of ['.ptr', '__preset.ptr', '__components.ptr', 'PTR_BROWSER', 'PAINTRESS_HOME']) {
      expect(en, `README.md 缺 ${needle}`).toContain(needle);
      expect(zh, `README.zh-CN.md 缺 ${needle}`).toContain(needle);
    }
  });

  it('两份 README 的二级小节数量一致（一侧新增就会失衡）', () => {
    const count = (text: string): number => (text.match(/^## /gm) ?? []).length;
    expect(count(zh)).toBe(count(en));
  });
});

/**
 * 提示面预算：常驻上下文的四块面各自有上限，合计有上限。
 *
 * 存在的理由：没有人会在加功能时回头删提示词，而 agent 每轮都在为这四块付 token。
 * 追加知识时的正确做法是把它放进 `paintress help` / README / 错误文案（拉取式），
 * 不是塞进 instructions 或工具描述（推送式）。数字来源见 specs/使用面收口 §M4。
 */
const bytesOf = (s: string): number => Buffer.byteLength(s, 'utf8');

/** 字段级 describe：zod 的 .describe() 挂在最外层，也可能挂在内层（optional 之前/之后都有人写） */
function describeBytes(shape: Record<string, unknown>): { bytes: number; fields: number } {
  let bytes = 0;
  let fields = 0;
  const walk = (schema: unknown): void => {
    if (!schema || typeof schema !== 'object') return;
    const rec = schema as { description?: unknown; _def?: { innerType?: unknown; schema?: unknown } };
    if (typeof rec.description === 'string' && rec.description !== '') {
      bytes += bytesOf(rec.description);
      fields += 1;
    }
    if (rec._def?.innerType) walk(rec._def.innerType);
    if (rec._def?.schema) walk(rec._def.schema);
  };
  for (const schema of Object.values(shape)) walk(schema);
  return { bytes, fields };
}

describe('提示面预算（常驻上下文）', () => {
  const cap = { instructions: 1500, descriptions: 4500, describes: 1500, skill: 7000, total: 15_000 };

  it('MCP instructions ≤ 1500B，四条不变量逐条可命中', () => {
    const size = bytesOf(INSTRUCTIONS);
    expect(size, `instructions 现在 ${size}B（上限 ${cap.instructions}B）：超了就把它挪进 \`paintress help\``).toBeLessThanOrEqual(cap.instructions);
    expect(INSTRUCTIONS).toContain('paintress web');
    expect(INSTRUCTIONS).toMatch(/native read\/write\/edit/);
    expect(INSTRUCTIONS).toContain('paintress_validate');
    expect(INSTRUCTIONS).toContain('paintress_clear_changes');
  });

  it('23 个工具描述合计 ≤ 4500B', () => {
    const entries = Object.entries(TOOLS);
    const total = entries.reduce((sum, [, tool]) => sum + bytesOf(tool.description), 0);
    const worst = entries
      .map(([name, tool]) => [name, bytesOf(tool.description)] as const)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 3)
      .map(([name, size]) => `${name} ${size}B`)
      .join(', ');
    expect(total, `工具描述合计 ${total}B（上限 ${cap.descriptions}B）；最长三个：${worst}`).toBeLessThanOrEqual(cap.descriptions);
  });

  it('字段级 describe 合计 ≤ 1500B', () => {
    let total = 0;
    let fields = 0;
    for (const tool of Object.values(TOOLS)) {
      const { bytes, fields: n } = describeBytes(tool.inputSchema as Record<string, unknown>);
      total += bytes;
      fields += n;
    }
    expect(total, `字段描述 ${fields} 条合计 ${total}B（上限 ${cap.describes}B）`).toBeLessThanOrEqual(cap.describes);
  });

  it('SKILL.md ≤ 7000B', () => {
    const size = bytesOf(read('skills/paintress/SKILL.md'));
    expect(size, `SKILL.md 现在 ${size}B（上限 ${cap.skill}B）`).toBeLessThanOrEqual(cap.skill);
  });

  it('四块面合计 ≤ 15KB', () => {
    const describeTotal = Object.values(TOOLS).reduce((sum, tool) => sum + describeBytes(tool.inputSchema as Record<string, unknown>).bytes, 0);
    const descriptionTotal = Object.values(TOOLS).reduce((sum, tool) => sum + bytesOf(tool.description), 0);
    const total = bytesOf(INSTRUCTIONS) + descriptionTotal + describeTotal + bytesOf(read('skills/paintress/SKILL.md'));
    expect(total, `常驻提示面合计 ${total}B（上限 ${cap.total}B）`).toBeLessThanOrEqual(cap.total);
  });

  it('README 写明 verbose 与 paintress help（拉了才知道去哪拉）', () => {
    const en = read('README.md');
    const zh = read('README.zh-CN.md');
    for (const needle of ['verbose', 'paintress help']) {
      expect(en, `README.md 缺 ${needle}`).toContain(needle);
      expect(zh, `README.zh-CN.md 缺 ${needle}`).toContain(needle);
    }
  });
});
