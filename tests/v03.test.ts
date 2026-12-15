import { describe, it, expect } from 'vitest';
import { defaultParams, type Task } from '../src/lib/types';
import { MODEL_CATALOG, MODEL_COMBOS, comboModels, sourcePinned } from '../src/lib/catalog';
import { t, I18N_KEYS } from '../src/lib/i18n';
import { hostAllowed } from '../src/lib/security';
import {
  matchShortcut, historyFromTask, mergeHistory, deleteHistory, rerunTask, restoreTasks,
  probeMediaBytes, dedupeUploads, isAsciiPath, stagingName, collectParamPaths, applyStagedPaths,
  appendLog, formatLogs, validatePromptStructure, writePromptWithRetry, mentionPartial,
  filterMentions, insertMention, migratePromptLib, addPromptEntry, validateRefMod,
  normalizeRefMod, planChunks, pickSourceUrl, downloadQueuePlan, compareVersions,
  pickUpdateAsset, shouldOfferUpdate, MCP_TOOL_NAMES, isOpaqueMediaId,
  storyboardSplitPlan, concatListText, wizardProgress, recommendedComboId,
} from '../src/lib/v03';

const task = (patch: Partial<Task> = {}): Task => ({
  id: 't1', workspace: 'generate', title: 'x', status: 'done', progress: 100, log: [],
  createdAt: 1, output: '/out/a.mp4', error: '', params: defaultParams('generate'), ...patch,
});

describe('shortcuts', () => {
  it('maps submit/workspace/mode/theme/close', () => {
    expect(matchShortcut({ key: 'Enter', ctrlKey: true }, false)).toBe('submit');
    expect(matchShortcut({ key: 'Enter', ctrlKey: true, shiftKey: true }, true)).toBe('batch-submit');
    expect(matchShortcut({ key: '1', metaKey: true }, false)).toBe('ws-swap');
    expect(matchShortcut({ key: 'm', ctrlKey: true }, false)).toBe('toggle-mode');
    expect(matchShortcut({ key: 't', ctrlKey: true }, false)).toBe('toggle-theme');
    expect(matchShortcut({ key: 'Escape' }, true)).toBe('close');
    expect(matchShortcut({ key: 'm', ctrlKey: true }, true)).toBeNull(); // typing guard
    expect(matchShortcut({ key: 'a' }, false)).toBeNull();
  });
});

describe('history + queue recovery', () => {
  it('builds, merges deduped, batch deletes, reruns', () => {
    const h = historyFromTask(task(), 100)!;
    expect(h.status).toBe('done');
    expect(historyFromTask(task({ status: 'running' }))).toBeNull();
    const merged = mergeHistory([h], [h, historyFromTask(task({ id: 't2' }), 200)!]);
    expect(merged.length).toBe(2);
    expect(deleteHistory(merged, [merged[0].id]).length).toBe(1);
    const re = rerunTask(h, 999);
    expect(re.status).toBe('queued');
    expect(re.params.workspace).toBe('generate');
  });
  it('restart recovery marks running interrupted, keeps queued', () => {
    const out = restoreTasks([task({ status: 'running' }), task({ id: 't2', status: 'queued' })]);
    expect(out[0].status).toBe('failed');
    expect(out[0].error).toContain('中断');
    expect(out[1].status).toBe('queued');
  });
});

describe('media probing (own parsers)', () => {
  it('PNG dimensions', () => {
    const b = new Uint8Array(24); b[0] = 0x89; b[1] = 0x50;
    b.set([0, 0, 2, 0x80], 16); b.set([0, 0, 5, 0], 20); // 640x1280
    const r = probeMediaBytes(b)!;
    expect([r.kind, r.width, r.height]).toEqual(['png', 640, 1280]);
  });
  it('JPEG dimensions + EXIF orientation swaps display size', () => {
    // SOI, APP1 Exif (orientation 6), SOF0 100x200
    const exif = [0xff, 0xe1, 0, 34, ...[...'Exif'].map(c => c.charCodeAt(0)), 0, 0,
      0x49, 0x49, 42, 0, 8, 0, 0, 0, 1, 0, 0x12, 0x01, 3, 0, 1, 0, 0, 0, 6, 0, 0, 0, 0, 0, 0, 0];
    const sof = [0xff, 0xc0, 0, 17, 8, 0, 200, 0, 100, 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
    const r = probeMediaBytes(new Uint8Array([0xff, 0xd8, ...exif, ...sof]))!;
    expect(r.kind).toBe('jpeg');
    expect(r.orientation).toBe(6);
    expect([r.displayWidth, r.displayHeight]).toEqual([200, 100]);
  });
  it('WebP VP8X and GIF dimensions', () => {
    const w = new Uint8Array(30);
    w.set([...'RIFF'].map(c => c.charCodeAt(0)), 0);
    w.set([...'WEBP'].map(c => c.charCodeAt(0)), 8);
    w.set([...'VP8X'].map(c => c.charCodeAt(0)), 12);
    w[24] = 0xff; w[25] = 0x03; w[27] = 0xff; w[28] = 0x07; // 1024 x 2048
    expect([probeMediaBytes(w)!.width, probeMediaBytes(w)!.height]).toEqual([1024, 2048]);
    const g = new Uint8Array(10); g.set([...'GIF'].map(c => c.charCodeAt(0)), 0);
    g[6] = 0x40; g[8] = 0x80;
    expect([probeMediaBytes(g)!.width, probeMediaBytes(g)!.height]).toEqual([64, 128]);
  });
  it('MP4 tkhd dimensions', () => {
    const box = (type: string, payload: number[]) => {
      const size = 8 + payload.length;
      return [0, 0, (size >> 8) & 255, size & 255, ...[...type].map(c => c.charCodeAt(0)), ...payload];
    };
    const tkhdPayload = new Array(84).fill(0);
    // width/height 16.16 fixed at end: 704.0 x 1280.0
    tkhdPayload.splice(76, 8, 0x02, 0xc0, 0, 0, 0x05, 0x00, 0, 0);
    const bytes = new Uint8Array([
      ...box('ftyp', [...'isom'].map(c => c.charCodeAt(0))),
      ...box('moov', box('trak', box('tkhd', tkhdPayload))),
    ]);
    const r = probeMediaBytes(bytes)!;
    expect([r.kind, r.width, r.height]).toEqual(['mp4', 704, 1280]);
  });
  it('dedupe uploads by sha256', () => {
    const { kept, duplicates } = dedupeUploads([
      { path: 'a.png', sha256: 'aa' }, { path: 'b.png', sha256: 'aa' }, { path: 'c.png', sha256: 'bb' },
    ]);
    expect(kept.length).toBe(2);
    expect(duplicates[0].path).toBe('b.png');
  });
});

describe('non-ASCII staging', () => {
  it('detects and names staged files', () => {
    expect(isAsciiPath('C:/media/a.mp4')).toBe(true);
    expect(isAsciiPath('D:/素材/角色 图.png')).toBe(false);
    expect(stagingName('D:/素材/角色 图.PNG', 'abcdef0123456789')).toMatch(/^[A-Za-z0-9_-]+-abcdef0123\.png$/);
  });
  it('collects and rewrites param paths', () => {
    const p = { ...defaultParams('swap'), refVideo: 'D:/素材/a.mp4', refImages: ['D:/素材/b.png'] };
    expect(collectParamPaths(p)).toContain('D:/素材/a.mp4');
    const staged = applyStagedPaths(p, { 'D:/素材/a.mp4': 'C:/staging/a-x.mp4' });
    expect(staged.refVideo).toBe('C:/staging/a-x.mp4');
    expect(staged.refImages[0]).toBe('D:/素材/b.png');
  });
});

describe('log book', () => {
  it('appends with seq, caps, redacts secrets', () => {
    let list = appendLog([], { at: 0, level: 'info', source: 'app', text: 'key sk-abcdefgh1234' });
    list = appendLog(list, { at: 1, level: 'warn', source: 'mcp', text: 'Bearer abcdef123456' });
    expect(list.map(x => x.seq)).toEqual([1, 2]);
    expect(formatLogs(list)).not.toContain('sk-abcdefgh1234');
    expect(formatLogs(list)).toContain('***');
  });
});

describe('prompt tools', () => {
  it('structure validation + exactly one correction retry', async () => {
    expect(validatePromptStructure('好的，以下是提示词').ok).toBe(false);
    let calls = 0;
    const r = await writePromptWithRetry(async (fix) => {
      calls++;
      return fix ? '一位舞者在舞台中央旋转，镜头中景缓慢推近，暖色舞台光洒落' : '跳舞';
    });
    expect(calls).toBe(2);
    expect(r.retried).toBe(true);
    expect(r.structure.ok).toBe(true);
    let calls2 = 0;
    await writePromptWithRetry(async () => { calls2++; return '海边日落，镜头远景，柔和自然光'; });
    expect(calls2).toBe(1);
  });
  it('@ mention partial/filter/insert', () => {
    const text = '让 @图';
    const part = mentionPartial(text, text.length)!;
    expect(part.partial).toBe('图');
    expect(filterMentions(['@图1', '@图2', '@参考视频'], '图')).toEqual(['@图1', '@图2']);
    expect(insertMention(text, part.start, text.length, '@图1')).toBe('让 @图1 ');
    expect(mentionPartial('no mention', 5)).toBeNull();
  });
  it('prompt library migrate + add (saved/temp)', () => {
    const migrated = migratePromptLib(['旧词条']);
    expect(migrated[0].text).toBe('旧词条');
    const list = addPromptEntry(migrated, '新词条内容', true, 123);
    expect(list[0].temp).toBe(true);
    expect(addPromptEntry(list, '新词条内容', false, 124).length).toBe(list.length);
  });
});

describe('refmod management', () => {
  it('validates weights/duplicates and normalizes', () => {
    const items = [
      { id: '1', kind: 'image' as const, path: 'a.png', weight: 3 },
      { id: '2', kind: 'image' as const, path: 'a.png', weight: 1 },
    ];
    const check = validateRefMod(items);
    expect(check.ok).toBe(false);
    expect(check.errors.length).toBeGreaterThanOrEqual(2);
    const norm = normalizeRefMod([
      { id: '1', kind: 'image', path: 'a.png', weight: 1 },
      { id: '2', kind: 'video', path: 'b.mp4', weight: 3 },
    ]);
    expect(norm[0].weight + norm[1].weight).toBeCloseTo(1);
  });
});

describe('multi-source download planning', () => {
  it('chunk plan covers range exactly, respects concurrency cap', () => {
    const chunks = planChunks(100 * 1024 * 1024, 8);
    expect(chunks.length).toBe(8);
    expect(chunks[0].start).toBe(0);
    expect(chunks[chunks.length - 1].end).toBe(100 * 1024 * 1024 - 1);
    for (let i = 1; i < chunks.length; i++) expect(chunks[i].start).toBe(chunks[i - 1].end + 1);
    expect(planChunks(1024, 8).length).toBe(1);
    expect(planChunks(0, 8)).toEqual([]);
  });
  it('unpinned catalog entries never invent URLs (v0.3.2: pinned ones carry real pins)', () => {
    for (const m of MODEL_CATALOG) {
      expect(m.sources.map(s => s.kind)).toEqual(['hf', 'hf-mirror', 'modelscope']);
      if (!sourcePinned(m)) {
        expect(m.url).toBe(''); expect(m.sha256).toBe('');
        expect(pickSourceUrl(m, 'hf')).toBeNull();
      }
    }
    // ModelScope has no such repos (verified) — never ready via that source alone
    const plan = downloadQueuePlan(MODEL_CATALOG.slice(0, 3), 'modelscope');
    expect(plan.ready.length).toBe(3); // falls back to pinned hf source
  });
  it('pinned source selection prefers chosen mirror', () => {
    const m = { ...MODEL_CATALOG[0], sources: [
      { kind: 'hf' as const, url: 'https://huggingface.co/x', pinned: true },
      { kind: 'modelscope' as const, url: 'https://modelscope.cn/x', pinned: true },
    ] };
    expect(pickSourceUrl(m, 'modelscope')?.kind).toBe('modelscope');
    expect(pickSourceUrl(m, 'hf-mirror')?.kind).toBe('hf');
  });
  it('combos reference real catalog entries', () => {
    for (const c of MODEL_COMBOS) expect(comboModels(c).length).toBe(c.modelIds.length);
  });
});

describe('self-update', () => {
  it('version compare, skip, asset pick', () => {
    expect(compareVersions('v0.3.0', '0.2.1')).toBeGreaterThan(0);
    expect(compareVersions('0.3.0', '0.3.0')).toBe(0);
    expect(shouldOfferUpdate('v0.3.0', '0.2.1', '')).toBe(true);
    expect(shouldOfferUpdate('v0.3.0', '0.2.1', 'v0.3.0')).toBe(false);
    expect(shouldOfferUpdate('v0.4.0', '0.2.1', 'v0.3.0')).toBe(true);
    const assets = [
      { name: 'app-portable.exe', url: 'u1', size: 1, digest: '' },
      { name: 'app-Setup-0.3.0.exe', url: 'u2', size: 1, digest: '' },
      { name: 'app.dmg', url: 'u3', size: 1, digest: '' },
    ];
    expect(pickUpdateAsset(assets, 'win32')?.name).toContain('Setup');
    expect(pickUpdateAsset(assets, 'darwin')?.name).toBe('app.dmg');
  });
});

describe('mcp surface + storyboard + wizard', () => {
  it('has at least 10 tools incl. required ones', () => {
    expect(MCP_TOOL_NAMES.length).toBeGreaterThanOrEqual(10);
    for (const n of ['h3_upload_media', 'h3_submit_image', 'h3_submit_generate', 'h3_submit_swap',
      'h3_submit_upscale', 'h3_last_frame', 'h3_queue', 'h3_history', 'h3_cancel',
      'h3_capabilities', 'h3_status']) expect(MCP_TOOL_NAMES).toContain(n);
    expect(isOpaqueMediaId('media-0123456789abcdef')).toBe(true);
    expect(isOpaqueMediaId('/etc/passwd')).toBe(false);
  });
  it('split plan + concat list escaping', () => {
    expect(storyboardSplitPlan([5, 4.5])).toEqual([
      { startSec: 0, endSec: 5, name: 'shot-01.mp4' },
      { startSec: 5, endSec: 9.5, name: 'shot-02.mp4' },
    ]);
    expect(concatListText(["a'b.mp4", 'c.mp4'])).toContain("file 'a'\\''b.mp4'");
  });
  it('wizard progress + combo recommendation', () => {
    const p = wizardProgress({ gpuOk: true, engineOk: false, modelsOk: false, comfyLinked: false, doctorOk: false });
    expect(p).toEqual({ done: 1, total: 5, nextStep: 'engine' });
    expect(recommendedComboId('NVIDIA GeForce RTX 5070')).toBe('combo-50series');
    expect(recommendedComboId('NVIDIA GeForce RTX 4070')).toBe('combo-swap-int4');
  });
});

describe('i18n parity + download hosts', () => {
  it('three languages carry identical non-empty keys', () => {
    const zh = t('zh') as Record<string, string>;
    for (const lang of ['zh-tw', 'en'] as const) {
      const dict = t(lang) as Record<string, string>;
      expect(Object.keys(dict).sort()).toEqual([...I18N_KEYS].sort());
      for (const k of I18N_KEYS) expect(dict[k].length).toBeGreaterThan(0);
    }
    expect(I18N_KEYS.length).toBeGreaterThan(150);
    expect(zh.navHistory).toBeTruthy();
  });
  it('mirror host allowed, lookalikes rejected', () => {
    expect(hostAllowed('hf-mirror.com')).toBe(true);
    expect(hostAllowed('cdn-lfs.huggingface.co')).toBe(true);
    expect(hostAllowed('huggingface.co.evil.com')).toBe(false);
    expect(hostAllowed('evil-hf-mirror.com')).toBe(false);
  });
});
