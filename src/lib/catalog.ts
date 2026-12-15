import type { ModelEntry, Workspace } from './types';

// v0.3.2: direct links pinned from official HuggingFace repos (verified via
// HF API 2026-12-15: file list + exact size + LFS sha256). hf-mirror uses the
// same /resolve/main/ path format (verified); ModelScope has no such repos
// (API record-not-found) so it stays unpinned — never invent URLs.
// Entries marked 待核实 have no verified official single-file source yet.
const hf = (repo: string, path: string) => `https://huggingface.co/${repo}/resolve/main/${path}`;
const mirror = (repo: string, path: string) => `https://hf-mirror.com/${repo}/resolve/main/${path}`;
interface Pin { repo: string; path: string; sizeBytes: number; sha256: string; }
const entry = (id: string, name: string, kind: string, precision: string,
  workspaces: Workspace[], required: boolean, subDir: string, note: string,
  p: Pin | null, approxGb = 0, approxFile = ''): ModelEntry => ({
  id, name, kind, precision, workspaces, required, subDir, note,
  sizeBytes: p ? p.sizeBytes : 0,
  sizeGb: p ? Math.round(p.sizeBytes / 1e8) / 10 : approxGb,
  fileName: p ? p.path.split('/').pop()! : approxFile,
  url: p ? hf(p.repo, p.path) : '', sha256: p ? p.sha256 : '', repo: p ? p.repo : '',
  sources: p ? [
    { kind: 'hf', url: hf(p.repo, p.path), pinned: true },
    { kind: 'hf-mirror', url: mirror(p.repo, p.path), pinned: true },
    { kind: 'modelscope', url: '', pinned: false },
  ] : [
    { kind: 'hf', url: '', pinned: false },
    { kind: 'hf-mirror', url: '', pinned: false },
    { kind: 'modelscope', url: '', pinned: false },
  ],
});

export const MODEL_CATALOG: ModelEntry[] = [
  entry('h3-ref2va-int4', 'MiniMax-H3 Ref2VA（换人/多参）INT4', '主模型', 'INT4', ['swap', 'generate'], true, 'diffusion_models', 'RTX 30/40 系推荐', { repo: 'sfumato-ai/MiniMax-H3-INT4', path: 'dit/minimax-h3-ref2va-int4.safetensors', sizeBytes: 11773628456, sha256: '158ea7d687b3d91a71a99eb6ebbac342b11a651d8c34481331be88ecac69d7ea' }),
  entry('h3-ref2va-nvfp4', 'MiniMax-H3 Ref2VA（换人/多参）NVFP4', '主模型', 'NVFP4', ['swap', 'generate'], false, 'diffusion_models', 'RTX 50 系推荐', { repo: 'sfumato-ai/MiniMax-H3-NVFP4', path: 'dit/minimax-h3-ref2va-nvfp4.safetensors', sizeBytes: 12827374648, sha256: '060c38e988c9796789fe6c1934bad439912112d2f3a33f520af7edc4bbda82ac' }),
  entry('h3-ref2va-int8', 'MiniMax-H3 Ref2VA INT8（pruned）', '主模型', 'INT8', ['swap', 'generate'], false, 'diffusion_models', '大显存高质量', { repo: 'Comfy-Org/MiniMax-H3', path: 'diffusion_models/minimax_h3_ref2va_pruned_int8_convrot.safetensors', sizeBytes: 20970379616, sha256: '9255f52b6677845ad238f20dfaafa94727053694127ab7f255c048f0f9365779' }),
  entry('h3-fl2va-int4', 'MiniMax-H3 FL2VA（首尾帧）INT4', '主模型', 'INT4', ['generate'], false, 'diffusion_models', '首尾帧生成', { repo: 'sfumato-ai/MiniMax-H3-INT4', path: 'dit/minimax-h3-fl2va-int4.safetensors', sizeBytes: 11776375210, sha256: '2ac9f51e2aa70aa4e2808fd0c8d3f8d45965a5b5bf2e2242728fb0bccee47153' }),
  entry('h3-fl2va-nvfp4', 'MiniMax-H3 FL2VA NVFP4', '主模型', 'NVFP4', ['generate'], false, 'diffusion_models', 'RTX 50 系', { repo: 'sfumato-ai/MiniMax-H3-NVFP4', path: 'dit/minimax-h3-fl2va-nvfp4.safetensors', sizeBytes: 12830127120, sha256: '3128710e4f35bf059a66aa2ffa35c3c85054ded666a80ade8792f37d871b6f1a' }),
  entry('h3-fl2va-int8', 'MiniMax-H3 FL2VA INT8（pruned）', '主模型', 'INT8', ['generate'], false, 'diffusion_models', '', { repo: 'Comfy-Org/MiniMax-H3', path: 'diffusion_models/minimax_h3_fl2va_pruned_int8_convrot.safetensors', sizeBytes: 20970379616, sha256: 'e889202c41dafb67b10d67b97f0d8541508036a6090af23425a5c2615d03c47a' }),
  entry('h3-image-int4', 'H3-Image 超清生图 INT4', '生图模型', 'INT4', ['image'], true, 'diffusion_models', '最高 16MP', { repo: 'sfumato-ai/MiniMax-H3-INT4', path: 'dit/minimax-h3-image-int4.safetensors', sizeBytes: 11785306586, sha256: '4dadf4aaef6200671e774066249eaa2faf06aa3184bef11f913f4230930ffa05' }),
  entry('h3-image-nvfp4', 'H3-Image NVFP4', '生图模型', 'NVFP4', ['image'], false, 'diffusion_models', 'RTX 50 系', { repo: 'sfumato-ai/MiniMax-H3-NVFP4', path: 'dit/minimax-h3-image-nvfp4.safetensors', sizeBytes: 12839052920, sha256: '30a4154ec5f1ccf6ddff5f03f1e0d08b27c82425a2e05a08d090d544ffb615b8' }),
  entry('h3-image-int8', 'H3-Image INT8（pruned）', '生图模型', 'INT8', ['image'], false, 'diffusion_models', '', { repo: 'Comfy-Org/MiniMax-H3-Image', path: 'diffusion_models/minimax_h3_image_pruned_int8_convrot.safetensors', sizeBytes: 20979314802, sha256: '83eb140f1ff95c068f8a6886e6d3f3d0d4ab2e07bb2fe6d2ef992a51146ee622' }),
  entry('viggle-remake', 'Viggle Remake 换人 INT4', '换人模型', 'INT4', ['swap'], false, 'diffusion_models', '换人 swap 底座', { repo: 'sfumato-ai/Viggle-Remake-INT4', path: 'dit/viggle-remake-swap-int4.safetensors', sizeBytes: 11776381104, sha256: '419b62125442d76f6e3b6a5dab946bd2edef53908288c26017f1e577bd885988' }),
  entry('viggle-remake-nvfp4', 'Viggle Remake NVFP4', '换人模型', 'NVFP4', ['swap'], false, 'diffusion_models', 'RTX 50 系', { repo: 'sfumato-ai/Viggle-Remake-NVFP4', path: 'dit/viggle-remake-swap-nvfp4.safetensors', sizeBytes: 12830127120, sha256: '45e495aefc6631ee41379b55366b482fbff805633ebc4b522d2de40fb2c8c540' }),
  entry('fasth3-omni', 'FastH3 Omni 快速底座 INT8（pruned）', '主模型', 'INT8', ['generate', 'swap'], false, 'diffusion_models', '快速出片', { repo: 'FastVideo/FastH3-Omni-Comfy', path: 'diffusion_models/fasth3_omniref_8step_pruned_int8_convrot.safetensors', sizeBytes: 22213723064, sha256: '851b2dc9670ed864b7f1e951ac9da047d83b1c04ded9bfcc1a9e5bba0ee33f80' }),
  entry('qwen3vl-int4', 'Qwen3-VL 32B 文本编码器 INT4', '文本编码器', 'INT4', ['swap', 'generate', 'image'], true, 'text_encoders', '提示词理解', { repo: 'sfumato-ai/MiniMax-H3-INT4', path: 'text_encoders/qwen3vl_32b_minimax_h3_int4.safetensors', sizeBytes: 14725124160, sha256: '55aa13b2a012ca32f09f1c898e93f66344f3b897559068d11733dabff6ac0a6b' }),
  entry('qwen3vl-nvfp4', 'Qwen3-VL 32B NVFP4（AWQ）', '文本编码器', 'NVFP4', ['swap', 'generate', 'image'], false, 'text_encoders', 'RTX 50 系', { repo: 'Comfy-Org/MiniMax-H3', path: 'text_encoders/qwen3vl_32b_minimax_h3_nvfp4_awq.safetensors', sizeBytes: 15687142551, sha256: '35a88d51044231fe332301d7a62aa81e3f2cba62febeb446e2c1e3e0ef76f2c6' }),
  entry('qwen3vl-int8', 'Qwen3-VL 32B INT8', '文本编码器', 'INT8', ['swap', 'generate', 'image'], false, 'text_encoders', '', { repo: 'Comfy-Org/MiniMax-H3', path: 'text_encoders/qwen3vl_32b_minimax_h3_int8_convrot.safetensors', sizeBytes: 27141342152, sha256: 'bc2ced0fbea64757fa9acddccfc0b3f4819d1dcf1da6c124d690d368be283923' }),
  entry('vae-video', '视频 VAE INT8', 'VAE', 'INT8', ['swap', 'generate'], true, 'vae', '', { repo: 'Comfy-Org/MiniMax-H3', path: 'vae/minimax_h3_video_vae_int8_convrot.safetensors', sizeBytes: 2811065184, sha256: '52a2c8c73583c86e4f41cdcce3a6ad0ea562987bc0bf3d60a0cef5f5c8e60c0e' }),
  entry('vae-audio', '音频 VAE FP32', 'VAE', 'FP32', ['swap', 'generate'], false, 'vae', '带音频生成时需要', { repo: 'Comfy-Org/MiniMax-H3', path: 'vae/minimax_h3_audio_vae_fp32.safetensors', sizeBytes: 605254808, sha256: '8e505d95dd1561d47abd43d4238fd40d9bb1ae9e147ed0a4cba778d76ae4db48' }),
  entry('vae-image', '图像 VAE FP16', 'VAE', 'FP16', ['image'], false, 'vae', '', { repo: 'Comfy-Org/MiniMax-H3-Image', path: 'vae/minimax_h3_image_vae_fp16.safetensors', sizeBytes: 1168505312, sha256: 'd80e9c2e5cfc9844869961ff5a58c9a9e52182df6bfb30b26018dd7f348721af' }),
  entry('lora-lightx2v', '加速 LoRA · 8 步档（LightX2V）', 'LoRA', 'BF16', ['generate', 'swap'], false, 'loras', '步数设为 8 时使用', { repo: 'lightx2v/Minimax-h3-Turbo', path: 'minimax_h3_fl2v_turbo_8step_v1.0_comfyui_bf16.safetensors', sizeBytes: 1956193000, sha256: '2339acdf19bfe123f46b971ea35d367a84adb85de43627e1eceafa5a5b2b111e' }),
  entry('lora-fast4', '加速 LoRA · 4 步档（LightX2V）', 'LoRA', 'BF16', ['generate', 'swap'], false, 'loras', '步数设为 4 时使用', { repo: 'lightx2v/Minimax-h3-Turbo', path: 'minimax_h3_fl2v_turbo_4step_v1.0_768p_comfyui_bf16.safetensors', sizeBytes: 1956192992, sha256: 'c396a9a06f58399e9df9754b18299818d84a2ddd371724ba48fe4a41221437dc' }),
  entry('lora-pika6', '加速 LoRA · Pika 8 步 HD', 'LoRA', 'BF16', ['generate', 'swap'], false, 'loras', 'Pika Flex Turbo', { repo: 'Pika-Labs/Pika-H3-Flex-Turbo-LoRA', path: 'pika_h3_flex_turbo_8step_hd_fl2va.safetensors', sizeBytes: 3912311400, sha256: '32b768283ff3e0e1a195dca6537774e71f7cc376ef7116962f40b7a7af2d2ce2' }),
  entry('lora-czx15', '加速 LoRA · 15 步档', 'LoRA', 'BF16', ['generate', 'swap'], false, 'loras', '官方源待核实', null, 0.8, 'lora-accel-15step.safetensors'),
  entry('lora-anyflow', '加速 LoRA · AnyFlow', 'LoRA', 'BF16', ['generate'], false, 'loras', '官方源待核实', null, 0.9, 'lora-anyflow.safetensors'),
  entry('controlnet-union', 'ControlNet-Union 控制模型 INT8', '控制模型', 'INT8', ['generate', 'swap'], false, 'model_patches', '姿态/深度控制', { repo: 'Comfy-Org/MiniMax-H3', path: 'model_patches/minimax_h3_fun_controlnet_union_pruned_int8_convrot.safetensors', sizeBytes: 2296635360, sha256: '9c645c0a308c8af361efd43b409710f6f8fec0db297c29503e141a84991fed0c' }),
  entry('upscale-relay', 'RelayVSR 超分模型 X2 INT8', '超分模型', 'INT8', ['upscale'], true, 'diffusion_models', '2× 放大', { repo: 'Comfy-Org/RelayVSR', path: 'diffusion_models/relayvsr_x2_lightx2v_int8_convrot.safetensors', sizeBytes: 5163295248, sha256: '240e75e0c17cf2845d559b25254a230ff7458f81449d7a8c5e7e3fb8275c7b3c' }),
  entry('upscale-seedvr2-3b', 'SeedVR2 3B 超分模型 INT8', '超分模型', 'INT8', ['upscale'], false, 'diffusion_models', '', { repo: 'Comfy-Org/SeedVR2', path: 'diffusion_models/seedvr2_3b_int8_convrot.safetensors', sizeBytes: 3458259704, sha256: 'c3dec8bcc5916843a8a858572970597462e1f2dc598d6dfd818f6cd40f53a157' }),
  entry('upscale-seedvr2-7b', 'SeedVR2 7B 超分模型 INT8', '超分模型', 'INT8', ['upscale'], false, 'diffusion_models', '大显存', { repo: 'Comfy-Org/SeedVR2', path: 'diffusion_models/seedvr2_7b_int8_convrot.safetensors', sizeBytes: 8334897976, sha256: '5aa0d25fc9d35e449b659d0c9a5dcb22e2a4fa04032101b95a39da42b32c1be6' }),
  entry('selflift', 'SelfLift 潜空间二采', '超分模型', 'BF16', ['upscale', 'generate'], false, 'diffusion_models', '官方源待核实', null, 1.6, 'selflift.safetensors'),
  entry('inpaint-model', '局部重绘模型', '编辑模型', 'INT4', ['swap'], false, 'diffusion_models', '官方源待核实', null, 4, 'inpaint.safetensors'),
  entry('color-transfer', '色彩迁移组件', '编辑模型', 'BF16', ['swap'], false, '', '官方源待核实', null, 0.2, 'color-transfer.safetensors'),
  entry('cut-detect', '切镜检测组件', '编辑模型', 'BF16', ['swap'], false, '', '官方源待核实', null, 0.3, 'cut-detect.safetensors'),
  entry('ffmpeg', 'FFmpeg 运行时', '运行时', '—', ['swap', 'generate', 'image', 'upscale'], false, '', '随引擎/系统安装', null, 0.08, 'ffmpeg.exe'),
  entry('cuda-runtime', 'CUDA 运行库', '运行时', '—', ['swap', 'generate', 'image', 'upscale'], false, '', '随引擎包', null, 1.8, 'cudart64.dll'),
  entry('h3-ref2va-bf16', 'MiniMax-H3 Ref2VA BF16（pruned）', '主模型', 'BF16', ['swap', 'generate'], false, 'diffusion_models', '大显存', { repo: 'Comfy-Org/MiniMax-H3', path: 'diffusion_models/minimax_h3_ref2va_pruned_bf16.safetensors', sizeBytes: 40225724176, sha256: '37c0da793e20ca735272ec2be655f08a2e10f97a3ec8fdfb40f5b39a736ed6fe' }),
  entry('h3-image-bf16', 'H3-Image BF16（pruned）', '生图模型', 'BF16', ['image'], false, 'diffusion_models', '大显存', { repo: 'Comfy-Org/MiniMax-H3-Image', path: 'diffusion_models/minimax_h3_image_pruned_bf16.safetensors', sizeBytes: 40234657162, sha256: 'a767f5325db019588b3491a93d80288d336c826a7aeb87bec67675e554367222' }),
  entry('qwen3vl-bf16', 'Qwen3-VL 32B BF16', '文本编码器', 'BF16', ['swap', 'generate', 'image'], false, 'text_encoders', '大内存流式', { repo: 'Comfy-Org/MiniMax-H3', path: 'text_encoders/qwen3vl_32b_minimax_h3_bf16.safetensors', sizeBytes: 51506295256, sha256: '600d567f6a9629c8574e8e7041b199bdd9c59a986afa7906910a81919610607d' }),
  entry('lora-style-real', '风格 LoRA · 写实', 'LoRA', 'BF16', ['generate', 'image'], false, 'loras', '官方源待核实', null, 0.6, 'lora-style-real.safetensors'),
  entry('lora-style-anime', '风格 LoRA · 动漫', 'LoRA', 'BF16', ['generate', 'image'], false, 'loras', '官方源待核实', null, 0.6, 'lora-style-anime.safetensors'),
  entry('steering-vectors', '特征方向向量包', '控制模型', 'BF16', ['generate', 'swap'], false, '', '官方源待核实', null, 0.1, 'steering-vectors.safetensors'),
  entry('teacache', 'TeaCache 加速组件', '加速组件', '—', ['generate', 'swap'], false, '', '官方源待核实', null, 0.05, 'teacache.safetensors'),
  entry('audio-encoder', '音频编码器', '编码器', 'BF16', ['generate', 'swap'], false, '', '官方源待核实', null, 1.1, 'audio-encoder.safetensors'),
  entry('vision-encoder', '视觉编码器', '编码器', 'BF16', ['swap', 'generate', 'image'], false, '', '官方源待核实', null, 2.2, 'vision-encoder.safetensors'),
];
export const requiredFor = (ws: string) => MODEL_CATALOG.filter(x => x.required && x.workspaces.includes(ws as never));
export const totalSizeGb = (list: ModelEntry[]) => Math.round(list.reduce((s, x) => s + x.sizeGb, 0) * 10) / 10;
export const totalBytes = (list: ModelEntry[]) => list.reduce((s, x) => s + (x.sizeBytes || Math.round(x.sizeGb * 1e9)), 0);
export const modelsForWorkspace = (ws: Workspace) => MODEL_CATALOG.filter(x => x.workspaces.includes(ws));

// Combo packs: INT4 and NVFP4 are alternatives by GPU series — download ONE
// precision set, never both. recommendedCombo() picks by detected precision.
export interface ModelCombo { id: string; name: string; modelIds: string[]; precision: 'int4' | 'nvfp4' | 'any'; }
export const MODEL_COMBOS: ModelCombo[] = [
  { id: 'combo-swap-int4', name: '换人入门组合（INT4 · RTX 30/40）', precision: 'int4', modelIds: ['h3-ref2va-int4', 'viggle-remake', 'qwen3vl-int4', 'vae-video', 'vae-audio'] },
  { id: 'combo-generate-int4', name: '视频生成组合（INT4 · RTX 30/40）', precision: 'int4', modelIds: ['h3-fl2va-int4', 'qwen3vl-int4', 'vae-video', 'vae-audio', 'lora-lightx2v'] },
  { id: 'combo-image-int4', name: '超清生图组合（INT4 · RTX 30/40）', precision: 'int4', modelIds: ['h3-image-int4', 'qwen3vl-int4', 'vae-image'] },
  { id: 'combo-50series', name: 'RTX 50 系组合（NVFP4）', precision: 'nvfp4', modelIds: ['h3-ref2va-nvfp4', 'viggle-remake-nvfp4', 'qwen3vl-nvfp4', 'vae-video', 'vae-audio'] },
  { id: 'combo-upscale', name: 'AI 超分组合', precision: 'any', modelIds: ['upscale-relay', 'upscale-seedvr2-3b'] },
];
export const comboModels = (combo: ModelCombo) =>
  combo.modelIds.map(id => MODEL_CATALOG.find(m => m.id === id)).filter(Boolean) as ModelEntry[];
export const comboBytes = (combo: ModelCombo) => totalBytes(comboModels(combo));
export const isComboRecommended = (combo: ModelCombo, precision: string) =>
  combo.precision === 'any' || combo.precision === precision;
export const sourcePinned = (m: ModelEntry, kind?: string) =>
  m.sources.some(s => s.pinned && s.url && (!kind || s.kind === kind)) || (!!m.url && !!m.sha256);
export const pinnedCount = () => MODEL_CATALOG.filter(m => sourcePinned(m)).length;
