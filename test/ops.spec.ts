import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadDoc, query, get, update, insert, remove, move, batch, validateDoc } from '../src/index.js';

const fixtures = join(import.meta.dirname, 'fixtures');

function basic() {
  return loadDoc(join(fixtures, 'basic.pen')).doc;
}
function refDoc() {
  return loadDoc(join(fixtures, 'ref.pen')).doc;
}

describe('query', () => {
  it('按 type 过滤', () => {
    const hits = query(basic(), { type: 'text' });
    expect(hits.map((h) => h.id)).toEqual(['title']);
  });

  it('按 name 精确与正则', () => {
    expect(query(basic(), { name: 'Title' }).map((h) => h.id)).toEqual(['title']);
    expect(query(basic(), { name: '^T', nameRegex: true }).map((h) => h.id)).toEqual(['title']);
  });

  it('reusable 过滤', () => {
    const hits = query(refDoc(), { reusable: true });
    expect(hits.map((h) => h.id)).toEqual(['btn']);
  });

  it('路径含祖先 name', () => {
    const hits = query(refDoc(), { id: 'btn2' });
    expect(hits[0]?.path).toContain('DangerButton');
  });
});

describe('get', () => {
  it('depth 截断并标记', () => {
    const res = get(basic(), 'rootF', 0);
    expect(res?.truncated).toBe(true);
    const node = res?.node as Record<string, unknown>;
    expect(node['children']).toEqual(['…']);
  });

  it('depth=1：子层完整，孙层容器省略', () => {
    const res = get(refDoc(), 'btn', 1);
    const node = res?.node as Record<string, unknown>;
    const kids = node['children'] as Record<string, unknown>[];
    expect(kids[0]).toMatchObject({ type: 'text', content: 'Submit' });
  });

  it('不存在返回 null', () => {
    expect(get(basic(), 'nope')).toBeNull();
  });

  it('id=root 取文档根：depth 1 一次拿全部画板', () => {
    const doc = basic();
    const res = get(doc, 'root', 1);
    const node = res?.node as Record<string, unknown>;
    expect(node['type']).toBe('document');
    const boards = node['children'] as Record<string, unknown>[];
    expect(boards.map((b) => b['id'])).toEqual(doc.children.map((b) => (b as Record<string, unknown>)['id']));
    // 画板自己的坐标留着，子层省略
    expect(boards[0]).toMatchObject({ x: 0, y: 0, width: 800, height: 600, children: ['…'] });
    expect(res?.truncated).toBe(true);
  });

  it('id=root + depth 0：只给一个被截断的根', () => {
    const node = get(basic(), 'root', 0)?.node as Record<string, unknown>;
    expect(node['children']).toEqual(['…']);
  });

  it('空文档 root：没有省略任何子节点，truncated 为 false', () => {
    const doc = { ...basic(), children: [] };
    const res = get(doc, 'root', 0);
    expect(res?.node).toMatchObject({ id: 'root', type: 'document', children: [] });
    expect(res?.truncated).toBe(false);
  });

  it('root 保留给文档根：真实节点占用 root 时 get 仍返回文档根', () => {
    const doc = basic();
    (doc.children[0] as Record<string, unknown>)['id'] = 'root';
    const res = get(doc, 'root', 0);
    expect(res?.node).toMatchObject({ id: 'root', type: 'document' });
  });
});

describe('update', () => {
  it('浅合并并返回变更键', () => {
    const doc = basic();
    const { changed } = update(doc, 'title', { content: '改', fontSize: 30 });
    expect(changed).toEqual(['content']);
    const title = get(doc, 'title', 0)?.node as Record<string, unknown>;
    expect(title['content']).toBe('改');
  });

  it('禁止改 id 与 type', () => {
    const doc = basic();
    expect(() => update(doc, 'title', { id: 'newId' })).toThrow(/id/);
    expect(() => update(doc, 'title', { type: 'frame' })).toThrow(/type/);
  });

  it('节点不存在抛错', () => {
    expect(() => update(basic(), 'nope', {})).toThrow(/不存在/);
  });
});

describe('insert / remove / move', () => {
  it('insert：自动生成 id，落到指定父与位置', () => {
    const doc = basic();
    const inserted = insert(doc, 'rootF', { type: 'text', name: 'Sub', content: '新增' }, 0);
    expect(inserted.id).toMatch(/^[A-Za-z0-9]{5}$/);
    expect(inserted.renamed).toEqual([]);
    const res = get(doc, 'rootF', 1)?.node as Record<string, unknown>;
    const kids = res['children'] as Record<string, unknown>[];
    expect(kids[0]).toMatchObject({ name: 'Sub', content: '新增' });
  });

  it('insert：复制子树时，缺 id / 冲突 / 占用 root 的后代自动重排并返回对照', () => {
    const doc = basic();
    const subtree = {
      type: 'frame',
      name: 'Copy',
      children: [
        { type: 'text', id: 'title', content: 'dup title' },
        { type: 'text', content: 'no id' },
        { type: 'frame', id: 'root', children: [] },
      ],
    };
    const inserted = insert(doc, 'root', subtree);
    expect(inserted.id).toMatch(/^[A-Za-z0-9]{5}$/);
    const froms = inserted.renamed.map((r) => r.from ?? '').sort();
    expect(froms).toEqual(['', 'root', 'title']);
    const copy = get(doc, inserted.id, 5)?.node as Record<string, unknown>;
    const kids = copy['children'] as Record<string, unknown>[];
    const ids = kids.map((k) => String(k['id']));
    expect(new Set(ids).size).toBe(3);
    expect(ids).not.toContain('title');
    expect(ids).not.toContain('root');
    expect(validateDoc(doc).errors.filter((e) => e.message.includes('id 重复'))).toEqual([]);
  });

  it('insert：后代字段不合法时拒插且文档不变', () => {
    const doc = basic();
    const before = JSON.stringify(doc);
    expect(() =>
      insert(doc, 'root', { type: 'frame', name: 'Bad', children: [{ type: 'text', id: 'x', fontSize: 'big' }] }),
    ).toThrow(/不合法/);
    expect(JSON.stringify(doc)).toBe(before);
  });

  it('insert：重复 id 拒绝', () => {
    expect(() => insert(basic(), 'root', { type: 'text', id: 'title' })).toThrow(/已存在/);
  });

  it('insert：不合法节点拒绝', () => {
    expect(() => insert(basic(), 'root', { type: 'frame', id: 'a/b' })).toThrow(/不合法/);
  });

  it('remove：摘除子树并返回', () => {
    const doc = basic();
    const removed = remove(doc, 'card');
    expect((removed as Record<string, unknown>)['id']).toBe('card');
    expect(query(doc, { id: 'card' })).toEqual([]);
  });

  it('move：换父并防环', () => {
    const doc = basic();
    move(doc, 'card', 'root');
    const rootIds = query(doc, {}).filter((h) => h.path === 'Card').map((h) => h.id);
    expect(rootIds).toEqual(['card']); // 现在路径无祖先前缀
    // 新文档：把 rootF 移到它自己的子树下必须失败
    expect(() => move(basic(), 'rootF', 'card')).toThrow(/子树|成环/);
  });
});

describe('batch', () => {
  it('成功路径：全部生效', () => {
    const doc = basic();
    const out = batch(doc, [
      { op: 'update', id: 'title', patch: { content: '批量' } },
      { op: 'insert', parent: 'root', node: { type: 'note', content: '批注' } },
    ]);
    expect(((get(out, 'title', 0)!.node) as Record<string, unknown>)['content']).toBe('批量');
    expect(query(out, { type: 'note' }).length).toBe(2);
    // 原文档未被改动（克隆语义）
    expect(((get(doc, 'title', 0)!.node) as Record<string, unknown>)['content']).toBe('Paintress');
  });

  it('失败路径：整体作废且原文档无损', () => {
    const doc = basic();
    expect(() =>
      batch(doc, [
        { op: 'update', id: 'title', patch: { content: '会作废' } },
        { op: 'delete', id: '不存在的' },
      ]),
    ).toThrow(/第 1 步/);
    expect(((get(doc, 'title', 0)!.node) as Record<string, unknown>)['content']).toBe('Paintress');
  });
});

describe('validateDoc 语义校验', () => {
  it('重复 id 是 error；悬空 ref、未定义变量是 warning', () => {
    const doc = {
      version: '2.21',
      children: [
        { type: 'frame', id: 'a', children: [{ type: 'ref', id: 'r1', ref: 'missing' }] },
        { type: 'frame', id: 'a' },
        { type: 'text', id: 't', fill: '$nope' },
      ],
    };
    const res = validateDoc(doc);
    expect(res.ok).toBe(false);
    const errs = res.errors.map((e) => e.message).join('\n');
    expect(errs).toContain('id 重复');
    const msgs = res.warnings.map((w) => w.message).join('\n');
    expect(msgs).toContain('ref 指向不存在的组件 id "missing"');
    expect(msgs).toContain('$nope');
  });

  it('已知类型节点的字段错误是 error，顶层与嵌套都报且带字段路径', () => {
    const res = validateDoc({
      version: '2.22',
      children: [
        { type: 'frame', id: 'top', width: '33%', height: 100 },
        { type: 'frame', id: 'a', width: 10, height: 10, children: [{ type: 'text', id: 't', content: 'x', fontSize: 'big' }] },
      ],
    });
    expect(res.ok).toBe(false);
    const paths = res.errors.map((e) => e.path).join('\n');
    expect(paths).toContain('children/0/width');
    expect(paths).toContain('children/1/children/0/fontSize');
  });

  it('id=root 是 error（保留字）', () => {
    const res = validateDoc({ version: '2.22', children: [{ type: 'frame', id: 'root' }] });
    expect(res.ok).toBe(false);
    expect(res.errors.map((e) => e.message).join('\n')).toContain('root');
  });

  it('未知类型仍宽松通过并给 warning', () => {
    const res = validateDoc({ version: '2.22', children: [{ type: 'hologram', id: 'h', intensity: 7 }] });
    expect(res.ok).toBe(true);
    expect(res.warnings.some((w) => w.message.includes('hologram'))).toBe(true);
  });
});

describe('update 的结构校验（S2）', () => {
  it('非法字段值拒写且不改文档', () => {
    const doc = basic();
    const before = JSON.stringify(doc);
    expect(() => update(doc, 'title', { width: '33%' })).toThrow(/不合法/);
    expect(() => update(doc, 'title', { fontSize: 'big' })).toThrow(/不合法/);
    expect(JSON.stringify(doc)).toBe(before);
  });
});

describe('remove 与重复 id', () => {
  it('只删索引命中的那一个，不连带同 id 的兄弟', () => {
    const doc = basic();
    const children = doc.children as Record<string, unknown>[];
    const frame = children[0] as Record<string, unknown>;
    const kids = frame['children'] as Record<string, unknown>[];
    const base = kids.length;
    kids.push({ type: 'text', id: 'title', content: 'duplicate' });
    expect(kids.length).toBe(base + 1);
    remove(doc, 'title');
    const after = ((get(doc, 'rootF', 5)!.node) as Record<string, unknown>)['children'] as Record<string, unknown>[];
    expect(after.filter((k) => k['id'] === 'title')).toHaveLength(1);
  });
});

describe('root 保留（S4）', () => {
  it('insert parent:"root" 永远进文档根，即使某节点 id 叫 root', () => {
    const doc = basic();
    (doc.children[0] as Record<string, unknown>)['id'] = 'root';
    const before = doc.children.length;
    const inserted = insert(doc, 'root', { type: 'note', content: 'top' });
    expect(doc.children.length).toBe(before + 1);
    expect(doc.children.some((c) => (c as Record<string, unknown>)['id'] === inserted.id)).toBe(true);
  });

  it('显式 id:"root" 拒绝；update/remove/move 对 root 报错', () => {
    expect(() => insert(basic(), 'root', { type: 'note', id: 'root' })).toThrow(/保留/);
    expect(() => update(basic(), 'root', { name: 'x' })).toThrow(/文档根/);
    expect(() => remove(basic(), 'root')).toThrow(/文档根/);
    expect(() => move(basic(), 'root', 'rootF')).toThrow(/文档根/);
  });

  it('move 到 root 仍然正常（指文档根）', () => {
    const doc = basic();
    move(doc, 'title', 'root');
    expect(doc.children.some((c) => (c as Record<string, unknown>)['id'] === 'title')).toBe(true);
  });
});
