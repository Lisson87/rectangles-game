'use strict';

/**
 * Сервер игры «Прямоугольники».
 * Комнаты, авторитетные броски кубиков, два игрока + наблюдатели.
 *
 * Запуск:  node server.js
 * Порт:    PORT=8080 (по умолчанию 8080)
 */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');

const PORT = parseInt(process.env.PORT || '8080', 10);
const PUBLIC_DIR = path.join(__dirname, 'public');
const ROOT_DIR = __dirname;

/* ---------- правила поля ---------- */
const COLS = 24;
const ROWS = 16;
const FREE = 0;
const A = 1; // синий, правый нижний угол
const B = 2; // красный, левый верхний угол
const WIN_TARGET = 2;

function emptyGrid() {
  const g = [];
  for (let r = 0; r < ROWS; r++) g.push(new Array(COLS).fill(FREE));
  return g;
}

function startPoint(owner) {
  return owner === A ? { r: ROWS - 1, c: COLS - 1 } : { r: 0, c: 0 };
}

function canPlace(grid, r, c, w, h) {
  if (c + w > COLS || r < 0 || r + h > ROWS) return false;
  for (let i = 0; i < h; i++) {
    for (let j = 0; j < w; j++) {
      if (grid[r + i][c + j] !== FREE) return false;
    }
  }
  return true;
}

function hasFigures(grid, owner) {
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) if (grid[r][c] === owner) return true;
  }
  return false;
}

function touchesOwn(grid, owner, r, c, w, h) {
  for (let i = 0; i < h; i++) {
    for (let j = 0; j < w; j++) {
      const rr = r + i, cc = c + j;
      const nb = [[rr - 1, cc], [rr + 1, cc], [rr, cc - 1], [rr, cc + 1]];
      for (const [nr, nc] of nb) {
        if (nr < 0 || nr >= ROWS || nc < 0 || nc >= COLS) continue;
        if (grid[nr][nc] === owner) return true;
      }
    }
  }
  return false;
}

function coversStart(grid, owner, r, c, w, h) {
  const sp = startPoint(owner);
  return sp.r >= r && sp.r < r + h && sp.c >= c && sp.c < c + w;
}

function legalPlacement(grid, owner, r, c, w, h) {
  if (!canPlace(grid, r, c, w, h)) return false;
  if (!hasFigures(grid, owner)) return coversStart(grid, owner, r, c, w, h);
  return touchesOwn(grid, owner, r, c, w, h);
}

function anySpaceLeft(grid) {
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) if (grid[r][c] === FREE) return true;
  }
  return false;
}

function placementExists(grid, owner, w, h) {
  for (let r = 0; r + h <= ROWS; r++) {
    for (let c = 0; c + w <= COLS; c++) {
      if (legalPlacement(grid, owner, r, c, w, h)) return true;
    }
  }
  return false;
}

function isPermutationOfDice(w, h, d1, d2) {
  return (w === d1 && h === d2) || (w === d2 && h === d1);
}

function rollDie() {
  return 1 + Math.floor(Math.random() * 6);
}

/* ---------- комнаты ---------- */
const ROOM_DEFS = [
  { id: 'room1', name: 'Стол 1' },
  { id: 'room2', name: 'Стол 2' },
  { id: 'room3', name: 'Стол 3' }
];

const rooms = new Map();

function createRoom(def) {
  return {
    id: def.id,
    name: def.name,
    players: [],       // [{ id, name, slot }]
    spectators: [],    // [{ id, name }]
    grid: emptyGrid(),
    turn: A,
    phase: 'idle',     // idle | placing | over
    dice: [0, 0],
    cells: { 1: 0, 2: 0 },
    wins: { 1: 0, 2: 0 },
    roundNo: 1,
    over: false,
    matchOver: false,
    lastEvent: '',
    startedAt: Date.now()
  };
}

ROOM_DEFS.forEach((def) => rooms.set(def.id, createRoom(def)));

function slotName(room, slot) {
  const p = room.players.find((x) => x.slot === slot);
  return p ? p.name : '—';
}

function publicRoom(room) {
  return {
    id: room.id,
    name: room.name,
    players: room.players.map((p) => ({ name: p.name, slot: p.slot })),
    spectators: room.spectators.length,
    phase: room.phase,
    over: room.over,
    matchOver: room.matchOver,
    cells: room.cells,
    wins: room.wins,
    roundNo: room.roundNo
  };
}

function publicState(room) {
  return {
    type: 'state',
    roomId: room.id,
    roomName: room.name,
    grid: room.grid,
    turn: room.turn,
    phase: room.phase,
    dice: room.dice,
    cells: room.cells,
    wins: room.wins,
    roundNo: room.roundNo,
    over: room.over,
    matchOver: room.matchOver,
    lastEvent: room.lastEvent,
    names: { 1: slotName(room, A), 2: slotName(room, B) },
    players: room.players.map((p) => ({ name: p.name, slot: p.slot, id: p.id })),
    spectators: room.spectators.map((s) => s.name)
  };
}

/* ---------- клиенты ---------- */
const clients = new Map(); // ws -> { id, name, roomId, role, slot }

function send(ws, obj) {
  if (ws.readyState === 1) {
    try { ws.send(JSON.stringify(obj)); } catch (_) { /* игнорируем */ }
  }
}

function broadcastRooms() {
  const list = Array.from(rooms.values()).map(publicRoom);
  for (const [ws, meta] of clients) {
    if (!meta.roomId) send(ws, { type: 'rooms', rooms: list });
  }
}

function broadcastRoom(room) {
  for (const [ws, meta] of clients) {
    if (meta.roomId !== room.id) continue;
    send(ws, Object.assign(publicState(room), {
      you: { slot: meta.slot || 0, role: meta.role || 'spectator' }
    }));
  }
}

function roomMembers(room) {
  return Array.from(clients.entries()).filter(([, m]) => m.roomId === room.id);
}

/* ---------- игровые действия ---------- */
function resetRound(room) {
  room.grid = emptyGrid();
  room.turn = A;
  room.phase = 'idle';
  room.dice = [0, 0];
  room.cells = { 1: 0, 2: 0 };
  room.over = false;
  room.matchOver = false;
  room.lastEvent = '';
}

function endRound(room, byResign) {
  room.phase = 'over';
  room.over = true;
  const a = room.cells[1];
  const b = room.cells[2];
  if (a !== b) {
    const winner = a > b ? A : B;
    room.wins[winner] += 1;
  }
  room.matchOver = room.wins[1] >= WIN_TARGET || room.wins[2] >= WIN_TARGET;
  room.lastEvent = byResign ? 'Раунд завершён досрочно' : 'Поле заполнено';
}

function switchTurn(room) {
  room.turn = room.turn === A ? B : A;
}

function actionRoll(room, slot) {
  if (room.over || room.matchOver) return { error: 'Раунд уже закончен' };
  if (room.phase !== 'idle') return { error: 'Сейчас нельзя бросать' };
  if (room.turn !== slot) return { error: 'Сейчас не ваш ход' };

  const d1 = rollDie();
  const d2 = rollDie();
  room.dice = [d1, d2];
  room.phase = 'placing';

  const fits1 = placementExists(room.grid, room.turn, d1, d2);
  const fits2 = d1 !== d2 && placementExists(room.grid, room.turn, d2, d1);

  if (!fits1 && !fits2) {
    room.phase = 'idle';
    room.lastEvent = `${slotName(room, slot)}: выпало ${d1} и ${d2} — ставить некуда`;
    switchTurn(room);
    return { ok: true, passed: true };
  }

  room.lastEvent = `${slotName(room, slot)}: выпало ${d1} и ${d2}`;
  return { ok: true };
}

function actionPlace(room, slot, r, c, w, h) {
  if (room.over || room.matchOver) return { error: 'Раунд уже закончен' };
  if (room.phase !== 'placing') return { error: 'Сначала бросок' };
  if (room.turn !== slot) return { error: 'Сейчас не ваш ход' };
  if (!Number.isInteger(r) || !Number.isInteger(c) || !Number.isInteger(w) || !Number.isInteger(h)) {
    return { error: 'Некорректные координаты' };
  }
  if (!isPermutationOfDice(w, h, room.dice[0], room.dice[1])) {
    return { error: 'Размер не совпадает с броском' };
  }
  if (!legalPlacement(room.grid, room.turn, r, c, w, h)) {
    return { error: 'Сюда ставить нельзя' };
  }

  for (let i = 0; i < h; i++) {
    for (let j = 0; j < w; j++) room.grid[r + i][c + j] = room.turn;
  }
  room.cells[room.turn] += w * h;
  room.phase = 'idle';
  room.lastEvent = `${slotName(room, slot)} поставил ${w}×${h}`;
  switchTurn(room);

  if (!anySpaceLeft(room.grid)) endRound(room, false);
  return { ok: true };
}

function actionSkip(room, slot) {
  if (room.over || room.matchOver) return { error: 'Раунд уже закончен' };
  if (room.phase !== 'placing') return { error: 'Пропускать нечего' };
  if (room.turn !== slot) return { error: 'Сейчас не ваш ход' };
  room.phase = 'idle';
  room.lastEvent = `${slotName(room, slot)} пропустил ход`;
  switchTurn(room);
  return { ok: true };
}

function actionEndGame(room, slot) {
  if (room.over || room.matchOver) return { error: 'Раунд уже закончен' };
  const half = (COLS * ROWS) / 2;
  if (room.cells[1] <= half && room.cells[2] <= half) {
    return { error: 'Партия ещё не решена' };
  }
  endRound(room, true);
  return { ok: true };
}

function actionNextRound(room, slot) {
  if (!room.over) return { error: 'Раунд ещё идёт' };
  if (room.matchOver) {
    room.wins = { 1: 0, 2: 0 };
    room.roundNo = 1;
  } else {
    room.roundNo += 1;
  }
  resetRound(room);
  return { ok: true };
}

/* ---------- HTTP: отдаём статику для локального запуска ---------- */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon'
};

const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, rooms: rooms.size }));
    return;
  }

  let rel = decodeURIComponent((req.url || '/').split('?')[0]);
  if (rel === '/' || rel === '') rel = '/index.html';

  let base = PUBLIC_DIR;
  if (!fs.existsSync(PUBLIC_DIR)) base = ROOT_DIR;
  const file = path.join(base, path.normalize(rel).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(base)) {
    res.writeHead(403); res.end('Forbidden'); return;
  }

  fs.readFile(file, (err, data) => {
    if (err) {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
      res.end('Не найдено: ' + rel);
      return;
    }
    const ext = path.extname(file).toLowerCase();
    res.writeHead(200, { 'content-type': MIME[ext] || 'application/octet-stream' });
    res.end(data);
  });
});

/* ---------- WebSocket ---------- */
const wss = new WebSocketServer({ server, path: '/ws' });

wss.on('connection', (ws) => {
  const id = crypto.randomBytes(8).toString('hex');
  clients.set(ws, { id, name: 'Игрок', roomId: null, role: null, slot: 0 });

  send(ws, { type: 'hello', id, rooms: Array.from(rooms.values()).map(publicRoom) });

  ws.isAlive = true;
  ws.on('pong', () => { ws.isAlive = true; });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw.toString()); } catch (_) { return; }
    if (!msg || typeof msg.type !== 'string') return;

    const meta = clients.get(ws);
    if (!meta) return;

    if (msg.type === 'setName') {
      const name = String(msg.name || '').trim().slice(0, 20) || 'Игрок';
      meta.name = name;
      if (meta.roomId) {
        const room = rooms.get(meta.roomId);
        if (room) {
          const p = room.players.find((x) => x.id === meta.id);
          if (p) p.name = name;
          const s = room.spectators.find((x) => x.id === meta.id);
          if (s) s.name = name;
          broadcastRoom(room);
          broadcastRooms();
        }
      }
      return;
    }

    if (msg.type === 'join') {
      const room = rooms.get(String(msg.roomId || ''));
      if (!room) { send(ws, { type: 'error', message: 'Комната не найдена' }); return; }

      if (typeof msg.name === 'string' && msg.name.trim()) {
        meta.name = msg.name.trim().slice(0, 20);
      }

      /* уже в этой комнате: наблюдатель может занять освободившийся слот */
      if (meta.roomId === room.id) {
        if (meta.role === 'spectator' && room.players.length < 2) {
          room.spectators = room.spectators.filter((s) => s.id !== meta.id);
          const slot = room.players.some((p) => p.slot === A) ? B : A;
          meta.role = 'player';
          meta.slot = slot;
          room.players.push({ id: meta.id, name: meta.name, slot });
          send(ws, { type: 'joined', roomId: room.id, role: meta.role, slot: meta.slot });
          broadcastRoom(room);
          broadcastRooms();
          return;
        }
        send(ws, { type: 'error', message: 'Вы уже за этим столом' });
        return;
      }

      if (meta.roomId) { send(ws, { type: 'error', message: 'Сначала выйдите из текущего стола' }); return; }

      meta.roomId = room.id;
      if (room.players.length < 2) {
        const slot = room.players.some((p) => p.slot === A) ? B : A;
        meta.role = 'player';
        meta.slot = slot;
        room.players.push({ id: meta.id, name: meta.name, slot });
      } else {
        meta.role = 'spectator';
        meta.slot = 0;
        room.spectators.push({ id: meta.id, name: meta.name });
      }

      send(ws, { type: 'joined', roomId: room.id, role: meta.role, slot: meta.slot });
      broadcastRoom(room);
      broadcastRooms();
      return;
    }

    if (msg.type === 'leave') {
      leaveRoom(ws, meta);
      return;
    }

    const room = meta.roomId ? rooms.get(meta.roomId) : null;
    if (!room) return;

    if (meta.role !== 'player') {
      send(ws, { type: 'error', message: 'Наблюдатели не ходят' });
      return;
    }

    let result = null;
    if (msg.type === 'roll')   result = actionRoll(room, meta.slot);
    if (msg.type === 'place')  result = actionPlace(room, meta.slot, msg.r, msg.c, msg.w, msg.h);
    if (msg.type === 'skip')   result = actionSkip(room, meta.slot);
    if (msg.type === 'endGame')result = actionEndGame(room, meta.slot);
    if (msg.type === 'nextRound') result = actionNextRound(room, meta.slot);

    if (result && result.error) {
      send(ws, { type: 'error', message: result.error });
      return;
    }
    if (result) {
      broadcastRoom(room);
      broadcastRooms();
    }
  });

  ws.on('close', () => {
    const meta = clients.get(ws);
    if (meta) leaveRoom(ws, meta);
    clients.delete(ws);
    broadcastRooms();
  });
});

function leaveRoom(ws, meta) {
  if (!meta.roomId) return;
  const room = rooms.get(meta.roomId);
  if (!room) { meta.roomId = null; return; }

  const wasPlayer = room.players.some((p) => p.id === meta.id);
  room.players = room.players.filter((p) => p.id !== meta.id);
  room.spectators = room.spectators.filter((s) => s.id !== meta.id);

  /* Игрок вышел — раунд обнуляем, чтобы не оставлять второго в подвешенном состоянии */
  if (wasPlayer && (room.phase !== 'idle' || room.over || room.cells[1] + room.cells[2] > 0)) {
    resetRound(room);
    room.wins = { 1: 0, 2: 0 };
    room.roundNo = 1;
    room.lastEvent = 'Игрок вышел — стол свободен';
  }

  meta.roomId = null;
  meta.role = null;
  meta.slot = 0;
  broadcastRoom(room);
  broadcastRooms();
}

/* ---------- heartbeat ---------- */
const heartbeat = setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) { ws.terminate(); continue; }
    ws.isAlive = false;
    try { ws.ping(); } catch (_) { /* игнорируем */ }
  }
}, 30000);

wss.on('close', () => clearInterval(heartbeat));

server.listen(PORT, () => {
  console.log('Прямоугольники: сервер слушает порт ' + PORT);
  console.log('Комнаты: ' + ROOM_DEFS.map((r) => r.name).join(', '));
});
