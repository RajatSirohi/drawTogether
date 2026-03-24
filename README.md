# DrawTogether

A real-time collaborative drawing app where multiple people can draw on a shared A3 canvas simultaneously. Anyone can create a room, share the link, and start drawing together — no login required.

Built with **Node.js**, **Express**, **Socket.io**, and vanilla **HTML/CSS/JS**. No frameworks, no build step, no database.

---

## Table of Contents

1. [Live Demo](#live-demo)
2. [Features](#features)
3. [How it Works — Big Picture](#how-it-works--big-picture)
4. [Project Structure](#project-structure)
5. [Running Locally](#running-locally)
6. [Deep Dive: Key Technical Concepts](#deep-dive-key-technical-concepts)
   - [The Room System](#the-room-system)
   - [Canvas Coordinate System](#canvas-coordinate-system)
   - [Two-Canvas Architecture](#two-canvas-architecture)
   - [Real-time Sync with Socket.io](#real-time-sync-with-socketio)
   - [Stroke Storage: Vector Log vs Bitmap](#stroke-storage-vector-log-vs-bitmap)
   - [Low-Latency Move Batching](#low-latency-move-batching)
   - [Zoom & Pan](#zoom--pan)
   - [Touch vs Draw Disambiguation](#touch-vs-draw-disambiguation)
   - [The Eraser](#the-eraser)
7. [Socket Event Reference](#socket-event-reference)
8. [Sequence Diagram: Full Drawing Session](#sequence-diagram-full-drawing-session)
9. [Deploying to Render](#deploying-to-render)
10. [Scaling Beyond One Server](#scaling-beyond-one-server)
11. [Future Features You Could Add](#future-features-you-could-add)
12. [Learning Resources](#learning-resources)

---

## Live Demo

> Deploy to Render (see [Deploying to Render](#deploying-to-render)) and paste your URL here.

---

## Features

- Create a drawing room instantly — get a shareable 6-character code
- Join any room by entering the code
- A3-sized canvas (794 × 1123 px) — feels like a real sheet of paper
- Tools: **Pen**, **Eraser**, 18-color palette + custom color, 4 brush sizes
- **Pinch to zoom** on mobile, **scroll wheel** on desktop
- **Pan** with two fingers (mobile) or Space+drag / middle-click (desktop)
- **Undo** your last stroke (`Ctrl+Z`)
- **Clear canvas** for everyone (with confirmation)
- New users joining mid-session see the full canvas history
- Works on all devices — phone, tablet, desktop
- Shows live online user count

---

## How it Works — Big Picture

```
┌──────────────────────────────────────────────────────────────────┐
│                        BROWSER (each user)                       │
│                                                                  │
│  ┌────────────┐   pointer/touch events   ┌───────────────────┐  │
│  │  Toolbar   │ ─────────────────────→  │   canvas.js        │  │
│  │ (tools,    │                          │                    │  │
│  │  colors,   │   canvas redraws  ←───── │  - draws strokes   │  │
│  │  sizes)    │                          │  - manages zoom    │  │
│  └────────────┘                          │  - emits socket    │  │
│                                          │    events          │  │
│                                          └────────┬───────────┘  │
└───────────────────────────────────────────────────┼──────────────┘
                                                    │ WebSocket
                                          ┌─────────▼───────────┐
                                          │      server.js       │
                                          │                      │
                                          │  Express (static)    │
                                          │  Socket.io           │
                                          │                      │
                                          │  rooms: Map {        │
                                          │    "ABC123": {       │
                                          │      strokes: [...], │
                                          │      clients: Set    │
                                          │    }                 │
                                          │  }                   │
                                          └──────────────────────┘
```

The server has two jobs:
1. **Serve static files** — `index.html`, `canvas.html`, `style.css`, `canvas.js`
2. **Relay drawing events** — when User A draws, the server immediately forwards the stroke to all other users in the same room

All canvas state (the list of strokes ever drawn) lives in memory on the server inside a `rooms` Map. There is no database.

---

## Project Structure

```
RTF/
├── server.js           ← Node.js server: Express + Socket.io
├── package.json        ← Dependencies (express, socket.io only)
├── render.yaml         ← Render deployment config
├── .gitignore
├── README.md
└── public/             ← Everything served as static files
    ├── index.html      ← Landing page (Create / Join)
    ├── canvas.html     ← The drawing page
    ├── style.css       ← All styles (responsive, dark theme)
    └── canvas.js       ← All drawing logic + socket handling
```

### `server.js`

The entire backend. Responsibilities:

- Serves `public/` as static files via Express
- Manages **rooms** — each room has a unique 6-character code, a list of completed strokes, a set of connected socket IDs
- When a stroke event arrives from one client, it **forwards it immediately** to all other clients in the room (before even updating its own state — this minimises latency)
- Accumulates stroke points as they arrive, commits the full stroke to history when `stroke:end` arrives
- Runs a cleanup interval every 5 minutes to delete inactive rooms

### `public/index.html`

The landing page. A single card with two options:

- **Create New Canvas** — emits `room:create` to the server, gets back a room code, redirects to `/canvas.html?room=CODE`
- **Join Canvas** — user types a 6-char code, emits `room:join`, gets redirected on success or shown an error

No server-side rendering — the page uses Socket.io to talk to the server directly from the browser.

### `public/canvas.html`

The drawing page. Its DOM structure is important:

```
#canvas-container          ← fills the viewport, captures pointer events
  └── #canvas-viewport     ← receives CSS transform for zoom/pan
        ├── #canvas-committed   ← bottom layer: all finished strokes
        └── #canvas-active      ← top layer: strokes in progress
<aside #toolbar>           ← tools, colors, sizes
```

The separation of `canvas-viewport` (the zoomable container) from `canvas-container` (the fixed viewport) is what makes zoom/pan work cleanly — explained in detail below.

### `public/style.css`

Uses **CSS custom properties** (`--accent`, `--toolbar-w`, etc.) for easy theming. Key layout decisions:

- **Desktop**: toolbar is a 64px fixed strip on the left, canvas fills the rest
- **Mobile** (`max-width: 767px`): toolbar flips to a horizontal strip pinned to the bottom, above the safe area
- `touch-action: none` on `body` — suppresses all browser default touch behaviours (scroll, zoom) so the app has full control
- `will-change: transform` on `#canvas-viewport` — hints to the browser to promote it to a GPU compositing layer for smooth zoom/pan

### `public/canvas.js`

The biggest file — all the drawing logic. Top-level sections:

1. Parse `?room=CODE` from the URL; redirect home if missing
2. Set up canvas elements with HiDPI (`devicePixelRatio`) scaling
3. Define view state (`view.scale`, `view.x`, `view.y`) and `fitCanvas()` on load
4. Drawing functions: `startStroke`, `moveStroke`, `endStroke`
5. Pointer event listeners (desktop + stylus)
6. Touch event listeners (mobile draw + pinch)
7. Wheel zoom handler
8. Keyboard shortcuts
9. Toolbar button handlers (tool, size, color, clear, share, undo)
10. Socket.io event handlers (receive remote strokes, replay history)

---

## Running Locally

**Prerequisites:** Node.js 18+ and npm

```bash
# Clone / download the project, then:
cd RTF
npm install
npm run dev       # starts server with file watching on port 3000
```

Open `http://localhost:3000` in your browser.

To test multi-user drawing, open the same room URL in two different browser tabs (or two different browsers).

---

## Deep Dive: Key Technical Concepts

### The Room System

When a user clicks "Create New Canvas", the server:

1. Generates a 6-character code from an unambiguous charset (`ABCDEFGHJKLMNPQRSTUVWXYZ23456789` — no `O`/`0` or `I`/`1` confusion)
2. Creates a room object:
   ```js
   {
     code: "ABC123",
     createdAt: Date.now(),
     lastActivity: Date.now(),
     strokes: [],          // full history of completed strokes
     clients: new Set()    // socket IDs currently connected
   }
   ```
3. The socket joins a Socket.io room with that code as the name
4. The client is redirected to `/canvas.html?room=ABC123`

When a second user visits that URL, their client emits `room:join` with the code. The server sends back the full `strokes[]` array so the new user can replay everything that was drawn before they arrived.

Rooms are automatically deleted after 4 hours of inactivity or 30 minutes of being empty.

---

### Canvas Coordinate System

This is the most important concept to understand. There are **two coordinate spaces**:

```
LOGICAL CANVAS SPACE     (794 × 1123 px — what gets stored and transmitted)
         ↕  CSS transform matrix(scale, 0, 0, scale, tx, ty)
SCREEN SPACE             (varies by device and zoom level)
```

The actual `<canvas>` elements are always **794 × 1123 CSS pixels**. They never resize. When the user zooms in, we apply a CSS transform to the `#canvas-viewport` div that wraps them — the canvas just gets visually scaled up by the browser's compositor.

**Why CSS transform instead of canvas `ctx.setTransform()`?**

The canvas 2D API has its own transform matrix. You could theoretically use `ctx.scale()` and `ctx.translate()` to implement zoom. But this creates problems:

- Every draw call (including history replay) needs to know the current zoom level
- Hit testing and coordinate conversion becomes tied to the canvas context state
- Resetting the transform and re-rendering is error-prone

With CSS transform on a wrapper div, the drawing code **never needs to know about zoom**. All strokes are always drawn in logical canvas coordinates (0–794, 0–1123). The browser's GPU handles the visual scaling.

**Converting screen clicks to canvas coordinates:**

```js
function screenToCanvas(screenX, screenY) {
  const rect = viewport.getBoundingClientRect();
  return {
    x: (screenX - rect.left) / view.scale,
    y: (screenY - rect.top)  / view.scale,
  };
}
```

`getBoundingClientRect()` on the viewport div returns its **transformed** bounding box in screen pixels. Subtracting the top-left corner gives position within the viewport, then dividing by `view.scale` converts to logical canvas coordinates. This works at any zoom level.

**HiDPI / Retina screens:**

On a Retina display, `devicePixelRatio` is 2. This means 1 CSS pixel = 2 physical pixels. If you create a canvas at 794 × 1123 CSS pixels and draw on it, the browser has to upscale it 2× to fill the physical display — this looks blurry.

The fix is to size the canvas backing store at `794 * DPR × 1123 * DPR` physical pixels, but keep its CSS size at `794px × 1123px`. Then `ctx.scale(DPR, DPR)` once so all draw calls still use logical coordinates.

```js
const DPR = Math.min(window.devicePixelRatio || 1, 3);
canvas.width  = 794 * DPR;   // physical pixels
canvas.height = 1123 * DPR;
canvas.style.width  = '794px';  // CSS size stays logical
canvas.style.height = '1123px';
ctx.scale(DPR, DPR);             // draw calls in logical px
```

---

### Two-Canvas Architecture

The drawing page uses **two stacked canvas elements**:

```
┌─────────────────────────┐
│   #canvas-active        │  ← z-index top, pointer-events: none
│   (in-progress strokes) │     cleared and redrawn every pointer move
├─────────────────────────┤
│   #canvas-committed     │  ← bottom, white background
│   (finished strokes)    │     only redrawn when a stroke completes
└─────────────────────────┘
```

**Why two canvases?**

When you're drawing, the stroke in progress updates 60 times per second (once per animation frame). If you drew everything on one canvas, you'd have to redraw the entire history on every mouse move — that's potentially thousands of bezier curves per frame, which would be slow.

With two canvases, `#canvas-committed` is only touched when:
- A stroke finishes (draw it once, it stays forever)
- A new user joins and history is replayed
- Undo or clear happens

`#canvas-active` is cleared and redrawn cheaply every frame — it only ever contains 1–4 strokes (yours + remote users currently drawing).

---

### Real-time Sync with Socket.io

Socket.io is built on WebSockets with automatic fallback to HTTP long-polling. It also handles reconnection automatically — if a user's mobile connection drops briefly, Socket.io buffers events and reconnects without losing state.

**Why Socket.io instead of raw WebSockets?**

Raw WebSockets (`new WebSocket(url)`) are lower-level. You'd have to implement:
- Reconnection logic manually
- Room/channel broadcast (with raw WS, the server must manually track which socket IDs are in which room)
- Fallback to polling for restrictive networks (airports, corporate proxies)

Socket.io gives you `socket.to(roomCode).emit(event, data)` — one line to broadcast to everyone in a room except the sender. That's the entire multi-user relay logic.

**The relay pattern — forward before storing:**

```js
socket.on('stroke:begin', (data) => {
  const stroke = { ...data, userId: socket.id, points: [[data.x, data.y]] };
  pendingStrokes.set(data.id, stroke);   // store for later commit
  broadcast('stroke:begin', stroke);     // forward to peers immediately
});
```

The server forwards the event to peers *before* doing any state mutation. This shaves a few microseconds off the hot path and keeps latency as low as possible.

---

### Stroke Storage: Vector Log vs Bitmap

The server stores all drawing as an **append-only log of stroke commands** — not as a bitmap image.

Each committed stroke looks like:
```js
{
  id: "abc123",
  tool: "pen",         // or "eraser"
  color: "#e63946",
  size: 6,
  points: [[12, 45], [13, 47], [15, 52], ...],  // full path
  userId: "socket-id"
}
```

**Why not just store a PNG?**

| | Vector Log | Bitmap (PNG) |
|---|---|---|
| Size for typical session | ~10–50 KB | ~3.5 MB (794×1123×4 bytes) |
| New user joins | Send log, replay in browser | Transfer full PNG |
| Undo | Filter out one stroke by ID | Impossible without re-rendering |
| Server-side rendering | Not needed | Needs `node-canvas` or headless Chrome |
| Fidelity | Pixel-perfect | Lossy at JPEG, lossless but large at PNG |

The only downside of the vector log is memory growth over very long sessions (10,000+ strokes). For a typical collaborative sketch session, this is not a practical concern.

---

### Low-Latency Move Batching

On a fast drawing motion, `pointermove` fires up to 250 times per second. If you emitted a socket event on every single event, you'd flood the network.

The solution is **RAF-gated batching** — buffer all the points that arrive during one animation frame (~16ms at 60fps), then emit them all as one socket message:

```js
let pendingPoints = [];
let rafPending    = false;

canvas.addEventListener('pointermove', (e) => {
  if (!state.isDrawing) return;
  const pt = screenToCanvas(e.clientX, e.clientY);
  pendingPoints.push([pt.x, pt.y]);   // buffer the point

  if (!rafPending) {
    rafPending = true;
    requestAnimationFrame(() => {
      rafPending = false;
      // emit all buffered points as one message
      socket.emit('stroke:move', { id: state.strokeId, points: [...pendingPoints] });
      pendingPoints = [];
    });
  }
});
```

This reduces socket messages from ~250/sec to ~60/sec while keeping the perceived latency at one frame. The recipient's canvas still gets every point — they just arrive in small batches instead of one at a time.

---

### Zoom & Pan

The view state is three numbers:

```js
const view = { scale: 1.0, x: 0, y: 0 };
```

`scale` is the zoom multiplier (0.15× to 5×). `x` and `y` are the CSS translation of the canvas viewport div.

The CSS transform applied to `#canvas-viewport` is:
```
transform: matrix(scale, 0, 0, scale, x, y)
```

**Zoom toward cursor (desktop scroll wheel):**

When zooming, you want the point under the cursor to stay fixed. The math is:

```js
function zoomAt(cursorX, cursorY, factor) {
  const newScale = clamp(view.scale * factor, 0.15, 5);
  // cursorX, cursorY are screen coordinates relative to the container
  view.x = cursorX - (cursorX - view.x) * (newScale / view.scale);
  view.y = cursorY - (cursorY - view.y) * (newScale / view.scale);
  view.scale = newScale;
  applyTransform();
}
```

The `(newScale / view.scale)` ratio is the zoom delta. Multiplying the distance from the cursor to the old origin by this ratio gives the new origin that keeps the cursor point stationary.

**Pinch zoom (mobile):**

Two-finger pinch is handled by tracking the distance between two touch points and the midpoint:

```js
const newDist   = touchDist(e.touches);
const factor    = newDist / lastDist;   // > 1 = spreading, < 1 = pinching
const mid       = touchMid(e.touches);
// zoom toward the midpoint, also pan by midpoint delta
view.scale = clamp(view.scale * factor, 0.15, 5);
view.x    += mid.x - lastMidX;
view.y    += mid.y - lastMidY;
```

This handles zoom and pan simultaneously in one gesture.

---

### Touch vs Draw Disambiguation

Mobile touch events are tricky because a single touch means "draw" but two touches mean "zoom/pan". The disambiguation logic:

```
touchstart (1 finger)  → start drawing
touchstart (2 fingers) → cancel any active stroke, enter pinch mode
touchmove  (1 finger)  → continue drawing
touchmove  (2 fingers) → pinch zoom + pan
touchend   (0 fingers) → end stroke or end pinch
touchend   (1 finger remains after pinch) → end pinch, start drawing
```

The critical detail: all touch handlers use `{ passive: false }` and call `e.preventDefault()`. Without this, the browser tries to handle the gestures itself (page scroll, browser zoom) and fights with the app.

---

### The Eraser

The eraser tool uses the HTML5 Canvas composite operation `destination-out`:

```js
ctx.globalCompositeOperation = tool === 'eraser' ? 'destination-out' : 'source-over';
```

`destination-out` makes new drawing **punch holes** in what's already there — effectively erasing. The alpha channel of whatever you draw becomes transparent in the existing canvas content.

This is why `#canvas-committed` has a **transparent background** (not white). The white paper look comes from a CSS `background-color: white` on the element, not from canvas pixels. If the canvas itself were white, `destination-out` would punch holes to transparency — and you'd see the dark page background through the "erased" areas.

---

## Socket Event Reference

| Event | Direction | Payload | Description |
|---|---|---|---|
| `room:create` | Client → Server | `{}` | Create a new room |
| `room:join` | Client → Server | `{ code }` | Join an existing room |
| `room:joined` | Server → Client | `{ code, strokes[] }` | Confirm join + full stroke history |
| `room:error` | Server → Client | `{ message }` | Room not found |
| `stroke:begin` | Client → Server → Peers | `{ id, x, y, tool, color, size }` | Start a new stroke |
| `stroke:move` | Client → Server → Peers | `{ id, points: [[x,y],...] }` | Extend active stroke (batched) |
| `stroke:end` | Client → Server → Peers | `{ id }` | Finish stroke, commit to history |
| `stroke:undo` | Client → Server → Peers | `{ id }` | Remove a stroke from history |
| `canvas:clear` | Client → Server → All | `{}` | Clear all strokes for the room |
| `user:count` | Server → All in room | `{ count }` | Updated online user count |

---

## Sequence Diagram: Full Drawing Session

```
User A (draws)          Server               User B (joins later)
     │                    │                        │
     │── room:create ────→│                        │
     │←─ room:joined ─────│                        │
     │   { code, [] }     │                        │
     │                    │                        │
     │  [draws stroke]     │                       │
     │── stroke:begin ───→│                        │
     │── stroke:move ────→│                        │
     │── stroke:move ────→│  (server buffers pts)  │
     │── stroke:end ─────→│  committed to strokes[]│
     │                    │                        │
     │                    │←── room:join ──────────│
     │                    │    { code }            │
     │                    │──→ room:joined ────────│
     │                    │    { code,             │
     │                    │      strokes: [        │
     │                    │        {A's stroke}    │
     │                    │      ] }               │
     │                    │                        │ [replays history]
     │                    │                        │
     │  [draws again]      │                       │
     │── stroke:begin ───→│── stroke:begin ───────→│
     │── stroke:move ────→│── stroke:move ────────→│ [sees A drawing live]
     │── stroke:end ─────→│── stroke:end ─────────→│ [committed to their canvas]
```

---

## Deploying to Render

### Prerequisites
- A [GitHub](https://github.com) account with a new empty repository
- A [Render](https://render.com) account (free tier works)

### Step 1 — Push to GitHub

Run these commands inside the `RTF/` folder:

```bash
git init
git add .
git commit -m "Initial commit"
git remote add origin https://github.com/YOUR_USERNAME/YOUR_REPO.git
git branch -M main
git push -u origin main
```

### Step 2 — Deploy on Render

1. Go to your Render dashboard → **New +** → **Web Service**
2. Connect GitHub and select your repository
3. Render detects `render.yaml` and pre-fills all settings automatically
4. Click **Create Web Service**
5. Wait ~2 minutes for the build → your app is live at `https://drawtogether.onrender.com`

### Free Tier Note

Render's free tier **spins down** after 15 minutes of inactivity. The first request after sleep takes ~30 seconds to wake up. To avoid this, upgrade to the Starter plan ($7/month) or use a free uptime monitoring service (like UptimeRobot) to ping the app every 10 minutes.

---

## Scaling Beyond One Server

The current app runs fine as a single Node.js process. Here's what you'd need to change to scale to multiple servers (e.g. to handle thousands of concurrent users):

### 1. Redis Adapter for Socket.io

Right now, `socket.to(roomCode).emit()` only broadcasts to clients connected to the **same process**. If you run two server instances, users on different instances can't see each other's strokes.

The fix is the [Socket.io Redis Adapter](https://socket.io/docs/v4/redis-adapter/), which uses Redis pub/sub to relay events between instances:

```js
const { createAdapter } = require('@socket.io/redis-adapter');
const { createClient }  = require('redis');

const pubClient = createClient({ url: process.env.REDIS_URL });
const subClient = pubClient.duplicate();
await Promise.all([pubClient.connect(), subClient.connect()]);
io.adapter(createAdapter(pubClient, subClient));
```

Add `@socket.io/redis-adapter` and `redis` to `package.json`. Provision a Redis instance (Render offers managed Redis). No changes to any other code needed.

### 2. Persistent Rooms (Database)

Currently, all room data lives in memory. A server restart (or Render free tier spin-down) clears everything.

To persist rooms across restarts:
- Add **PostgreSQL** or **SQLite** (via `better-sqlite3` for simplicity)
- Store rooms and strokes in the DB
- On `room:join`, load stroke history from DB instead of memory
- On `stroke:end`, append to DB in addition to the in-memory array

For SQLite, the schema is simple:
```sql
CREATE TABLE rooms (code TEXT PRIMARY KEY, created_at INTEGER, last_activity INTEGER);
CREATE TABLE strokes (id TEXT PRIMARY KEY, room_code TEXT, tool TEXT, color TEXT,
                      size REAL, points TEXT, user_id TEXT, created_at INTEGER);
```

### 3. Binary Stroke Encoding

Stroke coordinates are currently sent as JSON arrays: `[[12.5, 45.2], [13.1, 47.8], ...]`

JSON is human-readable but verbose. You could encode each point as two 16-bit integers (sufficient for a 794×1123 canvas) in a binary `ArrayBuffer`, reducing payload size by ~60%. Socket.io supports binary data natively. This is an optimisation only worth doing at high traffic volumes.

### 4. Rate Limiting

Add per-socket rate limiting to `stroke:move` to prevent a single user from flooding the server:

```js
const MOVE_LIMIT = 100; // max move events per second per socket
let moveCount = 0;
setInterval(() => moveCount = 0, 1000);

socket.on('stroke:move', (data) => {
  if (++moveCount > MOVE_LIMIT) return; // silently drop excess
  // ... rest of handler
});
```

### 5. Canvas Snapshot Export

When a user finishes a stroke, export the canvas to a PNG and upload it to **S3** or **Cloudflare R2**. New users who join a room with a very long history could load the PNG snapshot and only replay recent strokes on top — dramatically reducing replay time for old rooms.

---

## Future Features You Could Add

These are all buildable on top of the current architecture:

| Feature | What it involves |
|---|---|
| **Cursor presence** | Broadcast `cursor:move` events with `{x, y, userId}` and draw small labeled dots at each peer's cursor position on `#canvas-active` |
| **Named users + colors** | Assign each socket a random display name and color on connect; include in `stroke:begin` events; show in user count badge |
| **Text tool** | Add `<div contenteditable>` overlays positioned in canvas-space, save as SVG text in the stroke log |
| **Shape tools** | Rectangle, circle, line, arrow — record start/end point and re-render the shape on every `stroke:move` (on the active canvas) |
| **Lasso / select + move** | Record a polygon selection, track which committed strokes fall inside, translate their points on drag, re-emit as new strokes |
| **Image upload** | Accept drag-and-drop files, draw them to `#canvas-committed` with `ctx.drawImage()`, store as base64 in the stroke log |
| **Canvas export (PNG)** | `committedEl.toDataURL('image/png')` — trigger a download link |
| **Fill bucket** | Flood-fill algorithm on `getImageData()` / `putImageData()` — pick a start pixel and expand to all connected same-color pixels |
| **Layers** | Multiple named canvas stacks; each layer is a `{committed, active}` canvas pair; toolbar shows layer list |
| **Chat sidebar** | Add a `chat:message` socket event; append messages to a sidebar `<div>`; no database needed (ephemeral) |
| **Canvas backgrounds** | CSS `background-image` on `#canvas-committed`'s container: dot grid, line grid, graph paper |
| **Persistent rooms** | Add SQLite/PostgreSQL (see [Scaling](#scaling-beyond-one-server)) |
| **PWA / installable** | Add `manifest.json` and a service worker; the app already works offline after first load (no server calls needed once the canvas page is open) |

---

## Learning Resources

- [MDN — Canvas API](https://developer.mozilla.org/en-US/docs/Web/API/Canvas_API) — everything about `ctx.beginPath()`, `ctx.quadraticCurveTo()`, composite operations, etc.
- [MDN — Pointer Events](https://developer.mozilla.org/en-US/docs/Web/API/Pointer_events) — the unified event model for mouse, touch, and stylus
- [MDN — Touch Events](https://developer.mozilla.org/en-US/docs/Web/API/Touch_events) — for pinch gesture handling
- [Socket.io Documentation](https://socket.io/docs/v4/) — rooms, namespaces, binary data, the Redis adapter
- [MDN — getBoundingClientRect](https://developer.mozilla.org/en-US/docs/Web/API/Element/getBoundingClientRect) — why this is the right way to convert screen coordinates to element-local coordinates
- [MDN — globalCompositeOperation](https://developer.mozilla.org/en-US/docs/Web/API/CanvasRenderingContext2D/globalCompositeOperation) — `destination-out` and all other blend modes explained with visuals
- [CSS Transforms — MDN](https://developer.mozilla.org/en-US/docs/Web/CSS/transform) — how `matrix()` works
- [requestAnimationFrame — MDN](https://developer.mozilla.org/en-US/docs/Web/API/window/requestAnimationFrame) — the basis for the RAF batching pattern
- [Render Docs — Node.js](https://render.com/docs/node-express-app) — official guide to deploying Node/Express on Render

---

## License

MIT — do whatever you want with it.
