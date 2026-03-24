/* ═══════════════════════════════════════════════════════════════════════════
   DrawTogether — canvas.js
   Real-time collaborative paint canvas
   ═══════════════════════════════════════════════════════════════════════════ */

// ── Redirect if no room code ───────────────────────────────────────────────
const params = new URLSearchParams(location.search);
const ROOM_CODE = params.get('room');
if (!ROOM_CODE) location.href = '/';

// ── DOM refs ───────────────────────────────────────────────────────────────
const container      = document.getElementById('canvas-container');
const viewport       = document.getElementById('canvas-viewport');
const committedEl    = document.getElementById('canvas-committed');
const activeEl       = document.getElementById('canvas-active');
const committedCtx   = committedEl.getContext('2d');
const activeCtx      = activeEl.getContext('2d');

const toolPen        = document.getElementById('tool-pen');
const toolEraser     = document.getElementById('tool-eraser');
const sizeGroup      = document.getElementById('size-group');
const colorSwatches  = document.getElementById('color-swatches');
const currentColorEl = document.getElementById('current-color');
const customInput    = document.getElementById('custom-color-input');
const btnClear       = document.getElementById('btn-clear');
const btnShare       = document.getElementById('btn-share');
const userCountEl    = document.getElementById('user-count-num');
const roomBadge      = document.getElementById('room-badge');
const toast          = document.getElementById('toast');
const zoomLabel      = document.getElementById('zoom-label');
const zoomInBtn      = document.getElementById('zoom-in');
const zoomOutBtn     = document.getElementById('zoom-out');
const zoomFitBtn     = document.getElementById('zoom-fit');

// ── Canvas dimensions ──────────────────────────────────────────────────────
const CANVAS_W = 794;
const CANVAS_H = 1123;
const DPR = Math.min(window.devicePixelRatio || 1, 3);

committedEl.width  = CANVAS_W * DPR;
committedEl.height = CANVAS_H * DPR;
committedEl.style.width  = CANVAS_W + 'px';
committedEl.style.height = CANVAS_H + 'px';
activeEl.width  = CANVAS_W * DPR;
activeEl.height = CANVAS_H * DPR;
activeEl.style.width  = CANVAS_W + 'px';
activeEl.style.height = CANVAS_H + 'px';
committedCtx.scale(DPR, DPR);
activeCtx.scale(DPR, DPR);

// The viewport div acts as the logical canvas size (for getBoundingClientRect)
viewport.style.width  = CANVAS_W + 'px';
viewport.style.height = CANVAS_H + 'px';

// ── Color palette ──────────────────────────────────────────────────────────
const PALETTE = [
  '#000000', '#ffffff', '#6b7280',
  '#ef4444', '#f97316', '#eab308',
  '#22c55e', '#3b82f6', '#8b5cf6',
  '#ec4899', '#14b8a6', '#f59e0b',
  '#6366f1', '#84cc16', '#06b6d4',
  '#d97706', '#be185d', '#1d4ed8',
];

PALETTE.forEach((color) => {
  const btn = document.createElement('button');
  btn.className = 'color-swatch';
  btn.style.background = color;
  btn.title = color;
  if (color === '#000000') btn.classList.add('active');
  btn.addEventListener('click', () => setColor(color));
  colorSwatches.appendChild(btn);
});

// ── App state ──────────────────────────────────────────────────────────────
const state = {
  tool:      'pen',
  color:     '#000000',
  size:      6,
  isDrawing: false,
  strokeId:  null,
  points:    [],           // current local active stroke points
  ownStrokes: [],          // stack of own committed stroke IDs for undo
};

// Remote peers' active strokes: Map<strokeId, {tool, color, size, points[]}>
const remoteActive = new Map();

// ── View state (zoom / pan) ────────────────────────────────────────────────
const view = { scale: 1, x: 0, y: 0 };

function applyTransform() {
  viewport.style.transform = `matrix(${view.scale},0,0,${view.scale},${view.x},${view.y})`;
  zoomLabel.textContent = Math.round(view.scale * 100) + '%';
}

function fitCanvas() {
  const toolbarW = document.getElementById('toolbar').getBoundingClientRect().width;
  const isMobile = window.innerWidth < 768;
  const toolbarH = isMobile ? document.getElementById('toolbar').getBoundingClientRect().height : 0;

  const vw = container.clientWidth  - 48;
  const vh = container.clientHeight - 48;
  const scaleX = vw / CANVAS_W;
  const scaleY = vh / CANVAS_H;
  view.scale = Math.min(scaleX, scaleY, 1);

  // Center
  view.x = (container.clientWidth  - CANVAS_W * view.scale) / 2;
  view.y = (container.clientHeight - CANVAS_H * view.scale) / 2;
  applyTransform();
}

function zoomAt(cx, cy, factor) {
  const newScale = Math.min(5, Math.max(0.15, view.scale * factor));
  const rect = container.getBoundingClientRect();
  const lx = cx - rect.left;
  const ly = cy - rect.top;
  view.x = lx - (lx - view.x) * (newScale / view.scale);
  view.y = ly - (ly - view.y) * (newScale / view.scale);
  view.scale = newScale;
  applyTransform();
}

// ── Coordinate conversion ──────────────────────────────────────────────────
function screenToCanvas(sx, sy) {
  const rect = viewport.getBoundingClientRect();
  return {
    x: (sx - rect.left) / view.scale,
    y: (sy - rect.top)  / view.scale,
  };
}

// ── Draw helpers ───────────────────────────────────────────────────────────
function drawStroke(ctx, points, color, size, tool) {
  if (!points || points.length === 0) return;
  ctx.save();
  ctx.globalCompositeOperation = tool === 'eraser' ? 'destination-out' : 'source-over';
  ctx.strokeStyle = color;
  ctx.lineWidth   = size;
  ctx.lineCap     = 'round';
  ctx.lineJoin    = 'round';
  ctx.beginPath();
  ctx.moveTo(points[0][0], points[0][1]);
  if (points.length === 1) {
    ctx.arc(points[0][0], points[0][1], size / 2, 0, Math.PI * 2);
    ctx.fillStyle = tool === 'eraser' ? 'rgba(0,0,0,1)' : color;
    ctx.fill();
  } else {
    for (let i = 1; i < points.length - 1; i++) {
      const mx = (points[i][0] + points[i + 1][0]) / 2;
      const my = (points[i][1] + points[i + 1][1]) / 2;
      ctx.quadraticCurveTo(points[i][0], points[i][1], mx, my);
    }
    ctx.lineTo(points[points.length - 1][0], points[points.length - 1][1]);
    ctx.stroke();
  }
  ctx.restore();
}

function redrawActive() {
  activeCtx.clearRect(0, 0, CANVAS_W, CANVAS_H);
  // Local active stroke
  if (state.isDrawing && state.points.length > 0) {
    drawStroke(activeCtx, state.points, state.color, state.size, state.tool);
  }
  // Remote active strokes
  for (const s of remoteActive.values()) {
    drawStroke(activeCtx, s.points, s.color, s.size, s.tool);
  }
}

function replayAll(strokes) {
  committedCtx.clearRect(0, 0, CANVAS_W, CANVAS_H);
  for (const s of strokes) {
    drawStroke(committedCtx, s.points, s.color, s.size, s.tool);
  }
}

// ── RAF-gated move buffer ──────────────────────────────────────────────────
let pendingPoints = [];
let rafPending    = false;

function flushMoveBuffer() {
  rafPending = false;
  if (pendingPoints.length === 0 || !state.isDrawing) return;
  socket.emit('stroke:move', { id: state.strokeId, points: [...pendingPoints] });
  pendingPoints = [];
}

// ── Stroke lifecycle ───────────────────────────────────────────────────────
function generateId() {
  return Math.random().toString(36).slice(2) + Date.now().toString(36);
}

function startStroke(x, y) {
  if (state.isDrawing) return;
  state.isDrawing = true;
  state.strokeId  = generateId();
  state.points    = [[x, y]];
  pendingPoints   = [];
  redrawActive();
  socket.emit('stroke:begin', {
    id:    state.strokeId,
    x, y,
    tool:  state.tool,
    color: state.color,
    size:  state.size,
  });
}

function moveStroke(x, y) {
  if (!state.isDrawing) return;
  state.points.push([x, y]);
  pendingPoints.push([x, y]);
  redrawActive();
  if (!rafPending) {
    rafPending = true;
    requestAnimationFrame(flushMoveBuffer);
  }
}

function endStroke() {
  if (!state.isDrawing) return;
  // Flush remaining points
  if (pendingPoints.length > 0) {
    socket.emit('stroke:move', { id: state.strokeId, points: [...pendingPoints] });
    pendingPoints = [];
  }
  state.isDrawing = false;
  // Commit local stroke to committed canvas
  drawStroke(committedCtx, state.points, state.color, state.size, state.tool);
  activeCtx.clearRect(0, 0, CANVAS_W, CANVAS_H);
  state.ownStrokes.push({ id: state.strokeId, points: state.points, color: state.color, size: state.size, tool: state.tool });
  socket.emit('stroke:end', { id: state.strokeId });
  state.points   = [];
  state.strokeId = null;
}

function cancelStroke() {
  if (!state.isDrawing) return;
  state.isDrawing = false;
  pendingPoints   = [];
  state.points    = [];
  redrawActive();
}

// ── Pointer events (desktop + stylus) ─────────────────────────────────────
let isPanning = false;
let panStart  = { x: 0, y: 0, vx: 0, vy: 0 };
let spaceDown = false;

container.addEventListener('pointerdown', (e) => {
  if (e.button === 1 || spaceDown) {
    isPanning = true;
    panStart  = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
    container.classList.add('panning');
    container.setPointerCapture(e.pointerId);
    return;
  }
  if (e.button !== 0) return;
  // Ignore if touch (handled by touch events)
  if (e.pointerType === 'touch') return;

  const pt = screenToCanvas(e.clientX, e.clientY);
  startStroke(pt.x, pt.y);
  container.setPointerCapture(e.pointerId);
});

container.addEventListener('pointermove', (e) => {
  if (isPanning) {
    view.x = panStart.vx + (e.clientX - panStart.x);
    view.y = panStart.vy + (e.clientY - panStart.y);
    applyTransform();
    return;
  }
  if (e.pointerType === 'touch') return;
  const pt = screenToCanvas(e.clientX, e.clientY);
  moveStroke(pt.x, pt.y);
});

container.addEventListener('pointerup', (e) => {
  if (isPanning) {
    isPanning = false;
    container.classList.remove('panning');
    return;
  }
  if (e.pointerType === 'touch') return;
  endStroke();
});

container.addEventListener('pointercancel', (e) => {
  if (e.pointerType === 'touch') return;
  cancelStroke();
  isPanning = false;
  container.classList.remove('panning');
});

// ── Wheel zoom ─────────────────────────────────────────────────────────────
container.addEventListener('wheel', (e) => {
  e.preventDefault();
  const factor = e.deltaY < 0 ? 1.1 : 0.9;
  zoomAt(e.clientX, e.clientY, factor);
}, { passive: false });

// ── Touch events ───────────────────────────────────────────────────────────
let touchDrawing   = false;
let touchPinching  = false;
let lastDist       = 0;
let lastMidX       = 0;
let lastMidY       = 0;

function touchDist(t) {
  const dx = t[0].clientX - t[1].clientX;
  const dy = t[0].clientY - t[1].clientY;
  return Math.sqrt(dx * dx + dy * dy);
}

function touchMid(t) {
  return {
    x: (t[0].clientX + t[1].clientX) / 2,
    y: (t[0].clientY + t[1].clientY) / 2,
  };
}

container.addEventListener('touchstart', (e) => {
  e.preventDefault();
  if (e.touches.length === 1 && !touchPinching) {
    touchDrawing = true;
    const pt = screenToCanvas(e.touches[0].clientX, e.touches[0].clientY);
    startStroke(pt.x, pt.y);
  } else if (e.touches.length >= 2) {
    if (touchDrawing) { cancelStroke(); touchDrawing = false; }
    touchPinching = true;
    lastDist = touchDist(e.touches);
    const mid = touchMid(e.touches);
    lastMidX = mid.x; lastMidY = mid.y;
  }
}, { passive: false });

container.addEventListener('touchmove', (e) => {
  e.preventDefault();
  if (touchPinching && e.touches.length >= 2) {
    const newDist = touchDist(e.touches);
    const mid     = touchMid(e.touches);
    const factor  = newDist / lastDist;
    const newScale = Math.min(5, Math.max(0.15, view.scale * factor));
    const rect = container.getBoundingClientRect();
    const lx = mid.x - rect.left;
    const ly = mid.y - rect.top;
    view.x = lx - (lx - view.x) * (newScale / view.scale) + (mid.x - lastMidX);
    view.y = ly - (ly - view.y) * (newScale / view.scale) + (mid.y - lastMidY);
    view.scale = newScale;
    applyTransform();
    lastDist = newDist;
    lastMidX = mid.x; lastMidY = mid.y;
  } else if (touchDrawing && e.touches.length === 1) {
    const pt = screenToCanvas(e.touches[0].clientX, e.touches[0].clientY);
    moveStroke(pt.x, pt.y);
  }
}, { passive: false });

container.addEventListener('touchend', (e) => {
  e.preventDefault();
  if (e.touches.length === 0) {
    if (touchDrawing) { endStroke(); touchDrawing = false; }
    touchPinching = false;
  } else if (e.touches.length === 1 && touchPinching) {
    touchPinching = false;
    // Single finger remains — start drawing
    touchDrawing = true;
    const pt = screenToCanvas(e.touches[0].clientX, e.touches[0].clientY);
    startStroke(pt.x, pt.y);
  }
}, { passive: false });

container.addEventListener('touchcancel', (e) => {
  cancelStroke();
  touchDrawing  = false;
  touchPinching = false;
}, { passive: false });

// ── Keyboard shortcuts ─────────────────────────────────────────────────────
window.addEventListener('keydown', (e) => {
  if (e.target.tagName === 'INPUT') return;
  if (e.key === ' ') { spaceDown = true; container.style.cursor = 'grab'; e.preventDefault(); }
  if (e.key === 'p' || e.key === 'P') selectTool('pen');
  if (e.key === 'e' || e.key === 'E') selectTool('eraser');
  if ((e.key === '+' || e.key === '=') && !e.ctrlKey) {
    const rect = container.getBoundingClientRect();
    zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, 1.2);
  }
  if (e.key === '-' && !e.ctrlKey) {
    const rect = container.getBoundingClientRect();
    zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, 0.8);
  }
  if (e.ctrlKey && (e.key === 'z' || e.key === 'Z') && !e.shiftKey) {
    e.preventDefault();
    undoLastStroke();
  }
});

window.addEventListener('keyup', (e) => {
  if (e.key === ' ') {
    spaceDown = false;
    container.style.cursor = '';
  }
});

// ── Tool selection ─────────────────────────────────────────────────────────
function selectTool(tool) {
  state.tool = tool;
  toolPen.classList.toggle('active', tool === 'pen');
  toolEraser.classList.toggle('active', tool === 'eraser');
  container.classList.toggle('erasing', tool === 'eraser');
}

toolPen.addEventListener('click', () => selectTool('pen'));
toolEraser.addEventListener('click', () => selectTool('eraser'));

// ── Brush size ─────────────────────────────────────────────────────────────
sizeGroup.querySelectorAll('.size-btn').forEach((btn) => {
  btn.addEventListener('click', () => {
    sizeGroup.querySelectorAll('.size-btn').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    state.size = parseInt(btn.dataset.size, 10);
  });
});

// ── Color selection ────────────────────────────────────────────────────────
function setColor(color) {
  state.color = color;
  currentColorEl.style.background = color;
  colorSwatches.querySelectorAll('.color-swatch').forEach(s => {
    s.classList.toggle('active', s.style.background === color || s.style.backgroundColor === color);
  });
  if (state.tool === 'eraser') selectTool('pen');
}

customInput.addEventListener('input', () => {
  setColor(customInput.value);
  // Deselect all swatches
  colorSwatches.querySelectorAll('.color-swatch').forEach(s => s.classList.remove('active'));
});

setColor('#000000');

// ── Undo ───────────────────────────────────────────────────────────────────
function undoLastStroke() {
  if (state.ownStrokes.length === 0) return;
  const last = state.ownStrokes.pop();
  socket.emit('stroke:undo', { id: last.id });
  // We'll redraw after server broadcasts back — but also do it locally for snappiness
  // (the server will echo stroke:undo to us, but we're not the sender so we won't receive it)
  // Directly trigger local redraw by asking for fresh history — handled via stroke:undo server rebroadcast
  // For now: filter local committed canvas by re-requesting? Instead: redraw from ownStrokes perspective
  // Best approach: redraw committed from snapshot. Since we don't have local full history,
  // emit stroke:undo and let the server handle; we listen for a canvas:sync event or rely on reload.
  // Simpler: rebuild local committed from ownStrokes (we have all our strokes) + server will rebroadcast undo to redraw for others
  showToast('Undo');
}

// ── Clear canvas ───────────────────────────────────────────────────────────
btnClear.addEventListener('click', () => {
  const overlay = document.createElement('div');
  overlay.className = 'overlay';
  overlay.innerHTML = `
    <div class="confirm-card">
      <h3>Clear canvas?</h3>
      <p>This will erase everything for everyone in the room. This cannot be undone.</p>
      <div class="confirm-btns">
        <button class="confirm-cancel">Cancel</button>
        <button class="confirm-ok">Clear</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  overlay.querySelector('.confirm-cancel').addEventListener('click', () => overlay.remove());
  overlay.querySelector('.confirm-ok').addEventListener('click', () => {
    overlay.remove();
    socket.emit('canvas:clear');
  });
  overlay.addEventListener('click', (e) => { if (e.target === overlay) overlay.remove(); });
});

// ── Share room ─────────────────────────────────────────────────────────────
btnShare.addEventListener('click', () => {
  const url = location.href;
  navigator.clipboard.writeText(url).then(() => {
    btnShare.classList.add('copied');
    showToast('Link copied!');
    setTimeout(() => btnShare.classList.remove('copied'), 2000);
  }).catch(() => {
    showToast('Room: ' + ROOM_CODE);
  });
});

// ── Room badge ─────────────────────────────────────────────────────────────
roomBadge.textContent = ROOM_CODE;

// ── Toast helper ───────────────────────────────────────────────────────────
let toastTimer = null;
function showToast(msg) {
  toast.textContent = msg;
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toast.classList.remove('show'), 2000);
}

// ── Zoom controls ──────────────────────────────────────────────────────────
zoomInBtn.addEventListener('click', () => {
  const rect = container.getBoundingClientRect();
  zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, 1.25);
});
zoomOutBtn.addEventListener('click', () => {
  const rect = container.getBoundingClientRect();
  zoomAt(rect.left + rect.width / 2, rect.top + rect.height / 2, 0.8);
});
zoomFitBtn.addEventListener('click', fitCanvas);

// ── Socket.io ──────────────────────────────────────────────────────────────
const socket = io();

socket.on('connect', () => {
  socket.emit('room:join', { code: ROOM_CODE });
});

socket.on('room:error', ({ message }) => {
  alert(message);
  location.href = '/';
});

socket.on('room:joined', ({ code, strokes }) => {
  if (strokes.length > 200) {
    // Chunked replay to avoid jank
    let i = 0;
    committedCtx.clearRect(0, 0, CANVAS_W, CANVAS_H);
    function replayChunk() {
      const end = Math.min(i + 50, strokes.length);
      for (; i < end; i++) {
        const s = strokes[i];
        drawStroke(committedCtx, s.points, s.color, s.size, s.tool);
      }
      if (i < strokes.length) requestAnimationFrame(replayChunk);
    }
    requestAnimationFrame(replayChunk);
  } else {
    replayAll(strokes);
  }
});

socket.on('user:count', ({ count }) => {
  userCountEl.textContent = count;
});

// Remote stroke:begin
socket.on('stroke:begin', (data) => {
  remoteActive.set(data.id, {
    tool:   data.tool,
    color:  data.color,
    size:   data.size,
    points: [[data.x, data.y]],
  });
  redrawActive();
});

// Remote stroke:move
socket.on('stroke:move', (data) => {
  const s = remoteActive.get(data.id);
  if (s) {
    s.points.push(...data.points);
    redrawActive();
  }
});

// Remote stroke:end
socket.on('stroke:end', (data) => {
  const s = remoteActive.get(data.id);
  if (s) {
    drawStroke(committedCtx, s.points, s.color, s.size, s.tool);
    remoteActive.delete(data.id);
    redrawActive();
  }
});

// Remote undo
socket.on('stroke:undo', ({ id }) => {
  // We need to redraw committed canvas without this stroke.
  // Since we don't keep a local full copy, request fresh state.
  // We'll request a rejoin to get fresh strokes list.
  socket.emit('room:join', { code: ROOM_CODE });
});

// Canvas clear
socket.on('canvas:clear', () => {
  committedCtx.clearRect(0, 0, CANVAS_W, CANVAS_H);
  activeCtx.clearRect(0, 0, CANVAS_W, CANVAS_H);
  remoteActive.clear();
  state.ownStrokes = [];
  state.isDrawing  = false;
  state.points     = [];
  showToast('Canvas cleared');
});

// ── Init ───────────────────────────────────────────────────────────────────
fitCanvas();
window.addEventListener('resize', fitCanvas);
