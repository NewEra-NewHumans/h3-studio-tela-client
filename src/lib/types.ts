export type Workspace = 'swap' | 'generate' | 'image' | 'upscale';
export type Mode = 'beginner' | 'pro';
export type Precision = 'int4' | 'nvfp4' | 'int8' | 'bf16';
export type VramStrategy = 'conservative' | 'recommended' | 'aggressive' | 'custom';
export type SwapMode = 'classic' | 'remake6' | 'edit' | 'inpaint' | 'dub' | 'continue';
export type CompareMode = 'none' | 'side-by-side' | 'onion' | 'wipe';
export type UpscaleModel = 'relayvsr' | 'seedvr2-3b' | 'seedvr2-7b';
export interface LoraMount { path: string; strength: number; mount: 'all' | 'dit' | 'text-encoder'; }
export interface Shot { id: string; prompt: string; refImage: string; firstFrame: string; lastFrame: string; durationSec: number; seed: number; }
export interface RefModItem { id: string; kind: 'image' | 'video' | 'audio'; path: string; weight: number; }
export interface GenParams {
  workspace: Workspace; prompt: string; negativePrompt: string;
  refVideo: string; refImages: string[]; refAudio: string;
  firstFrame: string; lastFrame: string; inputMedia: string;
  width: number; height: number; durationSec: number; fps: number;
  steps: number; cfg: number; seed: number; sampler: string;
  precision: Precision; modelId: string; lora: string; loraStrength: number;
  upscaleFactor: number; trial5s: boolean; deviceIndex: number;
  vramStrategy: VramStrategy; vramBudgetGb: number;
  swapMode: SwapMode; compareMode: CompareMode; colorTransfer: boolean;
  detectCuts: boolean; maskImage: string; inpaintStrength: number;
  dubAudio: string; continueFrames: number;
  windowSegments: string; windowOverlapSec: number;
  storyboard: Shot[]; refMod: RefModItem[];
  upscaleModel: UpscaleModel; selfLift: boolean; chainUpscale: boolean;
  loras: LoraMount[]; controlNet: string; controlStrength: number;
  steering: number; guidance: number; slg: number; scheduler: string;
  sigmaKnots: string; attention: string; vaeDecode: string; crf: number;
  pixelFormat: string; cudaGraph: boolean; freeExperiment: boolean;
  hostRamBudgetGb: number; spillDir: string; blockStream: boolean;
}
export const defaultParams = (ws: Workspace): GenParams => ({
  workspace: ws, prompt: '', negativePrompt: '', refVideo: '', refImages: [],
  refAudio: '', firstFrame: '', lastFrame: '', inputMedia: '',
  width: 704, height: 1280, durationSec: 5, fps: 24, steps: 25, cfg: 5,
  seed: -1, sampler: 'euler', precision: 'int4', modelId: '', lora: '',
  loraStrength: 1, upscaleFactor: 2, trial5s: false, deviceIndex: 0,
  vramStrategy: 'recommended', vramBudgetGb: 0,
  swapMode: 'classic', compareMode: 'side-by-side', colorTransfer: false,
  detectCuts: false, maskImage: '', inpaintStrength: 0.8, dubAudio: '',
  continueFrames: 0, windowSegments: '', windowOverlapSec: 1,
  storyboard: [], refMod: [], upscaleModel: 'relayvsr', selfLift: false,
  chainUpscale: false, loras: [], controlNet: '', controlStrength: 0.8,
  steering: 0, guidance: 5, slg: 0, scheduler: 'default', sigmaKnots: '',
  attention: 'sdpa', vaeDecode: 'tiled', crf: 18, pixelFormat: 'yuv420p',
  cudaGraph: false, freeExperiment: false, hostRamBudgetGb: 0, spillDir: '',
  blockStream: true,
});
export interface GpuInfo { index: number; name: string; vramTotalMb: number; vramUsedMb: number; driver: string; computeCap?: string; }
export interface EngineInfo { found: boolean; path: string; version: string; }
export type TaskStatus = 'queued' | 'running' | 'done' | 'failed' | 'cancelled' | 'paused';
export interface Task {
  id: string; workspace: Workspace; title: string; status: TaskStatus;
  progress: number; log: string[]; createdAt: number; output: string;
  params: GenParams; error: string; seedUsed?: number; elapsedSec?: number; finishedAt?: number;
}
export type DownloadSourceKind = 'hf' | 'hf-mirror' | 'modelscope';
export interface ModelSource { kind: DownloadSourceKind; url: string; pinned: boolean; }
export interface ModelEntry {
  id: string; name: string; kind: string; sizeGb: number; precision: string;
  workspaces: Workspace[]; required: boolean; fileName: string; url: string;
  sha256: string; note: string;
  // v0.3.2: exact pinned size, ComfyUI-style subfolder under the model dir
  // (diffusion_models/text_encoders/vae/loras/model_patches), official repo.
  sizeBytes: number; subDir: string; repo: string;
  // v0.3: multi-source structure. url empty + pinned=false means the official
  // direct link has NOT been pinned yet — UI must say so, never invent one.
  sources: ModelSource[];
}
export interface ModelState extends ModelEntry { installed: boolean; localPath: string; partialBytes: number; }
export interface Recipe {
  id: string; name: string; createdAt: number; workspace: Workspace;
  params: GenParams; source: 'manual' | 'builtin' | 'comfyui' | 'import';
}
export interface Project {
  id: string; name: string; createdAt: number; updatedAt: number;
  params: Record<Workspace, GenParams>;
}
export interface HistoryEntry {
  id: string; taskId: string; workspace: Workspace; title: string;
  status: 'done' | 'failed' | 'cancelled'; createdAt: number; finishedAt: number;
  output: string; error: string; seedUsed?: number; elapsedSec?: number;
  params: GenParams;
}
export interface PromptEntry {
  id: string; text: string; createdAt: number; temp: boolean; name: string;
}
export interface LogEntry { seq: number; at: number; level: 'info' | 'warn' | 'error'; source: string; text: string; }
