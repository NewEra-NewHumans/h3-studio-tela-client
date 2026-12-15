import type { ModelEntry, Workspace } from './types';

// Declarative model catalog (own definitions). Entries without a pinned URL
// are fetched via the engine's official source or placed manually — UI labels
// those honestly instead of pretending one-click download exists.
const m = (id: string, name: string, kind: string, sizeGb: number, precision: string,
  workspaces: Workspace[], required: boolean, fileName: string, note = ''): ModelEntry =>
  ({ id, name, kind, sizeGb, precision, workspaces, required, fileName, url: '', sha256: '', note,
    sources: [{ kind: 'hf', url: '', pinned: false }, { kind: 'hf-mirror', url: '', pinned: false }, { kind: 'modelscope', url: '', pinned: false }] });

export const MODEL_CATALOG: ModelEntry[] = [
  m('h3-ref2va-int4', 'MiniMax-H3 Ref2VA（换人/多参）INT4', '主模型', 18, 'INT4', ['swap', 'generate'], true, 'h3-ref2va-int4.safetensors', 'RTX 30/40 系推荐'),
  m('h3-ref2va-nvfp4', 'MiniMax-H3 Ref2VA（换人/多参）NVFP4', '主模型', 16, 'NVFP4', ['swap', 'generate'], false, 'h3-ref2va-nvfp4.safetensors', 'RTX 50 系推荐'),
  m('h3-ref2va-int8', 'MiniMax-H3 Ref2VA INT8', '主模型', 26, 'INT8', ['swap', 'generate'], false, 'h3-ref2va-int8.safetensors', '大显存高质量'),
  m('h3-fl2va-int4', 'MiniMax-H3 FL2VA（首尾帧）INT4', '主模型', 18, 'INT4', ['generate'], false, 'h3-fl2va-int4.safetensors', '首尾帧生成'),
  m('h3-fl2va-nvfp4', 'MiniMax-H3 FL2VA NVFP4', '主模型', 16, 'NVFP4', ['generate'], false, 'h3-fl2va-nvfp4.safetensors', 'RTX 50 系'),
  m('h3-fl2va-int8', 'MiniMax-H3 FL2VA INT8', '主模型', 26, 'INT8', ['generate'], false, 'h3-fl2va-int8.safetensors', ''),
  m('h3-image-int4', 'H3-Image 超清生图 INT4', '生图模型', 14, 'INT4', ['image'], true, 'h3-image-int4.safetensors', '最高 16MP'),
  m('h3-image-nvfp4', 'H3-Image NVFP4', '生图模型', 13, 'NVFP4', ['image'], false, 'h3-image-nvfp4.safetensors', 'RTX 50 系'),
  m('h3-image-int8', 'H3-Image INT8', '生图模型', 21, 'INT8', ['image'], false, 'h3-image-int8.safetensors', ''),
  m('viggle-remake', 'Viggle Remake 换人/编辑底座', '换人模型', 12, 'INT4', ['swap'], false, 'viggle-remake.safetensors', '6 步换人流程'),
  m('viggle-remake-nvfp4', 'Viggle Remake NVFP4', '换人模型', 11, 'NVFP4', ['swap'], false, 'viggle-remake-nvfp4.safetensors', 'RTX 50 系'),
  m('fasth3-omni', 'FastH3 Omni 快速底座', '主模型', 15, 'INT4', ['generate', 'swap'], false, 'fasth3-omni.safetensors', '快速出片'),
  m('qwen3vl-int4', 'Qwen3-VL 32B 文本编码器 INT4', '文本编码器', 9, 'INT4', ['swap', 'generate', 'image'], true, 'qwen3vl-32b-int4.safetensors', '提示词理解'),
  m('qwen3vl-nvfp4', 'Qwen3-VL 32B NVFP4', '文本编码器', 8, 'NVFP4', ['swap', 'generate', 'image'], false, 'qwen3vl-32b-nvfp4.safetensors', 'RTX 50 系'),
  m('qwen3vl-int8', 'Qwen3-VL 32B INT8', '文本编码器', 16, 'INT8', ['swap', 'generate', 'image'], false, 'qwen3vl-32b-int8.safetensors', ''),
  m('vae-video', '视频 VAE', 'VAE', 1.2, 'BF16', ['swap', 'generate'], true, 'vae-video.safetensors'),
  m('vae-audio', '音频 VAE', 'VAE', 0.4, 'BF16', ['swap', 'generate'], false, 'vae-audio.safetensors', '带音频生成时需要'),
  m('vae-image', '图像 VAE', 'VAE', 0.8, 'BF16', ['image'], false, 'vae-image.safetensors'),
  m('lora-lightx2v', '加速 LoRA · 8 步档', 'LoRA', 0.8, 'BF16', ['generate', 'swap'], false, 'lora-accel-8step.safetensors', '步数设为 8 时使用'),
  m('lora-fast4', '加速 LoRA · 4 步档', 'LoRA', 0.8, 'BF16', ['generate', 'swap'], false, 'lora-accel-4step.safetensors', '步数设为 4 时使用'),
  m('lora-pika6', '加速 LoRA · 6 步档', 'LoRA', 0.8, 'BF16', ['generate', 'swap'], false, 'lora-accel-6step.safetensors', '步数设为 6 时使用'),
  m('lora-czx15', '加速 LoRA · 15 步档', 'LoRA', 0.8, 'BF16', ['generate', 'swap'], false, 'lora-accel-15step.safetensors', '步数设为 15 时使用'),
  m('lora-anyflow', '加速 LoRA · AnyFlow', 'LoRA', 0.9, 'BF16', ['generate'], false, 'lora-anyflow.safetensors'),
  m('controlnet-union', 'ControlNet-Union 控制模型', '控制模型', 2.4, 'BF16', ['generate', 'swap'], false, 'controlnet-union.safetensors', '姿态/深度控制'),
  m('upscale-relay', 'RelayVSR 超分模型', '超分模型', 3, 'BF16', ['upscale'], true, 'relayvsr.safetensors', '2×/4× 放大'),
  m('upscale-seedvr2-3b', 'SeedVR2 3B 超分模型', '超分模型', 6, 'BF16', ['upscale'], false, 'seedvr2-3b.safetensors'),
  m('upscale-seedvr2-7b', 'SeedVR2 7B 超分模型', '超分模型', 14, 'BF16', ['upscale'], false, 'seedvr2-7b.safetensors', '大显存'),
  m('selflift', 'SelfLift 潜空间二采', '超分模型', 1.6, 'BF16', ['upscale', 'generate'], false, 'selflift.safetensors', '超分串联第一段'),
  m('inpaint-model', '局部重绘模型', '编辑模型', 4, 'INT4', ['swap'], false, 'inpaint.safetensors', '蒙版重绘'),
  m('color-transfer', '色彩迁移组件', '编辑模型', 0.2, 'BF16', ['swap'], false, 'color-transfer.safetensors', 'Reinhard 迁移'),
  m('cut-detect', '切镜检测组件', '编辑模型', 0.3, 'BF16', ['swap'], false, 'cut-detect.safetensors'),
  m('ffmpeg', 'FFmpeg 运行时', '运行时', 0.08, '—', ['swap', 'generate', 'image', 'upscale'], false, 'ffmpeg.exe', '配音/拼接/转码'),
  m('cuda-runtime', 'CUDA 运行库', '运行时', 1.8, '—', ['swap', 'generate', 'image', 'upscale'], false, 'cudart64.dll', '引擎依赖'),
  m('h3-ref2va-bf16', 'MiniMax-H3 Ref2VA BF16（原精度）', '主模型', 48, 'BF16', ['swap', 'generate'], false, 'h3-ref2va-bf16.safetensors', '32GB+ 显存'),
  m('h3-image-bf16', 'H3-Image BF16（原精度）', '生图模型', 38, 'BF16', ['image'], false, 'h3-image-bf16.safetensors', '32GB+ 显存'),
  m('qwen3vl-bf16', 'Qwen3-VL 32B BF16', '文本编码器', 64, 'BF16', ['swap', 'generate', 'image'], false, 'qwen3vl-32b-bf16.safetensors', '大内存流式'),
  m('lora-style-real', '风格 LoRA · 写实', 'LoRA', 0.6, 'BF16', ['generate', 'image'], false, 'lora-style-real.safetensors'),
  m('lora-style-anime', '风格 LoRA · 动漫', 'LoRA', 0.6, 'BF16', ['generate', 'image'], false, 'lora-style-anime.safetensors'),
  m('steering-vectors', '特征方向向量包', '控制模型', 0.1, 'BF16', ['generate', 'swap'], false, 'steering-vectors.safetensors', 'Steering'),
  m('teacache', 'TeaCache 加速组件', '加速组件', 0.05, '—', ['generate', 'swap'], false, 'teacache.safetensors', '原生 25 步加速'),
  m('audio-encoder', '音频编码器', '编码器', 1.1, 'BF16', ['generate', 'swap'], false, 'audio-encoder.safetensors', '参考音频'),
  m('vision-encoder', '视觉编码器', '编码器', 2.2, 'BF16', ['swap', 'generate', 'image'], false, 'vision-encoder.safetensors', '参考图理解'),
];
export const requiredFor = (ws: string) => MODEL_CATALOG.filter(x => x.required && x.workspaces.includes(ws as never));
export const totalSizeGb = (list: ModelEntry[]) => Math.round(list.reduce((s, x) => s + x.sizeGb, 0) * 10) / 10;
export const modelsForWorkspace = (ws: Workspace) => MODEL_CATALOG.filter(x => x.workspaces.includes(ws));

// v0.3: combo packs (own grouping) for one-click queue download. A combo only
// queues entries whose official source is pinned; unpinned ones are reported.
export interface ModelCombo { id: string; name: string; modelIds: string[]; }
export const MODEL_COMBOS: ModelCombo[] = [
  { id: 'combo-swap-int4', name: '换人入门组合（INT4）', modelIds: ['h3-ref2va-int4', 'qwen3vl-int4', 'vae-video', 'vae-audio'] },
  { id: 'combo-generate-int4', name: '视频生成组合（INT4）', modelIds: ['h3-fl2va-int4', 'qwen3vl-int4', 'vae-video', 'lora-lightx2v'] },
  { id: 'combo-image-int4', name: '超清生图组合（INT4）', modelIds: ['h3-image-int4', 'qwen3vl-int4', 'vae-image'] },
  { id: 'combo-upscale', name: 'AI 超分组合', modelIds: ['upscale-relay', 'selflift'] },
  { id: 'combo-50series', name: 'RTX 50 系组合（NVFP4）', modelIds: ['h3-ref2va-nvfp4', 'qwen3vl-nvfp4', 'vae-video'] },
];
export const comboModels = (combo: ModelCombo) =>
  combo.modelIds.map(id => MODEL_CATALOG.find(m => m.id === id)).filter(Boolean) as ModelEntry[];
export const sourcePinned = (m: ModelEntry, kind?: string) =>
  m.sources.some(s => s.pinned && s.url && (!kind || s.kind === kind)) || (!!m.url && !!m.sha256);
