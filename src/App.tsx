import { useEffect, useMemo, useRef, useState } from 'react';
import type { EngineInfo, GenParams, GpuInfo, ModelState, Project, Recipe, Task, Workspace, Mode } from './lib/types';
import { defaultParams } from './lib/types';
import { MODEL_CATALOG, requiredFor, totalSizeGb, modelsForWorkspace } from './lib/catalog';
import { validateParams, hasError, estimateVramGb, align32 } from './lib/validate';
import { buildEngineArgs, resolveSeed, parseProgress, previewCommand } from './lib/command';
import { transition, moveTask, nextQueued, runningTask } from './lib/queue';
import { recommendedPrecision } from './lib/gpu';
import { t, type Lang } from './lib/i18n';
import { BUILTIN_RECIPES, makeRecipe, serializeRecipe, parseRecipeImport, recipeFromComfyWorkflow,
  newShot, storyboardTotalSec, chainStoryboard, checkPrompt, promptTemplate, mentionSuggestions,
  dedupeGallery, paginate, parseWindowSegments } from './lib/features';
import { redact, argsSafe } from './lib/security';

declare global { interface Window { h3?: any } }
const api = () => window.h3;
const ls = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem('h3-' + k); return v ? JSON.parse(v) : d; } catch { return d; } },
  set(k: string, v: unknown) { try { localStorage.setItem('h3-' + k, JSON.stringify(v)); } catch { /* ignore */ } },
};
type Page = Workspace | 'models' | 'gallery' | 'engine' | 'settings' | 'system';
const WS_LIST: Workspace[] = ['swap', 'generate', 'image', 'upscale'];
const mergeParams = (ws: Workspace, saved: any): GenParams => ({ ...defaultParams(ws), ...(saved || {}), workspace: ws });

export default function App() {
  const [lang, setLang] = useState<Lang>(() => ls.get('lang', 'zh'));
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
  const [tasks, setTasks] = useState<Task[]>(() => ls.get('tasks', []));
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
  const [promptLib, setPromptLib] = useState<string[]>(() => ls.get('promptLib', []));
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
      if (!api()) { setNotice('浏览器预览模式：引擎/显卡/模型功能需在桌面版使用'); return; }
      const info = await api().systemInfo();
      setGpus(info.gpus);
      if (!modelDir) setModelDir(info.modelDir);
      if (!outputDir) setOutputDir(info.outputDir);
      setEngine(await api().detectEngine(enginePath));
      const key = await api().secretGet('ai-key');
      if (key) setAiKey(key);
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
      if (ev.type === 'mcp-task') {
        setNotice(`MCP 收到外部任务：${ev.workspace} · ${String(ev.prompt).slice(0, 40)}（已填入对应工作区，请确认后提交）`);
        setParams(prev => ({ ...prev, [ev.workspace]: { ...prev[ev.workspace as Workspace], prompt: ev.prompt } }));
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
      const args = buildEngineArgs(next.params, { modelDir, outputPath, seed });
      if (!argsSafe(args)) {
        setTasks(prev => transition(prev, next.id, 'failed', { error: '参数安全校验未通过' }));
        return;
      }
      const r = await api().runTask({ id: next.id, args, enginePath, outputPath });
      const elapsed = Math.round((Date.now() - (startedRef.current[next.id] || Date.now())) / 1000);
      setTasks(prev => transition(prev, next.id, r.ok ? 'done' : 'failed',
        { progress: r.ok ? 100 : 0, output: r.output || '', error: r.error || '', seedUsed: seed, elapsedSec: elapsed }));
      refreshGallery();
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tasks, queuePaused]);

  const submit = (batch = 1) => {
    if (hasError(issues)) { setNotice('参数体检未通过，请先处理红色问题'); setDrawer('check'); return; }
    const made: Task[] = Array.from({ length: batch }, (_, i) => ({
      id: Date.now().toString(36) + i, workspace: ws, status: 'queued', progress: 0, log: [],
      createdAt: Date.now(), output: '', error: '', params: { ...p, seed: batch > 1 ? -1 : p.seed },
      title: `${L[ws]} · ${p.prompt.slice(0, 24) || p.inputMedia.split(/[\\/]/).pop() || ''}${batch > 1 ? ` #${i + 1}` : ''}`,
    }));
    setTasks(prev => [...made, ...prev]);
    setNotice(`已入队 ${batch} 个任务，底部任务带可看进度`);
  };
  const pick = async (kind: string, apply: (path: string) => void) => {
    if (!api()) { setNotice('桌面版才能选择本地文件'); return; }
    const path = await api().pickFile(kind);
    if (path) apply(path);
  };
  const aiWrite = async (kind: 'write' | 'polish' | 'vision') => {
    if (!aiEnabled || !aiKey) { setNotice(L.aiWriteHint); return; }
    if (!aiEndpoint.startsWith('https://')) { setNotice('AI 接口必须 https'); return; }
    setNotice('AI 写词中…（提示词将发送到你填写的接口）');
    await api()?.aiWriteArm(true);
    try {
      const sys = 'You write structured prompts for a local AI video model. Output only the prompt. Describe subject, action, camera, lighting and mood in order. Keep dialogue in its original language.';
      const user = kind === 'polish' ? `Polish this prompt, keep meaning: ${p.prompt}`
        : kind === 'vision' ? `Task: ${ws}. Reference media: ${p.refVideo || p.refImages.join(', ') || '(none)'}. Idea: ${p.prompt || '(describe a fitting scene)'}`
        : `Task: ${ws}. Idea: ${p.prompt || '(empty)'}`;
      const r = await fetch(`${aiEndpoint.replace(/\/$/, '')}/chat/completions`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${aiKey}` },
        body: JSON.stringify({ model: aiModel, messages: [{ role: 'system', content: sys }, { role: 'user', content: user }] }),
      });
      const data = await r.json();
      const text = data?.choices?.[0]?.message?.content;
      if (!r.ok || !text) throw new Error(data?.error?.message || `HTTP ${r.status}`);
      setP({ prompt: text.trim() }); setNotice('AI 写词完成');
    } catch (e: any) { setNotice('AI 写词失败：' + redact(e.message || String(e))); }
    finally { await api()?.aiWriteArm(false); }
  };

  const FilePick = ({ label, value, kind, onPick }: any) => (
    <div className="field"><label>{label}</label><div className="filepick">
      <span className="path">{value || '—'}</span>
      <button onClick={() => pick(kind, onPick)}>{L.pick}</button>
      {value && <button onClick={() => onPick('')}>清除</button>}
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
        <span className={`pill ${engine.found ? 'ok' : 'bad'}`}>{engine.found ? `引擎 ${engine.version}` : L.engineMissing}</span>
        <span className="pill">{mode === 'beginner' ? L.beginner : L.pro}</span>
        <span className="spacer" />
        <select value={p.compareMode} onChange={e => setP({ compareMode: e.target.value as any })} title="对比模式">
          <option value="none">单画面</option><option value="side-by-side">并排对比</option>
          <option value="onion">洋葱皮叠加</option><option value="wipe">卷帘对比</option>
        </select>
      </div>
      <div className={`stage compare-${p.compareMode}`}>
        {stageMedia ? <>
          {isVideoPath
            ? <video src={`file://${stageMedia}`} controls />
            : <img src={`file://${stageMedia}`} alt="舞台预览" />}
          {p.compareMode !== 'none' && p.refImages[0] && p.refImages[0] !== stageMedia &&
            <img className="compare-layer" src={`file://${p.refImages[0]}`} alt="对比层"
              style={p.compareMode === 'wipe' ? { clipPath: `inset(0 ${100 - wipe}% 0 0)` } : undefined} />}
          {p.compareMode === 'wipe' &&
            <input className="wipe-range" type="range" min={0} max={100} value={wipe} onChange={e => setWipe(Number(e.target.value))} />}
        </> : <div className="stage-empty">
          <div className="orb" />
          <p>把素材放进左侧表单，这里就是你的创作舞台</p>
          <p className="muted">生成在本机显卡完成，素材不上传云端</p>
        </div>}
      </div>
      <div className="canvas-foot">
        <span className="muted">{p.width}×{p.height} · {p.durationSec}s · 预计显存 {estimateVramGb(p)} GB
          {gpu ? ` / ${gpu.name} ${(gpu.vramTotalMb / 1024).toFixed(0)}GB` : ' · 未检测到 NVIDIA 显卡'}</span>
        <span className="spacer" />
        <button onClick={() => setShowCmd(!showCmd)}>命令预览</button>
        <button onClick={() => submit(4)} disabled={!engine.found}>批量入队 ×4</button>
        <button className="primary big" disabled={!engine.found || hasError(issues)} onClick={() => submit(1)}>
          {engine.found ? L.submit : `${L.submit}（${L.engineMissing}）`}</button>
      </div>
      {showCmd && <div className="log">{previewCommand(engine.path, buildEngineArgs(p, { modelDir, outputPath: `${outputDir || '.'}/${ws}-preview.${ws === 'image' ? 'png' : 'mp4'}`, seed: p.seed }))}</div>}
    </section>
  );

  const workspaceForm = (
    <div className="formcol">
      {ws === 'swap' && <div className="panel">
        <h3>换人方式</h3>
        <div className="seg">
          {([['classic', '经典换人'], ['remake6', '6 步换人/编辑'], ['edit', '视频编辑'], ['inpaint', '局部重绘'], ['dub', '视频配音'], ['continue', '多帧续写']] as const)
            .map(([k, label]) => <button key={k} className={p.swapMode === k ? 'active' : ''}
              onClick={() => setP({ swapMode: k })}>{label}</button>)}
        </div>
        <FilePick label={L.refVideo} value={p.refVideo} kind="video" onPick={(v: string) => setP({ refVideo: v })} />
        <FilePick label={L.charImage} value={p.refImages[0] || ''} kind="image"
          onPick={(v: string) => setP({ refImages: v ? [v, ...p.refImages.slice(1)] : p.refImages.slice(1) })} />
        {p.swapMode === 'inpaint' && <>
          <FilePick label="蒙版图（白=重绘区）" value={p.maskImage} kind="image" onPick={(v: string) => setP({ maskImage: v })} />
          <Num label="重绘强度" k="inpaintStrength" step={0.1} />
        </>}
        {p.swapMode === 'dub' && <FilePick label="新音轨（无损换音）" value={p.dubAudio} kind="audio" onPick={(v: string) => setP({ dubAudio: v })} />}
        {p.swapMode === 'continue' && <Num label="续写帧数" k="continueFrames" step={17} />}
        <Check label={L.trial} k="trial5s" />
        <Check label="色彩迁移（贴近原片色调）" k="colorTransfer" />
        <Check label="检测切镜（按镜头分段处理）" k="detectCuts" />
        <div className="row">
          <button onClick={() => aiWrite('vision')}>AI 看片写词</button>
          <button onClick={() => setNotice('AI 识别目标/角色：待接入视觉模型接口（可在设置填 key 后用 AI 写词替代）')}>AI 识别目标与角色</button>
        </div>
      </div>}
      {ws === 'generate' && <div className="panel">
        <h3>生成素材</h3>
        <FilePick label={L.firstFrame} value={p.firstFrame} kind="image" onPick={(v: string) => setP({ firstFrame: v })} />
        <FilePick label={L.lastFrame} value={p.lastFrame} kind="image" onPick={(v: string) => setP({ lastFrame: v })} />
        <FilePick label={L.refAudio} value={p.refAudio} kind="audio" onPick={(v: string) => setP({ refAudio: v })} />
        <label>长视频分窗（多段提示词用 || 分隔）</label>
        <textarea rows={2} value={p.windowSegments} onChange={e => setP({ windowSegments: e.target.value })}
          placeholder="第一段画面 || 第二段画面 || 第三段画面" />
        <p className="muted">{parseWindowSegments(p.windowSegments).length} 段 · 重叠 {p.windowOverlapSec}s</p>
      </div>}
      {(ws === 'generate' || ws === 'image') && <div className="panel">
        <h3>{L.refImages}（{p.refImages.length}/9，可拖动排序）</h3>
        {p.refImages.map((img, i) => <div className="filepick" key={i} draggable
          onDragStart={e => e.dataTransfer.setData('text/plain', String(i))}
          onDragOver={e => e.preventDefault()}
          onDrop={e => {
            const from = Number(e.dataTransfer.getData('text/plain'));
            const arr = [...p.refImages]; const [moved] = arr.splice(from, 1); arr.splice(i, 0, moved);
            setP({ refImages: arr });
          }}>
          <span className="path">⠿ {img}</span>
          <button onClick={() => setP({ refImages: p.refImages.filter((_, j) => j !== i) })}>删除</button></div>)}
        <button onClick={() => pick('image', v => setP({ refImages: [...p.refImages, v].slice(0, 9) }))}>{L.addImage}</button>
        <h3 style={{ marginTop: 14 }}>参考素材编译（权重）</h3>
        {p.refMod.map((r, i) => <div className="row" key={r.id}>
          <span className="path">{r.kind} · {r.path.split(/[\\/]/).pop()}</span>
          <input type="number" step={0.1} min={0} max={2} value={r.weight} onChange={e => {
            const arr = [...p.refMod]; arr[i] = { ...r, weight: Number(e.target.value) }; setP({ refMod: arr });
          }} />
          <button onClick={() => setP({ refMod: p.refMod.filter((_, j) => j !== i) })}>删除</button>
        </div>)}
        <div className="row">
          <button onClick={() => pick('image', v => setP({ refMod: [...p.refMod, { id: Date.now().toString(36), kind: 'image', path: v, weight: 1 }] }))}>+ 参考图</button>
          <button onClick={() => pick('video', v => setP({ refMod: [...p.refMod, { id: Date.now().toString(36), kind: 'video', path: v, weight: 1 }] }))}>+ 参考视频</button>
          <button onClick={() => pick('audio', v => setP({ refMod: [...p.refMod, { id: Date.now().toString(36), kind: 'audio', path: v, weight: 1 }] }))}>+ 参考音频</button>
        </div>
      </div>}
      {ws === 'generate' && <div className="panel">
        <h3>故事板多镜（{p.storyboard.length} 镜 · 共 {storyboardTotalSec(p.storyboard)}s）</h3>
        {p.storyboard.map((s, i) => <div className="shot" key={s.id}>
          <strong>镜 {i + 1}</strong>
          <textarea rows={2} value={s.prompt} placeholder="这一镜的提示词"
            onChange={e => { const a = [...p.storyboard]; a[i] = { ...s, prompt: e.target.value }; setP({ storyboard: a }); }} />
          <div className="row">
            <input type="number" step={0.5} value={s.durationSec} title="时长秒"
              onChange={e => { const a = [...p.storyboard]; a[i] = { ...s, durationSec: Number(e.target.value) }; setP({ storyboard: a }); }} />
            <button onClick={() => pick('image', v => { const a = [...p.storyboard]; a[i] = { ...s, refImage: v }; setP({ storyboard: a }); })}>参考图</button>
            <button onClick={() => pick('image', v => { const a = [...p.storyboard]; a[i] = { ...s, firstFrame: v }; setP({ storyboard: a }); })}>首帧</button>
            <button onClick={() => pick('image', v => { const a = [...p.storyboard]; a[i] = { ...s, lastFrame: v }; setP({ storyboard: a }); })}>尾帧</button>
            <button onClick={() => setNotice(`单镜重抽：镜 ${i + 1} 已标记，提交时只重跑该镜（引擎联调后生效）`)}>重抽</button>
            <button onClick={() => setP({ storyboard: p.storyboard.filter((_, j) => j !== i) })}>删除</button>
          </div>
          <span className="muted">{[s.refImage, s.firstFrame, s.lastFrame].filter(Boolean).map(x => x.split(/[\\/]/).pop()).join(' · ')}</span>
        </div>)}
        <div className="row">
          <button onClick={() => setP({ storyboard: [...p.storyboard, newShot(p.storyboard.length)] })}>+ 添加镜头</button>
          <button onClick={() => setP({ storyboard: chainStoryboard(p.storyboard) })}>首尾帧串联</button>
          <button onClick={() => setNotice('拆分导出/无损拼接：生成后在画廊按镜拆分（需 FFmpeg，待引擎联调）')}>拆分/拼接说明</button>
        </div>
      </div>}
      {ws === 'upscale' && <div className="panel">
        <h3>超分设置</h3>
        <FilePick label={L.inputMedia} value={p.inputMedia} kind="video" onPick={(v: string) => setP({ inputMedia: v })} />
        <div className="row">
          <div className="field"><label>超分模型</label><select value={p.upscaleModel}
            onChange={e => setP({ upscaleModel: e.target.value as any })}>
            <option value="relayvsr">RelayVSR</option><option value="seedvr2-3b">SeedVR2 3B</option>
            <option value="seedvr2-7b">SeedVR2 7B</option></select></div>
          <div className="field"><label>{L.upscaleFactor}</label><select value={p.upscaleFactor}
            onChange={e => setP({ upscaleFactor: Number(e.target.value) })}>
            <option value={2}>2×</option><option value={4}>4×</option></select></div>
        </div>
        <Check label="潜空间二采接力（先二采再像素超分，分段释放显存）" k="selfLift" />
      </div>}
      {ws !== 'upscale' && <div className="panel">
        <h3>{L.prompt}</h3>
        <textarea rows={5} value={p.prompt} onChange={e => setP({ prompt: e.target.value })}
          placeholder={ws === 'swap' ? '描述新角色的动作、表情、镜头…' : '描述画面主体、动作、镜头、光线…'} />
        <div className="row" style={{ marginTop: 8 }}>
          <button onClick={() => aiWrite('write')}>{L.aiWrite}</button>
          <button onClick={() => aiWrite('polish')}>AI 润色</button>
          <button onClick={() => setP({ prompt: promptTemplate(ws) })}>套用结构模板</button>
          <button onClick={() => { if (p.prompt.trim()) { const lib = [p.prompt, ...promptLib].slice(0, 50); setPromptLib(lib); ls.set('promptLib', lib); setNotice('已存入提示词库'); } }}>存入词库</button>
        </div>
        {mentionSuggestions(p).length > 0 && <p className="muted">@素材引用：{mentionSuggestions(p).map(m =>
          <button key={m} className="chip" onClick={() => setP({ prompt: (p.prompt + ' ' + m).trim() })}>{m}</button>)}</p>}
        {promptCheck.hints.map((h, i) => <p key={i} className="issue-warn">提示词建议：{h}</p>)}
        {promptLib.length > 0 && <details><summary>提示词库（{promptLib.length}）</summary>
          {promptLib.map((x, i) => <p key={i} className="muted"><button className="chip" onClick={() => setP({ prompt: x })}>套用</button> {x.slice(0, 60)}</p>)}
        </details>}
        {mode === 'pro' && <><label style={{ marginTop: 10 }}>{L.negative}</label>
          <textarea rows={2} value={p.negativePrompt} onChange={e => setP({ negativePrompt: e.target.value })} /></>}
      </div>}
    </div>
  );

  const drawerPanel = (
    <aside className="drawer">
      <div className="seg">
        {([['params', '参数'], ['check', '体检'], ['assets', '模型']] as const).map(([k, label]) =>
          <button key={k} className={drawer === k ? 'active' : ''} onClick={() => setDrawer(k)}>{label}</button>)}
      </div>
      {drawer === 'params' && <div className="panel flat">
        <div className="row">
          <Num label={L.width} k="width" step={32} /><Num label={L.height} k="height" step={32} />
          {ws !== 'image' && ws !== 'upscale' && <Num label={L.duration} k="durationSec" step={0.5} />}
        </div>
        <div className="row">
          <div className="field"><label>画幅预设</label><select defaultValue="" onChange={e => {
            const [w, h] = e.target.value.split('x').map(Number); if (w) setP({ width: w, height: h });
          }}><option value="">选择…</option><option value="704x1280">9:16 竖屏</option>
            <option value="1280x720">16:9 横屏</option><option value="1024x1024">1:1 方形</option>
            <option value="1344x576">21:9 宽银幕</option><option value="2048x2048">生图 4MP</option>
            <option value="2896x2896">生图 8MP</option><option value="4032x4032">生图 16MP</option></select></div>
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
            <option value="conservative">保守（6G 档）</option><option value="recommended">推荐</option>
            <option value="aggressive">激进</option><option value="custom">自定义预算</option></select></div>
          {p.vramStrategy === 'custom' && <Num label="显存预算 GB" k="vramBudgetGb" step={0.5} />}
        </div>
        <Check label="生成后串联超分" k="chainUpscale" />
        {mode === 'pro' && <>
          <h4>采样</h4>
          <div className="row">
            <div className="field"><label>推理流派</label><select defaultValue="" onChange={e => {
              const v = e.target.value;
              if (v === 'fast4') setP({ steps: 4, lora: 'lora-accel-4step.safetensors' });
              if (v === 'fast6') setP({ steps: 6, lora: 'lora-accel-6step.safetensors' });
              if (v === 'fast8') setP({ steps: 8, lora: 'lora-accel-8step.safetensors' });
              if (v === 'czx15') setP({ steps: 15, lora: 'lora-accel-15step.safetensors' });
              if (v === 'native') setP({ steps: 25, lora: '' });
              if (v === 'quality') setP({ steps: 40, lora: '' });
            }}><option value="">选择…</option><option value="fast4">极速 4 步</option>
              <option value="fast6">快速 6 步</option><option value="fast8">快速 8 步</option>
              <option value="czx15">均衡 15 步</option><option value="native">原生 25 步</option>
              <option value="quality">高质量 40 步</option></select></div>
            <Num label={L.steps} k="steps" /><Num label={L.cfg} k="cfg" step={0.5} /><Num label={L.seed} k="seed" />
          </div>
          <div className="row">
            <div className="field"><label>{L.sampler}</label><select value={p.sampler} onChange={e => setP({ sampler: e.target.value })}>
              <option>euler</option><option>euler_a</option><option>dpmpp_2m</option><option>uni_pc</option></select></div>
            <div className="field"><label>调度器</label><select value={p.scheduler} onChange={e => setP({ scheduler: e.target.value })}>
              <option value="default">默认</option><option value="karras">Karras</option>
              <option value="exponential">Exponential</option><option value="sgm_uniform">SGM Uniform</option></select></div>
            <Num label="Guidance" k="guidance" step={0.5} /><Num label="SLG" k="slg" step={0.1} />
          </div>
          <div className="field"><label>Sigma 曲线节点（逗号分隔，留空默认）</label>
            <input value={p.sigmaKnots} onChange={e => setP({ sigmaKnots: e.target.value })} placeholder="1.0,0.8,0.6,0.4,0.2,0" /></div>
          {p.sigmaKnots.trim() && <div className="sigma">{p.sigmaKnots.split(',').map((x, i) =>
            <span key={i} style={{ height: `${Math.max(4, Math.min(40, Number(x) * 40 || 4))}px` }} />)}</div>}
          <h4>LoRA 叠串（{p.loras.length}）</h4>
          <FilePick label="主 LoRA" value={p.lora} kind="all" onPick={(v: string) => setP({ lora: v })} />
          <Num label={L.loraStrength} k="loraStrength" step={0.1} />
          {p.loras.map((l, i) => <div className="row" key={i}>
            <span className="path">{l.path.split(/[\\/]/).pop()}</span>
            <input type="number" step={0.1} value={l.strength} onChange={e => {
              const a = [...p.loras]; a[i] = { ...l, strength: Number(e.target.value) }; setP({ loras: a }); }} />
            <select value={l.mount} onChange={e => {
              const a = [...p.loras]; a[i] = { ...l, mount: e.target.value as any }; setP({ loras: a }); }}>
              <option value="all">全部</option><option value="dit">DiT</option><option value="text-encoder">文本编码器</option></select>
            <button onClick={() => setP({ loras: p.loras.filter((_, j) => j !== i) })}>删</button>
          </div>)}
          <button onClick={() => pick('all', v => setP({ loras: [...p.loras, { path: v, strength: 1, mount: 'all' }] }))}>+ 添加 LoRA</button>
          <h4>控制与专家参数</h4>
          <FilePick label="ControlNet-Union" value={p.controlNet} kind="all" onPick={(v: string) => setP({ controlNet: v })} />
          <div className="row">
            <Num label="控制强度" k="controlStrength" step={0.1} />
            <Num label="Steering 方向" k="steering" step={0.1} />
            <Num label="CRF" k="crf" />
          </div>
          <div className="row">
            <div className="field"><label>注意力</label><select value={p.attention} onChange={e => setP({ attention: e.target.value })}>
              <option value="sdpa">SDPA</option><option value="flash">Flash</option><option value="sage">Sage</option></select></div>
            <div className="field"><label>VAE 解码</label><select value={p.vaeDecode} onChange={e => setP({ vaeDecode: e.target.value })}>
              <option value="tiled">分块</option><option value="full">整图</option></select></div>
            <div className="field"><label>像素格式</label><select value={p.pixelFormat} onChange={e => setP({ pixelFormat: e.target.value })}>
              <option>yuv420p</option><option>yuv420p10le</option><option>rgb24</option></select></div>
          </div>
          <div className="row">
            <Num label="主机内存预算 GB" k="hostRamBudgetGb" step={1} />
            <Num label="分窗重叠秒" k="windowOverlapSec" step={0.5} />
          </div>
          <FilePick label="溢出目录（可选）" value={p.spillDir} kind="all" onPick={(v: string) => setP({ spillDir: v })} />
          <Check label="按块流式卸载（小显存）" k="blockStream" />
          <Check label="CUDA Graph" k="cudaGraph" />
          <Check label="自由实验模式（放宽互斥警告）" k="freeExperiment" />
        </>}
      </div>}
      {drawer === 'check' && <div className="panel flat">
        <h3>{L.check}</h3>
        {issues.length === 0 && <p className="ok">全部通过，可以提交</p>}
        {issues.map((i, idx) => <p key={idx} className={i.severity === 'error' ? 'issue-error' : 'issue-warn'}>
          L{i.level} · {i.message}</p>)}
        {(p.width % 32 !== 0 || p.height % 32 !== 0) &&
          <button onClick={() => setP({ width: align32(p.width), height: align32(p.height) })}>一键 32 对齐</button>}
        <h4>提示词检查</h4>
        {promptCheck.ok ? <p className="ok">结构完整</p> : promptCheck.hints.map((h, i) => <p key={i} className="issue-warn">{h}</p>)}
      </div>}
      {drawer === 'assets' && <div className="panel flat">
        <h3>本玩法必需模型</h3>
        {requiredFor(ws).map(m => {
          const st = models.find(x => x.id === m.id);
          return <p key={m.id} className="muted">{m.name}
            <span className={`pill ${st?.installed ? 'ok' : 'bad'}`}>{st?.installed ? '就绪' : '未下载'}</span></p>;
        })}
        <button onClick={() => setPage('models')}>去模型库</button>
        <h4>全部相关模型</h4>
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
    const r = await api()?.downloadModel(m, modelDir);
    setNotice(r?.ok ? `${m.name} 下载完成` : r?.error || '下载失败');
    setDlProgress(prev => { const c = { ...prev }; delete c[m.id]; return c; });
    refreshModels();
  };
  const modelsPage = (
    <div className="panel wide">
      <h3>模型库</h3>
      <p className="muted">目录：{modelDir || '—'} · 磁盘可用 {disk.freeGb >= 0 ? `${disk.freeGb} GB` : '未知'}
        · 全部条目约 {totalSizeGb(MODEL_CATALOG)} GB（按需下载）· 共 {MODEL_CATALOG.length} 条</p>
      <div className="row">
        <button onClick={async () => { const d = await api()?.pickDir(); if (d) { setModelDir(d); ls.set('modelDir', d); } }}>选择模型目录</button>
        <button onClick={async () => { const d = await api()?.pickDir(); if (d) { setComfyDir(d); ls.set('comfyDir', d); } }}>
          关联 ComfyUI 目录{comfyDir ? ' ✓' : ''}</button>
        <button onClick={async () => { const d = await api()?.pickDir(); if (d) { const a = [...extraDirs, d]; setExtraDirs(a); ls.set('extraDirs', a); } }}>+ 附加模型目录</button>
        <button onClick={refreshModels}>扫描校准</button>
        <select value={modelFilter} onChange={e => setModelFilter(e.target.value as any)}>
          <option value="all">全部</option><option value="required">仅必需</option>
          {WS_LIST.map(w => <option key={w} value={w}>{L[w]}</option>)}
        </select>
        <button disabled={!checkedModels.length} onClick={async () => {
          for (const id of checkedModels) { const m = models.find(x => x.id === id); if (m && !m.installed) await downloadOne(m); }
          setCheckedModels([]);
        }}>组合下载所选（{checkedModels.length}）</button>
      </div>
      {extraDirs.map((d, i) => <p key={i} className="muted">附加目录：{d}
        <button className="chip" onClick={() => { const a = extraDirs.filter((_, j) => j !== i); setExtraDirs(a); ls.set('extraDirs', a); }}>移除</button></p>)}
      <div className="row">
        <button onClick={async () => setNotice((await api()?.envRepair())?.error || '')}>CUDA/FFmpeg 环境修复</button>
        <button onClick={async () => setNotice((await api()?.quantize())?.error || '')}>INT4 量化工具</button>
        <span className="muted">下载源：HuggingFace / 镜像 / ModelScope（白名单校验，断点续传+SHA256）</span>
      </div>
      <table><thead><tr><th></th><th>模型</th><th>大小</th><th>状态</th><th>操作</th></tr></thead>
        <tbody>{visibleModels.map(m => {
          const prog = dlProgress[m.id];
          return <tr key={m.id}>
            <td><input type="checkbox" checked={checkedModels.includes(m.id)}
              onChange={e => setCheckedModels(prev => e.target.checked ? [...prev, m.id] : prev.filter(x => x !== m.id))} /></td>
            <td>{m.name}<div className="muted">{m.kind} · {m.precision} · {m.note}</div></td>
            <td>{m.sizeGb} GB</td>
            <td>{m.installed ? <span className="pill ok">就绪</span>
              : m.partialBytes > 0 ? <span className="pill">已下 {(m.partialBytes / 1e9).toFixed(2)} GB 可续传</span>
              : <span className="pill bad">未下载</span>}
              {prog && <div className="progress"><div style={{ width: `${prog.total ? Math.round(prog.received / prog.total * 100) : 0}%` }} /></div>}
            </td>
            <td>{!m.installed && <button onClick={() => downloadOne(m)}>{m.partialBytes > 0 ? '继续下载' : '下载'}</button>}
              {prog && <button onClick={() => api()?.cancelDownload(m.id)}>暂停</button>}
              {m.installed && <button className="danger" onClick={async () => {
                const ok = await api()?.deleteModel(m.localPath, modelDir);
                setNotice(ok ? '已删除' : '删除被拒绝：只允许删模型目录内文件（ComfyUI 复用文件请在原目录管理）');
                refreshModels();
              }}>删除</button>}
            </td></tr>;
        })}</tbody></table>
      <p className="muted">模型权重来自上游官方源，受各自许可证约束；无直链条目请按官方方式下载后放入目录，软件自动扫描。</p>
    </div>
  );

  const galleryDedupe = dedupeGallery(gallery);
  const galleryPageItems = paginate(gallery, galleryPageIdx, 12);
  const galleryPage = (
    <div className="panel wide">
      <div className="row"><h3 style={{ flex: 1 }}>作品库</h3>
        <button onClick={refreshGallery}>刷新</button>
        <button onClick={() => api()?.openFolder(outputDir)}>打开输出文件夹</button>
        <button disabled={!galleryChecked.length} onClick={async () => {
          for (const path of galleryChecked) await api()?.galleryDelete(path, outputDir);
          setGalleryChecked([]); refreshGallery();
        }}>批量删除（{galleryChecked.length}）</button>
        <button onClick={async () => {
          const orphans = await api()?.galleryOrphans(outputDir);
          if (!orphans?.length) { setNotice('没有孤儿元数据文件'); return; }
          for (const o of orphans) await api()?.galleryDelete(o, outputDir);
          setNotice(`已清理 ${orphans.length} 个孤儿元数据`);
        }}>孤儿清理</button>
        <button onClick={async () => {
          const withHash = [];
          for (const g of gallery) withHash.push({ ...g, sha256: await api()?.galleryHash(g.path, outputDir) });
          setGallery(withHash);
          const d = dedupeGallery(withHash);
          setNotice(d.duplicates.length ? `发现 ${d.duplicates.length} 个重复作品（SHA-256 相同）` : '无重复作品');
        }}>去重检查</button>
      </div>
      {gallery.length === 0 && <p className="muted">暂无作品，生成完成后会出现在这里</p>}
      <div className="gallery">{galleryPageItems.map(g => <div className="gcard" key={g.path}>
        <label className="checkline"><input type="checkbox" checked={galleryChecked.includes(g.path)}
          onChange={e => setGalleryChecked(prev => e.target.checked ? [...prev, g.path] : prev.filter(x => x !== g.path))} /> {g.name}</label>
        {g.kind === 'video' ? <video src={`file://${g.path}`} controls onClick={() => setStage(g)} />
          : <img src={`file://${g.path}`} alt={g.name} onClick={() => setStage(g)} />}
        <p className="muted">{g.sizeMb} MB{g.sha256 ? ` · ${g.sha256.slice(0, 10)}…` : ''}</p>
        <div className="row">
          <button onClick={() => setStage(g)}>舞台预览</button>
          <button onClick={() => setStage(null)}>清预览</button>
          <button onClick={() => { setParams(prev => ({ ...prev, upscale: { ...prev.upscale, inputMedia: g.path } })); setPage('upscale'); }}>送超分</button>
          <button onClick={() => { setParams(prev => ({ ...prev, generate: { ...prev.generate, firstFrame: g.path } })); setPage('generate'); }}>送生成</button>
          <button onClick={() => { setParams(prev => ({ ...prev, swap: { ...prev.swap, refImages: [g.path] } })); setPage('swap'); }}>送换人</button>
          <button onClick={() => setNotice(g.meta ? `参数记录：${JSON.stringify(g.meta.args || []).slice(0, 300)}` : '无参数记录（.meta.json）')}>参数复用</button>
          <button className="danger" onClick={async () => { await api()?.galleryDelete(g.path, outputDir); refreshGallery(); }}>删除</button>
        </div></div>)}</div>
      <div className="row" style={{ marginTop: 12 }}>
        <button disabled={galleryPageIdx === 0} onClick={() => setGalleryPageIdx(galleryPageIdx - 1)}>上一页</button>
        <span className="muted">第 {galleryPageIdx + 1} 页 / 共 {Math.max(1, Math.ceil(gallery.length / 12))} 页 · {gallery.length} 件
          {galleryDedupe.duplicates.length ? ` · 重复 ${galleryDedupe.duplicates.length}` : ''}</span>
        <button disabled={(galleryPageIdx + 1) * 12 >= gallery.length} onClick={() => setGalleryPageIdx(galleryPageIdx + 1)}>下一页</button>
      </div>
    </div>
  );

  const enginePage = (
    <div className="panel wide"><h3>引擎与硬件</h3>
      <p>{engine.found ? <span className="ok">引擎就绪：{engine.path}（{engine.version}）</span>
        : <span className="issue-error">未检测到上游 tela 引擎二进制 — 生成功能待接入</span>}</p>
      <p className="muted">生成能力来自上游开源引擎 sfumato-ai/tela（C++/CUDA），请按其官方发布下载预编译包，
        把 tela.exe 放到软件 engine 文件夹或指定路径。引擎与模型受各自许可证约束，商用前请核查。</p>
      <div className="filepick"><span className="path">{enginePath || '自动检测（engine 文件夹 / PATH）'}</span>
        <button onClick={() => pick('engine', v => { setEnginePath(v); ls.set('enginePath', v); })}>指定引擎路径</button>
        <button onClick={async () => setEngine(await api()?.detectEngine(enginePath))}>重新检测</button>
        <button onClick={async () => setDoctor(await api()?.doctor(enginePath))}>运行自检 doctor</button>
        <label className="checkline"><input type="checkbox" checked={monitor} onChange={e => setMonitor(e.target.checked)} /> 硬件监控（2 秒刷新）</label>
      </div>
      {doctor && <div>{doctor.checks.map((c: any, i: number) =>
        <p key={i} className={c.ok ? 'ok' : 'issue-warn'}>{c.ok ? '✓' : '!'} {c.name}：{c.detail}</p>)}</div>}
      <h4>显卡</h4>
      {gpus.length === 0 && <p className="issue-warn">未检测到 NVIDIA 显卡。生成需要 RTX 30/40/50 系，显存 6GB 起。</p>}
      {gpus.map(g => <div key={g.index} className="gpurow">
        <span>GPU {g.index} · {g.name} · 驱动 {g.driver} · 推荐 {recommendedPrecision(g).toUpperCase()}</span>
        <div className="progress"><div style={{ width: `${Math.round(g.vramUsedMb / g.vramTotalMb * 100)}%` }} /></div>
        <span className="muted">显存 {(g.vramUsedMb / 1024).toFixed(1)} / {(g.vramTotalMb / 1024).toFixed(0)} GB</span>
      </div>)}
    </div>
  );

  const systemPage = (
    <div className="panel wide"><h3>系统与扩展</h3>
      <h4>MCP Server（供外部 AI 助手调用，本机回环+令牌，默认关）</h4>
      {mcp ? <div>
        <p className="ok">运行中：{mcp.url}</p>
        <p className="muted">令牌（只显示这一次）：<code>{mcp.token}</code></p>
        <p className="muted">防火墙：服务只监听 127.0.0.1，不对外开放，无需放行入站；外部 AI 需带 Authorization: Bearer 令牌。</p>
        <button onClick={async () => { await api()?.mcpStop(); setMcp(null); }}>停止 MCP</button>
      </div> : <button onClick={async () => {
        const r = await api()?.mcpStart(8765);
        if (r?.ok) setMcp(r); else setNotice(r?.error || 'MCP 启动失败');
      }}>启动 MCP Server</button>}
      <h4>自更新</h4>
      <div className="row">
        <button onClick={async () => setUpdateInfo(await api()?.updateCheck('NewEra-NewHumans/h3-studio-tela-client'))}>检查更新</button>
        {updateInfo && <span className="muted">{updateInfo.ok
          ? `当前 ${updateInfo.current} · 最新 ${updateInfo.latest}${updateInfo.latest === updateInfo.current ? '（已是最新）' : '（有新版，去 Release 页下载安装，旧版保留可回滚）'}`
          : updateInfo.error}</span>}
      </div>
      <p className="muted">更新策略：只检查不自动替换；下载新版安装包手动升级，旧版本文件保留即回滚。</p>
      <h4>安全</h4>
      <p className="muted">本地优先：默认不联网，模型下载/AI 写词/更新检查均由你触发；API key 用系统加密存储；
        引擎子进程参数数组调用防注入；删除只限模型/输出目录。详见 SECURITY.md。</p>
    </div>
  );

  const settingsPage = (
    <div className="panel wide"><h3>{L.settings}</h3>
      <div className="row">
        <div className="field"><label>界面语言</label><select value={lang} onChange={e => setLang(e.target.value as Lang)}>
          <option value="zh">简体中文</option><option value="zh-tw">繁體中文</option><option value="en">English</option></select></div>
        <div className="field"><label>主题</label><select value={theme} onChange={e => setTheme(e.target.value as any)}>
          <option value="dark">深色</option><option value="light">浅色</option></select></div>
        <div className="field"><label>默认模式</label><select value={mode} onChange={e => setMode(e.target.value as Mode)}>
          <option value="beginner">{L.beginner}</option><option value="pro">{L.pro}</option></select></div>
        <button onClick={() => {
          setParams({ swap: defaultParams('swap'), generate: defaultParams('generate'), image: defaultParams('image'), upscale: defaultParams('upscale') });
          setNotice('参数已恢复默认');
        }}>恢复默认参数</button>
      </div>
      <label>模型目录</label><div className="filepick"><span className="path">{modelDir}</span>
        <button onClick={async () => { const d = await api()?.pickDir(); if (d) { setModelDir(d); ls.set('modelDir', d); } }}>更改</button></div>
      <label>输出目录</label><div className="filepick"><span className="path">{outputDir}</span>
        <button onClick={async () => { const d = await api()?.pickDir(); if (d) { setOutputDir(d); ls.set('outputDir', d); } }}>更改</button></div>
      <h4>{L.aiWrite}</h4>
      <label className="checkline"><input type="checkbox" checked={aiEnabled}
        onChange={e => { setAiEnabled(e.target.checked); ls.set('aiEnabled', e.target.checked); }} />
        启用 AI 写词（开启后提示词会发送到你填写的接口，默认关闭）</label>
      {aiEnabled && <div className="row" style={{ marginTop: 10 }}>
        <div className="field"><label>接口地址（OpenAI 兼容）</label><input value={aiEndpoint}
          onChange={e => { setAiEndpoint(e.target.value); ls.set('aiEndpoint', e.target.value); }} /></div>
        <div className="field"><label>模型名</label><input value={aiModel}
          onChange={e => { setAiModel(e.target.value); ls.set('aiModel', e.target.value); }} /></div>
        <div className="field"><label>API key（系统加密存储）</label><input type="password" value={aiKey}
          onChange={async e => {
            setAiKey(e.target.value);
            const ok = await api()?.secretSet('ai-key', e.target.value);
            if (api() && !ok) setNotice('系统加密不可用，key 未保存（不会明文落盘）');
          }} /></div>
      </div>}
      <p className="muted">H3 Studio-Tela客户端 v0.2.0 · 原创版面设计 · 本地运行，生成在本机显卡完成。</p>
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
    if (!r?.ok) { setNotice(r?.error || '读取失败'); return; }
    const recipe = comfy ? recipeFromComfyWorkflow(r.text) : parseRecipeImport(r.text);
    if (!recipe) { setNotice('导入失败：文件格式不正确或参数校验未通过'); return; }
    setRecipes(prev => [recipe, ...prev]);
    setNotice(`已导入配方「${recipe.name}」`);
  };
  const leftRail = (
    <aside className="rail">
      <div className="rail-head"><strong>我的项目</strong><button className="chip" onClick={saveProject}>+ 保存当前</button></div>
      {projects.length === 0 && <p className="muted">暂无项目，调好参数点保存</p>}
      {projects.map(pr => <div key={pr.id} className="rail-item">
        <button className="rail-name" onClick={() => {
          setParams({ swap: mergeParams('swap', pr.params.swap), generate: mergeParams('generate', pr.params.generate),
            image: mergeParams('image', pr.params.image), upscale: mergeParams('upscale', pr.params.upscale) });
          setNotice(`已打开${pr.name}`);
        }}>{pr.name}</button>
        <button className="chip" onClick={() => setProjects(prev => prev.filter(x => x.id !== pr.id))}>删</button>
      </div>)}
      <div className="rail-head" style={{ marginTop: 16 }}><strong>配方</strong>
        <button className="chip" onClick={() => {
          const r = makeRecipe(`${L[ws]}配方 ${recipes.length + 1}`, p);
          setRecipes(prev => [r, ...prev]); setNotice(`已保存配方「${r.name}」`);
        }}>+ 保存当前</button></div>
      {[...BUILTIN_RECIPES, ...recipes].map(r => <div key={r.id} className="rail-item">
        <button className="rail-name" title={r.source} onClick={() => {
          setParams(prev => ({ ...prev, [r.workspace]: mergeParams(r.workspace, r.params) }));
          setPage(r.workspace); setNotice(`已套用配方「${r.name}」`);
        }}>{r.source === 'builtin' ? '◆ ' : ''}{r.name}</button>
        {r.source !== 'builtin' && <>
          <button className="chip" onClick={async () => {
            const res = await api()?.saveTextFile(`${r.name}.json`, serializeRecipe(r));
            setNotice(res?.ok ? `已导出 ${res.path}` : res?.error || '导出失败');
          }}>导出</button>
          <button className="chip" onClick={() => setRecipes(prev => prev.filter(x => x.id !== r.id))}>删</button>
        </>}
      </div>)}
      <div className="row" style={{ marginTop: 10 }}>
        <button onClick={() => importRecipe(false)}>导入配方</button>
        <button onClick={() => importRecipe(true)}>导入 ComfyUI 工作流</button>
      </div>
    </aside>
  );

  // 底部任务带
  const taskStrip = (
    <footer className="taskstrip">
      <div className="strip-head">
        <strong>任务带</strong>
        <span className="muted">{tasks.filter(x => x.status === 'running').length} 运行 · {tasks.filter(x => x.status === 'queued').length} 排队</span>
        <button className="chip" onClick={() => setQueuePaused(!queuePaused)}>{queuePaused ? '恢复队列' : '暂停队列'}</button>
        <button className="chip" onClick={() => setTasks(prev => prev.filter(x => x.status === 'running' || x.status === 'queued'))}>清理已完成</button>
      </div>
      <div className="strip-list">
        {tasks.length === 0 && <span className="muted">暂无任务</span>}
        {tasks.slice(0, 12).map(task => <div key={task.id} className={`taskcard st-${task.status}`}>
          <div className="task-title">{task.title}</div>
          <div className="muted">{({ queued: '排队中', running: '生成中', done: '完成', failed: '失败', cancelled: '已取消', paused: '已暂停' } as any)[task.status]}
            {task.elapsedSec ? ` · ${task.elapsedSec}s` : ''}{task.seedUsed !== undefined ? ` · 种子 ${task.seedUsed}` : ''}</div>
          <div className="progress"><div style={{ width: `${task.progress}%` }} /></div>
          {task.error && <div className="issue-error">{task.error.slice(0, 120)}</div>}
          {task.log.length > 0 && <details><summary>日志</summary><div className="log">{task.log.slice(-30).join('\n')}</div></details>}
          <div className="row">
            {task.status === 'queued' && <>
              <button className="chip" onClick={() => setTasks(prev => moveTask(prev, task.id, -1))}>↑</button>
              <button className="chip" onClick={() => setTasks(prev => moveTask(prev, task.id, 1))}>↓</button>
              <button className="chip" onClick={() => setTasks(prev => transition(prev, task.id, 'paused'))}>暂停</button>
              <button className="chip" onClick={() => setTasks(prev => transition(prev, task.id, 'cancelled'))}>取消</button></>}
            {task.status === 'paused' && <button className="chip" onClick={() => setTasks(prev => transition(prev, task.id, 'queued'))}>继续</button>}
            {task.status === 'running' && <button className="chip danger" onClick={async () => {
              await api()?.cancelTask(task.id);
              setTasks(prev => transition(prev, task.id, 'cancelled'));
            }}>停止</button>}
            {(task.status === 'failed' || task.status === 'cancelled') &&
              <button className="chip" onClick={() => setTasks(prev => transition(prev, task.id, 'queued', { error: '', progress: 0 }))}>重试</button>}
            {task.output && <button className="chip" onClick={() => api()?.openFolder(task.output)}>文件夹</button>}
            {task.status === 'done' && <button className="chip" onClick={() => {
              setParams(prev => ({ ...prev, upscale: { ...prev.upscale, inputMedia: task.output } })); setPage('upscale');
            }}>送超分</button>}
          </div>
        </div>)}
      </div>
    </footer>
  );

  const nav: [Page, string][] = [['swap', L.swap], ['generate', L.generate], ['image', L.image], ['upscale', L.upscale],
    ['models', '模型库'], ['gallery', '作品库'], ['engine', '引擎硬件'], ['system', '系统扩展'], ['settings', L.settings]];
  const isWorkspace = WS_LIST.includes(page as Workspace);
  return (
    <div className="shell">
      <header className="topbar">
        <div className="brand"><span className="brand-orb" /><div>
          <strong>H3 Studio-Tela客户端</strong><span>本地创作台 · v0.2.0</span></div></div>
        <nav className="topnav">
          {nav.map(([k, label]) => <button key={k} className={page === k ? 'active' : ''}
            onClick={() => setPage(k)}>{label}</button>)}
        </nav>
        <div className="seg small">
          <button className={mode === 'beginner' ? 'active' : ''} onClick={() => setMode('beginner')}>{L.beginner}</button>
          <button className={mode === 'pro' ? 'active' : ''} onClick={() => setMode('pro')}>{L.pro}</button>
        </div>
        <select className="langsel" value={lang} onChange={e => setLang(e.target.value as Lang)}>
          <option value="zh">简体</option><option value="zh-tw">繁體</option><option value="en">EN</option>
        </select>
        <button className="chip" onClick={() => setTheme(theme === 'dark' ? 'light' : 'dark')}>{theme === 'dark' ? '浅色' : '深色'}</button>
        <span className="muted gpu-tag">{gpu ? `${gpu.name} · ${(gpu.vramTotalMb / 1024).toFixed(0)}GB` : '无 NVIDIA 显卡'}</span>
      </header>
      {notice && <div className="notice">{notice}<button className="chip" onClick={() => setNotice('')}>关闭</button></div>}
      <div className="body">
        {leftRail}
        <main className="center">
          {isWorkspace && <>{canvas}{workspaceForm}</>}
          {page === 'models' && modelsPage}
          {page === 'gallery' && <>{stage && canvas}{galleryPage}</>}
          {page === 'engine' && enginePage}
          {page === 'system' && systemPage}
          {page === 'settings' && settingsPage}
        </main>
        {isWorkspace && drawerPanel}
      </div>
      {taskStrip}
    </div>
  );
}
