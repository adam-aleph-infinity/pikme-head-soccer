// SALTIZ WEEKLY LEAGUES — who is playing, and the signed result of an arena match THIS server refereed.
//
// Saltiz pays a separate weekly-league score for a completed, verified game (pikme-server routes-pikme/leagues). A score
// the phone reports is never proof, so only an arena match between TWO PLAYERS — the one kind of match this server runs on
// its own simulation (server.js stepRoom) — gets a result. A match against the CPU is played on the phone (league.js
// found → `local`), a friend room (code / link) is a friendly match, and a forfeit is not a completed match: none of them
// is signed. Nothing here touches trophies, the road, the teams' week or any stat — it only reads the end of a match.
//
//   identity  the Saltiz app injects window.PIKME_HEADS_TOKEN (pikme-server GET /handle-leagues/heads-token):
//             HS256 JWT { sub: <Saltiz user id>, aud: 'heads-play', exp: 12 h } signed with HEADS_TOKEN_SECRET. The page
//             sends it in its hello; verifyPlayToken binds the member to that account. No token / a bad one → plays as
//             today, and gets no result.
//   result    signResult → HS256 JWT { v: 1, sub, aud: 'heads-match', mid, iat, exp: +10 min, result, gf, ga, dur, me,
//             room: 'public', mode: 'arena' } with the same secret. Sent to that member alone ({ type: 'saltizResult' });
//             the page hands it to the app, the app to pikme-server, which verifies it and applies the league's rules.
//   me        seconds this player was really at the controls: time between two ACTIVE inputs (a held button) counts
//             when the gap is within the AFK window — the rule pikme-football-mock's receipt uses (server-receipt.js).
//
// Pure: node crypto only, the clock passed in (test-saltiz.mjs).
import crypto from 'node:crypto';

export const PLAY_AUD = 'heads-play';
export const RESULT_AUD = 'heads-match';
export const RESULT_V = 1;
export const RESULT_TTL = 600;          // s: enough for the page → app → Saltiz relay, and its retries
export const AFK_SEC = 10;              // a longer gap between two inputs is not credited at all
const RESULTS = ['win', 'loss', 'draw'];

const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
const fromB64 = (s) => JSON.parse(Buffer.from(String(s), 'base64url').toString('utf8'));
const mac = (data, secret) => crypto.createHmac('sha256', secret).update(data).digest();

// A match id that never repeats: a random boot id (a restart is a new boot) + a counter.
const BOOT = crypto.randomBytes(4).toString('hex');
let seq = 0;
export const nextMatchId = () => `${BOOT}-${++seq}`;

// → the Saltiz user id, or null (no secret, not a token, a bad signature, another audience, expired, an `id` claim)
export function verifyPlayToken(token, secret, nowMs) {
  if (!secret || typeof token !== 'string' || !token || token.length > 2048) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  try {
    if (fromB64(parts[0]).alg !== 'HS256') return null;
    const got = Buffer.from(parts[2], 'base64url'), want = mac(`${parts[0]}.${parts[1]}`, secret);
    if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
    const c = fromB64(parts[1]);
    if (!c || c.aud !== PLAY_AUD || c.id !== undefined || typeof c.sub !== 'string' || !c.sub || c.sub.length > 64) return null;
    if (!Number.isFinite(c.exp) || c.exp * 1000 <= nowMs) return null;
    return c.sub;
  } catch { return null; }
}

// → the signed result, or null when there is nothing to sign
export function signResult(c, secret, nowMs) {
  if (!secret || !c || typeof c.sub !== 'string' || !c.sub || typeof c.mid !== 'string' || !c.mid || !RESULTS.includes(c.result)) return null;
  const whole = (v, max) => Math.min(max, Math.max(0, Math.round(Number(v) || 0)));
  const iat = Math.floor(nowMs / 1000);
  const body = {
    v: RESULT_V, sub: c.sub, aud: RESULT_AUD, mid: c.mid, iat, exp: iat + RESULT_TTL,
    result: c.result, gf: whole(c.gf, 99), ga: whole(c.ga, 99), dur: whole(c.dur, 3600), me: whole(c.me, 3600),
    room: 'public', mode: 'arena',
  };
  const head = b64({ alg: 'HS256', typ: 'JWT' }), payload = b64(body);
  return `${head}.${payload}.${mac(`${head}.${payload}`, secret).toString('base64url')}`;
}

// THE PRESENCE BOOK of one match: per member, the tick of the last active input and the ticks credited so far.
export function presenceBook(ids) {
  const book = new Map();
  for (const id of ids || []) book.set(id, { last: null, ticks: 0 });
  return book;
}
// one member's input on one tick (`packed` = the byte of held buttons; 0 = nothing held)
export function presenceInput(book, id, tick, packed, afkTicks) {
  const h = book && book.get(id);
  if (!h || !packed) return;
  if (h.last !== null && tick - h.last <= afkTicks) h.ticks += tick - h.last;
  h.last = tick;
}
export function presenceSeconds(book, id, tickSec) {
  const h = book && book.get(id);
  return h ? Math.round(h.ticks * tickSec) : 0;
}
