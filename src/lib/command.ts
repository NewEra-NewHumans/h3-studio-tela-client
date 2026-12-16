import type { GenParams } from './types';
import { framesFor, align32 } from './validate';
import { parseWindowSegments } from './features';

// Compile UI params into upstream tela CLI arguments (argv array, no shell).
// Calibrated 2026-12-16 against sfumato-ai/tela official docs/cli.md:
// subcommand is `tela render`; there is NO --mode/--model-dir/--precision/
// --ref-video/--output. Checkpoint file + --quant select the model/precision,
// refs are repeatable --ref, output is -o, size is --size WxH.
const CHECKPOINTS: Record<string, Record<string, string>> = {
  ref2va: {
    int4: 'minimax-h3-ref2va-int4.safetensors',
    nvfp4: 'minimax-h3-ref2va-nvfp4.safetensors',
    int8: 'minimax_h3_ref2va_pruned_int8_convrot.safetensors',
    bf16: 'minimax_h3_ref2va_pruned_bf16.safetensors',
  },
  fl2va: {
    int4: 'minimax-h3-fl2va-int4.safetensors',
    nvfp4: 'minimax-h3-fl2va-nvfp4.safetensors',
    int8: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
    bf16: 'minimax_h3_fl2va_pruned_int8_convrot.safetensors',
  },
  image: {
    int4: 'minimax-h3-image-int4.safetensors',
    nvfp4: 'minimax-h3-image-nvfp4.safetensors',
    int8: 'minimax_h3_image_pruned_int8_convrot.safetensors',
    bf16: 'minimax_h3_image_pruned_bf16.safetensors',
  },
  'viggle-swap': {
    int4: 'viggle-remake-swap-int4.safetensors',
    nvfp4: 'viggle-remake-swap-nvfp4.safetensors',
    int8: 'viggle_remake_swap_pruned_int8_convrot.safetensors',
    bf16: 'viggle_remake_swap_pruned_int8_convrot.safetensors',
  },
  'viggle-edit': {
    int4: 'viggle-remake-edit-int4.safetensors',
    nvfp4: 'viggle-remake-edit-nvfp4.safetensors',
    int8: 'viggle_remake_edit_pruned_int8_convrot.safetensors',
    bf16: 'viggle_remake_edit_pruned_int8_convrot.safetensors',
  },
};
const DIT_QUANT: Record<string, string> = { int4: 'w4a8', nvfp4: 'nvfp4', int8: 'int8', bf16: 'bf16' };
// Legacy invented LoRA names from flow-style presets -> real catalog filenames.
const LORA_ALIASES: Record<string, string> = {
  'lora-accel-4step.safetensors': 'minimax_h3_fl2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors',
  'lora-accel-6step.safetensors': 'pika_h3_flex_ref2va_v1_bf16.safetensors',
  'lora-accel-8step.safetensors': 'minimax_h3_fl2v_turbo_8step_v1.0_768p_comfyui_bf16.safetensors',
};
const SAMPLERS = new Set(['lcm', 'euler', 'piflow', 'res_2s', 'euler_ancestral', 'res_multistep', 'dpmpp_2m', 'dpmpp_2m_sde', 'er_sde', 'dpmpp_3m_sde']);
const baseName = (p: string) => p.split(/[\\/]/).pop() || p;
function loraSpec(path: string, strength: number, precision: string): string {
  const name = LORA_ALIASES[baseName(path)] || path;
  const mount = precision === 'int8' || precision === 'bf16' ? 'fold' : 'branch';
  return `${name}:${strength}:${mount}`;
}
function upscaleSpec(p: GenParams): string {
  const alias = p.upscaleModel === 'seedvr2-3b' ? 'seedvr2' : p.upscaleModel;
  return `${alias}:x${p.upscaleFactor}`;
}

export function buildEngineArgs(p: GenParams, opts: { modelDir: string; outputPath: string; seed: number }): string[] {
  const args: string[] = ['render', '--preview', 'off', '--offline'];
  if (opts.modelDir) args.push('--models', opts.modelDir);
  args.push('--device', String(p.deviceIndex));

  // Standalone upscale: unified --upscaler, input via -i (alias of --ref).
  if (p.workspace === 'upscale') {
    if (p.inputMedia) args.push('-i', p.inputMedia);
    args.push('--upscaler', upscaleSpec(p), '--seed', String(opts.seed), '-o', opts.outputPath);
    return args;
  }

  const isRemake = p.workspace === 'swap' && (p.swapMode === 'remake6' || p.swapMode === 'edit');
  const family = p.workspace === 'image' ? 'image'
    : isRemake ? (p.swapMode === 'edit' ? 'viggle-edit' : 'viggle-swap')
    : p.workspace === 'swap' && p.swapMode === 'continue' ? 'fl2va'
    : p.workspace === 'generate' && !p.refVideo && p.refImages.length === 0 ? 'fl2va'
    : p.workspace === 'generate' && (p.firstFrame || p.lastFrame) && p.refImages.length === 0 && !p.refVideo ? 'fl2va'
    : 'ref2va';
  const checkpoint = p.modelId.includes('.safetensors') ? p.modelId : CHECKPOINTS[family][p.precision];
  if (isRemake) args.push('--preset', 'viggle-remake');
  args.push('--checkpoint', checkpoint);
  const ditQuant = family.startsWith('viggle') && p.precision === 'bf16' ? 'int8' : DIT_QUANT[p.precision];
  args.push('--quant', `dit=${ditQuant}`);
  if (p.workspace !== 'image') args.push('--quant', 'vae-video-dec=int8');
  args.push('--spark', 'on');

  // References: repeatable --ref for image/video/audio alike.
  const dub = p.workspace === 'swap' && p.swapMode === 'dub';
  const inpaint = p.workspace === 'swap' && p.swapMode === 'inpaint';
  const cont = p.workspace === 'swap' && p.swapMode === 'continue';
  for (const img of p.refImages) args.push('--ref', img);
  if (p.refVideo && !dub && !inpaint && !cont) args.push('--ref', p.refVideo);
  if (p.refAudio) args.push('--ref', p.refAudio);
  for (const r of p.refMod) {
    if (r.path.endsWith('.safetensors')) args.push('--refmod', `${r.path}:${Math.min(1, Math.max(0, r.weight))}`);
    else if (r.path) args.push('--ref', r.path);
  }
  if (p.firstFrame) args.push('--first-frame', p.firstFrame);
  if (p.lastFrame) args.push('--last-frame', p.lastFrame);
  if (inpaint && p.refVideo) args.push('--canvas', p.refVideo);
  if (p.maskImage) args.push('--mask', p.maskImage, '--denoise', String(p.inpaintStrength));
  if (dub && p.refVideo) args.push('--dub', p.refVideo);
  if (cont && p.refVideo) args.push('--extend', p.continueFrames > 0 ? `${p.refVideo}:${p.continueFrames}` : p.refVideo);
  if (p.controlNet && (p.refVideo || p.inputMedia)) {
    args.push('--controlnet', `${p.controlNet}:${p.controlStrength}`, '--control', p.refVideo || p.inputMedia);
  }

  // LoRAs: file:strength:fold|branch (branch required on INT4/NVFP4).
  const loras: string[] = [];
  if (p.lora) loras.push(loraSpec(p.lora, p.loraStrength, p.precision));
  for (const l of p.loras) if (l.path) loras.push(loraSpec(l.path, l.strength, p.precision));
  if (loras.length) for (const s of loras) args.push('--lora', s);
  else if (p.workspace === 'image') args.push('--lora', 'none');

  // Storyboard: engine wants --shots @file.json; main process materializes
  // the inline JSON to a temp file before spawn (see electron/main.cjs).
  if (p.storyboard.length) {
    args.push('--shots-inline', JSON.stringify(p.storyboard.map(s => ({
      prompt: s.prompt,
      ...(s.refImage ? { ref: [s.refImage] } : {}),
      ...(s.firstFrame ? { first_frame: s.firstFrame } : {}),
      ...(s.lastFrame ? { last_frame: s.lastFrame } : {}),
      seconds: s.durationSec,
      ...(s.seed >= 0 ? { seed: s.seed } : {}),
    }))));
  }

  args.push('--size', `${align32(p.width)}x${align32(p.height)}`);
  if (p.workspace === 'image') {
    args.push('--frames', '1', '--image-vae', 'auto');
    // H3-Image auto-selects its 6-step schedule/cfg; do not override.
  } else {
    args.push('--frames', String(framesFor(p)));
    const segments = parseWindowSegments(p.windowSegments);
    if (segments.length > 1) {
      args.push('--window-frames', String(Math.max(22, Math.ceil(framesFor(p) / segments.length))));
      args.push('--window-overlap', String(Math.round(p.windowOverlapSec * 24)));
      args.push('--window-blend', 'warmup:4:5');
    }
    if (!isRemake) {
      const distilled = loras.length > 0 && p.steps <= 8;
      args.push('--steps', String(p.steps), '--cfg', String(distilled ? 1 : p.cfg));
      let sampler = p.sampler === 'euler_a' ? 'euler_ancestral' : p.sampler;
      if (!SAMPLERS.has(sampler)) sampler = 'euler';
      if (loras.some(s => s.includes('pika_h3')) && sampler === 'euler') sampler = 'lcm';
      args.push('--sampler', sampler);
      if (p.sigmaKnots.trim()) args.push('--knots', p.sigmaKnots.trim());
    } else if (p.swapMode === 'edit') {
      args.push('--knots', '1.0,0.983607,0.96,0.923077,0.857143,0.705882,0.0');
    }
    // Audio: swap keeps the guide soundtrack; dub locks the supplied track;
    // everything else generates audio.
    if (dub && p.dubAudio) args.push('--audio', p.dubAudio);
    else if (p.workspace === 'swap' && p.refVideo && !cont) args.push('--audio', 'forced');
    else args.push('--audio', 'generate');
    args.push('--crf', String(p.crf));
    if (p.pixelFormat === 'yuv420p' || p.pixelFormat === 'yuv444p') args.push('--pix-fmt', p.pixelFormat);
  }
  args.push('--seed', String(opts.seed));
  if (p.cudaGraph) args.push('--cuda-graph', 'on');
  if (p.chainUpscale) args.push('--upscaler', upscaleSpec(p));
  if (p.vramStrategy === 'custom' && p.vramBudgetGb > 0) args.push('--vram-budget', `${p.vramBudgetGb}gb`);
  else if (p.vramStrategy === 'conservative') args.push('--vram-budget', '6gb');
  if (p.hostRamBudgetGb > 0) args.push('--ram-budget', `${p.hostRamBudgetGb}gb`);
  if (p.spillDir) args.push('--spill-dir', p.spillDir);

  const segments = parseWindowSegments(p.windowSegments);
  const prompt = segments.length > 1 ? segments.join(' || ') : p.prompt;
  if (prompt) args.push('--prompt', prompt);
  if (p.negativePrompt && p.cfg > 1 && !isRemake && p.workspace !== 'image') args.push('--prompt-neg', p.negativePrompt);
  args.push('-o', opts.outputPath);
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
// Surface the real error lines (head of log) instead of the usage/help tail
// the engine prints after an argument error.
export function summarizeEngineError(log: string, code: number | null): string {
  const lines = log.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  const errLines = lines.filter(l => /error|unknown|invalid|unrecognized|failed|not found|no such|missing|requires|incompatible/i.test(l)
    && !/^usage:/i.test(l));
  const head = (errLines.length ? errLines : lines).slice(0, 4).join('\n');
  return `引擎退出码 ${code}。${head ? `\n${head}` : ''}`;
}
// Human-readable command preview (display only).
export function previewCommand(enginePath: string, args: string[]): string {
  const q = (a: string) => /[\s"]/.test(a) ? `"${a.replace(/"/g, '\\"')}"` : a;
  return [enginePath || 'tela', ...args].map(q).join(' ');
}
