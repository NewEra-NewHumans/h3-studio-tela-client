// H3 Studio-Tela客户端 v0.3 主进程功能模块（全新自研）
// 全量日志 / 媒体探测与去重 / 非 ASCII 路径中转 / FFmpeg 末帧·拆分·拼接 /
// LLM 模型列表与连通测试 / 多源并发分片下载 / 自更新下载 / MCP 11 工具。
// 安全延续 v0.2.1：IPC 白名单+发送者校验（handle 注入）、argv 数组调用、
// 下载 https 主机白名单+SHA256 pin、删除/输出目录限定、日志脱敏、
// MCP 默认仅回环+令牌（局域网须用户显式开启）、不透明媒体 ID 不暴露路径。
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const http = require('http');
const https = require('https');
const { execFile } = require('child_process');

function register(ctx) {
  const { handle, send, baseDir, redact, isStr, hostAllowed, insideDir,
    isSafeContainerDir, hasExt, hasTraversal, readSecret,
    defaultOutputDir, defaultModelDir, app, shell } = ctx;

  // ---------- 全量日志（环形缓冲 + 流式事件，全部脱敏） ----------
  const logEntries = [];
  let logSeq = 0;
  function logLine(level, source, text) {
    const entry = { seq: ++logSeq, at: Date.now(), level, source, text: redact(String(text)).slice(0, 2000) };
    logEntries.push(entry);
    if (logEntries.length > 2000) logEntries.splice(0, logEntries.length - 2000);
    send({ type: 'log', entry });
    return entry;
  }
  handle('logs-list', (sinceSeq) => logEntries.filter(e => e.seq > (Number(sinceSeq) || 0)));
  handle('logs-clear', () => { logEntries.length = 0; logLine('info', 'logs', '日志已清空'); return true; });
  handle('logs-append', (level, source, text) => {
    if (!isStr(text, 2000)) return false;
    logLine(['info', 'warn', 'error'].includes(level) ? level : 'info',
      isStr(source, 32) ? source : 'ui', text);
    return true;
  });

  // ---------- 媒体探测（自研解析 PNG/JPEG+EXIF/WebP/GIF/BMP/MP4 tkhd） ----------
  const MEDIA_EXTS = ['.png', '.jpg', '.jpeg', '.webp', '.gif', '.bmp', '.mp4', '.mov', '.webm', '.mkv', '.mp3', '.wav', '.m4a', '.flac'];
  const u16be = (b, o) => (b[o] << 8) | b[o + 1];
  const u32be = (b, o) => ((b[o] << 24) | (b[o + 1] << 16) | (b[o + 2] << 8) | b[o + 3]) >>> 0;
  const u16le = (b, o) => b[o] | (b[o + 1] << 8);
  const u32le = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
  function exifOrientation(b, app1) {
    try {
      if (b.toString('ascii', app1, app1 + 4) !== 'Exif') return 1;
      const tiff = app1 + 6;
      const le = b[tiff] === 0x49 && b[tiff + 1] === 0x49;
      const u16 = le ? (o) => u16le(b, o) : (o) => u16be(b, o);
      const u32 = le ? (o) => u32le(b, o) : (o) => u32be(b, o);
      const ifd = tiff + u32(tiff + 4);
      const count = u16(ifd);
      for (let i = 0; i < count; i++) {
        const e = ifd + 2 + i * 12;
        if (u16(e) === 0x0112) { const v = u16(e + 8); return v >= 1 && v <= 8 ? v : 1; }
      }
    } catch { /* malformed */ }
    return 1;
  }
  function probeBytes(b) {
    const done = (kind, w, h, orientation = 1) => ({ kind, width: w, height: h, orientation,
      displayWidth: orientation >= 5 ? h : w, displayHeight: orientation >= 5 ? w : h });
    if (b.length >= 24 && b[0] === 0x89 && b[1] === 0x50) return done('png', u32be(b, 16), u32be(b, 20));
    if (b.length >= 10 && b.toString('ascii', 0, 3) === 'GIF') return done('gif', u16le(b, 6), u16le(b, 8));
    if (b.length >= 30 && b.toString('ascii', 0, 4) === 'RIFF' && b.toString('ascii', 8, 12) === 'WEBP') {
      const fmt = b.toString('ascii', 12, 16);
      if (fmt === 'VP8X') return done('webp', 1 + (b[24] | (b[25] << 8) | (b[26] << 16)), 1 + (b[27] | (b[28] << 8) | (b[29] << 16)));
      if (fmt === 'VP8L') { const bits = u32le(b, 21); return done('webp', (bits & 0x3fff) + 1, ((bits >> 14) & 0x3fff) + 1); }
      if (fmt === 'VP8 ') return done('webp', u16le(b, 26) & 0x3fff, u16le(b, 28) & 0x3fff);
      return done('webp', 0, 0);
    }
    if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
      let o = 2; let orientation = 1;
      while (o + 4 <= b.length) {
        if (b[o] !== 0xff) break;
        const marker = b[o + 1];
        if (marker === 0xd9 || marker === 0xda) break;
        const len = u16be(b, o + 2);
        if (marker === 0xe1) orientation = exifOrientation(b, o + 4);
        if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc)
          return done('jpeg', u16be(b, o + 7), u16be(b, o + 5), orientation);
        o += 2 + len;
      }
      return done('jpeg', 0, 0, orientation);
    }
    if (b.length >= 26 && b[0] === 0x42 && b[1] === 0x4d)
      return done('bmp', Math.abs(u32le(b, 18) | 0), Math.abs(u32le(b, 22) | 0));
    if (b.length >= 12 && b.toString('ascii', 4, 8) === 'ftyp') {
      const walk = (start, end, depth) => {
        let o = start;
        while (o + 8 <= end && o + 8 <= b.length) {
          let size = u32be(b, o);
          const type = b.toString('ascii', o + 4, o + 8);
          let header = 8;
          if (size === 1) { size = u32be(b, o + 12); header = 16; }
          if (size === 0) size = end - o;
          if (size < header) break;
          if (type === 'tkhd' && o + size <= b.length) {
            const w = u32be(b, o + size - 8) / 65536;
            const h = u32be(b, o + size - 4) / 65536;
            if (w > 0 && h > 0) return done('mp4', Math.round(w), Math.round(h));
          }
          if (['moov', 'trak', 'mdia'].includes(type) && depth < 5) {
            const r = walk(o + header, Math.min(o + size, end), depth + 1);
            if (r) return r;
          }
          o += size;
        }
        return null;
      };
      return walk(0, b.length, 0) || done('mp4', 0, 0);
    }
    return null;
  }
  function readHead(p, bytes = 4 * 1024 * 1024) {
    const fd = fs.openSync(p, 'r');
    try {
      const buf = Buffer.alloc(bytes);
      const n = fs.readSync(fd, buf, 0, bytes, 0);
      return buf.slice(0, n);
    } finally { fs.closeSync(fd); }
  }
  const validMediaPath = (p) => isStr(p, 1000) && !hasTraversal(p) && hasExt(p, MEDIA_EXTS) && fs.existsSync(p);
  handle('media-probe', (p) => {
    if (!validMediaPath(p)) return { ok: false, error: '媒体文件不合法或不存在' };
    try {
      const st = fs.statSync(p);
      const probe = probeBytes(readHead(p));
      return { ok: true, sizeBytes: st.size, probe: probe || { kind: path.extname(p).slice(1), width: 0, height: 0, orientation: 1, displayWidth: 0, displayHeight: 0 } };
    } catch (e) { return { ok: false, error: redact(e.message || e) }; }
  });
  const sha256File = (p) => new Promise((resolve) => {
    const hash = crypto.createHash('sha256');
    const rs = fs.createReadStream(p);
    rs.on('data', c => hash.update(c));
    rs.on('end', () => resolve(hash.digest('hex')));
    rs.on('error', () => resolve(''));
  });
  handle('media-hash', async (p) => {
    if (!validMediaPath(p)) return '';
    return sha256File(p);
  });
  // 非 ASCII 路径安全中转：复制到 ASCII 临时目录，引擎只接触中转路径。
  const isAscii = (s) => /^[\x20-\x7e]*$/.test(s);
  handle('stage-media', async (paths) => {
    if (!Array.isArray(paths) || paths.length > 64) return { ok: false, error: '路径列表不合法', map: {} };
    const staging = path.join(baseDir(), 'staging');
    fs.mkdirSync(staging, { recursive: true });
    const map = {};
    for (const p of paths) {
      if (!isStr(p, 1000) || isAscii(p)) continue;
      if (!validMediaPath(p) && !hasExt(p, ['.safetensors', '.bin', '.pt', '.pth', '.onnx', '.gguf'])) {
        logLine('warn', 'staging', `跳过无法中转的路径：${p}`);
        continue;
      }
      try {
        const st = fs.statSync(p);
        const tag = crypto.createHash('sha256').update(`${p}:${st.size}:${st.mtimeMs}`).digest('hex').slice(0, 10);
        const ext = path.extname(p).toLowerCase();
        const stem = path.basename(p, ext).replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'media';
        const dest = path.join(staging, `${stem}-${tag}${ext}`);
        if (!fs.existsSync(dest) || fs.statSync(dest).size !== st.size) fs.copyFileSync(p, dest);
        map[p] = dest;
      } catch (e) { logLine('error', 'staging', `中转失败 ${p}：${e.message || e}`); }
    }
    if (Object.keys(map).length) logLine('info', 'staging', `已中转 ${Object.keys(map).length} 个非 ASCII 路径素材到 ASCII 临时目录`);
    return { ok: true, map };
  });

  // ---------- FFmpeg：末帧提取 / 故事板拆分 / 无损拼接 ----------
  function ffmpegCandidates() {
    const exe = process.platform === 'win32' ? 'ffmpeg.exe' : 'ffmpeg';
    return [path.join(baseDir(), 'engine', exe), path.join(baseDir(), exe),
      path.join(path.dirname(process.execPath), 'engine', exe), exe];
  }
  function detectFfmpeg() {
    return new Promise((resolve) => {
      const list = ffmpegCandidates();
      const tryNext = (i) => {
        if (i >= list.length) return resolve({ found: false, path: '', version: '' });
        execFile(list[i], ['-version'], { timeout: 8000, shell: false, windowsHide: true }, (err, stdout) => {
          const out = String(stdout || '').split(/\r?\n/)[0];
          if (!err && out) return resolve({ found: true, path: list[i], version: out.slice(0, 120) });
          tryNext(i + 1);
        });
      };
      tryNext(0);
    });
  }
  handle('ffmpeg-info', () => detectFfmpeg());
  function runFfmpeg(args, timeoutMs = 300000) {
    return detectFfmpeg().then(ff => new Promise((resolve) => {
      if (!ff.found) return resolve({ ok: false, error: '未检测到 FFmpeg：请把 ffmpeg 放到软件 engine 文件夹或加入系统 PATH 后重试（该功能待 FFmpeg 就绪）' });
      execFile(ff.path, args, { timeout: timeoutMs, shell: false, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
        (err, stdout, stderr) => {
          if (err) {
            logLine('error', 'ffmpeg', String(stderr || err.message).slice(-800));
            return resolve({ ok: false, error: `FFmpeg 执行失败：${redact(String(stderr || err.message)).slice(-400)}` });
          }
          resolve({ ok: true });
        });
    }));
  }
  async function extractLastFrame(inputPath, outPath) {
    // -sseof 从文件尾部定位，取最后一帧；失败时退回 -ss 0 全片扫描取末帧。
    let r = await runFfmpeg(['-y', '-sseof', '-0.5', '-i', inputPath, '-frames:v', '1', '-q:v', '2', outPath]);
    if (!r.ok || !fs.existsSync(outPath))
      r = await runFfmpeg(['-y', '-i', inputPath, '-vf', 'select=eq(n\\,0)', '-frames:v', '1', outPath]);
    return r.ok && fs.existsSync(outPath) ? { ok: true, path: outPath } : { ok: false, error: r.error || '末帧提取失败' };
  }
  handle('gallery-last-frame', async (p, dir) => {
    const d = isStr(dir, 1000) && dir ? dir : defaultOutputDir();
    if (!isStr(p, 1000) || !isSafeContainerDir(d) || !insideDir(p, d) || !hasExt(p, ['.mp4', '.mov', '.webm']))
      return { ok: false, error: '只允许提取输出目录内视频的末帧' };
    const out = path.join(d, `${path.basename(p, path.extname(p))}-lastframe-${Date.now().toString(36)}.png`);
    const r = await extractLastFrame(p, out);
    if (r.ok) logLine('info', 'ffmpeg', `末帧已提取：${path.basename(out)}`);
    return r;
  });
  handle('video-split', async (p, dir, segments) => {
    const d = isStr(dir, 1000) && dir ? dir : defaultOutputDir();
    if (!isStr(p, 1000) || !isSafeContainerDir(d) || !insideDir(p, d) || !hasExt(p, ['.mp4', '.mov', '.webm']))
      return { ok: false, error: '只允许拆分输出目录内视频' };
    if (!Array.isArray(segments) || !segments.length || segments.length > 64)
      return { ok: false, error: '拆分段数不合法（1–64）' };
    const stamp = Date.now().toString(36);
    const outputs = [];
    for (let i = 0; i < segments.length; i++) {
      const s = segments[i];
      const start = Number(s?.startSec); const end = Number(s?.endSec);
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end <= start || end > 86400)
        return { ok: false, error: `第 ${i + 1} 段时间不合法` };
      const out = path.join(d, `shot-${stamp}-${String(i + 1).padStart(2, '0')}.mp4`);
      // 无损拆分（-c copy，按关键帧对齐，切点可能吸附到最近关键帧）
      const r = await runFfmpeg(['-y', '-ss', String(start), '-to', String(end), '-i', p, '-c', 'copy', out]);
      if (!r.ok) return { ok: false, error: r.error, outputs };
      outputs.push(out);
    }
    logLine('info', 'ffmpeg', `故事板拆分完成：${outputs.length} 段`);
    return { ok: true, outputs };
  });
  handle('video-concat', async (paths, dir) => {
    const d = isStr(dir, 1000) && dir ? dir : defaultOutputDir();
    if (!Array.isArray(paths) || paths.length < 2 || paths.length > 64)
      return { ok: false, error: '拼接需要 2–64 个视频' };
    for (const p of paths)
      if (!isStr(p, 1000) || !isSafeContainerDir(d) || !insideDir(p, d) || !hasExt(p, ['.mp4', '.mov', '.webm']))
        return { ok: false, error: '只允许拼接输出目录内视频' };
    const staging = path.join(baseDir(), 'staging');
    fs.mkdirSync(staging, { recursive: true });
    const listFile = path.join(staging, `concat-${Date.now().toString(36)}.txt`);
    fs.writeFileSync(listFile, paths.map(p => `file '${p.replace(/'/g, "'\\''")}'`).join('\n') + '\n', 'utf8');
    const out = path.join(d, `concat-${Date.now().toString(36)}.mp4`);
    const r = await runFfmpeg(['-y', '-f', 'concat', '-safe', '0', '-i', listFile, '-c', 'copy', out]);
    try { fs.unlinkSync(listFile); } catch { /* ignore */ }
    if (r.ok) logLine('info', 'ffmpeg', `无损拼接完成：${paths.length} 段 → ${path.basename(out)}`);
    return r.ok ? { ok: true, path: out } : r;
  });

  // ---------- LLM 模型列表拉取 + 连通测试（key 只在主进程） ----------
  function llmBase(endpoint) {
    let u; try { u = new URL(String(endpoint || '')); } catch { return null; }
    if (u.protocol !== 'https:' || u.username || u.password) return null;
    return u.origin + u.pathname.replace(/\/$/, '');
  }
  function llmGetModels(endpoint) {
    return new Promise((resolve) => {
      const base = llmBase(endpoint);
      if (!base) return resolve({ ok: false, error: '接口地址必须 https 且不得内嵌凭据' });
      const key = readSecret('ai-key');
      if (!key) return resolve({ ok: false, error: '未保存 API key（设置页填写后加密存储）' });
      const started = Date.now();
      const req = https.get(`${base}/models`, { headers: { Authorization: `Bearer ${key}` } }, (res) => {
        let data = '';
        res.on('data', c => { data += c; if (data.length > 2e6) req.destroy(); });
        res.on('end', () => {
          try {
            const j = JSON.parse(data);
            if (res.statusCode !== 200)
              return resolve({ ok: false, error: redact(j?.error?.message || `HTTP ${res.statusCode}`) });
            const models = (Array.isArray(j.data) ? j.data : [])
              .map(m => String(m?.id || '')).filter(Boolean).slice(0, 200);
            resolve({ ok: true, models, latencyMs: Date.now() - started });
          } catch { resolve({ ok: false, error: '模型列表响应解析失败' }); }
        });
      });
      req.on('error', (e) => resolve({ ok: false, error: redact(e.message || e) }));
      req.setTimeout(30000, () => req.destroy(new Error('超时')));
    });
  }
  handle('ai-models', (endpoint) => llmGetModels(endpoint));
  handle('ai-test', async (endpoint, model) => {
    const r = await llmGetModels(endpoint);
    if (!r.ok) return r;
    const has = !model || r.models.includes(String(model));
    logLine(has ? 'info' : 'warn', 'llm', `连通测试 ${r.latencyMs}ms，模型 ${r.models.length} 个${model ? `，所选模型${has ? '可用' : '不在列表'}` : ''}`);
    return { ok: true, latencyMs: r.latencyMs, modelCount: r.models.length, modelAvailable: has, models: r.models };
  });

  // ---------- 多源并发分片下载（断点续传 + SHA256 校验） ----------
  const downloads = new Map(); // id -> { reqs:Set, cancelled }
  function httpsGetFollow(url, headers, redirects, cb) {
    let u; try { u = new URL(url); } catch { return cb(new Error('下载地址无效')); }
    if (u.protocol !== 'https:' || !hostAllowed(u.hostname))
      return cb(new Error(`拒绝非白名单下载主机：${u.hostname}`));
    const req = https.get(u, { headers }, (res) => {
      if ([301, 302, 307, 308].includes(res.statusCode) && res.headers.location) {
        res.resume();
        if (redirects > 6) return cb(new Error('重定向过多'));
        return httpsGetFollow(new URL(res.headers.location, u).toString(), headers, redirects + 1, cb);
      }
      cb(null, res, req, u.toString());
    });
    req.on('error', (e) => cb(e));
    return req;
  }
  function probeDownload(url) {
    return new Promise((resolve) => {
      httpsGetFollow(url, { Range: 'bytes=0-0' }, 0, (err, res, req, finalUrl) => {
        if (err) return resolve({ ok: false, error: redact(err.message || err) });
        res.resume();
        if (res.statusCode === 206) {
          const m = String(res.headers['content-range'] || '').match(/\/(\d+)\s*$/);
          return resolve({ ok: true, finalUrl, total: m ? Number(m[1]) : 0, ranged: true });
        }
        if (res.statusCode === 200)
          return resolve({ ok: true, finalUrl, total: Number(res.headers['content-length'] || 0), ranged: false });
        resolve({ ok: false, error: `下载探测失败 HTTP ${res.statusCode}` });
      });
    });
  }
  function planChunks(total, concurrency) {
    const minChunk = 4 * 1024 * 1024;
    const n = Math.max(1, Math.min(concurrency || 1, Math.ceil(total / minChunk), 16));
    const size = Math.ceil(total / n);
    const out = [];
    for (let i = 0; i < n; i++) {
      const start = i * size;
      if (start >= total) break;
      out.push({ index: i, start, end: Math.min(total - 1, start + size - 1) });
    }
    return out;
  }
  const MODEL_SUBDIRS = ['diffusion_models', 'text_encoders', 'vae', 'loras', 'model_patches', 'checkpoints', 'controlnet', 'embeddings'];
  async function downloadChunked(model, modelDir, url, concurrency) {
    // v0.3.2: land in ComfyUI-style subfolder (D:\\ComfyUI\\models\\diffusion_models etc.)
    const subDir = MODEL_SUBDIRS.includes(model.subDir) ? model.subDir : '';
    const destDir = subDir ? path.join(modelDir, subDir) : modelDir;
    fs.mkdirSync(destDir, { recursive: true });
    const dest = path.join(destDir, model.fileName);
    const part = dest + '.part';
    const exact = Number(model.sizeBytes) || 0;
    const maxBytes = exact > 0 ? Math.ceil(exact * 1.02) + 1e6
      : Math.ceil((Number(model.sizeGb) || 1) * 1.3e9) + 1e8;
    const probe = await probeDownload(url);
    if (!probe.ok) return probe;
    if (exact > 0 && probe.total > 0 && probe.total !== exact)
      return { ok: false, error: `远端文件大小与 pin 不一致（${probe.total} ≠ ${exact}），已拒绝下载` };
    if (probe.total > maxBytes) return { ok: false, error: '文件超过预期大小上限，已拒绝' };
    const state = { reqs: new Set(), cancelled: false };
    downloads.set(model.id, state);
    const finish = (r) => { downloads.delete(model.id); return r; };
    try {
      if (probe.ranged && probe.total > 0 && concurrency > 1) {
        const chunks = planChunks(probe.total, concurrency);
        const chunkFiles = chunks.map(c => `${part}.${c.index}`);
        const received = chunks.map((c, i) => {
          let have = fs.existsSync(chunkFiles[i]) ? fs.statSync(chunkFiles[i]).size : 0;
          if (have > c.end - c.start + 1) { try { fs.unlinkSync(chunkFiles[i]); } catch { /* ignore */ } have = 0; }
          return have;
        });
        let lastSent = 0;
        const report = () => {
          const now = Date.now();
          if (now - lastSent < 300) return;
          lastSent = now;
          send({ type: 'model-progress', id: model.id, received: received.reduce((a, b) => a + b, 0), total: probe.total });
        };
        await Promise.all(chunks.map((c, i) => new Promise((resolve, reject) => {
          const have = received[i];
          if (have === c.end - c.start + 1) return resolve();
          httpsGetFollow(probe.finalUrl, { Range: `bytes=${c.start + have}-${c.end}` }, 0, (err, res, req) => {
            if (err) return reject(err);
            if (res.statusCode !== 206) { res.resume(); return reject(new Error(`分片 ${i} 响应 HTTP ${res.statusCode}`)); }
            state.reqs.add(req);
            const file = fs.createWriteStream(chunkFiles[i], { flags: have > 0 ? 'a' : 'w' });
            res.on('data', (buf) => { received[i] += buf.length; report(); });
            res.pipe(file);
            file.on('finish', () => { state.reqs.delete(req); resolve(); });
            file.on('error', reject);
            res.on('error', reject);
          });
        })));
        if (state.cancelled) return finish({ ok: false, error: '已暂停，分片保留可断点续传' });
        // 合并分片 → .part
        await new Promise((resolve, reject) => {
          const out = fs.createWriteStream(part, { flags: 'w' });
          out.on('error', reject);
          let idx = 0;
          const next = () => {
            if (idx >= chunkFiles.length) return out.end(() => resolve());
            const rs = fs.createReadStream(chunkFiles[idx++]);
            rs.on('error', reject);
            rs.on('end', next);
            rs.pipe(out, { end: false });
          };
          next();
        });
        for (const f of chunkFiles) try { fs.unlinkSync(f); } catch { /* ignore */ }
      } else {
        // 单流续传（服务器不支持 Range 或并发=1）
        let offset = fs.existsSync(part) ? fs.statSync(part).size : 0;
        await new Promise((resolve, reject) => {
          const attempt = (off) => {
            httpsGetFollow(url, off > 0 ? { Range: `bytes=${off}-` } : {}, 0, (err, res, req) => {
              if (err) return reject(err);
              if (res.statusCode === 416) { try { fs.unlinkSync(part); } catch { /* ignore */ } return attempt(0); }
              if (res.statusCode !== 200 && res.statusCode !== 206) { res.resume(); return reject(new Error(`下载失败 HTTP ${res.statusCode}`)); }
              const startAt = res.statusCode === 200 ? 0 : off;
              const total = startAt + Number(res.headers['content-length'] || 0);
              state.reqs.add(req);
              const file = fs.createWriteStream(part, { flags: startAt > 0 ? 'a' : 'w' });
              let received = startAt; let lastSent = 0;
              res.on('data', (buf) => {
                received += buf.length;
                if (received > maxBytes) { req.destroy(); file.close(); reject(new Error('下载超过预期大小上限，已中止')); return; }
                const now = Date.now();
                if (now - lastSent > 300) { lastSent = now; send({ type: 'model-progress', id: model.id, received, total }); }
              });
              res.pipe(file);
              file.on('finish', () => { state.reqs.delete(req); resolve(); });
              file.on('error', reject);
              res.on('error', reject);
            });
          };
          attempt(offset);
        });
        if (state.cancelled) return finish({ ok: false, error: '已暂停，可断点续传' });
      }
      const digest = await sha256File(part);
      if (digest !== String(model.sha256).toLowerCase()) {
        try { fs.unlinkSync(part); } catch { /* ignore */ }
        logLine('error', 'download', `${model.fileName} SHA256 校验失败，已删除`);
        return finish({ ok: false, error: 'SHA256 校验失败，已删除坏文件请重试' });
      }
      fs.renameSync(part, dest);
      logLine('info', 'download', `${model.fileName} 下载完成并通过 SHA256 校验`);
      return finish({ ok: true, path: dest });
    } catch (e) {
      if (state.cancelled) return finish({ ok: false, error: '已暂停，分片/断点保留可续传' });
      logLine('error', 'download', `${model.fileName} 下载失败：${e.message || e}`);
      return finish({ ok: false, error: redact(e.message || e) });
    }
  }
  handle('model-download', (model, modelDir, opts) => {
    const dir = isStr(modelDir, 1000) && modelDir ? modelDir : defaultModelDir();
    if (!model || !isStr(model.fileName, 200) || /[\\/]/.test(model.fileName))
      return { ok: false, error: '模型条目不合法' };
    const url = (opts && isStr(opts.url, 2000) && opts.url) || model.url || '';
    if (!url) return { ok: false, error: '该模型官方直链待 pin：请按引擎官方源下载后放入模型目录，或关联 ComfyUI 目录复用（不编造下载地址）' };
    if (!/^[a-f0-9]{64}$/i.test(String(model.sha256 || '')))
      return { ok: false, error: '拒绝无 SHA256 pin 的下载（防供应链篡改）' };
    let u; try { u = new URL(url); } catch { return { ok: false, error: '下载地址无效' }; }
    if (u.protocol !== 'https:' || !hostAllowed(u.hostname))
      return { ok: false, error: `拒绝非白名单下载主机：${u.hostname}` };
    fs.mkdirSync(dir, { recursive: true });
    const concurrency = Math.max(1, Math.min(16, Number(opts?.concurrency) || 8));
    logLine('info', 'download', `开始下载 ${model.fileName}（源 ${opts?.kind || 'hf'}，并发分片 ${concurrency}）`);
    return downloadChunked(model, dir, url, concurrency);
  });
  handle('model-download-cancel', (id) => {
    const d = downloads.get(id);
    if (d) {
      d.cancelled = true;
      for (const req of d.reqs) try { req.destroy(); } catch { /* ignore */ }
      return true;
    }
    return false;
  });

  // ---------- 自更新：检查 + 下载安装包（白名单+校验，不静默替换） ----------
  const UPDATE_SLUG = 'NewEra-NewHumans/h3-studio-tela-client';
  handle('update-check', () => new Promise((resolve) => {
    const req = https.get(`https://api.github.com/repos/${UPDATE_SLUG}/releases/latest`,
      { headers: { 'User-Agent': 'H3-Studio-Client', Accept: 'application/vnd.github+json' } }, (res) => {
        let body = '';
        res.on('data', c => { body += c; if (body.length > 2e6) req.destroy(); });
        res.on('end', () => {
          try {
            const data = JSON.parse(body);
            if (res.statusCode !== 200) return resolve({ ok: false, error: `检查失败 HTTP ${res.statusCode}（仓库可能暂无 Release）` });
            const assets = (Array.isArray(data.assets) ? data.assets : []).map(a => ({
              name: String(a.name || ''), url: String(a.browser_download_url || ''),
              size: Number(a.size) || 0, digest: String(a.digest || ''),
            })).filter(a => a.name && a.url);
            resolve({ ok: true, latest: data.tag_name || '', current: 'v' + app.getVersion(),
              url: data.html_url || '', notes: String(data.body || '').slice(0, 2000), assets });
          } catch { resolve({ ok: false, error: '更新信息解析失败' }); }
        });
      });
    req.on('error', (e) => resolve({ ok: false, error: redact(e.message || e) }));
    req.setTimeout(15000, () => req.destroy(new Error('超时')));
  }));
  handle('update-download', (asset) => new Promise((resolve) => {
    if (!asset || !isStr(asset.name, 200) || /[\\/]/.test(asset.name)
      || !hasExt(asset.name, ['.exe', '.dmg', '.zip']))
      return resolve({ ok: false, error: '更新包条目不合法' });
    let u; try { u = new URL(String(asset.url || '')); } catch { return resolve({ ok: false, error: '更新包地址无效' }); }
    if (u.protocol !== 'https:' || !hostAllowed(u.hostname))
      return resolve({ ok: false, error: `拒绝非白名单更新主机：${u.hostname}` });
    const dir = path.join(baseDir(), 'updates');
    fs.mkdirSync(dir, { recursive: true });
    const dest = path.join(dir, asset.name);
    const part = dest + '.part';
    const maxBytes = 2e9;
    httpsGetFollow(asset.url, {}, 0, (err, res) => {
      if (err) return resolve({ ok: false, error: redact(err.message || err) });
      if (res.statusCode !== 200) { res.resume(); return resolve({ ok: false, error: `更新包下载失败 HTTP ${res.statusCode}` }); }
      const total = Number(res.headers['content-length'] || asset.size || 0);
      if (total > maxBytes) { res.resume(); return resolve({ ok: false, error: '更新包超过大小上限，已拒绝' }); }
      const file = fs.createWriteStream(part, { flags: 'w' });
      let received = 0; let lastSent = 0;
      res.on('data', (buf) => {
        received += buf.length;
        if (received > maxBytes) { res.destroy(); file.close(); try { fs.unlinkSync(part); } catch { /* ignore */ }
          return resolve({ ok: false, error: '更新包超过大小上限，已中止并清理' }); }
        const now = Date.now();
        if (now - lastSent > 300) { lastSent = now; send({ type: 'update-progress', received, total }); }
      });
      res.pipe(file);
      file.on('finish', async () => {
        const digest = await sha256File(part);
        const expected = String(asset.digest || '').replace(/^sha256:/i, '').toLowerCase();
        if (/^[a-f0-9]{64}$/.test(expected) && digest !== expected) {
          try { fs.unlinkSync(part); } catch { /* ignore */ }
          logLine('error', 'update', '更新包 SHA256 与官方摘要不符，已删除');
          return resolve({ ok: false, error: '更新包 SHA256 校验失败，已删除，请重试' });
        }
        fs.renameSync(part, dest);
        logLine('info', 'update', `更新包已下载：${asset.name}（SHA256 ${digest.slice(0, 12)}…${expected ? '，官方摘要校验通过' : '，Release 未提供官方摘要'}）`);
        resolve({ ok: true, path: dest, sha256: digest, digestVerified: /^[a-f0-9]{64}$/.test(expected) });
      });
      file.on('error', (e) => resolve({ ok: false, error: redact(e.message || e) }));
    });
  }));

  // ---------- 新手引导：引擎放置目录 ----------
  handle('open-engine-dir', () => {
    const dir = path.join(baseDir(), 'engine');
    fs.mkdirSync(dir, { recursive: true });
    shell.openPath(dir);
    return { ok: true, path: dir };
  });

  // ---------- MCP Server：11 工具，默认仅回环，令牌轮换，不透明媒体 ID ----------
  let mcpServer = null;
  let mcpToken = '';
  let mcpLan = false;
  const mcpInbox = [];
  const mcpMedia = new Map(); // mediaId -> { path, ext, at }
  let mcpSnapshot = { queue: [], history: [], capabilities: {} };
  function stopMcp() { if (mcpServer) { try { mcpServer.close(); } catch { /* ignore */ } mcpServer = null; } }
  const mcpMediaDir = () => path.join(baseDir(), 'mcp-media');
  function registerMedia(filePath) {
    const id = 'media-' + crypto.randomBytes(12).toString('hex');
    mcpMedia.set(id, { path: filePath, ext: path.extname(filePath).toLowerCase(), at: Date.now() });
    return id;
  }
  const MCP_TOOLS = [
    { name: 'h3_upload_media', description: '上传媒体（base64），返回不透明媒体 ID（不暴露本地路径）', inputSchema: { type: 'object', properties: { dataBase64: { type: 'string' }, ext: { type: 'string', enum: ['png', 'jpg', 'jpeg', 'webp', 'mp4', 'mov', 'webm', 'wav', 'mp3'] } }, required: ['dataBase64', 'ext'] } },
    { name: 'h3_submit_image', description: '提交超清生图任务', inputSchema: { type: 'object', properties: { prompt: { type: 'string' }, mediaId: { type: 'string' } }, required: ['prompt'] } },
    { name: 'h3_submit_generate', description: '提交视频生成任务', inputSchema: { type: 'object', properties: { prompt: { type: 'string' }, mediaId: { type: 'string' } }, required: ['prompt'] } },
    { name: 'h3_submit_swap', description: '提交视频换人任务（mediaId 为新角色图）', inputSchema: { type: 'object', properties: { prompt: { type: 'string' }, mediaId: { type: 'string' } }, required: ['prompt'] } },
    { name: 'h3_submit_upscale', description: '提交 AI 超分任务（mediaId 为输入媒体）', inputSchema: { type: 'object', properties: { mediaId: { type: 'string' }, prompt: { type: 'string' } }, required: ['mediaId'] } },
    { name: 'h3_last_frame', description: '提取视频末帧，返回新的媒体 ID（需 FFmpeg）', inputSchema: { type: 'object', properties: { mediaId: { type: 'string' } }, required: ['mediaId'] } },
    { name: 'h3_queue', description: '查询任务队列状态', inputSchema: { type: 'object', properties: {} } },
    { name: 'h3_history', description: '查询历史记录（最近 50 条摘要）', inputSchema: { type: 'object', properties: {} } },
    { name: 'h3_cancel', description: '取消队列中的任务', inputSchema: { type: 'object', properties: { taskId: { type: 'string' } }, required: ['taskId'] } },
    { name: 'h3_capabilities', description: '查询引擎/显卡/工作区能力', inputSchema: { type: 'object', properties: {} } },
    { name: 'h3_status', description: '查询服务与待入队状态', inputSchema: { type: 'object', properties: {} } },
  ];
  const textResult = (id, text, isError = false) =>
    ({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) } });
  async function mcpCall(name, args, id) {
    const submit = (workspace) => {
      const prompt = isStr(args.prompt, 4000) ? args.prompt : '';
      if (workspace !== 'upscale' && !prompt.trim()) return textResult(id, 'prompt 不能为空', true);
      let mediaPath = '';
      if (args.mediaId) {
        const m = mcpMedia.get(String(args.mediaId));
        if (!m) return textResult(id, 'mediaId 不存在或已过期', true);
        mediaPath = m.path;
      }
      if (workspace === 'upscale' && !mediaPath) return textResult(id, '超分需要有效的 mediaId', true);
      if (mcpInbox.length >= 50) return textResult(id, '收件箱已满（50）', true);
      mcpInbox.push({ workspace, prompt, mediaPath, at: Date.now() });
      send({ type: 'mcp-task', workspace, prompt, mediaPath });
      logLine('info', 'mcp', `外部提交 ${workspace} 任务`);
      return textResult(id, '已提交到客户端队列（需引擎与模型就绪后在界面确认生成）');
    };
    switch (name) {
      case 'h3_upload_media': {
        const ext = String(args.ext || '').toLowerCase();
        if (!['png', 'jpg', 'jpeg', 'webp', 'mp4', 'mov', 'webm', 'wav', 'mp3'].includes(ext))
          return textResult(id, '不支持的媒体类型', true);
        if (!isStr(args.dataBase64, 36 * 1024 * 1024)) return textResult(id, '媒体过大或不合法（上限约 24MB）', true);
        let buf; try { buf = Buffer.from(args.dataBase64, 'base64'); } catch { return textResult(id, 'base64 解析失败', true); }
        if (!buf.length || buf.length > 24 * 1024 * 1024) return textResult(id, '媒体大小不合法（上限 24MB）', true);
        const probe = probeBytes(buf.slice(0, 1024 * 1024));
        const kindOk = !probe || probe.kind === ext || (ext === 'jpg' && probe.kind === 'jpeg')
          || (['mp4', 'mov'].includes(ext) && probe.kind === 'mp4') || ['wav', 'mp3', 'webm'].includes(ext);
        if (!kindOk) return textResult(id, '媒体内容与声明类型不符，已拒绝', true);
        fs.mkdirSync(mcpMediaDir(), { recursive: true });
        const mediaId = 'media-' + crypto.randomBytes(12).toString('hex');
        const filePath = path.join(mcpMediaDir(), `${mediaId}.${ext}`);
        fs.writeFileSync(filePath, buf, { mode: 0o600 });
        mcpMedia.set(mediaId, { path: filePath, ext: '.' + ext, at: Date.now() });
        logLine('info', 'mcp', `媒体已上传（${ext}，${Math.round(buf.length / 1024)}KB）`);
        return textResult(id, JSON.stringify({ mediaId }));
      }
      case 'h3_submit_image': return submit('image');
      case 'h3_submit_generate': return submit('generate');
      case 'h3_submit_swap': return submit('swap');
      case 'h3_submit_upscale': return submit('upscale');
      case 'h3_last_frame': {
        const m = mcpMedia.get(String(args.mediaId || ''));
        if (!m) return textResult(id, 'mediaId 不存在或已过期', true);
        if (!['.mp4', '.mov', '.webm'].includes(m.ext)) return textResult(id, '末帧提取需要视频媒体', true);
        fs.mkdirSync(mcpMediaDir(), { recursive: true });
        const out = path.join(mcpMediaDir(), `lastframe-${Date.now().toString(36)}.png`);
        const r = await extractLastFrame(m.path, out);
        if (!r.ok) return textResult(id, r.error, true);
        return textResult(id, JSON.stringify({ mediaId: registerMedia(out) }));
      }
      case 'h3_queue': return textResult(id, JSON.stringify({ queue: mcpSnapshot.queue, inbox: mcpInbox.length }));
      case 'h3_history': return textResult(id, JSON.stringify({ history: mcpSnapshot.history.slice(0, 50) }));
      case 'h3_cancel': {
        if (!isStr(args.taskId, 64) || !args.taskId) return textResult(id, 'taskId 不合法', true);
        send({ type: 'mcp-cancel', taskId: args.taskId });
        logLine('info', 'mcp', `外部请求取消任务 ${args.taskId}`);
        return textResult(id, '取消请求已发送到客户端');
      }
      case 'h3_capabilities': return textResult(id, JSON.stringify({
        version: app.getVersion(), workspaces: ['swap', 'generate', 'image', 'upscale'],
        tools: MCP_TOOLS.map(t => t.name), ...mcpSnapshot.capabilities,
      }));
      case 'h3_status': return textResult(id, JSON.stringify({
        running: true, lan: mcpLan, inbox: mcpInbox.length,
        queue: mcpSnapshot.queue.length, media: mcpMedia.size,
      }));
      default: return { jsonrpc: '2.0', id, error: { code: -32601, message: 'unknown tool' } };
    }
  }
  handle('mcp-start', (port, lan) => new Promise((resolve) => {
    stopMcp();
    mcpLan = lan === true; // 局域网必须渲染层显式传 true（界面有警告勾选）
    mcpToken = crypto.randomBytes(24).toString('hex');
    const listenPort = Number.isInteger(port) && port >= 1024 && port <= 65535 ? port : 8765;
    mcpServer = http.createServer((req, res) => {
      const reply = (code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };
      const host = String(req.headers.host || '');
      if (!mcpLan && !/^(127\.0\.0\.1|localhost)(:\d+)?$/.test(host)) return reply(403, { error: 'bad host' });
      const given = Buffer.from(String(req.headers.authorization || ''));
      const expect = Buffer.from(`Bearer ${mcpToken}`);
      if (given.length !== expect.length || !crypto.timingSafeEqual(given, expect)) return reply(401, { error: 'unauthorized' });
      if (req.method !== 'POST') return reply(405, { error: 'method not allowed' });
      let body = '';
      req.on('data', c => { body += c; if (body.length > 38 * 1024 * 1024) req.destroy(); });
      req.on('end', async () => {
        let msg; try { msg = JSON.parse(body); } catch { return reply(400, { error: 'bad json' }); }
        const id = msg.id ?? null;
        if (msg.method === 'initialize')
          return reply(200, { jsonrpc: '2.0', id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'h3-studio-client', version: app.getVersion() } } });
        if (msg.method === 'ping') return reply(200, { jsonrpc: '2.0', id, result: {} });
        if (msg.method === 'tools/list') return reply(200, { jsonrpc: '2.0', id, result: { tools: MCP_TOOLS } });
        if (msg.method === 'tools/call') {
          const name = msg.params?.name; const args = msg.params?.arguments || {};
          return reply(200, await mcpCall(name, args, id));
        }
        return reply(200, { jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found' } });
      });
    });
    mcpServer.on('error', (e) => resolve({ ok: false, error: redact(e.message || e) }));
    mcpServer.listen(listenPort, mcpLan ? '0.0.0.0' : '127.0.0.1', () => {
      logLine('warn', 'mcp', mcpLan ? `MCP 已启动（局域网模式，端口 ${listenPort}）` : `MCP 已启动（仅回环，端口 ${listenPort}）`);
      resolve({ ok: true, url: `http://${mcpLan ? '0.0.0.0' : '127.0.0.1'}:${listenPort}/mcp`, token: mcpToken, lan: mcpLan, tools: MCP_TOOLS.length });
    });
  }));
  handle('mcp-stop', () => { stopMcp(); logLine('info', 'mcp', 'MCP 已停止'); return true; });
  handle('mcp-rotate-token', () => {
    if (!mcpServer) return { ok: false, error: 'MCP 未运行' };
    mcpToken = crypto.randomBytes(24).toString('hex');
    logLine('warn', 'mcp', 'MCP 令牌已轮换，旧令牌立即失效');
    return { ok: true, token: mcpToken };
  });
  handle('mcp-inbox', () => mcpInbox.splice(0, mcpInbox.length));
  handle('mcp-state-sync', (snapshot) => {
    if (!snapshot || typeof snapshot !== 'object') return false;
    const clean = (v) => redact(String(v ?? '')).slice(0, 200);
    mcpSnapshot = {
      queue: (Array.isArray(snapshot.queue) ? snapshot.queue : []).slice(0, 100).map(t => ({
        id: clean(t.id), workspace: clean(t.workspace), title: clean(t.title),
        status: clean(t.status), progress: Number(t.progress) || 0,
      })),
      history: (Array.isArray(snapshot.history) ? snapshot.history : []).slice(0, 50).map(h => ({
        id: clean(h.id), workspace: clean(h.workspace), title: clean(h.title),
        status: clean(h.status), finishedAt: Number(h.finishedAt) || 0,
      })),
      capabilities: {
        engineFound: !!snapshot.capabilities?.engineFound,
        engineVersion: clean(snapshot.capabilities?.engineVersion),
        gpus: (Array.isArray(snapshot.capabilities?.gpus) ? snapshot.capabilities.gpus : []).slice(0, 8).map(clean),
      },
    };
    return true;
  });

  return { logLine, stopMcp, detectFfmpeg, _probeBytes: probeBytes, _planChunks: planChunks };
}

module.exports = { register };
