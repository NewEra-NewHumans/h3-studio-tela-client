import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'fs';
import { join } from 'path';

const root = join(__dirname, '..');
const main = readFileSync(join(root, 'electron/main.cjs'), 'utf8')
  + readFileSync(join(root, 'electron/features03.cjs'), 'utf8')
  + readFileSync(join(root, 'electron/engine031.cjs'), 'utf8'); // v0.3/v0.3.1 主进程拆分
const preload = readFileSync(join(root, 'electron/preload.cjs'), 'utf8');
const html = readFileSync(join(root, 'index.html'), 'utf8');
const workflow = readFileSync(join(root, '.github/workflows/release.yml'), 'utf8');

describe('security audit v0.2.1', () => {
  it('API key never exposed to renderer', () => {
    expect(preload).not.toContain('secret-get');
    expect(preload).not.toContain('ai-write-arm');
    expect(main).toContain("handle('ai-write'");
  });
  it('engine execution restricted to tela binary, no cwd search (PATH last, exact name)', () => {
    expect(main).toContain("P.basename(custom).toLowerCase() === exe");
    expect(main).not.toContain("path.join(process.cwd(), 'engine'");
    expect(main).toContain('zip slip'); // v0.3.1 引擎包解压防护
    expect(main).toContain('拒绝非白名单下载主机');
  });
  it('downloads require SHA256 pin and size cap', () => {
    expect(main).toContain('拒绝无 SHA256 pin 的下载');
    expect(main).toContain('maxBytes');
  });
  it('CSP forbids renderer network', () => {
    expect(html).toContain("connect-src 'self' blob: data:;");
    expect(html).not.toContain('https:;');
  });
  it('lockfile exists and CI uses npm ci', () => {
    expect(existsSync(join(root, 'package-lock.json'))).toBe(true);
    expect(workflow).toContain('npm ci');
    expect(workflow).not.toContain('pull_request_target');
  });
  it('v0.3: MCP loopback default, LAN explicit, token rotation, opaque media', () => {
    expect(main).toContain("mcpLan ? '0.0.0.0' : '127.0.0.1'");
    expect(main).toContain('mcp-rotate-token');
    expect(main).toContain('media-');
    expect(main).not.toContain('shell: true');
  });
  it('v0.3: update download whitelist + no silent replace', () => {
    expect(main).toContain('拒绝非白名单更新主机');
    expect(main).toContain('update-download');
  });
  it('MCP host check + timing-safe token + inbox cap', () => {
    expect(main).toContain('timingSafeEqual');
    expect(main).toContain('收件箱已满');
  });
});
