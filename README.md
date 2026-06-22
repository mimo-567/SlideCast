# SlideCast

Self-hosted, browser-only presentation caster. Upload a deck on one PC; control it from a
second PC **or a phone**; show it fullscreen on the projector PC; and let the **audience
follow along on their own devices**. Every role is just a Chrome (or any modern browser)
tab — **no apps, no extensions, no accounts** on the client side.

```
                          ┌─────────────────────────────────────────┐
  PC1  /present  ◀───────▶│   Proxmox VM  (this Node app)            │◀──────▶  /control  PC2 or phone
  (fullscreen display)    │   upload .pdf/.pptx                      │          (drive slides + tools)
                          │   → (LibreOffice if pptx) → PDF → PNGs   │
  audience /view ◀───────▶│   one authoritative slide index,        │
  (read-only, follow)     │   broadcast over WebSocket              │
                          └─────────────────────────────────────────┘
```

- **Live demo / app URL (this server):** <http://<VM-IP>:3000> (LAN) ·
  <https://slides.your-domain.com> (once the Cloudflare tunnel hostname is added).

---

## Contents
- [Fidelity — upload a PDF for an exact match](#fidelity)
- [Pages & URLs](#pages)
- [The two-code model](#codes)
- [Presenter tools & keyboard shortcuts](#tools)
- [The audience experience](#audience)
- [QR codes & the audience-only screen](#qr)
- [Housekeeping (cleanup, multiple controllers)](#housekeeping)
- [Configuration](#config)
- [As deployed on this server](#deployed)
- [Install from scratch](#install)
- [Public access via Cloudflare Tunnel](#cloudflare)
- [Updating](#updating)
- [Limits & known non-features](#limits)
- [HTTP / WebSocket API](#api)

---

<a id="fidelity"></a>
## Fidelity — upload a PDF for an exact match (read this)

You can upload a **`.pdf`** or a **`.pptx` / `.ppt` / `.odp`**. They are not equal:

- **`.pdf` (recommended) → pixel-perfect.** A PDF exported from PowerPoint carries the
  **embedded fonts and exact image positions**, so slides look *exactly* as designed. The
  app renders the PDF straight to images and **never touches LibreOffice**.
  In PowerPoint: **File → Export → Create PDF/XPS** (or **Save As → PDF**), then upload that.
- **`.pptx` → re-rendered by LibreOffice.** LibreOffice re-lays-out the deck; a missing
  font is substituted, text reflows, and images can shift. Good for a quick cast; not
  guaranteed exact.

Either way each slide is rendered to a high-res PNG (1920 px wide).

**Fonts installed on this server** (for the `.pptx` path):
`ttf-mscorefonts-installer` (Arial, Times New Roman, …), `fonts-crosextra-carlito`
(≈ Calibri), `fonts-crosextra-caladea` (≈ Cambria), and **Cascadia Mono / Cascadia Code**.
To add another font: copy its `.ttf`/`.otf` to `/usr/share/fonts/`, run `sudo fc-cache -f`,
restart the service — or just upload a PDF and skip all of this.

<a id="pages"></a>
## Pages & URLs

| URL | Who | Purpose |
|-----|-----|---------|
| `/` | Presenter (PC1) | Upload a deck; get links, QR codes, the **Audience-only** screen. |
| `/present/<code>` | PC1 display | Fullscreen slides for the room. Drives + follows the live deck. |
| `/control/<code>` | PC2 / phone | Remote control + presenter tools. |
| `/view/<viewCode>` | Audience | Read-only follow-along (can browse independently if allowed). |
| `/info` or `/info/<code>` | Presenter | Re-show all links + QRs + Audience-only button (no "present" button). |

Visiting `/present`, `/control`, `/view`, or `/info` **without a code** shows a text field
to type one in.

<a id="codes"></a>
## The two-code model

Every upload mints **two codes**:

- a **primary code** — used by `/control` and `/present`;
- a separate, unguessable **view code** — used by `/view`.

Both resolve to the same presentation server-side, but the view code is **read-only and can
never be promoted to control** — even if pasted into the `/control` page, the server ignores
its navigation. `/api/session` and `/api/info` never echo the primary code to a view-code
holder. So you can hand out (or project) the audience link freely without exposing control.

<a id="tools"></a>
## Presenter tools & keyboard shortcuts

The **`/control`** page has a tools row: `👁 viewers · ⏱ timer · ⤳ Go to… · ▦ Grid ·
🔴 Laser · ▶ Auto · Black screen · Audience: locked/free · ?`

- **👁 viewer count** — live number of audience (`/view`) devices connected.
- **⏱ timer** — elapsed time since you pressed Ready (pacing).
- **⤳ Go to…** — jump straight to a slide number.
- **▦ Grid** — thumbnail overview of every slide; tap one to jump.
- **🔴 Laser** — drag on the current-slide preview; a red dot appears on `/present` and
  on live-following viewers (relayed live, not stored).
- **▶ Auto** — auto-advance every N seconds (you're prompted for the interval); stops at the end.
- **Black screen** — blank the display and live viewers (see B key).
- **Audience: locked / free** — let viewers browse slides independently (see [audience](#audience)).
- **?** — shortcuts overlay.

**Keyboard shortcuts**

| Key | `/control` | `/present` |
|-----|-----------|-----------|
| → ↓ Space / Enter | Next | Next |
| ← ↑ Backspace | Previous | Previous |
| Home / End | First / last | First / last |
| **B** or **.** | Black screen on/off | Black screen on/off |
| **G** | Slide grid | — |
| **L** | Laser-pointer mode | — |
| **A** | Auto-advance on/off | — |
| **Q** | — | Show/hide audience QR on screen |
| **F** | — | Toggle fullscreen |
| **?** / Esc | Help / close overlay | Help / close |

Both `/control` and `/present` request a **Screen Wake Lock** so the phone/projector won't
sleep mid-talk. `/present` shows a **progress bar**, an idle-hiding **slide counter** and a
**connection dot** (green = live, red = reconnecting), and crossfades between slides.

<a id="audience"></a>
## The audience experience (`/view`)

Open the view link, press **Ready**, and the slides follow the presenter live. Each viewer
can tap **⛶** for fullscreen, sees a **progress bar** and a **connection dot**, and sees the
presenter's **laser dot** while following.

**Independent browsing.** When the presenter switches **Audience: free**, each viewer may
move through the deck at their own pace — **swipe**, **tap the left/right third**, or use
**arrow keys**. This is purely local (it never moves anyone else). A pill shows
*"Browsing 3/10 · presenter on 5 — Return to live"*; tap it (or press Esc) to snap back.
When the presenter switches back to **locked**, every viewer is pulled to the live slide.

**Black screen** blanks live-following viewers along with the main display; viewers who are
browsing independently are left alone.

<a id="qr"></a>
## QR codes & the audience-only screen

After upload (and on `/info`) you get a **control QR** and an **audience (view) QR**.
The **📺 Audience-only view** button opens a clean full-screen page showing *only* the
audience watch QR + link — safe to project so the room can scan it without revealing your
control link. **← Back** or **Esc** returns. On `/present`, press **Q** to overlay the same
audience QR in the corner of the projected slide for latecomers.

<a id="housekeeping"></a>
## Housekeeping

- **Auto-cleanup:** a presentation is deleted after **24 h** of inactivity
  (`SESSION_TTL_HOURS`). An hourly sweep removes expired in-memory sessions and any orphaned
  `data/` folders left from a restart, and drops the view-code mapping too.
- **Multiple controllers:** more than one `/control` client (and `/present`) can drive the
  same session at once — co-presenters, or a phone + laptop. One authoritative slide index
  is broadcast to all; it's last-write-wins on a simultaneous press.
- **Re-show codes (`/info`):** type the **primary code** to redisplay links/QRs and the
  Audience-only button (lookup only — no "present" button). The view code is rejected here.

<a id="config"></a>
## Configuration (environment variables)

| Variable | Default | Meaning |
|----------|---------|---------|
| `PORT` | `3000` | HTTP/WebSocket port |
| `HOST` | `0.0.0.0` | Bind address |
| `PUBLIC_BASE_URL` | *(empty)* | Public origin used in the copied links/QRs, e.g. `https://slides.your-domain.com`. If empty, the page uses whatever address the browser opened. |
| `RENDER_WIDTH` | `1920` | Slide image width in px (raise for 4K) |
| `SESSION_TTL_HOURS` | `24` | Idle presentations auto-deleted after this long |
| `SOFFICE_BIN` | `soffice` | Path to LibreOffice binary |
| `PDFTOPPM_BIN` | `pdftoppm` | Path to poppler's pdftoppm |

<a id="deployed"></a>
## Deployment summary

A typical deployment:

- **Host:** a small Linux VM (e.g. Ubuntu 24.04, x86_64).
- **App URL:** `http://<VM-IP>:3000` on the LAN; a public hostname via the
  [Cloudflare tunnel](#cloudflare).
- **Install path:** `/opt/slidecast`, run by `slidecast.service` (systemd) as a non-root user.
- **Installed:** LibreOffice Impress, poppler-utils, Node.js 20, MS core fonts,
  Carlito/Caladea, and any deck fonts (e.g. Cascadia Mono).

> The concrete host, hostname, user and paths for *this* instance are kept in
> **`DEPLOYMENT.local.md`**, which is git-ignored so it never lands in a public repo.

**Service commands**

```bash
sudo systemctl status slidecast      # running?
sudo systemctl restart slidecast     # restart
sudo journalctl -u slidecast -f      # live logs
```

<a id="install"></a>
## Install from scratch (Debian 12 / Ubuntu 22.04+)

```bash
# 1. Dependencies
sudo apt-get update
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y \
  libreoffice-impress poppler-utils \
  fonts-crosextra-carlito fonts-crosextra-caladea curl ca-certificates

# MS core fonts (Arial, Times New Roman, …) — needs 'multiverse', auto-accepts the EULA
sudo add-apt-repository -y multiverse && sudo apt-get update
echo ttf-mscorefonts-installer msttcorefonts/accepted-mscorefonts-eula select true | sudo debconf-set-selections
sudo DEBIAN_FRONTEND=noninteractive apt-get install -y ttf-mscorefonts-installer fontconfig
sudo fc-cache -f

# (optional) Cascadia Mono / Code, if your decks use it
#   download Microsoft's CascadiaCode release, unzip the *.ttf into
#   /usr/share/fonts/truetype/cascadia/, then: sudo fc-cache -f

# Node.js 20 LTS
curl -fsSL https://deb.nodesource.com/setup_20.x | sudo -E bash -
sudo apt-get install -y nodejs

# 2. App
sudo mkdir -p /opt/slidecast && sudo chown $USER:$USER /opt/slidecast    # on the VM
# copy this folder up from your workstation:
rsync -az --delete --exclude node_modules --exclude uploads --exclude data \
  ./slidecast/ <user>@<VM-IP>:/opt/slidecast/
cd /opt/slidecast && npm install --omit=dev

# 3. systemd service  (/etc/systemd/system/slidecast.service)
```

```ini
[Unit]
Description=SlideCast presentation caster
After=network.target

[Service]
Type=simple
WorkingDirectory=/opt/slidecast
ExecStart=/usr/bin/node server.js
Environment=PORT=3000
Environment=HOME=/home/<user>
Environment=PUBLIC_BASE_URL=https://slides.your-domain.com
Environment=SESSION_TTL_HOURS=24
Restart=on-failure
User=<user>
Group=<user>

[Install]
WantedBy=multi-user.target
```

```bash
sudo systemctl daemon-reload && sudo systemctl enable --now slidecast
```

> `libreoffice-impress` is enough for PPTX→PDF and is lighter than the full `libreoffice`.
> `Environment=HOME=…` gives LibreOffice a writable profile home.

<a id="cloudflare"></a>
## Public access via Cloudflare Tunnel — `slides.your-domain.com`

Map **`slides.your-domain.com` → `http://localhost:3000`**. The connector runs on the VM;
nothing changes on PC1/PC2. (`your-domain.com` must be a zone in this Cloudflare account.)

1. Cloudflare **Zero Trust** → **Networks → Tunnels → Create a tunnel** → **Cloudflared** →
   name it `slidecast`.
2. Run the install command it shows **on the VM** (installs `cloudflared` as a service).
3. **Public Hostnames → Add**: Subdomain `slides`, Domain `your-domain.com`, Type `HTTP`,
   URL `localhost:3000`. Save.

Cloudflare proxies **WebSockets** automatically (needed for the live sync). Because the
public URL is HTTPS, the browser uses `wss://` and the **Copy** buttons work (secure
context). `PUBLIC_BASE_URL` already matches the tunnel.

**Free-plan limits:** the proxy rejects uploads over **100 MB** (HTTP 413) and times out
responses after **~100 s** (Error 524). Uploading a PowerPoint-exported **PDF** sidesteps
both (small, no conversion time). For a huge `.pptx`, upload over the LAN
(`http://<VM-IP>:3000`); casting still works through the tunnel afterward.

<a id="updating"></a>
## Updating the app

```bash
rsync -az --delete --exclude node_modules --exclude uploads --exclude data \
  ./slidecast/ <user>@<VM-IP>:/opt/slidecast/
ssh <user>@<VM-IP> 'cd /opt/slidecast && npm install --omit=dev && sudo systemctl restart slidecast'
```

<a id="limits"></a>
## Limits & known non-features

- **Animations / transitions / embedded video & audio are not reproduced.** The deck is
  rendered to static images; no browser plays PowerPoint animations without PowerPoint
  itself. Pre-export any builds as separate slides if you need them.
- **Speaker notes are not shown.** The PDF path (highest fidelity) carries no notes, and
  reliable PPTX note-to-slide ordering is fragile — intentionally omitted.
- **Uploads** are capped at 300 MB by the app (and 100 MB through the Cloudflare free plan).
- Files in `uploads/` and `data/` are disposable and cleaned up automatically.

<a id="api"></a>
## HTTP / WebSocket API (reference)

- `POST /upload` (multipart `deck`) → `{ id, viewId, count, base, controlUrl, presentUrl, viewUrl, qr, viewQr }`
- `GET /api/session/:code` → `{ count, current }` (primary **or** view code; never leaks the primary)
- `GET /api/info/:id` → full link/QR payload (**primary code only**)
- `GET /slide/:code/:n` → PNG of slide `n` (primary or view code)
- `GET /ws?session=<code>&role=control|display|viewer` → WebSocket. Server → client:
  `{ type:'state', current, count, allowAudienceNav, blanked, viewers }` and
  `{ type:'pointer', x, y, on }`. Client → server (controllers/display only):
  `{type:'goto',index}`, `{type:'setNav',value}`, `{type:'blank',value}`, `{type:'pointer',x,y,on}`.
  Messages from view-code / `role=viewer` connections are ignored.
