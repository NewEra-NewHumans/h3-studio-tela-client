import { describe, it, expect } from 'vitest';
import { defaultParams } from '../src/lib/types';
import { buildEngineArgs, summarizeEngineError } from '../src/lib/command';

const BAD = ['--mode', '--model-dir', '--model', '--precision', '--negative-prompt', '--ref-video',
  '--ref-image', '--ref-audio', '--input', '--inpaint-strength', '--dub-audio', '--continue-frames',
  '--color-transfer', '--detect-cuts', '--window-segments', '--window-overlap-sec', '--storyboard-json',
  '--fps', '--scheduler', '--sigma-knots', '--lora-strength', '--lora-mount', '--control-strength',
  '--steering', '--guidance', '--slg', '--attention', '--vae-decode', '--pixel-format',
  '--upscale-factor', '--upscale-model', '--selflift', '--chain-upscale', '--vram-strategy',
  '--vram-budget-gb', '--host-ram-budget-gb', '--block-stream', '--output'];
const clean = (args: string[]) => BAD.filter(f => args.includes(f));

describe('v0.3.3 tela CLI calibration', () => {
  it('generate t2v uses render + fl2va checkpoint + quant + -o', () => {
    const p = { ...defaultParams('generate'), prompt: 'cat' };
    const a = buildEngineArgs(p, { modelDir: 'D:/ComfyUI', outputPath: 'o.mp4', seed: 1 });
    expect(a.slice(0, 2)).toEqual(['render', '--preview']);
    expect(a).toContain('minimax-h3-fl2va-int4.safetensors');
    expect(a).toContain('dit=w4a8');
    expect(a[a.indexOf('-o') + 1]).toBe('o.mp4');
    expect(a[a.indexOf('--models') + 1]).toBe('D:/ComfyUI');
    expect(clean(a)).toEqual([]);
  });
  it('swap classic refs + forced audio; remake uses preset and no steps override', () => {
    const base = { ...defaultParams('swap'), prompt: 'x', refVideo: 'g.mp4', refImages: ['c.png'] };
    const a = buildEngineArgs(base, { modelDir: '', outputPath: 'o.mp4', seed: 1 });
    expect(a.filter(x => x === '--ref')).toHaveLength(2);
    expect(a[a.indexOf('--audio') + 1]).toBe('forced');
    const r = buildEngineArgs({ ...base, swapMode: 'remake6' }, { modelDir: '', outputPath: 'o.mp4', seed: 1 });
    expect(r).toContain('viggle-remake');
    expect(r).toContain('viggle-remake-swap-int4.safetensors');
    expect(r).not.toContain('--steps');
    expect(clean(r)).toEqual([]);
  });
  it('image frames 1 + image-vae auto + lora none, no steps/cfg override', () => {
    const p = { ...defaultParams('image'), prompt: 'x', refImages: ['f.png'] };
    const a = buildEngineArgs(p, { modelDir: '', outputPath: 'o.png', seed: 1 });
    expect(a[a.indexOf('--frames') + 1]).toBe('1');
    expect(a).toContain('minimax-h3-image-int4.safetensors');
    expect(a).not.toContain('--steps');
    expect(clean(a)).toEqual([]);
  });
  it('upscale unified --upscaler alias:xN with -i input', () => {
    const p = { ...defaultParams('upscale'), inputMedia: 'c.mp4', upscaleModel: 'seedvr2-3b' as const, upscaleFactor: 2 };
    const a = buildEngineArgs(p, { modelDir: 'D:/m', outputPath: 'o.mp4', seed: 1 });
    expect(a[a.indexOf('-i') + 1]).toBe('c.mp4');
    expect(a[a.indexOf('--upscaler') + 1]).toBe('seedvr2:x2');
    expect(clean(a)).toEqual([]);
  });
  it('inpaint/dub/continue map to canvas/dub/extend', () => {
    const base = { ...defaultParams('swap'), prompt: 'x', refVideo: 'g.mp4', refImages: ['c.png'] };
    const i = buildEngineArgs({ ...base, swapMode: 'inpaint', maskImage: 'm.png' }, { modelDir: '', outputPath: 'o.mp4', seed: 1 });
    expect(i).toContain('--canvas'); expect(i).toContain('--mask'); expect(i).toContain('--denoise');
    const d = buildEngineArgs({ ...base, swapMode: 'dub', dubAudio: 'v.wav' }, { modelDir: '', outputPath: 'o.mp4', seed: 1 });
    expect(d[d.indexOf('--dub') + 1]).toBe('g.mp4');
    expect(d[d.indexOf('--audio') + 1]).toBe('v.wav');
    const c = buildEngineArgs({ ...base, swapMode: 'continue', continueFrames: 124 }, { modelDir: '', outputPath: 'o.mp4', seed: 1 });
    expect(c[c.indexOf('--extend') + 1]).toBe('g.mp4:124');
    for (const a of [i, d, c]) expect(clean(a)).toEqual([]);
  });
  it('error summary shows head error line, not usage tail', () => {
    const log = 'tela: error: unknown argument: --mode\nUsage: tela render [flags]\n  --preview-scale <0.5> ...';
    const s = summarizeEngineError(log, 1);
    expect(s).toContain('unknown argument: --mode');
    expect(s).not.toContain('--preview-scale');
  });
});
