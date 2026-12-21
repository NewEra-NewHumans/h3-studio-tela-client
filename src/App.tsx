import { useEffect, useMemo, useRef, useState } from 'react';
import type { EngineInfo, GenParams, GpuInfo, HistoryEntry, LogEntry, ModelState, Project, PromptEntry, Recipe, Task, Workspace, Mode } from './lib/types';
import { defaultParams } from './lib/types';
import { MODEL_CATALOG, MODEL_COMBOS, comboModels, comboBytes, isComboRecommended, pinnedCount, sourcePinned, requiredFor, totalSizeGb, totalBytes, modelsForWorkspace } from './lib/catalog';
import { validateParams, hasError, estimateVramGb, align32 } from './lib/validate';
import { buildEngineArgs, resolveSeed, parseProgress, previewCommand } from './lib/command';
import { transition, moveTask, nextQueued, runningTask } from './lib/queue';
import { recommendedPrecision, matchGpu, gpuSignature } from './lib/gpu';
import { t, normalizeLang, type Lang } from './lib/i18n';
import { BUILTIN_RECIPES, makeRecipe, serializeRecipe, parseRecipeImport, recipeFromComfyWorkflow,
  newShot, storyboardTotalSec, chainStoryboard, checkPrompt, promptTemplate, mentionSuggestions,
  dedupeGallery, paginate, parseWindowSegments } from './lib/features';
import { redact, argsSafe } from './lib/security';
import { matchShortcut, SHORTCUT_HELP, historyFromTask, mergeHistory, deleteHistory, rerunTask,
  restoreTasks, dedupeUploads, isAsciiPath, collectParamPaths, applyStagedPaths, appendLog,
  formatLogs, validatePromptStructure, writePromptWithRetry, mentionPartial, filterMentions,
  insertMention, migratePromptLib, addPromptEntry, validateRefMod, normalizeRefMod,
  pickSourceUrl, downloadQueuePlan, pickUpdateAsset, shouldOfferUpdate, compareVersions,
  storyboardSplitPlan, wizardProgress, recommendedComboId } from './lib/v03';

declare global { interface Window { h3?: any } }
const api = () => window.h3;
const ls = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem('h3-' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k: string, v: unknown) { try { localStorage.setItem('h3-' + k, JSON.stringify(v)); } catch { /* ignore */ } },
};
type Page = Workspace | 'models' | 'gallery' | 'engine' | 'settings' | 'system' | 'history' | 'logs' | 'wizard';
const WS_LIST: Workspace[] = ['swap', 'generate', 'image', 'upscale'];
const mergeParams = (ws: Workspace, saved: any): GenParams => ({ ...defaultParams(ws), ...(saved || {}), workspace: ws });

export default function App() {
  const [lang, setLang] = useState<Lang>(() => normalizeLang(ls.get('lang', 'zh')));
  const L = t(lang);
  const [theme, setTheme] = useState<'dark' | 'light'>(() => ls.get('theme', 'dark'));
  const [page, setPage] = useState<Page>('generate');
  const [mode, setMode] = useState<Mode>(() => ls.get('mode', 'beginner'));
  const [drawer, setDrawer] = useState<'params' | 'check' | 'assets'>('params');
  const [params, setParams] = useState<Record<Workspace, GenParams>>(() => ({
    swap: mergeParams('swap', ls.get('p-swap', {})),
    generate: mergeParams('generate', ls.get('p-generate', {})),
    image: mergeParams('image', ls.get('p-image', {})),
    upscale: mergeParams('upscale', ls.get('p-upscale', {})),
  }));
  const [projects, setProjects] = useState<Project[]>(() => ls.get('projects', []));
  const [recipes, setRecipes] = useState<Recipe[]>(() => ls.get('recipes', []));
  const [gpus, setGpus] = useState<GpuInfo[]>([]);
  const [engine, setEngine] = useState<EngineInfo>({ found: false, path: '', version: '' });
  const [enginePath, setEnginePath] = useState(() => ls.get('enginePath', ''));
  const [modelDir, setModelDir] = useState(() => ls.get('modelDir', ''));
  const [outputDir, setOutputDir] = useState(() => ls.get('outputDir', ''));
  const [comfyDir, setComfyDir] = useState(() => ls.get('comfyDir', ''));
  const [extraDirs, setExtraDirs] = useState<string[]>(() => ls.get('extraDirs', []));
  const [models, setModels] = useState<ModelState[]>(MODEL_CATALOG.map(m => ({ ...m, installed: false, localPath: '', partialBytes: 0 })));
  const [modelFilter, setModelFilter] = useState<'all' | 'required' | Workspace>('all');
  const [checkedModels, setCheckedModels] = useState<string[]>([]);
  const [disk, setDisk] = useState<{ freeGb: number; totalGb: number }>({ freeGb: -1, totalGb: -1 });
  const [dlProgress, setDlProgress] = useState<Record<string, { received: number; total: number }>>({});
  const [tasks, setTasks] = useState<Task[]>(() => restoreTasks(ls.get('tasks', [])));
  const [queuePaused, setQueuePaused] = useState(false);
  const [gallery, setGallery] = useState<any[]>([]);
  const [galleryPageIdx, setGalleryPageIdx] = useState(0);
  const [galleryChecked, setGalleryChecked] = useState<string[]>([]);
  const [stage, setStage] = useState<any>(null);
  const [notice, setNotice] = useState('');
  const [doctor, setDoctor] = useState<any>(null);
  const [monitor, setMonitor] = useState(false);
  const [aiEnabled, setAiEnabled] = useState(() => ls.get('aiEnabled', false));
  const [aiEndpoint, setAiEndpoint] = useState(() => ls.get('aiEndpoint', 'https://api.openai.com/v1'));
  const [aiKey, setAiKey] = useState('');
  const [aiModel, setAiModel] = useState(() => ls.get('aiModel', 'gpt-4o-mini'));
  const [promptLib, setPromptLib] = useState<PromptEntry[]>(() => migratePromptLib(ls.get('promptLib', [])));
  const [history, setHistory] = useState<HistoryEntry[]>(() => ls.get('history', []));
  const [historyChecked, setHistoryChecked] = useState<string[]>([]);
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [logAutoScroll, setLogAutoScroll] = useState(true);
  const [showShortcuts, setShowShortcuts] = useState(false);
  const [promptExpand, setPromptExpand] = useState(false);
  const [mentionBox, setMentionBox] = useState<{ start: number; caret: number; items: string[] } | null>(null);
  const [promptSearch, setPromptSearch] = useState('');
  const [dlSource, setDlSource] = useState<string>(() => ls.get('dlSource', 'hf'));
  const [dlConcurrency, setDlConcurrency] = useState<number>(() => ls.get('dlConcurrency', 8));
  const [dlQueue, setDlQueue] = useState<string[]>([]);
  const [mcpLan, setMcpLan] = useState(false);
  const [skippedVersion, setSkippedVersion] = useState<string>(() => ls.get('skippedVersion', ''));
  const [updateProgress, setUpdateProgress] = useState<{ received: number; total: number } | null>(null);
  const [aiModelList, setAiModelList] = useState<string[]>([]);
  const [mediaInfo, setMediaInfo] = useState<Record<string, any>>({});
  const [wizardCombo, setWizardCombo] = useState('');
  const [sysInfo, setSysInfo] = useState<any>(null);
  const [engineDl, setEngineDl] = useState<{ busy: boolean; received: number; total: number; phase?: string }>({ busy: false, received: 0, total: 0 });
  const logBoxRef = useRef<HTMLDivElement>(null);
  const [mcp, setMcp] = useState<{ url: string; token: string } | null>(null);
  const [updateInfo, setUpdateInfo] = useState<any>(null);
  const [showCmd, setShowCmd] = useState(false);
  const [wipe, setWipe] = useState(50);
  const startedRef = useRef<Record<string, number>>({});

  const ws: Workspace = (WS_LIST.includes(page as Workspace) ? page : 'generate') as Workspace;
  const p = params[ws];
  const setP = (patch: Partial<GenParams>) => {
    const next = { ...p, ...patch };
    setParams(prev => ({ ...prev, [ws]: next }));
    ls.set('p-' + ws, next);
  };
  const modelReady = requiredFor(ws).every(m => models.find(x => x.id === m.id)?.installed);
  const gpu = gpus[p.deviceIndex] || gpus[0];
  const issues = useMemo(() => validateParams(p, { engineFound: engine.found, modelReady, gpu }), [p, engine.found, modelReady, gpu]);
  const promptCheck = useMemo(() => checkPrompt(p), [p]);

  const refreshModels = async () => {
    if (!api()) return;
    setModels(await api().scanModels(MODEL_CATALOG, modelDir, comfyDir, extraDirs));
    setDisk(await api().diskSpace(modelDir || undefined));
  };
  const refreshGallery = async () => { if (api()) setGallery(await api().galleryList(outputDir || undefined)); };

  useEffect(() => {
    (async () => {
      if (!api()) { setNotice(L.browserPreview); return; }
      const info = await api().systemInfo();
      setSysInfo(info);
      setGpus(info.gpus);
      applyGpuDefaults(info.gpus?.[0], false);
      if (!modelDir) setModelDir(info.modelDir);
      if (!outputDir) setOutputDir(info.outputDir);
      setEngine(await api().detectEngine(enginePath));
      if (await api().secretHas('ai-key')) setAiKey('__saved__');
      setLogs(await api().logsList(0));
      api().logsAppend('info', 'ui', '界面已启动，队列状态已从持久化恢复');
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => { refreshModels(); }, [modelDir, comfyDir, extraDirs]);
  useEffect(() => { if (page === 'gallery') refreshGallery(); }, [page, outputDir]);
  useEffect(() => { ls.set('lang', lang); }, [lang]);
  useEffect(() => { ls.set('mode', mode); }, [mode]);
  useEffect(() => { ls.set('theme', theme); document.documentElement.dataset.theme = theme; }, [theme]);
  useEffect(() => { ls.set('tasks', tasks.slice(0, 50).map(x => ({ ...x, log: x.log.slice(-80) }))); }, [tasks]);
  useEffect(() => { ls.set('projects', projects); }, [projects]);
  useEffect(() => { ls.set('recipes', recipes); }, [recipes]);
  useEffect(() => { ls.set('history', history); }, [history]);
  useEffect(() => { ls.set('promptLib', promptLib); }, [promptLib]);
  useEffect(() => { ls.set('dlSource', dlSource); ls.set('dlConcurrency', dlConcurrency); }, [dlSource, dlConcurrency]);
  // 历史归档：终态任务自动进历史（与任务带分离持久化）
  useEffect(() => {
    const entries = tasks.map(x => x.finishedAt ? historyFromTask(x) : null).filter(Boolean) as HistoryEntry[];
    if (entries.length) setHistory(prev => mergeHistory(prev, entries));
  }, [tasks]);
  // MCP 状态同步（队列/历史/能力摘要，不含路径与密钥）
  useEffect(() => {
    api()?.mcpStateSync({
      queue: tasks.map(x => ({ id: x.id, workspace: x.workspace, title: x.title, status: x.status, progress: x.progress })),
      history: history.map(h => ({ id: h.id, workspace: h.workspace, title: h.title, status: h.status, finishedAt: h.finishedAt })),
      capabilities: { engineFound: engine.found, engineVersion: engine.version, gpus: gpus.map(g => g.name) },
    });
  }, [tasks, history, engine, gpus]);
  useEffect(() => {
    if (logAutoScroll && logBoxRef.current) logBoxRef.current.scrollTop = logBoxRef.current.scrollHeight;
  }, [logs, logAutoScroll, page]);
  useEffect(() => {
    if (!monitor || !api()) return;
    const timer = setInterval(async () => { const r = await api().gpuMonitor(); setGpus(r.gpus); }, 2000);
    return () => clearInterval(timer);
  }, [monitor]);
  useEffect(() => {
    if (!api()) return;
    return api().onEvent((ev: any) => {
      if (ev.type === 'model-progress') setDlProgress(prev => ({ ...prev, [ev.id]: { received: ev.received, total: ev.total } }));
      if (ev.type === 'task-log') setTasks(prev => prev.map(x => x.id === ev.id
        ? { ...x, log: [...x.log.slice(-300), redact(ev.line)], progress: parseProgress(ev.line) ?? x.progress } : x));
      if (ev.type === 'log') setLogs(prev => appendLog(prev, ev.entry));
      if (ev.type === 'update-progress') setUpdateProgress({ received: ev.received, total: ev.total });
      if (ev.type === 'engine-progress') setEngineDl(prev => ({ ...prev, busy: true, received: ev.received, total: ev.total, phase: ev.phase }));
      if (ev.type === 'mcp-cancel') {
        api()?.cancelTask(ev.taskId);
        setTasks(prev => prev.map(x => x.id === ev.taskId && (x.status === 'running' || x.status === 'queued')
          ? { ...x, status: 'cancelled' as const, finishedAt: Date.now() } : x));
      }
      if (ev.type === 'mcp-task') {
        setNotice(`MCP 收到外部任务：${ev.workspace} · ${String(ev.prompt).slice(0, 40)}（已填入对应工作区，请确认后提交）`);
        setParams(prev => {
          const cur = { ...prev[ev.workspace as Workspace], prompt: ev.prompt || prev[ev.workspace as Workspace].prompt };
          if (ev.mediaPath) {
            if (ev.workspace === 'upscale') cur.inputMedia = ev.mediaPath;
            else if (ev.workspace === 'swap') cur.refImages = [ev.mediaPath, ...cur.refImages.slice(1)];
            else cur.refImages = [ev.mediaPath, ...cur.refImages].slice(0, 9);
          }
          return { ...prev, [ev.workspace]: cur };
        });
        setPage(ev.workspace);
      }
    });
  }, []);

  // 串行队列
  useEffect(() => {
    if (queuePaused || runningTask(tasks)) return;
    const next = nextQueued(tasks);
    if (!next || !api()) return;
    (async () => {
      setTasks(prev => transition(prev, next.id, 'running', { progress: 0 }));
      startedRef.current[next.id] = Date.now();
      const seed = resolveSeed(next.params.seed);
      const ext = next.workspace === 'image' ? 'png' : 'mp4';
      const outputPath = `${outputDir || '.'}/${next.workspace}-${next.id}.${ext}`;
      // 非 ASCII 路径安全中转：提交前复制到 ASCII 临时目录，引擎只接触中转路径
      let runParams = next.params;
      const nonAscii = collectParamPaths(next.params).filter(x => !isAsciiPath(x));
      if (nonAscii.length) {
        const staged = await api().stageMedia(nonAscii);
        if (staged?.map && Object.keys(staged.map).length) {
          runParams = applyStagedPaths(next.params, staged.map);
          setNotice(L.stagedNote);
        }
      }
      const args = buildEngineArgs(runParams, { modelDir, outputPath, seed });
      if (!argsSafe(args)) {
        setTasks(prev => transition(prev, next.id, 'failed', { error: '参数安全校验未通过', finishedAt: Date.now() }));
        return;
      }
      const r = await api().runTask({ id: next.id, args, enginePath, outputPath, outputDir });
      const elapsed = Math.round((Date.now() - (startedRef.current[next.id] || Date.now())) / 1000);
      setTasks(prev => transition(prev, next.id, r.ok ? 'done' : 'failed',
        { progress: r.ok ? 100 : 0, output: r.output || '', error: r.error || '', seedUsed: seed, elapsedSec: elapsed, finishedAt: Date.now() }));
      refreshGallery();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tasks, queuePaused]);

  const submit = (batch = 1) => {
    if (hasError(issues)) { setNotice(L.checkFailed); setDrawer('check'); return; }
    const made: Task[] = Array.from({ length: batch }, (_, i) => ({
      id: Date.now().toString(36) + i, workspace: ws, status: 'queued', progress: 0, log: [],
      createdAt: Date.now(), output: '', error: '', params: { ...p, seed: batch > 1 ? -1 : p.seed },
      title: `${L[ws]} · ${p.prompt.slice(0, 24) || p.inputMedia.split(/[\\/]/).pop() || ''}${batch > 1 ? ` #${i + 1}` : ''}`,
    }));
    setTasks(prev => [...made, ...prev]);
    setNotice(`${L.queuedNotice} ×${batch}`);
  };
  const probePicked = async (path: string) => {
    if (!api()) return;
    const [probe, hash] = await Promise.all([api().mediaProbe(path), api().mediaHash(path)]);
    if (probe?.ok) {
      setMediaInfo(prev => ({ ...prev, [path]: { ...probe.probe, sizeBytes: probe.sizeBytes, sha256: hash } }));
      const pr = probe.probe;
      if (pr.displayWidth) setNotice(`${L.mediaInfo}：${pr.kind} ${pr.displayWidth}×${pr.displayHeight}`
        + (pr.orientation > 1 ? ` · ${L.orientation} ${pr.orientation}（已按 EXIF 方向显示尺寸）` : '')
        + ` · ${(probe.sizeBytes / 1048576).toFixed(1)} MB`);
    }
  };
  const pick = async (kind: string, apply: (path: string) => void) => {
    if (!api()) { setNotice(L.desktopOnly); return; }
    const path = await api().pickFile(kind);
    if (path) { apply(path); probePicked(path); }
  };
  // 上传去重：与已有素材 SHA-256 相同则跳过
  const addRefImage = async (path: string) => {
    const hash = api() ? await api().mediaHash(path) : '';
    const existing = await Promise.all(p.refImages.map(async x => ({ path: x, sha256: api() ? await api().mediaHash(x) : '' })));
    const { duplicates } = dedupeUploads([...existing, { path, sha256: hash }]);
    if (duplicates.some(d => d.path === path)) { setNotice(L.duplicateUpload); return; }
    setP({ refImages: [...p.refImages, path].slice(0, 9) });
    probePicked(path);
  };
  const aiWrite = async (kind: 'write' | 'polish' | 'vision') => {
    if (!aiEnabled || !aiKey) { setNotice(L.aiWriteHint); return; }
    if (!aiEndpoint.startsWith('https://')) { setNotice('AI 接口必须 https'); return; }
    setNotice(L.aiWriting);
    try {
      const sys = 'You write structured prompts for a local AI video model. Output only the prompt. Describe subject, action, camera, lighting and mood in order. Keep dialogue in its original language.';
      const user = kind === 'polish' ? `Polish this prompt, keep meaning: ${p.prompt}`
        : kind === 'vision' ? `Task: ${ws}. Reference media: ${p.refVideo || p.refImages.join(', ') || '(none)'}. Idea: ${p.prompt || '(describe a fitting scene)'}`
        : `Task: ${ws}. Idea: ${p.prompt || '(empty)'}`;
      const result = await writePromptWithRetry(async (fix) => {
        const r = await api().aiWrite(aiEndpoint, aiModel, sys, fix ? `${user}\n${fix}` : user);
        if (!r.ok) throw new Error(r.error || '接口错误');
        return r.text;
      });
      setP({ prompt: result.text });
      setNotice(result.retried ? `${L.aiWriteDone}（${L.aiWriteRetried}）` : L.aiWriteDone);
      api()?.logsAppend('info', 'llm', `AI 写词完成${result.retried ? '（纠错重试一次）' : ''}，结构${result.structure.ok ? '完整' : '仍缺：' + result.structure.missing.join('、')}`);
    } catch (e: any) { setNotice('AI 写词失败：' + redact(e.message || String(e))); }
  };

  // 全局快捷键
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      const inEditable = !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
      const action = matchShortcut(e, inEditable);
      if (!action) return;
      e.preventDefault();
      if (action === 'submit') submit(1);
      else if (action === 'batch-submit') submit(4);
      else if (action.startsWith('ws-')) setPage(action.slice(3) as Workspace);
      else if (action === 'page-models') setPage('models');
      else if (action === 'page-gallery') setPage('gallery');
      else if (action === 'page-history') setPage('history');
      else if (action === 'page-logs') setPage('logs');
      else if (action === 'toggle-mode') setMode(mode === 'beginner' ? 'pro' : 'beginner');
      else if (action === 'toggle-theme') setTheme(theme === 'dark' ? 'light' : 'dark');
      else if (action === 'toggle-lang') setLang(lang === 'zh' ? 'en' : lang === 'en' ? 'fil' : lang === 'fil' ? 'zh-tw' : 'zh');
      else if (action === 'help') setShowShortcuts(v => !v);
      else if (action === 'save-project') saveProject();
      else if (action === 'close') { setShowShortcuts(false); setPromptExpand(false); setMentionBox(null); setNotice(''); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const FilePick = ({ label, value, kind, onPick }: any) => (
    <div className="field"><label>{label}</label><div className="filepick">
      <span className="path">{value || '—'}</span>
      <button onClick={() => pick(kind, onPick)}>{L.pick}</button>
      {value && <button onClick={() => onPick('')}>{L.clearBtn}</button>}
    </div></div>
  );
  const Num = ({ label, k, step = 1 }: any) => (
    <div className="field"><label>{label}</label><input type="number" step={step} value={(p as any)[k]}
      onChange={e => setP({ [k]: Number(e.target.value) } as any)} /></div>
  );
  const Check = ({ label, k }: any) => (
    <label className="checkline"><input type="checkbox" checked={!!(p as any)[k]}
      onChange={e => setP({ [k]: e.target.checked } as any)} /> {label}</label>
  );

  // 中央画布：舞台预览（素材/对比模式）
  const stageMedia = stage?.path || p.refVideo || p.inputMedia || p.firstFrame || p.refImages[0] || '';
  const isVideoPath = /\.(mp4|mov|webm)$/i.test(stageMedia);
  const canvas = (
    <section className="canvas">
      <div className="canvas-head">
        <strong>{WS_LIST.includes(page as Workspace) ? L[ws] : page}</strong>
        <span className={`pill ${engine.found ? 'ok' : 'bad'}`}>{engine.found ? `${L.engineWord} ${engine.version}` : L.engineMissing}</span>
        <span className="pill">{mode === 'beginner' ? L.beginner : L.pro}</span>
        <span className="spacer" />
        <select value={p.compareMode} onChange={e => setP({ compareMode: e.target.value as any })} title={L.compareMode}>
          <option value="none">{L.compareNone}</option><option value="side-by-side">{L.compareSide}</option>
          <option value="onion">{L.compareOnion}</option><option value="wipe">{L.compareWipe}</option>
        </select>
      </div>
      <div className={`stage compare-${p.compareMode}`}>
        {stageMedia ? <>
          {isVideoPath
            ? <video src={`file://${stageMedia}`} controls />
            : <img src={`file://${stageMedia}`} alt={L.stagePreview} />}
          {p.compareMode !== 'none' && p.refImages[0] && p.refImages[0] !== stageMedia &&
            <img className="compare-layer" src={`file://${p.refImages[0]}`} alt={L.compareLayerAlt}
              style={p.compareMode === 'wipe' ? { clipPath: `inset(0 ${100 - wipe}% 0 0)` } : undefined} />}
          {p.compareMode === 'wipe' &&
            <input className="wipe-range" type="range" min={0} max={100} value={wipe} onChange={e => setWipe(Number(e.target.value))} />}
        </> : <div className="stage-empty">
          <div className="orb" />
          <p>{L.stageEmpty}</p>
          <p className="muted">{L.stageLocal}</p>
        </div>}
      </div>
      <div className="canvas-foot">
        <span className="muted">{p.width}×{p.height} · {p.durationSec}s · {L.estVram} {estimateVramGb(p)} GB
          {gpu ? ` / ${gpu.name} ${(gpu.vramTotalMb / 1024).toFixed(0)}GB` : ` · ${L.noNvidia}`}</span>
        <span className="spacer" />
        <button onClick={() => setShowCmd(!showCmd)}>{L.commandPreview}</button>
        <button onClick={() => submit(4)} disabled={!engine.found}>{L.batchQueue}</button>
        <button className="primary big" disabled={!engine.found || hasError(issues)} onClick={() => submit(1)}>
          {engine.found ? L.submit : `${L.submit}（${L.engineMissing}）`}</button>
      </div>
      {showCmd && <div className="log">{previewCommand(engine.path, buildEngineArgs(p, { modelDir, outputPath: `${outputDir || '.'}/${ws}-preview.${ws === 'image' ? 'png' : 'mp4'}`, seed: p.seed }))}</div>}
    </section>
  );

  const workspaceForm = (
    <div className="formcol">
      {ws === 'swap' && <div className="panel">
        <h3>{L.swapMode}</h3>
        <div className="seg">
          {([['classic', L.swapClassic], ['remake6', L.swapRemake], ['edit', L.swapEdit], ['inpaint', L.swapInpaint], ['dub', L.swapDub], ['continue', L.swapContinue]] as const)
            .map(([k, label]) => <button key={k} className={p.swapMode === k ? 'active' : ''}
              onClick={() => setP({ swapMode: k })}>{label}</button>)}
        </div>
        <FilePick label={L.refVideo} value={p.refVideo} kind="video" onPick={(v: string) => setP({ refVideo: v })} />
        <FilePick label={L.charImage} value={p.refImages[0] || ''} kind="image"
          onPick={(v: string) => setP({ refImages: v ? [v, ...p.refImages.slice(1)] : p.refImages.slice(1) })} />
        {p.swapMode === 'inpaint' && <>
          <FilePick label={L.maskImage} value={p.maskImage} kind="image" onPick={(v: string) => setP({ maskImage: v })} />
          <Num label={L.inpaintStrength} k="inpaintStrength" step={0.1} />
        </>}
        {p.swapMode === 'dub' && <FilePick label={L.dubAudio} value={p.dubAudio} kind="audio" onPick={(v: string) => setP({ dubAudio: v })} />}
        {p.swapMode === 'continue' && <Num label={L.continueFrames} k="continueFrames" step={17} />}
        <Check label={L.trial} k="trial5s" />
        <Check label={L.colorTransfer} k="colorTransfer" />
        <Check label={L.detectCuts} k="detectCuts" />
        <div className="row">
          <button onClick={() => aiWrite('vision')}>{L.aiVisionWrite}</button>
          <button onClick={() => setNotice('AI 识别目标/角色：待接入视觉模型接口（可在设置填 key 后用 AI 写词替代）')}>{L.aiRecognize}</button>
        </div>
      </div>}
      {ws === 'generate' && <div className="panel">
        <h3>{L.genAssets}</h3>
        <FilePick label={L.firstFrame} value={p.firstFrame} kind="image" onPick={(v: string) => setP({ firstFrame: v })} />
        <FilePick label={L.lastFrame} value={p.lastFrame} kind="image" onPick={(v: string) => setP({ lastFrame: v })} />
        <FilePick label={L.refAudio} value={p.refAudio} kind="audio" onPick={(v: string) => setP({ refAudio: v })} />
        <label>{L.windowSegments}</label>
        <textarea rows={2} value={p.windowSegments} onChange={e => setP({ windowSegments: e.target.value })}
          placeholder={L.windowSegmentsPlaceholder} />
        <p className="muted">{parseWindowSegments(p.windowSegments).length} {L.segmentsWord} · {L.overlapWord} {p.windowOverlapSec}s</p>
      </div>}
      {(ws === 'generate' || ws === 'image') && <div className="panel">
        <h3>{L.refImages}（{p.refImages.length}/9，{L.dragSortHint}）</h3>
        {p.refImages.map((img, i) => <div className="filepick" key={i} draggable
          onDragStart={e => e.dataTransfer.setData('text/plain', String(i))}
          onDragOver={e => e.preventDefault()}
          onDrop={e => {
            const from = Number(e.dataTransfer.getData('text/plain'));
            const arr = [...p.refImages]; const [moved] = arr.splice(from, 1); arr.splice(i, 0, moved);
            setP({ refImages: arr });
          }}>
          <span className="path">⠿ {img}{mediaInfo[img]?.displayWidth ? ` · ${mediaInfo[img].displayWidth}×${mediaInfo[img].displayHeight}` : ''}</span>
          <button onClick={() => setP({ refImages: p.refImages.filter((_, j) => j !== i) })}>{L.delete}</button></div>)}
        <button onClick={() => pick('image', v => addRefImage(v))}>{L.addImage}</button>
        <h3 style={{ marginTop: 14 }}>{L.refModTitle} · {L.refModTotal} {validateRefMod(p.refMod).totalWeight}</h3>
        {p.refMod.map((r, i) => <div className="row" key={r.id}>
          <select value={r.kind} style={{ width: 90, flex: '0 0 auto' }} onChange={e => {
            const arr = [...p.refMod]; arr[i] = { ...r, kind: e.target.value as any }; setP({ refMod: arr });
          }}><option value="image">{L.kindImage}</option><option value="video">{L.kindVideo}</option><option value="audio">{L.kindAudio}</option></select>
          <span className="path">{r.path.split(/[\\/]/).pop() || '—'}</span>
          <input type="number" step={0.1} min={0} max={2} value={r.weight} title={L.weightHint} onChange={e => {
            const arr = [...p.refMod]; arr[i] = { ...r, weight: Number(e.target.value) }; setP({ refMod: arr });
          }} />
          <button onClick={() => pick(r.kind === 'image' ? 'image' : r.kind, v => {
            const arr = [...p.refMod]; arr[i] = { ...r, path: v }; setP({ refMod: arr });
          })}>{L.changeFile}</button>
          <button onClick={() => setP({ refMod: p.refMod.filter((_, j) => j !== i) })}>{L.delete}</button>
        </div>)}
        {validateRefMod(p.refMod).errors.map((e, i) => <p key={i} className="issue-error">{e}</p>)}
        {p.refMod.length > 0 && <div className="row">
          <button onClick={() => setP({ refMod: normalizeRefMod(p.refMod) })}>{L.refModNormalize}</button>
          <button onClick={() => setP({ refMod: [] })}>{L.refModClear}</button>
        </div>}
        <div className="row">
          <button onClick={() => pick('image', v => setP({ refMod: [...p.refMod, { id: Date.now().toString(36), kind: 'image', path: v, weight: 1 }] }))}>{L.addRefImage}</button>
          <button onClick={() => pick('video', v => setP({ refMod: [...p.refMod, { id: Date.now().toString(36), kind: 'video', path: v, weight: 1 }] }))}>{L.addRefVideo}</button>
          <button onClick={() => pick('audio', v => setP({ refMod: [...p.refMod, { id: Date.now().toString(36), kind: 'audio', path: v, weight: 1 }] }))}>{L.addRefAudio}</button>
        </div>
      </div>}
      {ws === 'generate' && <div className="panel">
        <h3>{L.storyboardShots}（{p.storyboard.length} 镜 · 共 {storyboardTotalSec(p.storyboard)}s）</h3>
        {p.storyboard.map((s, i) => <div className="shot" key={s.id}>
          <strong>{L.shotWord} {i + 1}</strong>
          <textarea rows={2} value={s.prompt} placeholder={L.shotPromptPlaceholder}
            onChange={e => { const a = [...p.storyboard]; a[i] = { ...s, prompt: e.target.value }; setP({ storyboard: a }); }} />
          <div className="row">
            <input type="number" step={0.5} value={s.durationSec} title={L.durationSecTitle}
              onChange={e => { const a = [...p.storyboard]; a[i] = { ...s, durationSec: Number(e.target.value) }; setP({ storyboard: a }); }} />
            <button onClick={() => pick('image', v => { const a = [...p.storyboard]; a[i] = { ...s, refImage: v }; setP({ storyboard: a }); } )}>{L.refImageShort}</button>
            <button onClick={() => pick('image', v => { const a = [...p.storyboard]; a[i] = { ...s, firstFrame: v }; setP({ storyboard: a }); } )}>{L.firstFrameShort}</button>
            <button onClick={() => pick('image', v => { const a = [...p.storyboard]; a[i] = { ...s, lastFrame: v }; setP({ storyboard: a }); } )}>{L.lastFrameShort}</button>
            <button onClick={() => setNotice(`单镜重抽：镜 ${i + 1} 已标记，提交时只重跑该镜（引擎联调后生效）`)}>{L.redrawShot}</button>
            <button onClick={() => setP({ storyboard: p.storyboard.filter((_, j) => j !== i) })}>{L.delete}</button>
          </div>
          <span className="muted">{[s.refImage, s.firstFrame, s.lastFrame].filter(Boolean).map(x => x.split(/[\\/]/).pop()).join(' · ')}</span>
        </div>)}
        <div className="row">
          <button onClick={() => setP({ storyboard: [...p.storyboard, newShot(p.storyboard.length)] })}>{L.addShot}</button>
          <button onClick={() => setP({ storyboard: chainStoryboard(p.storyboard) })}>{L.chainShots}</button>
          <button onClick={async () => {
            const res = await api()?.saveTextFile('storyboard.json', JSON.stringify({
              format: 'h3-storyboard', version: 1, totalSec: storyboardTotalSec(p.storyboard),
              shots: p.storyboard, splitPlan: storyboardSplitPlan(p.storyboard.map(x => x.durationSec)),
            }, null, 2));
            setNotice(res?.ok ? `故事板已导出 ${res.path}` : res?.error || L.exportFailed);
          }}>{L.exportStoryboard}</button>
          <button onClick={() => { setPage('gallery'); setNotice(L.needStoryboard); }}>{L.goGallerySplit}</button>
        </div>
      </div>}
      {ws === 'upscale' && <div className="panel">
        <h3>{L.upscaleSettings}</h3>
        <FilePick label={L.inputMedia} value={p.inputMedia} kind="video" onPick={(v: string) => setP({ inputMedia: v })} />
        <div className="row">
          <div className="field"><label>{L.upscaleModel}</label><select value={p.upscaleModel}
            onChange={e => setP({ upscaleModel: e.target.value as any })}>
            <option value="relayvsr">RelayVSR</option><option value="seedvr2-3b">SeedVR2 3B</option>
            <option value="seedvr2-7b">SeedVR2 7B</option></select></div>
          <div className="field"><label>{L.upscaleFactor}</label><select value={p.upscaleFactor}
            onChange={e => setP({ upscaleFactor: Number(e.target.value) })}>
            <option value={2}>2×</option><option value={4}>4×</option></select></div>
        </div>
        <Check label={L.selfLiftLabel} k="selfLift" />
      </div>}
      {ws !== 'upscale' && <div className="panel">
        <h3>{L.prompt}</h3>
        <textarea rows={5} value={p.prompt} onChange={e => {
            setP({ prompt: e.target.value });
            const caret = e.target.selectionStart ?? e.target.value.length;
            const part = mentionPartial(e.target.value, caret);
            const items = part ? filterMentions(mentionSuggestions(p), part.partial) : [];
            setMentionBox(part && items.length ? { start: part.start, caret, items } : null);
          }}
          placeholder={ws === 'swap' ? L.promptPlaceholderSwap : L.promptPlaceholderGen} />
        {mentionBox && <div className="row">{mentionBox.items.map(m =>
          <button key={m} className="chip" onClick={() => {
            setP({ prompt: insertMention(p.prompt, mentionBox.start, mentionBox.caret, m) });
            setMentionBox(null);
          }}>{m}</button>)}</div>}
        <p className="muted">{L.mentionHint}</p>
        <div className="row" style={{ marginTop: 8 }}>
          <button onClick={() => aiWrite('write')}>{L.aiWrite}</button>
          <button onClick={() => aiWrite('polish')}>{L.aiPolish}</button>
          <button onClick={() => setP({ prompt: promptTemplate(ws) })}>{L.promptTemplate}</button>
          <button onClick={() => setPromptExpand(true)}>{L.promptExpand}</button>
          <button onClick={() => { if (p.prompt.trim()) { setPromptLib(prev => addPromptEntry(prev, p.prompt, false)); setNotice(L.saveToLib); } }}>{L.saveToLib}</button>
          <button onClick={() => { if (p.prompt.trim()) { setPromptLib(prev => addPromptEntry(prev, p.prompt, true)); setNotice(L.saveToTemp); } }}>{L.saveToTemp}</button>
        </div>
        {mentionSuggestions(p).length > 0 && <p className="muted">{L.mentionRef}{mentionSuggestions(p).map(m =>
          <button key={m} className="chip" onClick={() => setP({ prompt: (p.prompt + ' ' + m).trim() })}>{m}</button>)}</p>}
        {promptCheck.hints.map((h, i) => <p key={i} className="issue-warn">{L.promptSuggestion}{h}</p>)}
        {promptLib.length > 0 && <details><summary>{L.promptLibSaved} / {L.promptLibTemp}（{promptLib.length}）</summary>
          <input value={promptSearch} onChange={e => setPromptSearch(e.target.value)} placeholder={L.searchPrompt} />
          {promptLib.filter(x => !promptSearch || x.text.includes(promptSearch)).map(x =>
            <p key={x.id} className="muted">
              <span className="pill">{x.temp ? L.promptLibTemp : L.promptLibSaved}</span>
              <button className="chip" onClick={() => setP({ prompt: x.text })}>{L.applyPrompt}</button>
              <button className="chip" onClick={() => setPromptLib(prev => prev.map(y => y.id === x.id ? { ...y, temp: !y.temp } : y))}>
                {x.temp ? L.saveToLib : L.saveToTemp}</button>
              <button className="chip" onClick={() => setPromptLib(prev => prev.filter(y => y.id !== x.id))}>{L.delete}</button>
              {x.text.slice(0, 60)}</p>)}
          <button className="chip" onClick={() => setPromptLib(prev => prev.filter(x => !x.temp))}>{L.clearTemp}</button>
        </details>}
        {mode === 'pro' && <><label style={{ marginTop: 10 }}>{L.negative}</label>
          <textarea rows={2} value={p.negativePrompt} onChange={e => setP({ negativePrompt: e.target.value })} /></>}
      </div>}
    </div>
  );

  const drawerPanel = (
    <aside className="drawer">
      <div className="seg">
        {([['params', L.paramsTab], ['check', L.checkTab], ['assets', L.assetsTab]] as const).map(([k, label]) =>
          <button key={k} className={drawer === k ? 'active' : ''} onClick={() => setDrawer(k)}>{label}</button>)}
      </div>
      {drawer === 'params' && <div className="panel flat">
        <div className="row">
          <Num label={L.width} k="width" step={32} /><Num label={L.height} k="height" step={32} />
          {ws !== 'image' && ws !== 'upscale' && <Num label={L.duration} k="durationSec" step={0.5} />}
        </div>
        <div className="row">
          <div className="field"><label>{L.aspectPreset}</label><select defaultValue="" onChange={e => {
            const [w, h] = e.target.value.split('x').map(Number); if (w) setP({ width: w, height: h });
          }}><option value="">{L.choose}</option><option value="704x1280">{L.aspectPortrait}</option>
            <option value="1280x720">{L.aspectLandscape}</option><option value="1024x1024">{L.aspectSquare}</option>
            <option value="1344x576">{L.aspectWidescreen}</option><option value="2048x2048">{L.aspectImageGen} 4MP</option>
            <option value="2896x2896">{L.aspectImageGen} 8MP</option><option value="4032x4032">{L.aspectImageGen} 16MP</option></select></div>
          <div className="field"><label>{L.precision}</label><select value={p.precision} onChange={e => setP({ precision: e.target.value as any })}>
            <option value="int4">INT4（30/40 系）</option><option value="nvfp4">NVFP4（50 系）</option>
            <option value="int8">INT8</option><option value="bf16">BF16</option></select></div>
        </div>
        <div className="row">
          {gpus.length > 0 && <div className="field"><label>{L.device}</label><select value={p.deviceIndex}
            onChange={e => setP({ deviceIndex: Number(e.target.value) })}>
            {gpus.map(g => <option key={g.index} value={g.index}>{g.index}: {g.name}</option>)}</select></div>}
          <div className="field"><label>{L.vramStrategy}</label><select value={p.vramStrategy}
            onChange={e => setP({ vramStrategy: e.target.value as any })}>
            <option value="conservative">{L.vramConservative}</option><option value="recommended">{L.recommendedOpt}</option>
            <option value="aggressive">{L.vramAggressive}</option><option value="custom">{L.customBudget}</option></select></div>
          {p.vramStrategy === 'custom' && <Num label={L.vramBudgetGb} k="vramBudgetGb" step={0.5} />}
        </div>
        <Check label={L.chainUpscale} k="chainUpscale" />
        {mode === 'pro' && <>
          <h4>{L.sampling}</h4>
          <div className="row">
            <div className="field"><label>{L.flowStyle}</label><select defaultValue="" onChange={e => {
              const v = e.target.value;
              if (v === 'fast4') setP({ steps: 4, lora: 'lora-accel-4step.safetensors' });
              if (v === 'fast6') setP({ steps: 6, lora: 'lora-accel-6step.safetensors' });
              if (v === 'fast8') setP({ steps: 8, lora: 'lora-accel-8step.safetensors' });
              if (v === 'czx15') setP({ steps: 15, lora: 'lora-accel-15step.safetensors' });
              if (v === 'native') setP({ steps: 25, lora: '' });
              if (v === 'quality') setP({ steps: 40, lora: '' });
            }}><option value="">{L.choose}</option><option value="fast4">{L.flowFast4}</option>
              <option value="fast6">{L.flowFast6}</option><option value="fast8">{L.flowFast8}</option>
              <option value="czx15">{L.flowBalanced15}</option><option value="native">{L.flowNative25}</option>
              <option value="quality">{L.flowQuality40}</option></select></div>
            <Num label={L.steps} k="steps" /><Num label={L.cfg} k="cfg" step={0.5} /><Num label={L.seed} k="seed" />
          </div>
          <div className="row">
            <div className="field"><label>{L.sampler}</label><select value={p.sampler} onChange={e => setP({ sampler: e.target.value })}>
              <option>euler</option><option>euler_a</option><option>dpmpp_2m</option><option>uni_pc</option></select></div>
            <div className="field"><label>{L.scheduler}</label><select value={p.scheduler} onChange={e => setP({ scheduler: e.target.value })}>
              <option value="default">{L.defaultOpt}</option><option value="karras">Karras</option>
              <option value="exponential">Exponential</option><option value="sgm_uniform">SGM Uniform</option></select></div>
            <Num label="Guidance" k="guidance" step={0.5} /><Num label="SLG" k="slg" step={0.1} />
          </div>
          <div className="field"><label>{L.sigmaLabel}</label>
            <input value={p.sigmaKnots} onChange={e => setP({ sigmaKnots: e.target.value })} placeholder="1.0,0.8,0.6,0.4,0.2,0" /></div>
          {p.sigmaKnots.trim() && <div className="sigma">{p.sigmaKnots.split(',').map((x, i) =>
            <span key={i} style={{ height: `${Math.max(4, Math.min(40, Number(x) * 40 || 4))}px` }} />)}</div>}
          <h4>{L.loraStack}（{p.loras.length}）</h4>
          <FilePick label={L.mainLora} value={p.lora} kind="all" onPick={(v: string) => setP({ lora: v })} />
          <Num label={L.loraStrength} k="loraStrength" step={0.1} />
          {p.loras.map((l, i) => <div className="row" key={i}>
            <span className="path">{l.path.split(/[\\/]/).pop()}</span>
            <input type="number" step={0.1} value={l.strength} onChange={e => {
              const a = [...p.loras]; a[i] = { ...l, strength: Number(e.target.value) }; setP({ loras: a }); }} />
            <select value={l.mount} onChange={e => {
              const a = [...p.loras]; a[i] = { ...l, mount: e.target.value as any }; setP({ loras: a }); }}>
              <option value="all">{L.allOpt}</option><option value="dit">DiT</option><option value="text-encoder">{L.textEncoder}</option></select>
            <button onClick={() => setP({ loras: p.loras.filter((_, j) => j !== i) })}>{L.delete}</button>
          </div>)}
          <button onClick={() => pick('all', v => setP({ loras: [...p.loras, { path: v, strength: 1, mount: 'all' }] }))}>{L.addLora}</button>
          <h4>{L.expertParams}</h4>
          <FilePick label="ControlNet-Union" value={p.controlNet} kind="all" onPick={(v: string) => setP({ controlNet: v })} />
          <div className="row">
            <Num label={L.controlStrength} k="controlStrength" step={0.1} />
            <Num label={L.steeringLabel} k="steering" step={0.1} />
            <Num label="CRF" k="crf" />
          </div>
          <div className="row">
            <div className="field"><label>{L.attention}</label><select value={p.attention} onChange={e => setP({ attention: e.target.value })}>
              <option value="sdpa">SDPA</option><option value="flash">Flash</option><option value="sage">Sage</option></select></div>
            <div className="field"><label>{L.vaeDecode}</label><select value={p.vaeDecode} onChange={e => setP({ vaeDecode: e.target.value })}>
              <option value="tiled">{L.tiledOpt}</option><option value="full">{L.fullOpt}</option></select></div>
            <div className="field"><label>{L.pixelFormat}</label><select value={p.pixelFormat} onChange={e => setP({ pixelFormat: e.target.value })}>
              <option>yuv420p</option><option>yuv420p10le</option><option>rgb24</option></select></div>
          </div>
          <div className="row">
            <Num label={L.hostRamBudget} k="hostRamBudgetGb" step={1} />
            <Num label={L.windowOverlap} k="windowOverlapSec" step={0.5} />
          </div>
          <FilePick label={L.spillDir} value={p.spillDir} kind="all" onPick={(v: string) => setP({ spillDir: v })} />
          <Check label={L.blockStreamLabel} k="blockStream" />
          <Check label="CUDA Graph" k="cudaGraph" />
          <Check label={L.freeExperimentLabel} k="freeExperiment" />
        </>}
      </div>}
      {drawer === 'check' && <div className="panel flat">
        <h3>{L.check}</h3>
        {issues.length === 0 && <p className="ok">{L.checkPassed}</p>}
        {issues.map((i, idx) => <p key={idx} className={i.severity === 'error' ? 'issue-error' : 'issue-warn'}>
          L{i.level} · {i.message}</p>)}
        {(p.width % 32 !== 0 || p.height % 32 !== 0) &&
          <button onClick={() => setP({ width: align32(p.width), height: align32(p.height) })}>{L.align32}</button>}
        <h4>{L.promptCheck}</h4>
        {promptCheck.ok ? <p className="ok">{L.structureOk}</p> : promptCheck.hints.map((h, i) => <p key={i} className="issue-warn">{h}</p>)}
      </div>}
      {drawer === 'assets' && <div className="panel flat">
        <h3>{L.requiredModels}</h3>
        {requiredFor(ws).map(m => {
          const st = models.find(x => x.id === m.id);
          return <p key={m.id} className="muted">{m.name}
            <span className={`pill ${st?.installed ? 'ok' : 'bad'}`}>{st?.installed ? '就绪' : '未下载'}</span></p>;
        })}
        <button onClick={() => setPage('models')}>{L.goModels}</button>
        <h4>{L.allRelatedModels}</h4>
        {modelsForWorkspace(ws).map(m => {
          const st = models.find(x => x.id === m.id);
          return <p key={m.id} className="muted">{st?.installed ? '●' : '○'} {m.name}</p>;
        })}
      </div>}
    </aside>
  );

  const visibleModels = models.filter(m =>
    modelFilter === 'all' ? true : modelFilter === 'required' ? m.required : m.workspaces.includes(modelFilter));
  const downloadOne = async (m: ModelState) => {
    const src = pickSourceUrl(m, dlSource);
    if (!src) { setNotice(`${m.name}：${L.unpinned}。${L.unpinnedNote}`); return false; }
    const r = await api()?.downloadModel(m, modelDir, { url: src.url, kind: src.kind, concurrency: dlConcurrency });
    setNotice(r?.ok ? `${m.name} 下载完成` : r?.error || L.downloadFailed);
    setDlProgress(prev => { const c = { ...prev }; delete c[m.id]; return c; });
    refreshModels();
    return !!r?.ok;
  };
  // 组合包/勾选一键下载队列：已 pin 的依次下载，未 pin 的明确报告不编造
  const downloadMany = async (list: ModelState[]) => {
    const todo = list.filter(m => !m.installed);
    const plan = downloadQueuePlan(todo, dlSource);
    // v0.3.2: show total size vs free disk before queueing; block if it won't fit
    const needGb = Math.round(totalBytes(plan.ready.map(x => x.model)) / 1e8) / 10;
    if (plan.ready.length) {
      if (disk.freeGb >= 0 && needGb > disk.freeGb) {
        setNotice(`空间不足：本次需下载约 ${needGb} GB，磁盘可用 ${disk.freeGb} GB。请先清理空间或只下必需组合（INT4 与 NVFP4 二选一，不要都下）。`);
        return;
      }
      if (!window.confirm(`将下载 ${plan.ready.length} 个模型，约 ${needGb} GB（磁盘可用 ${disk.freeGb >= 0 ? disk.freeGb + ' GB' : '未知'}）。INT4 与 NVFP4 按显卡二选一即可。继续？`)) return;
    }
    setDlQueue(plan.ready.map(x => x.model.id));
    if (plan.unpinned.length)
      setNotice(`${plan.unpinned.length} 个条目${L.unpinned}（${plan.unpinned.map(m => m.name).join('、')}），已跳过；${plan.ready.length} 个进入${L.downloadQueue}`);
    for (const item of plan.ready) {
      const m = models.find(x => x.id === item.model.id) || item.model as ModelState;
      await downloadOne(m);
      setDlQueue(prev => prev.filter(id => id !== item.model.id));
    }
    refreshModels();
  };
  const modelsPage = (
    <div className="panel wide">
      <h3>{L.navModels}</h3>
      <p className="muted">目录：{modelDir || '—'} · 磁盘可用 {disk.freeGb >= 0 ? `${disk.freeGb} GB` : '未知'}
        · 全部条目约 {totalSizeGb(MODEL_CATALOG)} GB（⚠️ 远超一般磁盘，必须按需下载，INT4/NVFP4 二选一）· 共 {MODEL_CATALOG.length} 条 · 已 pin 官方直链 {pinnedCount()} 条</p>
      <div className="row">
        <button onClick={async () => { const d = await api()?.pickDir(); if (d) { setModelDir(d); ls.set('modelDir', d); } }}>{L.pickModelDir}</button>
        <button onClick={async () => { const d = await api()?.pickDir(); if (d) { setComfyDir(d); ls.set('comfyDir', d); } }}>
          {L.linkComfy}{comfyDir ? ' ✓' : ''}</button>
        <button onClick={async () => { const d = await api()?.pickDir(); if (d) { const a = [...extraDirs, d]; setExtraDirs(a); ls.set('extraDirs', a); } }}>{L.addExtraDir}</button>
        <button onClick={refreshModels}>{L.scanCalibrate}</button>
        <select value={modelFilter} onChange={e => setModelFilter(e.target.value as any)}>
          <option value="all">{L.allOpt}</option><option value="required">{L.requiredOnly}</option>
          {WS_LIST.map(w => <option key={w} value={w}>{L[w]}</option>)}
        </select>
        <button disabled={!checkedModels.length} onClick={async () => {
          await downloadMany(models.filter(m => checkedModels.includes(m.id)));
          setCheckedModels([]);
        }}>{L.comboDownload}（{checkedModels.length}）</button>
      </div>
      {extraDirs.map((d, i) => <p key={i} className="muted">{L.extraDirLabel}{d}
        <button className="chip" onClick={() => { const a = extraDirs.filter((_, j) => j !== i); setExtraDirs(a); ls.set('extraDirs', a); }}>{L.removeBtn}</button></p>)}
      <div className="row">
        <div className="field"><label>{L.downloadSource}</label>
          <select value={dlSource} onChange={e => setDlSource(e.target.value)}>
            <option value="hf">{L.sourceHf}</option><option value="hf-mirror">{L.sourceMirror}</option>
            <option value="modelscope">{L.sourceModelScope}</option></select></div>
        <div className="field"><label>{L.concurrency}（1–16）</label>
          <input type="number" min={1} max={16} value={dlConcurrency}
            onChange={e => setDlConcurrency(Math.max(1, Math.min(16, Number(e.target.value) || 1)))} /></div>
        <span className="muted">{L.downloadQueue}：{dlQueue.length} · {L.unpinnedNote}</span>
      </div>
      <div className="row">
        {MODEL_COMBOS.map(c => {
          const rec = isComboRecommended(c, matchGpu(gpu).precision);
          const gb = Math.round(comboBytes(c) / 1e8) / 10;
          return <button key={c.id} className={rec ? 'primary' : ''} onClick={() =>
            downloadMany(comboModels(c).map(m => models.find(x => x.id === m.id) || { ...m, installed: false, localPath: '', partialBytes: 0 }))}>
            {rec ? '⭐ 推荐 · ' : ''}{L.comboDownload}：{c.name}（约 {gb} GB）{rec ? '' : ' · 与你的显卡不匹配'}</button>;
        })}
      </div>
      <div className="row">
        <button onClick={async () => setNotice((await api()?.envRepair())?.error || '')}>CUDA/FFmpeg 环境修复（{L.pendingIntegration}）</button>
        <button onClick={async () => setNotice((await api()?.quantize())?.error || '')}>INT4 量化工具（{L.pendingIntegration}）</button>
      </div>
      <table><thead><tr><th></th><th>{L.colModel}</th><th>{L.colSize}</th><th>{L.colStatus}</th><th>{L.colAction}</th></tr></thead>
        <tbody>{visibleModels.map(m => {
          const prog = dlProgress[m.id];
          return <tr key={m.id}>
            <td><input type="checkbox" checked={checkedModels.includes(m.id)}
              onChange={e => setCheckedModels(prev => e.target.checked ? [...prev, m.id] : prev.filter(x => x !== m.id))} /></td>
            <td>{m.name}{!sourcePinned(m) && <span className="pill bad">{L.unpinned}</span>}<div className="muted">{m.kind} · {m.precision} · {m.note} · {m.sources.map(x => `${x.kind}:${x.pinned ? 'pin' : '—'}`).join(' ')}</div></td>
            <td>{m.sizeGb} GB</td>
            <td>{m.installed ? <span className="pill ok">{L.ready}</span>
              : m.partialBytes > 0 ? <span className="pill">已下 {(m.partialBytes / 1e9).toFixed(2)} GB 可续传</span>
              : <span className="pill bad">{L.notDownloaded}</span>}
              {prog && <div className="progress"><div style={{ width: `${prog.total ? Math.round(prog.received / prog.total * 100) : 0}%` }} /></div>}
            </td>
            <td>{!m.installed && <button onClick={() => downloadOne(m)}>{m.partialBytes > 0 ? L.resumeDownload : L.download}</button>}
              {prog && <button onClick={() => api()?.cancelDownload(m.id)}>{L.pauseDownload}</button>}
              {m.installed && <button className="danger" onClick={async () => {
                const ok = await api()?.deleteModel(m.localPath, modelDir);
                setNotice(ok ? L.deletedNotice : '删除被拒绝：只允许删模型目录内文件（ComfyUI 复用文件请在原目录管理）');
                refreshModels();
              }}>{L.delete}</button>}
            </td></tr>;
        })}</tbody></table>
      <p className="muted">模型权重来自上游官方源，受各自许可证约束；无直链条目请按官方方式下载后放入目录，软件自动扫描。</p>
    </div>
  );

  const galleryDedupe = dedupeGallery(gallery);
  const galleryPageItems = paginate(gallery, galleryPageIdx, 12);
  const galleryPage = (
    <div className="panel wide">
      <div className="row"><h3 style={{ flex: 1 }}>{L.navGallery}</h3>
        <button onClick={refreshGallery}>{L.refresh}</button>
        <button onClick={() => api()?.openFolder(outputDir)}>{L.openFolder}</button>
        <button disabled={!galleryChecked.length} onClick={async () => {
          for (const path of galleryChecked) await api()?.galleryDelete(path, outputDir);
          setGalleryChecked([]); refreshGallery();
        }}>{L.batchDelete}（{galleryChecked.length}）</button>
        <button onClick={async () => {
          const orphans = await api()?.galleryOrphans(outputDir);
          if (!orphans?.length) { setNotice('没有孤儿元数据文件'); return; }
          for (const o of orphans) await api()?.galleryDelete(o, outputDir);
          setNotice(`已清理 ${orphans.length} 个孤儿元数据`);
        }}>{L.orphanClean}</button>
        <button disabled={galleryChecked.length < 2} onClick={async () => {
          const r = await api()?.videoConcat(galleryChecked, outputDir);
          setNotice(r?.ok ? L.concatDone : r?.error || L.ffmpegMissing);
          if (r?.ok) { setGalleryChecked([]); refreshGallery(); }
        }}>{L.concatSelected}（{galleryChecked.length}）</button>
        <button disabled={galleryChecked.length !== 1} onClick={async () => {
          const durations = params.generate.storyboard.map(x => x.durationSec);
          if (!durations.length) { setNotice(L.needStoryboard); return; }
          const r = await api()?.videoSplit(galleryChecked[0], outputDir, storyboardSplitPlan(durations));
          setNotice(r?.ok ? L.splitDone : r?.error || L.ffmpegMissing);
          if (r?.ok) refreshGallery();
        }}>{L.splitStoryboard}</button>
        <button onClick={async () => {
          const withHash = [];
          for (const g of gallery) withHash.push({ ...g, sha256: await api()?.galleryHash(g.path, outputDir) });
          setGallery(withHash);
          const d = dedupeGallery(withHash);
          setNotice(d.duplicates.length ? `发现 ${d.duplicates.length} 个重复作品（SHA-256 相同）` : '无重复作品');
        }}>{L.dedupeCheck}</button>
      </div>
      {gallery.length === 0 && <p className="muted">{L.galleryEmpty}</p>}
      <div className="gallery">{galleryPageItems.map(g => <div className="gcard" key={g.path}>
        <label className="checkline"><input type="checkbox" checked={galleryChecked.includes(g.path)}
          onChange={e => setGalleryChecked(prev => e.target.checked ? [...prev, g.path] : prev.filter(x => x !== g.path))} /> {g.name}</label>
        {g.kind === 'video' ? <video src={`file://${g.path}`} controls onClick={() => setStage(g)} />
          : <img src={`file://${g.path}`} alt={g.name} onClick={() => setStage(g)} />}
        <p className="muted">{g.sizeMb} MB{g.sha256 ? ` · ${g.sha256.slice(0, 10)}…` : ''}</p>
        <div className="row">
          <button onClick={() => setStage(g)}>{L.stagePreview}</button>
          <button onClick={() => setStage(null)}>{L.clearPreview}</button>
          <button onClick={() => { setParams(prev => ({ ...prev, upscale: { ...prev.upscale, inputMedia: g.path } })); setPage('upscale'); }}>{L.sendUpscale}</button>
          <button onClick={() => { setParams(prev => ({ ...prev, generate: { ...prev.generate, firstFrame: g.path } })); setPage('generate'); }}>{L.sendGenerate}</button>
          <button onClick={() => { setParams(prev => ({ ...prev, swap: { ...prev.swap, refImages: [g.path] } })); setPage('swap'); }}>{L.sendSwap}</button>
          <button disabled={g.kind !== 'video'} onClick={async () => {
            const r = await api()?.galleryLastFrame(g.path, outputDir);
            setNotice(r?.ok ? L.lastFrameDone : r?.error || L.ffmpegMissing);
            if (r?.ok) refreshGallery();
          }}>{L.lastFrameExtract}</button>
          <button onClick={() => setNotice(g.meta ? `参数记录：${JSON.stringify(g.meta.args || []).slice(0, 300)}` : '无参数记录（.meta.json）')}>{L.reuseParams}</button>
          <button className="danger" onClick={async () => { await api()?.galleryDelete(g.path, outputDir); refreshGallery(); }}>{L.delete}</button>
        </div></div>)}</div>
      <div className="row" style={{ marginTop: 12 }}>
        <button disabled={galleryPageIdx === 0} onClick={() => setGalleryPageIdx(galleryPageIdx - 1)}>{L.prevPage}</button>
        <span className="muted">第 {galleryPageIdx + 1} 页 / 共 {Math.max(1, Math.ceil(gallery.length / 12))} 页 · {gallery.length} 件
          {galleryDedupe.duplicates.length ? ` · 重复 ${galleryDedupe.duplicates.length}` : ''}</span>
        <button disabled={(galleryPageIdx + 1) * 12 >= gallery.length} onClick={() => setGalleryPageIdx(galleryPageIdx + 1)}>{L.nextPage}</button>
      </div>
    </div>
  );

  // v0.3.1 显卡自动匹配：架构/引擎包/精度/显存档位/参数默认值
  const gpuMatch = matchGpu(gpu);
  const applyGpuDefaults = (g: any, force: boolean) => {
    if (!g) return;
    const sig = gpuSignature(g);
    if (!force && ls.get('gpuAutoApplied', '') === sig) return;
    const m = matchGpu(g);
    if (!m.supported) return;
    setParams(prev => {
      const next = { ...prev };
      for (const w of WS_LIST) {
        next[w] = { ...prev[w], precision: m.precision, vramStrategy: m.vramStrategy,
          vramBudgetGb: m.vramBudgetGb, deviceIndex: g.index,
          width: m.defaults.width, height: m.defaults.height,
          durationSec: m.defaults.durationSec, steps: m.defaults.steps };
        ls.set('p-' + w, next[w]);
      }
      return next;
    });
    ls.set('gpuAutoApplied', sig);
    setNotice(`${L.gpuAutoMatch}：${g.name} ${m.arch} → ${m.engineVariant} · ${m.precision.toUpperCase()} · ${m.vramTier}`);
  };
  const gpuMatchPanel = (
    <div>
      <h4>{L.gpuAutoMatch}</h4>
      {gpus.length === 0
        ? <p className="issue-warn">{gpuMatch.reason}</p>
        : gpus.map(g => {
          const m = matchGpu(g);
          return <div key={g.index}>
            <p className={m.supported && m.driverOk ? 'ok' : 'issue-warn'}>
              GPU {g.index} · {g.name} · {m.series !== 'unknown' && m.series !== 'unsupported' ? `RTX ${m.series} 系` : ''} {m.arch} {m.archName}
              · 显存 {(g.vramTotalMb / 1024).toFixed(0)}GB（{m.vramTier}，预算 {m.vramBudgetGb}GB）
              · 驱动 {g.driver}（{m.cudaLabel}）
            </p>
            <p className="muted">自动匹配：引擎包 {m.engineVariant} · 模型精度 {m.precision.toUpperCase()}
              · 显存档位 {m.vramStrategy} · 默认 {m.defaults.width}×{m.defaults.height} / {m.defaults.durationSec}s / {m.defaults.steps} 步</p>
            {m.reason && <p className="issue-error">{L.gpuUnsupported}：{m.reason}</p>}
          </div>;
        })}
      {gpu && gpuMatch.supported && <button onClick={() => applyGpuDefaults(gpu, true)}>{L.applyGpuDefaults}</button>}
    </div>
  );
  const downloadEngine = async () => {
    if (!api() || engineDl.busy) return;
    setNotice('正在查询官方引擎 Release…');
    const info = await api().engineDownloadInfo();
    if (!info?.ok) { setNotice(info?.error || '查询官方引擎失败'); return; }
    const ok = window.confirm(
      `${L.engineDownloadConfirm}\n\n来源：${info.source}\n版本：${info.version} · ${info.assetName}（${info.variant}${info.fallback ? '，目标变体缺失已回退' : ''}）\n大小：约 ${info.sizeMb} MB${info.hasOfficialHash ? ' · 下载后校验官方 SHA256' : ' · 官方未提供哈希，校验大小'}\n驱动：${info.driverOk ? '满足要求' : '低于 R572，请先升级驱动'}`);
    if (!ok) { setNotice('已取消引擎下载'); return; }
    setEngineDl({ busy: true, received: 0, total: info.sizeBytes });
    const r = await api().engineDownload();
    setEngineDl({ busy: false, received: 0, total: 0 });
    if (r?.ok) {
      setEngine(await api().detectEngine(enginePath));
      setNotice(`${L.engineDownloadDone}：${r.version}（${r.variant}）${r.engineVersion || ''} → ${r.path}`);
    } else setNotice(r?.error || '引擎下载失败');
  };
  const engineDlUi = (
    <span>
      <button className="primary" disabled={engineDl.busy} onClick={downloadEngine}>
        {engineDl.busy ? `${L.engineDownloading} ${engineDl.total ? Math.round(engineDl.received / engineDl.total * 100) : 0}%${engineDl.phase === 'extract' ? ' · 解压中' : ''}` : L.engineDownloadBtn}
      </button>
      {engineDl.busy && <button onClick={() => api()?.engineDownloadCancel()}>{L.engineDownloadCancel}</button>}
      {engineDl.busy && engineDl.total > 0 && <span className="muted"> {(engineDl.received / 1e6).toFixed(0)} / {(engineDl.total / 1e6).toFixed(0)} MB</span>}
    </span>
  );

  const enginePage = (
    <div className="panel wide"><h3>{L.navEngine}</h3>
      <p>{engine.found ? <span className="ok">{L.engineReadyPrefix}{engine.path}（{engine.version}）</span>
        : <span className="issue-error">{L.engineNotFound}</span>}</p>
      <p className="muted">生成能力来自上游开源引擎 sfumato-ai/tela（C++/CUDA）。一键下载会按驱动自动选包
        （R580+ → cu134，R572+ → cu128，约 500MB）并校验官方哈希后解压到软件 engine 文件夹；
        也可按官方脚本安装（默认 %LOCALAPPDATA%\tela）或指定已有 tela.exe，探测覆盖官方目录/.tela/PATH。
        引擎与模型受各自许可证约束，商用前请核查。</p>
      <div className="row">{engineDlUi}</div>
      {gpuMatchPanel}
      <div className="filepick"><span className="path">{enginePath || L.autoDetectEngine}</span>
        <button onClick={() => pick('engine', v => { setEnginePath(v); ls.set('enginePath', v); })}>{L.specifyEngine}</button>
        <button onClick={async () => setEngine(await api()?.detectEngine(enginePath))}>{L.redetect}</button>
        <button onClick={async () => setDoctor(await api()?.doctor(enginePath))}>{L.runDoctor}</button>
        <label className="checkline"><input type="checkbox" checked={monitor} onChange={e => setMonitor(e.target.checked)} /> {L.hardwareMonitor}</label>
      </div>
      {doctor && <div>{doctor.checks.map((c: any, i: number) =>
        <p key={i} className={c.ok ? 'ok' : 'issue-warn'}>{c.ok ? '✓' : '!'} {c.name}：{c.detail}</p>)}</div>}
      <h4>{L.gpuLabel}</h4>
      {gpus.length === 0 && <p className="issue-warn">未检测到 NVIDIA 显卡。生成需要 RTX 30/40/50 系，显存 6GB 起。</p>}
      {gpus.map(g => <div key={g.index} className="gpurow">
        <span>GPU {g.index} · {g.name} · 驱动 {g.driver} · 推荐 {recommendedPrecision(g).toUpperCase()}</span>
        <div className="progress"><div style={{ width: `${Math.round(g.vramUsedMb / g.vramTotalMb * 100)}%` }} /></div>
        <span className="muted">显存 {(g.vramUsedMb / 1024).toFixed(1)} / {(g.vramTotalMb / 1024).toFixed(0)} GB</span>
      </div>)}
    </div>
  );

  const systemPage = (
    <div className="panel wide"><h3>{L.navSystem}</h3>
      <h4>{L.mcpTitle}</h4>
      <p className="muted">{L.mcpToolsNote}</p>
      {mcp ? <div>
        <p className="ok">{L.mcpRunning}：{mcp.url}{(mcp as any).lan ? '（局域网）' : '（仅回环）'}</p>
        <p className="muted">{L.mcpTokenOnce}：<code>{mcp.token}</code></p>
        <div className="row">
          <button onClick={async () => {
            const r = await api()?.mcpRotateToken();
            if (r?.ok) { setMcp({ ...mcp, token: r.token }); setNotice(L.mcpRotate); }
            else setNotice(r?.error || '轮换失败');
          }}>{L.mcpRotate}</button>
          <button onClick={async () => { await api()?.mcpStop(); setMcp(null); }}>{L.mcpStop}</button>
        </div>
      </div> : <div>
        <label className="checkline"><input type="checkbox" checked={mcpLan}
          onChange={e => setMcpLan(e.target.checked)} /> {L.mcpLan}</label>
        <button onClick={async () => {
          const r = await api()?.mcpStart(8765, mcpLan);
          if (r?.ok) setMcp(r); else setNotice(r?.error || 'MCP 启动失败');
        }}>{L.mcpStart}</button>
        <p className="muted">默认只监听 127.0.0.1，防火墙无需放行入站；外部 AI 需带 Authorization: Bearer 令牌。</p>
      </div>}
      <h4>{L.updateTitle}</h4>
      <div className="row">
        <button onClick={async () => { setUpdateProgress(null); setUpdateInfo(await api()?.updateCheck()); }}>{L.updateCheck}</button>
        {updateInfo?.ok && shouldOfferUpdate(updateInfo.latest, updateInfo.current, skippedVersion) && <>
          <span className="muted">{updateInfo.current} → {updateInfo.latest}</span>
          <button className="primary" onClick={async () => {
            const asset = pickUpdateAsset(updateInfo.assets || [], navigator.platform.startsWith('Win') ? 'win32' : 'darwin');
            if (!asset) { setNotice('该 Release 没有适合本平台的安装包'); return; }
            const r = await api()?.updateDownload(asset);
            setNotice(r?.ok ? `${L.updateDownloaded} ${r.path}${r.digestVerified ? '（官方 SHA256 校验通过）' : '（Release 未提供官方摘要，已计算本地 SHA256）'}`
              : r?.error || L.downloadFailed);
            if (r?.ok) api()?.openFolder(r.path);
          }}>{L.updateDownload}</button>
          <button onClick={() => { setSkippedVersion(updateInfo.latest); ls.set('skippedVersion', updateInfo.latest); setNotice(L.updateSkipped); }}>
            {L.updateSkip}</button>
        </>}
        {updateInfo?.ok && !shouldOfferUpdate(updateInfo.latest, updateInfo.current, skippedVersion) &&
          <span className="muted">{L.updateLatest}（{updateInfo.current}）</span>}
        {updateInfo && !updateInfo.ok && <span className="muted">{updateInfo.error}</span>}
      </div>
      {updateProgress && updateProgress.total > 0 &&
        <div className="progress"><div style={{ width: `${Math.round(updateProgress.received / updateProgress.total * 100)}%` }} /></div>}
      {updateInfo?.notes && <details><summary>Release 说明</summary><div className="log">{updateInfo.notes}</div></details>}
      <p className="muted">{L.updatePolicy}</p>
      <h4>{L.security}</h4>
      <p className="muted">本地优先：默认不联网，模型下载/AI 写词/更新均由你触发；API key 用系统加密存储；
        引擎子进程参数数组调用防注入；删除只限模型/输出目录；MCP 默认仅回环。详见 SECURITY.md。</p>
      <h4>{L.shortcuts}</h4>
      <p className="muted">{L.shortcutHint}</p>
      <button onClick={() => setShowShortcuts(true)}>{L.shortcuts}</button>
    </div>
  );

  const settingsPage = (
    <div className="panel wide"><h3>{L.settings}</h3>
      <div className="row">
        <div className="field"><label>{L.uiLanguage}</label><select value={lang} onChange={e => setLang(e.target.value as Lang)}>
          <option value="zh">简体中文</option><option value="en">English</option><option value="fil">Filipino</option><option value="zh-tw">繁體中文</option></select></div>
        <div className="field"><label>{L.theme}</label><select value={theme} onChange={e => setTheme(e.target.value as any)}>
          <option value="dark">{L.dark}</option><option value="light">{L.light}</option></select></div>
        <div className="field"><label>{L.defaultMode}</label><select value={mode} onChange={e => setMode(e.target.value as Mode)}>
          <option value="beginner">{L.beginner}</option><option value="pro">{L.pro}</option></select></div>
        <button onClick={() => {
          setParams({ swap: defaultParams('swap'), generate: defaultParams('generate'), image: defaultParams('image'), upscale: defaultParams('upscale') });
          setNotice(L.paramsRestored);
        }}>{L.restoreDefaults}</button>
      </div>
      <label>{L.modelDirLabel}</label><div className="filepick"><span className="path">{modelDir}</span>
        <button onClick={async () => { const d = await api()?.pickDir(); if (d) { setModelDir(d); ls.set('modelDir', d); } }}>{L.change}</button></div>
      <label>{L.outputDirLabel}</label><div className="filepick"><span className="path">{outputDir}</span>
        <button onClick={async () => { const d = await api()?.pickDir(); if (d) { setOutputDir(d); ls.set('outputDir', d); } }}>{L.change}</button></div>
      <h4>{L.aiWrite}</h4>
      <label className="checkline"><input type="checkbox" checked={aiEnabled}
        onChange={e => { setAiEnabled(e.target.checked); ls.set('aiEnabled', e.target.checked); }} />
        {L.llmEnable}</label>
      {aiEnabled && <div className="row" style={{ marginTop: 10 }}>
        <div className="field"><label>{L.llmEndpoint}</label><input value={aiEndpoint}
          onChange={e => { setAiEndpoint(e.target.value); ls.set('aiEndpoint', e.target.value); }} /></div>
        <div className="field"><label>{L.llmModel}</label><input value={aiModel}
          onChange={e => { setAiModel(e.target.value); ls.set('aiModel', e.target.value); }} /></div>
        <div className="field"><label>{L.llmKey}</label><input type="password" value={aiKey === '__saved__' ? '' : aiKey}
          placeholder={aiKey === '__saved__' ? '已加密保存（输入新 key 可替换）' : '粘贴 API key'}
          onChange={e => setAiKey(e.target.value)}
          onBlur={async e => {
            if (!e.target.value) return;
            const ok = await api()?.secretSet('ai-key', e.target.value);
            if (api() && !ok) setNotice('系统加密不可用，key 未保存（不会明文落盘）');
            else setAiKey('__saved__');
          }} /></div>
      </div>}
      {aiEnabled && <div className="row">
        <button onClick={async () => {
          const r = await api()?.aiModels(aiEndpoint);
          if (r?.ok) { setAiModelList(r.models); setNotice(`已拉取 ${r.models.length} 个模型（${r.latencyMs}ms）`); }
          else setNotice(r?.error || '拉取失败');
        }}>{L.llmModels}</button>
        <button onClick={async () => {
          const r = await api()?.aiTest(aiEndpoint, aiModel);
          if (r?.ok) { setAiModelList(r.models); setNotice(`连通正常 ${r.latencyMs}ms · ${r.modelCount} 个模型 · 所选模型${r.modelAvailable ? '可用' : '不在列表，请从下方选择'}`); }
          else setNotice(r?.error || '连通测试失败');
        }}>{L.llmTest}</button>
        {aiModelList.length > 0 && <select value={aiModel} onChange={e => { setAiModel(e.target.value); ls.set('aiModel', e.target.value); }}>
          {aiModelList.map(m => <option key={m} value={m}>{m}</option>)}</select>}
      </div>}
      {gpuMatchPanel}
      <p className="muted">H3 Studio-Tela客户端 v0.3.1 · 原创版面设计 · 本地运行，生成在本机显卡完成。{L.shortcutHint}</p>
    </div>
  );

  const statusLabel = (st: string) => ({
    queued: L.statusQueued, running: L.statusRunning, done: L.statusDone,
    failed: L.statusFailed, cancelled: L.statusCancelled, paused: L.statusPaused,
  } as any)[st] || st;
  const historyPage = (
    <div className="panel wide"><h3>{L.navHistory}（{history.length}）</h3>
      <p className="muted">{L.historyNote}</p>
      <div className="row">
        <button onClick={() => setHistoryChecked(history.map(h => h.id))}>{L.selectAll}</button>
        <button className="danger" disabled={!historyChecked.length} onClick={() => {
          setHistory(prev => deleteHistory(prev, historyChecked));
          setHistoryChecked([]);
        }}>{L.batchDelete}（{historyChecked.length}）</button>
        <button className="danger" disabled={!history.length} onClick={() => { setHistory([]); setHistoryChecked([]); }}>{L.clear}</button>
      </div>
      {history.length === 0 && <p className="muted">{L.historyEmpty}</p>}
      <table><thead><tr><th></th><th>{L.taskCol}</th><th>{L.statusCol}</th><th>{L.finishedAtCol}</th><th>{L.colAction}</th></tr></thead>
        <tbody>{history.map(h => <tr key={h.id}>
          <td><input type="checkbox" checked={historyChecked.includes(h.id)}
            onChange={e => setHistoryChecked(prev => e.target.checked ? [...prev, h.id] : prev.filter(x => x !== h.id))} /></td>
          <td>{h.title}<div className="muted">{L[h.workspace]}{h.seedUsed !== undefined ? ` · ${L.seedWord} ${h.seedUsed}` : ''}
            {h.elapsedSec ? ` · ${h.elapsedSec}s` : ''}{h.error ? ` · ${h.error.slice(0, 80)}` : ''}</div></td>
          <td><span className={`pill ${h.status === 'done' ? 'ok' : 'bad'}`}>{statusLabel(h.status)}</span></td>
          <td>{new Date(h.finishedAt).toLocaleString()}</td>
          <td>
            <button onClick={() => { setTasks(prev => [rerunTask(h), ...prev]); setNotice(L.queuedNotice); }}>{L.rerun}</button>
            <button onClick={() => {
              setParams(prev => ({ ...prev, [h.workspace]: mergeParams(h.workspace, h.params) }));
              setPage(h.workspace);
            }}>{L.restoreParams}</button>
            {h.output && <button onClick={() => api()?.openFolder(h.output)}>{L.openFolder}</button>}
            <button className="danger" onClick={() => setHistory(prev => deleteHistory(prev, [h.id]))}>{L.delete}</button>
          </td></tr>)}</tbody></table>
    </div>
  );

  const logsPage = (
    <div className="panel wide"><h3>{L.navLogs}（{logs.length}）</h3>
      <p className="muted">{L.logsNote}</p>
      <div className="row">
        <button onClick={async () => setLogs(await api()?.logsList(0))}>{L.refresh}</button>
        <button onClick={async () => {
          try { await navigator.clipboard.writeText(formatLogs(logs)); setNotice(L.logsCopied); }
          catch { setNotice('复制失败：剪贴板不可用'); }
        }}>{L.copy}</button>
        <button onClick={async () => { await api()?.logsClear(); setLogs([]); }}>{L.clear}</button>
        <label className="checkline"><input type="checkbox" checked={logAutoScroll}
          onChange={e => setLogAutoScroll(e.target.checked)} /> {L.autoScroll}</label>
      </div>
      <div className="log" ref={logBoxRef} style={{ maxHeight: '62vh' }}>
        {logs.length ? logs.map(e => `[${new Date(e.at).toLocaleTimeString()}] [${e.level}] [${e.source}] ${e.text}`).join('\n') : L.logsEmpty}
      </div>
    </div>
  );

  const wizardState = {
    gpuOk: gpus.length > 0, engineOk: engine.found,
    modelsOk: requiredFor('swap').every(m => models.find(x => x.id === m.id)?.installed),
    comfyLinked: !!comfyDir, doctorOk: !!doctor && doctor.checks?.every((c: any) => c.ok),
  };
  const wizard = wizardProgress(wizardState);
  const comboId = wizardCombo || recommendedComboId(gpu?.name || '');
  const wizardPage = (
    <div className="panel wide"><h3>{L.wizardTitle}（{wizard.done}/{wizard.total}）</h3>
      <div className="progress"><div style={{ width: `${wizard.done / wizard.total * 100}%` }} /></div>
      <h4>1. {L.wizardGpu} {wizardState.gpuOk ? '✓' : ''}</h4>
      {gpuMatchPanel}
      <h4>2. {L.wizardEngine} {wizardState.engineOk ? '✓' : ''}</h4>
      <p className="muted">{engine.found ? `引擎就绪：${engine.path}（${engine.version}）` : L.wizardEngineGuide}</p>
      <div className="row">
        {engineDlUi}
        <button onClick={() => api()?.openEngineDir()}>{L.wizardOpenEngineDir}</button>
        <button onClick={() => pick('engine', v => { setEnginePath(v); ls.set('enginePath', v); })}>{L.specifyEngine}</button>
        <button onClick={async () => setEngine(await api()?.detectEngine(enginePath))}>{L.wizardRedetect}</button>
      </div>
      <h4>3. {L.wizardModels} {wizardState.modelsOk ? '✓' : ''}</h4>
      <p className="muted">{L.wizardModelGuide}</p>
      <div className="row">
        <span className="path">{modelDir || sysInfo?.modelDir || '.tela/models'}</span>
        <button onClick={() => api()?.openModelDir(modelDir)}>{L.wizardOpenModelDir}</button>
        {sysInfo?.modelDir && modelDir !== sysInfo.modelDir && <button onClick={() => { setModelDir(sysInfo.modelDir); ls.set('modelDir', sysInfo.modelDir); }}>{L.wizardUseDefaultModelDir}</button>}
      </div>
      {(() => { const combo = MODEL_COMBOS.find(c => c.id === comboId)!; const list = comboModels(combo);
        return <div><p className="muted">最小组合「{combo.name}」共约 {totalSizeGb(list)} GB：</p>
          {list.map(m => { const st = models.find(x => x.id === m.id);
            return <p key={m.id} className="muted">{st?.installed ? '✓' : '○'} {m.name} · 约 {m.sizeGb} GB · {m.fileName}</p>; })}</div>; })()}
      <div className="row">
        <select value={comboId} onChange={e => setWizardCombo(e.target.value)}>
          {MODEL_COMBOS.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select>
        <button onClick={() => {
          const combo = MODEL_COMBOS.find(c => c.id === comboId)!;
          downloadMany(comboModels(combo).map(m => models.find(x => x.id === m.id) || { ...m, installed: false, localPath: '', partialBytes: 0 }));
        }}>{L.comboDownload}</button>
        <button onClick={() => setPage('models')}>{L.navModels}</button>
      </div>
      <p className="muted">{L.unpinnedNote}</p>
      <h4>4. {L.wizardComfy} {wizardState.comfyLinked ? '✓' : ''}</h4>
      <div className="row">
        <span className="path">{comfyDir || '未关联（已有 ComfyUI 模型可直接复用，免重复下载）'}</span>
        <button onClick={async () => { const d = await api()?.pickDir(); if (d) { setComfyDir(d); ls.set('comfyDir', d); } }}>{L.linkComfy}</button>
      </div>
      <h4>5. {L.wizardChecklist} {wizardState.doctorOk ? '✓' : ''}</h4>
      <button onClick={async () => setDoctor(await api()?.doctor(enginePath))}>{L.wizardRunDoctor}</button>
      {doctor && <div>{doctor.checks.map((c: any, i: number) =>
        <p key={i} className={c.ok ? 'ok' : 'issue-warn'}>{c.ok ? '✓' : '!'} {c.name}：{c.detail}</p>)}</div>}
      {wizard.nextStep === 'done' && <p className="ok">{L.wizardDone}</p>}
    </div>
  );

  // 左侧项目栏：项目 + 配方
  const saveProject = () => {
    const name = `项目 ${projects.length + 1}`;
    setProjects(prev => [{ id: Date.now().toString(36), name, createdAt: Date.now(), updatedAt: Date.now(), params }, ...prev]);
    setNotice(`已保存${name}`);
  };
  const importRecipe = async (comfy: boolean) => {
    if (!api()) return;
    const path = await api().pickFile('json');
    if (!path) return;
    const r = await api().readTextFile(path);
    if (!r?.ok) { setNotice(r?.error || L.readFailed); return; }
    const recipe = comfy ? recipeFromComfyWorkflow(r.text) : parseRecipeImport(r.text);
    if (!recipe) { setNotice('导入失败：文件格式不正确或参数校验未通过'); return; }
    setRecipes(prev => [recipe, ...prev]);
    setNotice(`已导入配方「${recipe.name}」`);
  };
  const leftRail = (
    <aside className="rail">
      <div className="rail-head"><strong>{L.myProjects}</strong><button className="chip" onClick={saveProject}>{L.saveCurrentPlus}</button></div>
      {projects.length === 0 && <p className="muted">{L.noProjects}</p>}
      {projects.map(pr => <div key={pr.id} className="rail-item">
        <button className="rail-name" onClick={() => {
          setParams({ swap: mergeParams('swap', pr.params.swap), generate: mergeParams('generate', pr.params.generate),
            image: mergeParams('image', pr.params.image), upscale: mergeParams('upscale', pr.params.upscale) });
          setNotice(`已打开${pr.name}`);
        }}>{pr.name}</button>
        <button className="chip" onClick={() => setProjects(prev => prev.filter(x => x.id !== pr.id))}>{L.delete}</button>
      </div>)}
      <div className="rail-head" style={{ marginTop: 16 }}><strong>{L.recipes}</strong>
        <button className="chip" onClick={() => {
          const r = makeRecipe(`${L[ws]}配方 ${recipes.length + 1}`, p);
          setRecipes(prev => [r, ...prev]); setNotice(`已保存配方「${r.name}」`);
        }}>{L.saveCurrentPlus}</button></div>
      {[...BUILTIN_RECIPES, ...recipes].map(r => <div key={r.id} className="rail-item">
        <button className="rail-name" title={r.source} onClick={() => {
          setParams(prev => ({ ...prev, [r.workspace]: mergeParams(r.workspace, r.params) }));
          setPage(r.workspace); setNotice(`已套用配方「${r.name}」`);
        }}>{r.source === 'builtin' ? '◆ ' : ''}{r.name}</button>
        {r.source !== 'builtin' && <>
          <button className="chip" onClick={async () => {
            const res = await api()?.saveTextFile(`${r.name}.json`, serializeRecipe(r));
            setNotice(res?.ok ? `已导出 ${res.path}` : res?.error || L.exportFailed);
          }}>{L.exportBtn}</button>
          <button className="chip" onClick={() => setRecipes(prev => prev.filter(x => x.id !== r.id))}>{L.delete}</button>
        </>}
      </div>)}
      <div className="row" style={{ marginTop: 10 }}>
        <button onClick={() => importRecipe(false)}>{L.importRecipe}</button>
        <button onClick={() => importRecipe(true)}>{L.importComfy}</button>
      </div>
    </aside>
  );

  // 底部任务带
  const taskStrip = (
    <footer className="taskstrip">
      <div className="strip-head">
        <strong>{L.taskStrip}</strong>
        <span className="muted">{tasks.filter(x => x.status === 'running').length} {L.runningWord} · {tasks.filter(x => x.status === 'queued').length} {L.queuedWord}</span>
        <button className="chip" onClick={() => setQueuePaused(!queuePaused)}>{queuePaused ? L.resumeQueue : L.pauseQueue}</button>
        <button className="chip" onClick={() => setTasks(prev => prev.filter(x => x.status === 'running' || x.status === 'queued'))}>{L.clearFinished}</button>
      </div>
      <div className="strip-list">
        {tasks.length === 0 && <span className="muted">{L.noTasks}</span>}
        {tasks.slice(0, 12).map(task => <div key={task.id} className={`taskcard st-${task.status}`}>
          <div className="task-title">{task.title}</div>
          <div className="muted">{statusLabel(task.status)}
            {task.elapsedSec ? ` · ${task.elapsedSec}s` : ''}{task.seedUsed !== undefined ? ` · ${L.seedWord} ${task.seedUsed}` : ''}</div>
          <div className="progress"><div style={{ width: `${task.progress}%` }} /></div>
          {task.error && <div className="issue-error">{task.error.slice(0, 120)}</div>}
          {task.log.length > 0 && <details><summary>{L.taskLog}</summary><div className="log">{task.log.slice(-30).join('\n')}</div></details>}
          <div className="row">
            {task.status === 'queued' && <>
              <button className="chip" onClick={() => setTasks(prev => moveTask(prev, task.id, -1))}>↑</button>
              <button className="chip" onClick={() => setTasks(prev => moveTask(prev, task.id, 1))}>↓</button>
              <button className="chip" onClick={() => setTasks(prev => transition(prev, task.id, 'paused'))}>{L.pauseBtn}</button>
              <button className="chip" onClick={() => setTasks(prev => transition(prev, task.id, 'cancelled', { finishedAt: Date.now() }))}>{L.cancel}</button></>}
            {task.status === 'paused' && <button className="chip" onClick={() => setTasks(prev => transition(prev, task.id, 'queued'))}>{L.continueBtn}</button>}
            {task.status === 'running' && <button className="chip danger" onClick={async () => {
              await api()?.cancelTask(task.id);
              setTasks(prev => transition(prev, task.id, 'cancelled', { finishedAt: Date.now() }));
            }}>{L.stopBtn}</button>}
            {(task.status === 'failed' || task.status === 'cancelled') &&
              <button className="chip" onClick={() => setTasks(prev => transition(prev, task.id, 'queued', { error: '', progress: 0, finishedAt: undefined }))}>{L.retry}</button>}
            {task.status === 'done' &&
              <button className="chip" onClick={() => setTasks(prev => [{
                ...task, id: Date.now().toString(36), status: 'queued' as const, progress: 0,
                log: [], output: '', error: '', finishedAt: undefined, createdAt: Date.now(),
              }, ...prev])}>{L.rerun}</button>}
            {task.output && <button className="chip" onClick={() => api()?.openFolder(task.output)}>{L.folderBtn}</button>}
            {task.status === 'done' && <button className="chip" onClick={() => {
              setParams(prev => ({ ...prev, upscale: { ...prev.upscale, inputMedia: task.output } })); setPage('upscale');
            }}>{L.sendUpscale}</button>}
          </div>
        </div>)}
      </div>
    </footer>
  );

  const nav: [Page, string][] = [['swap', L.swap], ['generate', L.generate], ['image', L.image], ['upscale', L.upscale],
    ['models', L.navModels], ['gallery', L.navGallery], ['history', L.navHistory], ['logs', L.navLogs],
    ['wizard', L.navWizard], ['engine', L.navEngine], ['system', L.navSystem], ['settings', L.settings]];
  const isWorkspace = WS_LIST.includes(page as Workspace);
  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand"><span className="brand-orb" /><div>
          <strong>H3 Studio-Tela客户端</strong><span>{L.brandSub} · v0.3.0</span></div></div>
        <nav className="topnav">
          {nav.map(([k, label]) => <button key={k} className={page === k ? 'active' : ''}
            onClick={() => setPage(k)}>{label}</button>)}
        </nav>
        <div className="seg small">
          <button className={mode === 'beginner' ? 'active' : ''} onClick={() => setMode('beginner')}>{L.beginner}</button>
          <button className={mode === 'pro' ? 'active' : ''} onClick={() => setMode('pro')}>{L.pro}</button>
        </div>
        <select className="langsel" value={lang} onChange={e => setLang(e.target.value as Lang)}>
          <option value="zh">简体</option><option value="en">EN</option><option value="fil">FIL</option><option value="zh-tw">繁體</option>
        </select>
        <button className="chip" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? L.light : L.dark}</button>
        <span className="muted gpu-tag">{gpu ? `${gpu.name} · ${(gpu.vramTotalMb / 1024).toFixed(0)}GB` : L.noGpu}</span>
      </header>
      {notice && <div className="notice">{notice}<button className="chip" onClick={() => setNotice('')}>{L.close}</button></div>}
      <div className="body">
        {leftRail}
        <main className="center">
          {isWorkspace && <>{canvas}{workspaceForm}</>}
          {page === 'models' && modelsPage}
          {page === 'gallery' && <>{stage && canvas}{galleryPage}</>}
          {page === 'history' && historyPage}
          {page === 'logs' && logsPage}
          {page === 'wizard' && wizardPage}
          {page === 'engine' && enginePage}
          {page === 'system' && systemPage}
          {page === 'settings' && settingsPage}
        </main>
        {isWorkspace && drawerPanel}
      </div>
      {taskStrip}
      {showShortcuts && <div className="modal-mask" onClick={() => setShowShortcuts(false)}>
        <div className="modal" onClick={e => e.stopPropagation()}>
          <h3>{L.shortcuts}</h3>
          <table><tbody>{SHORTCUT_HELP.map(([k, v]) =>
            <tr key={k}><td><code>{k}</code></td><td>{v}</td></tr>)}</tbody></table>
          <button onClick={() => setShowShortcuts(false)}>{L.close} (Esc)</button>
        </div></div>}
      {promptExpand && <div className="modal-mask" onClick={() => setPromptExpand(false)}>
        <div className="modal wide-modal" onClick={e => e.stopPropagation()}>
          <h3>{L.prompt} · {L.promptExpand}</h3>
          <textarea rows={16} autoFocus value={p.prompt} onChange={e => setP({ prompt: e.target.value })} />
          <p className="muted">{p.prompt.length} {L.charsWord} · {validatePromptStructure(p.prompt).ok
            ? L.structureOk : L.structureSuggestion + validatePromptStructure(p.prompt).missing.join('、')}</p>
          <div className="row">
            <button onClick={() => aiWrite('polish')}>{L.aiPolish}</button>
            <button className="primary" onClick={() => setPromptExpand(false)}>{L.close} (Esc)</button>
          </div>
        </div></div>}
    </div>
  );
}
