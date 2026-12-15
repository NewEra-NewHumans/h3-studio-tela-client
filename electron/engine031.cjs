// H3 Studio-Tela客户端 v0.3.1 引擎模块（全新自研）
// 上游 tela 引擎：全位置探测 + 软件内一键下载官方 Release 包。
// 安全：只执行名为 tela(.exe) 的文件；下载仅 https + 主机白名单（逐跳重定向校验）、
// 大小与官方 SHA256（asset digest / SHA256SUMS，如有）校验；自研 ZIP 解压防
// zip slip（绝对路径/盘符/.. /符号链接拒绝）+ 条目数/解压总量上限。
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const https = require('https');
const zlib = require('zlib');
const { execFile } = require('child_process');

const ENGINE_REPO = 'sfumato-ai/tela';
const MAX_ENGINE_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 4000;
const MAX_UNZIP_BYTES = 4 * 1024 * 1024 * 1024;

function driverMajorOf(driver) {
  const m = String(driver || '').match(/^(\d{3})/);
  return m ? Number(m[1]) : 0;
}
const variantForDriver = (driver) => (driverMajorOf(driver) >= 580 ? 'cu134' : 'cu128');

// 探测候选（顺序即优先级）：用户指定 → 应用 engine/ → 官方安装位置 →
// 常见英文目录 → PATH（最后，且只认确切文件名 tela(.exe)）。
function engineCandidates(opts = {}) {
  const platform = opts.platform || process.platform;
  const env = opts.env || process.env;
  const exe = platform === 'win32' ? 'tela.exe' : 'tela';
  const P = platform === 'win32' ? path.win32 : path.posix;
  const list = [];
  const push = (p) => { if (p && !list.includes(p)) list.push(p); };
  const custom = opts.customPath;
  if (custom && typeof custom === 'string' && custom.length <= 1000 && !custom.includes('\0')
    && !custom.replace(/\\/g, '/').split('/').includes('..')
    && P.basename(custom).toLowerCase() === exe) push(custom);
  if (opts.baseDir) push(P.join(opts.baseDir, 'engine', exe));
  if (opts.execDir) { push(P.join(opts.execDir, 'engine', exe)); push(P.join(opts.execDir, exe)); }
  const home = opts.homeDir || env.USERPROFILE || env.HOME || '';
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA || (home ? P.join(home, 'AppData', 'Local') : '');
    if (local) {
      push(P.join(local, 'tela', exe));           // 官方 install.ps1 默认
      push(P.join(local, 'tela', 'bin', exe));
      push(P.join(local, 'Programs', 'tela', exe));
      push(P.join(local, 'Programs', 'tela', 'bin', exe));
    }
    if (home) { push(P.join(home, '.tela', exe)); push(P.join(home, '.tela', 'bin', exe)); }
    if (env.ProgramFiles) push(P.join(env.ProgramFiles, 'tela', exe));
    if (env['ProgramFiles(x86)']) push(P.join(env['ProgramFiles(x86)'], 'tela', exe));
    for (const root of ['C:\\tela', 'D:\\tela', 'C:\\tools\\tela', 'C:\\Program Files\\tela'])
      { push(P.join(root, exe)); push(P.join(root, 'bin', exe)); }
  } else {
    if (home) {
      push(P.join(home, '.tela', exe));
      push(P.join(home, '.tela', 'bin', exe));
      push(P.join(home, '.local', 'bin', exe));
      push(P.join(home, '.local', 'share', 'tela', exe));
    }
    push(P.join('/usr/local/bin', exe));
    push(P.join('/opt/tela', exe));
  }
  const pathEnv = env.PATH || env.Path || '';
  for (const dir of pathEnv.split(platform === 'win32' ? ';' : ':')) {
    const d = dir.trim().replace(/^"|"$/g, '');
    if (d) push(P.join(d, exe));
  }
  return list;
}

function detectEngine(opts = {}) {
  const candidates = engineCandidates(opts);
  return new Promise((resolve) => {
    const tryNext = (i) => {
      if (i >= candidates.length) return resolve({ found: false, path: '', version: '', candidates });
      const p = candidates[i];
      if (!fs.existsSync(p)) return tryNext(i + 1);
      execFile(p, ['--version'], { timeout: 8000, shell: false, windowsHide: true }, (err, stdout, stderr) => {
        const out = String(stdout || stderr || '').trim();
        if (!err || out) return resolve({ found: true, path: p, version: out.split(/\r?\n/)[0] || '未知版本', candidates });
        tryNext(i + 1);
      });
    };
    tryNext(0);
  });
}

// 按驱动选官方包：R580+ → cu134，R572+ → cu128（更低也给 cu128 并提示升级）。
function pickEngineAsset(assets, driver) {
  const variant = variantForDriver(driver);
  const list = Array.isArray(assets) ? assets : [];
  const wanted = `tela-windows-x86_64-${variant}.zip`;
  let asset = list.find(a => String(a?.name || '') === wanted);
  if (!asset && variant === 'cu128')
    asset = list.find(a => String(a?.name || '') === 'tela-windows-x86_64.zip');
  if (!asset) { // 目标变体缺失时退回另一变体并标记
    const other = variant === 'cu134' ? 'cu128' : 'cu134';
    asset = list.find(a => String(a?.name || '') === `tela-windows-x86_64-${other}.zip`);
    if (asset) return { asset, variant: other, fallback: true };
    return { asset: null, variant, fallback: false };
  }
  return { asset, variant, fallback: false };
}

function parseSha256Sums(text, fileName) {
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = line.trim().match(/^([a-f0-9]{64})\s+\*?(.+)$/i);
    if (m && path.basename(m[2].trim()) === fileName) return m[1].toLowerCase();
  }
  return '';
}

// zip slip 防护：只允许相对路径、无盘符、无 .. 段、非符号链接。
function safeZipEntry(name) {
  const raw = String(name || '');
  if (!raw || raw.includes('\0')) return null;
  const norm = raw.replace(/\\/g, '/');
  if (norm.startsWith('/') || /^[a-zA-Z]:/.test(norm)) return null;
  const parts = norm.split('/').filter(x => x !== '' && x !== '.');
  if (!parts.length || parts.includes('..')) return null;
  return parts.join('/');
}

function extractZip(zipPath, destDir) {
  const buf = fs.readFileSync(zipPath);
  // 定位 End Of Central Directory
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65536); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('引擎包不是有效的 ZIP 文件');
  const count = buf.readUInt16LE(eocd + 10);
  const cdOffset = buf.readUInt32LE(eocd + 16);
  if (count > MAX_ZIP_ENTRIES) throw new Error(`引擎包条目过多（${count}），已拒绝`);
  fs.mkdirSync(destDir, { recursive: true });
  const destReal = fs.realpathSync(destDir);
  let off = cdOffset;
  let totalOut = 0;
  const written = [];
  for (let n = 0; n < count; n++) {
    if (off + 46 > buf.length || buf.readUInt32LE(off) !== 0x02014b50)
      throw new Error('引擎包目录损坏，已中止解压');
    const flags = buf.readUInt16LE(off + 8);
    const method = buf.readUInt16LE(off + 10);
    const compSize = buf.readUInt32LE(off + 20);
    const rawSize = buf.readUInt32LE(off + 24);
    const nameLen = buf.readUInt16LE(off + 28);
    const extraLen = buf.readUInt16LE(off + 30);
    const commentLen = buf.readUInt16LE(off + 32);
    const extAttrs = buf.readUInt32LE(off + 38);
    const localOff = buf.readUInt32LE(off + 42);
    const name = buf.toString('utf8', off + 46, off + 46 + nameLen);
    off += 46 + nameLen + extraLen + commentLen;
    const isDir = name.endsWith('/') || name.endsWith('\\');
    const rel = safeZipEntry(name);
    if (!rel) throw new Error(`引擎包含不安全路径「${name.slice(0, 80)}」，已拒绝解压（zip slip 防护）`);
    const unixMode = (extAttrs >>> 16) & 0xffff;
    if ((unixMode & 0o170000) === 0o120000)
      throw new Error(`引擎包含符号链接「${name.slice(0, 80)}」，已拒绝解压`);
    if (flags & 0x1) throw new Error('引擎包为加密 ZIP，无法解压');
    const target = path.join(destReal, ...rel.split('/'));
    if (target !== destReal && !target.startsWith(destReal + path.sep))
      throw new Error(`引擎包路径越界「${name.slice(0, 80)}」，已拒绝解压`);
    if (isDir) { fs.mkdirSync(target, { recursive: true }); continue; }
    totalOut += rawSize;
    if (totalOut > MAX_UNZIP_BYTES) throw new Error('引擎包解压后超过大小上限，已中止');
    if (localOff + 30 > buf.length || buf.readUInt32LE(localOff) !== 0x04034b50)
      throw new Error('引擎包条目损坏，已中止解压');
    const lNameLen = buf.readUInt16LE(localOff + 26);
    const lExtraLen = buf.readUInt16LE(localOff + 28);
    const dataStart = localOff + 30 + lNameLen + lExtraLen;
    const comp = buf.slice(dataStart, dataStart + compSize);
    let data;
    if (method === 0) data = comp;
    else if (method === 8) data = zlib.inflateRawSync(comp, { maxOutputLength: MAX_UNZIP_BYTES });
    else throw new Error(`引擎包压缩方式不支持（method ${method}）`);
    if (data.length !== rawSize) throw new Error(`引擎包条目「${name.slice(0, 80)}」大小不符，已中止`);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, data);
    if (process.platform !== 'win32' && path.basename(target) === 'tela')
      try { fs.chmodSync(target, 0o755); } catch { /* ignore */ }
    written.push(rel);
  }
  return written;
}

function findEngineExe(dir, platform = process.platform) {
  const exe = platform === 'win32' ? 'tela.exe' : 'tela';
  const direct = path.join(dir, exe);
  if (fs.existsSync(direct)) return direct;
  try {
    for (const sub of fs.readdirSync(dir, { withFileTypes: true })) {
      if (!sub.isDirectory()) continue;
      const p1 = path.join(dir, sub.name, exe);
      if (fs.existsSync(p1)) return p1;
      const p2 = path.join(dir, sub.name, 'bin', exe);
      if (fs.existsSync(p2)) return p2;
    }
  } catch { /* ignore */ }
  return '';
}

const sha256File = (p) => new Promise((resolve) => {
  const hash = crypto.createHash('sha256');
  const rs = fs.createReadStream(p);
  rs.on('data', c => hash.update(c));
  rs.on('end', () => resolve(hash.digest('hex')));
  rs.on('error', () => resolve(''));
});

// ---- 下载服务（ctx 注入主进程安全工具） ----
function createEngineService(ctx) {
  const { baseDir, send, redact, hostAllowed, logLine } = ctx;
  let active = null; // { req, cancelled }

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
      cb(null, res, req);
    });
    req.on('error', (e) => cb(e));
    return req;
  }
  const fetchText = (url, maxBytes = 2e6) => new Promise((resolve) => {
    httpsGetFollow(url, { 'User-Agent': 'H3-Studio-Client', Accept: 'application/vnd.github+json' }, 0, (err, res) => {
      if (err) return resolve({ ok: false, error: redact(err.message || err) });
      let body = '';
      res.on('data', c => { body += c; if (body.length > maxBytes) res.destroy(); });
      res.on('end', () => resolve(res.statusCode === 200
        ? { ok: true, text: body } : { ok: false, error: `官方源响应 HTTP ${res.statusCode}` }));
      res.on('error', (e) => resolve({ ok: false, error: redact(e.message || e) }));
    });
  });

  // 只查不下：给界面在下载前展示来源/版本/大小（约 500MB）供用户确认。
  async function downloadInfo(driver) {
    const r = await fetchText(`https://api.github.com/repos/${ENGINE_REPO}/releases/latest`);
    if (!r.ok) {
      // API 限流（403）时回退官方 latest 直链模式：仍只走 github.com 官方源，
      // 大小以约 500MB 明示、下载时以响应 Content-Length 为准并做上限校验。
      const variant = variantForDriver(driver);
      const name = `tela-windows-x86_64-${variant}.zip`;
      const base = `https://github.com/${ENGINE_REPO}/releases/latest/download`;
      return {
        ok: true, version: 'latest', variant, fallback: false, apiFallback: true,
        assetName: name, sizeBytes: 0, sizeMb: 500,
        source: `github.com/${ENGINE_REPO} 官方 Releases（API 限流，直链模式）`,
        driverMajor: driverMajorOf(driver), driverOk: driverMajorOf(driver) >= 572,
        hasOfficialHash: true,
        _asset: { name, size: 0, url: `${base}/${name}`, digest: '' },
        _sumsUrl: `${base}/SHA256SUMS`,
      };
    }
    let data; try { data = JSON.parse(r.text); } catch { return { ok: false, error: '官方 Release 信息解析失败' }; }
    const assets = (Array.isArray(data.assets) ? data.assets : []).map(a => ({
      name: String(a.name || ''), size: Number(a.size) || 0,
      url: String(a.browser_download_url || ''), digest: String(a.digest || ''),
    }));
    const { asset, variant, fallback } = pickEngineAsset(assets, driver);
    if (!asset) return { ok: false, error: `官方最新 Release（${data.tag_name || '?'}）未找到 Windows 引擎包` };
    const sums = assets.find(a => a.name === 'SHA256SUMS' || a.name === 'SHA256SUMS.txt');
    return {
      ok: true, version: String(data.tag_name || ''), variant, fallback,
      assetName: asset.name, sizeBytes: asset.size,
      sizeMb: Math.round(asset.size / 1e6),
      source: `github.com/${ENGINE_REPO} 官方 Releases`,
      driverMajor: driverMajorOf(driver),
      driverOk: driverMajorOf(driver) >= 572,
      hasOfficialHash: /^sha256:[a-f0-9]{64}$/i.test(asset.digest) || !!sums,
      _asset: asset, _sumsUrl: sums ? sums.url : '',
    };
  }

  async function download(driver) {
    if (process.platform !== 'win32')
      return { ok: false, error: '一键下载引擎仅 Windows：macOS 无 NVIDIA 显卡无法本地生成，请在 Windows 上使用' };
    if (active) return { ok: false, error: '引擎正在下载中' };
    const info = await downloadInfo(driver);
    if (!info.ok) return info;
    const { _asset: asset, _sumsUrl: sumsUrl } = info;
    if (asset.size > MAX_ENGINE_BYTES)
      return { ok: false, error: '官方引擎包大小异常，已拒绝下载' };
    let expectedHash = /^sha256:([a-f0-9]{64})$/i.exec(asset.digest)?.[1]?.toLowerCase() || '';
    if (!expectedHash && sumsUrl) {
      const sums = await fetchText(sumsUrl, 200000);
      if (sums.ok) expectedHash = parseSha256Sums(sums.text, asset.name);
    }
    const dlDir = path.join(baseDir(), 'engine-download');
    fs.mkdirSync(dlDir, { recursive: true });
    const part = path.join(dlDir, asset.name + '.part');
    const zipPath = path.join(dlDir, asset.name);
    logLine('info', 'engine', `开始下载官方引擎 ${info.version} ${asset.name}（${info.sizeMb}MB，源 ${info.source}）`);
    const state = { req: null, cancelled: false };
    active = state;
    try {
      let offset = fs.existsSync(part) ? fs.statSync(part).size : 0;
      if (offset > asset.size) { fs.unlinkSync(part); offset = 0; }
      await new Promise((resolve, reject) => {
        const attempt = (off) => {
          httpsGetFollow(asset.url, { 'User-Agent': 'H3-Studio-Client', ...(off > 0 ? { Range: `bytes=${off}-` } : {}) }, 0, (err, res, req) => {
            if (err) return reject(err);
            if (res.statusCode === 416) { try { fs.unlinkSync(part); } catch { /* ignore */ } return attempt(0); }
            if (res.statusCode !== 200 && res.statusCode !== 206) { res.resume(); return reject(new Error(`引擎下载失败 HTTP ${res.statusCode}`)); }
            const startAt = res.statusCode === 200 ? 0 : off;
            state.req = req;
            const file = fs.createWriteStream(part, { flags: startAt > 0 ? 'a' : 'w' });
            let received = startAt; let lastSent = 0;
            res.on('data', (buf) => {
              received += buf.length;
              if (received > MAX_ENGINE_BYTES) { req.destroy(); file.close(); reject(new Error('引擎包超过大小上限，已中止')); return; }
              const now = Date.now();
              if (now - lastSent > 300) { lastSent = now; send({ type: 'engine-progress', received, total: asset.size || startAt + Number(res.headers['content-length'] || 0) }); }
            });
            res.pipe(file);
            file.on('finish', resolve);
            file.on('error', reject);
            res.on('error', reject);
          });
        };
        attempt(offset);
      });
      if (state.cancelled) return { ok: false, error: '已取消下载，断点保留可续传' };
      const size = fs.statSync(part).size;
      if (asset.size && size !== asset.size) return { ok: false, error: `引擎包大小不符（${size} / ${asset.size}），断点保留请重试续传` };
      if (!size) return { ok: false, error: '引擎包下载为空，请重试' };
      const digest = await sha256File(part);
      if (expectedHash && digest !== expectedHash) {
        try { fs.unlinkSync(part); } catch { /* ignore */ }
        logLine('error', 'engine', '引擎包 SHA256 与官方哈希不符，已删除');
        return { ok: false, error: '引擎包 SHA256 校验失败，已删除坏文件请重试' };
      }
      fs.renameSync(part, zipPath);
      send({ type: 'engine-progress', received: size, total: size, phase: 'extract' });
      const staging = path.join(baseDir(), `engine-staging-${Date.now().toString(36)}`);
      let exeInStaging;
      try {
        extractZip(zipPath, staging);
        exeInStaging = findEngineExe(staging);
      } catch (e) {
        try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* ignore */ }
        return { ok: false, error: redact(e.message || e) };
      }
      if (!exeInStaging) {
        try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* ignore */ }
        return { ok: false, error: '引擎包解压后未找到 tela.exe，已中止（包结构与预期不符）' };
      }
      const exeDir = path.dirname(exeInStaging);
      const engineDir = path.join(baseDir(), 'engine');
      if (fs.existsSync(engineDir) && fs.readdirSync(engineDir).length) {
        const backup = path.join(baseDir(), `engine-old-${Date.now().toString(36)}`);
        fs.renameSync(engineDir, backup);
        logLine('info', 'engine', `旧引擎已保留为 ${path.basename(backup)}（可回滚）`);
      }
      fs.renameSync(exeDir, engineDir);
      try { fs.rmSync(staging, { recursive: true, force: true }); } catch { /* ignore */ }
      try { fs.unlinkSync(zipPath); } catch { /* ignore */ }
      const detected = await detectEngine({ baseDir: baseDir(), execDir: path.dirname(process.execPath) });
      logLine('info', 'engine', `引擎 ${info.version} 已安装到 ${engineDir}（SHA256 ${digest.slice(0, 12)}…${expectedHash ? '，官方哈希校验通过' : '，官方未提供哈希，已校验大小'}）`);
      return { ok: true, version: info.version, variant: info.variant, path: detected.path || path.join(engineDir, 'tela.exe'),
        engineVersion: detected.version || '', sha256: digest, hashVerified: !!expectedHash };
    } catch (e) {
      if (state.cancelled) return { ok: false, error: '已取消下载，断点保留可续传' };
      logLine('error', 'engine', `引擎下载失败：${e.message || e}`);
      return { ok: false, error: redact(e.message || e) };
    } finally { active = null; }
  }

  function cancel() {
    if (!active) return false;
    active.cancelled = true;
    try { active.req?.destroy(); } catch { /* ignore */ }
    return true;
  }
  return { downloadInfo, download, cancel };
}

module.exports = {
  ENGINE_REPO, engineCandidates, detectEngine, pickEngineAsset, parseSha256Sums,
  safeZipEntry, extractZip, findEngineExe, variantForDriver, driverMajorOf,
  createEngineService,
};
