import { readFileSync, writeFileSync, copyFileSync, mkdtempSync, rmSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { createMcpServer, shouldEnsureViewer } from '../src/mcp/server.js';

/** MCP 全链路：InMemoryTransport 上跑客户端-服务端，写工具作用在临时副本上 */

let client: Client;
let cleanup: () => void;
let tmpFile: string;
let boardsFile: string;

beforeAll(async () => {
  const server = createMcpServer();
  const [clientTrans, serverTrans] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTrans);
  client = new Client({ name: 'paintress-test', version: '0.0.0' }, { capabilities: {} });
  await client.connect(clientTrans);

  const tmp = mkdtempSync(join(tmpdir(), 'paintress-mcp-'));
  tmpFile = join(tmp, 'work.pen');
  copyFileSync(join(import.meta.dirname, 'fixtures/basic.pen'), tmpFile);
  boardsFile = join(tmp, 'boards.pen');
  writeFileSync(boardsFile, JSON.stringify({
    version: '2.21',
    variables: { 'board-w': { type: 'number', value: 320 } },
    children: [
      { type: 'frame', id: 'component', name: 'Component', reusable: true, x: 0, y: 0, width: '$board-w', height: 200, children: [] },
      { type: 'ref', id: 'instance', name: 'Placed instance', ref: 'component', x: 400, y: 50 },
    ],
  }));
  cleanup = () => rmSync(tmp, { recursive: true, force: true });
});
afterAll(() => cleanup());

interface ToolPayload {
  ok?: boolean;
  isError?: boolean;
  content: { type: string; text: string }[];
}

async function call(name: string, args: Record<string, unknown>): Promise<unknown> {
  const res = (await client.callTool({ name, arguments: args })) as unknown as ToolPayload;
  const text = res.content?.[0]?.text;
  if (!text) throw new Error(`工具 ${name} 无文本输出`);
  return JSON.parse(text);
}

async function callRaw(name: string, args: Record<string, unknown>): Promise<ToolPayload> {
  return (await client.callTool({ name, arguments: args })) as unknown as ToolPayload;
}

describe('写前查看器确保范围（P1）', () => {
  it('写动作（含 preset/font/component/establish/adjust/convert/project）拉起查看器，只读动作不拉', () => {
    for (const [name, args] of [
      ['paintress_update', {}],
      ['paintress_new', {}],
      ['paintress_preset', { action: 'set' }],
      ['paintress_preset', { action: 'seed', apply: true }],
      ['paintress_font', { action: 'add' }],
      ['paintress_component', { action: 'insert' }],
      ['paintress_component', { action: 'add' }],
      ['paintress_establish', { apply: true }],
      ['paintress_adjust', { apply: true }],
      ['paintress_convert', {}],
      ['paintress_project', {}],
    ] as const) {
      expect(shouldEnsureViewer(name, args), `${name} ${JSON.stringify(args)}`).toBe(true);
    }

    for (const [name, args] of [
      ['paintress_doc_info', {}],
      ['paintress_screenshot', {}],
      ['paintress_preset', { action: 'list' }],
      ['paintress_preset', { action: 'seed' }], // dry-run：只出计划，不写文件，也不拉查看器
      ['paintress_preset', { action: 'seed', apply: false }],
      ['paintress_preset', {}],
      ['paintress_font', { action: 'list' }],
      ['paintress_font', {}],
      ['paintress_component', { action: 'list' }],
      ['paintress_establish', {}],
      ['paintress_adjust', {}],
      ['paintress_project', { ensure: false }],
    ] as const) {
      expect(shouldEnsureViewer(name, args), `${name} ${JSON.stringify(args)}`).toBe(false);
    }
  });
});

describe('工具发现', () => {
  it('注册 23 个工具', async () => {
    const list = await client.listTools();
    expect(list.tools.map((t) => t.name).sort()).toEqual([
      'paintress_adjust', 'paintress_audit', 'paintress_batch', 'paintress_clear_changes',
      'paintress_component', 'paintress_convert', 'paintress_delete', 'paintress_doc_info',
      'paintress_establish', 'paintress_font', 'paintress_get', 'paintress_insert', 'paintress_marks',
      'paintress_move', 'paintress_new', 'paintress_preset', 'paintress_project', 'paintress_query',
      'paintress_render', 'paintress_screenshot', 'paintress_update', 'paintress_validate', 'paintress_viewer',
    ]);
  });

  it('连接说明里点名「作画前跑 paintress web」、声明幂等，并且不教 agent 自己开浏览器', async () => {
    const instructions = client.getInstructions() ?? '';
    expect(instructions).toContain('paintress_viewer');
    expect(instructions).toContain('paintress web');
    expect(instructions.toLowerCase()).toContain('idempotent');
    // operator 2026-11-14：开窗口是程序的事；提示词里让 agent 去开浏览器，在 WSL 里必开错
    expect(instructions).toContain('never launch a browser');
    expect(instructions).not.toContain('paintress web --daemon');
  });
});

describe('读工具', () => {
  it('doc_info：摘要与统计', async () => {
    const info = (await call('paintress_doc_info', { path: tmpFile })) as Record<string, unknown>;
    expect(info['flavor']).toBe('pen');
    expect(info['nodeCount']).toBe(5);
    expect(info['byType']).toMatchObject({ frame: 1, text: 1, rectangle: 1, icon: 1, note: 1 });
    expect(info['variables']).toEqual(['accent', 'gap-md']);
  });

  it('query：type 过滤', async () => {
    const hits = (await call('paintress_query', { path: tmpFile, type: 'text' })) as unknown[];
    expect(hits).toHaveLength(1);
    expect((hits[0] as Record<string, unknown>)['id']).toBe('title');
  });

  it('get：depth 截断', async () => {
    const res = (await call('paintress_get', { path: tmpFile, id: 'rootF', depth: 0 })) as Record<string, unknown>;
    expect(res['truncated']).toBe(true);
  });

  it('doc_info：boards 带解析后的坐标（与截图裁切同一套）', async () => {
    const info = (await call('paintress_doc_info', { path: tmpFile })) as Record<string, unknown>;
    expect(info['boards']).toEqual([{ id: 'rootF', name: 'App', x: 0, y: 0, w: 800, h: 600 }]);
  });

  it('doc_info：boards 先展开 ref 并解析变量，不把实例尺寸报成 0', async () => {
    const info = (await call('paintress_doc_info', { path: boardsFile })) as Record<string, unknown>;
    expect(info['boards']).toEqual([
      { id: 'component', name: 'Component', x: 0, y: 0, w: 320, h: 200 },
      { id: 'instance', name: 'Placed instance', x: 400, y: 50, w: 320, h: 200 },
    ]);
  });

  it('get：id=root 一次拿全部画板', async () => {
    const res = (await call('paintress_get', { path: tmpFile, id: 'root', depth: 1 })) as {
      node: { type: string; children: Record<string, unknown>[] };
    };
    expect(res.node.type).toBe('document');
    expect(res.node.children.map((b) => b['id'])).toEqual(['rootF']);
  });

  it('validate：结构干净，只报字体缺口（text 没写 fontFamily）', async () => {
    const v = (await call('paintress_validate', { path: tmpFile })) as Record<string, unknown>;
    expect(v['ok']).toBe(true);
    const warnings = v['warnings'] as { level: string; message: string }[];
    expect(warnings.some((w) => w.message.includes('没有 fontFamily'))).toBe(true);
    expect(warnings.every((w) => w.level === 'warning')).toBe(true);
  });
});

describe('写工具（临时副本上）', () => {
  it('update → 落盘可复读', async () => {
    const res = (await call('paintress_update', { path: tmpFile, id: 'title', patch: { content: 'MCP 改的' } })) as Record<string, unknown>;
    expect(res['ok']).toBe(true);
    const onDisk = JSON.parse(readFileSync(tmpFile, 'utf8')) as { children: { children: { id: string; content: string }[] }[] };
    const title = onDisk.children[0]?.children.find((c) => c.id === 'title');
    expect(title?.content).toBe('MCP 改的');
  });

  it('insert → 返回新 id 且落盘', async () => {
    const res = (await call('paintress_insert', {
      path: tmpFile,
      parent: 'root',
      node: { type: 'note', name: 'MCP 注', content: '来自 MCP' },
    })) as { ok: boolean; result: { id: string; renamed: unknown[] } };
    expect(res['ok']).toBe(true);
    const newId = res['result'].id;
    expect(newId).toMatch(/^[A-Za-z0-9]{5}$/);
    expect(res['result'].renamed).toEqual([]);
    const got = (await call('paintress_get', { path: tmpFile, id: newId })) as Record<string, unknown>;
    expect(got['node']).toMatchObject({ name: 'MCP 注' });
  });

  it('batch：多步原子生效', async () => {
    const before = (await call('paintress_doc_info', { path: tmpFile })) as { nodeCount: number };
    const res = (await call('paintress_batch', {
      path: tmpFile,
      ops: [
        { op: 'update', id: 'title', patch: { fontWeight: '700' } },
        { op: 'insert', parent: 'root', node: { type: 'note', content: '批量注' } },
      ],
    })) as Record<string, unknown>;
    expect(res['ok']).toBe(true);
    const after = (await call('paintress_doc_info', { path: tmpFile })) as { nodeCount: number };
    expect(after.nodeCount).toBe(before.nodeCount + 1);
  });

  it('delete → 节点消失', async () => {
    const res = (await call('paintress_delete', { path: tmpFile, id: 'card' })) as { result: { deleted: { id: string } } };
    expect(res['result']['deleted']['id']).toBe('card');
    const hits = (await call('paintress_query', { path: tmpFile, id: 'card' })) as unknown[];
    expect(hits).toHaveLength(0);
  });

  it('move → 换父成功', async () => {
    const res = (await call('paintress_move', { path: tmpFile, id: 'star', parent: 'root' })) as Record<string, unknown>;
    expect(res['ok']).toBe(true);
    const hits = (await call('paintress_query', { path: tmpFile, id: 'star' })) as { path: string }[];
    expect(hits[0]?.['path']).toBe('Star');
  });
});

describe('新建文档', () => {
  it('默认补 .ptr，产出可读可渲染的标准文档', async () => {
    const target = join(tmpFile, '..', 'new/nested/created');  // 不带扩展名，父目录也不存在
    const res = (await call('paintress_new', { path: target, name: 'Home', width: 320, height: 640 })) as Record<string, unknown>;
    expect(res['ok']).toBe(true);
    expect(res['path']).toBe(`${target}.ptr`);
    expect(res['flavor']).toBe('ptr');

    const info = (await call('paintress_doc_info', { path: `${target}.ptr` })) as Record<string, unknown>;
    expect(info['flavor']).toBe('ptr');
    expect(info['nodeCount']).toBe(1);
    expect(info['topLevel']).toContainEqual({ id: res['boardId'], name: 'Home', type: 'frame' });

    // x-paintress 写入（ptr 层要求 spec 字段）
    const raw = JSON.parse(readFileSync(`${target}.ptr`, 'utf8')) as Record<string, unknown>;
    expect((raw['x-paintress'] as Record<string, unknown>)['spec']).toBe('1');
  });

  it('已存在时拒绝覆盖，overwrite=true 才写', async () => {
    const target = join(tmpFile, '..', 'dup.ptr');
    await call('paintress_new', { path: target });
    const blocked = await callRaw('paintress_new', { path: target });
    expect(blocked.isError).toBe(true);
    expect(blocked.content[0]?.text).toContain('已存在');
    const forced = (await call('paintress_new', { path: target, overwrite: true, name: 'Second' })) as Record<string, unknown>;
    expect(forced['ok']).toBe(true);
  });

  it('显式 .pen 路径仍创建兼容格式，不注入 ptr 扩展', async () => {
    const target = join(tmpFile, '..', 'legacy.pen');
    const res = (await call('paintress_new', { path: target })) as Record<string, unknown>;
    expect(res['flavor']).toBe('pen');
    const raw = JSON.parse(readFileSync(target, 'utf8')) as Record<string, unknown>;
    expect(raw['x-paintress']).toBeUndefined();
  });

  it('零或负尺寸拒绝创建，避免产出不可截图的画布', async () => {
    const target = join(tmpFile, '..', 'bad-size.ptr');
    for (const args of [{ width: 0 }, { width: -20 }, { height: 0 }]) {
      const res = await callRaw('paintress_new', { path: target, ...args });
      expect(res.isError).toBe(true);
    }
    expect(existsSync(target)).toBe(false);
  });

  it('新建后可直接 insert 子节点', async () => {
    const target = join(tmpFile, '..', 'grow.ptr');
    const created = (await call('paintress_new', { path: target, padding: 16, gap: 8 })) as Record<string, unknown>;
    const ins = (await call('paintress_insert', {
      path: target,
      parent: created['boardId'],
      node: { type: 'text', content: 'Hello', fontSize: 20 },
    })) as Record<string, unknown>;
    expect(ins['ok']).toBe(true);
    const q = (await call('paintress_query', { path: target, type: 'text' })) as { id: string }[];
    expect(q).toHaveLength(1);
  });
});

describe('渲染工具', () => {
  it('render：产出 HTML 文件，含 data-node-id 与画布尺寸', async () => {
    const outHtml = join(tmpFile, '..', 'rendered.html');
    const res = (await call('paintress_render', { path: tmpFile, out: outHtml })) as Record<string, unknown>;
    expect(res['ok']).toBe(true);
    expect(res['canvas']).toMatchObject({ width: 800, height: 600 });
    const html = readFileSync(outHtml, 'utf8');
    expect(html).toContain('data-node-id="title"');
    expect(html).toContain('color:#6BA3FF');
  });
});

describe('错误传播', () => {
  it('不存在的节点 → isError 且带信息', async () => {
    const res = await callRaw('paintress_update', { path: tmpFile, id: '不存在', patch: { x: 1 } });
    expect(res.isError).toBe(true);
    expect(res.content[0]?.text).toContain('不存在');
  });

  it('文件不存在 → isError', async () => {
    const res = await callRaw('paintress_doc_info', { path: '/tmp/definitely-not-here.pen' });
    expect(res.isError).toBe(true);
  });
});
