import { describe, it, expect } from 'vitest';
import { defaultParams } from '../src/lib/types';
import { validateParams, snapFrames, align32, estimateVramGb, hasError } from '../src/lib/validate';
import { buildEngineArgs, parseProgress, resolveSeed } from '../src/lib/command';
import { canTransition, transition, moveTask, nextQueued } from '../src/lib/queue';
import { parseNvidiaSmi, recommendedPrecision } from '../src/lib/gpu';
import { MODEL_CATALOG, requiredFor, totalSizeGb } from '../src/lib/catalog';

const ctx = { engineFound: true, modelReady: true, gpu: { index: 0, name: 'NVIDIA GeForce RTX 4070', vramTotalMb: 12288, vramUsedMb: 1000, driver: '560.1' } };

describe('validate gate', () => {
  it('frame grid snaps to 17k+5', () => {
    expect(snapFrames(120)).toBe(124); // 17*7+5
    expect(snapFrames(5)).toBe(5);
    expect(align32(700)).toBe(704);
  });
  it('swap requires ref video and character image', () => {
    const p = { ...defaultParams('swap'), prompt: 'dance' };
    expect(hasError(validateParams(p, ctx))).toBe(true);
    const ok = { ...p, refVideo: 'a.mp4', refImages: ['c.png'] };
    expect(hasError(validateParams(ok, ctx))).toBe(false);
  });
  it('engine missing is L0 error', () => {
    const p = { ...defaultParams('generate'), prompt: 'cat' };
    const issues = validateParams(p, { ...ctx, engineFound: false });
    expect(issues.some(i => i.level === 0 && i.severity === 'error')).toBe(true);
  });
  it('nvfp4 rejected on RTX 40 series', () => {
    const p = { ...defaultParams('generate'), prompt: 'cat', precision: 'nvfp4' as const };
    expect(validateParams(p, ctx).some(i => i.severity === 'error' && i.message.includes('NVFP4'))).toBe(true);
  });
  it('vram estimate grows with resolution and precision', () => {
    const small = estimateVramGb({ ...defaultParams('generate'), width: 512, height: 512 });
    const big = estimateVramGb({ ...defaultParams('generate'), width: 1920, height: 1080, precision: 'bf16' });
    expect(big).toBeGreaterThan(small);
  });
  it('oversize image rejected', () => {
    const p = { ...defaultParams('image'), prompt: 'x', width: 4096, height: 4096 };
    // 4096*4096 = 16.7MP > 16MP
    expect(validateParams(p, ctx).some(i => i.message.includes('16MP'))).toBe(true);
  });
});

describe('command compile', () => {
  it('builds swap args with refs and snapped frames', () => {
    const p = { ...defaultParams('swap'), prompt: 'hello', refVideo: 'a.mp4', refImages: ['c.png'], durationSec: 5, fps: 24 };
    const args = buildEngineArgs(p, { modelDir: 'D:/models', outputPath: 'out.mp4', seed: 42 });
    expect(args[0]).toBe('render');
    expect(args).toContain('minimax-h3-ref2va-int4.safetensors');
    expect(args[args.indexOf('--frames') + 1]).toBe('124');
    expect(args[args.indexOf('--seed') + 1]).toBe('42');
    expect(args).toContain('a.mp4');
    expect(args).not.toContain('--mode');
  });
  it('seed -1 resolves to concrete value', () => {
    expect(resolveSeed(-1, () => 0.5)).toBeGreaterThan(0);
    expect(resolveSeed(7)).toBe(7);
  });
  it('parses progress lines', () => {
    expect(parseProgress('sampling 45% done')).toBe(45);
    expect(parseProgress('step 5/25')).toBe(20);
    expect(parseProgress('loading model')).toBeNull();
  });
});

describe('queue', () => {
  const mk = (id: string, status: any) => ({ id, status, workspace: 'generate', title: id, progress: 0, log: [], createdAt: 0, output: '', error: '', params: defaultParams('generate') });
  it('transitions follow state machine', () => {
    expect(canTransition('queued', 'running')).toBe(true);
    expect(canTransition('done', 'queued')).toBe(false);
    expect(canTransition('failed', 'queued')).toBe(true);
  });
  it('retry and reorder queued tasks', () => {
    let tasks: any[] = [mk('a', 'queued'), mk('b', 'queued'), mk('c', 'failed')];
    tasks = moveTask(tasks as any, 'b', -1);
    expect(tasks[0].id).toBe('b');
    expect(nextQueued(tasks as any)?.id).toBe('b');
    tasks = transition(tasks as any, 'c', 'queued');
    expect(tasks.find(t => t.id === 'c')?.status).toBe('queued');
  });
});

describe('gpu + catalog', () => {
  it('parses nvidia-smi csv', () => {
    const gpus = parseNvidiaSmi('0, NVIDIA GeForce RTX 5090, 32768, 2048, 572.16\n1, NVIDIA GeForce RTX 4060, 8192, 512, 572.16');
    expect(gpus).toHaveLength(2);
    expect(recommendedPrecision(gpus[0])).toBe('nvfp4');
    expect(recommendedPrecision(gpus[1])).toBe('int4');
  });
  it('catalog has required models per workspace', () => {
    for (const ws of ['swap', 'generate', 'image', 'upscale'] as const)
      expect(requiredFor(ws).length).toBeGreaterThan(0);
    expect(totalSizeGb(MODEL_CATALOG)).toBeGreaterThan(40);
  });
});
