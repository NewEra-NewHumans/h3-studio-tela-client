import type { GenParams, Recipe, Shot, Workspace } from './types';
import { defaultParams } from './types';
import { sanitizeImport, clampNum, hasTraversal } from './security';

// ---- Long-video context windows: segments separated by || ----
export function parseWindowSegments(text: string): string[] {
  return text.split('||').map(s => s.trim()).filter(Boolean);
}
export function windowPlan(p: GenParams): { segments: string[]; totalSec: number } {
  const segments = parseWindowSegments(p.windowSegments);
  const per = segments.length ? p.durationSec : 0;
  return { segments, totalSec: segments.length ? per * segments.length - p.windowOverlapSec * (segments.length - 1) : p.durationSec };
}

// ---- Storyboard ----
export const newShot = (i: number): Shot => ({
  id: `shot-${Date.now().toString(36)}-${i}`, prompt: '', refImage: '',
  firstFrame: '', lastFrame: '', durationSec: 5, seed: -1,
});
export function storyboardTotalSec(shots: Shot[]): number {
  return Math.round(shots.reduce((s, x) => s + (x.durationSec || 0), 0) * 10) / 10;
}
// Chain shots: each shot's last frame becomes next shot's first frame hint.
export function chainStoryboard(shots: Shot[]): Shot[] {
  return shots.map((s, i) => i === 0 ? s : { ...s, firstFrame: s.firstFrame || shots[i - 1].lastFrame });
}

// ---- Recipes ----
export function makeRecipe(name: string, p: GenParams, source: Recipe['source'] = 'manual'): Recipe {
  return { id: `r-${Date.now().toString(36)}`, name: name || '未命名配方', createdAt: Date.now(), workspace: p.workspace, params: { ...p }, source };
}
export function serializeRecipe(r: Recipe): string {
  return JSON.stringify({ format: 'h3-recipe', version: 2, recipe: r }, null, 2);
}
const WORKSPACES: Workspace[] = ['swap', 'generate', 'image', 'upscale'];
export function parseRecipeImport(text: string): Recipe | null {
  try {
    const raw = sanitizeImport(JSON.parse(text)) as any;
    const r = raw?.format === 'h3-recipe' ? raw.recipe : raw;
    if (!r || !WORKSPACES.includes(r.workspace) || !r.params) return null;
    const base = defaultParams(r.workspace);
    const params: GenParams = { ...base, ...r.params, workspace: r.workspace };
    // clamp numerics, drop traversal paths
    params.width = clampNum(params.width, 64, 8192, base.width);
    params.height = clampNum(params.height, 64, 8192, base.height);
    params.steps = clampNum(params.steps, 1, 100, base.steps);
    params.cfg = clampNum(params.cfg, 0, 30, base.cfg);
    params.durationSec = clampNum(params.durationSec, 0.1, 600, base.durationSec);
    for (const k of ['refVideo', 'refAudio', 'firstFrame', 'lastFrame', 'inputMedia', 'maskImage', 'dubAudio'] as const)
      if (hasTraversal(String(params[k] || ''))) params[k] = '';
    params.refImages = (Array.isArray(params.refImages) ? params.refImages : []).filter(x => !hasTraversal(String(x))).slice(0, 9);
    params.storyboard = Array.isArray(params.storyboard) ? params.storyboard.slice(0, 64) : [];
    params.loras = Array.isArray(params.loras) ? params.loras.slice(0, 16) : [];
    return { id: `r-${Date.now().toString(36)}`, name: String(r.name || '导入配方').slice(0, 80),
      createdAt: Date.now(), workspace: r.workspace, params, source: 'import' };
  } catch { return null; }
}
// Extract params from a ComfyUI workflow JSON (best-effort, own heuristics).
export function recipeFromComfyWorkflow(text: string): Recipe | null {
  try {
    const raw = sanitizeImport(JSON.parse(text)) as any;
    const nodes: any[] = Array.isArray(raw?.nodes) ? raw.nodes : Object.values(raw || {});
    if (!nodes.length) return null;
    const p = defaultParams('generate');
    let found = false;
    for (const n of nodes) {
      const inputs = n?.inputs || n?.widgets_values;
      const type = String(n?.type || n?.class_type || '');
      const get = (k: string, idx: number) => Array.isArray(inputs) ? inputs[idx] : inputs?.[k];
      if (/KSampler/i.test(type)) {
        p.seed = clampNum(get('seed', 0), -1, 2 ** 31 - 1, p.seed);
        p.steps = clampNum(get('steps', 2), 1, 100, p.steps);
        p.cfg = clampNum(get('cfg', 3), 0, 30, p.cfg);
        const sampler = get('sampler_name', 4);
        if (typeof sampler === 'string') p.sampler = sampler.slice(0, 40);
        found = true;
      }
      if (/CLIPTextEncode/i.test(type)) {
        const t = get('text', 0);
        if (typeof t === 'string' && t.trim() && !p.prompt) { p.prompt = t.slice(0, 4000); found = true; }
      }
      if (/EmptyLatent|Latent/i.test(type)) {
        p.width = clampNum(get('width', 0), 64, 8192, p.width);
        p.height = clampNum(get('height', 1), 64, 8192, p.height);
      }
      if (/LoraLoader/i.test(type)) {
        const name = get('lora_name', 0);
        if (typeof name === 'string' && !hasTraversal(name))
          p.loras.push({ path: name, strength: clampNum(get('strength_model', 1), 0, 2, 1), mount: 'all' });
      }
    }
    if (!found) return null;
    return { id: `r-${Date.now().toString(36)}`, name: 'ComfyUI 工作流导入', createdAt: Date.now(), workspace: 'generate', params: p, source: 'comfyui' };
  } catch { return null; }
}
export const BUILTIN_RECIPES: Recipe[] = [
  { id: 'builtin-fast', name: '极速预览 · 8 步', createdAt: 0, workspace: 'generate', source: 'builtin',
    params: { ...defaultParams('generate'), steps: 8, lora: 'lora-accel-8step.safetensors', width: 512, height: 896 } },
  { id: 'builtin-quality', name: '高质量 · 40 步', createdAt: 0, workspace: 'generate', source: 'builtin',
    params: { ...defaultParams('generate'), steps: 40, cfg: 6 } },
  { id: 'builtin-swap', name: '换人试片 · 5 秒', createdAt: 0, workspace: 'swap', source: 'builtin',
    params: { ...defaultParams('swap'), trial5s: true, compareMode: 'wipe' } },
];

// ---- Prompt rules (own writing, structured check + fix suggestions) ----
export interface PromptCheck { ok: boolean; hints: string[]; }
export function checkPrompt(p: GenParams): PromptCheck {
  const hints: string[] = [];
  const text = p.prompt.trim();
  if (p.workspace !== 'upscale' && !text) hints.push('提示词为空：先写主体与动作');
  if (text && text.length < 12) hints.push('提示词偏短：补充镜头、光线、氛围会更稳');
  if (text && !/(镜头|camera|close|wide|中景|近景|远景)/i.test(text)) hints.push('未描述镜头：可加景别与运镜');
  if (p.workspace === 'swap' && text && !/(表情|动作|expression|motion)/i.test(text)) hints.push('换人建议描述表情与动作幅度');
  if (/@\w+/.test(text) && p.refImages.length === 0 && p.refMod.length === 0) hints.push('提示词用了 @素材引用，但还没添加参考素材');
  return { ok: hints.length === 0, hints };
}
export function promptTemplate(ws: Workspace): string {
  return {
    swap: '新角色保持参考视频的动作与表情，服装与发型按角色图，镜头稳定，光线自然。',
    generate: '主体：…；动作：…；镜头：中景缓慢推近；光线：柔和自然光；氛围：…',
    image: '主体：…；构图：…；光线：…；细节：高清、纹理清晰',
    upscale: '',
  }[ws];
}
// @mention suggestions from attached materials
export function mentionSuggestions(p: GenParams): string[] {
  const out: string[] = [];
  p.refImages.forEach((_, i) => out.push(`@图${i + 1}`));
  p.refMod.forEach((m, i) => out.push(`@${m.kind === 'image' ? '图' : m.kind === 'video' ? '视频' : '音频'}${i + 1}`));
  if (p.refVideo) out.push('@参考视频');
  return out;
}

// ---- Gallery helpers ----
export interface GalleryItem { name: string; path: string; sizeMb: number; mtime: number; kind: string; sha256?: string; }
export function dedupeGallery(items: GalleryItem[]): { unique: GalleryItem[]; duplicates: GalleryItem[] } {
  const seen = new Map<string, GalleryItem>(); const duplicates: GalleryItem[] = [];
  for (const it of items) {
    const key = it.sha256 || `${it.name}:${it.sizeMb}`;
    if (seen.has(key)) duplicates.push(it); else seen.set(key, it);
  }
  return { unique: [...seen.values()], duplicates };
}
export function paginate<T>(list: T[], page: number, size: number): T[] {
  return list.slice(page * size, page * size + size);
}
