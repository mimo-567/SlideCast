'use strict';

const express = require('express');
const multer = require('multer');
const QRCode = require('qrcode');
const { WebSocketServer } = require('ws');
const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const http = require('http');

const ROOT = __dirname;
const PORT = parseInt(process.env.PORT || '3000', 10);
const HOST = process.env.HOST || '0.0.0.0';
const UPLOAD_DIR = path.join(ROOT, 'uploads');
const DATA_DIR = path.join(ROOT, 'data');
// Binaries (override via env if installed somewhere non-standard)
const SOFFICE = process.env.SOFFICE_BIN || 'soffice';
const PDFTOPPM = process.env.PDFTOPPM_BIN || 'pdftoppm';
// Render width of each slide image. 1920 looks crisp on a 1080p projector.
const RENDER_WIDTH = parseInt(process.env.RENDER_WIDTH || '1920', 10);
// Public origin used to build the shareable control link (e.g. https://slides.example.com).
// If empty, the page falls back to whatever origin the browser used to reach it.
const PUBLIC_BASE_URL = (process.env.PUBLIC_BASE_URL || '').replace(/\/+$/, '');
// Sessions (and their rendered files) are dropped after this many hours of inactivity.
const SESSION_TTL_MS = parseInt(process.env.SESSION_TTL_HOURS || '24', 10) * 3600 * 1000;

fs.mkdirSync(UPLOAD_DIR, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

/** @type {Map<string, {id:string, viewId:string, dir:string, slides:string[], current:number, touched:number}>} */
const sessions = new Map();        // primary code (control + present) -> session
const viewIds = new Map();         // separate view-only code -> primary code

const newId = () => crypto.randomBytes(4).toString('hex');

// Resolve either the primary code or the view code to its session.
// `isView` is true when the *view* code was used — such connections are read-only.
function resolve(code) {
  if (sessions.has(code)) return { session: sessions.get(code), isView: false };
  const pid = viewIds.get(code);
  if (pid && sessions.has(pid)) return { session: sessions.get(pid), isView: true };
  return null;
}

// Build the shareable links + QR codes for a session (used by /upload and /api/info).
async function sessionInfo(req, s) {
  const base = PUBLIC_BASE_URL || `${req.protocol}://${req.get('host')}`;
  let qr = '', viewQr = '';
  try {
    qr = await QRCode.toDataURL(`${base}/control/${s.id}`, { margin: 1, width: 320 });
    viewQr = await QRCode.toDataURL(`${base}/view/${s.viewId}`, { margin: 1, width: 320 });
  } catch { /* QR is a nicety; ignore failures */ }
  return {
    id: s.id, viewId: s.viewId, count: s.slides.length, base: PUBLIC_BASE_URL,
    controlUrl: `/control/${s.id}`, presentUrl: `/present/${s.id}`, viewUrl: `/view/${s.viewId}`,
    qr, viewQr,
  };
}

const storage = multer.diskStorage({
  destination: UPLOAD_DIR,
  filename: (req, file, cb) => {
    const ext = (path.extname(file.originalname) || '.pptx').toLowerCase();
    cb(null, newId() + ext);
  },
});
const upload = multer({ storage, limits: { fileSize: 300 * 1024 * 1024 } });

function run(cmd, args, opts) {
  return new Promise((resolve, reject) => {
    execFile(cmd, args, opts, (err, stdout, stderr) => {
      if (err) reject(new Error(`${cmd} failed: ${stderr || err.message}`));
      else resolve(stdout);
    });
  });
}

// (PPTX -> PDF via LibreOffice, OR a PDF straight through) -> per-slide PNGs (poppler).
// Uploading a PDF exported from PowerPoint/Keynote is pixel-perfect: it carries the
// embedded fonts and exact image positions, bypassing LibreOffice's layout engine.
async function buildSlides(inputPath, outDir) {
  let pdfPath;

  if (/\.pdf$/i.test(inputPath)) {
    pdfPath = inputPath;
  } else {
    const profile = 'file://' + path.join(outDir, 'lo-profile');
    await run(
      SOFFICE,
      [
        '--headless', '--norestore', '--invisible', '--nodefault',
        `-env:UserInstallation=${profile}`,
        '--convert-to', 'pdf', '--outdir', outDir, inputPath,
      ],
      { timeout: 240000 }
    );

    const pdf = fs.readdirSync(outDir).find((f) => f.toLowerCase().endsWith('.pdf'));
    if (!pdf) throw new Error('LibreOffice did not produce a PDF');
    pdfPath = path.join(outDir, pdf);
  }

  await run(
    PDFTOPPM,
    ['-png', '-scale-to-x', String(RENDER_WIDTH), '-scale-to-y', '-1', pdfPath, path.join(outDir, 'slide')],
    { timeout: 240000 }
  );

  const slides = fs
    .readdirSync(outDir)
    .filter((f) => /^slide-?\d+\.png$/i.test(f))
    .map((f) => ({ f, n: parseInt(f.match(/(\d+)\.png$/i)[1], 10) }))
    .sort((a, b) => a.n - b.n)
    .map((o) => path.join(outDir, o.f));

  if (!slides.length) throw new Error('No slides were rendered');
  return slides;
}

const app = express();
app.disable('x-powered-by');

app.post('/upload', upload.single('deck'), async (req, res) => {
  if (!req.file) return res.status(400).json({ error: 'No file uploaded' });
  const id = newId();
  const dir = path.join(DATA_DIR, id);
  fs.mkdirSync(dir, { recursive: true });
  try {
    const slides = await buildSlides(req.file.path, dir);
    const viewId = newId();          // separate, unguessable code for the audience
    const session = { id, viewId, dir, slides, current: 0, allowAudienceNav: false, blanked: false, touched: Date.now() };
    sessions.set(id, session);
    viewIds.set(viewId, id);
    res.json(await sessionInfo(req, session));
  } catch (e) {
    fs.rmSync(dir, { recursive: true, force: true });
    res.status(500).json({ error: 'Conversion failed. Is the file a valid PDF/PPTX/PPT/ODP? ' + e.message });
  } finally {
    fs.promises.unlink(req.file.path).catch(() => {});
  }
});

app.get('/api/session/:id', (req, res) => {
  const r = resolve(req.params.id);
  if (!r) return res.status(404).json({ error: 'Session not found' });
  // Don't echo the primary code — a view-code holder must not learn the control code.
  res.json({ count: r.session.slides.length, current: r.session.current });
});

// Re-show a deck's links + QRs. Primary code only, so the view code can't reveal control.
app.get('/api/info/:id', async (req, res) => {
  const s = sessions.get(req.params.id);
  if (!s) return res.status(404).json({ error: 'No presentation with that code' });
  s.touched = Date.now();
  res.json(await sessionInfo(req, s));
});

app.get('/slide/:id/:n', (req, res) => {
  const r = resolve(req.params.id);
  if (!r) return res.status(404).end();
  const s = r.session;
  const n = parseInt(req.params.n, 10);
  if (!(Number.isInteger(n) && n >= 0 && n < s.slides.length)) return res.status(404).end();
  res.set('Cache-Control', 'public, max-age=86400');
  res.sendFile(s.slides[n]);
});

app.use(express.static(path.join(ROOT, 'public')));
// With an id, or bare (the page then shows a "enter code" field).
app.get(['/present', '/present/:id'], (_req, res) => res.sendFile(path.join(ROOT, 'public', 'present.html')));
app.get(['/control', '/control/:id'], (_req, res) => res.sendFile(path.join(ROOT, 'public', 'control.html')));
app.get(['/view', '/view/:id'], (_req, res) => res.sendFile(path.join(ROOT, 'public', 'viewer.html')));
app.get(['/info', '/info/:id'], (_req, res) => res.sendFile(path.join(ROOT, 'public', 'info.html')));

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws' });

function broadcast(id) {
  const s = sessions.get(id);
  if (!s) return;
  let viewers = 0;
  wss.clients.forEach((c) => { if (c.sessionId === id && c.readyState === 1 && c.isViewer) viewers++; });
  const msg = JSON.stringify({
    type: 'state', current: s.current, count: s.slides.length,
    allowAudienceNav: s.allowAudienceNav, blanked: s.blanked, viewers,
  });
  wss.clients.forEach((c) => {
    if (c.sessionId === id && c.readyState === 1) c.send(msg);
  });
}

wss.on('connection', (ws, req) => {
  const url = new URL(req.url, 'http://localhost');
  const r = resolve(url.searchParams.get('session'));
  if (!r) {
    ws.close();
    return;
  }
  const s = r.session;
  ws.sessionId = s.id;               // broadcasts are keyed by the primary code
  // Anyone who arrived via the view code, or who declared role=viewer, is a read-only
  // audience member — their navigation is ignored on the server.
  ws.isViewer = r.isView || url.searchParams.get('role') === 'viewer';
  ws.canControl = !ws.isViewer;
  s.touched = Date.now();
  broadcast(s.id);                   // send state to everyone + refresh the viewer count
  ws.on('close', () => broadcast(s.id));

  ws.on('message', (buf) => {
    let msg;
    try {
      msg = JSON.parse(buf.toString());
    } catch {
      return;
    }
    if (!ws.canControl) return;      // audience viewers drive nothing on the server
    if (msg.type === 'goto') {
      const max = s.slides.length - 1;
      const target = Math.max(0, Math.min(max, parseInt(msg.index, 10) || 0));
      if (target !== s.current) {
        s.current = target;
        s.touched = Date.now();
        broadcast(s.id);
      }
    } else if (msg.type === 'setNav') {
      s.allowAudienceNav = !!msg.value;
      s.touched = Date.now();
      broadcast(s.id);
    } else if (msg.type === 'blank') {
      s.blanked = !!msg.value;
      s.touched = Date.now();
      broadcast(s.id);
    } else if (msg.type === 'pointer') {
      // Ephemeral laser-pointer position (normalised 0..1). Relayed, not stored.
      const out = JSON.stringify({
        type: 'pointer',
        x: Math.max(0, Math.min(1, Number(msg.x) || 0)),
        y: Math.max(0, Math.min(1, Number(msg.y) || 0)),
        on: !!msg.on,
      });
      s.touched = Date.now();
      wss.clients.forEach((c) => {
        if (c.sessionId === s.id && c.readyState === 1 && c !== ws) c.send(out);
      });
    }
  });
});

// Drop stale presentations and their rendered files. Runs hourly.
// Covers two cases: live in-memory sessions past their TTL, and orphaned on-disk
// folders (e.g. left behind across a restart) whose newest file is past the TTL.
function newestMtime(dir) {
  let newest = 0;
  try {
    for (const f of fs.readdirSync(dir)) {
      const m = fs.statSync(path.join(dir, f)).mtimeMs;
      if (m > newest) newest = m;
    }
    const d = fs.statSync(dir).mtimeMs;
    if (d > newest) newest = d;
  } catch { /* dir vanished */ }
  return newest;
}

function sweep() {
  const now = Date.now();
  for (const [id, s] of sessions) {
    if (now - s.touched > SESSION_TTL_MS) {
      sessions.delete(id);
      viewIds.delete(s.viewId);
      fs.rmSync(s.dir, { recursive: true, force: true });
    }
  }
  try {
    for (const e of fs.readdirSync(DATA_DIR, { withFileTypes: true })) {
      if (!e.isDirectory() || sessions.has(e.name)) continue;
      const dir = path.join(DATA_DIR, e.name);
      if (now - newestMtime(dir) > SESSION_TTL_MS) fs.rmSync(dir, { recursive: true, force: true });
    }
  } catch { /* DATA_DIR missing; nothing to do */ }
}

setInterval(sweep, 60 * 60 * 1000).unref();

server.listen(PORT, HOST, () => {
  console.log(`SlideCast listening on http://${HOST}:${PORT}`);
});
