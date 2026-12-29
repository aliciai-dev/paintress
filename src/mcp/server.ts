import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { VERSION } from '../shared/version.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { TOOLS } from './tools.js';
import { INSTRUCTIONS } from './instructions.js';
import { autoRegister, closeViewerHandles, ensureViewer } from '../web/autoregister.js';

const SERVER_NAME = 'paintress';
const SERVER_VERSION = VERSION;

/** 恒会写文件的节点级工具 */
const NODE_WRITE_TOOLS = new Set([
  'paintress_new',
  'paintress_update',
  'paintress_insert',
  'paintress_delete',
  'paintress_move',
  'paintress_batch',
]);

/**
 * 这次调用会不会改项目/设计稿文件：决定写前是否要 ensure 查看器。
 * 旧实现只认 6 个节点写工具，preset seed --apply / font add / component insert / establish --apply 等
 * 第一次写入都不会拉起查看器，和 instructions 的承诺不一致。
 */
export function shouldEnsureViewer(name: string, args: Record<string, unknown>): boolean {
  if (NODE_WRITE_TOOLS.has(name)) return true;
  if (name === 'paintress_convert') return true;
  if (name === 'paintress_preset' && args['action'] === 'seed') return args['apply'] === true;
  if (name === 'paintress_preset' || name === 'paintress_font' || name === 'paintress_component') {
    const action = typeof args['action'] === 'string' ? args['action'] : 'list';
    return action !== 'list';
  }
  if (name === 'paintress_establish' || name === 'paintress_adjust') return args['apply'] === true;
  if (name === 'paintress_project') return args['ensure'] !== false;
  return false;
}

export interface McpServerOptions {
  /**
   * 写工具执行前确保查看器在跑（幂等）。只在 stdio 入口开启：
   * 测试 / 嵌入场景不希望一次写操作就拉起后台进程。
   */
  ensureViewerBeforeWrite?: boolean;
}

/** 构建 MCP server：把共享工具注册到 stdio 协议上 */
export function createMcpServer(opts: McpServerOptions = {}): McpServer {
  const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, { instructions: INSTRUCTIONS });
  for (const [name, def] of Object.entries(TOOLS)) {
    server.registerTool(
      name,
      { description: def.description, inputSchema: def.inputSchema },
      async (args) => {
        try {
          if (opts.ensureViewerBeforeWrite === true && shouldEnsureViewer(name, args as Record<string, unknown>)) {
            await ensureViewerQuiet();
          }
          const payload = await def.run(args as Record<string, unknown>);
          return { content: [{ type: 'text' as const, text: JSON.stringify(payload, null, 2) }] };
        } catch (cause) {
          return {
            content: [{ type: 'text' as const, text: cause instanceof Error ? cause.message : String(cause) }],
            isError: true,
          };
        }
      },
    );
  }
  return server;
}

/**
 * 父进程看门狗：stdio MCP server 必须随宿主死亡而退出，否则变成孤儿进程
 * （MCP 生态的已知问题）。两道保险：ppid 变化 + stdin EOF。
 */
function installParentWatchdog(): void {
  const parentPid = process.ppid;
  const timer = setInterval(() => {
    if (process.ppid !== parentPid) {
      exitClean(0);
    }
    try {
      process.kill(parentPid, 0);
    } catch {
      exitClean(0);
    }
  }, 5000);
  timer.unref();
  // stdin 关闭通常也意味着宿主已退出；不消费数据，只监听结束
  process.stdin.on('end', () => exitClean(0));
  process.stdin.on('close', () => exitClean(0));
}

/**
 * attach 连接引用：由 autoregister 持有（ensureViewer 每次调用都会复用/刷新）。
 * 退出时显式关闭——比等 OS 回收更快让 daemon 看到 we're gone。
 */
function exitClean(code = 0): never {
  closeViewerHandles();
  process.exit(code);
}

/** 写之前补一次查看器：best-effort，失败不阻断写入（人看不到图，但文件还是要改） */
async function ensureViewerQuiet(): Promise<void> {
  try {
    await ensureViewer();
  } catch (cause) {
    process.stderr.write(
      `paintress: 写操作前自动拉起查看器失败（${cause instanceof Error ? cause.message : String(cause)}）\n`,
    );
  }
}

/** 自动注册自身（best-effort，失败不阻断 MCP） */
async function registerSelf(): Promise<void> {
  const res = await autoRegister();
  if (res) {
    process.stderr.write(`paintress: 已注册项目 "${res.project}"（${res.url}）\n`);
  }
}

/** CLI `paintress mcp` 入口：stdio transport + 自动注册 */
export async function runStdioServer(): Promise<void> {
  const server = createMcpServer({ ensureViewerBeforeWrite: true });
  const transport = new StdioServerTransport();
  await server.connect(transport);
  installParentWatchdog();
  void registerSelf();
}
