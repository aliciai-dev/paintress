import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { chromium, type Browser } from 'playwright-core';
import { makeVarResolver, renderDocument, fillsToCss } from '../src/render/index.js';
import { findBrowser, screenshotPen } from '../src/shot/screenshot.js';
import type { PenDocument } from '../src/schema/index.js';

/** 用 Chromium canvas 读 PNG 像素：不自己猜 PNG color-type/filter，永远和真实解码一致 */

async function samplePng(
  browser: Browser,
  pngPath: string,
  points: [number, number][],
): Promise<{ size: [number, number]; pixels: number[][] }> {
  const page = await browser.newPage();
  try {
    await page.goto(`file://${pngPath}`);
    const res = await page.evaluate(`(async () => {
      const pts = ${JSON.stringify(points)};
      const img = globalThis.document.querySelector('img');
      await img.decode();
      const c = globalThis.document.createElement('canvas');
      c.width = img.naturalWidth;
      c.height = img.naturalHeight;
      const ctx = c.getContext('2d');
      ctx.drawImage(img, 0, 0);
      return {
        size: [c.width, c.height],
        pixels: pts.map(([x, y]) => Array.from(ctx.getImageData(x, y, 1, 1).data)),
      };
    })()`);
    return res as { size: [number, number]; pixels: number[][] };
  } finally {
    await page.close();
  }
}

describe('P0-2 静默渲染错误（纯函数层）', () => {
  const varsOf = (variables: Record<string, unknown> = {}) =>
    makeVarResolver({ version: '2.22', variables: variables as never, children: [] }, []);

  it('填充叠放：后画的在上面——纯色在渐变之上时不再被 CSS 压到底层', () => {
    const vars = varsOf();
    // 文档顺序：先画渐变、后画纯色（纯色在顶）
    const solidOnTop = fillsToCss(
      [{ type: 'gradient', gradientType: 'linear', rotation: 0, colors: [{ color: '#FF0000', position: 0 }, { color: '#0000FF', position: 1 }] }, { type: 'color', color: '#00FF00' }],
      vars,
      [],
      't',
    );
    const bgImage = solidOnTop.find(([p]) => p === 'background-image')?.[1] ?? '';
    expect(bgImage.startsWith('linear-gradient(#00FF00, #00FF00)')).toBe(true);

    // 文档顺序：先画纯色、后画渐变（渐变在顶）
    const gradOnTop = fillsToCss(
      [{ type: 'color', color: '#00FF00' }, { type: 'gradient', gradientType: 'linear', rotation: 0, colors: [{ color: '#FF0000', position: 0 }, { color: '#0000FF', position: 1 }] }],
      vars,
      [],
      't',
    );
    const bg2 = gradOnTop.find(([p]) => p === 'background-image')?.[1] ?? '';
    expect(bg2.startsWith('linear-gradient(90.0deg,')).toBe(true);
  });

  it('path 的外阴影颜色含引号也不能注入 onload 属性（style 属性必须整体转义）', () => {
    const r = renderDocument({
      version: '2.22',
      children: [{
        type: 'path', id: 'p', x: 0, y: 0, width: 100, height: 100,
        viewBox: [0, 0, 100, 100], geometry: 'M0 0 L100 0 L100 100 Z', fill: '#ff0000',
        effect: [{ type: 'shadow', color: '#ff0000" onload="alert(document.domain)" data-x="', blur: 3, offset: { x: 0, y: 0 } }],
      }],
    } as PenDocument);
    expect(r.html).not.toContain(' onload="alert(document.domain)"');
    expect(r.html).toContain('&quot; onload=&quot;');
  });

  it('path 改走矢量绘制后仍保留 blur 与 background_blur', () => {
    const r = renderDocument({
      version: '2.22',
      children: [{
        type: 'path', id: 'p', x: 0, y: 0, width: 100, height: 100,
        viewBox: [0, 0, 100, 100], geometry: 'M0 0 L100 0 L100 100 Z', fill: '#ff0000',
        effect: [{ type: 'blur', radius: 4 }, { type: 'background_blur', radius: 6 }],
      }],
    } as PenDocument);
    expect(r.html).toContain('filter:blur(4px)');
    expect(r.html).toContain('backdrop-filter:blur(6px)');
  });

  it('path：纯色与描边都画在 SVG <path> 上，不再把描边画成外框 border', () => {
    const r = renderDocument({
      version: '2.22',
      children: [{
        type: 'path', id: 'p', x: 0, y: 0, width: 100, height: 100,
        viewBox: [0, 0, 100, 100], geometry: 'M10 10 L90 10 L90 90 Z',
        fill: '#112233', stroke: '#00FF00', strokeWidth: 4,
      }],
    } as PenDocument);
    const tag = r.html.slice(r.html.indexOf('data-node-id="p"'));
    const openDiv = tag.slice(0, tag.indexOf('>') + 1);
    expect(openDiv).not.toContain('border');
    expect(openDiv).not.toContain('background-color');
    expect(tag).toContain('fill="#112233"');
    expect(tag).toContain('stroke="#00FF00"');
    expect(tag).toContain('stroke-width="4"');
  });

  it('path：渐变填充走 <clipPath> + CSS 背景，不再退化成黑色剪影', () => {
    const r = renderDocument({
      version: '2.22',
      children: [{
        type: 'path', id: 'p', x: 0, y: 0, width: 100, height: 100,
        viewBox: [0, 0, 100, 100], geometry: 'M0 0 L100 0 L100 100 Z',
        fill: { type: 'gradient', gradientType: 'linear', rotation: 0, colors: [{ color: '#FF0000', position: 0 }, { color: '#0000FF', position: 1 }] },
      }],
    } as PenDocument);
    expect(r.html).toContain('<clipPath');
    expect(r.html).toContain('<foreignObject');
    expect(r.html).toContain('linear-gradient(');
  });

  it('尖角 polygon：有描边时走 SVG 不被 clip-path 裁掉；无描边沿用 clip-path', () => {
    const withStroke = renderDocument({
      version: '2.22',
      children: [{ type: 'polygon', id: 'tri', x: 0, y: 0, width: 120, height: 100, polygonCount: 3, fill: '#FF0000', stroke: '#0000FF', strokeWidth: 4 }],
    } as PenDocument);
    const tag = withStroke.html.slice(withStroke.html.indexOf('data-node-id="tri"'));
    expect(tag).toContain('stroke="#0000FF"');
    expect(tag.slice(0, tag.indexOf('</div>'))).not.toContain('clip-path:');

    const noStroke = renderDocument({
      version: '2.22',
      children: [{ type: 'polygon', id: 'tri', x: 0, y: 0, width: 120, height: 100, polygonCount: 3, fill: '#FF0000' }],
    } as PenDocument);
    expect(noStroke.html).toContain('clip-path:polygon(');
  });

  it('圆角 polygon + 渐变：圆角不再因为渐变被丢掉', () => {
    const r = renderDocument({
      version: '2.22',
      children: [{
        type: 'polygon', id: 'tri', x: 0, y: 0, width: 120, height: 100, polygonCount: 3, cornerRadius: 12,
        fill: { type: 'gradient', gradientType: 'linear', rotation: 0, colors: [{ color: '#FF0000', position: 0 }, { color: '#0000FF', position: 1 }] },
      }],
    } as PenDocument);
    expect(r.html).toContain('Q '); // 圆角几何（二次贝塞尔）
    expect(r.html).toContain('<foreignObject');
    expect(r.html).not.toContain('暂忽略圆角');
  });

  it('文本未设置 textGrowth 时 width/height 不生效；设置后生效', () => {
    const auto = renderDocument({
      version: '2.22',
      children: [{ type: 'text', id: 't', x: 0, y: 0, width: 50, height: 20, content: 'hello world' }],
    } as PenDocument);
    const openTag = auto.html.slice(auto.html.indexOf('data-node-id="t"'));
    expect(openTag.slice(0, openTag.indexOf('</div>'))).not.toMatch(/width:50px|height:20px/);

    const fixed = renderDocument({
      version: '2.22',
      children: [{ type: 'text', id: 't', x: 0, y: 0, width: 50, height: 20, textGrowth: 'fixed-width-height', content: 'hello world' }],
    } as PenDocument);
    expect(fixed.html).toContain('width:50px');
    expect(fixed.html).toContain('height:20px');
  });

  it('变量引用变量：多级解析支持 string/number/boolean；环引用不挂死并报 warning', () => {
    const w: string[] = [];
    const vars = makeVarResolver({
      version: '2.22',
      variables: {
        blue: { type: 'color', value: '#123456' },
        brand: { type: 'color', value: '$blue' },
        n0: { type: 'number', value: 16 },
        n1: { type: 'number', value: '$n0' },
        b0: { type: 'boolean', value: true },
        b1: { type: 'boolean', value: '$b0' },
        a: { type: 'color', value: '$b' },
        b: { type: 'color', value: '$a' },
      } as never,
      children: [],
    }, w);
    expect(vars.resolve('$brand')).toBe('#123456');
    expect(vars.resolveNum('$n1')).toBe(16);
    expect(vars.resolveBool('$b1')).toBe(true);
    expect(vars.resolve('$a')).toBe('$a');
    expect(w.filter((m) => m.includes('变量循环引用'))).toHaveLength(1);
  });

  it('渐变描边不再静默消失：给 warning；enabled:$false 的描边层不画', () => {
    const gradOnly = renderDocument({
      version: '2.22',
      children: [{
        type: 'rectangle', id: 'r', x: 0, y: 0, width: 50, height: 50,
        stroke: { type: 'gradient', gradientType: 'linear', rotation: 0, colors: [{ color: '#FF0000', position: 0 }, { color: '#0000FF', position: 1 }] },
        strokeWidth: 3,
      }],
    } as PenDocument);
    expect(gradOnly.warnings.some((m) => m.includes('渐变/图像描边'))).toBe(true);

    const disabled = renderDocument({
      version: '2.22',
      variables: { off: { type: 'boolean', value: false } },
      children: [{
        type: 'rectangle', id: 'r', x: 0, y: 0, width: 50, height: 50,
        stroke: { type: 'color', color: '#FF0000', enabled: '$off' }, strokeWidth: 3,
      }],
    } as PenDocument);
    expect(disabled.html).not.toContain('border-color');
  });
});

async function makeSolidPng(browser: Browser, w: number, h: number, cssColor: string): Promise<Buffer> {
  const page = await browser.newPage();
  try {
    const dataUrl = await page.evaluate(`(() => {
      const c = globalThis.document.createElement('canvas');
      c.width = ${w};
      c.height = ${h};
      const ctx = c.getContext('2d');
      ctx.fillStyle = ${JSON.stringify(cssColor)};
      ctx.fillRect(0, 0, ${w}, ${h});
      return c.toDataURL('image/png');
    })()`) as string;
    return Buffer.from(dataUrl.split(',')[1]!, 'base64');
  } finally {
    await page.close();
  }
}

const browserPath = findBrowser();
const browserDescribe = browserPath !== null ? describe : describe.skip;

browserDescribe('P0-2 像素级验证（真实 Chromium）', () => {
  let browser: Browser | undefined;
  let tmp: string;

  it('截图与 SVG 形状：渐变 path、实心置顶、多边形描边、相对图片填充都画对', async () => {
    tmp = mkdtempSync(join(tmpdir(), 'paintress-fidelity-'));
    browser = await chromium.launch({ executablePath: browserPath!, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
    try {
      // 生成纯青色 8×8 PNG 放在设计稿旁边（用浏览器编码，零外部依赖）
      writeFileSync(join(tmp, 'swatch.png'), await makeSolidPng(browser, 8, 8, '#00ffff'));
      const shotDoc = join(tmp, 'rel.ptr');
      writeFileSync(shotDoc, JSON.stringify({
        version: '2.22',
        children: [{
          type: 'frame', id: 'b', x: 0, y: 0, width: 120, height: 40, layout: 'none', fill: '#FFFFFF',
          children: [
            { type: 'rectangle', id: 'img', x: 0, y: 0, width: 40, height: 40, fill: { type: 'image', url: 'swatch.png', mode: 'stretch' } },
            { type: 'path', id: 'gp', x: 50, y: 0, width: 30, height: 40, viewBox: [0, 0, 30, 40], geometry: 'M0 0 L30 0 L30 40 L0 40 Z', fill: { type: 'gradient', gradientType: 'linear', rotation: 0, colors: [{ color: '#FF0000', position: 0 }, { color: '#0000FF', position: 1 }] } },
            { type: 'rectangle', id: 'stacked', x: 90, y: 0, width: 30, height: 40, fill: [
              { type: 'gradient', gradientType: 'linear', rotation: 0, colors: [{ color: '#FF0000', position: 0 }, { color: '#0000FF', position: 1 }] },
              { type: 'color', color: '#00FF00' },
            ] },
          ],
        }],
      }));
      const shotOut = join(tmp, 'out.png');
      const shot = await screenshotPen(shotDoc, shotOut, { scale: 1 });
      expect(shot.scale).toBe(1);
      const sampled = await samplePng(browser, shotOut, [[20, 20], [54, 20], [76, 20], [105, 20]]);
      const pImg = sampled.pixels[0]!;
      expect(pImg[1]).toBeGreaterThan(200);
      expect(pImg[2]).toBeGreaterThan(200);
      expect(pImg[0]).toBeLessThan(40);
      // 中间 path 渐变：不是纯黑，且左红右蓝方向正确
      const gLeft = sampled.pixels[1]!;
      const gRight = sampled.pixels[2]!;
      expect(gLeft[0]).toBeGreaterThan(180);
      expect(gRight[2]).toBeGreaterThan(180);
      // 右 30px：纯色绿在渐变之上
      const pStack = sampled.pixels[3]!;
      expect(pStack[1]).toBeGreaterThan(220);
      expect(pStack[0]).toBeLessThan(30);

      // 2) 尖角三角形描边：斜边上的像素应是描边色（蓝），证明没有被内接 clip-path 裁掉
      const polyDoc: PenDocument = {
        version: '2.22',
        children: [{ type: 'polygon', id: 'tri', x: 0, y: 0, width: 100, height: 100, polygonCount: 3, fill: '#FF0000', stroke: '#0000FF', strokeWidth: 8 }],
      };
      const polyPngPath = join(tmp, 'poly.png');
      const htmlPath = join(tmp, 'poly.html');
      writeFileSync(htmlPath, renderDocument(polyDoc).html, 'utf8');
      const page = await browser.newPage({ viewport: { width: 120, height: 120 }, deviceScaleFactor: 1 });
      await page.goto(`file://${htmlPath}`);
      await page.screenshot({ path: polyPngPath });
      await page.close();
      const polySample = await samplePng(browser, polyPngPath, [[76, 50]]);
      const edgePx = polySample.pixels[0]!;
      expect(edgePx[2]).toBeGreaterThan(180);
      expect(edgePx[0]).toBeLessThan(80);
    } finally {
      await browser?.close();
      browser = undefined;
      if (tmp !== undefined && existsSync(tmp)) rmSync(tmp, { recursive: true, force: true });
    }
  }, 60_000);
});
