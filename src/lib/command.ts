import type { GenParams } from './types';
import { framesFor } from './validate';
import { parseWindowSegments } from './features';

// Compile UI params into upstream-engine CLI arguments (argv array, no shell).
// Flag names follow the engine's public CLI conventions; exact flags must be
// re-verified against the installed engine version on the target machine.
export function buildEngineArgs(p: GenParams, opts: { modelDir: string; outputPath: string; seed: number }): string[] {
  const args: string[] = [];
  const mode = p.workspace === 'swap'
    ? ({ classic: 'ref2va', remake6: 'remake', edit: 'edit', inpaint: 'inpaint', dub: 'dub', continue: 'continue' }[p.swapMode])
    : p.workspace === 'generate' ? (p.storyboard.length ? 'storyboard' : p.firstFrame ? 'fl2va' : 't2va')
    : p.workspace === 'image' ? 'image' : 'upscale';
  args.push('--mode', mode);
  args.push('--model-dir', opts.modelDir);
  if (p.modelId) args.push('--model', p.modelId);
  args.push('--precision', p.precision);
  args.push('--device', String(p.deviceIndex));
  if (p.prompt) args.push('--prompt', p.prompt);
  if (p.negativePrompt) args.push('--negative-prompt', p.negativePrompt);
  if (p.refVideo) args.push('--ref-video', p.refVideo);
  for (const img of p.refImages) args.push('--ref-image', img);
  if (p.refAudio) args.push('--ref-audio', p.refAudio);
  if (p.firstFrame) args.push('--first-frame', p.firstFrame);
  if (p.lastFrame) args.push('--last-frame', p.lastFrame);
  if (p.inputMedia) args.push('--input', p.inputMedia);
  if (p.maskImage) args.push('--mask', p.maskImage, '--inpaint-strength', String(p.inpaintStrength));
  if (p.dubAudio) args.push('--dub-audio', p.dubAudio);
  if (p.continueFrames > 0) args.push('--continue-frames', String(p.continueFrames));
  if (p.colorTransfer) args.push('--color-transfer', 'reinhard');
  if (p.detectCuts) args.push('--detect-cuts');
  const segments = parseWindowSegments(p.windowSegments);
  if (segments.length > 1) {
    args.push('--window-segments', segments.join('||'));
    args.push('--window-overlap-sec', String(p.windowOverlapSec));
  }
  if (p.storyboard.length) {
    args.push('--storyboard-json', JSON.stringify(p.storyboard.map(s => ({
      prompt: s.prompt, ref_image: s.refImage, first_frame: s.firstFrame,
      last_frame: s.lastFrame, duration_sec: s.durationSec, seed: s.seed,
    }))));
  }
  for (const r of p.refMod) args.push('--refmod', `${r.kind}:${r.weight}:${r.path}`);
  args.push('--width', String(p.width), '--height', String(p.height));
  if (p.workspace === 'generate' || p.workspace === 'swap') {
    args.push('--frames', String(framesFor(p)), '--fps', String(p.fps));
  }
  args.push('--steps', String(p.steps), '--cfg', String(p.cfg), '--seed', String(opts.seed));
  args.push('--sampler', p.sampler, '--scheduler', p.scheduler);
  if (p.sigmaKnots.trim()) args.push('--sigma-knots', p.sigmaKnots.trim());
  if (p.lora) args.push('--lora', p.lora, '--lora-strength', String(p.loraStrength));
  for (const l of p.loras) if (l.path) args.push('--lora', l.path, '--lora-strength', String(l.strength), '--lora-mount', l.mount);
  if (p.controlNet) args.push('--controlnet', p.controlNet, '--control-strength', String(p.controlStrength));
  if (p.steering !== 0) args.push('--steering', String(p.steering));
  args.push('--guidance', String(p.guidance));
  if (p.slg > 0) args.push('--slg', String(p.slg));
  args.push('--attention', p.attention, '--vae-decode', p.vaeDecode);
  args.push('--crf', String(p.crf), '--pixel-format', p.pixelFormat);
  if (p.cudaGraph) args.push('--cuda-graph');
  if (p.workspace === 'upscale') {
    args.push('--upscale-factor', String(p.upscaleFactor), '--upscale-model', p.upscaleModel);
    if (p.selfLift) args.push('--selflift');
  }
  if (p.chainUpscale && p.workspace !== 'upscale') args.push('--chain-upscale', String(p.upscaleFactor), '--upscale-model', p.upscaleModel);
  args.push('--vram-strategy', p.vramStrategy);
  if (p.vramBudgetGb > 0) args.push('--vram-budget-gb', String(p.vramBudgetGb));
  if (p.hostRamBudgetGb > 0) args.push('--host-ram-budget-gb', String(p.hostRamBudgetGb));
  if (p.spillDir) args.push('--spill-dir', p.spillDir);
  if (p.blockStream) args.push('--block-stream');
  args.push('--output', opts.outputPath);
  return args;
}
export const resolveSeed = (seed: number, rand = Math.random) =>
  seed >= 0 ? seed : Math.floor(rand() * 2 ** 31);
export function parseProgress(line: string): number | null {
  const m = line.match(/(\d{1,3}(?:\.\d+)?)\s*%/) || line.match(/step\s+(\d+)\s*\/\s*(\d+)/i);
  if (!m) return null;
  if (m.length === 3 && m[2]) return Math.min(100, Math.round((Number(m[1]) / Number(m[2])) * 100));
  return Math.min(100, Math.round(Number(m[1])));
}
// Human-readable command preview with secrets/paths kept literal (display only).
export function previewCommand(enginePath: string, args: string[]): string {
  const q = (a: string) => /[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a;
  return [enginePath || 'tela', ...args].map(q).join(' ');
}
