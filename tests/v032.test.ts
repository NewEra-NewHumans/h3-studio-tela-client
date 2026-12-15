import { describe, it, expect } from 'vitest';
import { MODEL_CATALOG, MODEL_COMBOS, comboModels, comboBytes, isComboRecommended, pinnedCount, sourcePinned, totalBytes } from '../src/lib/catalog';
import { pickSourceUrl, downloadQueuePlan } from '../src/lib/v03';

describe('v0.3.2 模型直链 pin', () => {
  it('28/42 条已 pin 官方直链，含精确大小与 SHA256', () => {
    expect(MODEL_CATALOG.length).toBe(42);
    expect(pinnedCount()).toBe(28);
    for (const m of MODEL_CATALOG.filter(m => sourcePinned(m))) {
      expect(m.url).toMatch(/^https:\/\/huggingface\.co\/[\w.-]+\/[\w.-]+\/resolve\/main\//);
      expect(m.sha256).toMatch(/^[a-f0-9]{64}$/);
      expect(m.sizeBytes).toBeGreaterThan(0);
      expect(Math.abs(m.sizeGb - m.sizeBytes / 1e9)).toBeLessThan(0.06);
      expect(m.fileName).toBe(m.url.split('/').pop());
      const mirror = m.sources.find(s => s.kind === 'hf-mirror')!;
      expect(mirror.pinned).toBe(true);
      expect(mirror.url).toBe(m.url.replace('huggingface.co', 'hf-mirror.com'));
      // ModelScope 无此仓库（API 核实），不编造
      expect(m.sources.find(s => s.kind === 'modelscope')!.pinned).toBe(false);
    }
  });
  it('未 pin 条目标注待核实且无 URL', () => {
    const un = MODEL_CATALOG.filter(m => !sourcePinned(m));
    expect(un.length).toBe(14);
    for (const m of un) { expect(m.url).toBe(''); expect(m.note).toMatch(/待核实|随引擎|系统安装/); }
  });
  it('子目录映射 ComfyUI 结构', () => {
    const by = (id: string) => MODEL_CATALOG.find(m => m.id === id)!;
    expect(by('h3-ref2va-int4').subDir).toBe('diffusion_models');
    expect(by('qwen3vl-int4').subDir).toBe('text_encoders');
    expect(by('vae-video').subDir).toBe('vae');
    expect(by('lora-lightx2v').subDir).toBe('loras');
    expect(by('controlnet-union').subDir).toBe('model_patches');
  });
  it('组合包全部已 pin 且按显卡二选一推荐', () => {
    for (const c of MODEL_COMBOS) {
      for (const m of comboModels(c)) expect(sourcePinned(m)).toBe(true);
      expect(comboBytes(c)).toBeGreaterThan(0);
    }
    const int4 = MODEL_COMBOS.find(c => c.id === 'combo-swap-int4')!;
    const nv = MODEL_COMBOS.find(c => c.id === 'combo-50series')!;
    expect(isComboRecommended(int4, 'int4')).toBe(true);
    expect(isComboRecommended(int4, 'nvfp4')).toBe(false);
    expect(isComboRecommended(nv, 'nvfp4')).toBe(true);
    expect(isComboRecommended(nv, 'int4')).toBe(false);
    // 换人组合约 42GB，远小于全部条目（必须按需）
    expect(comboBytes(int4) / 1e9).toBeGreaterThan(35);
    expect(comboBytes(int4) / 1e9).toBeLessThan(50);
    expect(totalBytes(MODEL_CATALOG) / 1e9).toBeGreaterThan(300);
  });
  it('下载队列计划：pin 条目就绪、镜像源可选', () => {
    const plan = downloadQueuePlan(MODEL_CATALOG, 'hf-mirror');
    expect(plan.ready.length).toBe(28);
    expect(plan.unpinned.length).toBe(14);
    expect(plan.ready[0].url).toContain('hf-mirror.com');
    expect(pickSourceUrl(MODEL_CATALOG[0], 'hf')?.url).toContain('huggingface.co/sfumato-ai/MiniMax-H3-INT4');
  });
});
