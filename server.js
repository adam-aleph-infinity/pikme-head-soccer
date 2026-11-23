// Static game files and the authoritative 1v1 WebSocket host.

import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';

import { WebSocketServer } from 'ws';
import * as C from './shared/constants.js';
import { createMatch, step, serialize } from './shared/sim.js';
import { createBot, botInput } from './shared/bot.js';
import { createRegistry, createRoom, joinRoom, leave, setReady, bothReady, roomOf, seat, sweep } from './shared/rooms.js';
import { openStore } from './server/store.js';
import { createLeague } from './server/league.js';
import { createPlayStats } from './server/play-stats.js';
import { createFeedback } from './server/feedback.js';
import { createInputQueue, ingest, takeNext, unpackInput, packInput, encodeSnapshot, PROTOCOL } from './shared/net.js';
import { presenceInput, AFK_SEC } from './server/saltiz.js';
// HEADS_TOKEN_SECRET — Saltiz weekly leagues (server/saltiz.js): unset = off (no Saltiz identity, no signed results).
const SALTIZ_SECRET = process.env.HEADS_TOKEN_SECRET || '';
const SALTIZ_AFK_TICKS = Math.round(AFK_SEC / C.TICK);

const ROOT = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT ?? 3020);
// HS_RULES=1 — run the Head Soccer ruleset (C.HS, shared/constants.js), so a LAN dev server
// can host online matches under it. Pair with ?hs=1 on the clients: both sides must agree.
if (process.env.HS_RULES === '1') C.setHS(true);
// MATCH_SECONDS=8 — short matches, for the two-tab online harness (_online-flow.mjs) that
// plays a room through to its result. Production never sets it.
if (process.env.MATCH_SECONDS) C.tune({ MATCH_DURATION: Number(process.env.MATCH_SECONDS) });
// TEST_SCORE=0:2 — every room match kicks off at that score, so the harness gets a decided
// result without having to score through the physics. Production never sets it.
const TEST_SCORE = process.env.TEST_SCORE ? process.env.TEST_SCORE.split(':').map(Number) : null;
// THE LEAGUE'S FILE (server/store.js): on Render the service's disk (render.yaml DATA_DIR=/var/data),
// here ./data. DATA_DIR=:memory: keeps nothing (the tests).
const DATA_DIR = process.env.DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), 'data');
// DEV_TOOLS=1 — the team screen's dev buttons work (seed teams, end the week now…): `npm start` on
// this Mac only. Production never sets it.
const DEV_TOOLS = process.env.DEV_TOOLS === '1';
// ARENA_LIVE=1 — trophies count. OFF until the arenas are finished (Idan: "players must not get
// free trophies"): the arena is practice — matches, but no trophies, no road, no team week.
const ARENA_LIVE = process.env.ARENA_LIVE === '1';
// QUEUE_BOT_MS / ARENA_VS_MS — how long the arena waits for a human, and the VS card (the harnesses
// shorten both).
const QUEUE_BOT_MS = process.env.QUEUE_BOT_MS ? Number(process.env.QUEUE_BOT_MS) : undefined;
const ARENA_VS_MS = process.env.ARENA_VS_MS ? Number(process.env.ARENA_VS_MS) : undefined;

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.webp': 'image/webp', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg', '.ico': 'image/x-icon',
};

// Only these two trees are served. Anything else 404s rather than walking the repo.
const ALLOWED = ['public', 'shared'];

const server = http.createServer((req, res) => {
  // Parse by hand: `new URL('//', base)` reads as protocol-relative and throws, and a
  // request line of `//` is exactly what a stray trailing slash in a curl sends.
  let rel = (req.url || '/').split('?')[0].split('#')[0];
  try { rel = decodeURIComponent(rel); } catch { /* keep the raw path */ }
  rel = '/' + rel.split('/').filter(Boolean).join('/');
  // Render supplies this non-secret SHA. A healthy old build must not pass a new deploy.
  // How many have the game open right now, any mode — every page holds the socket from boot.
  // PLAY STATS (server/play-stats.js): POST /play counts, GET /stats/history reads the totals
  if (playStats.handle(req, res, rel, new URLSearchParams((req.url || '').split('?')[1] || ''))) return;
  // PLAYERS' REPORTS (server/feedback.js): passed on to the Google Form, nothing kept here
  if (feedback.handle(req, res, rel)) return;
  if (rel === '/stats') {
    const rooms = [...reg.rooms.values()];
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ online: wss.clients.size, rooms: rooms.length, matches: rooms.filter((r) => r.phase === 'match').length }));
    return;
  }
  if (rel === '/version') {
    res.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify({ commit: process.env.RENDER_GIT_COMMIT || 'local' }));
    return;
  }
  if (rel === '/') rel = '/index.html';

  // /shared/* maps to the repo's shared folder; everything else lives under /public.
  const first = rel.split('/')[1];
  const abs = ALLOWED.includes(first)
    ? path.join(ROOT, rel)
    : path.join(ROOT, 'public', rel);

  const safe = path.normalize(abs);
  if (!ALLOWED.some((d) => safe.startsWith(path.join(ROOT, d)))) {
    res.writeHead(403).end('forbidden');
    return;
  }

  // no-cache still asks every time, but an ETag lets the answer be "unchanged" (304, no body),
  // so opening the game again on a phone does not download every file again
  fs.stat(safe, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404, { 'content-type': 'text/plain' }).end('404'); return; }
    const etag = `W/"${st.size.toString(36)}-${Math.floor(st.mtimeMs).toString(36)}"`;
    const head = { 'content-type': TYPES[path.extname(safe)] || 'application/octet-stream', 'cache-control': 'no-cache', etag };
    if (req.headers['if-none-match'] === etag) { res.writeHead(304, head).end(); return; }
    fs.readFile(safe, (err2, buf) => {
      if (err2) { res.writeHead(404, { 'content-type': 'text/plain' }).end('404'); return; }
      res.writeHead(200, head);
      res.end(buf);
    });
  });
});

server.listen(PORT, '0.0.0.0', () => {
  const listeningPort = server.address().port;
  const nets = Object.values(os.networkInterfaces()).flat()
    .filter((n) => n && n.family === 'IPv4' && !n.internal)
    .map((n) => n.address);
  console.log(`⚽ head-soccer mock`);
  console.log(`   local   http://localhost:${listeningPort}`);
  for (const ip of nets) console.log(`   phone   http://${ip}:${listeningPort}`);
});

// ═══════════════════════════════════════════════════════════════════════════
// ONLINE 1v1
//
// One global loop drives every room at the sim's own 60Hz and broadcasts every other tick
// (30Hz). Per-room setIntervals were the obvious alternative and the wrong one: Node timers
// are coarse, and N of them drift against each other, so two rooms on one box would run at
// visibly different speeds.
// ═══════════════════════════════════════════════════════════════════════════

const reg = createRegistry();
const wss = new WebSocketServer({ server, path: '/ws' });
let nextId = 1;

const send = (ws, msg) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); };
// THE ARENA AND THE TEAMS' WEEK (server/league.js): trophies, matchmaking, the week's result.
const store = openStore(DATA_DIR === ':memory:' ? ':memory:' : path.join(DATA_DIR, 'league.sqlite'));
// PLAY STATS: daily totals, no ids (docs/PLAY-STATS.md) — a table in the same file as the league
const playStats = createPlayStats(store.db);
// BUG REPORTS AND SUGGESTIONS: on only when the FEEDBACK_* env vars name a Google Form
const feedback = createFeedback();
const roomStat = (what, code) => { try { playStats.room(what, code); } catch { /* the stats never stop the game */ } };
const league = createLeague({ store, reg, send, startMatch: (room, opts) => startMatch(room, opts), createBot, createRoom, seat, leave,
  dev: DEV_TOOLS, live: ARENA_LIVE, botAfter: QUEUE_BOT_MS, vsMs: ARENA_VS_MS, testScore: TEST_SCORE, saltizSecret: SALTIZ_SECRET });
setInterval(() => league.tick(), 250);
const DEFAULT_CARD = { rarity: 'legendary', number: 3 };

function sanitizeCard(card) {
  const rarity = ['common', 'rare', 'epic', 'legendary', 'mythic'].includes(card?.rarity) ? card.rarity : DEFAULT_CARD.rarity;
  // 45 cards a rarity, four Mythics (shared/mythics.js)
  const number = Math.max(1, Math.min(rarity === 'mythic' ? 4 : 45, Number(card?.number) || DEFAULT_CARD.number));
  return { rarity, number };
}

function roomView(room) {
  return {
    type: 'room',
    code: room.code,
    hostId: room.hostId,
    phase: room.phase,
    members: room.members.map((m) => ({ id: m.id, name: m.name, card: m.card, ready: room.ready.has(m.id) })),
  };
}
const broadcast = (room, msg) => { for (const m of room.members) send(m.ws, msg); };

// opts (the arena, server/league.js): the two cards and names it matched, a CPU in a seat with no
// player, and anything more the clients need to know (`extra`: the arena and its stadium).
function startMatch(room, opts = {}) {
  const [a, b] = room.members;
  const cards = opts.cards || [a.card, b.card], names = opts.names || [a.name, b.name];
  room.phase = 'match';
  room.match = createMatch(cards[0], cards[1], {});
  if (TEST_SCORE) room.match.score = TEST_SCORE.slice(0, 2);
  room.tick = 0;
  room.acc = 0;
  room.lastInput = [0, 0];
  for (const m of room.members) m.queue = createInputQueue();
  room.bots = opts.bots || [null, null];
  broadcast(room, {
    type: 'start',
    chars: cards,
    names,
    duration: C.MATCH_DURATION,
    ...(opts.extra || {}),
  });
}

// A disconnect mid-match must not strand the player who stayed. The empty seat becomes a
// bot at the difficulty the abandoned player was already facing, and the match finishes.
function seatBot(room, index) {
  if (!room.bots) return;
  room.bots[index] = createBot(3);
  broadcast(room, { type: 'opponentLeft', index });
}

function stepRoom(room, dt) {
  const m = room.match;
  if (!m) return;
  room.acc += dt;
  let guard = 0;
  while (room.acc >= C.TICK && guard++ < 6) {
    room.acc -= C.TICK;
    const inputs = [{}, {}];
    for (let i = 0; i < 2; i++) {
      const member = room.members.find((mm) => mm.index === i);
      if (room.bots[i] || !member) {
        if (!room.bots[i]) seatBot(room, i);
        inputs[i] = botInput(room.bots[i], m, i, C.TICK);
        // what the CPU pressed travels in the snapshots like a player's (the client predicts the
        // opponent by holding its last input: without this it held "nothing", and the CPU jumped
        // ~2 ticks of walking 30 times a second — the arena's "low fps" opponent, 2026-10-09)
        room.lastInput[i] = packInput(inputs[i]);
      } else {
        const packed = takeNext(member.queue);
        room.lastInput[i] = packed;
        inputs[i] = unpackInput(packed);
        // Saltiz leagues: a held button on this tick is presence (only in an arena match between two players)
        if (room.saltiz) presenceInput(room.saltiz.book, member.id, room.tick, packed, SALTIZ_AFK_TICKS);
      }
    }
    step(m, inputs);
    room.tick++;

    if (m.phase === 'over') {
      broadcast(room, { type: 'over', score: [m.score[0], m.score[1]] });
      // an arena match: the league pays it and closes the room (no rematch lobby)
      if (room.arena) { league.over(room, [m.score[0], m.score[1]]); return; }
      room.phase = 'lobby';
      room.match = null;
      room.ready.clear();
      broadcast(room, roomView(room));
      return;
    }
    // 30Hz on the wire: the client sims at 60 and rolls forward between snapshots.
    if (room.tick % 2 === 0) {
      for (const member of room.members) {
        send(member.ws, encodeSnapshot(m, room.tick, room.lastInput[1 - member.index], member.queue.played));
      }
    }
  }
}

let last = Date.now();
setInterval(() => {
  const now = Date.now();
  const dt = Math.min(0.25, (now - last) / 1000);
  last = now;
  for (const room of [...reg.rooms.values()]) if (room.phase === 'match') stepRoom(room, dt);
}, 8);
// a friend's room whose last player dropped waits ROOM_GRACE_MS for them (shared/rooms.js), then goes
// TEST_ROOM_GRACE_MS=2000 — the harnesses' short grace, so a swept room is seconds away. Production never sets it.
const ROOM_GRACE = Number(process.env.TEST_ROOM_GRACE_MS) || undefined;
setInterval(() => sweep(reg, Date.now(), ROOM_GRACE), 5000);

// The live player count, pushed to every open page. Coalesced: a burst of connects (a deploy
// bringing everyone back at once) is one broadcast, not N².
let onlineTimer = null;
function announceOnline() {
  if (onlineTimer) return;
  onlineTimer = setTimeout(() => {
    onlineTimer = null;
    const msg = JSON.stringify({ type: 'online', n: wss.clients.size });
    try { playStats.online(wss.clients.size); } catch { /* the stats never stop the game */ }
    for (const c of wss.clients) if (c.readyState === 1) c.send(msg);
  }, 250);
}

wss.on('connection', (ws) => {
  announceOnline();
  // `v` is the client's PROTOCOL, from its hello. 0 until one says otherwise: a page cached
  // before the field existed never sends it, and must not be seated in a room.
  const member = { id: 'p' + (nextId++), ws, name: 'שחקן', card: DEFAULT_CARD, index: 0, queue: createInputQueue(), v: 0 };
  send(ws, { type: 'welcome', id: member.id });

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    const room = roomOf(reg, member.id);

    switch (msg.type) {
      case 'hello':
        member.name = String(msg.name || 'שחקן').slice(0, 24);
        member.card = sanitizeCard(msg.card);
        member.v = Number.isInteger(msg.v) ? msg.v : 0;
        if (room && !room.arena) broadcast(room, roomView(room));
        league.hello(member, msg);
        break;
      // THE ARENA (server/league.js)
      case 'queue':
        if (member.v !== PROTOCOL) { send(ws, { type: 'error', code: 'stale' }); break; }
        if (msg.card) member.card = sanitizeCard(msg.card);
        league.enqueue(member);
        break;
      case 'unqueue': league.unqueue(member); break;
      case 'profile': league.profile(member); break;
      case 'road': league.road(member, msg); break;
      case 'switchTeam': league.switchTeam(member, msg); break;
      case 'ack': league.ack(member, msg); break;
      case 'arenaLocal': league.localOver(member, msg); break;
      case 'dev': league.dev(member, msg); break;

      case 'create': {
        // A stale build is turned away at the door, before it holds a room or a seat. The
        // check lives on create/join rather than hello so an old page that never says hello
        // is caught too.
        if (member.v !== PROTOCOL) { roomStat('fail', 'stale'); send(ws, { type: 'error', code: 'stale' }); break; }
        const r = createRoom(reg, member);
        if (r.error) { roomStat('fail', r.error); send(ws, { type: 'error', code: r.error }); break; }
        roomStat('create');
        member.index = 0;
        send(ws, roomView(r.room));
        break;
      }

      case 'join': {
        if (member.v !== PROTOCOL) { roomStat('fail', 'stale'); send(ws, { type: 'error', code: 'stale' }); break; }
        const r = joinRoom(reg, member, msg.code);
        // not-found is counted by why (shared/rooms.js): a code that never was, a room closed or expired, a repeat
        if (r.error) { roomStat('fail', r.why ? `${r.error}:${r.why}` : r.error); send(ws, { type: 'error', code: r.error, why: r.why }); break; }
        roomStat('join');
        // Seat by position: members[0] defends the left goal, members[1] the right.
        r.room.members.forEach((mm, i) => { mm.index = i; });
        broadcast(r.room, roomView(r.room));
        break;
      }

      case 'card':
        member.card = sanitizeCard(msg.card);
        if (room && room.phase === 'lobby' && !room.arena) broadcast(room, roomView(room));
        break;

      case 'ready': {
        if (!room || room.phase !== 'lobby' || room.arena) break;
        setReady(reg, member.id, !!msg.v);
        broadcast(room, roomView(room));
        if (bothReady(room)) { roomStat('match'); startMatch(room); }
        break;
      }

      case 'input':
        if (room && room.phase === 'match') ingest(member.queue, msg.t0 | 0, msg.f);
        break;

      case 'leave': {
        league.unqueue(member);
        if (!room) break;
        if (room.arena) { league.left(room, member); break; }
        const wasMatch = room.phase === 'match';
        const idx = member.index;
        leave(reg, member.id);
        if (room.members.length) {
          if (wasMatch) seatBot(room, idx);
          broadcast(room, roomView(room));
        }
        break;
      }

      case 'ping':
        send(ws, { type: 'pong', t: msg.t });
        break;
    }
  });

  ws.on('close', () => {
    announceOnline();
    league.gone(member);
    const room = roomOf(reg, member.id);
    if (!room) return;
    if (room.arena) { league.left(room, member); return; }
    const wasMatch = room.phase === 'match';
    const idx = member.index;
    leave(reg, member.id, { keepEmpty: true });          // a dropped phone: its lobby waits for it
    if (room.members.length) {
      if (wasMatch) seatBot(room, idx);
      broadcast(room, roomView(room));
    }
  });
});

console.log(`   ws      /ws  (online 1v1, ${C.MATCH_DURATION}s matches)`);
