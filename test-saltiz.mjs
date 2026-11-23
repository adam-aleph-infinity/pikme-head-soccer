// SALTIZ WEEKLY LEAGUES (server/saltiz.js): the Saltiz identity and the signed result of an arena match the server
// refereed. Run: node test-saltiz.mjs   (~15 s)
//   §1 pure: the play token (only a good one binds a member), the signed result (its exact shape, HS256, 10 minutes),
//      the presence book (held inputs count, an AFK gap does not, an idler has 0), match ids that never repeat
//   §2 a REAL server with HEADS_TOKEN_SECRET (the harness of test-league.mjs):
//      S1 two signed-in players matched in the arena → each gets ITS OWN signed result of the server's score, same match id
//      S2 a player without a token (or with a bad one) → nothing for them; the signed-in opponent still gets theirs
//      S3 the CPU (played on the phone) → no result
//      S4 a forfeit → no result
//      S5 a friend's room → no result
//      S6 nothing else changes: the arena's own arenaResult is sent exactly as before
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PROTOCOL } from './shared/net.js';
import { verifyPlayToken, signResult, presenceBook, presenceInput, presenceSeconds, nextMatchId, PLAY_AUD, RESULT_AUD, RESULT_V, RESULT_TTL } from './server/saltiz.js';

let pass = 0, fail = 0;
const ok = (name, cond, extra = '') => { if (cond) pass++; else { fail++; console.log(`  ✗ ${name}${extra ? '  — ' + extra : ''}`); } };
const SECRET = 'heads-secret-for-saltiz-tests-0123456789';
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const jwt = (claims, secret = SECRET, alg = 'HS256') => { const h = b64({ alg, typ: 'JWT' }), p = b64(claims); return `${h}.${p}.${crypto.createHmac('sha256', secret).update(`${h}.${p}`).digest('base64url')}`; };
const play = (sub, over = {}) => jwt({ sub, aud: PLAY_AUD, iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 3600, ...over });
// how Saltiz verifies a result (pikme-server routes-pikme/leagues/game-results.js): HS256 with the same secret
function verifyResult(tok) {
  const [h, p, s] = String(tok).split('.');
  const want = crypto.createHmac('sha256', SECRET).update(`${h}.${p}`).digest('base64url');
  return s === want ? JSON.parse(Buffer.from(p, 'base64url')) : null;
}

// ── §1 pure ──
const NOW = Date.UTC(2026, 10, 23, 12, 0, 0);
{
  const t = jwt({ sub: 'u1', aud: PLAY_AUD, exp: NOW / 1000 + 60 });
  ok('a good play token binds its Saltiz user', verifyPlayToken(t, SECRET, NOW) === 'u1');
  ok('…not with another secret', verifyPlayToken(t, 'x'.repeat(40), NOW) === null);
  ok('…not without a secret (off)', verifyPlayToken(t, '', NOW) === null);
  ok('…not expired', verifyPlayToken(jwt({ sub: 'u1', aud: PLAY_AUD, exp: NOW / 1000 - 1 }), SECRET, NOW) === null);
  ok('…not another audience (a result is not an identity)', verifyPlayToken(jwt({ sub: 'u1', aud: RESULT_AUD, exp: NOW / 1000 + 60 }), SECRET, NOW) === null);
  ok('…never an `id` claim (the Saltiz login token is { id })', verifyPlayToken(jwt({ id: 'u1', sub: 'u1', aud: PLAY_AUD, exp: NOW / 1000 + 60 }), SECRET, NOW) === null);
  ok("…never alg 'none' or an edited payload", verifyPlayToken(jwt({ sub: 'u1', aud: PLAY_AUD, exp: NOW / 1000 + 60 }, SECRET, 'none'), SECRET, NOW) === null
    && verifyPlayToken(t.split('.')[0] + '.' + b64({ sub: 'u2', aud: PLAY_AUD, exp: NOW / 1000 + 60 }) + '.' + t.split('.')[2], SECRET, NOW) === null);
  ok('…garbage is null, never a throw', [undefined, null, 7, '', 'a.b', 'a.b.c', 'x'.repeat(5000)].every((v) => verifyPlayToken(v, SECRET, NOW) === null));

  const r = signResult({ sub: 'u1', mid: 'b-1', result: 'win', gf: 3, ga: 1, dur: 61.2, me: 44.4 }, SECRET, NOW);
  const c = verifyResult(r);
  ok('a signed result: exactly the shape Saltiz verifies', !!c && JSON.stringify(c) === JSON.stringify({ v: RESULT_V, sub: 'u1', aud: RESULT_AUD, mid: 'b-1', iat: NOW / 1000, exp: NOW / 1000 + RESULT_TTL,
    result: 'win', gf: 3, ga: 1, dur: 61, me: 44, room: 'public', mode: 'arena' }), JSON.stringify(c));
  ok('…HS256, 10 minutes, version 1, audience heads-match', JSON.parse(Buffer.from(r.split('.')[0], 'base64url')).alg === 'HS256' && RESULT_TTL === 600 && RESULT_V === 1 && RESULT_AUD === 'heads-match');
  ok('…nothing to sign without a secret, a player, a match id or a result', [
    signResult({ sub: 'u1', mid: 'm', result: 'win' }, '', NOW), signResult({ mid: 'm', result: 'win' }, SECRET, NOW),
    signResult({ sub: 'u1', result: 'win' }, SECRET, NOW), signResult({ sub: 'u1', mid: 'm', result: 'abandoned' }, SECRET, NOW)].every((x) => x === null));

  const TICK = 1 / 60, AFK = 600, book = presenceBook(['a', 'b', 'c']);
  for (let tk = 0; tk <= 1200; tk++) presenceInput(book, 'a', tk, 1, AFK);               // a: a button held for 20 s
  for (let tk = 0; tk <= 300; tk++) presenceInput(book, 'b', tk, 4, AFK);                // b: 5 s, then away for good…
  presenceInput(book, 'b', 300 + 1200, 4, AFK);                                            // …one tap 20 s later: not credited
  for (let tk = 0; tk <= 1200; tk++) presenceInput(book, 'c', tk, 0, AFK);               // c: never touched anything
  ok('presence: a held button counts (20 s)', presenceSeconds(book, 'a', TICK) === 20, presenceSeconds(book, 'a', TICK));
  ok('…an AFK gap does not (5 s, not 25)', presenceSeconds(book, 'b', TICK) === 5, presenceSeconds(book, 'b', TICK));
  ok('…an idler has 0; a stranger has 0', presenceSeconds(book, 'c', TICK) === 0 && presenceSeconds(book, 'zz', TICK) === 0);
  const ids = new Set(Array.from({ length: 50 }, nextMatchId));
  ok('match ids never repeat (and carry a random boot id)', ids.size === 50 && [...ids].every((m) => /^[0-9a-f]{8}-\d+$/.test(m)));
}

// ── §2 a real server ──
const DATA = mkdtempSync(path.join(tmpdir(), 'saltiz-'));
let srv, PORT;
function boot() {
  srv = spawn(process.execPath, ['server.js'], {
    env: { ...process.env, PORT: '0', DATA_DIR: DATA, DEV_TOOLS: '1', ARENA_LIVE: '0', MATCH_SECONDS: '1', TEST_SCORE: '3:0', QUEUE_BOT_MS: '700', ARENA_VS_MS: '150', HEADS_TOKEN_SECRET: SECRET },
    stdio: ['ignore', 'pipe', 'inherit'],
  });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Test server did not start')), 10000);
    let out = '';
    srv.stdout.on('data', (ch) => { out += ch; const m = out.match(/local\s+http:\/\/localhost:(\d+)/); if (m) { PORT = Number(m[1]); clearTimeout(timer); resolve(); } });
    srv.once('exit', () => { clearTimeout(timer); reject(new Error('Test server exited')); });
  });
}
const die = (code) => { try { srv.kill(); } catch {} try { rmSync(DATA, { recursive: true, force: true }); } catch {} process.exit(code); };
process.on('uncaughtException', (e) => { console.log('  ✗ threw:', e.stack); die(1); });
let n = 0;
function client(saltiz) {
  const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
  const id = `test-device-${String(++n).padStart(4, '0')}-abcdef`;
  const c = { ws, all: [], autoLocal: true };
  ws.onmessage = (ev) => {
    const m = JSON.parse(ev.data);
    if (!m.type) return;
    c.all.push(m);
    if (m.type === 'start' && m.local && c.autoLocal) setTimeout(() => c.send({ type: 'arenaLocal', score: m.testScore || [1, 0] }), m.duration * 1000 * 0.6 + 150);
  };
  c.send = (o) => { if (ws.readyState === 1) ws.send(JSON.stringify(o)); };
  c.open = new Promise((r) => { ws.onopen = r; }).then(() => c.send({ type: 'hello', name: 'kid' + n, card: { rarity: 'mythic', number: 1 }, v: PROTOCOL, id, starter: 1, ...(saltiz ? { saltiz } : {}) }));
  c.wait = (type, ms = 9000) => until(() => c.all.some((m) => m.type === type), ms);
  c.got = (type) => [...c.all].reverse().find((m) => m.type === type);
  c.hold = () => { let t0 = 0; c.iv = setInterval(() => { c.send({ type: 'input', t0, f: [2, 2, 2, 2, 2, 2] }); t0 += 6; }, 100); };
  c.stop = () => clearInterval(c.iv);
  return c;
}
const until = async (fn, ms = 6000) => { const t0 = Date.now(); while (Date.now() - t0 < ms) { if (fn()) return true; await sleep(40); } return false; };

await boot();
try {
  // S1
  const a = client(play('user-a')), b = client(play('user-b'));
  await Promise.all([a.open, b.open]);
  a.send({ type: 'queue' }); await sleep(60); b.send({ type: 'queue' });
  ok('S1 two signed-in players are matched', await a.wait('found') && await b.wait('found'));
  await a.wait('start'); a.hold();
  ok('…the match is refereed and ends', await a.wait('arenaResult') && await b.wait('arenaResult'));
  a.stop();
  ok('…each gets a signed result', await a.wait('saltizResult', 2000) && await b.wait('saltizResult', 2000));
  const ra = verifyResult(a.got('saltizResult')?.receipt), rb = verifyResult(b.got('saltizResult')?.receipt);
  ok('…verifiable, for ITS OWN player', ra?.sub === 'user-a' && rb?.sub === 'user-b', JSON.stringify([ra?.sub, rb?.sub]));
  ok('…the same match id; public; arena; version 1; heads-match', ra?.mid && ra.mid === rb?.mid && ra.room === 'public' && ra.mode === 'arena' && ra.v === 1 && ra.aud === 'heads-match');
  const youA = a.got('found').you, sc = a.got('arenaResult').score;
  ok("…the server's own score from each side", ra.gf === sc[youA] && ra.ga === sc[1 - youA] && rb.gf === ra.ga && rb.ga === ra.gf, JSON.stringify([sc, youA, ra.gf, ra.ga]));
  ok('…win / loss as the server decided it', ra.result === a.got('arenaResult').result && rb.result === b.got('arenaResult').result, JSON.stringify([ra.result, rb.result]));
  ok('…the length of the match; presence counted for the one who played, 0 for the one who did not', ra.dur >= 1 && ra.me >= 1 && rb.me === 0, JSON.stringify([ra.dur, ra.me, rb.me]));
  ok('S6 the arena reply itself is unchanged (no receipt inside it)', !('receipt' in a.got('arenaResult')));
  a.ws.close(); b.ws.close();

  // S2
  const c = client(play('user-c')), d = client(null), e = client(play('user-e', { aud: 'heads-match' }));
  await Promise.all([c.open, d.open, e.open]);
  c.send({ type: 'queue' }); await sleep(60); d.send({ type: 'queue' });
  await c.wait('arenaResult'); await d.wait('arenaResult'); await sleep(300);
  ok('S2 a signed-in player still gets theirs', !!verifyResult(c.got('saltizResult')?.receipt));
  ok('…the one with no token gets nothing', !d.all.some((m) => m.type === 'saltizResult'));
  c.ws.close(); d.ws.close();
  const f = client(play('user-f'));
  await f.open;
  e.send({ type: 'queue' }); await sleep(60); f.send({ type: 'queue' });
  await e.wait('arenaResult'); await f.wait('arenaResult'); await sleep(300);
  ok('…a bad token (a result presented as an identity) binds nobody', !e.all.some((m) => m.type === 'saltizResult') && f.all.some((m) => m.type === 'saltizResult'));
  e.ws.close(); f.ws.close();

  // S3
  const g = client(play('user-g'));
  await g.open;
  g.send({ type: 'queue' });
  ok('S3 the CPU: matched after the wait, played on the phone, settled', await g.wait('arenaResult', 8000) && g.all.some((m) => m.type === 'start' && m.local));
  await sleep(300);
  ok('…and NO signed result (a phone-reported score is not proof)', !g.all.some((m) => m.type === 'saltizResult'));
  g.ws.close();

  // S4
  const h = client(play('user-h')), i = client(play('user-i'));
  await Promise.all([h.open, i.open]);
  h.send({ type: 'queue' }); await sleep(60); i.send({ type: 'queue' });
  await h.wait('start'); h.send({ type: 'leave' });
  ok('S4 a forfeit: the stayer is told', await i.wait('arenaResult'));
  await sleep(300);
  ok('…and nobody gets a signed result', !h.all.some((m) => m.type === 'saltizResult') && !i.all.some((m) => m.type === 'saltizResult'));
  h.ws.close(); i.ws.close();

  // S5
  const j = client(play('user-j')), k = client(play('user-k'));
  await Promise.all([j.open, k.open]);
  j.send({ type: 'create' });
  await j.wait('room');
  k.send({ type: 'join', code: j.got('room').code });
  await until(() => k.all.some((m) => m.type === 'room' && m.members?.length === 2));
  j.send({ type: 'ready', v: true }); k.send({ type: 'ready', v: true });
  ok("S5 a friend's room: the match runs", await j.wait('over', 12000));
  await sleep(400);
  ok('…and no signed result (a friendly match)', !j.all.some((m) => m.type === 'saltizResult') && !k.all.some((m) => m.type === 'saltizResult'));
  j.ws.close(); k.ws.close();
} finally {
  console.log(fail ? `\n✗ ${fail} failed, ${pass} passed` : `\n✓ all ${pass} Saltiz checks passed`);
  die(fail ? 1 : 0);
}
