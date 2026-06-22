# AGENTS.md — working on SlideCast

Guidance for AI agents (and humans) contributing to this repo. Read this first, then
[`README.md`](./README.md) for the user-facing feature reference.

## What this is
A self-hosted, browser-only presentation caster (Node.js). A presenter uploads a
`.pdf`/`.pptx`; the server renders each slide to a PNG; controllers, the fullscreen
display, and read-only audience viewers all sync over one WebSocket. No client installs,
no extensions, no client accounts. Designed to run on a small Linux VM behind an optional
Cloudflare tunnel.

## Architecture (the whole thing)
- **`server.js`** — the entire backend (~250 lines, CommonJS, Express + `ws`):
  - `POST /upload` (multer) → `buildSlides()`: if the upload is a PDF, use it directly;
    otherwise LibreOffice (`soffice --convert-to pdf`) → then poppler (`pdftoppm`) renders
    per-slide PNGs into `data/<id>/`.
  - Each session has a **primary code** (`id`) and a **view code** (`viewId`); `resolve()`
    maps either to the session. View-code connections are **read-only** (`canControl=false`).
  - In-memory `sessions` map; no database. Hourly `sweep()` deletes sessions/folders idle
    past `SESSION_TTL_HOURS` (default 24).
  - WebSocket `/ws?session=<code>&role=control|display|viewer` keeps the single source of
    truth (`current` slide, `allowAudienceNav`, `blanked`) and `broadcast()`s state.
- **`public/`** — one HTML file per role, vanilla JS, no build step, no framework:
  - `index.html` — upload + result (links, QR codes, Audience-only screen).
  - `present.html` — fullscreen display (PC1).
  - `control.html` — remote + presenter tools.
  - `viewer.html` — read-only audience (optional independent browsing).
  - `info.html` — re-show links/QRs by primary code.
  - `common.css` — shared styles/tokens.

## WebSocket protocol
- Server → client: `{type:'state', current, count, allowAudienceNav, blanked, viewers}` and
  ephemeral `{type:'pointer', x, y, on}` (normalised 0..1 laser dot).
- Client → server (honoured only from controllers/display, i.e. `canControl`):
  `{type:'goto',index}`, `{type:'setNav',value}`, `{type:'blank',value}`,
  `{type:'pointer',x,y,on}`. Anything from a viewer/view-code connection is ignored.
- Pointer coords are normalised to the **displayed image content rect** (letterbox-aware)
  on both sender and receiver — see `imageRect()` / `curImageRect()`.

## Conventions
- No build, no bundler, no TypeScript. Keep the dependency list tiny (`express`, `multer`,
  `ws`, `qrcode`). Match the existing vanilla-JS, single-file-per-page style.
- Prefer extending the one `state` message over adding new socket message types.
- 2-space indent; keep comments explaining *why*, not *what*.

## Run / test locally
```bash
npm install
npm start              # http://localhost:3000  (PORT env to change)
node --check server.js # syntax check
```
Real conversion needs `libreoffice-impress` + `poppler-utils` (`soffice`, `pdftoppm`) on
PATH; without them only the web/WS layer runs. Generate a quick test PDF with `fpdf2`
(`pip install fpdf2`) and `POST` it to `/upload`. The WebSocket behaviour is testable
headlessly with the `ws` module (open control + viewer sockets, assert state changes and
that viewer messages are ignored).

## Deploy
systemd service at `/opt/slidecast`; see README's *Install from scratch* and *Updating*.
Concrete host/credentials for the live instance are in **`DEPLOYMENT.local.md`** (git-ignored).

## Safety — do not commit
- **Never commit secrets** (passwords, SSH keys, tokens) or machine-specific identifiers.
- `*.local.md`, `.env*`, `node_modules/`, `uploads/`, `data/` are git-ignored — keep it so.
- Keep `README.md` generic (placeholders like `<VM-IP>`, `slides.your-domain.com`, `<user>`).
  Real values belong only in `DEPLOYMENT.local.md`.

## Known non-features (don't "fix" without discussion)
- No PPTX animations/transitions/video — slides are static images by design.
- No speaker notes — absent on the PDF path and fragile to extract from PPTX.
