import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { isBrowserActive, startDaemon, type DaemonHandle } from '../src/web/daemon.js';
import { sendRequest, attachPersistent, isDaemonRunning } from '../src/web/client.js';
import { connect } from 'node:net';
import { deriveProjectName, lockPath, pidPath, safeJoin, sanitizeProjectName, socketPath } from '../src/web/paths.js';
import { DEFAULT_DEPTH, MAX_DEPTH, Registry } from '../src/web/registry.js';

const PROJECT = 'test-proj';

let home: string;
let daemon: DaemonHandle;
let projectDir: string;
let baseUrl: string;

/** 等 daemon 真的退干净（socket 消失）；固定 sleep 在慢机器上会误报 */
async function waitUntilGone(timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (isDaemonRunning()) {
    if (Date.now() > deadline) throw new Error(`daemon 在 ${timeoutMs}ms 内没有退出`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

beforeAll(async () => {
  home = mkdtempSync(join(tmpdir(), 'paintress-home-'));
  process.env['PAINTRESS_HOME'] = home;

  projectDir = mkdtempSync(join(tmpdir(), 'paintress-proj-'));
  copyFileSync(join(import.meta.dirname, 'fixtures/basic.pen'), join(projectDir, 'design.pen'));
  // 嵌套目录，验证递归列举
  const nested = join(projectDir, 'sub');
  require('node:fs').mkdirSync(nested, { recursive: true });
  copyFileSync(join(import.meta.dirname, 'fixtures/ref.pen'), join(nested, 'ref.pen'));

  daemon = await startDaemon({ port: 0, idleTimeoutMs: 10 * 60_000, idleCheckMs: 5_000, quiet: true });
  baseUrl = `http://127.0.0.1:${daemon.port}`;
});

afterAll(async () => {
  await daemon.close();
  rmSync(home, { recursive: true, force: true });
  rmSync(projectDir, { recursive: true, force: true });
  delete process.env['PAINTRESS_HOME'];
});

describe('单实例与生命周期', () => {
  it('控制面 socket 已就绪', () => {
    expect(isDaemonRunning()).toBe(true);
  });

  it('重复启动被拒绝（lock 生效）', async () => {
    await expect(startDaemon({ port: 0, quiet: true })).rejects.toThrow(/已在运行/);
  });

  it('ping 返回 pid、端口与项目数', async () => {
    const res = await sendRequest({ kind: 'ping' });
    expect(res.ok).toBe(true);
    if (res.ok && 'pong' in res) {
      expect(res.pid).toBe(daemon.pid);
      expect(res.port).toBe(daemon.port);
      expect(typeof res.projects).toBe('number');
    }
  });
});

describe('项目注册', () => {
  it('watch 注册目录并统计设计稿', async () => {
    const res = await sendRequest({ kind: 'watch', project: PROJECT, dir: projectDir });
    expect(res.ok).toBe(true);
    if (res.ok && 'watched' in res) {
      expect(res.project.name).toBe(PROJECT);
      expect(res.project.fileCount).toBe(2); // design.pen + sub/ref.pen
    }
  });

  it('同名不同目录被拒绝', async () => {
    const other = mkdtempSync(join(tmpdir(), 'paintress-other-'));
    try {
      const res = await sendRequest({ kind: 'watch', project: PROJECT, dir: other });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error).toMatch(/已被|占用/);
    } finally {
      rmSync(other, { recursive: true, force: true });
    }
  });

  it('attach 计入 agentConns，断开后归零', async () => {
    const handle = await attachPersistent(PROJECT);
    const before = await sendRequest({ kind: 'status' });
    if (before.ok && 'version' in before) {
      expect(before.projects.find((p) => p.name === PROJECT)?.agentConns).toBe(1);
    }
    handle.close();
    await new Promise((r) => setTimeout(r, 150));
    const after = await sendRequest({ kind: 'status' });
    if (after.ok && 'version' in after) {
      expect(after.projects.find((p) => p.name === PROJECT)?.agentConns).toBe(0);
    }
  });

  it('attach 未注册项目报错', async () => {
    await expect(attachPersistent('不存在')).rejects.toThrow(/未注册/);
  });
});

describe('HTTP 路由', () => {
  it('GET /api/projects 返回项目 JSON', async () => {
    const res = await fetch(`${baseUrl}/api/projects`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; projects: { name: string; depth: number }[]; pid: number };
    expect(body.ok).toBe(true);
    expect(body.pid).toBe(daemon.pid);
    const hit = body.projects.find((p) => p.name === PROJECT);
    expect(hit?.depth).toBe(3);
  });

  it('GET /api/projects/:name/files 返回文件列表', async () => {
    const res = await fetch(`${baseUrl}/api/projects/${PROJECT}/files`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      ok: boolean;
      files: string[];
      depth: number;
      meta: Record<string, { mtime: number }>;
    };
    expect(body.ok).toBe(true);
    expect(body.files.sort()).toEqual(['design.pen', 'sub/ref.pen']);
    expect(body.depth).toBe(3);
    // meta 与 files 逐项对齐：侧栏靠它画「最近编辑」，缺一项就有一行永远不显示时间
    expect(Object.keys(body.meta).sort()).toEqual(['design.pen', 'sub/ref.pen']);
    for (const file of body.files) expect(body.meta[file]?.mtime).toBeGreaterThan(0);
  });

  it('文件被写后 mtime 前进（列表的「刚刚」就靠它）', async () => {
    const read = async (): Promise<number> => {
      const body = (await (await fetch(`${baseUrl}/api/projects/${PROJECT}/files`)).json()) as {
        meta: Record<string, { mtime: number }>;
      };
      return body.meta['design.pen']?.mtime ?? 0;
    };
    const target = join(projectDir, 'design.pen');
    // 退一天：模拟一份很久没动过的稿
    const old = new Date(Date.now() - 24 * 3600_000);
    utimesSync(target, old, old);
    const backdated = await read();
    expect(backdated).toBeLessThan(old.getTime() + 2_000);

    writeFileSync(target, readFileSync(target));
    let after = backdated;
    for (let i = 0; i < 50 && after <= backdated; i++) {
      await new Promise((r) => setTimeout(r, 50));
      after = await read();
    }
    expect(after).toBeGreaterThan(backdated);
  });

  it('改一份已有的稿：注册表通道收到 designs（带 mtime），不用重拉列表', async () => {
    const target = join(projectDir, 'design.pen');
    const controller = new AbortController();
    const stream = await fetch(`${baseUrl}/events`, { signal: controller.signal });
    expect(stream.status).toBe(200);
    const reader = stream.body!.getReader();
    try {
      // 写完内容相同的字节：事件来自文件变化，不靠内容不同
      writeFileSync(target, readFileSync(target));
      let seen = '';
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline && !seen.includes('event: designs')) {
        const chunk = await Promise.race([
          reader.read(),
          new Promise<null>((r) => setTimeout(() => r(null), 200)),
        ]);
        if (chunk === null) continue;
        if (chunk.value !== undefined) seen += new TextDecoder().decode(chunk.value);
        if (chunk.done) break;
      }
      expect(seen).toContain('event: designs');
      expect(seen).toContain('"project":"test-proj"');
      expect(seen).toContain('"path":"design.pen"');
      expect(seen).toMatch(/"mtime":\d+/);
      // 改内容不该触发全量快照：projects 事件只属于增删
      expect(seen).not.toContain('event: projects');
    } finally {
      controller.abort();
    }
  });

  it('同一目录挂两个项目名时，designs 两个名字都推（watcher 按 root 复用）', async () => {
    // MCP 自动注册 + 人工 watch 同一路径时只会有一个监听器（第一个），
    // 若回调直接闭包用 entry.name，第二个项目的行永远收不到自己的事件
    await sendRequest({ kind: 'watch', project: 'alias-of-test-proj', dir: projectDir });
    const target = join(projectDir, 'design.pen');
    const controller = new AbortController();
    const stream = await fetch(`${baseUrl}/events`, { signal: controller.signal });
    expect(stream.status).toBe(200);
    const reader = stream.body!.getReader();
    try {
      writeFileSync(target, readFileSync(target));
      let seen = '';
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline && !(seen.includes('"project":"alias-of-test-proj"') && seen.includes('"project":"test-proj"'))) {
        const chunk = await Promise.race([
          reader.read(),
          new Promise<null>((r) => setTimeout(() => r(null), 200)),
        ]);
        if (chunk === null) continue;
        if (chunk.value !== undefined) seen += new TextDecoder().decode(chunk.value);
        if (chunk.done) break;
      }
      expect(seen).toContain('"project":"test-proj"');
      expect(seen).toContain('"project":"alias-of-test-proj"');
    } finally {
      controller.abort();
      await sendRequest({ kind: 'unwatch', project: 'alias-of-test-proj' });
    }
  });

  it('GET /api/projects/:unknown/files → 404 JSON', async () => {
    const res = await fetch(`${baseUrl}/api/projects/nope/files`);
    expect(res.status).toBe(404);
    expect(((await res.json()) as { ok: boolean }).ok).toBe(false);
  });

  it('GET / 有前端产物时返回 SPA 外壳', async () => {
    const res = await fetch(`${baseUrl}/`);
    expect(res.status).toBe(200);
    const html = await res.text();
    // ui/dist 存在 → SPA 壳（含 #root）；否则降级页（含项目名）
    expect(html.includes('id="root"') || html.includes(PROJECT)).toBe(true);
  });

  it('GET /render/:project/* 直接访问：含 data-node-id、base href、自刷新脚本（带 nonce 与 CSP）', async () => {
    const res = await fetch(`${baseUrl}/render/${PROJECT}/design.pen`);
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain('data-node-id="title"');
    expect(html).toContain(`<base href="/files/${PROJECT}/">`);
    expect(html).toContain('EventSource'); // 直接访问保留热重载
    expect(html).toMatch(/<script nonce="[^"]+">/);
    expect(res.headers.get('content-security-policy')).toMatch(/script-src 'nonce-[^']+'/);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('GET /render/:project/*?embed=1：iframe 模式正文零脚本、CSP 禁脚本、家族清单进 meta', async () => {
    const res = await fetch(`${baseUrl}/render/${PROJECT}/design.pen?embed=1`);
    const html = await res.text();
    expect(res.status).toBe(200);
    expect(html).toContain('data-node-id="title"');
    expect(html).toContain(`<base href="/files/${PROJECT}/">`);
    expect(html).not.toContain('EventSource'); // 由父页面订阅 SSE
    expect(html).not.toContain('<script');
    expect(html).not.toContain('PAINTRESS_FONT_URL');
    expect(res.headers.get('content-security-policy')).toContain("script-src 'none'");
  });

  it('项目 key 带 `/`：路径按最长前缀解析，访问不需要 %2F 转义', async () => {
    const res = await sendRequest({ kind: 'watch', project: 'org/proj', dir: projectDir });
    expect(res.ok).toBe(true);
    try {
      // 项目页地址就是 /org/proj（SPA 回退）
      const page = await fetch(`${baseUrl}/org/proj`);
      expect(page.status).toBe(200);
      expect(await page.text()).toContain('id="root"');

      // render / files 同样用裸 `/` 命中项目，剩余段才是文件路径
      const rendered = await fetch(`${baseUrl}/render/org/proj/design.pen?embed=1`);
      expect(rendered.status).toBe(200);
      const html = await rendered.text();
      expect(html).toContain('data-node-id="title"');
      expect(html).toContain('<base href="/files/org/proj/">');

      // 白名单只放资源（D6）：图片能取，设计稿本身不能走 /files
      writeFileSync(join(projectDir, 'asset.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
      expect((await fetch(`${baseUrl}/files/org/proj/asset.png`)).status).toBe(200);
      expect((await fetch(`${baseUrl}/files/org/proj/design.pen`)).status).toBe(404);
    } finally {
      await sendRequest({ kind: 'unwatch', project: 'org/proj' });
    }
  });

  it('GET /files/:project/* 提供项目静态资源（白名单 + nosniff）', async () => {
    writeFileSync(join(projectDir, 'dot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    const res = await fetch(`${baseUrl}/files/${PROJECT}/dot.png`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('image/png');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('/files 白名单：隐藏文件与非资源扩展名一律 404，svg 带 CSP sandbox', async () => {
    mkdirSync(join(projectDir, '.secret'), { recursive: true });
    writeFileSync(join(projectDir, '.env'), 'SECRET=1\n');
    writeFileSync(join(projectDir, 'page.html'), '<script>alert(1)</script>');
    writeFileSync(join(projectDir, '.secret', 'x.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    writeFileSync(join(projectDir, 'icon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    expect((await fetch(`${baseUrl}/files/${PROJECT}/.env`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/files/${PROJECT}/page.html`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/files/${PROJECT}/.secret/x.png`)).status).toBe(404);
    const svg = await fetch(`${baseUrl}/files/${PROJECT}/icon.svg`);
    expect(svg.status).toBe(200);
    expect(svg.headers.get('content-type')).toBe('image/svg+xml');
    expect(svg.headers.get('content-security-policy')).toBe('sandbox');
  });

  it('/files 放行字体注册表用的项目 CSS（source.kind=css）', async () => {
    writeFileSync(join(projectDir, 'project-font.css'), '@font-face{font-family:Demo;src:url(font.woff2)}');
    const res = await fetch(`${baseUrl}/files/${PROJECT}/project-font.css`);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/css; charset=utf-8');
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await res.text()).toContain('@font-face');
  });

  it('POST /api/marks、DELETE /api/marks、POST /api/fonts 缺 x-paintress 头 → 403', async () => {
    const post = await fetch(`${baseUrl}/api/marks`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({ project: PROJECT, nodeId: 'title' }),
    });
    expect(post.status).toBe(403);
    const del = await fetch(`${baseUrl}/api/marks?project=${PROJECT}`, { method: 'DELETE' });
    expect(del.status).toBe(403);
    const fonts = await fetch(`${baseUrl}/api/fonts?project=${PROJECT}&path=design.pen`, {
      method: 'POST',
      headers: { 'content-type': 'text/plain' },
      body: JSON.stringify({ checked: [], missing: [] }),
    });
    expect(fonts.status).toBe(403);
  });

  it('未知前端路径回退 SPA（200，由前端渲染 404）', async () => {
    const res = await fetch(`${baseUrl}/no-such-project`);
    expect(res.status).toBe(200);
    const html = await res.text();
    expect(html).toContain('id="root"');
  });

  it('路径穿越在 /files 被拦截', async () => {
    const res = await fetch(`${baseUrl}/files/${PROJECT}/%2e%2e%2f%2e%2e%2fetc%2fpasswd`);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('root:');
  });

  it('路径穿越在 /render 被拦截', async () => {
    const res = await fetch(`${baseUrl}/render/${PROJECT}/%2e%2e%2f%2e%2e%2fetc%2fpasswd`);
    expect(res.status).toBe(404);
    expect(await res.text()).not.toContain('root:');
  });
});

describe('关停契约', () => {
  it('close() 可等待：并发关停不会提前 resolve，关完能立刻起新的', async () => {
    await daemon.close();
    const d = await startDaemon({ port: 0, idleTimeoutMs: 10 * 60_000, idleCheckMs: 50, quiet: true });
    // 两个调用同时关：第二个必须等同一个关停 Promise，而不是立刻返回
    await Promise.all([d.close(), d.close()]);
    expect(isDaemonRunning()).toBe(false);
    // 锁已释放，紧接着起新的不会撞「已在运行」；顺手把它留作后续用例的共享实例
    daemon = await startDaemon({ port: 0, quiet: true });
    expect(daemon.pid).toBeGreaterThan(0);
    baseUrl = `http://127.0.0.1:${daemon.port}`;
  }, 15_000);

  it('控制面 socket 挂着不读：关停仍在 2s 超时内完成并释放锁', async () => {
    await daemon.close();
    const d = await startDaemon({ port: 0, idleTimeoutMs: 10 * 60_000, idleCheckMs: 50, quiet: true });
    const sock = connect(socketPath());
    await new Promise<void>((resolve, reject) => {
      sock.once('connect', () => resolve());
      sock.once('error', reject);
    });
    const started = Date.now();
    await d.close();
    const elapsed = Date.now() - started;
    expect(elapsed).toBeLessThan(4000);
    expect(isDaemonRunning()).toBe(false);
    sock.destroy();
    daemon = await startDaemon({ port: 0, quiet: true });
    baseUrl = `http://127.0.0.1:${daemon.port}`;
  }, 20_000);

  it('未捕获异常：优雅关停、释放锁，并非零退出', async () => {
    await daemon.close();
    const d = await startDaemon({ port: 0, idleTimeoutMs: 10 * 60_000, idleCheckMs: 50, quiet: true });
    // onFatal 的「2s 后强退」和 shutdown 完成后的 exit 都必须被截住；
    // 等过强退窗口再恢复，避免真的把 vitest worker 退出。
    const exitSpy = vi.spyOn(process, 'exit').mockImplementation((() => undefined) as never);
    try {
      process.emit('uncaughtException', new Error('review-fatal-probe'));
      await d.close();
      await new Promise((r) => setTimeout(r, 2200));
      expect(exitSpy).toHaveBeenCalledWith(1);
      expect(existsSync(lockPath())).toBe(false);
      expect(existsSync(pidPath())).toBe(false);
      expect(existsSync(socketPath())).toBe(false);
    } finally {
      exitSpy.mockRestore();
    }
    daemon = await startDaemon({ port: 0, quiet: true });
    baseUrl = `http://127.0.0.1:${daemon.port}`;
  }, 20_000);
});

describe('纯函数', () => {
  it('浏览器存活只看活跃 SSE：不看 HTTP 轮询是否超过 30s（P1）', () => {
    expect(isBrowserActive(1)).toBe(true);
    expect(isBrowserActive(2)).toBe(true);
    expect(isBrowserActive(0)).toBe(false);
  });

  it('sanitizeProjectName 清除危险字符，但保留目录层级 `/`', () => {
    expect(sanitizeProjectName('../etc')).toBe('etc');
    expect(sanitizeProjectName('a/b c')).toBe('a/b-c');
    expect(sanitizeProjectName('c-thun/raybend')).toBe('c-thun/raybend');
    expect(sanitizeProjectName('/a//b/')).toBe('a/b');
    expect(sanitizeProjectName('')).toBe('project');
  });

  it('deriveProjectName 取父/自身两级，key 直接带 /', () => {
    expect(deriveProjectName('/home/u/repos/org/proj')).toBe('org/proj');
    expect(deriveProjectName('/proj')).toBe('proj');
  });

  it('safeJoin 拒绝越界与符号链接逃逸', () => {
    const root = '/tmp/xyz-root';
    require('node:fs').mkdirSync(root, { recursive: true });
    expect(safeJoin(root, '../etc/passwd')).toBeNull();
    expect(safeJoin(root, 'a/../../etc/passwd')).toBeNull();
    expect(safeJoin(root, '.../..')).toBeNull();
  });
});

describe('idle 自动退出', () => {
  it('无任何连接且超过 idleTimeout 后自动关闭', async () => {
    await daemon.close();
    const idle = await startDaemon({ port: 0, idleTimeoutMs: 200, idleCheckMs: 50, quiet: true });
    const pid = idle.pid;
    expect(pid).toBeGreaterThan(0);
    // 等待自动退出（轮询：关停是异步的，固定 sleep 在慢机器上会误报）
    await waitUntilGone();
    // 重新拉起供后续用例使用（端口变化，必须同步 baseUrl）
    daemon = await startDaemon({ port: 0, quiet: true });
    baseUrl = `http://127.0.0.1:${daemon.port}`;
  }, 15_000);
});

describe('生命周期策略（无项目/无 agent 时自己收尾）', () => {
  it('空仓 + 无连接 → 很快退出（不再等 idleTimeout 的一小时）', async () => {
    await daemon.close();
    const idle = await startDaemon({ port: 0, emptyGraceMs: 200, idleTimeoutMs: 10 * 60_000, idleCheckMs: 50, quiet: true });
    expect(idle.pid).toBeGreaterThan(0);
    await waitUntilGone();
    daemon = await startDaemon({ port: 0, quiet: true });
    baseUrl = `http://127.0.0.1:${daemon.port}`;
  }, 15_000);

  it('浏览器开着（注册表 SSE）→ 空仓也不立刻退，留给前端倒计时', async () => {
    await daemon.close();
    const live = await startDaemon({ port: 0, emptyGraceMs: 100, emptyBrowserMs: 30_000, idleCheckMs: 50, quiet: true });
    const url = `http://127.0.0.1:${live.port}`;
    const controller = new AbortController();
    const res = await fetch(`${url}/events`, { signal: controller.signal });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    // 读一帧确保注册表通道真的挂上了
    const reader = res.body!.getReader();
    await reader.read();
    await new Promise((r) => setTimeout(r, 500));
    expect(isDaemonRunning()).toBe(true);
    controller.abort();
    // 断开后回到「无连接」规则：很快收尾
    await waitUntilGone();
    daemon = await startDaemon({ port: 0, quiet: true });
    baseUrl = `http://127.0.0.1:${daemon.port}`;
  }, 20_000);
});

describe('注册表 SSE（项目列表自动刷新）', () => {
  it('无 project 参数 → 订阅后 watch 新项目会推 projects 事件', async () => {
    const controller = new AbortController();
    const res = await fetch(`${baseUrl}/events`, { signal: controller.signal });
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();

    // 先订阅，再注册：确保事件是推送而非重放
    const second = mkdtempSync(join(tmpdir(), 'paintress-proj2-'));
    try {
      const watching = sendRequest({ kind: 'watch', project: 'second-proj', dir: second }, 5000);
      let buf = '';
      const deadline = Date.now() + 5000;
      while (Date.now() < deadline && !buf.includes('event: projects')) {
        const { value, done } = await reader.read();
        if (done) break;
        buf += decoder.decode(value, { stream: true });
      }
      await watching;
      expect(buf).toContain('event: projects');
      expect(buf).toContain(': connected'); // 首行注释帧，确认通道已建立
    } finally {
      controller.abort();
      rmSync(second, { recursive: true, force: true });
    }
  });
});

describe('Registry 内部行为', () => {
  it('listDesigns 跳过 node_modules 与隐藏目录', () => {
    const dir = mkdtempSync(join(tmpdir(), 'paintress-scan-'));
    try {
      writeFileSync(join(dir, 'a.pen'), '{}');
      require('node:fs').mkdirSync(join(dir, 'node_modules'), { recursive: true });
      writeFileSync(join(dir, 'node_modules', 'b.pen'), '{}');
      require('node:fs').mkdirSync(join(dir, '.git'), { recursive: true });
      writeFileSync(join(dir, '.git', 'c.pen'), '{}');
      const reg = new Registry();
      const entry = reg.watch('scan', dir);
      expect(reg.listDesigns(entry)).toEqual(['a.pen']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('listDesigns 默认深度 3，只认 .ptr/.pen', () => {
    const dir = mkdtempSync(join(tmpdir(), 'paintress-depth-'));
    try {
      const mk = (p: string, content = '{}'): void => {
        mkdirSync(dirname(join(dir, p)), { recursive: true });
        writeFileSync(join(dir, p), content);
      };
      mk('a.pen');
      mk('d1/b.ptr');
      mk('d1/d2/c.pen');
      mk('d1/d2/d3/e.pen');
      mk('d1/d2/d3/d4/f.pen');
      mk('d1/notes.txt');

      const reg = new Registry();
      const def = reg.watch('depth-default', dir);
      expect(def.depth).toBe(DEFAULT_DEPTH);
      expect(reg.listDesigns(def).sort()).toEqual(['a.pen', 'd1/b.ptr', 'd1/d2/c.pen', 'd1/d2/d3/e.pen']);

      const shallow = reg.watch('depth-1', dir, 1);
      expect(reg.listDesigns(shallow).sort()).toEqual(['a.pen', 'd1/b.ptr']);

      const deep = reg.watch('depth-6', dir, 6);
      expect(reg.listDesigns(deep)).toContain('d1/d2/d3/d4/f.pen');

      const capped = reg.watch('depth-99', dir, 99);
      expect(capped.depth).toBe(MAX_DEPTH);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});


describe('单节点接口（属性面板）', () => {
  const name = 'node-proj';
  let nodeDir: string;

  beforeAll(async () => {
    nodeDir = mkdtempSync(join(tmpdir(), 'paintress-node-'));
    copyFileSync(join(import.meta.dirname, 'fixtures/basic.pen'), join(nodeDir, 'design.pen'));
    await sendRequest({ kind: 'watch', project: name, dir: nodeDir });
  });

  afterAll(async () => {
    await sendRequest({ kind: 'unwatch', project: name }).catch(() => {});
    rmSync(nodeDir, { recursive: true, force: true });
  });

  it('按 id 取到磁盘上的原始节点，并带回变量表', async () => {
    const res = await fetch(`${baseUrl}/api/node?project=${name}&path=design.pen&id=title`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; node: Record<string, unknown>; vars: Record<string, string> };
    expect(body.ok).toBe(true);
    expect(body.node['type']).toBe('text');
    expect(body.node['content']).toBe('Paintress');
    expect(body.vars['accent']).toBe('#6BA3FF');
  });

  it('选中画板也不回传整份子树，只给直接子节点数', async () => {
    const res = await fetch(`${baseUrl}/api/node?project=${name}&path=design.pen&id=rootF`);
    expect(res.status).toBe(200);
    const body = (await res.json()) as { node: Record<string, unknown>; childrenCount: number };
    expect(body.node['children']).toBeUndefined();
    expect(body.childrenCount).toBe(4);
  });

  it('节点不存在 → 404（不猜、不回落到第一个）', async () => {
    const res = await fetch(`${baseUrl}/api/node?project=${name}&path=design.pen&id=nope`);
    expect(res.status).toBe(404);
  });

  it('项目未注册 / 路径穿越 → 4xx', async () => {
    const unknown = await fetch(`${baseUrl}/api/node?project=ghost&path=design.pen&id=title`);
    expect(unknown.status).toBe(404);
    const traversal = await fetch(`${baseUrl}/api/node?project=${name}&path=../../etc/passwd&id=title`);
    expect(traversal.status).toBe(400);
  });
});

describe('会话标记（marks API）', () => {
  beforeAll(async () => {
    // idle 用例可能重启过 daemon，这里确保项目已注册
    await sendRequest({ kind: 'watch', project: PROJECT, dir: projectDir });
  });

  interface MarkBody {
    ok: boolean;
    mark: { shortId: number; nodeId: string; name?: string; path: string[]; file?: string };
  }

  const post = async (body: Record<string, unknown>): Promise<Response> =>
    fetch(`${baseUrl}/api/marks`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-paintress': '1' },
      body: JSON.stringify(body),
    });

  it('POST 分配短号', async () => {
    const res = await post({
      project: PROJECT,
      nodeId: 'title',
      name: 'Title',
      type: 'text',
      // 路径按段传：节点名可以自带 “ / ”，拼成字符串再拆就分不清层了
      path: ['App', 'Title'],
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as MarkBody;
    expect(body.ok).toBe(true);
    expect(body.mark.nodeId).toBe('title');
    expect(body.mark.shortId).toBeGreaterThan(0);
    // 名字里自带斜杠也只是同一段：段数组原样回来
    expect(body.mark.path).toEqual(['App', 'Title']);
  });

  it('path 不是字符串数组时当作没给，回落到节点 id', async () => {
    const legacy = (await (await post({ project: PROJECT, nodeId: 'legacy', path: 'App / X' })).json()) as MarkBody;
    expect(legacy.mark.path).toEqual(['legacy']);
  });

  it('同一文件同一 nodeId 复用短号；不同文件的同 id 各自分配', async () => {
    const a = (await (
      await post({ project: PROJECT, file: 'a.ptr', nodeId: 'dup', name: 'Dup' })
    ).json()) as MarkBody;
    const again = (await (
      await post({ project: PROJECT, file: 'a.ptr', nodeId: 'dup', name: 'Dup' })
    ).json()) as MarkBody;
    expect(again.mark.shortId).toBe(a.mark.shortId);
    expect(a.mark.file).toBe('a.ptr');

    const other = (await (
      await post({ project: PROJECT, file: 'b.ptr', nodeId: 'dup', name: 'Dup' })
    ).json()) as MarkBody;
    expect(other.mark.shortId).not.toBe(a.mark.shortId);
    expect(other.mark.file).toBe('b.ptr');
  });

  it('同一 nodeId 复用短号，不重复分配', async () => {
    const a = (await (await post({ project: PROJECT, nodeId: 'card', name: 'Card' })).json()) as MarkBody;
    const b = (await (await post({ project: PROJECT, nodeId: 'card', name: 'Card' })).json()) as MarkBody;
    expect(b.mark.shortId).toBe(a.mark.shortId);
  });

  it('不同 nodeId 短号递增', async () => {
    const a = (await (await post({ project: PROJECT, nodeId: 'star' })).json()) as MarkBody;
    const b = (await (await post({ project: PROJECT, nodeId: 'memo' })).json()) as MarkBody;
    expect(b.mark.shortId).toBeGreaterThan(a.mark.shortId);
  });

  it('GET 返回按短号升序的列表', async () => {
    const res = await fetch(`${baseUrl}/api/marks?project=${PROJECT}`);
    const body = (await res.json()) as { ok: boolean; marks: { shortId: number; nodeId: string }[] };
    expect(body.ok).toBe(true);
    const ids = body.marks.map((m) => m.shortId);
    expect([...ids].sort((x, y) => x - y)).toEqual(ids);
    expect(body.marks.map((m) => m.nodeId)).toContain('title');
  });

  it('未注册项目 → 404', async () => {
    const res = await post({ project: 'no-such', nodeId: 'x' });
    expect(res.status).toBe(404);
  });

  it('缺 nodeId → 400', async () => {
    const res = await post({ project: PROJECT });
    expect(res.status).toBe(400);
  });

  it('DELETE 清空该项目的标记', async () => {
    const res = await fetch(`${baseUrl}/api/marks?project=${PROJECT}`, {
      method: 'DELETE',
      headers: { 'x-paintress': '1' },
    });
    const body = (await res.json()) as { ok: boolean; cleared: number };
    expect(body.ok).toBe(true);
    expect(body.cleared).toBeGreaterThan(0);
    const after = (await (await fetch(`${baseUrl}/api/marks?project=${PROJECT}`)).json()) as { marks: unknown[] };
    expect(after.marks).toEqual([]);
  });
});

describe('浏览器地址拼装', () => {
  it('项目 key 带 `/` 时地址直接是路径，只有文件走查询参数', async () => {
    const { projectUrl, baseUrl } = await import('../src/web/open-browser.js');
    expect(baseUrl(3316)).toBe('http://localhost:3316/');
    expect(projectUrl(3316, 'c-thun/raybend')).toBe('http://localhost:3316/c-thun/raybend');
    expect(projectUrl(3316, 'c-thun/raybend', 'design/editor.pen')).toBe(
      'http://localhost:3316/c-thun/raybend?file=design%2Feditor.pen',
    );
    expect(projectUrl(3316)).toBe('http://localhost:3316/');
  });

  it('PAINTRESS_NO_OPEN=1 时不真的拉起浏览器', async () => {
    const { openBrowser } = await import('../src/web/open-browser.js');
    const prev = process.env['PAINTRESS_NO_OPEN'];
    process.env['PAINTRESS_NO_OPEN'] = '1';
    try {
      expect(openBrowser('http://127.0.0.1:1/')).toBe(false);
    } finally {
      if (prev === undefined) delete process.env['PAINTRESS_NO_OPEN'];
      else process.env['PAINTRESS_NO_OPEN'] = prev;
    }
  });
});

describe('浏览器启动器：别开错地方（WSL → 宿主浏览器）', () => {
  const URL = 'http://localhost:3316/acme/shop?file=design%2Fmain.ptr';
  const wsl = {
    platform: 'linux' as const,
    // WSLg 会把 DISPLAY / WAYLAND_DISPLAY 塞满，xdg-open 于是会开 WSL 里的 Linux 浏览器
    env: { WSL_DISTRO_NAME: 'Ubuntu-24.04', DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0' },
  };

  it('WSL 里即使有 xdg-open 也不用它', async () => {
    const { browserLauncher } = await import('../src/web/open-browser.js');
    expect(browserLauncher(URL, { ...wsl, has: (c) => c === 'xdg-open' })).toBeNull();
  });

  it('WSL 里按 wslview → powershell → cmd → explorer 的顺序选（第一个存在的）', async () => {
    const { browserLauncher } = await import('../src/web/open-browser.js');
    const all = () => true;
    expect(browserLauncher(URL, { ...wsl, has: all })?.cmd).toBe('wslview');
    expect(browserLauncher(URL, { ...wsl, has: (c) => c !== 'wslview' })?.cmd).toBe('powershell.exe');
    expect(browserLauncher(URL, { ...wsl, has: (c) => c === 'cmd.exe' })?.cmd).toBe('cmd.exe');
    expect(browserLauncher(URL, { ...wsl, has: (c) => c === 'explorer.exe' })?.cmd).toBe('explorer.exe');
  });

  it('PowerShell 命令把 URL 当单引号字面量传（% & ? 不会被解释）', async () => {
    const { browserLauncher } = await import('../src/web/open-browser.js');
    const l = browserLauncher(URL, { ...wsl, has: (c) => c === 'powershell.exe' });
    expect(l?.args).toEqual(['-NoProfile', '-NonInteractive', '-Command', `Start-Process '${URL}'`]);
  });

  it('WSL 判定：环境变量或内核 release 任意命中都算', async () => {
    const { isWsl } = await import('../src/web/open-browser.js');
    expect(isWsl({ platform: 'linux', env: { WSL_INTEROP: '/run/WSL/1_interop' } })).toBe(true);
    expect(isWsl({ platform: 'linux', env: {}, osrelease: '5.15.90.1-microsoft-standard-WSL2' })).toBe(true);
    expect(isWsl({ platform: 'linux', env: {}, osrelease: '6.5.0-41-generic' })).toBe(false);
    // 非 Linux 平台上的同名环境变量不算数
    expect(isWsl({ platform: 'darwin', env: { WSL_DISTRO_NAME: 'Ubuntu' } })).toBe(false);
  });

  it('非 WSL：Linux 无图形环境不弹，有 DISPLAY 才走 xdg-open；mac 走 open', async () => {
    const { browserLauncher } = await import('../src/web/open-browser.js');
    expect(browserLauncher(URL, { platform: 'linux', env: {}, osrelease: '6.5.0', has: () => true })).toBeNull();
    expect(browserLauncher(URL, { platform: 'linux', env: { DISPLAY: ':0' }, osrelease: '6.5.0', has: (c) => c === 'xdg-open' })).toEqual({
      cmd: 'xdg-open',
      args: [URL],
    });
    expect(browserLauncher(URL, { platform: 'darwin', env: {}, has: () => true })?.cmd).toBe('open');
  });
});
