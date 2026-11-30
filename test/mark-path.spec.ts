import { describe, expect, it } from 'vitest';
import {
  PATH_SEPARATOR,
  formatPath,
  locationOf,
  segmentOf,
  segmentsOf,
  type ChainNode,
} from '../ui/src/mark-path.js';

/**
 * 标记路径回归（specs/marks-path-find-board.md M1）：
 * 节点名里本来就有 ` / `，路径只能按段存 —— 一旦拼成字符串再拆，一块画板就被读成三层。
 */

const chain: ChainNode[] = [
  { name: 'Shell / Browse / View', type: 'frame' },
  { name: 'Workspace / View', type: 'frame' },
  { type: 'frame' },
  { name: 'Title', type: 'text' },
];

describe('标记路径的段化', () => {
  it('名字里的斜杠不切段：一层就是一个节点', () => {
    const segments = segmentsOf(chain);
    expect(segments).toEqual(['Shell / Browse / View', 'Workspace / View', '(frame)', 'Title']);
  });

  it('无名节点带圆括号，和真名就叫 frame 的节点分得开', () => {
    expect(segmentOf({ type: 'frame' })).toBe('(frame)');
    expect(segmentOf({ name: '', type: 'text' })).toBe('(text)');
    expect(segmentOf({ name: 'frame', type: 'frame' })).toBe('frame');
  });

  it('位置段去掉末端：末端已经是标记第一行的节点名', () => {
    expect(locationOf(segmentsOf(chain))).toEqual(['Shell / Browse / View', 'Workspace / View', '(frame)']);
  });

  it('标记本身是画板时位置段为空', () => {
    expect(locationOf(['App'])).toEqual([]);
    expect(locationOf([])).toEqual([]);
  });
});

describe('标记路径的显示', () => {
  it('用 › 连接，名字里的 / 原样保留', () => {
    expect(formatPath(segmentsOf(chain))).toBe('Shell / Browse / View › Workspace / View › (frame) › Title');
  });

  it('按分隔符切开能还原成同一串段（名字里不会有 ›）', () => {
    const segments = segmentsOf(chain);
    expect(formatPath(segments).split(PATH_SEPARATOR)).toEqual(segments);
  });

  it('空数组拼出空串，调用方据此决定不渲染这一行', () => {
    expect(formatPath([])).toBe('');
  });
});
