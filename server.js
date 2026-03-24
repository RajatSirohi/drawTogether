const express = require('express');
const http = require('http');
const { Server } = require('socket.io');
const path = require('path');

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  cors: { origin: '*' },
  transports: ['websocket', 'polling'],
  allowEIO3: true,
});

app.use(express.static(path.join(__dirname, 'public')));

// ── Room state ────────────────────────────────────────────────────────────────
const rooms = new Map(); // code -> { code, createdAt, lastActivity, strokes[], clients: Set }
const pendingStrokes = new Map(); // strokeId -> { meta + points[] }

const CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateCode() {
  let code;
  do {
    code = Array.from({ length: 6 }, () => CHARS[Math.floor(Math.random() * CHARS.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function getOrError(socket, code) {
  const room = rooms.get(code);
  if (!room) {
    socket.emit('room:error', { message: 'Room not found. Check the code and try again.' });
    return null;
  }
  return room;
}

// ── Cleanup ───────────────────────────────────────────────────────────────────
const ROOM_TTL = 4 * 60 * 60 * 1000;   // 4 hours inactivity
const EMPTY_TTL = 30 * 60 * 1000;       // 30 min empty

setInterval(() => {
  const now = Date.now();
  for (const [code, room] of rooms) {
    if (now - room.lastActivity > ROOM_TTL) { rooms.delete(code); continue; }
    if (room.clients.size === 0 && now - room.createdAt > EMPTY_TTL) rooms.delete(code);
  }
}, 5 * 60 * 1000);

// ── Socket handling ───────────────────────────────────────────────────────────
io.on('connection', (socket) => {
  let currentRoom = null;

  function broadcast(event, data) {
    if (currentRoom) socket.to(currentRoom).emit(event, data);
  }

  function broadcastUserCount() {
    if (!currentRoom) return;
    const room = rooms.get(currentRoom);
    if (room) io.to(currentRoom).emit('user:count', { count: room.clients.size });
  }

  function leaveCurrentRoom() {
    if (!currentRoom) return;
    const room = rooms.get(currentRoom);
    if (room) {
      room.clients.delete(socket.id);
      // clean up any pending strokes for this socket
      for (const [id, s] of pendingStrokes) {
        if (s.userId === socket.id) pendingStrokes.delete(id);
      }
    }
    socket.leave(currentRoom);
    broadcastUserCount();
    currentRoom = null;
  }

  // Create room
  socket.on('room:create', () => {
    leaveCurrentRoom();
    const code = generateCode();
    rooms.set(code, {
      code,
      createdAt: Date.now(),
      lastActivity: Date.now(),
      strokes: [],
      clients: new Set([socket.id])
    });
    socket.join(code);
    currentRoom = code;
    socket.emit('room:joined', { code, strokes: [] });
    broadcastUserCount();
  });

  // Join room
  socket.on('room:join', ({ code }) => {
    const upper = (code || '').toUpperCase().trim();
    const room = getOrError(socket, upper);
    if (!room) return;

    leaveCurrentRoom();
    room.clients.add(socket.id);
    room.lastActivity = Date.now();
    socket.join(upper);
    currentRoom = upper;
    socket.emit('room:joined', { code: upper, strokes: room.strokes });
    broadcastUserCount();
  });

  // Stroke begin
  socket.on('stroke:begin', (data) => {
    const room = rooms.get(currentRoom);
    if (!room) return;
    const stroke = { ...data, userId: socket.id, points: [[data.x, data.y]] };
    pendingStrokes.set(data.id, stroke);
    room.lastActivity = Date.now();
    // Forward immediately for low latency
    broadcast('stroke:begin', stroke);
  });

  // Stroke move
  socket.on('stroke:move', (data) => {
    const room = rooms.get(currentRoom);
    if (!room) return;
    const s = pendingStrokes.get(data.id);
    if (s) s.points.push(...data.points);
    broadcast('stroke:move', data);
  });

  // Stroke end
  socket.on('stroke:end', (data) => {
    const room = rooms.get(currentRoom);
    if (!room) return;
    const s = pendingStrokes.get(data.id);
    if (s) {
      room.strokes.push(s);
      pendingStrokes.delete(data.id);
    }
    broadcast('stroke:end', data);
  });

  // Undo
  socket.on('stroke:undo', ({ id }) => {
    const room = rooms.get(currentRoom);
    if (!room) return;
    room.strokes = room.strokes.filter(s => s.id !== id);
    broadcast('stroke:undo', { id });
  });

  // Clear canvas
  socket.on('canvas:clear', () => {
    const room = rooms.get(currentRoom);
    if (!room) return;
    room.strokes = [];
    io.to(currentRoom).emit('canvas:clear');
  });

  // Disconnect
  socket.on('disconnect', () => {
    leaveCurrentRoom();
  });
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => console.log(`RTF Draw running at http://localhost:${PORT}`));
