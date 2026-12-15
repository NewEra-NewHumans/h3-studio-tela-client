// Generate build/icon.png|ico|icns from build/icon.svg.
// electron-builder needs real icon files; without them it falls back to
// downloading a default icon bundle at packaging time (fails on CI).
import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const svgPath = join(root, 'build/icon.svg');
const out = {
  png: join(root, 'build/icon.png'),
  ico: join(root, 'build/icon.ico'),
  icns: join(root, 'build/icon.icns'),
};

// ICNS container: header + TOC + PNG chunks keyed by OSType.
function packIcns(pngBySize) {
  const types = { ic11: 32, ic12: 64, ic07: 128, ic13: 256, ic08: 256, ic14: 512, ic09: 512, ic10: 1024 };
  const entries = Object.entries(types).filter(([, s]) => pngBySize[s]);
  const chunk = (type, data) => {
    const head = Buffer.alloc(8);
    head.write(type, 0, 'ascii');
    head.writeUInt32BE(data.length + 8, 4);
    return Buffer.concat([head, data]);
  };
  const tocBody = Buffer.concat(entries.map(([t, s]) => {
    const e = Buffer.alloc(8);
    e.write(t, 0, 'ascii');
    e.writeUInt32BE(pngBySize[s].length + 8, 4);
    return e;
  }));
  const body = Buffer.concat([chunk('TOC ', tocBody), ...entries.map(([t, s]) => chunk(t, pngBySize[s]))]);
  const head = Buffer.alloc(8);
  head.write('icns', 0, 'ascii');
  head.writeUInt32BE(body.length + 8, 4);
  return Buffer.concat([head, body]);
}

async function main() {
  const force = process.argv.includes('--force');
  if (!existsSync(svgPath)) throw new Error(`missing ${svgPath}`);
  const svgMtime = statSync(svgPath).mtimeMs;
  if (!force && Object.values(out).every(p => existsSync(p) && statSync(p).mtimeMs >= svgMtime)) {
    console.log('[icons] up to date');
    return;
  }
  const sharp = (await import('sharp')).default;
  const pngToIco = (await import('png-to-ico')).default;
  const svg = readFileSync(svgPath);
  const pngBySize = {};
  for (const size of [16, 32, 48, 64, 128, 256, 512, 1024]) {
    pngBySize[size] = await sharp(svg).resize(size, size).png({ compressionLevel: 9 }).toBuffer();
  }
  mkdirSync(join(root, 'build'), { recursive: true });
  writeFileSync(out.png, pngBySize[1024]);
  writeFileSync(out.ico, await pngToIco([16, 32, 48, 64, 128, 256].map(s => pngBySize[s])));
  writeFileSync(out.icns, packIcns(pngBySize));
  console.log('[icons] generated build/icon.png (1024), icon.ico, icon.icns');
}

main().catch(err => { console.error('[icons] failed:', err.message); process.exit(1); });
