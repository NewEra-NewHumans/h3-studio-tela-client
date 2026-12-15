import type { GpuInfo } from './types';

// Parse `nvidia-smi --query-gpu=index,name,memory.total,memory.used,driver_version --format=csv,noheader,nounits`
export function parseNvidiaSmi(csv: string): GpuInfo[] {
  return csv.split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(line => {
    const [index, name, total, used, driver] = line.split(',').map(s => s.trim());
    return { index: Number(index) || 0, name: name || 'NVIDIA GPU', vramTotalMb: Number(total) || 0, vramUsedMb: Number(used) || 0, driver: driver || '' };
  }).filter(g => g.vramTotalMb > 0);
}
export const recommendedPrecision = (gpu?: GpuInfo) =>
  gpu && /50\d0/.test(gpu.name) ? 'nvfp4' : 'int4';
