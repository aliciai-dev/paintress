/**
 * 前后端共享的 API 类型（纯类型，无运行时依赖）。
 * 服务端 src/web/marks.ts 与前端 ui/src/api.ts 都从这里引用，
 * 避免同一契约在两侧各写一份导致漂移。
 */

/** 会话级标记：用户在浏览器里点击的节点被分配短号 #1 #2… */
export interface Mark {
  /** 短号，从 1 递增（全局，跨项目不重复） */
  shortId: number;
  project: string;
  /** 设计稿相对路径（点击时所在文件）；节点 id 只在文件内唯一，缺了它就无法唯一定位 */
  file?: string;
  nodeId: string;
  name?: string;
  type?: string;
  /**
   * 祖先链：一站一个节点，根 → 叶；首段是画板（顶层节点的名字）。
   * 无名字的节点记作 `(frame)` —— 名字里可以自带 ` / `，所以按段存、不按分隔符拆。
   */
  path: string[];
  at: number;
}

/** 设计稿列表元信息（侧栏「最近编辑」标识用） */
export interface DesignFileMeta {
  /** 文件 mtime（epoch ms） */
  mtime: number;
}

/** 一份稿的一次写入记录：金边与列表金点共用同一份数据 */
export interface FileChange {
  file: string;
  at: number;
  ids: string[];
}

/**
 * 注册表 SSE 通道（`/events` 无 project 参数）的 `designs` 事件。
 * 三组字段互补：`mtime`（磁盘变了）、`ids`（agent 写了）、`cleared`（agent 收工撤高亮）。
 * `project` 必填：这条通道是所有项目共用的。
 */
export interface DesignsEvent {
  project: string;
  path: string;
  at: number;
  mtime?: number;
  ids?: string[];
  cleared?: true;
}

/** 创建标记的入参 */
export interface MarkInput {
  project: string;
  file?: string;
  nodeId: string;
  name?: string;
  type?: string;
  path?: string[];
}
