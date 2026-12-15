import { describe, it, expect } from 'vitest';
import { defaultParams } from '../src/lib/types';
import { parseWindowSegments, windowPlan, newShot, storyboardTotalSec, chainStoryboard,
  makeRecipe, serializeRecipe, parseRecipeImport, recipeFromComfyWorkflow,
  checkPrompt, mentionSuggestions, dedupeGallery, paginate } from '../src/lib/features';
import { redact, hasTraversal, sanitizeImport, hostAllowed, isHttpsAllowedUrl, argsSafe } from '../src/lib/security';
import { MODEL_CATALOG } from '../src/lib/catalog';
import { buildEngineArgs } from '../src/lib/command';
import { validateParams, hasError } from '../src/lib/validate';
import { canTransition } from '../src/lib/queue';
import { t } from '../src/lib/i18n';

const ctx = { engineFound: true, modelReady: true, gpu: { index: 0, name: 'NVIDIA GeForce RTX 4070', vramTotalMb: 12288, vramUsedMb: 0, driver: '560' } };

describe('storyboard & windows', () => {
  it('parses || segments and plans total', () => {
    expect(parseWindowSegments('a || b|| c ')).toEqual(['a', 'b', 'c']);
    const p = { ...defaultParams('generate'), durationSec: 5, windowSegments: 'a||b||c', windowOverlapSec: 1 };
    expect(windowPlan(p).totalSec).toBe(13);
  });
  it('storyboard totals and chains frames', () => {
    const shots = [newShot(0), newShot(1)];
    shots[0].durationSec = 4; shots[0].lastFrame = 'end.png'; shots[1].durationSec = 6;
    expect(storyboardTotalSec(shots)).toBe(10);
    expect(chainStoryboard(shots)[1].firstFrame).toBe('end.png');
  });
});

describe('recipes', () => {
  it('round-trips own recipe format', () => {
    const p = { ...defaultParams('generate'), prompt: 'cat', steps: 8 };
    const back = parseRecipeImport(serializeRecipe(makeRecipe('测试', p)));
    expect(back?.params.prompt).toBe('cat');
    expect(back?.params.steps).toBe(8);
  });
  it('import rejects traversal paths and clamps numbers', () => {
    const evil = JSON.stringify({ name: 'x', workspace: 'generate',
      params: { prompt: 'y', width: 99999, refVideo: '../../etc/passwd', refImages: ['../a.png', 'ok.png'] } });
    const r = parseRecipeImport(evil);
    expect(r?.params.width).toBeLessThanOrEqual(8192);
    expect(r?.params.refVideo).toBe('');
    expect(r?.params.refImages).toEqual(['ok.png']);
  });
  it('extracts params from ComfyUI workflow', () => {
    const wf = JSON.stringify({ nodes: [
      { type: 'KSampler', widgets_values: [42, 'fixed', 20, 7, 'euler'] },
      { type: 'CLIPTextEncode', widgets_values: ['a cat on a roof'] },
      { type: 'EmptyLatentImage', widgets_values: [1024, 576, 1] },
    ] });
    const r = recipeFromComfyWorkflow(wf);
    expect(r?.params.seed).toBe(42);
    expect(r?.params.prompt).toContain('cat');
    expect(r?.params.width).toBe(1024);
  });
  it('rejects garbage imports', () => {
    expect(parseRecipeImport('not json')).toBeNull();
    expect(recipeFromComfyWorkflow('{}')).toBeNull();
  });
});

describe('security helpers', () => {
  it('redacts secrets in logs', () => {
    expect(redact('key sk-abcdefgh12345678 end')).not.toContain('abcdefgh');
    expect(redact('Authorization: Bearer abc.def-123')).toContain('Bearer ***');
    expect(redact('api_key=xyz123, ok')).not.toContain('xyz123');
  });
  it('host allowlist is strict suffix', () => {
    expect(hostAllowed('huggingface.co')).toBe(true);
    expect(hostAllowed('us.aws.cdn.hf.co')).toBe(true);
    expect(hostAllowed('evilhuggingface.co')).toBe(false);
    expect(hostAllowed('huggingface.co.evil.com')).toBe(false);
    expect(isHttpsAllowedUrl('http://huggingface.co/x')).toBe(false);
    expect(isHttpsAllowedUrl('https://huggingface.co/x')).toBe(true);
  });
  it('traversal + sanitize + args', () => {
    expect(hasTraversal('a/../b')).toBe(true);
    expect(hasTraversal('a/b.png')).toBe(false);
    const clean = sanitizeImport(JSON.parse('{"__proto__":{"x":1},"a":2}')) as any;
    expect(clean.a).toBe(2);
    expect(Object.prototype.hasOwnProperty.call(clean, '__proto__')).toBe(false);
    expect(argsSafe(['--prompt', 'hello; rm -rf'])).toBe(true); // argv array, no shell
    expect(argsSafe(['a\0b'])).toBe(false);
  });
});

describe('full-function gates & command', () => {
  it('inpaint/dub/continue require their inputs', () => {
    const base = { ...defaultParams('swap'), prompt: 'x', refVideo: 'a.mp4', refImages: ['c.png'] };
    expect(hasError(validateParams({ ...base, swapMode: 'inpaint' }, ctx))).toBe(true);
    expect(hasError(validateParams({ ...base, swapMode: 'inpaint', maskImage: 'm.png' }, ctx))).toBe(false);
    expect(hasError(validateParams({ ...base, swapMode: 'dub' }, ctx))).toBe(true);
    expect(hasError(validateParams({ ...base, swapMode: 'continue', continueFrames: 34 }, ctx))).toBe(false);
  });
  it('command includes storyboard, loras, chain upscale', () => {
    const p = { ...defaultParams('generate'), prompt: 'x', chainUpscale: true,
      storyboard: [{ ...newShot(0), prompt: 'shot one' }],
      loras: [{ path: 'a.safetensors', strength: 0.7, mount: 'dit' as const }] };
    const args = buildEngineArgs(p, { modelDir: 'D:/m', outputPath: 'o.mp4', seed: 1 });
    expect(args).toContain('storyboard');
    expect(args).toContain('--storyboard-json');
    expect(args).toContain('--chain-upscale');
    expect(args.filter(a => a === '--lora')).toHaveLength(1);
  });
  it('queue supports pause/resume', () => {
    expect(canTransition('queued', 'paused')).toBe(true);
    expect(canTransition('paused', 'queued')).toBe(true);
  });
  it('catalog covers 40+ entries, prompt checks, gallery helpers, zh-tw', () => {
    expect(MODEL_CATALOG.length).toBeGreaterThanOrEqual(40);
    expect(checkPrompt({ ...defaultParams('generate'), prompt: '' }).ok).toBe(false);
    expect(mentionSuggestions({ ...defaultParams('generate'), refImages: ['a.png'] })).toContain('@图1');
    const d = dedupeGallery([
      { name: 'a.mp4', path: 'a', sizeMb: 1, mtime: 1, kind: 'video', sha256: 'x' },
      { name: 'b.mp4', path: 'b', sizeMb: 1, mtime: 2, kind: 'video', sha256: 'x' },
    ]);
    expect(d.duplicates).toHaveLength(1);
    expect(paginate([1, 2, 3, 4, 5], 1, 2)).toEqual([3, 4]);
    expect(t('zh-tw').swap).toContain('換人');
  });
});
