import { schemaForType, type PenDocument, type PenNode } from '../schema/index.js';
import { genId, collectIds } from '../doc/id.js';
import { nodeSchemaIssues } from '../doc/validate.js';

/**
 * 操作层：全部作用于内存中的文档对象（纯函数式，不碰文件系统）。
 * 约定：除 batch 外均为就地修改（mutation）；batch 在克隆上执行，失败即整体作废。
 */

type AnyNode = Record<string, unknown>;

export interface NodeRef {
  node: AnyNode;
  parent: AnyNode | null; // null = 文档根
  /** 从根到本节点的 name/type 路径，供展示 */
  path: string;
}

/** 建立 id → 节点索引（O(n) 一次遍历） */
export function buildIndex(doc: PenDocument): Map<string, NodeRef> {
  const index = new Map<string, NodeRef>();
  const label = (n: AnyNode): string =>
    typeof n['name'] === 'string' && n['name'] ? String(n['name']) : `${String(n['type'] ?? '?')}#${String(n['id'] ?? '?')}`;

  const walk = (children: unknown[], parent: AnyNode | null, prefix: string): void => {
    for (const child of children) {
      if (!child || typeof child !== 'object') continue;
      const node = child as AnyNode;
      const path = prefix ? `${prefix} / ${label(node)}` : label(node);
      const id = node['id'];
      if (typeof id === 'string') index.set(id, { node, parent, path });
      const kids = node['children'];
      if (Array.isArray(kids)) walk(kids, node, path);
    }
  };
  walk(doc.children, null, '');
  return index;
}

function childrenOf(container: AnyNode | null, doc: PenDocument): unknown[] {
  return container === null ? doc.children : ((container['children'] as unknown[]) ?? []);
}

function setChildren(container: AnyNode | null, doc: PenDocument, kids: unknown[]): void {
  if (container === null) doc.children = kids as PenDocument['children'];
  else container['children'] = kids;
}

export interface QueryFilter {
  type?: string;
  /** 精确名或正则（传 /re/ 形式字符串，如 "^Tab"） */
  name?: string;
  nameRegex?: boolean;
  id?: string;
  reusable?: boolean;
}

export interface QueryHit {
  id: string;
  name?: string;
  type: string;
  path: string;
}

export function query(doc: PenDocument, filter: QueryFilter): QueryHit[] {
  const index = buildIndex(doc);
  const re = filter.name && filter.nameRegex ? new RegExp(filter.name) : null;
  const hits: QueryHit[] = [];
  for (const [id, ref] of index) {
    const node = ref.node;
    if (filter.type !== undefined && node['type'] !== filter.type) continue;
    if (filter.id !== undefined && id !== filter.id) continue;
    if (filter.reusable !== undefined && Boolean(node['reusable']) !== filter.reusable) continue;
    if (filter.name !== undefined) {
      const name = typeof node['name'] === 'string' ? node['name'] : '';
      if (re ? !re.test(name) : name !== filter.name) continue;
    }
    hits.push({
      id,
      name: typeof node['name'] === 'string' ? node['name'] : undefined,
      type: String(node['type'] ?? '?'),
      path: ref.path,
    });
  }
  return hits;
}

/** 文档根伪 id：写路径早就认它（`insert` 的 parent），读路径也该认，否则只能逐块取顶层节点 */
export const ROOT_ID = 'root';

export type GetResult = {
  node: unknown;
  /** 子树是否因 depth 被截断 */
  truncated: boolean;
};

/**
 * 取单节点子树；depth=0 只取本节点，children 以 [...] 标记省略。
 * `id='root'` 永远取文档根（depth 1 = 每块画板一层）：root 是保留给文档根的伪 id（S4），
 * 真实节点占用 root 是非法状态（validate 报 error，insert 拒绝）。
 */
export function get(doc: PenDocument, id: string, depth = Infinity): GetResult | null {
  const root: AnyNode = { id: ROOT_ID, type: 'document', children: doc.children };
  const source = id === ROOT_ID ? root : buildIndex(doc).get(id)?.node;
  if (!source) return null;
  let truncated = false;
  const copy = (node: AnyNode, d: number): AnyNode => {
    const out: AnyNode = { ...node };
    const kids = out['children'];
    if (Array.isArray(kids)) {
      if (d <= 0 && kids.length > 0) {
        out['children'] = ['…'];
        truncated = true;
      } else if (d > 0) {
        out['children'] = kids.map((k) => (k && typeof k === 'object' ? copy(k as AnyNode, d - 1) : k));
      }
    }
    return out;
  };
  return { node: copy(source, depth), truncated };
}

export interface UpdateResult {
  changed: string[];
}

/** 浅合并更新节点属性。id 与 type 不可通过 update 改变；合并后的节点（含子树）必须过 schema（S2）。 */
export function update(doc: PenDocument, id: string, patch: Record<string, unknown>): UpdateResult {
  if (id === ROOT_ID) throw new Error('root 是文档根，不能 update');
  const index = buildIndex(doc);
  const ref = index.get(id);
  if (!ref) throw new Error(`节点不存在：${id}`);
  if ('id' in patch && patch['id'] !== id) throw new Error('禁止通过 update 修改 id');
  if ('type' in patch && patch['type'] !== ref.node['type']) throw new Error('禁止通过 update 修改 type（用 replace 语义）');
  // 先在副本上合并并校验（含子树）：不合法就不动原件，也不落盘
  const merged: AnyNode = { ...ref.node, ...patch };
  const issues = nodeSchemaIssues(merged);
  if (issues.length > 0) {
    const first = issues[0];
    throw new Error(`节点字段不合法（${id}）：${first ? `${first.path}: ${first.message}` : '未知错误'}`);
  }
  const changed: string[] = [];
  for (const [k, v] of Object.entries(patch)) {
    if (ref.node[k] !== v) {
      ref.node[k] = v;
      changed.push(k);
    }
  }
  return { changed };
}

/** 插入时被重排/补齐的子树 id（from 缺省 = 原来没有 id，这次补上） */
export interface RenamedId {
  from?: string;
  to: string;
}

export interface InsertResult {
  id: string;
  renamed: RenamedId[];
}

/**
 * 插入子节点。已知类型（及整棵子树）走严格 schema，未知类型宽松透传；
 * 顶层 id 显式给出且冲突 → 拒绝；子树里的后代缺 id / 冲突 / 占用保留字 root → 自动补/换新 id 并返回对照（S3/S4）。
 */
export function insert(doc: PenDocument, parentId: string | 'root', node: unknown, index?: number): InsertResult {
  if (!node || typeof node !== 'object' || Array.isArray(node)) throw new Error('插入节点必须是对象');
  // 深拷：下面会改写子树 id；不好把调用方的对象改脏（JSON 数据可 structuredClone）
  const draft = structuredClone(node) as Record<string, unknown>;
  const type = draft['type'];
  if (typeof type !== 'string') throw new Error('插入节点缺少 type 字段');
  const taken = new Set(collectIds(doc.children));
  if (typeof draft['id'] === 'string' && draft['id'] !== '') {
    if (draft['id'] === ROOT_ID) throw new Error(`id 不可用（保留给文档根）：${ROOT_ID}`);
    if (taken.has(draft['id'])) throw new Error(`id 已存在：${draft['id']}`);
  } else {
    draft['id'] = genId(taken);
  }
  const renamed: RenamedId[] = [];
  const used = new Set(taken);
  used.add(String(draft['id']));
  const fixDescendants = (current: AnyNode): void => {
    const kids = current['children'];
    if (!Array.isArray(kids)) return;
    for (const raw of kids) {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) continue;
      const child = raw as AnyNode;
      const oldId = child['id'];
      const clash = typeof oldId !== 'string' || oldId === '' || oldId === ROOT_ID || used.has(oldId);
      if (clash) {
        const fresh = genId(used);
        child['id'] = fresh;
        renamed.push(typeof oldId === 'string' && oldId !== '' ? { from: oldId, to: fresh } : { to: fresh });
        used.add(fresh);
      } else {
        used.add(oldId);
      }
      fixDescendants(child);
    }
  };
  fixDescendants(draft);
  const issues = nodeSchemaIssues(draft);
  if (issues.length > 0) {
    const first = issues[0];
    throw new Error(`插入节点不合法：${first ? `${first.path}: ${first.message}` : '未知错误'}`);
  }
  const parsed = schemaForType(type).safeParse(draft);
  if (!parsed.success) {
    const first = parsed.error.issues[0];
    throw new Error(`插入节点不合法：${first ? `${first.path.map(String).join('/')}: ${first.message}` : '未知错误'}`);
  }
  const target = parsed.data as AnyNode;
  let container: AnyNode | null = null;
  if (parentId !== ROOT_ID) {
    const idx = buildIndex(doc).get(parentId);
    if (!idx) throw new Error(`父节点不存在：${parentId}`);
    if (!Array.isArray(idx.node['children'])) idx.node['children'] = [];
    container = idx.node;
  }
  const kids = [...childrenOf(container, doc)];
  if (index === undefined) {
    kids.push(target);
  } else {
    if (index < 0 || index > kids.length) throw new Error(`index 越界：${index}`);
    kids.splice(index, 0, target);
  }
  setChildren(container, doc, kids);
  return { id: String(target['id']), renamed };
}

/** 删除节点（含子树）。按索引解析出的那个节点对象删除（重复 id 的旧文档里也只删一个）；返回被删节点。 */
export function remove(doc: PenDocument, id: string): PenNode {
  if (id === ROOT_ID) throw new Error('root 是文档根，不能删除');
  const index = buildIndex(doc);
  const ref = index.get(id);
  if (!ref) throw new Error(`节点不存在：${id}`);
  const container = ref.parent;
  const kids = childrenOf(container, doc);
  const at = kids.indexOf(ref.node);
  if (at === -1) throw new Error(`节点不存在：${id}`);
  setChildren(container, doc, [...kids.slice(0, at), ...kids.slice(at + 1)]);
  return ref.node as PenNode;
}

/** 移动/重排：把节点挂到新父（或根）下指定位置。 */
export function move(doc: PenDocument, id: string, newParentId: string | 'root', index?: number): void {
  if (id === ROOT_ID) throw new Error('root 是文档根，不能移动');
  if (newParentId === id) throw new Error('不能把节点移动到自己下面');
  const indexMap = buildIndex(doc);
  const ref = indexMap.get(id);
  if (!ref) throw new Error(`节点不存在：${id}`);
  // 防环：newParent 不能在 id 的子树里
  let ancestor: AnyNode | null = newParentId === ROOT_ID ? null : (indexMap.get(newParentId)?.node ?? null);
  while (ancestor !== null) {
    if (ancestor['id'] === id) throw new Error('不能把节点移动到它自己的子树下（会成环）');
    const next = indexMap.get(String(ancestor['id']))?.parent ?? null;
    if (next === null) break;
    ancestor = next;
  }
  // 记下原位置（容器 + 索引）：回滚不能靠 id 再找，重复 id 旧文档里那条路有歧义
  const originalParent = ref.parent;
  const originalAt = childrenOf(originalParent, doc).indexOf(ref.node);
  const node = remove(doc, id);
  try {
    insert(doc, newParentId, node, index);
  } catch (cause) {
    const kids = [...childrenOf(originalParent, doc)];
    kids.splice(originalAt < 0 ? kids.length : originalAt, 0, node);
    setChildren(originalParent, doc, kids);
    throw new Error(`移动失败已回滚：${cause instanceof Error ? cause.message : String(cause)}`, { cause });
  }
}

export type BatchOp =
  | { op: 'update'; id: string; patch: Record<string, unknown> }
  | { op: 'insert'; parent: string | 'root'; node: unknown; index?: number }
  | { op: 'delete'; id: string }
  | { op: 'move'; id: string; parent: string | 'root'; index?: number };

/** 批量原子操作：在深克隆上顺序执行，任一步失败整体作废，返回新文档。 */
export function batch(doc: PenDocument, ops: BatchOp[]): PenDocument {
  const clone = structuredClone(doc);
  let i = 0;
  for (const op of ops) {
    try {
      switch (op.op) {
        case 'update':
          update(clone, op.id, op.patch);
          break;
        case 'insert':
          insert(clone, op.parent, structuredClone(op.node), op.index);
          break;
        case 'delete':
          remove(clone, op.id);
          break;
        case 'move':
          move(clone, op.id, op.parent, op.index);
          break;
      }
    } catch (cause) {
      throw new Error(`batch 第 ${i} 步（${op.op}）失败，整体未生效：${cause instanceof Error ? cause.message : String(cause)}`, { cause });
    }
    i++;
  }
  return clone;
}
