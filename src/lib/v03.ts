// v0.3 self-developed feature logic (pure, unit-tested). No third-party code.
import type { GenParams, HistoryEntry, LogEntry, ModelEntry, PromptEntry, RefModItem, Task } from './types';
import { redact } from './security';

// ---------- Global shortcuts ----------
export type ShortcutAction =
  | 'submit' | 'ws-swap' | 'ws-generate' | 'ws-image' | 'ws-upscale'
  | 'page-models' | 'page-gallery' | 'page-history' | 'page-logs'
  | 'toggle-mode' | 'toggle-theme' | 'toggle-lang' | 'help' | 'close'
  | 'save-project' | 'batch-submit';
export interface KeyEventLike { key: string; ctrlKey?: boolean; metaKey?: boolean; shiftKey?: boolean; altKey?: boolean; }
export function matchShortcut(e: KeyEventLike, inEditable: boolean): ShortcutAction | null {
  const mod = !!(e.ctrlKey || e.metaKey);
  const k = e.key.toLowerCase();
  if (k === 'escape') return 'close';
  if (!mod) return null;
  if (k === 'enter') return e.shiftKey ? 'batch-submit' : 'submit';
  if (inEditable && !['1', '2', '3', '4'].includes(k)) {
    // Inside text fields only workspace switching + submit stay active.
    if (k !== 'enter') return null;
  }
  const map: Record<string, ShortcutAction> = {
    '1': 'ws-swap', '2': 'ws-generate', '3': 'ws-image', '4': 'ws-upscale',
    '5': 'page-models', '6': 'page-gallery', 'h': 'page-history', 'l': 'page-logs',
    'm': 'toggle-mode', 't': 'toggle-theme', 'g': 'toggle-lang',
    '/': 'help', 's': 'save-project',
  };
  return map[k] || null;
}
export const SHORTCUT_HELP: [string, string][] = [
  ['Ctrl/⌘ + Enter', '提交生成'], ['Ctrl/⌘ + Shift + Enter', '批量入队 ×4'],
  ['Ctrl/⌘ + 1 / 2 / 3 / 4', '切换换人 / 生成 / 生图 / 超分'],
  ['Ctrl/⌘ + 5 / 6', '模型库 / 作品库'], ['Ctrl/⌘ + H', '历史记录'],
  ['Ctrl/⌘ + L', '全量日志'], ['Ctrl/⌘ + M', '新手 / 专业模式'],
  ['Ctrl/⌘ + T', '深 / 浅主题'], ['Ctrl/⌘ + G', '界面语言'],
  ['Ctrl/⌘ + S', '保存当前项目'], ['Ctrl/⌘ + /', '快捷键说明'], ['Esc', '关闭弹窗 / 提示'],
];

// ---------- History (persisted, rerun, batch delete) ----------
export function historyFromTask(t: Task, finishedAt = t.finishedAt || Date.now()): HistoryEntry | null {
  if (t.status !== 'done' && t.status !== 'failed' && t.status !== 'cancelled') return null;
  return {
    id: `hist-${t.id}-${finishedAt}`, taskId: t.id, workspace: t.workspace, title: t.title,
    status: t.status, createdAt: t.createdAt, finishedAt, output: t.output, error: t.error,
    seedUsed: t.seedUsed, elapsedSec: t.elapsedSec, params: { ...t.params },
  };
}
export function mergeHistory(prev: HistoryEntry[], add: HistoryEntry[], cap = 200): HistoryEntry[] {
  const seen = new Set(prev.map(h => `${h.taskId}:${h.status}:${h.finishedAt}`));
  const fresh = add.filter(h => !seen.has(`${h.taskId}:${h.status}:${h.finishedAt}`));
  return [...fresh, ...prev].sort((a, b) => b.finishedAt - a.finishedAt).slice(0, cap);
}
export const deleteHistory = (list: HistoryEntry[], ids: string[]) =>
  list.filter(h => !ids.includes(h.id));
export function rerunTask(h: HistoryEntry, now = Date.now()): Task {
  return {
    id: now.toString(36) + Math.floor(Math.random() * 1e4).toString(36),
    workspace: h.workspace, title: h.title, status: 'queued', progress: 0, log: [],
    createdAt: now, output: '', error: '', params: { ...h.params },
  };
}
// Queue state recovery after restart / event-stream interruption (SSE-equivalent):
// a task that was "running" when the app closed can never finish — mark it
// interrupted (rerunnable); queued/paused tasks survive and resume.
export function restoreTasks(tasks: Task[]): Task[] {
  return tasks.map(t => t.status === 'running'
    ? { ...t, status: 'failed' as const, progress: 0, error: '应用重启时任务被中断，可点重跑' }
    : t);
}

// ---------- Media probing: dimensions + EXIF orientation (own parsers) ----------
export interface MediaProbe { kind: string; width: number; height: number; orientation: number; displayWidth: number; displayHeight: number; }
const u16be = (b: Uint8Array, o: number) => (b[o] << 8) | b[o + 1];
const u32be = (b: Uint8Array, o: number) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
const u16le = (b: Uint8Array, o: number) => b[o] | (b[o + 1] << 8);
const u32le = (b: Uint8Array, o: number) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;

export function parseExifOrientation(b: Uint8Array, app1: number): number {
  // app1 points at "Exif\0\0" payload start.
  try {
    if (String.fromCharCode(...b.slice(app1, app1 + 4)) !== 'Exif') return 1;
    const tiff = app1 + 6;
    const le = b[tiff] === 0x49 && b[tiff + 1] === 0x49;
    const u16 = le ? (o: number) => u16le(b, o) : (o: number) => u16be(b, o);
    const u32 = le ? (o: number) => u32le(b, o) : (o: number) => u32be(b, o);
    const ifd = tiff + u32(tiff + 4);
    const count = u16(ifd);
    for (let i = 0; i < count; i++) {
      const e = ifd + 2 + i * 12;
      if (u16(e) === 0x0112) { const v = u16(e + 8); return v >= 1 && v <= 8 ? v : 1; }
    }
  } catch { /* malformed EXIF */ }
  return 1;
}
export function probeImageBytes(b: Uint8Array): MediaProbe | null {
  const done = (kind: string, w: number, h: number, orientation = 1): MediaProbe => ({
    kind, width: w, height: h, orientation,
    displayWidth: orientation >= 5 ? h : w, displayHeight: orientation >= 5 ? w : h,
  });
  if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50) // PNG IHDR
    return done('png', u32be(b, 16), u32be(b, 20));
  if (b.length >= 10 && String.fromCharCode(...b.slice(0, 3)) === 'GIF')
    return done('gif', u16le(b, 6), u16le(b, 8));
  if (b.length >= 30 && String.fromCharCode(...b.slice(0, 4)) === 'RIFF'
    && String.fromCharCode(...b.slice(8, 12)) === 'WEBP') {
    const fmt = String.fromCharCode(...b.slice(12, 16));
    if (fmt === 'VP8X') return done('webp', 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), 1 + (b[27] | (b[28] << 8) | (b[29] << 16)));
    if (fmt === 'VP8L') {
      const bits = u32le(b, 21);
      return done('webp', (bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1);
    }
    if (fmt === 'VP8 ') return done('webp', u16le(b, 26) & 0x3fff, u16le(b, 28) & 0x3fff);
    return done('webp', 0, 0);
  }
  if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) { // JPEG segments
    let o = 2; let orientation = 1;
    while (o + 4 <= b.length) {
      if (b[o] !== 0xff) break;
      const marker = b[o + 1];
      if (marker === 0xd9 || marker === 0xda) break;
      const len = u16be(b, o + 2);
      if (marker === 0xe1) orientation = parseExifOrientation(b, o + 4);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
        return done('jpeg', u16be(b, o + 7), u16be(b, o + 5), orientation);
      o += 2 + len;
    }
    return done('jpeg', 0, 0, orientation);
  }
  if (b.length >= 26 && b[0] === 0x42 && b[1] === 0x4d) // BMP
    return done('bmp', Math.abs(u32le(b, 18) | 0), Math.abs(u32le(b, 22) | 0));
  return null;
}
// MP4/MOV: walk boxes to tkhd for track width/height (16.16 fixed point).
export function probeMp4Bytes(b: Uint8Array): MediaProbe | null {
  const walk = (start: number, end: number, depth: number): MediaProbe | null => {
    let o = start;
    while (o + 8 <= end && o + 8 <= b.length) {
      let size = u32be(b, o);
      const type = String.fromCharCode(...b.slice(o + 4, o + 8));
      let header = 8;
      if (size === 1) { size = u32be(b, o + 12); header = 16; }
      if (size === 0) size = end - o;
      if (size < header) break;
      if (type === 'tkhd' && o + size <= b.length && size >= 8) {
        const w = u32be(b, o + size - 8) / 65536;
        const h = u32be(b, o + size - 4) / 65536;
        if (w > 0 && h > 0) return { kind: 'mp4', width: Math.round(w), height: Math.round(h), orientation: 1, displayWidth: Math.round(w), displayHeight: Math.round(h) };
      }
      if (['moov', 'trak', 'mdia'].includes(type) && depth < 5) {
        const r = walk(o + header, Math.min(o + size, end), depth + 1);
        if (r) return r;
      }
      o += size;
    }
    return null;
  };
  if (b.length < 12) return null;
  const brand = String.fromCharCode(...b.slice(4, 8));
  if (brand !== 'ftyp') return null;
  return walk(0, b.length, 0) || { kind: 'mp4', width: 0, height: 0, orientation: 1, displayWidth: 0, displayHeight: 0 };
}
export const probeMediaBytes = (b: Uint8Array) => probeImageBytes(b) || probeMp4Bytes(b);

// Upload dedupe by SHA-256 (hash computed in main process).
export function dedupeUploads<T extends { path: string; sha256: string }>(items: T[]):
  { kept: T[]; duplicates: T[] } {
  const seen = new Set<string>(); const kept: T[] = []; const duplicates: T[] = [];
  for (const it of items) {
    const key = it.sha256 || it.path;
    if (seen.has(key)) duplicates.push(it); else { seen.add(key); kept.push(it); }
  }
  return { kept, duplicates };
}

// ---------- Non-ASCII path staging plan ----------
export const isAsciiPath = (p: string) => /^[\x20-\x7e]*$/.test(p);
export function stagingName(path: string, hash: string): string {
  const base = path.split(/[\\/]/).pop() || 'media';
  const ext = (base.match(/\.[A-Za-z0-9]{1,8}$/) || [''])[0].toLowerCase();
  const stem = base.slice(0, base.length - ext.length).replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'media';
  return `${stem}-${hash.slice(0, 10)}${ext}`;
}
export function collectParamPaths(p: GenParams): string[] {
  const out = [p.refVideo, p.refAudio, p.firstFrame, p.lastFrame, p.inputMedia, p.maskImage,
    p.dubAudio, p.controlNet, p.lora, ...p.refImages, ...p.loras.map(l => l.path),
    ...p.refMod.map(r => r.path),
    ...p.storyboard.flatMap(s => [s.refImage, s.firstFrame, s.lastFrame])];
  return [...new Set(out.filter(Boolean))];
}
export function applyStagedPaths(p: GenParams, map: Record<string, string>): GenParams {
  const m = (v: string) => map[v] || v;
  return {
    ...p, refVideo: m(p.refVideo), refAudio: m(p.refAudio), firstFrame: m(p.firstFrame),
    lastFrame: m(p.lastFrame), inputMedia: m(p.inputMedia), maskImage: m(p.maskImage),
    dubAudio: m(p.dubAudio), controlNet: m(p.controlNet), lora: m(p.lora),
    refImages: p.refImages.map(m),
    loras: p.loras.map(l => ({ ...l, path: m(l.path) })),
    refMod: p.refMod.map(r => ({ ...r, path: m(r.path) })),
    storyboard: p.storyboard.map(s => ({ ...s, refImage: m(s.refImage), firstFrame: m(s.firstFrame), lastFrame: m(s.lastFrame) })),
  };
}

// ---------- Full log book ----------
export function appendLog(list: LogEntry[], entry: Omit<LogEntry, 'seq'>, cap = 2000): LogEntry[] {
  const seq = (list.length ? list[list.length - 1].seq : 0) + 1;
  const next = [...list, { ...entry, seq, text: redact(entry.text) }];
  return next.length > cap ? next.slice(next.length - cap) : next;
}
export const formatLogs = (list: LogEntry[]) => list.map(e =>
  `[${new Date(e.at).toISOString()}] [${e.level}] [${e.source}] ${redact(e.text)}`).join('\n');

// ---------- Prompt tools: structure validation + one correction retry ----------
export interface PromptStructure { ok: boolean; missing: string[]; }
export function validatePromptStructure(text: string): PromptStructure {
  const t = text.trim();
  const missing: string[] = [];
  if (t.length < 12) missing.push('内容过短');
  if (!/(镜头|camera|close[- ]?up|wide|medium shot|中景|近景|远景|特写|推镜|拉镜|跟拍)/i.test(t)) missing.push('镜头描述');
  if (!/(光|light|阳光|夜晚|室内|室外|场景|背景)/i.test(t)) missing.push('光线或场景');
  if (/^(好的|当然|以下是|sure|here)/i.test(t)) missing.push('含多余开场白');
  return { ok: missing.length === 0, missing };
}
export async function writePromptWithRetry(
  call: (fixInstruction: string) => Promise<string>,
): Promise<{ text: string; retried: boolean; structure: PromptStructure }> {
  const first = await call('');
  const s1 = validatePromptStructure(first);
  if (s1.ok) return { text: first, retried: false, structure: s1 };
  const second = await call(`上一稿缺少：${s1.missing.join('、')}。请重写，补齐这些要素，只输出提示词本身，不要开场白。`);
  const s2 = validatePromptStructure(second);
  // Keep whichever is structurally better; never loop more than once.
  return s2.missing.length <= s1.missing.length
    ? { text: second, retried: true, structure: s2 }
    : { text: first, retried: true, structure: s1 };
}
// @-mention autocomplete: partial token before caret -> suggestions.
export function mentionPartial(text: string, caret: number): { partial: string; start: number } | null {
  const before = text.slice(0, caret);
  const m = before.match(/@([^\s@]{0,12})$/);
  if (!m) return null;
  return { partial: m[1], start: caret - m[0].length };
}
export function filterMentions(all: string[], partial: string): string[] {
  const q = partial.replace(/^@/, '');
  return all.filter(x => x.replace(/^@/, '').startsWith(q) || x.includes(q)).slice(0, 8);
}
export function insertMention(text: string, start: number, caret: number, mention: string): string {
  return text.slice(0, start) + mention + ' ' + text.slice(caret);
}
// Prompt library (saved + temporary), migrating legacy string[] entries.
export function migratePromptLib(raw: unknown): PromptEntry[] {
  if (!Array.isArray(raw)) return [];
  return raw.map((x, i) => typeof x === 'string'
    ? { id: `pl-legacy-${i}`, text: x, createdAt: 0, temp: false, name: x.slice(0, 24) }
    : x as PromptEntry).filter(x => x && typeof x.text === 'string');
}
export function addPromptEntry(list: PromptEntry[], text: string, temp: boolean, now = Date.now()): PromptEntry[] {
  const t = text.trim();
  if (!t) return list;
  const entry: PromptEntry = { id: `pl-${now.toString(36)}`, text: t, createdAt: now, temp, name: t.slice(0, 24) };
  return [entry, ...list.filter(x => x.text !== t)].slice(0, 200);
}

// ---------- RefMod management ----------
export interface RefModCheck { ok: boolean; errors: string[]; totalWeight: number; }
export function validateRefMod(items: RefModItem[]): RefModCheck {
  const errors: string[] = [];
  const paths = new Set<string>();
  let total = 0;
  for (const r of items) {
    if (!r.path) errors.push('有参考素材未选文件');
    if (paths.has(r.path) && r.path) errors.push(`重复素材：${r.path.split(/[\\/]/).pop()}`);
    paths.add(r.path);
    if (!Number.isFinite(r.weight) || r.weight < 0 || r.weight > 2)
      errors.push(`权重须在 0–2：${r.path.split(/[\\/]/).pop() || r.kind}`);
    else total += r.weight;
  }
  if (items.length > 16) errors.push('参考素材最多 16 项');
  return { ok: errors.length === 0, errors, totalWeight: Math.round(total * 100) / 100 };
}
export function normalizeRefMod(items: RefModItem[]): RefModItem[] {
  const total = items.reduce((s, r) => s + Math.max(0, r.weight || 0), 0);
  if (!total) return items;
  return items.map(r => ({ ...r, weight: Math.round((Math.max(0, r.weight) / total) * 100) / 100 }));
}

// ---------- Multi-source chunked download planning ----------
export interface Chunk { index: number; start: number; end: number; } // inclusive end
export function planChunks(totalBytes: number, concurrency: number, minChunk = 4 * 1024 * 1024): Chunk[] {
  if (totalBytes <= 0) return [];
  const n = Math.max(1, Math.min(concurrency, Math.ceil(totalBytes / minChunk), 16));
  const size = Math.ceil(totalBytes / n);
  const out: Chunk[] = [];
  for (let i = 0; i < n; i++) {
    const start = i * size;
    if (start >= totalBytes) break;
    out.push({ index: i, start, end: Math.min(totalBytes - 1, start + size - 1) });
  }
  return out;
}
export function pickSourceUrl(m: ModelEntry, preferred: string): { url: string; kind: string } | null {
  const pinned = m.sources.filter(s => s.pinned && s.url);
  const hit = pinned.find(s => s.kind === preferred) || pinned[0];
  if (hit) return { url: hit.url, kind: hit.kind };
  if (m.url && m.sha256) return { url: m.url, kind: preferred || 'hf' };
  return null; // not pinned — caller must report 待 pin, never invent a URL
}
export function downloadQueuePlan(models: ModelEntry[], preferred: string):
  { ready: { model: ModelEntry; url: string; kind: string }[]; unpinned: ModelEntry[] } {
  const ready: { model: ModelEntry; url: string; kind: string }[] = [];
  const unpinned: ModelEntry[] = [];
  for (const m of models) {
    const s = pickSourceUrl(m, preferred);
    if (s) ready.push({ model: m, url: s.url, kind: s.kind }); else unpinned.push(m);
  }
  return { ready, unpinned };
}

// ---------- Self-update ----------
export function compareVersions(a: string, b: string): number {
  const pa = a.replace(/^v/, '').split('.').map(x => parseInt(x, 10) || 0);
  const pb = b.replace(/^v/, '').split('.').map(x => parseInt(x, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if ((pa[i] || 0) !== (pb[i] || 0)) return (pa[i] || 0) - (pb[i] || 0);
  }
  return 0;
}
export interface UpdateAsset { name: string; url: string; size: number; digest: string; }
export function pickUpdateAsset(assets: UpdateAsset[], platform: string): UpdateAsset | null {
  const exts = platform === 'win32' ? ['.exe'] : platform === 'darwin' ? ['.dmg', '.zip'] : ['.zip'];
  const ok = assets.filter(a => exts.some(e => a.name.toLowerCase().endsWith(e)));
  if (!ok.length) return null;
  // Prefer installer over portable on Windows, dmg over zip on macOS.
  return ok.find(a => /setup/i.test(a.name)) || ok.find(a => a.name.toLowerCase().endsWith('.dmg')) || ok[0];
}
export const shouldOfferUpdate = (latest: string, current: string, skipped: string) =>
  compareVersions(latest, current) > 0 && compareVersions(latest, skipped || '0.0.0') > 0;

// ---------- MCP tool surface (11 tools) ----------
export const MCP_TOOL_NAMES = [
  'h3_upload_media', 'h3_submit_image', 'h3_submit_generate', 'h3_submit_swap',
  'h3_submit_upscale', 'h3_last_frame', 'h3_queue', 'h3_history', 'h3_cancel',
  'h3_capabilities', 'h3_status',
] as const;
export const isOpaqueMediaId = (id: string) => /^media-[a-f0-9]{16,}$/.test(id);

// ---------- Storyboard split / concat planning ----------
export interface SplitSegment { startSec: number; endSec: number; name: string; }
export function storyboardSplitPlan(durations: number[], prefix = 'shot'): SplitSegment[] {
  let at = 0;
  return durations.filter(d => d > 0).map((d, i) => {
    const seg = { startSec: Math.round(at * 100) / 100, endSec: Math.round((at + d) * 100) / 100, name: `${prefix}-${String(i + 1).padStart(2, '0')}.mp4` };
    at += d;
    return seg;
  });
}
export function concatListText(paths: string[]): string {
  // ffmpeg concat demuxer list; single quotes escaped per its syntax.
  return paths.map(p => `file '${p.replace(/'/g, "'\\''")}'`).join('\n') + '\n';
}

// ---------- Newbie setup wizard ----------
export interface WizardState { gpuOk: boolean; engineOk: boolean; modelsOk: boolean; comfyLinked: boolean; doctorOk: boolean; }
export function wizardProgress(s: WizardState): { done: number; total: number; nextStep: string } {
  const steps: [boolean, string][] = [
    [s.gpuOk, 'gpu'], [s.engineOk, 'engine'], [s.modelsOk, 'models'],
    [s.comfyLinked, 'comfyui'], [s.doctorOk, 'checklist'],
  ];
  const done = steps.filter(([ok]) => ok).length;
  const next = steps.find(([ok]) => !ok);
  return { done, total: steps.length, nextStep: next ? next[1] : 'done' };
}
export function recommendedComboId(gpuName: string): string {
  return /50\d0/.test(gpuName) ? 'combo-50series' : 'combo-swap-int4';
}
