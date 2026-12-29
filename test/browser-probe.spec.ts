import { describe, expect, it } from 'vitest';
import { findBrowser } from '../src/shot/screenshot.js';

/** 跨平台浏览器探测（纯注入，不依赖测试机 OS） */

describe('findBrowser 跨平台探测', () => {
  it('PTR_BROWSER 优先', () => {
    const found = findBrowser({
      platform: 'linux',
      env: { PTR_BROWSER: '/opt/my-chrome' },
      exists: (p) => p === '/opt/my-chrome',
    });
    expect(found).toBe('/opt/my-chrome');
  });

  it('macOS：识别 /Applications 下的 Chrome 与 Chromium', () => {
    const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
    const found = findBrowser({ platform: 'darwin', env: {}, exists: (p) => p === chrome });
    expect(found).toBe(chrome);
  });

  it('Windows：从 LOCALAPPDATA / PROGRAMFILES 找到 Chrome / Edge', () => {
    const env = { LOCALAPPDATA: 'C:\\Users\\me\\AppData\\Local', PROGRAMFILES: 'C:\\Program Files' };
    const edge = 'C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe';
    const found = findBrowser({
      platform: 'win32',
      env,
      exists: (p) => p.replace(/\//g, '\\') === edge,
    });
    expect(found?.replace(/\//g, '\\')).toBe(edge);
  });

  it('Playwright 缓存版本号按数字比较（chromium-1234 优先于 chromium-999）', () => {
    const cache = '/home/u/.cache/ms-playwright';
    const newer = `${cache}/chromium-1234/chrome-linux/chrome`;
    const found = findBrowser({
      platform: 'linux',
      home: '/home/u',
      env: {},
      exists: (p) => p === cache || p === newer,
      readdir: () => ['chromium-999', 'chromium-1234', 'ffmpeg-1011'],
    });
    expect(found).toBe(newer);
  });

  it('找不到任何浏览器时返回 null（不抛错）', () => {
    expect(findBrowser({ platform: 'linux', home: '/nonexistent', env: {}, exists: () => false })).toBeNull();
  });
});
