import type { GenParams, GpuInfo } from './types';
import { hasTraversal } from './security';
import { parseWindowSegments } from './features';

// Self-developed parameter gate (inspired by the layered-gate idea, own rules):
// L0 engine/model readiness, L1 basic ranges, L2 frame-grid alignment,
// L3 mutual exclusion, L4 VRAM budget estimate, L5 path safety, L6 advice.
export interface Issue { level: number; severity: 'error' | 'warn'; message: string; }
export interface GateContext { engineFound: boolean; modelReady: boolean; gpu?: GpuInfo; }

export const align32 = (v: number) => Math.max(32, Math.round(v / 32) * 32);
// Video frame counts snap to a 17k+5 grid (engine constraint).
export const snapFrames = (frames: number) => Math.max(5, Math.round((frames - 5) / 17) * 17 + 5);
export const framesFor = (p: GenParams) => snapFrames(Math.round((p.trial5s ? Math.min(5, p.durationSec) : p.durationSec) * p.fps));

// Rough VRAM estimate (GB): weights by precision + activation by pixels/frames.
export function estimateVramGb(p: GenParams): number {
  const weights = { int4: 7.5, nvfp4: 6.5, int8: 13, bf16: 24 }[p.precision];
  const mp = (p.width * p.height) / 1e6;
  const frames = p.workspace === 'image' || p.workspace === 'upscale' ? 1 : framesFor(p);
  const act = mp * Math.min(frames, 121) * 0.02 * (p.workspace === 'upscale' ? 2.2 : 1);
  return Math.round((weights + act + 1.2) * 10) / 10;
}

export function validateParams(p: GenParams, ctx: GateContext): Issue[] {
  const issues: Issue[] = [];
  const err = (level: number, message: string) => issues.push({ level, severity: 'error', message });
  const warn = (level: number, message: string) => issues.push({ level, severity: 'warn', message });

  if (!ctx.engineFound) err(0, '未检测到上游引擎二进制：请先在「引擎」页下载或指定路径（生成待接入）');
  if (!ctx.modelReady) warn(0, '当前工作区必需模型未就绪，请到「模型管家」下载或关联 ComfyUI 目录');

  if (p.width % 32 !== 0 || p.height % 32 !== 0) err(1, `宽高须 32 对齐，建议 ${align32(p.width)}×${align32(p.height)}`);
  if (p.width < 256 || p.height < 256 || p.width > 4096 || p.height > 4096) err(1, '宽高范围 256–4096');
  if (p.steps < 1 || p.steps > 60) err(1, '采样步数范围 1–60');
  if (p.cfg < 0 || p.cfg > 20) err(1, 'CFG 范围 0–20');
  if (p.durationSec <= 0 || p.durationSec > 120) err(1, '时长范围 0–120 秒');
  if (!p.prompt.trim() && p.workspace !== 'upscale') err(1, '提示词不能为空');
  if (p.workspace === 'swap' && !p.refVideo) err(1, '换人需要参考视频');
  if (p.workspace === 'swap' && p.refImages.length === 0) err(1, '换人需要至少一张新角色图');
  if (p.workspace === 'upscale' && !p.inputMedia) err(1, '超分需要输入图片或视频');
  if (p.refImages.length > 9) err(1, '参考图最多 9 张');

  if (p.workspace === 'generate' || p.workspace === 'swap') {
    const raw = Math.round(p.durationSec * p.fps);
    if (snapFrames(raw) !== raw) warn(2, `帧数将自动对齐到 ${snapFrames(raw)} 帧（17k+5 网格），实际时长约 ${(snapFrames(raw) / p.fps).toFixed(2)} 秒`);
  }

  if (p.lora && p.steps > 12) warn(3, '加速 LoRA 通常配低步数（4/8 步），当前步数偏高可能过曝');
  if (!p.lora && p.steps <= 6) warn(3, '低步数未挂加速 LoRA，画面可能未收敛');
  if (p.precision === 'nvfp4' && ctx.gpu && !/50\d0|5090|5080|5070|5060/.test(ctx.gpu.name))
    err(3, 'NVFP4 精度需要 RTX 50 系显卡，当前显卡请改 INT4');
  if (p.firstFrame && p.workspace !== 'generate') warn(3, '首帧仅视频生成工作区生效');
  if (p.upscaleFactor > 4) err(3, '超分倍率最高 4×');

  const est = estimateVramGb(p);
  const budget = p.vramBudgetGb > 0 ? p.vramBudgetGb
    : ctx.gpu ? (ctx.gpu.vramTotalMb / 1024) * ({ conservative: 0.8, recommended: 0.92, aggressive: 0.98, custom: 0.92 }[p.vramStrategy]) : 0;
  if (budget > 0 && est > budget) err(4, `预计显存 ${est}GB 超过预算 ${budget.toFixed(1)}GB：降低分辨率/时长或改 INT4`);
  else if (budget > 0 && est > budget * 0.9) warn(4, `预计显存 ${est}GB 接近预算 ${budget.toFixed(1)}GB，可能触发流式卸载变慢`);

  for (const path of [p.refVideo, p.refAudio, p.inputMedia, ...p.refImages])
    if (path && /[<>|?*]/.test(path)) err(5, `路径含非法字符：${path}`);


  // v0.2 full-function gates
  if (p.swapMode === 'inpaint' && !p.maskImage) err(1, '局部重绘需要蒙版图');
  if (p.swapMode === 'dub' && !p.dubAudio) err(1, '视频配音需要新音轨文件');
  if (p.swapMode === 'continue' && p.continueFrames <= 0) err(1, '续写需要设置续写帧数');
  if (p.storyboard.length > 64) err(1, '故事板最多 64 镜');
  if (p.storyboard.some(s => !s.prompt.trim() && !s.refImage)) warn(1, '故事板有空镜（无提示词无参考图）');
  const segs = parseWindowSegments(p.windowSegments);
  if (segs.length === 1) warn(2, '分窗只写了 1 段，用 || 分隔多段才生效');
  if (p.windowOverlapSec < 0 || p.windowOverlapSec > 5) err(1, '分窗重叠 0–5 秒');
  if (p.loras.length > 16) err(3, 'LoRA 叠串最多 16 个');
  if (p.steering < -1 || p.steering > 1) err(1, 'Steering 范围 -1 到 1');
  if (p.sigmaKnots.trim() && p.sigmaKnots.split(',').some(x => !Number.isFinite(Number(x.trim()))))
    err(1, 'Sigma 曲线节点须为逗号分隔数字');
  if (p.upscaleModel === 'seedvr2-7b' && ctx.gpu && ctx.gpu.vramTotalMb < 16000)
    warn(4, 'SeedVR2 7B 建议 16GB+ 显存，当前可能流式卸载变慢');
  if (p.selfLift && p.workspace !== 'upscale' && !p.chainUpscale)
    warn(3, 'SelfLift 潜空间二采需配合超分串联才生效');
  for (const path of [p.maskImage, p.dubAudio, p.controlNet, ...p.loras.map(l => l.path)])
    if (path && hasTraversal(path)) err(5, `路径含穿越片段，已拒绝：${path}`);
  if (p.workspace === 'image' && p.width * p.height > 16e6) err(6, '生图最高 16MP');
  if (p.seed === -1) warn(6, '种子为随机，提交时将落成明确数值便于复现');
  return issues;
}
export const hasError = (issues: Issue[]) => issues.some(i => i.severity === 'error');
