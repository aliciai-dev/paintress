/**
 * 标记路径：祖先链 → 段数组 → 显示串。
 *
 * 设计稿里的节点 name 本身常带 ` / `（`Shell / Browse / View`、`Tile / 5`），
 * 所以路径不能拼成一个再按 ` / ` 分开的字符串 —— 那会把一块画板读成三层。
 * 段数组保证「一段 = 一个节点」，显示时用 ` › ` 连接（名字里几乎不会出现）。
 * 纯函数、无 DOM：根 tsconfig 不带 DOM lib，测试要能直接 import。
 */

/** 祖先链的一环：就是渲染器给每个节点打的 data-node-name / data-node-type */
export interface ChainNode {
  name?: string | undefined;
  type: string;
}

/** 层级分隔符：必须与名字里的 `/` 区分开 */
export const PATH_SEPARATOR = ' › ';

/** 无名节点记作 `(frame)`，免得和真名就叫 frame 的节点混起来 */
export function segmentOf(node: ChainNode): string {
  const name = node.name ?? '';
  return name === '' ? `(${node.type})` : name;
}

/** 祖先链（根 → 叶）→ 段数组；首段永远是画板（顶层节点的名字） */
export function segmentsOf(chain: readonly ChainNode[]): string[] {
  return chain.map(segmentOf);
}

/**
 * 位置段：去掉末端。
 * 末端就是标记第一行已经写着的节点名，第二行只该回答「它在哪」。
 * 单段链（标记本身是画板）返回空数组，由调用方决定不渲染。
 */
export function locationOf(segments: readonly string[]): string[] {
  return segments.slice(0, -1);
}

/** 段数组 → 一行显示串 */
export function formatPath(segments: readonly string[]): string {
  return segments.join(PATH_SEPARATOR);
}
