import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync, existsSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { createRequire } from 'module';
import { matchGpu, parseNvidiaSmi, engineVariantForDriver, seriesFromName } from '../src/lib/gpu';
import type { GpuInfo } from '../src/lib/types';

const requireCjs = createRequire(import.meta.url);
const eng = requireCjs('../electron/engine031.cjs');

const gpu = (patch: Partial<GpuInfo>): GpuInfo => ({
  index: 0, name: 'NVIDIA GeForce RTX 4070', vramTotalMb: 12282,
  vramUsedMb: 0, driver: '572.16', computeCap: '8.9', ...patch,
});

describe('GPU 架构映射与自动匹配', () => {
  it('RTX 30 sm_86 → INT4 + cu128（R572）', () => {
    const m = matchGpu(gpu({ name: 'NVIDIA GeForce RTX 3060', vramTotalMb: 12288, computeCap: '8.6' }));
    expect([m.supported, m.series, m.arch, m.precision, m.engineVariant]).toEqual([true, '30', 'sm_86', 'int4', 'cu128']);
  });
  it('RTX 40 sm_89 → INT4，R580+ → cu134', () => {
    const m = matchGpu(gpu({ driver: '581.29' }));
    expect([m.series, m.arch, m.archName, m.precision, m.engineVariant, m.driverOk])
      .toEqual(['40', 'sm_89', 'Ada Lovelace', 'int4', 'cu134', true]);
    expect(m.cudaLabel).toContain('CUDA 13');
  });
  it('RTX 50 sm_120 → NVFP4；无 compute_cap 时按型号名识别', () => {
    const m = matchGpu(gpu({ name: 'NVIDIA GeForce RTX 5070 Ti', vramTotalMb: 16384, computeCap: '', driver: '576.02' }));
    expect([m.series, m.arch, m.precision]).toEqual(['50', 'sm_120', 'nvfp4']);
    expect(matchGpu(gpu({ name: 'NVIDIA RTX PRO 6000 Blackwell', computeCap: '12.0', vramTotalMb: 98304 })).precision).toBe('nvfp4');
  });
  it('RTX 20 / sm_75 不支持并明确提示', () => {
    const m = matchGpu(gpu({ name: 'NVIDIA GeForce RTX 2070', computeCap: '7.5' }));
    expect(m.supported).toBe(false);
    expect(m.reason).toContain('不支持');
    expect(seriesFromName('NVIDIA A100-SXM4-40GB')).toBe('unknown');
    expect(matchGpu(gpu({ name: 'NVIDIA A100-SXM4-40GB', computeCap: '8.0' })).supported).toBe(false);
  });
  it('驱动低于 R572 提示升级；无显卡明确提示', () => {
    const m = matchGpu(gpu({ driver: '560.94' }));
    expect([m.supported, m.driverOk, m.engineVariant]).toEqual([true, false, 'cu128']);
    expect(m.reason).toContain('R572');
    expect(matchGpu(null).reason).toContain('未检测到');
    expect(engineVariantForDriver('580.88')).toBe('cu134');
    expect(engineVariantForDriver('572.16')).toBe('cu128');
  });
  it('显存档位与参数默认值随显存走', () => {
    expect(matchGpu(gpu({ vramTotalMb: 6144 })).vramStrategy).toBe('conservative');
    expect(matchGpu(gpu({ vramTotalMb: 6144 })).defaults.width).toBe(480);
    expect(matchGpu(gpu({ vramTotalMb: 24576 })).vramStrategy).toBe('aggressive');
    expect(matchGpu(gpu({ vramTotalMb: 24576 })).vramBudgetGb).toBeGreaterThan(20);
    expect(matchGpu(gpu({ vramTotalMb: 8192 })).defaults.steps).toBe(15);
  });
  it('parseNvidiaSmi 带 compute_cap', () => {
    const out = parseNvidiaSmi('0, NVIDIA GeForce RTX 5090, 32607, 1200, 581.29, 12.0');
    expect(out[0]).toMatchObject({ name: 'NVIDIA GeForce RTX 5090', driver: '581.29', computeCap: '12.0' });
  });
});

describe('引擎探测候选', () => {
  it('Windows 覆盖官方目录/.tela/PATH，用户指定优先', () => {
    const list = eng.engineCandidates({
      platform: 'win32', customPath: 'E:\\my\\tela.exe',
      baseDir: 'C:\\Users\\Maria\\AppData\\Roaming\\H3', execDir: 'C:\\Apps\\H3',
      homeDir: 'C:\\Users\\Maria',
      env: { LOCALAPPDATA: 'C:\\Users\\Maria\\AppData\\Local', USERPROFILE: 'C:\\Users\\Maria',
        ProgramFiles: 'C:\\Program Files', PATH: 'C:\\Windows;C:\\tools' },
    });
    expect(list[0]).toBe('E:\\my\\tela.exe');
    expect(list).toContain('C:\\Users\\Maria\\AppData\\Local\\tela\\tela.exe');
    expect(list).toContain('C:\\Users\\Maria\\.tela\\tela.exe');
    expect(list).toContain('C:\\Program Files\\tela\\tela.exe');
    expect(list).toContain('C:\\tela\\tela.exe');
    expect(list[list.length - 1]).toBe('C:\\tools\\tela.exe');
    expect(list.every((x: string) => x.toLowerCase().endsWith('tela.exe'))).toBe(true);
  });
  it('拒绝非 tela.exe 的用户指定路径', () => {
    const list = eng.engineCandidates({ platform: 'win32', customPath: 'C:\\evil\\calc.exe', env: {}, homeDir: '' });
    expect(list).not.toContain('C:\\evil\\calc.exe');
  });
});

describe('官方引擎包选择与哈希', () => {
  const assets = [
    { name: 'tela-windows-x86_64-cu128.zip', size: 589_000_000 },
    { name: 'tela-windows-x86_64-cu134.zip', size: 468_000_000 },
    { name: 'SHA256SUMS', size: 400 },
  ];
  it('按驱动选 cu128/cu134', () => {
    expect(eng.pickEngineAsset(assets, '572.16').asset.name).toContain('cu128');
    expect(eng.pickEngineAsset(assets, '581.29').asset.name).toContain('cu134');
    expect(eng.pickEngineAsset(assets, '').variant).toBe('cu128');
  });
  it('目标变体缺失时回退并标记', () => {
    const r = eng.pickEngineAsset([assets[0]], '581.29');
    expect([r.variant, r.fallback]).toEqual(['cu128', true]);
    expect(eng.pickEngineAsset([], '581.29').asset).toBeNull();
  });
  it('SHA256SUMS 解析', () => {
    const h = 'a'.repeat(64);
    expect(eng.parseSha256Sums(`${h}  tela-windows-x86_64-cu128.zip\n${'b'.repeat(64)}  other.zip`,
      'tela-windows-x86_64-cu128.zip')).toBe(h);
    expect(eng.parseSha256Sums('nope', 'x.zip')).toBe('');
  });
});

// 手工构造 stored ZIP 验证解压与 zip slip 防护（不依赖外部工具）
function makeZip(entries: { name: string; data: string }[]): Buffer {
  const chunks: Buffer[] = []; const centrals: Buffer[] = []; let offset = 0;
  for (const e of entries) {
    const name = Buffer.from(e.name); const data = Buffer.from(e.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4);
    local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    chunks.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
    central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28); central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += 30 + name.length + data.length;
  }
  const cd = Buffer.concat(centrals);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(entries.length, 8); eocd.writeUInt16LE(entries.length, 10);
  eocd.writeUInt32LE(cd.length, 12); eocd.writeUInt32LE(offset, 16);
  return Buffer.concat([...chunks, cd, eocd]);
}

describe('ZIP 解压与 zip slip 防护', () => {
  it('safeZipEntry 拒绝穿越/绝对/盘符', () => {
    expect(eng.safeZipEntry('../evil.exe')).toBeNull();
    expect(eng.safeZipEntry('a/../../evil')).toBeNull();
    expect(eng.safeZipEntry('/abs/tela.exe')).toBeNull();
    expect(eng.safeZipEntry('C:\\evil\\tela.exe')).toBeNull();
    expect(eng.safeZipEntry('tela/tela.exe')).toBe('tela/tela.exe');
    expect(eng.safeZipEntry('bin\\tela.exe')).toBe('bin/tela.exe');
  });
  it('正常包解压并找到 tela.exe', () => {
    const dir = mkdtempSync(join(tmpdir(), 'h3-eng-'));
    const zip = join(dir, 'engine.zip');
    writeFileSync(zip, makeZip([
      { name: 'tela-windows/tela.exe', data: 'MZ-fake' },
      { name: 'tela-windows/cudart64.dll', data: 'dll' },
    ]));
    const out = join(dir, 'out');
    const written = eng.extractZip(zip, out);
    expect(written).toContain('tela-windows/tela.exe');
    expect(readFileSync(join(out, 'tela-windows', 'tela.exe'), 'utf8')).toBe('MZ-fake');
    expect(eng.findEngineExe(out, 'win32')).toBe(join(out, 'tela-windows', 'tela.exe'));
  });
  it('含穿越条目的包整包拒绝，不写出界文件', () => {
    const dir = mkdtempSync(join(tmpdir(), 'h3-eng-'));
    const zip = join(dir, 'evil.zip');
    writeFileSync(zip, makeZip([{ name: '../evil.txt', data: 'x' }]));
    expect(() => eng.extractZip(zip, join(dir, 'out'))).toThrow(/zip slip|不安全/);
    expect(existsSync(join(dir, 'evil.txt'))).toBe(false);
  });
});
