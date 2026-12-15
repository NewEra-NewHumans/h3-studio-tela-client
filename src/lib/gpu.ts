import type { GpuInfo, Precision, VramStrategy } from './types';

// Parse `nvidia-smi --query-gpu=index,name,memory.total,memory.used,driver_version,compute_cap
// --format=csv,noheader,nounits` (compute_cap may be absent on old drivers).
export function parseNvidiaSmi(csv: string): GpuInfo[] {
  return csv.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(line => {
    const [index, name, total, used, driver, computeCap] = line.split(',').map(s => s.trim());
    return {
      index: Number(index) || 0, name: name || 'NVIDIA GPU',
      vramTotalMb: Number(total) || 0, vramUsedMb: Number(used) || 0,
      driver: driver || '', computeCap: computeCap || '',
    };
  }).filter(g => g.vramTotalMb > 0);
}

// ---- v0.3.1 自动匹配：架构 / 引擎包 / 精度 / 显存档位 ----
// 上游 tela 支持 RTX 30(sm_86)/40(sm_89)/50(sm_120, sm_121)；
// cu134 需驱动 R580+（CUDA 13），cu128 需 R572+（CUDA 12.8）。
export type GpuSeries = '30' | '40' | '50' | 'unsupported' | 'unknown';
export interface GpuMatch {
  supported: boolean;
  series: GpuSeries;
  arch: string;
  archName: string;
  engineVariant: 'cu128' | 'cu134';
  driverMajor: number;
  driverOk: boolean;
  cudaLabel: string;
  precision: Precision;
  vramTier: string;
  vramStrategy: VramStrategy;
  vramBudgetGb: number;
  defaults: { width: number; height: number; durationSec: number; steps: number };
  reason: string;
}

export function driverMajorOf(driver: string): number {
  const m = String(driver || '').match(/^(\d{3})/);
  return m ? Number(m[1]) : 0;
}
export function engineVariantForDriver(driver: string): 'cu128' | 'cu134' {
  return driverMajorOf(driver) >= 580 ? 'cu134' : 'cu128';
}

const ARCH_BY_SM: Record<string, { series: GpuSeries; archName: string }> = {
  '8.6': { series: '30', archName: 'Ampere' },
  '8.9': { series: '40', archName: 'Ada Lovelace' },
  '12.0': { series: '50', archName: 'Blackwell' },
  '12.1': { series: '50', archName: 'Blackwell' },
};
const SM_BY_SERIES: Record<string, string> = { '30': '8.6', '40': '8.9', '50': '12.0' };

export function seriesFromName(name: string): GpuSeries {
  const n = String(name || '');
  if (/RTX\s*PRO\s*6000/i.test(n)) return '50';
  const m = n.match(/RTX\s*(20|30|40|50)\d0/i) || n.match(/\b(20|30|40|50)\d0\b/);
  if (!m) return 'unknown';
  return m[1] === '20' ? 'unsupported' : (m[1] as GpuSeries);
}

export function matchGpu(gpu?: GpuInfo | null): GpuMatch {
  const driverMajor = driverMajorOf(gpu?.driver || '');
  const engineVariant = engineVariantForDriver(gpu?.driver || '');
  const driverOk = driverMajor >= 572;
  const cudaLabel = driverMajor >= 580 ? 'CUDA 13.0+（R580+）'
    : driverMajor >= 572 ? 'CUDA 12.8+（R572+）'
    : driverMajor > 0 ? `驱动 ${gpu?.driver} 低于 R572，不满足 CUDA 12.8` : '驱动版本未知';
  const base = { engineVariant, driverMajor, driverOk, cudaLabel };
  const fallbackDefaults = { width: 704, height: 1280, durationSec: 5, steps: 25 };

  if (!gpu) return {
    ...base, supported: false, series: 'unknown', arch: '', archName: '',
    precision: 'int4', vramTier: '未知', vramStrategy: 'conservative', vramBudgetGb: 0,
    defaults: fallbackDefaults,
    reason: '未检测到 NVIDIA 显卡：生成需要 RTX 30/40/50 系（显存 6GB 起）。',
  };

  const cap = String(gpu.computeCap || '').trim();
  const byCap = ARCH_BY_SM[cap];
  let series: GpuSeries = byCap ? byCap.series : seriesFromName(gpu.name);
  if (cap && !byCap && series === 'unknown') series = 'unsupported';
  const sm = byCap ? cap : SM_BY_SERIES[series] || '';
  const arch = sm ? `sm_${sm.replace('.', '')}` : '';
  const archName = byCap?.archName
    || (series === '30' ? 'Ampere' : series === '40' ? 'Ada Lovelace' : series === '50' ? 'Blackwell' : '');
  const supported = series === '30' || series === '40' || series === '50';
  const precision: Precision = series === '50' ? 'nvfp4' : 'int4';

  const vramGb = gpu.vramTotalMb / 1024;
  const tier = vramGb >= 24 ? { vramTier: '24GB+ 大显存', vramStrategy: 'aggressive' as VramStrategy, ratio: 0.92, defaults: { width: 1088, height: 1920, durationSec: 8, steps: 25 } }
    : vramGb >= 16 ? { vramTier: '16GB 显存', vramStrategy: 'recommended' as VramStrategy, ratio: 0.9, defaults: { width: 832, height: 1472, durationSec: 5, steps: 25 } }
    : vramGb >= 12 ? { vramTier: '12GB 显存', vramStrategy: 'recommended' as VramStrategy, ratio: 0.88, defaults: fallbackDefaults }
    : vramGb >= 8 ? { vramTier: '8GB 显存', vramStrategy: 'conservative' as VramStrategy, ratio: 0.85, defaults: { width: 576, height: 1024, durationSec: 5, steps: 15 } }
    : { vramTier: '6GB 级小显存', vramStrategy: 'conservative' as VramStrategy, ratio: 0.82, defaults: { width: 480, height: 832, durationSec: 5, steps: 15 } };

  const reason = !supported
    ? `当前显卡（${gpu.name}${cap ? `，compute ${cap}` : ''}）不在上游引擎支持范围：需要 RTX 30/40/50 系，RTX 20 系与更早/数据中心卡不支持。`
    : !driverOk
      ? `显卡受支持，但驱动需升级到 R572 以上（cu128）或 R580 以上（cu134），当前驱动 ${gpu.driver || '未知'}。`
      : '';
  return {
    ...base, supported, series, arch, archName, precision,
    vramTier: tier.vramTier, vramStrategy: tier.vramStrategy,
    vramBudgetGb: Math.round(vramGb * tier.ratio * 10) / 10,
    defaults: tier.defaults, reason,
  };
}

export const recommendedPrecision = (gpu?: GpuInfo) => matchGpu(gpu).precision;
export const gpuSignature = (gpu?: GpuInfo | null) =>
  gpu ? `${gpu.name}|${gpu.vramTotalMb}|${gpu.driver}|${gpu.computeCap || ''}` : '';
