'use strict';
const WebSocket = require('ws');

const URL = 'ws://127.0.0.1:8080/ws';

function mk(name) {
  const ws = new WebSocket(URL);
  const st = { name, state: null, joined: null, errors: [] };
  ws.on('message', (raw) => {
    const m = JSON.parse(raw.toString());
    if (m.type === 'joined') st.joined = m;
    if (m.type === 'state') st.state = m;
    if (m.type === 'error') st.errors.push(m.message);
  });
  st.ws = ws;
  st.ready = new Promise((res) => ws.on('open', res));
  return st;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function assert(cond, msg) {
  if (!cond) { console.error('ПРОВАЛ: ' + msg); process.exitCode = 1; }
  else console.log('ok — ' + msg);
}

(async () => {
  const p1 = mk('Аня');
  const p2 = mk('Боря');
  const p3 = mk('Наблюдатель');
  await Promise.all([p1.ready, p2.ready, p3.ready]);

  p1.ws.send(JSON.stringify({ type: 'setName', name: 'Аня' }));
  p1.ws.send(JSON.stringify({ type: 'join', roomId: 'room1' }));
  await sleep(200);

  p2.ws.send(JSON.stringify({ type: 'setName', name: 'Боря' }));
  p2.ws.send(JSON.stringify({ type: 'join', roomId: 'room1' }));
  await sleep(200);

  p3.ws.send(JSON.stringify({ type: 'setName', name: 'Наблюдатель' }));
  p3.ws.send(JSON.stringify({ type: 'join', roomId: 'room1' }));
  await sleep(300);

  assert(p1.joined && p1.joined.role === 'player' && p1.joined.slot === 1, 'первый вошёл игроком, слот 1');
  assert(p2.joined && p2.joined.role === 'player' && p2.joined.slot === 2, 'второй вошёл игроком, слот 2');
  assert(p3.joined && p3.joined.role === 'spectator', 'третий стал наблюдателем');

  assert(p1.state && p1.state.grid.length === 16, 'состояние поля получено (16 строк)');
  assert(p1.state.names[1] === 'Аня' && p1.state.names[2] === 'Боря', 'имена игроков на столе');

  // наблюдатель не может ходить
  p3.ws.send(JSON.stringify({ type: 'roll' }));
  await sleep(150);
  assert(p3.errors.includes('Наблюдатели не ходят'), 'наблюдателю запрещён ход');

  // не в свой ход
  p2.ws.send(JSON.stringify({ type: 'roll' }));
  await sleep(150);
  assert(p2.errors.includes('Сейчас не ваш ход'), 'чужой ход отклонён');

  // ход первого игрока
  p1.ws.send(JSON.stringify({ type: 'roll' }));
  await sleep(250);
  const afterRoll = p1.state;
  assert(afterRoll.dice[0] >= 1 && afterRoll.dice[1] <= 6, 'кубики брошены сервером: ' + afterRoll.dice.join(' и '));
  assert(afterRoll.phase === 'placing' || afterRoll.turn === 2,
    'после броска либо ставим, либо ход перешёл (выпало ' + afterRoll.dice.join(' и ') + ')');

  const d = afterRoll.dice;
  const w = d[0], h = d[1];
  // ставим в правый нижний угол — там стартовая точка синего
  const r = 16 - h, c = 24 - w;
  p1.ws.send(JSON.stringify({ type: 'place', r, c, w, h }));
  await sleep(300);

  const afterPlace = p1.state;
  const filled = afterPlace.grid.flat().filter((v) => v !== 0).length;
  assert(filled === w * h, 'фигура поставлена, клеток занято: ' + filled + ' из ' + (w * h));
  assert(afterPlace.turn === 2, 'ход перешёл ко второму игроку');
  assert(p2.state.grid.flat().filter((v) => v !== 0).length === w * h, 'второй клиент видит ту же доску');
  assert(p3.state.grid.flat().filter((v) => v !== 0).length === w * h, 'наблюдатель видит ту же доску');

  // неверный размер отклоняется
  p2.ws.send(JSON.stringify({ type: 'place', r: 0, c: 0, w: 1, h: 1 }));
  await sleep(200);
  assert(p2.errors.some((e) => e.includes('Сначала бросок') || e.includes('Размер')), 'подмена размера отклонена');

  // занять слот после выхода
  p2.ws.send(JSON.stringify({ type: 'leave' }));
  await sleep(300);
  assert(p1.state.players.length === 1, 'после выхода игрока остался один');
  assert(p1.state.cells[1] === 0 && p1.state.cells[2] === 0, 'раунд сброшен при выходе игрока');

  p3.ws.send(JSON.stringify({ type: 'join', roomId: 'room1' }));
  await sleep(300);
  assert(p1.state.players.length === 2, 'наблюдатель занял освободившийся слот');

  console.log(process.exitCode ? '\nЕСТЬ ОШИБКИ' : '\nВсе проверки пройдены');
  p1.ws.close(); p2.ws.close(); p3.ws.close();
  setTimeout(() => process.exit(process.exitCode || 0), 300);
})().catch((e) => { console.error(e); process.exit(1); });
