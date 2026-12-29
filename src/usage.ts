/**
 * CLI 命令树：`paintress help`、`paintress <cmd> --help` 与测试共用这一份。
 *
 * 为什么单独一张表：以前完整用法是 `cli.ts` 顶部的一段注释 —— 注释不会漂移，但也永远不会
 * 被打印出来，于是 `paintress preset set` 的参数顺序只能靠猜（见 specs/使用面收口 §③）。
 * 这里写明的东西是**拉取式**的：不进 MCP 提示词，要的时候一条命令打出来。
 *
 * 写法纪律：`usage` 是能直接粘贴的语法，`example` 只在参数顺序/引号容易搞错时给，
 * `flags` 只列这条命令真会读的 flag（parseArgv 的白名单在 cli.ts）。
 */
export interface CommandUsage {
  /** 顶层命令名，或「命令 + 子动作」两级写法（如 `preset set`） */
  name: string;
  /** 总览里的一行摘要；子动作不用写 */
  summary?: string;
  /** 语法；多行用 \n（同一命令的第二种形态） */
  usage: string;
  /** 一个能直接跑的样例 */
  example?: string;
  /** 该命令会读的 flag */
  flags?: string;
}

export const TOP_USAGE = 'paintress <command> …（paintress help <command> 看单个命令的完整用法）';

export const USAGE: readonly CommandUsage[] = [
  { name: 'mcp', summary: '启动 stdio MCP server（客户端配置用它）', usage: 'paintress mcp' },
  {
    name: 'web',
    summary: '确保查看器在跑并立刻返回（幂等）',
    usage: 'paintress web [--port n] [--bind auto|loopback|all] [--idle ms] [--foreground] [--no-open]',
    example: 'paintress web',
    flags: '--port --bind --idle --foreground --no-open',
  },
  { name: 'ping', summary: '查看器是否在运行', usage: 'paintress ping' },
  { name: 'status', summary: '已注册的项目列表', usage: 'paintress status' },
  {
    name: 'watch',
    summary: '注册要跟踪的目录',
    usage: 'paintress watch <name> <dir> [--depth 1..6] [--force]',
    example: 'paintress watch acme/shop design/',
  },
  { name: 'unwatch', summary: '移除已注册项目', usage: 'paintress unwatch <name>' },
  { name: 'attach', summary: '保持连接作为存活信号（前台）', usage: 'paintress attach <name>' },
  { name: 'stop', summary: '停止查看器', usage: 'paintress stop' },
  {
    name: 'new',
    summary: '新建设计稿（只建空画板）',
    usage: 'paintress new <file> [--name n] [--width n] [--height n] [--fill c] [--layout vertical|horizontal|none] [--padding n] [--gap n] [--force]',
    example: 'paintress new design/home.ptr --width 375 --height 812',
  },
  {
    name: 'convert',
    summary: '把 .pen 转成 .ptr（源文件不动）',
    usage: 'paintress convert <file.pen> [out.ptr] [--force]',
  },
  {
    name: 'project',
    summary: '项目根与两个设计系统文件（按需创建）',
    usage: 'paintress project [dir]',
  },
  { name: 'info', summary: '文档概要（画板带静态 x/y/w/h，自动尺寸可为 0）', usage: 'paintress info <file>' },
  {
    name: 'query',
    summary: '按类型 / 名字 / id 找节点',
    usage: 'paintress query <file> [--type t] [--name n] [--regex] [--id i] [--reusable]',
    example: "paintress query design/home.ptr --type text --name '标题'",
  },
  {
    name: 'get',
    summary: '取一个节点子树（root 永远指文档根）',
    usage: 'paintress get <file> <id> [--depth n]',
    example: 'paintress get design/home.ptr root --depth 1   # 每块画板一层，带 x/y/宽高',
  },
  {
    name: 'update',
    summary: '浅合并一个节点的属性',
    usage: "paintress update <file> <id> '<patch-json>'",
    example: `paintress update design/home.ptr title '{"content":"首页"}'`,
  },
  {
    name: 'insert',
    summary: '插入一个子节点（缺 id 自动生成；冲突后代自动重排）',
    usage: "paintress insert <file> <parent|root> '<node-json>' [--index n]",
    example: `paintress insert design/home.ptr root '{"type":"frame","name":"Card"}'`,
  },
  { name: 'delete', summary: '删节点及其子树', usage: 'paintress delete <file> <id>' },
  { name: 'move', summary: '改父节点或顺序', usage: 'paintress move <file> <id> <parent> [--index n]' },
  {
    name: 'batch',
    summary: '一次做多步（任一步失败整体作废）',
    usage: "paintress batch <file> '<ops-json>'",
    example: `paintress batch design/home.ptr '[{"op":"update","id":"title","patch":{"content":"A"}}]'`,
  },
  { name: 'validate', summary: '结构校验 + 语义 warning', usage: 'paintress validate <file>' },
  { name: 'audit', summary: '设计系统审计（只读）', usage: 'paintress audit <file>' },
  {
    name: 'establish',
    summary: '从重复字面量提议 token / 预设组',
    usage: 'paintress establish <file> [--apply] [--min-uses n]',
  },
  {
    name: 'adjust',
    summary: '预览并应用一次 token 或组属性改动',
    usage: 'paintress adjust <file> --key k --value v [--apply]\n  paintress adjust <file> --group g --prop p --value v [--apply]',
    example: "paintress adjust design/home.ptr --key color-brand --value '#2563EB'",
  },
  {
    name: 'render',
    summary: '渲染成独立 HTML',
    usage: 'paintress render <file> <out.html> [--embed-fonts]',
  },
  {
    name: 'shot',
    summary: '截图成 PNG（给 agent 自己看）',
    usage: 'paintress shot <file> <out.png> [--scale 0.2..2] [--board id|name]',
    example: 'paintress shot design/home.ptr /tmp/home.png --scale 0.8',
  },

  {
    name: 'preset',
    summary: '项目 token 与预设组（list/set/remove/seed/groups/set-group/remove-group）',
    usage: 'paintress preset <list|set|remove|seed|groups|set-group|remove-group> …（paintress help preset set 看单条）',
  },
  { name: 'preset list', usage: 'paintress preset list [dir]', summary: '列出全部 token 与预设组' },
  {
    name: 'preset set',
    usage: "paintress preset set <dir> <key> <color|radius|spacing|fontSize|font> <value> [--name n]\n  paintress preset set <dir> '<tokens-json>' [--verbose]",
    example: `paintress preset set design/ '[{"key":"color-brand","type":"color","value":"#205080"}]'`,
    flags: '--name --verbose',
  },
  {
    name: 'preset remove',
    usage: 'paintress preset remove <dir> <key...> [--verbose]',
    flags: '--verbose',
  },
  {
    name: 'preset seed',
    usage: 'paintress preset seed [dir] [--apply] [--force]',
    example: 'paintress preset seed design/ --apply   # 预设文件损坏时加 --force：先把坏文件改名 .bak-<时间戳> 再重建',
  },
  { name: 'preset groups', usage: 'paintress preset groups [dir]' },
  {
    name: 'preset set-group',
    usage: "paintress preset set-group <dir> <group> <target> '<props-json>'",
    example: `paintress preset set-group design/ card rectangle '{"fill":"$color-surface","cornerRadius":"$radius-md"}'`,
  },
  { name: 'preset remove-group', usage: 'paintress preset remove-group <dir> <group>' },

  {
    name: 'component',
    summary: '项目组件库（list/insert/add）',
    usage: 'paintress component <list|insert|add> …（paintress help component insert 看单条）',
  },
  { name: 'component list', usage: 'paintress component list [dir]' },
  {
    name: 'component insert',
    usage: 'paintress component insert <file> <component-id> [--parent p] [--index n]',
  },
  {
    name: 'component add',
    usage: 'paintress component add <file> <node-id> [--name n] [--parent p] [--index n]',
  },

  {
    name: 'font',
    summary: '项目字体注册表（list/add/remove/default）',
    usage: 'paintress font <list|add|remove|default> …（paintress help font add 看单条）',
  },
  { name: 'font list', usage: 'paintress font list [dir]' },
  {
    name: 'font add',
    usage: "paintress font add <dir> <family> <web|css|file|system|bundle> [source] [--preview x] [--note n] [--metrics '<json>']",
    example: "paintress font add design/ Inter web 'https://fonts.googleapis.com/css2?family=Inter'",
  },
  { name: 'font remove', usage: 'paintress font remove <dir> <family>' },
  { name: 'font default', usage: 'paintress font default <dir> <token-or-family>' },

  { name: 'mcp-config', summary: '打印某客户端的 MCP 配置片段', usage: 'paintress mcp-config [client]' },
  {
    name: 'install',
    summary: '把 paintress 写进客户端配置',
    usage: 'paintress install [client...] [--dry-run] [--opencode-layout auto|legacy|v2]',
  },
  { name: 'doctor', summary: '检查各客户端配置与网络/查看器状态', usage: 'paintress doctor' },
  { name: 'help', summary: '帮助（本条命令）', usage: 'paintress help [command]', example: 'paintress help preset set' },
];

/** 命令名是否在表里（`preset` 这种一级名也算命中，只要它有子动作） */
export function hasUsage(name: string): boolean {
  return USAGE.some((entry) => entry.name === name || entry.name.startsWith(`${name} `));
}

/** 该命令名 + 它的子动作（`preset` → list/set/remove/…） */
function entriesFor(name: string): CommandUsage[] {
  return USAGE.filter((entry) => entry.name === name || entry.name.startsWith(`${name} `));
}

function block(entry: CommandUsage): string {
  const lines = [`paintress ${entry.name}`, ''];
  const usageLines = entry.usage.split('\n');
  lines.push(`  usage:   ${usageLines[0]}`);
  for (const extra of usageLines.slice(1)) lines.push(`           ${extra.trim()}`);
  if (entry.example !== undefined) lines.push(`  example: ${entry.example}`);
  if (entry.flags !== undefined) lines.push(`  flags:   ${entry.flags}`);
  return lines.join('\n');
}

/**
 * 渲染帮助：无参数给总览 + 每条命令一行；给命令名给该命令（含子动作）的完整块。
 * 未知命令不抛错 —— 帮助永远打得出来，末尾点明「没有这条命令」。
 */
export function renderHelp(name?: string): string {
  if (name === undefined || name === '') {
    const rows = USAGE.filter((entry) => !entry.name.includes(' ')).map((entry) => {
      const pad = ' '.repeat(Math.max(1, 14 - entry.name.length));
      return `  ${entry.name}${pad}${entry.summary ?? ''}`;
    });
    return [TOP_USAGE, '', ...rows, '', 'paintress help <command> 看单个命令的参数与例子'].join('\n');
  }
  const entries = entriesFor(name);
  if (entries.length === 0) {
    return `${TOP_USAGE}\n\n没有这条命令：${name}（paintress help 看全部）`;
  }
  return entries.map(block).join('\n\n');
}
