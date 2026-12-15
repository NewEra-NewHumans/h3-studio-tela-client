// H3 Studio-Tela客户端 — Electron 主进程（全新自研，v0.2 安全强化）
// 职责：显卡/引擎检测、模型下载、任务子进程、画廊、MCP、自更新检查、密钥加密存储。
// 生成调用上游 tela 引擎二进制（按其许可证）；无引擎明确报错，不假装生成。
// 安全：sandbox+contextIsolation、CSP、IPC 白名单+发送者校验+参数校验、
// 引擎只允许指定二进制+argv 数组（shell:false）、下载 https 主机白名单+SHA256、
// API key safeStorage 加密、默认不联网（下载/写词/更新均用户触发）、日志脱敏、
// 删除只限模型/输出目录内、导入数据防路径穿越。
const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, session } = require('electron');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const { spawn, execFile } = require('child_process');

let win = null;
const downloads = new Map();
const running = new Map();
const send = (ev) => { if (win && !win.isDestroyed()) win.webContents.send('h3-event', ev); };
const isPortable = () => !!process.env.PORTABLE_EXECUTABLE_DIR;
const baseDir = () => isPortable() ? process.env.PORTABLE_EXECUTABLE_DIR : app.getPath('userData');
const defaultModelDir = () => path.join(baseDir(), 'models');
const defaultOutputDir = () => path.join(baseDir(), 'outputs');

// ---------- 安全工具 ----------
const ALLOWED_HOSTS = ['huggingface.co', 'hf.co', 'modelscope.cn', 'github.com', 'objects.githubusercontent.com', 'api.github.com'];
const hostAllowed = (h) => ALLOWED_HOSTS.some(a => h === a || h.endsWith('.' + a));
function redact(text) {
  return String(text)
    .replace(/(sk-[A-Za-z0-9_-]{8,})/g, 'sk-***')
    .replace(/(Bearer\s+)[A-Za-z0-9._-]+/gi, '$1***')
    .replace(/((?:api[_-]?key|token|password|secret)\s*[:=]\s*)[^\s,;]+/gi, '$1***')
    .replace(/([?&](?:token|key|signature)=)[^&\s]+/gi, '$1***');
}
const isStr = (v, max = 4000) => typeof v === 'string' && v.length <= max && !v.includes('\0');
const hasTraversal = (p) => typeof p === 'string' && p.replace(/\\/g, '/').split('/').includes('..');
function insideDir(file, dir) {
  if (!file || !dir) return false;
  try {
    const realDir = fs.realpathSync(dir);
    const realFile = fs.realpathSync(file);
    const rel = path.relative(realDir, realFile);
    return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel);
  } catch { return false; }
}
// Refuse filesystem roots / OS dirs as deletable containers (renderer-supplied dirs).
function isSafeContainerDir(dir) {
  if (!isStr(dir, 1000) || !dir) return false;
  const resolved = path.resolve(dir);
  if (resolved === path.parse(resolved).root) return false;
  const lower = resolved.toLowerCase().replace(/\\/g, '/');
  return !/(^|\/)(windows|system32|program files|program files \(x86\)|usr|etc|bin|sbin|system|library)(\/|$)/.test(lower);
}
const hasExt = (p, exts) => exts.includes(path.extname(String(p)).toLowerCase());
// IPC 白名单：只接受本窗口渲染进程、且通道在表内（handle 注册即白名单，再校验 sender）
function handle(channel, fn) {
  ipcMain.handle(channel, async (event, ...args) => {
    if (!win || event.sender !== win.webContents) throw new Error('拒绝未知来源的 IPC 调用');
    return fn(...args);
  });
}

function createWindow() {
  win = new BrowserWindow({
    width: 1500, height: 940, minWidth: 1120, minHeight: 700,
    backgroundColor: '#0d1117', title: 'H3 Studio-Tela客户端',
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true, nodeIntegration: false, sandbox: true,
      webSecurity: true, allowRunningInsecureContent: false,
    },
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e, url) => {
    const devOk = !!process.env.VITE_DEV_URL && url.startsWith('http://127.0.0.1');
    if (!url.startsWith('file://') && !devOk) e.preventDefault();
  });
  win.webContents.session.setPermissionRequestHandler((_wc, _perm, cb) => cb(false));
  // 本地模式网络守卫：渲染进程默认不联网；仅用户触发的 AI 写词（https）放行，
  // 模型下载/更新检查走主进程并各自做主机白名单校验。
  session.defaultSession.webRequest.onBeforeRequest((details, cb) => {
    const url = details.url;
    if (url.startsWith('file://') || url.startsWith('devtools://')
      || (process.env.VITE_DEV_URL && url.startsWith('http://127.0.0.1'))
      || url.startsWith('data:') || url.startsWith('blob:')) return cb({});
    return cb({ cancel: true }); // renderer never networks; AI write runs in main
  });
  const devUrl = process.env.VITE_DEV_URL;
  if (devUrl) win.loadURL(devUrl); else win.loadFile(path.join(__dirname, '..', 'dist', 'index.html'));
}

app.whenReady().then(createWindow);
app.on('window-all-closed', () => { stopMcp(); if (process.platform !== 'darwin') app.quit(); });

// ---------- 显卡 / 引擎 ----------
function queryGpus() {
  return new Promise((resolve) => {
    execFile('nvidia-smi', ['--query-gpu=index,name,memory.total,memory.used,driver_version', '--format=csv,noheader,nounits'],
      { timeout: 8000, shell: false, windowsHide: true }, (err, stdout) => {
        if (err) return resolve([]);
        resolve(String(stdout).split(/\r?\n/).map(l => l.trim()).filter(Boolean).map(line => {
          const [index, name, total, used, driver] = line.split(',').map(s => s.trim());
          return { index: Number(index) || 0, name: name || 'NVIDIA GPU', vramTotalMb: Number(total) || 0, vramUsedMb: Number(used) || 0, driver: driver || '' };
        }).filter(g => g.vramTotalMb > 0));
      });
  });
}
function engineCandidates(customPath) {
  const exe = process.platform === 'win32' ? 'tela.exe' : 'tela';
  const list = [];
  // Only a file actually named tela(.exe) may be executed; no cwd/PATH search
  // (prevents renderer pointing at arbitrary binaries / search-order hijack).
  if (customPath && isStr(customPath, 1000) && !hasTraversal(customPath)
    && path.basename(customPath).toLowerCase() === exe) list.push(customPath);
  list.push(path.join(baseDir(), 'engine', exe));
  list.push(path.join(path.dirname(process.execPath), 'engine', exe));
  return list;
}
function detectEngine(customPath) {
  return new Promise((resolve) => {
    const candidates = engineCandidates(customPath);
    const tryNext = (i) => {
      if (i >= candidates.length) return resolve({ found: false, path: '', version: '' });
      const p = candidates[i];
      execFile(p, ['--version'], { timeout: 8000, shell: false, windowsHide: true }, (err, stdout, stderr) => {
        const out = redact(String(stdout || stderr || '')).trim();
        if (!err || out) return resolve({ found: true, path: p, version: out.split(/\r?\n/)[0] || '未知版本' });
        tryNext(i + 1);
      });
    };
    tryNext(0);
  });
}

handle('system-info', async () => ({
  platform: process.platform, portable: isPortable(), version: app.getVersion(),
  modelDir: defaultModelDir(), outputDir: defaultOutputDir(),
  gpus: await queryGpus(),
  memTotalGb: Math.round(require('os').totalmem() / 1e9),
  safeStorage: safeStorage.isEncryptionAvailable(),
}));
handle('engine-detect', (customPath) => detectEngine(isStr(customPath, 1000) ? customPath : ''));
handle('gpu-monitor', async () => ({ gpus: await queryGpus(), at: Date.now() }));
handle('doctor', async (enginePath) => {
  const gpus = await queryGpus();
  const engine = await detectEngine(isStr(enginePath, 1000) ? enginePath : '');
  const checks = [
    { name: 'NVIDIA 显卡', ok: gpus.length > 0, detail: gpus.length ? gpus.map(g => `${g.name} ${(g.vramTotalMb / 1024).toFixed(0)}GB`).join('；') : '未检测到（生成需要 RTX 30/40/50 系）' },
    { name: '上游引擎', ok: engine.found, detail: engine.found ? `${engine.path}（${engine.version}）` : '未检测到 tela 引擎二进制（待接入）' },
    { name: '密钥加密存储', ok: safeStorage.isEncryptionAvailable(), detail: safeStorage.isEncryptionAvailable() ? 'safeStorage 可用' : '系统加密不可用，key 不会明文保存' },
    { name: '磁盘空间', ok: true, detail: '' },
  ];
  try {
    const st = await fs.promises.statfs(baseDir());
    const free = Math.round(st.bavail * st.bsize / 1e9);
    checks[3].detail = `可用 ${free} GB（模型建议预留 40GB+）`;
    checks[3].ok = free >= 20;
  } catch { checks[3].detail = '无法读取'; }
  return { checks, gpus, engine };
});

handle('pick-file', async (kind) => {
  const filters = {
    video: [{ name: '视频', extensions: ['mp4', 'mov', 'mkv', 'webm'] }],
    image: [{ name: '图片', extensions: ['png', 'jpg', 'jpeg', 'webp'] }],
    audio: [{ name: '音频', extensions: ['mp3', 'wav', 'm4a', 'flac'] }],
    engine: [{ name: '引擎程序', extensions: process.platform === 'win32' ? ['exe'] : ['*'] }],
    json: [{ name: 'JSON', extensions: ['json'] }],
  }[kind] || [{ name: '全部文件', extensions: ['*'] }];
  const r = await dialog.showOpenDialog(win, { properties: ['openFile'], filters });
  return r.canceled ? '' : r.filePaths[0];
});
handle('pick-dir', async () => {
  const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] });
  return r.canceled ? '' : r.filePaths[0];
});
// 导入/导出文本文件（配方/项目）：大小上限 + 内容交渲染层校验
handle('read-text-file', async (p) => {
  if (!isStr(p, 1000) || hasTraversal(p) || !hasExt(p, ['.json'])) return { ok: false, error: '只允许读取 .json 文件' };
  try {
    const st = fs.statSync(p);
    if (st.size > 5 * 1024 * 1024) return { ok: false, error: '文件超过 5MB 上限' };
    return { ok: true, text: fs.readFileSync(p, 'utf8') };
  } catch (e) { return { ok: false, error: redact(e.message || e) }; }
});
handle('save-text-file', async (defaultName, text) => {
  if (!isStr(text, 5 * 1024 * 1024)) return { ok: false, error: '内容不合法或过大' };
  const safeName = String(defaultName || 'export.json').replace(/[\\/:*?"<>|]/g, '_').slice(0, 120);
  const r = await dialog.showSaveDialog(win, { defaultPath: safeName, filters: [{ name: 'JSON', extensions: ['json'] }] });
  if (r.canceled || !r.filePath) return { ok: false, error: '已取消' };
  fs.writeFileSync(r.filePath, text, 'utf8');
  return { ok: true, path: r.filePath };
});

// ---------- 密钥 safeStorage ----------
const secretFile = () => path.join(baseDir(), 'secrets.bin');
handle('secret-set', (name, value) => {
  if (!isStr(name, 64) || !isStr(value, 2000)) return false;
  if (!safeStorage.isEncryptionAvailable()) return false; // 绝不明文落盘
  let store = {};
  try { store = JSON.parse(safeStorage.decryptString(fs.readFileSync(secretFile()))); } catch { /* new */ }
  if (value) store[name] = value; else delete store[name];
  fs.mkdirSync(baseDir(), { recursive: true, mode: 0o700 });
  fs.writeFileSync(secretFile(), safeStorage.encryptString(JSON.stringify(store)), { mode: 0o600 });
  return true;
});
// Key never leaves main process: renderer asks main to call the API.
function readSecret(name) {
  if (!safeStorage.isEncryptionAvailable()) return '';
  try { return JSON.parse(safeStorage.decryptString(fs.readFileSync(secretFile())))[name] || ''; }
  catch { return ''; }
}
handle('secret-has', (name) => !!readSecret(isStr(name, 64) ? name : ''));
handle('ai-write', (endpoint, model, system, user) => new Promise((resolve) => {
  let u; try { u = new URL(String(endpoint || '')); } catch { return resolve({ ok: false, error: '接口地址无效' }); }
  if (u.protocol !== 'https:' || u.username || u.password)
    return resolve({ ok: false, error: 'AI 接口必须 https 且不得内嵌凭据' });
  if (!isStr(model, 100) || !isStr(system, 4000) || !isStr(user, 8000))
    return resolve({ ok: false, error: '参数不合法' });
  const key = readSecret('ai-key');
  if (!key) return resolve({ ok: false, error: '未保存 API key' });
  const body = JSON.stringify({ model, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] });
  const req = https.request(new URL('/chat/completions', u.origin + u.pathname.replace(/\/$/, '') + '/'),
    { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}`, 'Content-Length': Buffer.byteLength(body) } },
    (res) => {
      let data = '';
      res.on('data', c => { data += c; if (data.length > 2e6) req.destroy(); });
      res.on('end', () => {
        try {
          const j = JSON.parse(data);
          const text = j?.choices?.[0]?.message?.content;
          if (res.statusCode !== 200 || !text) return resolve({ ok: false, error: redact(j?.error?.message || `HTTP ${res.statusCode}`) });
          resolve({ ok: true, text: String(text).trim().slice(0, 8000) });
        } catch { resolve({ ok: false, error: '接口响应解析失败' }); }
      });
    });
  req.on('error', (e) => resolve({ ok: false, error: redact(e.message || e) }));
  req.setTimeout(60000, () => req.destroy(new Error('超时')));
  req.end(body);
}));

// ---------- 模型管家 ----------
function scanDirFor(dir, fileName) {
  if (!dir || !isStr(dir, 1000) || /[\\/]/.test(fileName)) return '';
  const direct = path.join(dir, fileName);
  if (fs.existsSync(direct)) return direct;
  try {
    for (const sub of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!sub.isDirectory()) continue;
      const p1 = path.join(dir, sub.name, fileName);
      if (fs.existsSync(p1)) return p1;
      try {
        for (const sub2 of fs.readdirSync(path.join(dir, sub.name), { withFileTypes: true })) {
          if (!sub2.isDirectory()) continue;
          const p2 = path.join(dir, sub.name, sub2.name, fileName);
          if (fs.existsSync(p2)) return p2;
        }
      } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  return '';
}
handle('models-scan', (catalog, modelDir, comfyDir, extraDirs) => {
  if (!Array.isArray(catalog) || catalog.length > 200) return [];
  const dir = isStr(modelDir, 1000) && modelDir ? modelDir : defaultModelDir();
  const extras = Array.isArray(extraDirs) ? extraDirs.filter(d => isStr(d, 1000)).slice(0, 8) : [];
  return catalog.map(m => {
    const fileName = String(m.fileName || '');
    let localPath = scanDirFor(dir, fileName) || scanDirFor(comfyDir, fileName);
    for (const d of extras) { if (localPath) break; localPath = scanDirFor(d, fileName); }
    const part = path.join(dir, fileName + '.part');
    return { ...m, installed: !!localPath, localPath, partialBytes: fs.existsSync(part) ? fs.statSync(part).size : 0 };
  });
});
handle('disk-space', async (dir) => {
  try {
    const st = await fs.promises.statfs(isStr(dir, 1000) && dir ? dir : baseDir());
    return { freeGb: Math.round(st.bavail * st.bsize / 1e9 * 10) / 10, totalGb: Math.round(st.blocks * st.bsize / 1e9 * 10) / 10 };
  } catch { return { freeGb: -1, totalGb: -1 }; }
});
function downloadModel(model, modelDir) {
  return new Promise((resolve) => {
    if (!model || !isStr(model.fileName, 200) || /[\\/]/.test(model.fileName))
      return resolve({ ok: false, error: '模型条目不合法' });
    if (!model.url) return resolve({ ok: false, error: '该模型未内置直链：请按引擎官方源下载后放入模型目录，或关联 ComfyUI 目录复用' });
    if (!/^[a-f0-9]{64}$/i.test(String(model.sha256 || '')))
      return resolve({ ok: false, error: '拒绝无 SHA256 pin 的下载（防供应链篡改）' });
    const maxBytes = Math.ceil((Number(model.sizeGb) || 1) * 1.3e9) + 1e8;
    fs.mkdirSync(modelDir, { recursive: true });
    const dest = path.join(modelDir, model.fileName);
    const part = dest + '.part';
    let offset = fs.existsSync(part) ? fs.statSync(part).size : 0;
    const attempt = (url, redirects) => {
      let u; try { u = new URL(url); } catch { return resolve({ ok: false, error: '下载地址无效' }); }
      if (u.protocol !== 'https:' || !hostAllowed(u.hostname))
        return resolve({ ok: false, error: `拒绝非白名单下载主机：${u.hostname}` });
      const headers = offset > 0 ? { Range: `bytes=${offset}-` } : {};
      const req = https.get(u, { headers }, (res) => {
        if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location) {
          res.resume();
          if (redirects > 6) return resolve({ ok: false, error: '重定向过多' });
          return attempt(new URL(res.headers.location, u).toString(), redirects + 1);
        }
        if (res.statusCode === 416) { try { fs.unlinkSync(part); } catch {} offset = 0; return attempt(url, redirects); }
        if (res.statusCode !== 200 && res.statusCode !== 206) { res.resume(); return resolve({ ok: false, error: `下载失败 HTTP ${res.statusCode}` }); }
        if (res.statusCode === 200) offset = 0;
        const total = offset + Number(res.headers['content-length'] || 0);
        const file = fs.createWriteStream(part, { flags: offset > 0 ? 'a' : 'w' });
        downloads.set(model.id, { req, file });
        let received = offset; let lastSent = 0;
        res.on('data', (chunk) => {
          received += chunk.length;
          if (received > maxBytes) { req.destroy(); file.close(); try { fs.unlinkSync(part); } catch {}
            return resolve({ ok: false, error: '下载超过预期大小上限，已中止并清理' }); }
          const now = Date.now();
          if (now - lastSent > 300) { lastSent = now; send({ type: 'model-progress', id: model.id, received, total }); }
        });
        res.pipe(file);
        file.on('finish', () => {
          downloads.delete(model.id);
          if (model.sha256) {
            const hash = crypto.createHash('sha256');
            const rs = fs.createReadStream(part);
            rs.on('data', d => hash.update(d));
            rs.on('end', () => {
              if (hash.digest('hex') !== String(model.sha256).toLowerCase()) {
                try { fs.unlinkSync(part); } catch {}
                return resolve({ ok: false, error: 'SHA256 校验失败，已删除坏文件请重试' });
              }
              fs.renameSync(part, dest); resolve({ ok: true, path: dest });
            });
          } else { fs.renameSync(part, dest); resolve({ ok: true, path: dest }); }
        });
        file.on('error', (e) => resolve({ ok: false, error: redact(e.message || e) }));
      });
      req.on('error', (e) => resolve({ ok: false, error: redact(e.message || e) }));
    };
    attempt(model.url, 0);
  });
}
handle('model-download', (model, modelDir) =>
  downloadModel(model, isStr(modelDir, 1000) && modelDir ? modelDir : defaultModelDir()));
handle('model-download-cancel', (id) => {
  const d = downloads.get(id);
  if (d) { try { d.req.destroy(); d.file.close(); } catch {} downloads.delete(id); return true; }
  return false;
});
handle('model-delete', (p, modelDir) => {
  // 只允许删模型目录（含 ComfyUI 关联目录由渲染层传 modelDir 校验）内的文件
  const dir = isStr(modelDir, 1000) && modelDir ? modelDir : defaultModelDir();
  if (!isStr(p, 1000) || !isSafeContainerDir(dir) || !insideDir(p, dir)
    || !hasExt(p, ['.safetensors', '.bin', '.pt', '.pth', '.onnx', '.gguf', '.part'])) return false;
  try { fs.unlinkSync(p); return true; } catch { return false; }
});
handle('env-repair', async () => ({
  ok: false,
  error: '待接入：CUDA 运行库/FFmpeg 一键修复需按上游官方源 pin 下载地址与 SHA256 后启用；当前请按引擎官方包手动放置，模型管家会自动扫描识别。',
}));
handle('quantize', async () => ({
  ok: false,
  error: '待接入：INT4 量化工具需上游引擎量化子命令联调后启用（接口已预留）。',
}));

// ---------- 任务执行 ----------
handle('task-run', async (task) => {
  if (!task || !isStr(task.id, 64) || !Array.isArray(task.args) || task.args.length > 200
    || !task.args.every(a => isStr(a, 4000)))
    return { ok: false, error: '任务参数不合法，已拒绝' };
  if (!isStr(task.outputPath, 1000) || hasTraversal(task.outputPath)
    || !hasExt(task.outputPath, ['.mp4', '.mov', '.webm', '.png', '.jpg', '.jpeg', '.webp']))
    return { ok: false, error: '输出路径不合法，已拒绝' };
  const outDir = isStr(task.outputDir, 1000) && task.outputDir ? task.outputDir : defaultOutputDir();
  fs.mkdirSync(outDir, { recursive: true });
  if (!isSafeContainerDir(outDir) || !insideDir(path.dirname(task.outputPath) === outDir ? task.outputPath : task.outputPath, outDir)
    && path.resolve(path.dirname(task.outputPath)) !== path.resolve(outDir))
    return { ok: false, error: '输出必须位于输出目录内，已拒绝' };
  const ALLOWED_FLAGS = new Set(['--mode','--model-dir','--model','--precision','--device','--prompt','--negative-prompt','--ref-video','--ref-image','--ref-audio','--first-frame','--last-frame','--input','--mask','--inpaint-strength','--dub-audio','--continue-frames','--color-transfer','--detect-cuts','--window-segments','--window-overlap-sec','--storyboard-json','--refmod','--width','--height','--frames','--fps','--steps','--cfg','--seed','--sampler','--scheduler','--sigma-knots','--lora','--lora-strength','--lora-mount','--controlnet','--control-strength','--steering','--guidance','--slg','--attention','--vae-decode','--crf','--pixel-format','--cuda-graph','--upscale-factor','--upscale-model','--selflift','--chain-upscale','--vram-strategy','--vram-budget-gb','--host-ram-budget-gb','--spill-dir','--block-stream','--output']);
  for (const a of task.args) if (a.startsWith('--') && !ALLOWED_FLAGS.has(a))
    return { ok: false, error: `不允许的引擎参数：${a}` };
  const engine = await detectEngine(isStr(task.enginePath, 1000) ? task.enginePath : '');
  if (!engine.found) return { ok: false, error: '未检测到上游引擎二进制，生成待接入：请先在「引擎」页下载或指定 tela 引擎路径' };
  fs.mkdirSync(path.dirname(task.outputPath), { recursive: true });
  return new Promise((resolve) => {
    const child = spawn(engine.path, task.args, { shell: false, windowsHide: true });
    running.set(task.id, child);
    let tail = '';
    const onData = (buf) => {
      const text = redact(buf.toString());
      tail = (tail + text).slice(-4000);
      for (const line of text.split(/\r?\n/).filter(Boolean)) send({ type: 'task-log', id: task.id, line });
    };
    child.stdout.on('data', onData);
    child.stderr.on('data', onData);
    child.on('error', (e) => { running.delete(task.id); resolve({ ok: false, error: redact(e.message || e) }); });
    child.on('close', (code) => {
      running.delete(task.id);
      if (code === 0 && fs.existsSync(task.outputPath)) {
        // 写 .meta.json 供画廊参数复用（脱敏后）
        try {
          fs.writeFileSync(task.outputPath + '.meta.json',
            JSON.stringify({ taskId: task.id, args: task.args.map(a => redact(a)), finishedAt: Date.now() }, null, 2));
        } catch { /* ignore */ }
        resolve({ ok: true, output: task.outputPath });
      } else resolve({ ok: false, error: `引擎退出码 ${code}。日志尾部：${tail.slice(-600)}` });
    });
  });
});
handle('task-cancel', (id) => {
  const child = running.get(id);
  if (child) { try { child.kill(); } catch {} running.delete(id); return true; }
  return false;
});

// ---------- 画廊 ----------
handle('gallery-list', (dir) => {
  const d = isStr(dir, 1000) && dir ? dir : defaultOutputDir();
  try {
    return fs.readdirSync(d).filter(f => /\.(mp4|mov|webm|png|jpg|jpeg|webp)$/i.test(f))
      .map(f => {
        const p = path.join(d, f); const st = fs.statSync(p);
        let meta = null;
        try { meta = JSON.parse(fs.readFileSync(p + '.meta.json', 'utf8')); } catch { /* none */ }
        return { name: f, path: p, sizeMb: Math.round(st.size / 1e5) / 10, mtime: st.mtimeMs,
          kind: /\.(png|jpg|jpeg|webp)$/i.test(f) ? 'image' : 'video', meta };
      })
      .sort((a, b) => b.mtime - a.mtime);
  } catch { return []; }
});
handle('gallery-delete', (p, dir) => {
  const d = isStr(dir, 1000) && dir ? dir : defaultOutputDir();
  if (!isStr(p, 1000) || !isSafeContainerDir(d) || !insideDir(p, d)
    || !hasExt(p, ['.mp4', '.mov', '.webm', '.png', '.jpg', '.jpeg', '.webp', '.json'])) return false;
  try { fs.unlinkSync(p); try { fs.unlinkSync(p + '.meta.json'); } catch {} return true; } catch { return false; }
});
handle('gallery-hash', (p, dir) => {
  const d = isStr(dir, 1000) && dir ? dir : defaultOutputDir();
  if (!isStr(p, 1000) || !insideDir(p, d)) return '';
  return new Promise((resolve) => {
    const hash = crypto.createHash('sha256');
    const rs = fs.createReadStream(p);
    rs.on('data', c => hash.update(c));
    rs.on('end', () => resolve(hash.digest('hex')));
    rs.on('error', () => resolve(''));
  });
});
handle('gallery-orphans', (dir) => {
  const d = isStr(dir, 1000) && dir ? dir : defaultOutputDir();
  try {
    const files = fs.readdirSync(d);
    const media = new Set(files.filter(f => /\.(mp4|mov|webm|png|jpg|jpeg|webp)$/i.test(f)));
    const orphans = files.filter(f => f.endsWith('.meta.json') && !media.has(f.slice(0, -10)))
      .map(f => path.join(d, f));
    return orphans;
  } catch { return []; }
});
handle('open-folder', (p) => {
  if (isStr(p, 1000) && p && fs.existsSync(p)) shell.showItemInFolder(p);
  else shell.openPath(defaultOutputDir());
  return true;
});

// ---------- 自更新检查（用户触发，只查不自动装） ----------
handle('update-check', (repo) => new Promise((resolve) => {
  const slug = 'NewEra-NewHumans/h3-studio-tela-client'; // fixed: renderer cannot redirect update check
  const req = https.get(`https://api.github.com/repos/${slug}/releases/latest`,
    { headers: { 'User-Agent': 'H3-Studio-Client', Accept: 'application/vnd.github+json' } }, (res) => {
      let body = '';
      res.on('data', c => { body += c; if (body.length > 1e6) req.destroy(); });
      res.on('end', () => {
        try {
          const data = JSON.parse(body);
          if (res.statusCode !== 200) return resolve({ ok: false, error: `检查失败 HTTP ${res.statusCode}（仓库可能暂无 Release）` });
          resolve({ ok: true, latest: data.tag_name || '', current: 'v' + app.getVersion(),
            url: data.html_url || '', notes: String(data.body || '').slice(0, 2000) });
        } catch { resolve({ ok: false, error: '更新信息解析失败' }); }
      });
    });
  req.on('error', (e) => resolve({ ok: false, error: redact(e.message || e) }));
  req.setTimeout(15000, () => req.destroy(new Error('超时')));
}));

// ---------- MCP Server（本机回环 + 令牌，默认关） ----------
let mcpServer = null;
let mcpToken = '';
const mcpInbox = []; // 外部 AI 提交的任务，渲染层拉取入队
function stopMcp() { if (mcpServer) { try { mcpServer.close(); } catch {} mcpServer = null; } }
handle('mcp-start', (port) => new Promise((resolve) => {
  stopMcp();
  mcpToken = crypto.randomBytes(24).toString('hex');
  const listenPort = Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : 8765;
  mcpServer = http.createServer((req, res) => {
    const reply = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
    const host = String(req.headers.host || '');
    if (!/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return reply(403, { error: 'bad host' });
    const given = Buffer.from(String(req.headers.authorization || ''));
    const expect = Buffer.from(`Bearer ${mcpToken}`);
    if (given.length !== expect.length || !crypto.timingSafeEqual(given, expect)) return reply(401, { error: 'unauthorized' });
    if (req.method !== 'POST') return reply(405, { error: 'method not allowed' });
    let body = '';
    req.on('data', c => { body += c; if (body.length > 1e6) req.destroy(); });
    req.on('end', () => {
      let msg; try { msg = JSON.parse(body); } catch { return reply(400, { error: 'bad json' }); }
      const id = msg.id ?? null;
      const tools = [
        { name: 'h3_generate', description: '提交视频生成任务到 H3 Studio-Tela客户端队列', inputSchema: { type: 'object', properties: { prompt: { type: 'string' }, workspace: { type: 'string', enum: ['swap', 'generate', 'image', 'upscale'] } }, required: ['prompt'] } },
        { name: 'h3_status', description: '查询待入队任务数', inputSchema: { type: 'object', properties: {} } },
      ];
      if (msg.method === 'tools/list') return reply(200, { jsonrpc: '2.0', id, result: { tools } });
      if (msg.method === 'tools/call') {
        const name = msg.params?.name; const args = msg.params?.arguments || {};
        if (name === 'h3_generate') {
          if (!isStr(args.prompt, 4000) || !args.prompt.trim())
            return reply(200, { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: 'prompt 不能为空' }], isError: true } });
          const ws = ['swap', 'generate', 'image', 'upscale'].includes(args.workspace) ? args.workspace : 'generate';
          if (mcpInbox.length >= 50) return reply(429, { error: 'inbox full' });
          mcpInbox.push({ workspace: ws, prompt: args.prompt, at: Date.now() });
          send({ type: 'mcp-task', workspace: ws, prompt: args.prompt });
          return reply(200, { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: '已提交到客户端队列（需引擎与模型就绪后在界面确认生成）' }] } });
        }
        if (name === 'h3_status')
          return reply(200, { jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: `待入队 ${mcpInbox.length} 个` }] } });
        return reply(200, { jsonrpc: '2.0', id, error: { code: -32601, message: 'unknown tool' } });
      }
      return reply(200, { jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found' } });
    });
  });
  mcpServer.on('error', (e) => resolve({ ok: false, error: redact(e.message || e) }));
  mcpServer.listen(listenPort, '127.0.0.1', () =>
    resolve({ ok: true, url: `http://127.0.0.1:${listenPort}/mcp`, token: mcpToken }));
}));
handle('mcp-stop', () => { stopMcp(); return true; });
handle('mcp-inbox', () => mcpInbox.splice(0, mcpInbox.length));
