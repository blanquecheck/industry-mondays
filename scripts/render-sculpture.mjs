// Recolor assets/sculpture-loop.mp4 with the same luminance map the site uses
// (event-date.js imSculpturePalette_ and the stops in app.js buildSculptureLut).
//
//   node scripts/render-sculpture.mjs --date 2026-12-14 --theme classic \
//     --bg #0E1A2B --accent #F2A541 --text #F4F1EA
//
//   IM_PREVIEW_KEY=... node scripts/render-sculpture.mjs --from-api [--date 2026-12-14]
//
// Writes media/sculpture/<date>.mp4, .jpg, .webm, and a .json of the colours used.
import { spawn, spawnSync } from 'node:child_process';
import { readFileSync, mkdirSync, writeFileSync, existsSync, unlinkSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SRC = join(ROOT, 'assets/sculpture-loop.mp4');

function arg(name, fallback = '') {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : fallback;
}

function loadIM() {
  const ctx = vm.createContext({ Intl, Date, window: {}, console });
  vm.runInContext(readFileSync(join(ROOT, 'event-date.js'), 'utf8'), ctx);
  return ctx.window.IMEvent;
}

function endpoint() {
  const src = readFileSync(join(ROOT, 'config.js'), 'utf8');
  const m = src.match(/RSVP_ENDPOINT:\s*'([^']+)'/);
  if (!m) throw new Error('RSVP_ENDPOINT missing from config.js');
  return m[1];
}

async function themeFromApi(wantDate) {
  const key = process.env.IM_PREVIEW_KEY || '';
  let url = endpoint() + '?action=event';
  if (key) url += '&preview=reveal&key=' + encodeURIComponent(key);
  else console.warn('IM_PREVIEW_KEY is not set. Reading the public event response. Before the reveal that response may omit the week\'s colours.');
  const res = await fetch(url);
  if (!res.ok) throw new Error('Event API HTTP ' + res.status);
  const json = await res.json();
  if (!json || !json.ok) throw new Error('Event API did not return ok');
  const date = json.event && json.event.date;
  if (wantDate && date && wantDate !== date) {
    throw new Error('API is showing ' + date + ', not ' + wantDate + '. It only exposes the active week.');
  }
  if (!json.theme || !json.theme.bg) {
    throw new Error('No theme colours for ' + (date || wantDate) + '. Fill the Lineups row, and set the IM_PREVIEW_KEY repo secret if the reveal has not happened yet.');
  }
  return { date, theme: json.theme };
}

function resolveTheme(IM) {
  const over = {};
  if (arg('bg')) over.background = arg('bg');
  if (arg('accent')) over.accent = arg('accent');
  if (arg('text')) over.text = arg('text');
  const theme = IM.theme(arg('theme', 'classic'), over);
  const second = arg('second');
  if (second) theme.second = second;
  return theme;
}

// Identical stops to buildSculptureLut in app.js.
function buildLut(pal) {
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.substr(i, 2), 16));
  const between = (a, b, t) => a.map((v, i) => Math.round(v + (b[i] - v) * t));
  const hi = rgb(pal.highlight), hot = rgb(pal.hot);
  const stops = [
    [0.00, rgb(pal.shadow)],
    [0.22, rgb(pal.body)],
    [0.46, rgb(pal.lift)],
    [0.68, hi],
    [0.86, between(hi, hot, 0.55)],
    [1.00, hot],
  ];
  const lut = new Uint8Array(256 * 3);
  for (let i = 0; i < 256; i++) {
    const y = i / 255;
    let col = stops[stops.length - 1][1];
    if (y <= stops[0][0]) col = stops[0][1];
    else for (let s = 0; s < stops.length - 1; s++) {
      const p = stops[s], n = stops[s + 1];
      if (y <= n[0]) {
        const u = (y - p[0]) / (n[0] - p[0] || 1);
        col = p[1].map((v, k) => Math.round(v + (n[1][k] - v) * u));
        break;
      }
    }
    lut[i * 3] = col[0]; lut[i * 3 + 1] = col[1]; lut[i * 3 + 2] = col[2];
  }
  return lut;
}

function probeVideo(file) {
  const r = spawnSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height,r_frame_rate,nb_frames', '-of', 'json', file], { encoding: 'utf8' });
  if (r.status !== 0) throw new Error(r.stderr || 'ffprobe failed');
  const stream = JSON.parse(r.stdout).streams[0];
  const [n, d] = stream.r_frame_rate.split('/').map(Number);
  return { width: stream.width, height: stream.height, fps: n / d, frames: +stream.nb_frames || 0 };
}

function ffmpeg(args, opts) {
  return spawn('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', ...args], opts);
}

// Same truncation as the site: (0.2126*R + 0.7152*G + 0.0722*B) | 0, then the 256-entry LUT.
const APPLY_LUT_PY = `
import sys, numpy as np
w, h = map(int, sys.argv[1:3])
lut = np.fromfile(sys.argv[3], dtype=np.uint8).reshape(256, 3)
n = w * h
need = n * 3
while True:
    buf = bytearray()
    while len(buf) < need:
        chunk = sys.stdin.buffer.read(need - len(buf))
        if not chunk:
            break
        buf += chunk
    if len(buf) < need:
        break
    frame = np.frombuffer(bytes(buf), dtype=np.uint8).reshape(n, 3).astype(np.float32)
    y = (0.2126 * frame[:, 0] + 0.7152 * frame[:, 1] + 0.0722 * frame[:, 2]).astype(np.int32)
    np.clip(y, 0, 255, out=y)
    sys.stdout.buffer.write(lut[y].tobytes())
`;

async function render(date, theme, pal) {
  const info = probeVideo(SRC);
  const lut = buildLut(pal);
  const dir = join(ROOT, 'media/sculpture');
  mkdirSync(dir, { recursive: true });
  const mp4 = join(dir, date + '.mp4');
  const jpg = join(dir, date + '.jpg');
  const webm = join(dir, date + '.webm');
  const meta = join(dir, date + '.json');
  const dec = ffmpeg(['-i', SRC, '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'], { stdio: ['ignore', 'pipe', 'inherit'] });
  const lutFile = join(dir, '.' + date + '.lut');
  writeFileSync(lutFile, Buffer.from(lut.buffer, lut.byteOffset, lut.byteLength));
  const py = spawn('python3', ['-c', APPLY_LUT_PY, String(info.width), String(info.height), lutFile], { stdio: ['pipe', 'pipe', 'inherit'] });
  const enc = ffmpeg([
    '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', info.width + 'x' + info.height, '-r', String(info.fps), '-i', 'pipe:0',
    '-an', '-c:v', 'libx264', '-preset', 'medium', '-crf', '28', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
    mp4,
  ], { stdio: ['pipe', 'inherit', 'inherit'] });
  dec.stdout.pipe(py.stdin);
  py.stdout.pipe(enc.stdin);
  const wait = (child, label) => new Promise((resolve, reject) => {
    child.on('error', reject);
    child.on('close', (code) => code === 0 ? resolve() : reject(new Error(label + ' exit ' + code)));
  });
  await Promise.all([wait(dec, 'decoder'), wait(py, 'lut'), wait(enc, 'encoder')]);
  unlinkSync(lutFile);
  console.log('  encoded ' + (info.frames || '?') + ' frames');
  const poster = spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-ss', '1', '-i', mp4, '-frames:v', '1', '-q:v', '3', jpg], { encoding: 'utf8' });
  if (poster.status !== 0) throw new Error(poster.stderr || 'poster failed');
  const web = spawnSync('ffmpeg', ['-y', '-hide_banner', '-loglevel', 'error', '-i', mp4, '-an', '-c:v', 'libvpx-vp9', '-crf', '36', '-b:v', '0', '-row-mt', '1', webm], { encoding: 'utf8' });
  if (web.status !== 0) {
    console.warn('WebM skipped: ' + (web.stderr || '').slice(0, 240));
    if (existsSync(webm)) unlinkSync(webm);
  } else if (statSync(webm).size >= statSync(mp4).size) {
    unlinkSync(webm);
    console.log('WebM was not smaller than the MP4, so it was not kept.');
  }
  writeFileSync(meta, JSON.stringify({ date, theme, sculpture: pal }, null, 2) + '\n');
  return { mp4, jpg, webm: existsSync(webm) ? webm : '', frames: info.frames };
}

const IM = loadIM();
const job = process.argv.includes('--from-api')
  ? await themeFromApi(arg('date'))
  : { date: arg('date'), theme: resolveTheme(IM) };
if (!/^\d{4}-\d{2}-\d{2}$/.test(job.date || '')) {
  console.error('Pass --date YYYY-MM-DD');
  process.exit(1);
}
const pal = IM.sculpturePalette(job.theme);
console.log('date', job.date);
console.log('theme', JSON.stringify(job.theme));
console.log('sculpture', JSON.stringify(pal));
const out = await render(job.date, job.theme, pal);
console.log('wrote', out.mp4);
