import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

process.env['PAINTRESS_NO_WEB_FONTS'] = '1';

// 写前备份默认落 PAINTRESS_HOME/backups：测试统一隔离到临时目录，不往用户的 ~/.paintress 里写
process.env['PAINTRESS_HOME'] ??= mkdtempSync(join(tmpdir(), 'paintress-test-home-'));
