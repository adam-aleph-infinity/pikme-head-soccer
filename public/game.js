// Client: the match — input, fixed-step loop, renderer, live tuner — and the menus' wiring (menus.js).
// Everything that decides the game lives in /shared; this file only draws it and reads keys.

import * as C from '../shared/constants.js';
import { createMatch, step, headY, headR, NO_FX } from '../shared/sim.js';
import { createBot, botInput, DIFFICULTIES } from '../shared/bot.js';
import { shotFor, statMult } from '../shared/hs-powers.js';
import { kickPose } from '../shared/kick.js';
import { goalBox, goalAt, depthPoint, INSIDE_Z, PLAY_Z, NEAR_DROP, FAR_RISE } from '../shared/goalbox.js';
import { createEditor, applyLayout, applyOpacity, loadOpacity } from './padlayout.js';
import { walkPick, resolveWalk } from './walkpad.js';
import { headCrop } from './head-crop.js';
import { characterFor, kitFor, charUrl, expressionFor, CHAR_BOX, EXPRESSIONS as CHAR_EXPRESSIONS } from './characters.js';
import { MYTHIC, STARTER_KEY, loadStarter, switchStarter, ownsMythic, needsStarter } from '../shared/mythics.js';
import { createStarterPick } from './starter.js';
import * as TEAM from '../shared/teams.js';
import { createTeams, badgeSVG } from './team.js';
import * as ARENA from '../shared/arena.js';
import { createArena } from './arena.js';
import { clockText, gaugeView } from './hud.js';
import { createNet } from './net.js';
import { playEvent, SFX, audioState, unlockAudio, audioLevel, loadVoice, playVoice, stopVoice, voiceLeft, setAudioEnabled, audioEnabled, setSfxEnabled, setMusicEnabled, musicEnabled, startBed, stopBed, startMenuMusic, stopMenuMusic } from './audio.js';
import { STAGES, randomStage, stageById } from './stages.js';
import { HS_STAGES } from './hs-stadium.js';
import { DIRECTIONS } from './art-directions.js';
import { CHAMPIONS, TIERS, stageConfig, championForStage } from '../shared/champions.js';
import * as ARC from '../shared/arcade.js';
import * as UPG from '../shared/upgrades.js';
import { createVfx } from './champ-vfx.js';
import { createBodyArt, RUN_FRAMES, BOOT_H } from './body-art.js';
import { createMenus } from './menus.js';
import * as MN from '../shared/menu.js';
import * as TOUR from '../shared/tournament.js';
import { createTutorial } from './tutorial.js';
import { createLoader } from './loader.js';
import * as TUTR from '../shared/tutorial.js';
import { createAnalyticsClient } from './analytics.js';
import { createPlayStats, withPlayStats } from './play-stats.js';

// What a Head Soccer power shot looks like: the aura, the cut-in, the comet, the ailments. It
// only watches the match (see champ-vfx.js).
// (drawBody paints a body over the cut-in's dark — its dash afterimages with it, or they would
// be dark copies left behind a player dashing through the cut-in.)
const VFXR = createVfx({ drawBall: (g, b) => drawBall(g, b), drawBody: (g, p) => {
  for (let k = GHOSTS[p.index].length - 1; k >= 0; k--) { const q = GHOSTS[p.index][k]; g.save(); g.globalAlpha = q.alpha; drawBody(g, q, true); g.restore(); }
  drawBody(g, p, true);
}, me: () => (ONLINE && NET ? (NET.you ?? 0) : 0), headPose: (p) => headPose(p), headArt: (p) => headArt(p) });

// The eleven backdrops a match can roll: the seven Street Fighter II homages plus the four
// original directions. DIRECTIONS uses the identical { id, name, grass, wall, draw(g, s) }
// contract STAGES does, which is why this is a concat and not an adapter.
const POOL = [...HS_STAGES, ...DIRECTIONS, ...STAGES];
// A match only ever rolls one of the four ORIGINAL directions. Putting all eleven in the
// hat meant 7-in-11 matches served a Street Fighter homage and the new art looked like it
// had vanished — which is exactly how it was reported. The seven are superseded, not
// deleted: every one is still reachable by ?stage=<id>.
// HS's stadiums are the rotation (Idan: "like HS"); the older stages stay reachable by ?stage=.
const pickStage = () => HS_STAGES[Math.floor(Math.random() * HS_STAGES.length)];
const findStage = (id) => POOL.find((x) => x.id === id) || null;

const CARD_ART = 'https://pxsjmychuxwufcvqixgu.supabase.co/storage/v1/object/public/cards';
const RARITIES = ['legendary', 'epic', 'rare', 'common'];
const CARDS_PER_RARITY = 45;

const $ = (s) => document.querySelector(s);
// A card's picture is the app's; a Mythic is not the app's card, so its picture is its portrait.
const cardUrl = (r, n) => (r === MYTHIC ? charUrl(characterFor(r, n) || { dir: `mythic-${n}` }) : `${CARD_ART}/${r}/${n}.webp`);

let ANCHORS = { cardW: 400, cardH: 545, heads: {} };
const DEFAULT_ANCHOR = { cx: 0.5, cy: 0.3, d: 0.41 };
const anchorFor = (r, n) => ANCHORS.heads[`${r}_${n}`] || DEFAULT_ANCHOR;

// ---------------------------------------------------------------------------
// Head art. A card is a full 400x545 illustration, so the "big head" is a circular
// window onto it — positioned from a face box detected offline (Vision.framework) and
// baked into head-anchors.json. Painted as a CSS background on a DOM node, never blitted
// into the canvas: canvas-drawn card art comes back blank inside WKWebView.
function paintHead(el, r, n, sizePx, opts) {
  // The maths lives in head-crop.js so test-heads.mjs can run it over all 180 anchors. It
  // CLAMPS the window to the card, which the old inline version did not: twenty of the
  // anchors were measured asking for a window bigger than the card or too near an edge, and
  // an unclamped crop shows the card's edge and blank space beyond it — which is why some
  // faces sat off centre on a phone.
  // A card with a real-face character (characters.js) shows that character instead of its photo.
  const ch = characterFor(r, n);
  if (!ch && el.classList.contains('char-face')) el.style.transform = '';
  el.classList.toggle('char-face', !!ch);
  if (ch) { paintCharPortrait(el, ch, sizePx, opts); return; }
  const c = headCrop(anchorFor(r, n), ANCHORS.cardW, ANCHORS.cardH, sizePx, opts);
  el.style.backgroundImage = `url("${cardUrl(r, n)}")`;
  el.style.backgroundSize = `${c.width}px ${c.height}px`;
  el.style.backgroundPosition = `${c.x}px ${c.y}px`;
}

// THE REAL-FACE CHARACTERS. Every expression of a character is fetched the first time it shows
// anywhere, so the first goal or stun does not blink while its face loads.
const CHAR_WARM = new Set();
// …and kept, by url: drawHeadNet stamps the face's own pixels to lay the net over the hair too.
const CHAR_IMG = new Map();
function warmCharacter(ch) {
  if (CHAR_WARM.has(ch.dir)) return;
  CHAR_WARM.add(ch.dir);
  for (const e of CHAR_EXPRESSIONS) { const im = new Image(); im.onload = () => measureCharRadius(ch, im); im.src = charUrl(ch, e); CHAR_IMG.set(im.src, im); }
}
// HOW FAR THE DRAWING REACHES from the centre of its head box (frame units), read off its own
// pixels as each face loads: a round frame (the scoreboard) sizes the head by it, since the
// box's corners are empty on a round head and full on a top hat. The furthest 0.1% of the
// drawn pixels are let go: a stray sparkle or speed line, not the head.
const CHAR_RAD = new Map();
function measureCharRadius(ch, im) {
  try {
    const W = im.naturalWidth, H = im.naturalHeight;
    if (!W || !H) return;
    const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
    const g = cv.getContext('2d', { willReadFrequently: true });
    g.drawImage(im, 0, 0);
    const a = g.getImageData(0, 0, W, H).data;
    const [fx0, fy0, fx1, fy1] = ch.fit || [0, 0, CHAR_BOX.w, CHAR_BOX.h];
    const cx = (fx0 + fx1) / 2, cy = (fy0 + fy1) / 2, sx = CHAR_BOX.w / W, sy = CHAR_BOX.h / H, d = [];
    for (let y = 0; y < H; y += 2) for (let x = 0; x < W; x += 2) if (a[(y * W + x) * 4 + 3] > 128) d.push(Math.hypot(x * sx - cx, y * sy - cy));
    if (!d.length) return;
    d.sort((p, q) => p - q);
    CHAR_RAD.set(ch.dir, Math.max(CHAR_RAD.get(ch.dir) || 0, d[Math.floor(d.length * 0.999)]));
  } catch {}   // (a canvas that will not read back: the diagonal fit below stands in)
}
// A portrait (pick slot, arcade hexagons, scoreboard): the whole head, hair included, fitted
// into the box with the drawn head box `fill` of its width, a touch above centre so the hair
// has room. `opts.expr` picks the face, `opts.flip` mirrors it to face left.
function paintCharPortrait(el, ch, sizePx, opts = {}) {
  warmCharacter(ch);
  const hPx = opts.h || sizePx;
  // the drawn head's own box (ch.fit, frame units: hair and keyline included) fills `fill` of the
  // element, centred, so nothing of the head is cut off by the element's edge
  const [fx0, fy0, fx1, fy1] = ch.fit || [0, 0, CHAR_BOX.w, CHAR_BOX.h];
  const fill = opts.fill || 1.1;           // >1: a touch of hair and chin cropped, the face bigger
  // `opts.circle`: a round frame cuts the square's corners, where hats and crowns sit, so the
  // drawing's measured reach (CHAR_RAD) ends at `circle` of the frame's radius; until it is
  // measured, the head box's diagonal fits instead
  const rad = opts.circle && CHAR_RAD.get(ch.dir);
  const u = rad ? Math.min(sizePx, hPx) / 2 * opts.circle / rad
    : opts.circle ? Math.min(sizePx, hPx) * 1.1 / Math.hypot(fx1 - fx0, fy1 - fy0)
    : Math.min(sizePx * fill / (fx1 - fx0), hPx * fill / (fy1 - fy0));   // px per unit
  const w = CHAR_BOX.w * u, h = CHAR_BOX.h * u;
  const cx = (fx0 + fx1) / 2, cy = (fy0 + fy1) / 2;
  el.style.backgroundImage = `url("${charUrl(ch, opts.expr)}")`;
  el.style.backgroundSize = `${w}px ${h}px`;
  el.style.backgroundPosition = `${sizePx / 2 - cx * u}px ${hPx / 2 - cy * u}px`;
  el.style.transform = opts.flip ? 'scaleX(-1)' : '';        // mirrored about its own centre
}

// ═══════════════════════════════════════════════════════════════════════════
// THE PLAYER: album, card, progress
// ═══════════════════════════════════════════════════════════════════════════
// THE PLAYER'S ALBUM. The app injects it before the page boots — window.SALTIZ_CARDS, a
// compact [{ r, n, c, w }] built from their claims — because inside the app the album IS the
// roster: the cards you own are the heads you may play, and (since the hand landed) the
// powers you may press. Ignoring it, which this file did until now, let a player walk into
// the game with a legendary they do not own.
//
// Outside the app there is no album, and that must stay a full deck rather than an empty
// one: the browser is where this game gets argued about, and locking it to nothing owned
// would make it untestable. So an ABSENT album means everything is available; a PRESENT one
// means exactly what it says, even if it says very little.
const OWNED = (() => {
  const raw = typeof window !== 'undefined' ? window.SALTIZ_CARDS : null;
  if (!Array.isArray(raw) || !raw.length) return null;              // no album -> no gate
  const set = new Set();
  for (const c of raw) {
    const r = c && (c.r || c.rarity);
    const n = Number(c && (c.n ?? c.card_number ?? c.number));
    if (RARITIES.includes(r) && n >= 1 && n <= CARDS_PER_RARITY) set.add(`${r}_${n}`);
  }
  return set.size ? set : null;
})();
// …except the Mythics, which are the game's, not the album's: a player owns exactly the one they
// picked as their starter (shared/mythics.js), in the app or out of it.
const owns = (r, n) => (r === MYTHIC ? ownsMythic(STARTER, n) : !OWNED || OWNED.has(`${r}_${n}`));
// The best card they actually hold, for the opening selection: rarest first, then lowest
// number, so a player with one legendary opens on it rather than on a common they forgot.
const bestOwned = () => {
  if (!OWNED) return null;
  // RARITIES here is RAREST FIRST — legendary, epic, rare, common. archive/shared/cards.js ordered its
  // own list the other way (common first, because the rarity ladder indexes off it), and
  // reversing this one to match cost a test: it opened the player on the worst card they own.
  for (const r of RARITIES) {
    for (let n = 1; n <= CARDS_PER_RARITY; n++) if (OWNED.has(`${r}_${n}`)) return { rarity: r, number: n };
  }
  return null;
};

const STORE = (() => { try { return window.localStorage; } catch { return null; } })();
const stored = (k) => { try { return STORE ? STORE.getItem(k) : null; } catch { return null; } };
// This Mac, or a phone on its Wi-Fi (npm start's «phone» address): localhost and the private
// address ranges. Production is a public hostname, so it is never one.
const IS_DEV_HOST = /^(localhost|\[::1\]|[\w-]+\.local|(127|10)(\.\d{1,3}){3}|192\.168(\.\d{1,3}){2}|172\.(1[6-9]|2\d|3[01])(\.\d{1,3}){2})$/.test(location.hostname);
// ?fresh — see the first launch again from the very start: forgets this device's Mythic starter
// and the tutorial (nothing else: progress, points and upgrades stay). Dev hosts only, like
// ?unlockall: on production a URL must never hand anyone a second choice.
// THE WELCOME POPUP (onHome): '1' once this device has seen it. Device storage, as there are no
// accounts — a reinstall or cleared app data shows it once more.
const WELCOME_KEY = 'hs.welcome.v1';
if (IS_DEV_HOST && new URLSearchParams(location.search).has('fresh')) {
  try { for (const k of [STARTER_KEY, TUTR.TUT_KEY, TEAM.TEAM_KEY, TEAM.DEVICE_KEY, WELCOME_KEY]) STORE?.removeItem(k); } catch { /* private mode */ }
}
// ?welcome — see the welcome popup again (dev hosts only)
if (IS_DEV_HOST && new URLSearchParams(location.search).has('welcome')) { try { STORE?.removeItem(WELCOME_KEY); } catch { /* private mode */ } }
// GAMEPLAY ANALYTICS (analytics.js, docs/ANALYTICS.md): off without a key, and nothing kept until the
// Saltiz app says the player may be counted. Every call below is fire-and-forget.
// PLAY STATS (play-stats.js, docs/PLAY-STATS.md) count alongside it: daily totals on our own server, no id,
// so no consent needed. "fresh" = this device has never played (no tutorial, no starter).
const AN = withPlayStats(
  createAnalyticsClient({ store: STORE, devHost: IS_DEV_HOST, params: new URLSearchParams(location.search) }),
  createPlayStats({ store: STORE, inApp: !!(window.SALTIZ_CARDS || window.SALTIZ_NAME), devHost: IS_DEV_HOST, params: new URLSearchParams(location.search),
    fresh: (() => { try { return STORE?.getItem(TUTR.TUT_KEY) == null && STORE?.getItem(STARTER_KEY) == null; } catch { return false; } })() }));
// THE MYTHIC STARTER this device chose (starter.js), or null until it has.
let STARTER = loadStarter(STORE);
// YOUR TEAM is your starter's, always (shared/teams.js): a switch changes both. The device keeps
// only what it needs offline (the intro seen, the prizes already paid); the truth — the team the
// server has, this week's standings — is PROFILE, which the server sends (arena.js).
let TEAM_REC = TEAM.loadTeamRec(STORE);
const saveTeamRec = (r) => { TEAM_REC = r; TEAM.saveTeamRec(STORE, r); };
const DEVICE = TEAM.deviceId(STORE);
// SALTIZ WEEKLY LEAGUES (server/saltiz.js): the Saltiz account, injected by the app before this page boots
// (window.PIKME_HEADS_TOKEN). Sent in every hello; none in a browser. Read once — the app sets it before any script runs.
const SALTIZ_TOKEN = typeof window !== 'undefined' && typeof window.PIKME_HEADS_TOKEN === 'string' ? window.PIKME_HEADS_TOKEN : undefined;
let PROFILE = null;

const pick = {
  // The app injects these before the page boots, exactly as it does for football. Outside the
  // app the name is the one typed into the multiplayer box last time (HS: "AUTO SAVE").
  name: MN.cleanName((typeof window !== 'undefined' && window.SALTIZ_NAME) || new URLSearchParams(location.search).get('name') || stored(MN.NAME_KEY)),
  // the champion you chose in the picker (menus.js) if you still own it; else your Mythic starter;
  // before you have one, the best card in your album
  me: MN.loadMe(stored(MN.ME_KEY), owns, STARTER) || (STARTER ? { rarity: MYTHIC, number: STARTER } : bestOwned() || { rarity: 'legendary', number: 1 }),
  foe: { rarity: 'legendary', number: 2 },
  level: 3,
};

// Progress is shared/arcade.js and the stats shared/upgrades.js; the menus only draw them.
let PROG = ARC.loadProgress(STORE);
// Each card's five stat levels and the one wallet of Arcade Points (shared/upgrades.js). An old save's
// single set goes to the card in use now.
let STATS = UPG.loadStats(STORE, pick.me);
let ARC_SEL = ARC.currentStage(PROG);
let ARCADE = null;                       // { stage } while an arcade match is being played
// The tournament under way, if any (shared/tournament.js), saved so it survives closing the app.
let TOURNEY = TOUR.loadTournament(STORE);
const addPoints = (n) => { if (n > 0) { STATS = { ...STATS, points: Math.min(9999999999, STATS.points + n) }; UPG.saveStats(STORE, STATS); } };

// SOUND and MUSIC, HS's two switches, remembered on the device.
const AUDIO = MN.parseAudio(stored(MN.AUDIO_KEY));
setSfxEnabled(AUDIO.sfx);
setMusicEnabled(AUDIO.music);
const saveAudio = () => { try { STORE?.setItem(MN.AUDIO_KEY, JSON.stringify({ sfx: audioEnabled(), music: musicEnabled() })); } catch { /* private mode */ } };
// A browser lets a page make sound only after the player has touched it. HS's title plays its
// music from launch; here it starts at the first tap (the title's own "tap to start").
let GESTURE = false;
const onGesture = () => {
  if (GESTURE) return;
  GESTURE = true;
  if (MENU.screen && MENU.screen !== 'match') startMenuMusic();
};
addEventListener('pointerdown', onGesture, true);
addEventListener('keydown', onGesture, true);
// THE AUDIO UNLOCK. A phone lets sound start only from the END of a tap (touchend / click) or a
// key, not from its start — and the title's tap used to reach the audio only through the menu
// it opened, inside that click. The tutorial can begin a beat after the tap (when the loading
// screen finishes), outside any gesture, and nothing in its drills is a click: on an iPhone the
// whole tutorial played silent. So every tap and key wakes the audio until it is running.
const wakeAudio = () => { if (audioState() !== 'running') unlockAudio(); };
for (const t of ['touchend', 'pointerup', 'mousedown', 'click', 'keydown']) addEventListener(t, wakeAudio, { capture: true, passive: true });

// ═══════════════════════════════════════════════════════════════════════════
// THE MENUS (menus.js): title, main menu, Player Select, shop, options, how to, multiplayer
// ═══════════════════════════════════════════════════════════════════════════
const MENU = createMenus({
  pick, owns, cardUrl, paintHead, paintStanding, characterFor, shotFor, statMult, ARC, UPG, SFX, store: STORE,
  perRarity: CARDS_PER_RARITY, champions: CHAMPIONS, tiers: TIERS, difficulties: DIFFICULTIES,
  state: {
    get prog() { return PROG; },
    get stats() { return STATS; },
    get sel() { return ARC_SEL; },
    set sel(n) { ARC_SEL = n; },
  },
  setStats: (st) => { for (const k in st.lv) if (st.lv[k] > STATS.lv[k]) AN.unlock('stat_level', k, st.lv[k]); STATS = st; UPG.saveStats(STORE, STATS); },
  play: { arcade: (n) => startArcadeStage(n), practice: () => startMatch(), tournament: () => startTournamentMatch() },
  tour: {
    get: () => TOURNEY,
    start: (me) => { TOURNEY = TOUR.createTournament(me); TOUR.saveTournament(STORE, TOURNEY); },
    clear: () => { TOURNEY = null; TOUR.saveTournament(STORE, null); },
  },
  lobby: (mode, code) => openLobby(mode, code),
  // analytics: back on the home screen is out of a mode; the carousel is into one
  onScreen: (id) => { if (id === 'menu' || id === 'title') AN.modeExit(); },
  onMode: (id) => AN.modeEnter(id),
  analytics: AN,
  sfxOn: audioEnabled, musicOn: musicEnabled,
  setSfx: (v) => { setSfxEnabled(v); saveAudio(); if (v) SFX.whistle(); },
  setMusic: (v) => { setMusicEnabled(v); saveAudio(); if (v && running && !paused) startBed(); else if (v && !running) startMenuMusic(); },
  sfx: (name) => { if (GESTURE && audioEnabled()) SFX[name]?.(); },
  menuMusic: () => { if (GESTURE && !running) startMenuMusic(); },
  refreshOnline: () => showOnline(ONLINE_N),
  onFirstTap: () => { /* the title's tap is the gesture that unlocks audio on iOS */ },
  // THE LOADING SCREEN IS THE TITLE (loader.js): a tap made while it loads waits for it
  whenLoaded: (f) => LOADER.then(f),
  // THE FIRST LAUNCH: until a player has chosen their Mythic starter and done the tutorial, the
  // tap on the title goes there (starter.js, then tutorial.js) instead of the menu
  firstRun: () => needsStarter({ starter: STARTER, params: QS }) || TUT.firstRun(PROG, STATS, QS),
  startTutorial: (replay = false) => onboard({ replay }),
  // THE TEAM (team.js): the home chip, the profile's lines, the team screen
  team: () => TEAM.teamOf(STARTER),
  badgeSVG,
  openTeam: () => TEAMS_UI.open(),
  onHome: () => onHome(),
  teamBadges: () => TEAM_REC.badges || 0,
  // THE ARENA (arena.js): PLAY, the trophies, the road, the leaderboard
  playArena: () => playArena(),
  trophies: () => PROFILE?.trophies ?? 0,
  bestTrophies: () => PROFILE?.best ?? 0,
  paintArenaHome: () => paintArenaHome(),
  openRoad: () => (arenaLive() ? ARENA_UI.openRoad() : MENU.toast('בקרוב!')),
  openBoard: () => (arenaLive() ? ARENA_UI.openBoard() : MENU.toast('בקרוב!')),
});
// Exactly one screen is up at a time; every navigation goes through the menus' router.
const show = (id) => MENU.show(id);
// The names the harnesses and the console have always used.
const openArcade = () => MENU.openSelect('arcade');
const openModes = () => MENU.openModes();
const selectStage = (n) => MENU.selectStage(n);
// The title first — unless the page was opened for something (a room link, ?play, ?arcade),
// which boot() goes straight to. The title is the loading screen; ?nointro (the harnesses)
// skips its minimum time.
const QS = new URLSearchParams(location.search);
// A friend's room link opened before the first launch is done waits for it: the starter, the
// whole tutorial, and then the room (Idan) — so it opens on the title like any other launch.
const ROOM_FIRST = QS.has('room') && (needsStarter({ starter: STARTER, params: QS }) || TUTR.shouldRun({ flag: stored(TUTR.TUT_KEY), params: QS }));
let PENDING_ROOM = ROOM_FIRST ? String(QS.get('room')).trim().toUpperCase().slice(0, 4) : null;
const DEEP = !ROOM_FIRST && ['room', 'play', 'arcade', 'unlockall', 'resetarcade'].some((k) => QS.has(k));
const LOADER = createLoader({ paintHead, cardUrl, me: pick.me, quick: DEEP || new URLSearchParams(location.search).has('nointro') });
// THE FIRST-LAUNCH TUTORIAL (tutorial.js): it plays on this file's match through a handful of seams
// — hold / mask / afterStep / event in the loop, drawGround / drawOver on the pitch.
const TUT = createTutorial({
  paintHead, depthPoint, store: STORE, menu: MENU,
  paintFace: (el, c, flip) => paintHead(el, c.rarity, c.number, el.clientWidth || 150, { expr: 'normal', flip, fill: 1 }),
  sfx: (name) => { if (GESTURE && audioEnabled()) SFX[name]?.(); },
  padBtn: (k) => document.querySelector(`.pad .btn[data-k="${k}"]`),
  pressed: (k) => !!(heldNow[k] || tapped[k]),
  stats: () => STATS,
  me: () => pick.me, foe: () => tutorialFoe(),
  startDrills: () => startTutorialDrills(), startPractice: () => startTutorialMatch(),
  match: () => M,
  // THE NARRATOR: the coach's lines in Idan's own voice (audio/voice/<line id>.mp3, made by
  // tools/voice/make-voice.py). A line without a clip just shows.
  voice: (id) => playVoice(id ? `audio/voice/${id}.mp3` : null),
  voiceLeft: () => voiceLeft(),
  preloadVoice: (ids) => ids.forEach((id) => loadVoice(`audio/voice/${id}.mp3`)),
  arenaLive: () => arenaLive(),
  // the practice match's PLAY: a first arena battle at once, the home screen under its search (2026-10-16)
  // — or the friend's room a room link was waiting with
  toPlay: () => {
    PLAY_AGAIN = true; MENU.openMenu(); PLAY_AGAIN = false;
    if (PENDING_ROOM) afterFirstLaunch(); else playArena();
  },
  step: (s) => AN.step(s),
});
const STARTER_PICK = createStarterPick({ paintHead, store: STORE, sfx: (name) => { if (GESTURE && audioEnabled()) SFX[name]?.(); } });
// THE FIRST LAUNCH, in order: the Mythic starter (once, for good), then the tutorial with it. A
// replay from OPTIONS goes straight to the tutorial.
function onboard({ replay = false } = {}) {
  const tutorial = () => {
    if (replay || TUT.firstRun(PROG, STATS, QS)) { AN.modeEnter('tutorial'); TUT.start({ replay }); }
    else { MENU.openMenu(); afterFirstLaunch(); }
  };
  if (!replay && needsStarter({ starter: STARTER, params: QS })) {
    STARTER_PICK.open((n) => { AN.unlock('mythic', `mythic_${n}`); STARTER = n; pick.me = { rarity: MYTHIC, number: n }; sendHello(); tutorial(); });
    return;
  }
  tutorial();
}
// ═══════════════════════════════════════════════════════════════════════════
// THE TEAMS (shared/teams.js, team.js; docs/TEAMS-ARENA.md)
// ═══════════════════════════════════════════════════════════════════════════
const TEAMS_UI = createTeams({
  paintHead, paintStanding,
  sfx: (name) => { if (GESTURE && audioEnabled()) SFX[name]?.(); },
  starter: () => STARTER,
  profile: () => PROFILE,
  clockSkew: () => CLOCK_SKEW,
  switchTeam: (n) => switchTeam(n),
  // ?teamsim on this Mac (DEV_TOOLS=1 npm start): the team screen's dev buttons — a week in a minute
  dev: IS_DEV_HOST && QS.has('teamsim') ? (op) => NET?.league('dev', { op }) : null,
  live: () => arenaLive(),
  onClose: () => MENU.paintTeam(),
});
const ARENA_UI = createArena({
  paintHead,
  sfx: (name) => { if (GESTURE && audioEnabled()) SFX[name]?.(); },
  profile: () => PROFILE,
  me: () => pick.me,
  myName: () => pick.name || MN.cleanName(''),
  starter: () => STARTER,
  clockSkew: () => CLOCK_SKEW,
  cancel: () => { AN.mmCancel(); AN.modeExit(); NET?.league('unqueue'); },
  claimRoad: (i) => NET?.league('road', { i }),
  countUp: (el, a, b) => countUp(el, a, b),
  openTeam: () => TEAMS_UI.open(),
  onClose: () => MENU.paintHome(),
  live: () => arenaLive(),
});
let CLOCK_SKEW = 0;                  // the server's clock minus ours (the week ends by the server's)
// Every visit to the home screen: a player who had a starter before teams existed meets their team
// once (the tutorial's three cards), then any week's prize that is waiting.
const PLAYED_KEY = 'hs.played.v1';         // '1' once a real match (not the tutorial's) has been played
let PLAY_AGAIN = false;                    // the arena's "another battle": through the home screen, no stop
function onHome() {
  if (TUT.on || !STARTER || TEAMS_UI.introOn || MENU.welcomeOn) return;
  if (!PLAY_AGAIN) AN.step('home');            // the journey's "back on the home screen" (not under a search)
  // the shop lesson: owed since the practice match paid for it, given after a first real match (2026-10-16)
  if (stored(TUTR.TUT_KEY) === 'paid' && stored(PLAYED_KEY) === '1' && !PLAY_AGAIN && MENU.screen === 'menu') { TUT.shopLesson(); return; }
  // the team's three cards: after the tutorial AND a first real match, so nothing stands between the
  // tutorial and PLAY (2026-10-15) — and not on the way into another arena battle
  if (!TEAM_REC.welcomed && ['done', 'paid'].includes(stored(TUTR.TUT_KEY)) && stored(PLAYED_KEY) === '1' && !PLAY_AGAIN) {
    saveTeamRec({ ...TEAM_REC, welcomed: true });
    TEAMS_UI.intro(STARTER, () => onHome());
    return;
  }
  // a week's news: "your team won!" — paid once, however often the server says it
  const p = PRIZES.shift();
  if (p && !TEAMS_UI.prizeOn) {
    TEAMS_UI.prize(p, () => {
      const r = TEAM.claimPrize(TEAM_REC, p.week, p.prize);
      if (r.paid) addPoints(r.paid.points);
      saveTeamRec(r.paid ? r.rec : { ...r.rec, claimed: r.rec.claimed.includes(p.week) ? r.rec.claimed : [...r.rec.claimed, p.week].slice(-12) });
      NET?.league('ack', { week: p.week });
      MENU.paintHome();
      onHome();
    });
    return;
  }
  // WELCOME (once per player): "the game is in early development — tell us about bugs". After the
  // tutorial and the team's popups, never over a match (onHome runs on the home screen only). The
  // flag is kept as it opens, so a crash or a closed app cannot bring it back.
  if (!stored(WELCOME_KEY) && stored(TUTR.TUT_KEY) === 'done' && !TEAMS_UI.prizeOn && MENU.screen === 'menu') {
    try { STORE?.setItem(WELCOME_KEY, '1'); } catch { /* private mode: it may show again */ }
    AN.welcomePopupSeen();
    MENU.openWelcome(() => onHome());
  }
}
// A team switch: the server allows it (once free), then the champion goes with the team.
let SWITCHING = null;
function switchTeam(n) {
  if (!NET?.connected || !PROFILE) return Promise.resolve({ ok: false, err: 'offline' });
  return new Promise((resolve) => {
    const t = setTimeout(() => { SWITCHING = null; resolve({ ok: false, err: 'offline' }); }, 6000);
    SWITCHING = (r) => { clearTimeout(t); SWITCHING = null; resolve(r); };
    NET.league('switchTeam', { team: n });
  });
}
// Your Mythic is the server's word on it (a switch made on this device, or the first pick it saw).
function adoptStarter(n) {
  if (!n || n === STARTER) return;
  STARTER = switchStarter(STORE, n);
  if (pick.me.rarity === MYTHIC) pick.me = { rarity: MYTHIC, number: STARTER };
  MENU.paintHome();
}

// ═══════════════════════════════════════════════════════════════════════════
// THE LEAGUE (server/league.js): who this device is, the arena, the week's prize
// ═══════════════════════════════════════════════════════════════════════════
function sendHello() {
  if (NET?.connected) NET.hello(pick.name || 'שחקן', pick.me, { id: DEVICE, starter: STARTER, saltiz: SALTIZ_TOKEN });
}
let ARENA_RES = null;                // the server's word on the arena match just played
let FOUND_OPP = null;                // the arena opponent's trophies (analytics' match_start)
const PRIZES = [];                   // weeks' news waiting for the home screen
function onLeague(msg) {
  switch (msg.type) {
    case 'profile':
      PROFILE = msg;
      CLOCK_SKEW = msg.now - Date.now();
      if (msg.starter && STARTER && msg.starter !== STARTER) adoptStarter(msg.starter);
      if (msg.switched && !TEAM_REC.switched) saveTeamRec({ ...TEAM_REC, switched: true });
      MENU.paintHome(); TEAMS_UI.refresh(); ARENA_UI.refresh();
      break;
    case 'queued': break;
    case 'found': FOUND_OPP = msg.opp?.trophies; AN.mmFound(); ARENA_UI.found(msg); break;
    case 'oppLeft': ARENA_UI.oppLeft(); break;
    case 'arenaResult': arenaResult(msg); break;
    // Saltiz weekly leagues: the server's signed result of an arena match it refereed → the app, which relays it to Saltiz
    // (pikme-server /handle-leagues/heads/result). Nothing on this page changes.
    case 'saltizResult':
      try { window.ReactNativeWebView?.postMessage(JSON.stringify({ type: 'heads-result', receipt: msg.receipt })); } catch { /* outside the app */ }
      break;
    case 'road':
      if (msg.ok && msg.prize) { addPoints(msg.prize.points); MENU.toast(`+${msg.prize.points.toLocaleString('en-US')} נקודות סולטיז!`); }
      ARENA_UI.roadDone(msg);
      break;
    case 'switched':
      if (msg.ok) { AN.unlock('mythic', `mythic_${msg.starter}`); adoptStarter(msg.starter); saveTeamRec({ ...TEAM_REC, switched: true }); }
      SWITCHING?.(msg.ok ? { ok: true } : { ok: false, err: msg.err });
      break;
    case 'prize':
      if (!PRIZES.some((p) => p.week === msg.week)) PRIZES.push(msg);
      if (MENU.screen === 'menu' && !running) onHome();
      break;
  }
}
// THE ARENA IS LIVE only when the server says so (ARENA_LIVE=1). Until then it is practice: PLAY
// still finds an opponent, but nothing is counted, and trophies, the road and the leaderboard say
// "בקרוב" (Idan, 2026-10-09).
const arenaLive = () => !!PROFILE?.live;
// PLAY: an arena battle — when the server is there to find one
function playArena() {
  if (!STARTER) { MENU.toast('בחרו אלוף קודם!'); return; }
  if (!NET?.connected) { MENU.toast('אין חיבור לאינטרנט'); return; }
  if (!PROFILE) { sendHello(); MENU.toast('מתחברים…'); return; }
  ARENA_UI.search();
  AN.modeEnter('arena'); AN.mmStart(PROFILE.trophies || 0);
  NET.league('queue', { card: pick.me });
}
function arenaResult(msg) {
  ARENA_RES = msg;
  anArenaEnd(msg);
  if (msg.newArena) AN.trophyMilestone(msg.newArena);
  if (MODE !== 'arena') return;                    // given up and gone: the profile has the numbers
  const over = !$('#over').classList.contains('hidden');
  const spelled = $('#ovSpell').className.includes('win') ? 'win' : $('#ovSpell').className.includes('lose') ? 'loss' : 'draw';
  if (running || (over && spelled !== msg.result)) endMatch();   // the other one left / our picture of the end was off
  else if (over) ARENA_UI.resultInto($('#over .ov-panel'), msg);
}
// the home screen's arena: its name over PLAY, the day's stars, the bar to the next arena
function paintArenaHome() {
  const live = arenaLive();
  document.body.classList.toggle('arena-soon', !live);
  if (!live) {
    $('#hmCups').textContent = 'בקרוב';
    $('#hmArena').innerHTML = PROFILE ? '<b>זירת אימון</b><small>הגביעים בקרוב!</small>' : '';
    $('#hmStars').innerHTML = '';
    $('#hmCupsBox .hm-bar > i').style.setProperty('--p', '0%');
    $('#hmCupsBox').classList.remove('has-prize');
    return;
  }
  const p = PROFILE, t = p?.trophies || 0, a = ARENA.arenaOf(t);
  $('#hmArena').innerHTML = p ? `<b>זירה ${a.n}</b><small>${a.name}</small>` : '';
  const wins = p?.daily?.wins || 0;
  $('#hmStars').innerHTML = p ? ARENA.DAILY.map((_, i) => `<i class="${i < wins ? 'on' : ''}">★</i>`).join('') : '';
  $('#hmCupsBox .hm-bar > i').style.setProperty('--p', `${Math.round(100 * ARENA.arenaProgress(t))}%`);
  $('#hmCupsBox').classList.toggle('has-prize', !!p && ARENA.roadWaiting(p.best, p.road) > 0);
}
// The first launch is over: a room link that waited for it goes to its room now.
function afterFirstLaunch() {
  // the tutorial ends on the home screen: the welcome popup (onHome) comes up there and then
  if (!PENDING_ROOM) { setTimeout(() => { if (MENU.screen === 'menu') onHome(); }, 350); return; }
  const code = PENDING_ROOM;
  PENDING_ROOM = null;
  $('#codeInput').value = code;
  openLobby('join', code);
  dropRoomParam();
}
if (!DEEP) { MENU.openTitle(); LOADER.repaint(); }
addEventListener('resize', () => { if (MENU.screen === 'title') LOADER.repaint(); });

// ═══════════════════════════════════════════════════════════════════════════
// INPUT
// ═══════════════════════════════════════════════════════════════════════════
const heldNow = { left: false, right: false, jump: false, kick: false, power: false };
// A PRESS IS NEVER LOST BETWEEN TWO TICKS. The sim samples `held` once per 1/60s tick, and
// only on the frames that run a tick at all — none at all on half the frames of a 120Hz
// screen, none under a frame that ran zero steps. A tap whose down and up both landed between
// two samples (iOS can deliver a quick tap's touchstart and touchend in the same frame) was
// simply never seen. So every press is also remembered until a tick has consumed it: the next
// tick sees the button down at least once, and the sim's own edge test does the rest. Writers
// still just set held[k] = true/false; the Proxy is what notices the press.
// …and the other half of that: a button the last tick saw DOWN, let go and pressed again before
// the next tick (a fast double tap on a slow frame) was seen as simply still down — no new edge,
// so the second tap of a dash, or a re-kick, vanished. Such a tick now steps with the button UP
// and the press is kept for the tick after, so the sim sees the release and then the press.
const tapped = {}, relSince = {}, sawDown = {};
const held = new Proxy(heldNow, {
  set(t, k, v) { if (v && !t[k]) tapped[k] = true; if (!v && t[k]) relSince[k] = true; t[k] = v; return true; },
});
// The input one tick steps with: what is down now, plus anything pressed since the last tick.
function tickInput() {
  const inp = { ...heldNow };
  for (const k in tapped) inp[k] = true;
  for (const k in inp) {
    if (inp[k] && relSince[k] && sawDown[k]) { inp[k] = false; tapped[k] = true; }   // up first, the press next tick
    else delete tapped[k];
    delete relSince[k];
    sawDown[k] = inp[k];
  }
  return inp;
}

// Bindings are DATA, not a frozen map. Two slots per action so the arrow cluster and the
// letter cluster can both live.
//
// The rebinding SCREEN is gone: this game is played in the app, on a phone, with the buttons
// on the glass — a keyboard-remapping page was a desktop feature sitting in a phone game's
// menu. The keys themselves still work (a desktop browser is where this thing gets argued
// about, and every harness drives it with real keypresses), and any layout a player saved
// while that screen existed is still honoured on load.
const ACTIONS = [
  { id: 'left', label: 'שמאלה' },
  { id: 'right', label: 'ימינה' },
  { id: 'jump', label: 'קפיצה' },
  { id: 'kick', label: 'בעיטה' },
  { id: 'power', label: 'כוח' },
];
const DEFAULT_BINDS = {
  left: ['ArrowLeft', 'KeyA'],
  right: ['ArrowRight', 'KeyD'],
  jump: ['ArrowUp', 'Space'],
  kick: ['ArrowDown', 'KeyS'],
  power: ['KeyJ', 'ShiftLeft'],
};
const BIND_STORE = 'hs-binds';

function loadBinds() {
  try {
    const raw = JSON.parse(localStorage.getItem(BIND_STORE) || 'null');
    if (!raw) return structuredClone(DEFAULT_BINDS);
    // Merge over the defaults so a binding added in a later build is not missing for
    // anyone who already saved a set.
    const out = structuredClone(DEFAULT_BINDS);
    for (const a of ACTIONS) if (Array.isArray(raw[a.id])) out[a.id] = raw[a.id].slice(0, 2);
    return out;
  } catch { return structuredClone(DEFAULT_BINDS); }
}
let BINDS = loadBinds();

// code -> action, rebuilt whenever the bindings change. One lookup per keystroke.
let KEYMAP = {};
function rebuildKeymap() {
  KEYMAP = {};
  for (const a of ACTIONS) for (const code of BINDS[a.id]) if (code) KEYMAP[code] = a.id;
}
rebuildKeymap();

// Human-readable caps. The code is what the browser reports; this is what a person calls it.
const KEY_LABEL = {
  ArrowLeft: '←', ArrowRight: '→', ArrowUp: '↑', ArrowDown: '↓',
  Space: 'רווח', ShiftLeft: 'Shift', ShiftRight: 'Shift ימין',
  ControlLeft: 'Ctrl', AltLeft: 'Alt', Enter: 'Enter', Tab: 'Tab',
};
const keyLabel = (code) => {
  if (!code) return '—';
  if (KEY_LABEL[code]) return KEY_LABEL[code];
  if (code.startsWith('Key')) return code.slice(3);
  if (code.startsWith('Digit')) return code.slice(5);
  return code;
};

// RTL note: the pitch is NOT mirrored, so ← always means screen-left. The player always
// defends the LEFT goal, which keeps the arrow keys honest in both directions.

// `held` is what the sim reads, and it is DERIVED — from the keys that are down and the
// fingers that are on the pad — by syncHeld(), never written directly. Two sources writing
// one flag is how a key gets stuck: a finger lifting used to clear a direction the keyboard
// was still holding, and vice versa.
const keyDown = { left: false, right: false, jump: false, kick: false, power: false };
// When each walk direction was last pressed, by whatever pressed it. Both held at once (→
// with ← on top, two thumbs, a slide that has not let go of the old arrow yet) resolves to
// the most recent — see resolveWalk in walkpad.js.
const walkStamp = { left: 0, right: 0 };
let walkClock = 0;
const WALK = new Set(['left', 'right']);

// A key typed into a field (the room code has A, D and J in it) is text, not a move.
const typing = (e) => !!e.target?.closest?.('input,textarea,[contenteditable]');
addEventListener('keydown', (e) => {
  const k = KEYMAP[e.code];
  if (!k || typing(e)) return;
  e.preventDefault();
  if (!keyDown[k] && WALK.has(k)) walkStamp[k] = ++walkClock;   // auto-repeat is not a new press
  keyDown[k] = true;
  syncHeld();
});
addEventListener('keyup', (e) => {
  const k = KEYMAP[e.code];
  if (!k || typing(e)) return;
  e.preventDefault();
  keyDown[k] = false;
  syncHeld();
});

// ── EDIT MODE ──────────────────────────────────────────────────────────────
// Declared before the press handlers because they ask it whether a press is a press or a
// drag. See padlayout.js for what gets saved and why it is saved as fractions.
const stageBox = () => {
  const r = $('#stage').getBoundingClientRect();
  return { w: r.width || innerWidth, h: r.height || innerHeight };
};
let EDITOR = null;

// THE CONTROLS, AS A GAMEPAD RATHER THAN AS WEB BUTTONS.
//
// On a phone the pad runs on TOUCH EVENTS, one record per finger keyed by Touch.identifier;
// pointer events drive it only for a mouse or pen (and for a touch screen with no touch
// events at all). The history, because each step was a real bug on Idan's iPhone:
//
//   • pointerleave released a direction while the thumb was still down (it drifts). Fixed by
//     capturing the pointer — which in turn stopped a slide ▶→◀ from ever reaching ◀, fixed by
//     re-hit-testing the walk arrows on every move.
//   • "I can hold ▶, slide to ◀, but sliding back to ▶ it's stuck" — and "I can't hold the
//     arrows". Pointer events on iOS cannot keep a touch: pointerdown.preventDefault() does
//     not stop WebKit's own gesture recognisers (long-press, the loupe, text-selection drag),
//     and touch-action only speaks for pan and zoom. Hold still for a moment, then move, and
//     iOS may take the touch for itself: pointercancel (the direction drops, and the finger
//     is no longer tracked, so nothing it does until it lifts can walk) or simply no more
//     pointermoves (the old direction stays held). And the walk hit-test was the button's own
//     box, so a thumb that rolled a few px high on the way back held NOTHING — measured by
//     _touch-slide.mjs. A non-passive touchstart/touchmove that preventDefault()s is the one
//     thing that tells iOS the page owns this touch; touch events always come back to the
//     element the touch started on, with a stable identifier, until the finger lifts.
//   • THE MAGNIFIER is iOS deciding a long press on a ◀ glyph means "select this text".
//     -webkit-touch-callout, the killed contextmenu and the preventDefault below stop it.
//
// Walk fingers are tracked from the press until the lift, whatever they are over in between,
// and on every move walkPick (walkpad.js) re-asks which arrow the point is nearer to — the gap
// between the arrows is live, a thumb a button-height off the row still walks, a thumb out on
// the pitch holds nothing until it comes back. Jump, kick and power keep the key they landed
// on until the lift: sliding off jump onto kick is a miss, not a change of mind.
const PAD_BTNS = [...document.querySelectorAll('.pad .btn')];
const fingers = new Map();              // 't<Touch.identifier>' | 'p<pointerId>' -> { k, walk, touch }

function syncHeld() {
  const on = { ...keyDown };
  const byFinger = {};
  for (const f of fingers.values()) if (f.k) on[f.k] = byFinger[f.k] = true;
  Object.assign(on, resolveWalk(on, walkStamp));
  for (const k of Object.keys(held)) held[k] = !!on[k];
  // Lit = a finger is on it AND it is the direction that won, so a thumb can see which one
  // the game heard.
  for (const b of PAD_BTNS) b.classList.toggle('on', !!(byFinger[b.dataset.k] && held[b.dataset.k]));
}

function setFinger(id, k, init) {
  let f = fingers.get(id);
  if (!f) fingers.set(id, f = { k: null, walk: false, touch: false, ...init });
  if (k && k !== f.k && WALK.has(k)) walkStamp[k] = ++walkClock;
  f.k = k;
  syncHeld();
}
function dropFinger(id) { if (fingers.delete(id)) syncHeld(); }

// The two arrows' boxes, read when a walking finger goes down and kept for its gesture (a
// layout cannot change mid-press). A pressed arrow is drawn at scale(.94); that is undone
// here so the plate is the arrow's real footprint, not the shrunk one.
let walkRects = null;
function readWalkRects() {
  const box = (b) => {
    if (!b) return null;
    const q = b.getBoundingClientRect();
    if (!q.width || !q.height) return null;
    const pressed = b.classList.contains('on') || b.matches(':active');
    const gx = pressed ? q.width * (1 / 0.94 - 1) / 2 : 0, gy = pressed ? q.height * (1 / 0.94 - 1) / 2 : 0;
    return { left: q.left - gx, top: q.top - gy, right: q.right + gx, bottom: q.bottom + gy };
  };
  const l = box(document.querySelector('.pad .btn[data-k="left"]'));
  const r = box(document.querySelector('.pad .btn[data-k="right"]'));
  return l && r ? { l, r } : null;
}
const pickAt = (x, y, opt) => (walkRects ? walkPick(x, y, walkRects.l, walkRects.r, opt) : null);
// THE ACTION BUTTONS ARE SLANTED (POWER · KICK · JUMP, parallel / edges), but the browser hit-tests
// their rectangles, and the rectangles overlap round each seam — so a thumb on KICK's right edge was
// JUMP (the one later in the page). So the button is the one whose DRAWN shape (its SVG path) is
// under the touch; a thumb just off every shape (above, below, in a seam) gets the nearest within a
// third of a button's height (a friend's playtest, 2026-10-01: "the buttons respond late").
function pickAction(x, y) {
  let best = null, bd = Infinity;
  for (const b of document.querySelectorAll('.pad .pad-r .btn')) {
    const q = b.getBoundingClientRect();
    if (!q.width || !q.height || getComputedStyle(b).visibility === 'hidden' || b.disabled) continue;
    const svg = b.querySelector('svg'), path = svg && svg.querySelector('path');
    if (path && path.isPointInFill && svg.getScreenCTM) {
      const m = svg.getScreenCTM();
      if (m) {
        const pt = new DOMPoint(x, y).matrixTransform(m.inverse());
        if (path.isPointInFill(pt)) return b.dataset.k;
        // how far off the shape: probe a few px around it
        for (const r of [4, 8, 14, q.height / 3]) {
          let hit = false;
          for (let a = 0; a < 8 && !hit; a++) {
            const p2 = new DOMPoint(x + r * Math.cos(a * Math.PI / 4), y + r * Math.sin(a * Math.PI / 4)).matrixTransform(m.inverse());
            hit = path.isPointInFill(p2);
          }
          if (hit) { if (r < bd) { bd = r; best = b.dataset.k; } break; }
        }
        continue;
      }
    }
    const d = Math.max(0, q.left - x, x - q.right) + Math.max(0, q.top - y, y - q.bottom);
    if (d < q.height / 3 && d < bd) { bd = d; best = b.dataset.k; }
  }
  return best;
}
const editing = () => !!(EDITOR && EDITOR.editing);

// ── TOUCH ────────────────────────────────────────────────────────────────────
const HAS_TOUCH_EVENTS = 'ontouchstart' in window;
// Where a touch that did not land on a button may still start a walk (the plate between and
// around the arrows): the pitch itself, never a menu, the HUD's buttons or a dialog.
const onPitch = (el) => !!(el && el.closest && el.closest('#stage') && !el.closest('button, a, input, label, select'));
const tid = (t) => 't' + t.identifier;
// Any finger we think is down that the glass no longer reports is gone — a touchend the OS
// swallowed (a notification, a system gesture) must not leave its key held.
function reconcile(ev) {
  const live = new Set([...ev.touches].map(tid));
  let changed = false;
  for (const [id, f] of fingers) if (f.touch && id[0] === 't' && !live.has(id)) { fingers.delete(id); changed = true; }
  if (changed) syncHeld();
}

addEventListener('touchstart', (ev) => {
  if (editing()) return;              // the layout editor drives its own drags (pointer events)
  reconcile(ev);
  let mine = false;
  for (const t of ev.changedTouches) {
    const btn = t.target && t.target.closest ? t.target.closest('.pad .btn') : null;
    let k = null;
    if (btn) {
      k = btn.dataset.k;
      if (WALK.has(k)) walkRects = readWalkRects();
      else if (btn.closest('.pad-r')) k = pickAction(t.clientX, t.clientY) || k;
    } else if (onPitch(t.target)) {
      walkRects = readWalkRects();
      k = pickAt(t.clientX, t.clientY, { start: true }) || pickAction(t.clientX, t.clientY);
    }
    if (!k) continue;
    mine = true;
    setFinger(tid(t), k, { walk: WALK.has(k), touch: true });
  }
  // THE line: this touch is the page's. No long-press, loupe, selection, scroll or zoom, and
  // no pointercancel stealing it back half way through a hold.
  if (mine && ev.cancelable) ev.preventDefault();
}, { passive: false });

addEventListener('touchmove', (ev) => {
  let mine = false;
  for (const t of ev.changedTouches) {
    const f = fingers.get(tid(t));
    if (!f) continue;
    mine = true;
    if (!f.walk || editing()) continue;
    const k = pickAt(t.clientX, t.clientY, { cur: f.k });
    if (k !== f.k) setFinger(tid(t), k);
  }
  if (mine && ev.cancelable) ev.preventDefault();
}, { passive: false });

const touchUp = (ev) => {
  let mine = false;
  for (const t of ev.changedTouches) if (fingers.has(tid(t))) { mine = true; dropFinger(tid(t)); }
  reconcile(ev);
  // Cancelling the lift of a pad touch stops the synthetic click/mouse events that would
  // otherwise follow it onto whatever is under the button.
  if (mine && ev.cancelable && ev.type === 'touchend') ev.preventDefault();
};
addEventListener('touchend', touchUp, { passive: false });
addEventListener('touchcancel', touchUp, { passive: false });

// ── MOUSE / PEN (and touch on an engine without touch events) ────────────────
// Same books, keyed 'p<pointerId>'. Captured on down, so a drag off the button still ends
// here; walk pointers re-pick on every move exactly as a walking finger does.
const pid = (ev) => 'p' + ev.pointerId;
for (const btn of PAD_BTNS) {
  btn.addEventListener('pointerdown', (ev) => {
    if (editing()) return;            // while the layout is being edited a press MOVES the button
    if (ev.pointerType === 'touch' && HAS_TOUCH_EVENTS) return;   // the touch handlers own it
    ev.preventDefault();
    let k = btn.dataset.k;
    if (WALK.has(k)) walkRects = readWalkRects();
    else if (btn.closest('.pad-r')) k = pickAction(ev.clientX, ev.clientY) || k;   // the drawn shape, not the box
    setFinger(pid(ev), k, { walk: WALK.has(k), touch: ev.pointerType === 'touch' });
    try { btn.setPointerCapture(ev.pointerId); } catch { /* older engines: harmless */ }
  });
  // A capture taken away (a system gesture) is a lift for jump/kick/power. A walk pointer is
  // followed by position, not by the capture, so losing it there is not a release.
  btn.addEventListener('lostpointercapture', (ev) => {
    const f = fingers.get(pid(ev));
    if (f && !f.walk) dropFinger(pid(ev));
  });
  btn.addEventListener('contextmenu', (ev) => ev.preventDefault());
}
addEventListener('pointermove', (ev) => {
  const f = fingers.get(pid(ev));
  if (!f || !f.walk || editing()) return;
  const k = pickAt(ev.clientX, ev.clientY, { cur: f.k });
  if (k !== f.k) setFinger(pid(ev), k);
}, { passive: true });
const pointerUp = (ev) => dropFinger(pid(ev));
addEventListener('pointerup', pointerUp);
addEventListener('pointercancel', pointerUp);

// Anything that takes the page away — a notification, the app backgrounding, a phone call,
// alt-tab — lifts every finger and every key. Without this the last direction stays held.
const releaseAll = () => {
  fingers.clear();
  for (const k of Object.keys(keyDown)) keyDown[k] = false;
  walkRects = null;
  syncHeld();
};
addEventListener('blur', releaseAll);
document.addEventListener('visibilitychange', () => { if (document.hidden) releaseAll(); });
// The pad is on every device now, thumb or mouse — it holds the three cards, and an ability
// you cannot see is an ability nobody presses. `no-touch` survives as a flag for the few
// places that still want to know (cursor, the key caps printed on the cards); `?pad=1` is
// kept so old harness URLs keep working.
if (!matchMedia('(pointer: coarse)').matches) document.body.classList.add('no-touch');

EDITOR = createEditor({
  pad: $('#pad'),
  stageOf: stageBox,
});
applyOpacity($('#pad'), loadOpacity());
$('#editOpacity').value = String(loadOpacity());

// `how` is which of the editor's three exits was taken. Save keeps the drag, cancel puts
// everything back the way it was on open, and neither leaves a key stuck down.
const setEditing = (on, how = 'save') => {
  if (on) EDITOR.start();
  else if (how === 'cancel') EDITOR.cancel();
  else EDITOR.stop();
  $('#editBar').classList.toggle('hidden', !on);
  $('#editOpacity').value = String(EDITOR.opacity);
  // Every finger and key, or one that was on an arrow when the editor opened stays in the
  // books and holds a key nobody is pressing.
  releaseAll();
};
// Reached from settings, the way football's is — one entry point, not a button in the way.
$('#editCtlBtn').onclick = () => { $('#tuner').classList.add('hidden'); setEditing(true); };
$('#editDone').onclick = () => setEditing(false, 'save');
$('#editCancel').onclick = () => setEditing(false, 'cancel');
$('#editReset').onclick = () => { EDITOR.reset(); $('#editOpacity').value = String(EDITOR.opacity); };
$('#editOpacity').oninput = (e) => EDITOR.setOpacity(+e.target.value);

// ═══════════════════════════════════════════════════════════════════════════
// FX — particles the sim asks for, drawn by the renderer
// ═══════════════════════════════════════════════════════════════════════════
const parts = [];
const fx = {
  trail(x, y, color, n = 2) {
    for (let i = 0; i < n; i++) {
      parts.push({ k: 'p', x, y, vx: (Math.random() - .5) * 90, vy: (Math.random() - .5) * 90,
        life: .38, t: 0, r: 4 + Math.random() * 6, color });
    }
  },
  shockwave(x, y, color) { parts.push({ k: 'w', x, y, life: .5, t: 0, color }); },
  grab(x, y, color) { parts.push({ k: 'g', x, y, life: 1.4, t: 0, color }); },
  hit(x, y, color, s = 1) {
    for (let i = 0; i < 4 * s; i++) {
      const a = Math.random() * Math.PI * 2;
      parts.push({ k: 'p', x, y, vx: Math.cos(a) * 190 * s, vy: Math.sin(a) * 190 * s,
        life: .26, t: 0, r: 3 + Math.random() * 4, color });
    }
  },
  // HS throws no confetti on a goal: the GOAL! letters are the whole celebration (drawReady).
  goal() {},
};

function stepParts(dt) {
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i];
    p.t += dt;
    if (p.t >= p.life) { parts.splice(i, 1); continue; }
    if (p.k === 'c' && p.stain && p.vy > 0 && p.y >= C.GROUND_Y) {
      // a drop that reaches the grass becomes a flat red spot for what is left of its second
      Object.assign(p, { k: 's', y: C.GROUND_Y + Math.random() * 10, t: 0, life: Math.max(0.15, p.life - p.t), vx: 0, vy: 0 });
      continue;
    }
    if (p.k === 'p' || p.k === 'c') {
      p.x += p.vx * dt; p.y += p.vy * dt;
      p.vy += (p.k === 'c' ? 900 : 260) * dt;
      p.vx *= .96;
    }
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// ONLINE — private room by 4-char code. The share link IS the invite.
// ═══════════════════════════════════════════════════════════════════════════
let ONLINE = false;
let NET = null;
let PIN_STAGE = null;

const shareLink = (code) => `${location.origin}/?room=${code}`;

function net() {
  if (NET) return NET;
  NET = createNet({
    onStatus: (st) => {
      document.body.dataset.net = st;
      if (st === 'offline' && ONLINE && running) AN.disconnect();
      if (st === 'online') $('#mpConn')?.classList.add('hidden');
    },
    onOnline: showOnline,
    onRoom: renderLobby,
    onStart: startOnlineMatch,
    onOver: () => { /* the local sim reaches full time too; endMatch already ran */ },
    onOpponentLeft: () => banner('היריב עזב — בוט נכנס', '#ffb800'),
    onOpen: () => { sendHello(); rejoinRoom(); },
    onLeague: (msg) => onLeague(msg),
    onError: (code, msg) => {
      // the arena could not take this player (no id yet / no starter): stop searching
      if ((code === 'no-id' || code === 'no-starter') && ARENA_UI.on) { ARENA_UI.hide(); MENU.toast('מתחברים…'); sendHello(); return; }
      // `stale`: the server runs a newer protocol than this cached page (see PROTOCOL in
      // shared/net.js). Nothing here can fix that, so say so and fetch the new build.
      if (code === 'stale') {
        $('#lobbyHint').textContent = 'גרסה חדשה — טוען מחדש…';
        setTimeout(() => location.reload(), 1000);
        return;
      }
      if (code === 'not-found') { roomNotFound(msg?.why); return; }
      $('#lobbyHint').textContent = {
        full: 'החדר מלא',
        'in-match': 'המשחק כבר התחיל',
        'no-codes': 'אין קודים פנויים, נסה שוב',
      }[code] || code;
    },
  });
  NET.connect();
  return NET;
}

// «🟢 N מחוברים עכשיו» — everyone with the game open, arcade and online alike.
let ONLINE_N = 0;
function showOnline(n) {
  ONLINE_N = n;
  for (const el of document.querySelectorAll('.online-count')) {
    el.textContent = n > 0 ? `🟢 ${n} מחוברים עכשיו` : '';
  }
}

function openLobby(mode, code) {
  const n = net();
  AN.modeEnter('online');
  show('lobby');
  $('#codeBox').classList.toggle('hidden', mode !== 'host');
  $('#joinBox').classList.toggle('hidden', mode === 'host');
  $('#roomCode').textContent = '····';
  $('#seats').innerHTML = '';
  $('#lobbyHint').textContent = mode === 'host' ? 'שלח את הקישור לחבר' : 'הכנס את הקוד שקיבלת';
  $('#readyBtn').disabled = true;
  $('#newRoomBtn').classList.add('hidden');
  FAILED_CODE = null;
  $('#mpConn').classList.toggle('hidden', n.connected);
  paintHead($('#connFace'), pick.me.rarity, pick.me.number, $('#connFace').clientWidth || 40);

  const go = () => {
    n.hello(pick.name || 'שחקן', pick.me, { id: DEVICE, starter: STARTER, saltiz: SALTIZ_TOKEN });
    if (mode === 'host') n.create();
    else if (code) n.join(code);
  };
  // The socket may still be opening on a cold start; queue the intent rather than dropping it.
  if (n.connected) go();
  else {
    $('#lobbyHint').textContent = 'מתחבר לשרת…';
    const t = setInterval(() => { if (n.connected) { clearInterval(t); go(); } }, 200);
    setTimeout(() => clearInterval(t), 60000);
  }
}

// A friend's room after the connection dropped (the phone went to the background to send the link): the
// server kept it (shared/rooms.js ROOM_GRACE_MS), so the lobby still on screen takes its seat back.
function rejoinRoom() {
  const r = NET?.room;
  if (!r?.code || r.phase !== 'lobby' || MENU.screen !== 'lobby' || ONLINE) return;
  NET.join(r.code);
}

// A JOIN THAT FOUND NO ROOM (2026-11-20): said once, plainly, and never sent again by itself. Before, the lobby kept
// the dead room, so the host's phone re-joined it on every return from the background, and every tap on JOIN with
// the same code went to the server again — one kid, many failures (live: 19 on a day of 3 lobby visits).
let FAILED_CODE = null;              // the code that just failed: JOIN with it again only repeats the message
const KEYBOARD_HE = { '/': 'Q', "'": 'W', 'ק': 'E', 'ר': 'R', 'א': 'T', 'ט': 'Y', 'ו': 'U', 'ן': 'I', 'ם': 'O', 'פ': 'P',
  'ש': 'A', 'ד': 'S', 'ג': 'D', 'כ': 'F', 'ע': 'G', 'י': 'H', 'ח': 'J', 'ל': 'K', 'ך': 'L',
  'ז': 'Z', 'ס': 'X', 'ב': 'C', 'ה': 'V', 'נ': 'B', 'מ': 'N', 'צ': 'M' };
const NOT_FOUND_MSG = {
  never: 'אין חדר עם הקוד הזה — בדקו את הקוד',
  closed: 'החדר הזה נסגר — פתחו חדר חדש',
  expired: 'החדר הזה נסגר — פתחו חדר חדש',
  retry: 'החדר הזה כבר לא קיים — פתחו חדר חדש',
};
function roomNotFound(why) {
  const code = NET?.room?.code || $('#codeInput').value.trim().toUpperCase();
  if (NET) NET.room = null;          // no rejoin of a room that is gone
  FAILED_CODE = code || null;
  const gone = why !== 'never';      // closed, expired, or an old page that sends no reason
  if (gone && !$('#codeBox').classList.contains('hidden')) $('#roomCode').textContent = '····';
  $('#seats').innerHTML = '';
  $('#readyBtn').disabled = true;
  $('#lobbyHint').textContent = NOT_FOUND_MSG[why] || NOT_FOUND_MSG.closed;
  $('#newRoomBtn').classList.toggle('hidden', !gone);
}
// The link's ?room= has done its job once the join is sent: a reload or a restored tab must not try it again.
function dropRoomParam() {
  try { const u = new URL(location.href); if (!u.searchParams.has('room')) return; u.searchParams.delete('room'); history.replaceState(history.state, '', u); } catch { /* keep the page */ }
}

function renderLobby(room) {
  $('#roomCode').textContent = room.code;
  $('#newRoomBtn').classList.add('hidden');
  FAILED_CODE = null;
  const seats = $('#seats');
  seats.innerHTML = '';
  for (let i = 0; i < 2; i++) {
    const m = room.members[i];
    const el = document.createElement('div');
    el.className = 'seat' + (m ? (m.ready ? ' ready' : '') : ' empty');
    el.innerHTML = `<div class="face"></div><div class="nm">${m ? m.name : 'ממתין…'}</div>
                    <div class="seat-st">${m ? (m.ready ? 'מוכן ✓' : 'בוחר') : ''}</div>`;
    if (m) paintHead(el.querySelector('.face'), m.card.rarity, m.card.number, 64);
    seats.appendChild(el);
  }
  $('#mpConn').classList.add('hidden');
  const full = room.members.length === 2;
  $('#readyBtn').disabled = !full;
  $('#lobbyHint').textContent = full ? 'שניכם כאן — לחצו מוכן' : 'שלח את הקישור לחבר';
}

// THE ARENA AGAINST THE CPU (server/league.js, 2026-10-11): played here, on the arcade's own loop —
// the same sim and bot, no network between your thumb and the match, so nothing lags or jumps. The
// server matched it and settles the score this reports at the end (endMatch → arenaLocal).
let ARENA_LOCAL = null;              // { you } while an arena match vs the CPU is played on the phone
function startArenaLocal(msg) {
  MODE = 'arena';
  ARENA_RES = null;
  ARCADE = null;
  const you = msg.you | 0;
  ARENA_LOCAL = { you };
  ARENA_UI.hide();
  STAGE = PIN_STAGE || (msg.arena && POOL.find((s) => s.id === msg.arena.stage)) || pickStage();
  beginLocal(msg.chars[you], msg.chars[1 - you], { duration: msg.duration }, createBot(msg.bot?.level ?? 2));
  if (Array.isArray(msg.testScore)) M.score = you ? [msg.testScore[1], msg.testScore[0]] : msg.testScore.slice(0, 2);   // the harnesses' TEST_SCORE
}
function startOnlineMatch(msg) {
  if (msg.local) { startArenaLocal(msg); return; }
  ARENA_LOCAL = null;
  ONLINE = true;
  // an arena match (server/league.js): on the arena's own stadium, and the trophies come after
  MODE = msg.arena ? 'arena' : 'online';
  ARENA_RES = null;
  if (msg.arena) ARENA_UI.hide();
  anMatchStart(msg.chars?.[NET.you] || pick.me);
  STAGE = PIN_STAGE || (msg.arena && POOL.find((s) => s.id === msg.arena.stage)) || pickStage();
  bgAt = -1e9;                        // new stage, so the baked backdrop is stale
  M = NET.match;
  parts.length = 0;
  last = performance.now();
  running = true;
  ARCADE = null;
  show('match');
  startBed();
  $('#over').classList.add('hidden');
  for (let i = 0; i < 2; i++) {
    $('#head' + i).className = 'head p' + i;
    $('#head' + i).dataset.card = '';
    $(`.gauge.g${i} .nm`).textContent = 'POWER';           // HS letters its bar POWER
  }
  resize();
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(frame);
}

$('#joinGo').onclick = () => {
  const code = $('#codeInput').value.trim().toUpperCase();
  if (code.length !== 4) return;
  if (code === FAILED_CODE) return;    // its message is still on screen
  $('#newRoomBtn').classList.add('hidden');
  net().join(code);
};
// a Hebrew keyboard types the letter on the same key (ש is A): the code is Latin, the kid's keyboard often is not
$('#codeInput').oninput = (e) => { e.target.value = [...e.target.value].map((ch) => KEYBOARD_HE[ch] || ch).join('').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 4); };
$('#newRoomBtn').onclick = () => openLobby('host');
$('#readyBtn').onclick = () => { net().ready(true); $('#readyBtn').disabled = true; $('#lobbyHint').textContent = 'ממתין ליריב…'; };
$('#lobbyBack').onclick = () => { net().leave(); MENU.openMenu(); };
$('#copyLink').onclick = async () => {
  const code = $('#roomCode').textContent;
  const txt = shareLink(code);
  const label = $('#copyLink b');
  try { await navigator.clipboard.writeText(txt); label.textContent = 'הועתק ✓'; }
  catch { $('#lobbyHint').textContent = txt; }
  setTimeout(() => (label.textContent = 'העתק קישור'), 1600);
};

// ═══════════════════════════════════════════════════════════════════════════
// MATCH
// ═══════════════════════════════════════════════════════════════════════════
let M = null, BOT = null, raf = 0, acc = 0, last = 0, running = false, paused = false, introT = 0;
// Where the match came from, and so where its buttons go: 'arcade' | 'practice' | 'online'.
let MODE = 'practice';

// The free match against the bot: your card, the יריב slot, the difficulty slider. Unchanged
// from before the arcade, and still what ?play=1 and the screenshot harnesses start.
function startMatch() {
  ARCADE = null;
  MODE = 'practice';
  STAGE = PIN_STAGE || pickStage();
  beginLocal(pick.me, pick.foe, {}, createBot(pick.level));
}

// THE TUTORIAL'S TWO MATCHES (tutorial.js). The drills: you alone on HS's day pitch, dropped in
// from the sky, no clock, no ball until a drill hands one out, and the other player parked off
// the pitch. The practice match: a short one against the easiest champion's bot, with a drawn
// champion's face (never your own card), one whose power the counter lesson can kick back.
function tutorialFoe() { return TUTR.foeFor(pick.me); }   // a champion whose power a kick blocks (shared/tutorial.js FOES)
function startTutorialDrills() {
  ARCADE = null;
  MODE = 'tutorial';
  STAGE = PIN_STAGE || HS_STAGES[0];
  beginLocal(pick.me, tutorialFoe(), { duration: 999 }, null);
  M.freeze = 0; M.phase = 'play'; M.banner = null; M.bannerT = 0; M.ballWait = 1e9; M.gaugeLead = 999;
  const p = M.players[0];
  p.x = C.W / 2; p.y = C.GROUND_Y - 560; p.vy = 0; p.onGround = false;
}
function startTutorialMatch() {
  const cfg = stageConfig(1, UPG.levelsOf(STATS, pick.me));
  ARCADE = null;
  MODE = 'tutorial';
  STAGE = PIN_STAGE || HS_STAGES[0];              // the drills' daytime stadium, not a night one (Idan)
  beginLocal(pick.me, tutorialFoe(), { ...cfg.matchOpts, duration: TUTR.MATCH_SECONDS }, createBot(0, Math.random, cfg.bot));
}
// The practice match is over: it pays the first upgrade (once — a replay pays nothing).
function tutorialResult(won, draw) {
  const gained = TUT.reward();
  addPoints(gained);
  countUp($('#ovReward'), 0, gained);
  countUp($('#ovTotal'), STATS.points - gained, STATS.points);
  TUT.result(won, draw);
}

// AN ARCADE STAGE. The same match on the same sim with the same controls — the differences are
// all data: who the opponent is (the stage's champion), how its bot plays (its stage on the
// ladder), and that both legendary cards fire their champion power instead of the power shot.
// A TOURNAMENT MATCH: your match this round, against its champion — the champion's own bot and
// powers, the same as meeting it in the arcade, but nothing on the arcade ladder changes.
function startTournamentMatch() {
  const ym = TOURNEY && TOUR.yourMatch(TOURNEY);
  if (!ym) return false;
  const cfg = stageConfig(ym.stage, UPG.levelsOf(STATS, TOURNEY.entrants[TOUR.YOU].card));   // (the card the tournament was entered with)
  ARCADE = null;
  MODE = 'tournament';
  STAGE = PIN_STAGE || HS_STAGES[cfg.champ.arena % HS_STAGES.length];
  beginLocal(TOURNEY.entrants[TOUR.YOU].card, cfg.champ.card, cfg.matchOpts, createBot(0, Math.random, cfg.bot));
  return true;
}
// Your tournament match is over: into the bracket, paid for, saved; the result says how far.
function tournamentResult(won, score) {
  const r = TOUR.recordMatch(TOURNEY, won, score);
  TOURNEY = r.t;
  TOUR.saveTournament(STORE, TOURNEY);
  addPoints(r.prize);
  countUp($('#ovReward'), 0, r.prize);
  countUp($('#ovTotal'), STATS.points - r.prize, STATS.points);
  const news = $('#ovNews');
  const done = TOUR.reached(TOURNEY, TOUR.YOU);
  news.textContent = r.champion ? '🏆 זכיתם בטורניר!' : won ? `עליתם ל${TOUR.ROUNDS[done]}!` : `הודחתם ב${TOUR.ROUNDS[done]}`;
  news.classList.remove('hidden');
}

function startArcadeStage(n) {
  if (!ARC.canStart(PROG, n)) return false;          // a locked stage does not start. Ever.
  const cfg = stageConfig(n, UPG.levelsOf(STATS, pick.me));
  ARCADE = { stage: n };
  MODE = 'arcade';
  ARC_SEL = n;
  // Each champion has a home ground, drawn from HS's stadiums in turn — the same ones a free
  // match rolls (Idan: the arcade was on the old backdrops).
  STAGE = PIN_STAGE || HS_STAGES[cfg.champ.arena % HS_STAGES.length];
  beginLocal(pick.me, cfg.champ.card, cfg.matchOpts, createBot(0, Math.random, cfg.bot));
  return true;
}

function beginLocal(me, foe, opts, bot) {
  ONLINE = false;
  bgAt = -1e9;                        // new stage, so the baked backdrop is stale
  M = createMatch(me, foe, opts);
  BOT = bot;
  if (bot) anMatchStart(me);            // not the tutorial's drills: no opponent, no end
  parts.length = 0;
  acc = 0; last = performance.now(); running = true;
  startIntro();
  vsSlack = 0; for (const k in tapped) delete tapped[k];   // nothing carried in from the menus

  show('match');
  $('#over').classList.add('hidden');

  for (let i = 0; i < 2; i++) {
    const el = $('#head' + i);
    el.className = 'head p' + i;
    el.dataset.card = '';
    $(`.gauge.g${i} .nm`).textContent = 'POWER';           // HS letters its bar POWER
  }
  resize();
  playEvent('whistle');
  startBed();                        // HS's music and crowd under the match
  cancelAnimationFrame(raf);
  raf = requestAnimationFrame(frame);
}

// What a player's power shot is called (its champion's theme, or its family's name).

// HS's RESULT (M4 90-93 s): RESULT, then YOU WIN / YOU LOSE spelled out a letter at a time over
// the two heads and the score, the points it paid and the total, and one button — NEXT MATCH
// after a win, NEXT after a loss — back to Player Select. Online keeps two: play again (the
// room) and leave. `forfeit`: GIVE UP from the pause menu, a loss whatever the score.
// ANALYTICS' VIEW OF A MATCH (analytics.js): its start, its one end, the score from your side.
const myScore = () => { if (!M) return null; const me = ONLINE ? (NET?.you ?? 0) : 0; return [M.score[me], M.score[1 - me]]; };
let AN_PENDING = null;                   // an arena match over, its trophies not back from the server yet
function anMatchStart(me) {
  const arena = MODE === 'arena';
  AN_PENDING = null;
  AN.matchStart({ mode: MODE, me, trophies: PROFILE?.trophies, oppTrophies: arena ? FOUND_OPP : undefined, vsCpu: arena ? !!ARENA_LOCAL : undefined });
}
// the final whistle: every mode knows its result now except the arena, whose trophies the server sends
function anMatchOver(result, score) {
  AN.matchOver();
  if (MODE !== 'arena') { AN.matchEnd({ result, score }); return; }
  const p = AN_PENDING = { score };
  if (ARENA_RES) anArenaEnd(ARENA_RES);
  else setTimeout(() => { if (AN_PENDING === p) { AN_PENDING = null; AN.matchEnd({ result, score }); } }, 8000);   // no answer: the end without trophies
}
function anArenaEnd(res) {
  if (!AN_PENDING) return;
  AN.matchEnd({ result: res.result, score: AN_PENDING.score, trophyDelta: res.delta, trophies: res.trophies, ranked: !res.practice });
  AN_PENDING = null;
}
let NEXT_SELECT = null;                  // the stage Player Select reopens on (arcade)
function endMatch({ forfeit = false } = {}) {
  running = false;
  if (MODE !== 'tutorial') { try { STORE?.setItem(PLAYED_KEY, '1'); } catch { /* private mode */ } }   // a real match played: the team's cards may come
  stopBed();
  const [a, b] = M.score;
  const me = ONLINE ? (NET?.you ?? 0) : 0;
  const mine = M.score[me], theirs = M.score[1 - me];
  let draw = !forfeit && mine === theirs;
  let iWon = !forfeit && mine > theirs;
  // the arena vs the CPU, played here: the server settles the score this reports (in its seat order)
  if (MODE === 'arena' && ARENA_LOCAL && !forfeit) {
    NET?.league('arenaLocal', { score: ARENA_LOCAL.you ? [b, a] : [a, b] });
    // no answer (the connection dropped mid-match: the server already called it): no "…" for ever
    const which = M;
    setTimeout(() => { if (MODE === 'arena' && !ARENA_RES && M === which) ARENA_UI.clearResult($('#over .ov-panel')); }, 6000);
  }
  // the arena: the server's result is the result (it also knows who left)
  if (MODE === 'arena' && ARENA_RES) { iWon = ARENA_RES.result === 'win'; draw = ARENA_RES.result === 'draw'; }
  anMatchOver(forfeit ? 'loss' : draw ? 'draw' : iWon ? 'win' : 'loss', [mine, theirs]);
  // HS M3 92.6 s: the scores in gold either side of a gold VS, on the panel
  $('#overScore').innerHTML = `<b class="gold">${a}</b><b class="gold ov-vs">VS</b><b class="gold">${b}</b>`;
  const word = draw ? 'DRAW' : iWon ? 'WIN' : 'LOSE';
  $('#ovSpell').className = 'ov-spell ' + (draw ? 'draw' : iWon ? 'win' : 'lose');
  $('#ovSpell').innerHTML = (draw ? '' : '<small>YOU</small>') +
    '<em>' + [...word].map((c, k) => `<span style="animation-delay:${0.35 + k * 0.1}s">${c}</span>`).join('') + '</em>';
  $('#ovNews').classList.add('hidden');
  $('#ovPts').classList.toggle('hidden', MODE !== 'arcade' && MODE !== 'tournament' && MODE !== 'tutorial');
  NEXT_SELECT = null;
  if (ARCADE) arcadeResult(iWon, [mine, theirs]);
  else if (MODE === 'tournament' && TOURNEY) tournamentResult(iWon, [mine, theirs]);
  else if (MODE === 'tutorial') tutorialResult(iWon, draw);
  const plan = MODE === 'tutorial' ? { buttons: [{ id: 'play', label: 'שחק!' }], select: null }
    : MODE === 'arena' ? { buttons: [{ id: 'again', label: 'עוד קרב!' }, { id: 'leave', label: 'בית' }], select: null }
    : MN.afterResult({ mode: MODE, won: iWon, stage: ARCADE?.stage || 1, last: ARC.STAGE_COUNT });
  if (MODE === 'arena') ARENA_UI.resultInto($('#over .ov-panel'), ARENA_RES);
  else ARENA_UI.clearResult($('#over .ov-panel'));
  if (plan.select) NEXT_SELECT = plan.select;
  $('#again').innerHTML = `<b>${plan.buttons[0].label}</b>`;
  $('#back').classList.toggle('hidden', plan.buttons.length < 2);
  $('.ov-btns').classList.toggle('lost', MODE !== 'online' && MODE !== 'arena' && !iWon && !draw);   // HS: NEXT bottom-right after a loss
  if (plan.buttons[1]) $('#back').innerHTML = `<b>${plan.buttons[1].label}</b>`;
  const over = $('#over');
  over.classList.remove('out');
  over.classList.remove('hidden');
  // The two heads either side of the score, the loser greyed (HS turns it to char). No rarity or
  // tier under them (Idan, 2026-10-08).
  for (let i = 0; i < 2; i++) {
    const el = $('#ovFace' + i), won = M.score[i] > M.score[1 - i], { rarity, number } = M.players[i].char;
    el.classList.toggle('char-face', !!characterFor(rarity, number));   // a character portrait is bigger (style.css): measure it at that size
    paintHead(el, rarity, number, el.clientWidth || 84, { expr: 'normal', flip: i === 1, fill: 1 });
    const lost = forfeit ? i === me : (!won && a !== b);
    el.classList.toggle('lost', lost);
    el.parentElement.classList.toggle('lost', lost);
  }
}

// A stage was won or lost: record it (with its score, for Player Select's pill), pay for it,
// and say what it unlocked.
function arcadeResult(won, score) {
  const n = ARCADE.stage;
  const r = ARC.recordResult(PROG, n, won, score);
  if (r.accepted) { PROG = r.prog; ARC.saveProgress(STORE, PROG); }
  if (r.unlocked) AN.unlock('arcade_stage', `stage_${r.unlocked}`, r.unlocked);
  // Arcade Points: a win over champion n pays 100 × n, a loss nothing (and only a real stage pays).
  const pay = r.accepted ? UPG.award(STATS, n, won) : { st: STATS, gained: 0 };
  if (pay.gained) { STATS = pay.st; UPG.saveStats(STORE, STATS); }
  countUp($('#ovReward'), 0, pay.gained);
  countUp($('#ovTotal'), STATS.points - pay.gained, STATS.points);
  const news = $('#ovNews');
  if (won && n === ARC.STAGE_COUNT) news.textContent = '🏆 ניצחתם את כל 45 האלופים!';
  else if (r.unlocked) news.textContent = `🔓 שלב ${r.unlocked} נפתח · ${championForStage(r.unlocked).title}`;
  else news.textContent = '';
  news.classList.toggle('hidden', !news.textContent);
  ARCADE.next = won && n < ARC.STAGE_COUNT ? n + 1 : n;
  ARC_SEL = ARCADE.next;
}
// A number that counts up to its value (the points on the result), as HS's do.
function countUp(el, from, to) {
  const fmt = (v) => Math.round(v).toLocaleString('en-US');
  if (from === to || matchMedia('(prefers-reduced-motion: reduce)').matches) { el.textContent = fmt(to); return; }
  const t0 = performance.now() + 600;              // after the panel is up and YOU WIN is spelled
  const tick = (t) => {
    const k = Math.max(0, Math.min(1, (t - t0) / 700));
    el.textContent = fmt(from + (to - from) * (1 - (1 - k) ** 3));
    if (k < 1) requestAnimationFrame(tick);
  };
  el.textContent = fmt(from);
  requestAnimationFrame(tick);
}

function stopMatchLoop() {
  if (paused) { paused = false; $('#pause').classList.add('hidden'); }
  stopBed();
  running = false;
  cancelAnimationFrame(raf);
}
// NEXT MATCH / NEXT: back to Player Select, through a quick fade (HS M4 92 s). Online: back to
// the room, which the server has already reset to the lobby.
$('#again').onclick = () => {
  // the tutorial's result goes on to the shop, where its first upgrade is bought
  if (MODE === 'tutorial') { $('#over').classList.add('out'); setTimeout(() => { stopMatchLoop(); $('#over').classList.add('hidden'); TUT.toPlay(); }, 260); return; }
  if (MODE === 'online') { stopMatchLoop(); show('lobby'); if (NET?.room) renderLobby(NET.room); return; }
  // the arena: another battle, straight away (the home screen under the search)
  if (MODE === 'arena') {
    $('#over').classList.add('out');
    setTimeout(() => { stopMatchLoop(); $('#over').classList.add('hidden'); ONLINE = false; PLAY_AGAIN = true; MENU.openMenu(); PLAY_AGAIN = false; playArena(); }, 260);
    return;
  }
  const mode = MODE === 'arcade' ? 'arcade' : 'practice', stage = NEXT_SELECT, toBracket = MODE === 'tournament';
  $('#over').classList.add('out');
  setTimeout(() => {
    stopMatchLoop();
    ARCADE = null;
    if (toBracket) MENU.openBracket();       // the round just played draws itself in
    else MENU.openSelect(mode, { stage });
  }, 260);
};
// ---- fullscreen, landscape (HS is both) -----------------------------------------
// On the first touch of a match, a phone goes fullscreen and (where the browser allows it,
// Android) locks landscape. iOS Safari refuses both from a page; the manifest covers a home-
// screen install there, and the rotate card covers the rest.
addEventListener('pointerdown', () => {
  if (!running || !matchMedia('(pointer: coarse)').matches || document.fullscreenElement) return;
  const el = document.documentElement;
  if (!el.requestFullscreen) return;
  el.requestFullscreen({ navigationUI: 'hide' }).then(() => screen.orientation?.lock?.('landscape')).catch(() => {});
}, { passive: true });

// ---- the VS intro ---------------------------------------------------------------
// HS M16 (with nothing touched): band 0.3 s, heads 0.3 s, the VS, then "TOUCH TO KICK OFF" under
// it — about 2 s in all. A tap cuts it short (M2: 1.25 s).
const VS_INTRO = 2.0, VS_SKIP = 0.22;
function startIntro() {
  if (ONLINE || window.SIM_HOLD || MODE === 'tutorial' || MODE === 'arena' || new URLSearchParams(location.search).has('nointro')) return;
  const vs = $('#vs');
  vs.classList.remove('hidden', 'skip');
  const paintVs = () => {
    for (let i = 0; i < 2; i++) {
      const el = $('#vsFace' + i), { rarity, number } = M.players[i].char;
      el.classList.toggle('char-face', !!characterFor(rarity, number));
      paintHead(el, rarity, number, el.clientWidth || 150, { expr: 'normal', flip: i === 1, h: el.clientHeight || undefined, fill: 0.92 });
    }
  };
  // painted now and again once laid out: before its first frame the screen can measure 0, and a
  // face painted at the 150px fallback sat small and off centre in its box (cut off on a phone)
  paintVs(); requestAnimationFrame(() => requestAnimationFrame(paintVs));
  vs.style.animation = 'none'; void vs.offsetWidth; vs.style.animation = '';   // restart the CSS
  introT = VS_INTRO;
}
// TOUCH TO KICK OFF: a tap (or Enter / Space) during the VS lets the match start now.
function skipIntro() {
  if (!(introT > VS_SKIP) || VS_INTRO - introT < 0.35) return;   // not the tap that pressed PLAY
  introT = VS_SKIP;
  $('#vs').classList.add('skip');
}
addEventListener('pointerdown', () => { if (running) skipIntro(); });
addEventListener('keydown', (e) => { if (running && (e.code === 'Enter' || e.code === 'Space' || e.code === 'NumpadEnter')) skipIntro(); });

// ---- pause (HS: the gold II, top right) ---------------------------------------
function setPaused(on) {
  paused = on;
  $('#pause').classList.toggle('hidden', !on);
  $('#pause').classList.remove('closing');
  if (on) MENU.syncSound();
  if (on) { releaseAll(); stopBed(); playEvent('pause'); }   // HS pips the whistle on pause (Pause2.ogg)
  else { acc = 0; last = performance.now(); startBed(); }
}
$('#pauseBtn').onclick = () => { if (running) setPaused(true); };
// The pause's pills slide back out before the match (or the menu) comes back — HS M16 25.75 s.
function closePause(then) {
  const p = $('#pause');
  if (p.classList.contains('hidden')) { then(); return; }
  p.classList.add('closing');
  setTimeout(() => { p.classList.remove('closing'); then(); }, 180);
}
$('#resume').onclick = () => closePause(() => setPaused(false));
// HS's pause keeps SOUND, MUSIC and How to on its left (the pitch stays clear of them)
$('#pSnd').onclick = () => { setSfxEnabled(!audioEnabled()); saveAudio(); MENU.syncSound(); };
$('#pMus').onclick = () => { setMusicEnabled(!musicEnabled()); saveAudio(); MENU.syncSound(); };
$('#pHow').onclick = () => MENU.openHowTo('pause');
// GIVE UP: the match is lost, there and then (HS: "Give up … will give your opponent a Win"),
// and — HS M16 25.75 s — no result screen: the pills slide away and Player Select is back.
// Online it is leaving the room; the server hands the friend a bot.
$('#pGive').onclick = () => closePause(() => {
  AN.matchQuit(myScore());
  if (MODE === 'online' || MODE === 'arena') { toMenu(); return; }     // the arena: the server scores it lost
  // a tournament given up is a match lost: out, and back to the bracket to see who won it
  if (MODE === 'tournament' && TOURNEY) {
    TOURNEY = TOUR.recordMatch(TOURNEY, false, [M.score[0], M.score[1]]).t;
    TOUR.saveTournament(STORE, TOURNEY);
    stopMatchLoop();
    MENU.openBracket();
    return;
  }
  if (ARCADE) {
    const r = ARC.recordResult(PROG, ARCADE.stage, false, [M.score[0], M.score[1]]);
    if (r.accepted) { PROG = r.prog; ARC.saveProgress(STORE, PROG); }
  }
  const mode = MODE === 'arcade' ? 'arcade' : 'practice', stage = ARCADE?.stage;
  stopMatchLoop();
  ARCADE = null;
  MENU.openSelect(mode, { stage });
});addEventListener('keydown', (e) => { if (e.key === 'Escape' && running && !TUT.on) { if (paused) closePause(() => setPaused(false)); else setPaused(true); } });
// A phone that takes a call or leaves the app comes back to the pause menu, not a lost match.
document.addEventListener('visibilitychange', () => { if (document.hidden && running && !ONLINE) setPaused(true); });
// The tuner is a developer's tool: ?dev=1 shows it. HS has nothing like it.
$('#gear').hidden = !new URLSearchParams(location.search).has('dev');
// ?dev=1 also shows a FRAME METER (top left): fps, the worst frames and how many ran long, the
// screen's pixel density and how many megapixels of canvas are drawn — what to read off a real
// phone when the game "does not move smoothly" (a friend's playtest, 2026-10-01). It only reads.
if (new URLSearchParams(location.search).has('dev')) {
  const el = document.createElement('pre');
  el.style.cssText = 'position:fixed;left:4px;top:4px;z-index:99;margin:0;padding:3px 5px;font:10px/1.3 monospace;color:#0f0;background:#000a;pointer-events:none;white-space:pre';
  document.body.appendChild(el);
  const iv = [];
  let lastT = 0;
  const tick = (t) => { if (lastT) iv.push(t - lastT); lastT = t; requestAnimationFrame(tick); };
  requestAnimationFrame(tick);
  setInterval(() => {
    if (!iv.length) return;
    const a = iv.splice(0).sort((x, y) => x - y), n = a.length, mean = a.reduce((x, y) => x + y, 0) / n;
    const mp = [...document.querySelectorAll('canvas')].reduce((x, c) => x + c.width * c.height, 0) / 1e6;
    el.textContent = `${(1000 / mean).toFixed(0)} fps  p95 ${a[Math.floor(n * 0.95)].toFixed(1)} ms  max ${a[n - 1].toFixed(0)} ms\n` +
      `long (>20 ms) ${a.filter((x) => x > 20).length}/${n}  dpr ${devicePixelRatio}  canvas ${mp.toFixed(1)} MP`;
  }, 1000);
}

// TITLE (pause) and leave (online result): to the main menu — HS M15, TITLE lands on the menu.
function toMenu() {
  if (running) AN.matchQuit(myScore());    // TITLE from the pause; a match already over is not a quit
  stopMatchLoop();
  // Online, leaving the result (or quitting) leaves the room too, or the friend waits forever.
  if (MODE === 'online' || MODE === 'arena') { net().leave(); ONLINE = false; }
  // Leaving an arcade match early records nothing: a quit is neither a win nor a loss (GIVE UP is).
  ARCADE = null;
  MENU.openMenu();
}
$('#back').onclick = toMenu;
$('#quit').onclick = () => closePause(toMenu);
// ---- banner ----------------------------------------------------------------
let bannerT = 0;
// WHO PLAYED WHAT. A card was the loudest thing a player could do and it happened in silence:
// your own button greyed out, and your opponent got no signal at all that the reason they were
// suddenly heavy was a card and not the game. Every use now says so.
//
// Capped at three on screen: two players spamming a hand can produce four in a second, and a
// stack that tall covers the crossbar.
function callout({ player, name, label, color }) {
  const box = $('#callouts');
  if (!box) return;
  while (box.children.length >= 3) box.firstElementChild.remove();
  const el = document.createElement('div');
  el.className = `callout p${player}`;
  el.style.setProperty('--cc', color);
  const who = ONLINE
    ? (player === (NET.you ?? 0) ? 'אתה' : 'היריב')
    : (player === 0 ? (pick.name || 'אתה') : 'היריב');
  el.innerHTML = `<span class="who"></span><span class="what"></span><span class="spark">✦</span>`;
  el.querySelector('.who').textContent = who;
  el.querySelector('.what').textContent = label || name;
  box.appendChild(el);
  setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 320); }, 1500);
}

function banner(text, color) {
  const el = $('#banner');
  el.textContent = text;
  el.style.color = color;
  el.classList.remove('show');
  void el.offsetWidth;                       // restart the animation
  el.classList.add('show');
  bannerT = 1.1;
}

// Last 200 sim events, newest last. Cheap, and the only way to answer "what just happened?"
// after the fact — a power shot that scores is gone from the ball by the next frame.
const EVENT_LOG = [];
// THE NEAR MISS, which the sim has no event for: a ball flying hard at a goal mouth (or ringing
// off the frame) that is then going away again with no goal scored gets the crowd's "ohhh".
let CHANCE = null, CHANCE_QUIET = 0;
function chanceNear(post = false) {
  if (M.phase !== 'play') return;
  const b = M.ball, top = C.GROUND_Y - C.GOAL_H;
  for (const left of [true, false]) {
    const dx = left ? b.x - C.GOAL_W : C.W - C.GOAL_W - b.x;   // how far out of the mouth
    const toward = left ? -b.vx : b.vx;
    if (dx < (post ? 60 : 130) && dx > -C.GOAL_W && b.y > top - 80 && (post || toward > 280)) { CHANCE = { left, t: M.t }; return; }
  }
}
function watchChance() {
  if (M.phase !== 'play') { CHANCE = null; return; }
  if (!CHANCE) { chanceNear(); return; }
  const b = M.ball, dx = CHANCE.left ? b.x - C.GOAL_W : C.W - C.GOAL_W - b.x;
  const away = CHANCE.left ? b.vx > 60 : b.vx < -60;
  if ((away && dx > 50) || dx > 200 || M.t - CHANCE.t > 1.6) {
    CHANCE = null;
    if (M.t >= CHANCE_QUIET) { playEvent('nearMiss'); CHANCE_QUIET = M.t + 3; }
  }
}
function drainEvents() {
  for (const e of M.events) {
    TUT.event(e);
    EVENT_LOG.push({ ...e, t: +M.t.toFixed(2) });
    if (EVENT_LOG.length > 200) EVENT_LOG.shift();
    // The sim's event names ARE the sound names, so a new event gets audio for free and a
    // missing one is silently ignored rather than throwing mid-frame.
    // a goal cheers or groans by WHO scored: yours "GOAAAL", theirs "awww"
    const you = ONLINE ? NET.you : 0;
    playEvent(e.type === 'strike' ? (e.head ? 'head' : 'kick') : e.type === 'goal' && e.player !== you ? 'goalAgainst' : e.type, e);
    if (e.type === 'goal') CHANCE = null;
    else if (e.type === 'post') chanceNear(true);
    VFXR.onEvent(e);
    // NO WORDS FOR A POWER SHOT. Head Soccer puts no text on the press, the cut-in, the shot, a
    // block or a counter (docs/HS-POWER-SHOTS.md §2) — the picture says it (champ-vfx.js). The
    // GOAL! banner is the sim's (drawReady).
    // A TACKLE shows nothing but the knock itself: HS puts no ring and no word on a boot to the
    // shins (HS-GAP-AUDIT U12). The HURT below is its only picture.
    // HURT (the knockout's every-fifth kick, kickDamage in sim.js): HS throws a spray of red
    // drops up off the head (M4 116.9 s, 119.3 s) and the face bruises a tier (drawHeads). They
    // land as red spots on the grass and are all gone within a second of the hit (M4 119.6–120.4 s).
    // A kick on a player already knocked out (e.ko, the slide) throws them too.
    // (a power shot's hit throws its own droplets — champ-vfx — and only lends the bruise)
    if ((e.type === 'hurt' && !e.power) || (e.type === 'tackle' && e.ko)) {
      const p = M.players[e.type === 'hurt' ? e.player : e.on];
      if (p) {
        const hy = headY(p) - headR(M, p) * 0.5;
        for (let i = 0; i < 9; i++) {
          parts.push({ k: 'c', x: p.x, y: hy, vx: (Math.random() - 0.5) * 300 - p.side * 90,
            vy: -220 - Math.random() * 220, life: 0.9, t: 0, r: 2.5 + Math.random() * 3, color: '#e0202a', stain: true });
        }
      }
    }
    else if (e.type === 'golden') banner('מוות פתאומי', '#ffb800');
    else if (e.type === 'fulltime') { playEvent(e.winner === (ONLINE ? NET.you : 0) ? 'win' : 'lose'); endMatch(); }
    else if (e.type === 'ballReset') playEvent('reset');
  }
  M.events.length = 0;
  watchChance();
}

// A full-screen flash on a special. Two frames of white is most of what sells an impact in
// a fighting game, and it costs nothing.
let flashT = 0, flashCol = '#fff', flashLife = 0.2;
function flash(col, life) { flashT = life; flashLife = life; flashCol = col; }

// ---- loop ------------------------------------------------------------------
// VSYNC SNAP. The sim ticks at exactly 60Hz and the screen refreshes at ~60 (or 120), so the
// fixed-step accumulator sits at a constant phase — unless the frame timestamps jitter. Safari
// coarsens them to 1ms (16, 17, 17, 16…), and whenever that phase sits within a jitter of a tick
// boundary the loop runs 0 steps on one frame and 2 on the next: the same picture twice, then a
// jump. Modelled with 1ms-quantised stamps that is ~50 such hitches a minute at 60Hz and ~170 at
// 120Hz (headless Chrome on main showed 77 in 15s); snapped, ~1. A frame within 4ms of a whole
// number of ticks (or half a tick, for 120Hz) counts as exactly that. What the snap takes away
// is kept in `vsSlack` and paid back once it reaches half a tick, so the clock never drifts —
// the jitter cancels out by itself, and only a real refresh rate that is not 60 costs a step.
let vsSlack = 0;
function vsyncDt(dt) {
  for (const k of [0.5, 1, 2, 3]) {
    const q = C.TICK * k;
    if (Math.abs(dt - q) < Math.min(0.004, q / 4)) { vsSlack += dt - q; dt = q; break; }
  }
  if (Math.abs(vsSlack) >= C.TICK / 2) { dt = Math.max(0, dt + vsSlack); vsSlack = 0; }
  return dt;
}

function frame(now) {
  raf = requestAnimationFrame(frame);
  const dt = Math.min(0.25, (now - last) / 1000);
  last = now;
  if (!M) return;

  // Paused offline stops the sim; online it cannot (the other player plays on), so the menu
  // is only a way out there.
  // THE VS INTRO (HS: ~1.5 s of both heads and a gold VS on a red streak before KICK OFF): the
  // match waits under it, offline only.
  if (introT > 0) { introT -= dt; if (introT <= 0) { introT = 0; $('#vs').classList.add('hidden'); last = now; } }
  if (running && !(paused && !ONLINE) && !(introT > 0) && !TUT.hold) {
    const simDt = vsyncDt(dt);
    if (ONLINE) {
      // The net module owns the tick clock online: it has to replay from whatever tick a
      // snapshot lands on, so a second accumulator here would fight it.
      const m = NET.advance(simDt, tickInput, fx);
      if (m) { M = m; drainEvents(); }
    } else {
      acc += simDt;
      // window.SIM_HOLD: a screenshot harness steps the match itself (_vfx-shots.mjs).
      if (window.SIM_HOLD) acc = 0;
      let guard = 0;
      while (acc >= C.TICK && guard++ < 8) {
        // ?solo=1 (or window.BOT_OFF) leaves the opponent standing still. It exists for two
      // reasons: practising a shot without being harassed, and making the screenshot
      // harness deterministic — every probe there was racing a bot that could score,
      // freeze the match and reset positions between one await and the next.
      const foe = window.BOT_OFF || TUT.solo || !BOT ? {} : TUT.foeInput(botInput(BOT, M, 1, C.TICK), M);   // (no bot: the tutorial's drills)
        step(M, [TUT.mask(tickInput()), foe], C.TICK, fx);
        TUT.afterStep(M);
        acc -= C.TICK;
        drainEvents();
        if (!running) break;
      }
    }
  }
  stepParts(dt);
  VFXR.bind(M);
  VFXR.update(dt);
  if (bannerT > 0) bannerT -= dt;
  if (flashT > 0) flashT -= dt;
  // SMOOTH BETWEEN TICKS: the sim runs at 60 Hz, a 90/120/144 Hz screen draws in between. Drawn
  // at the tick's own positions the picture holds a frame then jumps; carried on along its own
  // velocity for the `acc` not yet simulated, it moves on every refresh — forward only, and no
  // added lag (interpolating back from the last tick costs a tick). At 60 Hz `acc` is ~0 and this
  // draws the tick exactly. Offline only: the net module owns the clock online.
  const lerped = running && !paused && (ONLINE ? netSmoothIn(dt) : lerpIn(acc));
  draw();
  window.ON_FRAME?.(M, dt, now);            // a harness reads what was just drawn (_net-feel.mjs)
  syncHud();
  if (lerped) lerpOut();
}

// The real positions while a frame is drawn a fraction of a tick ahead.
let REAL = null;
const bodies = () => (M ? [M.ball, ...M.players] : []);
function lerpIn(ahead) {
  // nothing moves under a hit-stop, a freeze, or before the ball is back in
  if (!(ahead > 1e-4 && ahead < C.TICK) || M.hitStop > 0 || M.freeze > 0 || M.phase !== 'play') return false;
  const bs = bodies();
  REAL = bs.map((o) => [o.x, o.y]);
  for (const o of bs) {
    if (o === M.ball && M.ballWait > 0) continue;
    const dy = o.onGround ? 0 : (o.vy || 0) * ahead;       // a body on the grass stays on it
    o.x += (o.vx || 0) * ahead; o.y += dy;
    // never carried through the grass or a wall it is about to bounce off
    const rr = o === M.ball ? (o.r || C.BALL_R) : 0;
    if (o.y > C.GROUND_Y - rr) o.y = C.GROUND_Y - rr;
    if (o === M.ball) o.x = Math.max(rr, Math.min(C.W - rr, o.x));
  }
  return true;
}
function lerpOut() { bodies().forEach((o, i) => { [o.x, o.y] = REAL[i]; }); REAL = null; }
// ONLINE, drawn as smoothly as the arcade (2026-10-09): the same fraction-of-a-tick lead, and every
// snapshot's correction (net.js net.vis) glided out instead of jumped.
// THE GLIDE IS A SPRING (2026-10-11): an offset that decayed exponentially moved fastest the frame a
// correction landed — the other player visibly popped. Now each body's offset is eased out by a
// critically damped spring (Unity's SmoothDamp): a new correction leaves the drawn body where it was
// AND moving as it was, then it curves in, with no kink in its speed. Your own player settles fast
// (it is your thumb), the ball a little slower, the other player slowest (its moves are the guesses).
const SMOOTH = { you: 0.05, ball: 0.07, opp: 0.11 };     // s: roughly how long a correction takes to settle
function smoothDamp(v, k, T, dt) {                     // v[k] the offset, v[k + 2] its speed; eased to 0
  const w = 2 / T, x = w * dt, e = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x);
  const c = v[k], t = ((v[k + 2] || 0) + w * c) * dt;
  v[k + 2] = ((v[k + 2] || 0) - w * t) * e;
  v[k] = (c + t) * e;
}
function netSmoothIn(dt) {
  if (!M || !NET?.vis) return false;
  const you = NET.you ?? 0, S = window.NET_SMOOTH || SMOOTH;
  NET.vis.forEach((v, i) => {
    const T = i === 0 ? S.ball : i - 1 === you ? S.you : S.opp;
    smoothDamp(v, 0, T, dt); smoothDamp(v, 1, T, dt);
    if (Math.abs(v[0]) < 0.05 && Math.abs(v[1]) < 0.05 && Math.abs(v[2] || 0) < 1 && Math.abs(v[3] || 0) < 1) { v[0] = v[1] = 0; v[2] = v[3] = 0; }
  });
  const ahead = lerpIn(NET.acc);                // the tick lead (it saves REAL)
  if (!ahead) REAL = bodies().map((o) => [o.x, o.y]);
  bodies().forEach((o, i) => {
    const v = NET.vis[i];
    if (!v || (o === M.ball && M.ballWait > 0)) return;
    o.x += v[0]; o.y += v[1];
    const rr = o === M.ball ? (o.r || C.BALL_R) : 0;
    if (o.y > C.GROUND_Y - rr) o.y = C.GROUND_Y - rr;
  });
  return true;
}

// ═══════════════════════════════════════════════════════════════════════════
// RENDER
// ═══════════════════════════════════════════════════════════════════════════
const cv = $('#cv');
const ctx = cv.getContext('2d');
// The layer above the DOM heads. Same size, same transform, same pixel grid as `cv` — it is
// the same picture, and anything drawn on it has to land on the same texels. See drawHeadNet.
const cvNet = $('#cvnet');
const ctxNet = cvNet.getContext('2d');
// The power effects' own layers, under and over the heads, at the screen's own resolution
// (champ-vfx.js useLayers): a soft glow upscaled 2x pixelated is a staircase.
const cvFx0 = $('#cvfx0'), cvFx1 = $('#cvfx1');
const ctxFx0 = cvFx0 && cvFx0.getContext('2d'), ctxFx1 = cvFx1 && cvFx1.getContext('2d');
// The characters' bodies, at the screen's own resolution too, between the pitch and the heads
// (body-art.js): painted sprites, not pitch texels. Without it they go on the pitch as before.
const cvBody = $('#cvbody'), ctxBody = cvBody && cvBody.getContext('2d');
if (ctxFx0 && ctxFx1) VFXR.useLayers(true);
let pitchBlurPx = 0;                 // the CSS blur on #cv under a cut-in (VFXR.pitchBlur)
// SC is world units -> CSS px. OX/OY are where world (0,0) lands inside the stage, and they
// are NOT always zero: the canvas is COVER-fitted on a wide screen, so it hangs off the top.
// Anything that positions a DOM node over the pitch must go through all three — the heads are
// DOM nodes, and a head placed with SC alone drifts by exactly the crop.
let SC = 1, OX = 0, OY = 0, crowd = [];

// World px per canvas pixel. It was a fixed 2 (half-res, upscaled hard: the 16-bit look). Head
// Soccer is smooth painted HD, so the pitch now renders at the screen's own resolution (capped at
// 2x, like the effect layers) — set on every resize.
let PIXEL = 1;

// HOW MUCH SKY. The camera used to crop up to 34px off the top of the 530px world to fill a
// phone's width, which left 401px of sky over the grass on an 844x390 phone. Head Soccer shows
// 487 (C.VIEW_ABOVE_GROUND, off Idan's recordings: the grass at frame y 489 of 590, and the
// ball flies over the HUD), so every header or lob between 401 and 487 up vanished here and
// stayed on screen there — "the ball goes too far up and hides". The fit now always keeps
// VIEW_ABOVE_GROUND of sky, and the canvas reaches ABOVE world y=0 to draw it (SKY_TOP).
// A phone pays in width: the pitch renders ~18% smaller than it did, with sky-coloured bars at
// the sides — the same trade HS makes, whose pitch also leaves bars on a 2.16:1 screen.
//
// SKY_TOP: world px of canvas above y=0. Even, so the world origin stays on a texel (PIXEL 2).
const skyTop = () => Math.max(0, 2 * Math.ceil((C.VIEW_ABOVE_GROUND - C.GROUND_Y) / 2));
let SKY_TOP = skyTop();              // re-read on resize: GROUND_Y is live-tunable

// Decorative grass drawn BELOW the world, never simulated and never reachable. It exists so
// that lifting the pitch above the controls does not leave a void under it: the pitch ends
// where the sim says it ends, and the green simply keeps going behind the buttons.
const BLEED = 170;

// THE MATCH IS HS'S SHAPE, ON EVERY SCREEN. HS draws its game at 1.805:1 (M4: a 2130 x 1180 game
// area on a 2556 x 1180 iPhone recording) and puts BLACK BARS beside it on anything wider — it never
// stretches. Idan: "copy HS exactly". So the whole match screen (pitch, HUD, pad) is a 1.805:1 box
// centred in the window, black round it; a narrower screen gets its bars above and below instead.
const HS_RATIO = 2130 / 1180;
function matchBox() {
  let vw = innerWidth, vh = innerHeight;
  if (vw / vh > HS_RATIO) vw = Math.round(vh * HS_RATIO); else vh = Math.round(vw / HS_RATIO);
  const m = $('#match');
  Object.assign(m.style, { width: vw + 'px', height: vh + 'px', left: ((innerWidth - vw) / 2) + 'px', top: ((innerHeight - vh) / 2) + 'px', right: 'auto', bottom: 'auto' });
  return [vw, vh];
}
function resize() {
  const [vw, vh] = matchBox();
  SKY_TOP = skyTop();
  const ratio = C.W / C.H;

  // THE CONTROL BAND. The buttons used to sit ON the pitch — players stood in them, and the
  // bottom of the play area was under a thumb. So the ground line is now placed at the TOP of
  // the band the controls occupy, and the playable half of the world is entirely above them.
  //
  // It costs width: clearing a 90px band on a 390px-tall phone means the pitch renders at
  // about 83% of the screen instead of 100%, with sky-coloured bars at the sides. That is the
  // trade, and it is the right way round — a bar at the edge costs you nothing, a thumb over
  // the six-yard box costs you the goal.
  // HS: the players' feet at 82% of the screen's height, the buttons on the floor below them
  // (hs-video/M1, M4). The band under the ground line is that 18%.
  // (HS M4 31.0 s: a ball at rest touches the grass 975 px down a 1180 px screen = 82.6%)
  const band = vh * 0.174 + safeInset('b');
  // The pitch fills HS's box edge to edge: the goals stand at its sides, as in HS.
  const scale = vw / C.W;
  // …and if the screen is taller than that (a squarer one), the canvas carries more sky, so no
  // black strip shows above it either.
  SKY_TOP = Math.max(SKY_TOP, 2 * Math.ceil(((vh - band) / scale - C.GROUND_Y) / 2) + 2);
  const w = C.W * scale, h = (SKY_TOP + C.H + BLEED) * scale;

  // The stage is the whole viewport, so the HUD and the pad — which are positioned against
  // the stage — stay where a thumb expects them instead of riding with the canvas.
  const stage = $('#stage');
  const sw = vw, sh = vh;
  stage.style.width = sw + 'px';
  stage.style.height = sh + 'px';
  SC = w / C.W;
  OX = (sw - w) / 2;
  // Anchored by the GROUND LINE rather than by either edge: everything else follows from
  // where the players' feet have to be.
  OY = (vh - band) - C.GROUND_Y * scale;
  for (const el of [cv, cvNet, cvBody, cvFx0, cvFx1]) {
    if (!el) continue;
    el.style.left = OX + 'px';
    el.style.top = (OY - SKY_TOP * scale) + 'px';     // the canvas starts SKY_TOP above y=0
    el.style.width = w + 'px';
    el.style.height = h + 'px';
  }
  sizePad(sw, sh, innerWidth, innerHeight);   // the window: the black bars already clear a notch
  // The scoreboard portraits are sized by CSS (--face, off the smaller viewport axis), so
  // this is the one place that asks how big the CSS made them and hands that to the crop.
  const faceW = Math.round($('#face0').getBoundingClientRect().width);
  if (faceW > 0 && faceW !== FACE_PX) { FACE_PX = faceW; $('#face0').dataset.card = $('#face1').dataset.card = ''; }
  paintFaces();
  applyBars();                       // the gradient's cut is the ground line, which just moved
  // Saved offsets are fractions of the stage, so they have to be re-multiplied whenever the
  // stage changes — rotation, a resized window, the keyboard opening on a phone.
  applyLayout($('#pad'), { w: sw, h: sh });
  PIXEL = 1 / (Math.min(2, window.devicePixelRatio || 1) * scale);
  for (const [el, c] of [[cv, ctx], [cvNet, ctxNet]]) {
    el.width = Math.ceil(C.W / PIXEL);
    el.height = Math.ceil((SKY_TOP + C.H + BLEED) / PIXEL);
    c.setTransform(1 / PIXEL, 0, 0, 1 / PIXEL, 0, SKY_TOP / PIXEL);   // draw in WORLD units
    c.imageSmoothingEnabled = true;
  }
  // (the effect layers: device pixels, capped at 2x — soft light needs no more, and it is cheaper.
  // The characters' bodies are NOT capped: on a 3x phone a 2x body was stretched 1.5x and went
  // blurry — the live game looked worse than the 2x phone simulator it was tuned on.)
  const dpr = window.devicePixelRatio || 1;
  const fxK = Math.min(2, dpr) * scale, bodyK = Math.min(3, dpr) * scale;
  for (const [el, c, k] of [[cvBody, ctxBody, bodyK], [cvFx0, ctxFx0, fxK], [cvFx1, ctxFx1, fxK]]) {
    if (!el) continue;
    c.imageSmoothingEnabled = true;
    el.width = Math.ceil(C.W * k);
    el.height = Math.ceil((SKY_TOP + C.H + BLEED) * k);
    c.setTransform(k, 0, 0, k, 0, SKY_TOP * k);
  }
  // NO SOFTENING BLUR on the characters (Idan: "still blurred"). It was matched to HS's softness on
  // the phone simulator, whose picture is shrunk to fit a Mac screen, which hides a blur; on a
  // real phone it only made the characters look out of focus.
  document.documentElement.style.setProperty('--char-soft', '0px');
  if (!crowd.length) {
    for (let i = 0; i < 520; i++) {
      crowd.push({ x: Math.random() * C.W, f: Math.random(), r: 4 + Math.random() * 5,
        c: `hsl(${Math.random() * 360} 45% ${26 + Math.random() * 26}%)`, ph: Math.random() * 6.28 });
    }
  }
}
// The touch pad is sized off the STAGE, not the viewport, and in one place. A thumb is a
// thumb on every device, so the button has to be a fraction of the play area rather than a
// fixed 62px that is a tap-target on a tablet and half the pitch on a portrait phone.
// The clamp keeps it inside 46..96 CSS px: below 46 it is under the 44pt touch minimum,
// above 96 it starts covering the goal.
const padEl = document.querySelector('.pad');
const safeInset = (side) => {
  const v = getComputedStyle(document.documentElement).getPropertyValue('--sa-' + side);
  const n = parseFloat(v);
  return Number.isFinite(n) ? n : 0;
};
// The thumb unit, on its own, because resize() has to know how tall the control band is
// BEFORE it can decide where the pitch ends. A thumb is a thumb on every device, so it is a
// fraction of the play area rather than a fixed pixel size (46..96 keeps it inside the 44pt
// touch minimum without covering the goal).
const padUnit = (w, h) => Math.max(46, Math.min(96, Math.min(h * 0.20, w * 0.115)));

function sizePad(w, h, vw, vh) {
  if (!padEl) return;
  const u = padUnit(w, h);
  // The stage is centred, so the letterbox bar already eats this much of the inset.
  const barX = (vw - w) / 2, barY = (vh - h) / 2;
  const px = (n) => Math.max(0, Math.round(n)) + 'px';
  padEl.style.setProperty('--u', u.toFixed(1) + 'px');
  // HS's buttons, measured off M4 55.5 s (2556 x 1180): 11.4% of the screen's height tall, 1.8%
  // off the bottom, ~4% in from each side (style.css, 'HS BUTTONS').
  padEl.style.setProperty('--hb', (h * 0.114).toFixed(1) + 'px');
  padEl.style.setProperty('--hbm', (h * 0.018).toFixed(1) + 'px');
  padEl.style.setProperty('--hbx', (h * 0.042).toFixed(1) + 'px');
  padEl.style.setProperty('--pl', px(safeInset('l') - barX));
  padEl.style.setProperty('--pr', px(safeInset('r') - barX));
  padEl.style.setProperty('--pb', px(safeInset('b') - barY));
  centreRow();
}

// The cards live BETWEEN the two thumbs, and the two thumbs are not symmetric — the act
// group is three buttons wide against the walk group's two. Centring the row on the stage
// therefore drops it on top of the right-hand group on a phone (measured: a 78px overlap on
// a 844x390 frame). So the row is centred on the GAP, measured from the real boxes rather
// than derived from a button count that the next design change would invalidate.
const ROW_MARGIN = 14;             // px of daylight kept on each side of the hand

// The union of a thumb group's buttons, which is not the same as the group's own box once a
// button is allowed to overhang it.
function groupBox(group) {
  const bs = [...group.querySelectorAll('.btn')].map((b) => b.getBoundingClientRect());
  if (!bs.length) return group.getBoundingClientRect();
  const left = Math.min(...bs.map((b) => b.left)), right = Math.max(...bs.map((b) => b.right));
  const top = Math.min(...bs.map((b) => b.top)), bottom = Math.max(...bs.map((b) => b.bottom));
  return { left, right, top, bottom, width: right - left, height: bottom - top };
}

function centreRow() {
  const row = document.getElementById('cardRow');
  const l = document.querySelector('.pad-l');
  const r = document.querySelector('.pad-r');
  if (!row || !l || !r) return;
  // Measure UNSHIFTED and UNSCALED. Measuring while the previous frame's scale is still on
  // the element makes the fit compound against itself — the first pass I wrote did exactly
  // that and settled at a 3px overlap instead of the margin it was asked for.
  row.style.setProperty('--rowx', '0px');
  row.style.setProperty('--rows', '1');
  // The BUTTONS' boxes, not the group's. The walk arrows overhang their group on purpose —
  // their hit target reaches past the artwork and is pulled back into the row with a negative
  // margin — so the group box is the artwork's width and the thing the cards have to clear is
  // wider than it by --hx.
  const lb = groupBox(l), rb = groupBox(r);
  const rowb = row.getBoundingClientRect();
  if (!rowb.width) return;

  // If the hand does not fit between the thumbs, shrink it rather than overlap them: a card
  // you cannot press because your own jump button is on top of it is worse than a small one.
  const room = Math.max(0, rb.left - lb.right - ROW_MARGIN * 2);
  let scale = rowb.width > room ? room / rowb.width : 1;

  // ...but only down to the 44pt touch minimum, which is a hard floor and not a preference.
  // A portrait phone has almost no gap between the two thumbs, and shrinking to fit it put
  // the cards at 29px — a target you cannot reliably hit, measured by _pad.mjs. So when the
  // hand cannot fit BESIDE the thumbs at a usable size, it goes ABOVE them at full size
  // instead. Sideways when there is room, stacked when there is not.
  const card = row.querySelector('.card');
  const cardW = card ? card.getBoundingClientRect().width : 0;
  const minScale = cardW ? Math.min(1, 44 / cardW) : 1;
  const stacked = scale < minScale;
  if (stacked) scale = 1;
  row.style.setProperty('--rows', scale.toFixed(3));

  if (stacked) {
    // One row up: clear of the tallest thumb group, with the same margin.
    const lift = Math.max(lb.height, rb.height) + ROW_MARGIN;
    row.style.setProperty('--rowy', (-lift).toFixed(1) + 'px');
    row.style.setProperty('--rowx', '0px');
    return;
  }
  row.style.setProperty('--rowy', '0px');
  row.style.setProperty('--rowx',
    ((lb.right + rb.left) / 2 - (rowb.left + rowb.width / 2)).toFixed(1) + 'px');
}

addEventListener('resize', () => { if (M) resize(); });
addEventListener('orientationchange', () => setTimeout(() => M && resize(), 120));

// THE LETTERBOX. The pitch is a fixed 960x470 (2.04:1) and a modern phone is 2.16:1 or
// wider, so a centred stage always leaves a bar at each end. Black bars read as "the page
// does not fit" — the game looks like it is sitting in a box rather than filling the screen.
//
// Cropping the world instead would either cut the HUD (it lives at the top of the stage) or
// cut the goals, so the stage keeps its aspect and the BARS get painted the colour of the
// backdrop behind them. Sampled from the canvas rather than read off the stage definition,
// because the four art directions each paint their own sky and a hardcoded colour would be
// wrong for three of them. One sample per stage, not per frame.
let barStage = null, barSky = null;
function paintLetterbox() {
  if (!STAGE) return;
  if (STAGE.id !== barStage) {
    try {
      if (STAGE.sky) barSky = STAGE.sky;                                 // a stage that says (a cloud can sit on the sample)
      else { const d = ctx.getImageData(2, SKY_TOP / PIXEL + 2, 1, 1).data; barSky = `rgb(${d[0]}, ${d[1]}, ${d[2]})`; }
      barStage = STAGE.id;
    } catch { return; }        // a tainted canvas would throw; the default background is fine
  }
  applyBars();
}

// The bars are painted on the STAGE, not the body: the stage covers the viewport and carries
// its own opaque colour, so a colour on the body sits behind it and is never seen — which is
// exactly the bug that made the first version look like it had done nothing.
//
// And they are a two-stop gradient rather than one flat colour, cut at the ground line: sky
// beside the sky, grass beside the grass. A single colour makes the bottom corners read as
// holes punched either side of the pitch.
//
// AND IT ONLY WRITES WHEN THE BARS ACTUALLY CHANGE. draw() calls paintLetterbox() every frame,
// which called this every frame, which assigned a `background` on #stage every frame — and
// #stage is the element covering the whole viewport. Measured: 301 writes over 301 frames, all
// 301 of them byte-identical to the one before. The three things the gradient is built from
// (the ground line, the sky sample, the stage's grass) only move on a resize or a stage change,
// so the write belongs on those events, not on the frame clock. Nothing here is a big number on
// a desktop; on a phone, handing the engine a fresh full-viewport background sixty times a
// second is the kind of work that costs a frame without ever showing up as slow JavaScript.
let barsGround = -1, barsSky = null, barsGrass = null;
function applyBars() {
  if (!barSky || !STAGE) return;
  const ground = Math.max(0, Math.round(OY + C.GROUND_Y * SC));
  const grass = STAGE.grass ? STAGE.grass[0] : barSky;
  if (ground === barsGround && barSky === barsSky && grass === barsGrass) return;
  barsGround = ground; barsSky = barSky; barsGrass = grass;
  // HS letterboxes in BLACK beside the pitch (HS-GAP-AUDIT U18); below the ground line the grass
  // runs on under the controls.
  $('#stage').style.background =
    `linear-gradient(to bottom, #000 0 ${ground}px, ${grass} ${ground}px 100%)`;
}

function draw() {
  const g = ctx;
  g.clearRect(0, -SKY_TOP, C.W, SKY_TOP + C.H + BLEED);
  // A frozen frame on its own just looks like a dropped frame. A couple of pixels of shake
  // during hit-stop is what turns it into an impact.
  // Not under a cut-in: that pause is 1.34s long, and 80px of shake is not an impact.
  const shake = M.hitStop > 0 && !(M.cutin > 0) ? M.hitStop * 60 : 0;
  if (shake > 0) {
    g.save();
    g.translate((Math.random() - .5) * shake, (Math.random() - .5) * shake);
  }
  drawStadium(g);
  paintLetterbox();
  // THE GOAL IS A BOX AND THE BODIES GO INSIDE IT. Everything between these two calls is
  // drawn in the goal's interior when it is in one: behind the near net, in front of the far
  // one. See drawGoalBack / drawGoalFront and shared/goalbox.js.
  drawGoalBack(g, true);
  drawGoalBack(g, false);
  // Dash afterimages first, so the player is drawn over their own trail. GHOSTS is read again
  // by drawHeads for the head copies.
  // On a clock that stops during a hit-stop, so a freeze-frame freezes the trail with it — but
  // not under a cut-in, where the other player plays on: a frozen trail there was a copy of him
  // left standing where his dash began (Idan).
  const wall = performance.now() / 1000;
  if (!(M.hitStop > 0) || M.cutin > 0) TRAIL_CLOCK.t += Math.min(0.1, Math.max(0, wall - TRAIL_CLOCK.wall));
  TRAIL_CLOCK.wall = wall;
  const now = TRAIL_CLOCK.t;
  for (const p of M.players) drawShadow(g, p);
  TUT.drawGround(g);                 // the tutorial's target on the grass
  // The bodies go on their own full-resolution layer (#cvbody), shaken with the pitch.
  const gb = ctxBody || g;
  if (ctxBody) {
    ctxBody.save(); ctxBody.setTransform(1, 0, 0, 1, 0, 0); ctxBody.clearRect(0, 0, cvBody.width, cvBody.height); ctxBody.restore();
    ctxBody.save();
    if (shake > 0) ctxBody.translate((Math.random() - .5) * shake, (Math.random() - .5) * shake);
  }
  for (const p of M.players) {
    trackTrail(p, now);
    GHOSTS[p.index] = trailGhosts(p, now);
    for (let k = GHOSTS[p.index].length - 1; k >= 0; k--) {
      const q = GHOSTS[p.index][k];
      gb.save(); gb.globalAlpha = q.alpha; drawBody(gb, q, true); gb.restore();
    }
  }
  for (const p of M.players) drawBody(gb, p);
  if (ctxBody) { netOverBodies(ctxBody); ctxBody.restore(); }
  drawParts(g, false);
  drawBall(g, M.ball);
  for (const eb of M.xballs) drawBall(g, eb);      // a Multi-Ball's extras
  VFXR.drawOver(g);                                // a block's grind, a hit's sparks, the Aerial's warning
  drawBallMarker(g, M.ball);
  drawParts(g, true);
  drawGoalFront(g, true);            // the net you look through, over whatever is in the goal
  drawGoalFront(g, false);
  if (shake > 0) g.restore();
  if (flashT > 0) {
    g.save();
    g.globalAlpha = (flashT / flashLife) * 0.75;
    g.fillStyle = flashCol;
    g.fillRect(0, -SKY_TOP, C.W, SKY_TOP + C.H);
    g.restore();
  }
  drawHeads();
  drawHeadNet();                     // …and the near net again, over a head that is in the goal
  drawOverHeads(ctxNet);             // YOU at kickoff
  // The power effects (champ-vfx.js): the armed glow, the shots, what a shot left on a player,
  // and the cut-in — the whole screen darkens but the shooter.
  if (VFXR.layered) {
    VFXR.drawUnder(ctxFx0);          // the cut-in's dark, rays and disc, under the heads
    VFXR.drawTop(ctxFx1);            // shots, glows, bursts, stars, ailments, over them
    const blur = VFXR.pitchBlur();   // …and the backdrop out of focus under a cut-in, as HS does
    if (blur !== pitchBlurPx) { pitchBlurPx = blur; cv.style.filter = blur ? `blur(${blur}px)` : ''; if (cvBody) cvBody.style.filter = cv.style.filter; }
  } else {
    for (const p of M.players) VFXR.drawArmed(ctxNet, p);
    VFXR.drawOverlay(ctxNet);
    VFXR.drawCutin(ctxNet);
  }
  // every frame: drawReady also CLEARS the HD lettering once a banner is over (a GOAL!'s last
  // letter used to stay stuck on screen through play and the pause menu)
  drawReady(g);
}

// THE BALL ABOVE THE PICTURE. The camera keeps Head Soccer's 487px of sky, but the ceiling is
// higher than that (C.CEIL_Y), so a skied ball can still leave the top — in HS too, ~4% of live
// play. HS simply clips it; here a small chevron sits on the top edge under the ball's x so you
// can still read where it will come down. Subtle on purpose: it fades as the ball climbs away.
// (Not for an Aerial power shot waiting up there: its warning streaks say where it comes down.)
function drawBallMarker(g, b) {
  if (M.ballWait > 0 || (b.power && (b.power.ph === 'up' || b.power.ph === 'wait'))) return;
  // The world y the viewer's top edge shows: the canvas top, or lower when the stage is taller
  // than the canvas is wide enough to fill (then the canvas top is the edge).
  const top = Math.max(-SKY_TOP, SC > 0 ? -OY / SC : -SKY_TOP);
  if (b.y + b.r >= top) return;
  const s = 10;                      // world px: ~6 CSS px on an 844x390 phone
  const x = Math.max(s + 4, Math.min(C.W - s - 4, b.x)), y = top + 3;
  g.save();
  g.globalAlpha = Math.max(0.35, 0.8 - (top - b.y) / 400);
  g.beginPath();
  g.moveTo(x, y);
  g.lineTo(x + s, y + s);
  g.lineTo(x - s, y + s);
  g.closePath();
  g.fillStyle = '#ffffff';
  g.fill();
  g.lineWidth = 2;
  g.strokeStyle = OUTLINE;
  g.stroke();
  g.restore();
}

// THE ONE THING THE CANVAS CANNOT REACH.
//
// A head is a DOM node — card art drawn into a canvas comes out blank in WKWebView, so the
// biggest thing on screen is an element sitting above the whole pitch. Which means the near
// net, drawn on the canvas underneath it, cannot cover a head standing in the goal: body
// behind the net, head in front of it, and the illusion dies at the neck.
//
// So the front of the net is stroked a second time on a canvas ABOVE the heads, clipped to
// the head it has to cover. Clipped, because that layer must touch nothing else: everywhere
// but inside that circle the net on the main canvas is the real one, and two passes over the
// same pixels would show up as a double-strength cord. Inside the circle there is no first
// pass to double — the head is opaque and hides it.
//
// It is the SAME pass the main canvas runs, not a version of it gated on "is this player in
// the goal". The net only paints where the net is, so a head half way through the mouth comes
// out half netted — exactly as the body below it does — instead of flipping all at once the
// frame the player's middle crosses the line. The bounding test below skips the work when the
// head is nowhere near a goal and can change nothing, so it cannot pop either.
// A real-face character's HAIR reaches well past the head outline, so clipped to HEAD_SHAPE the
// strands overhanging it stayed un-netted and read as poking out through the side net. Those
// heads are masked by the art itself instead: the face is stamped on a scratch layer and the
// net laid on its pixels only (source-in), so every strand sits behind the net and nothing
// transparent around it is netted twice.
let netMask = null, netMaskCtx = null;
function charNetMask(p, i, h, left) {
  const ch = characterFor(p.char.rarity, p.char.number);
  const im = ch && CHAR_IMG.get(new URL(charUrl(ch, HUD.head[i].dataset.expr || ''), location.href).href);
  if (!im || !im.complete || !im.naturalWidth) return false;
  if (!netMask || netMask.width !== cvNet.width || netMask.height !== cvNet.height) {
    netMask = document.createElement('canvas');
    netMask.width = cvNet.width; netMask.height = cvNet.height;
    netMaskCtx = netMask.getContext('2d');
  }
  const g = netMaskCtx, wW = headR(M, p) * 2 * HEAD_W, wH = headR(M, p) * 2 * HEAD_H, f = charFrame(wW, wH);
  g.setTransform(1, 0, 0, 1, 0, 0);
  g.clearRect(0, 0, netMask.width, netMask.height);
  g.setTransform(ctxNet.getTransform());
  g.save();
  // the same placement as the DOM head: its tilt about the box centre, the art offset by
  // charFrame, player two mirrored about the art's own centre (paintPitchChar, drawHeads)
  const hp = headPose(p);
  g.translate(h.x + hp.dx, h.y + hp.dy); g.rotate(hp.tilt);
  const ax = -wW / 2 + f.x, ay = -wH / 2 + f.y, aw = f.w, ah = f.h;
  if (i === 1) { g.translate(ax + aw / 2, 0); g.scale(-1, 1); g.translate(-(ax + aw / 2), 0); }
  g.drawImage(im, ax, ay, aw, ah);
  g.restore();
  g.globalCompositeOperation = 'source-in';
  drawGoalFront(g, left, true);
  g.globalCompositeOperation = 'source-over';
  ctxNet.save(); ctxNet.setTransform(1, 0, 0, 1, 0, 0); ctxNet.drawImage(netMask, 0, 0); ctxNet.restore();
  return true;
}
function drawHeadNet() {
  ctxNet.clearRect(0, -SKY_TOP, C.W, SKY_TOP + C.H + BLEED);
  for (const [i, p] of M.players.entries()) {
    const h = depthPoint(p.x, headY(p));
    // Exactly the head's own shape. Wider and the wash would land on pixels the main canvas
    // has already washed, and a second 10% would ring the head in a darker halo.
    const rx = headR(M, p) * HEAD_W, ry = headR(M, p) * HEAD_H, r = rx;
    for (const left of [true, false]) {
      const box = goalBox(left);
      // The whole box, all four uprights: the near pair sit at wallX/lineX and the far pair
      // one width-step inward, and which of those is leftmost flips between the two goals.
      const xs = [box.wallX, box.wallX + box.wx, box.lineX, box.lineX + box.wx];
      // (the bounds test with room for the hair, which reaches ~0.45 of a box beyond the head)
      const rr = r * 1.45;
      if (h.x + rr < Math.min(...xs) || h.x - rr > Math.max(...xs) || h.y + rr < box.top + box.wy) continue;
      if (p.ail === 'beheaded' || charNetMask(p, i, h, left)) continue;
      if (h.x + r < Math.min(...xs) || h.x - r > Math.max(...xs) || h.y + r < box.top + box.wy) continue;
      ctxNet.save();
      ctxNet.beginPath();
      for (const [u, v] of HEAD_SHAPE) ctxNet.lineTo(h.x + (u - 0.5) * 2 * rx, h.y + (v - 0.5) * 2 * ry);
      ctxNet.closePath();                                  // the drawn head's own outline
      ctxNet.clip();
      drawGoalFront(ctxNet, left, true);   // net only — see drawGoalFront
      ctxNet.restore();
    }
  }
  // THE NEAR FRAME OVER A PLAYER IN THE NET. The front post, the wall post and the rails between
  // them stand on the near plane, so a player whose centre is past the goal line is BEHIND them —
  // but the body and the head are layers above the pitch canvas that draws the frame, and they
  // used to wipe the post out whenever someone walked in. So those members are stroked again up
  // here, over everything. (Not the crossbar: it recedes into the screen — see drawGoalFrontRaw.)
  for (const left of [true, false]) {
    const box = goalBox(left);
    if (M.players.some((p) => (left ? p.x < box.lineX : p.x > box.lineX))) drawNearFrame(ctxNet, left);
  }
}
function drawNearFrame(g, left) {
  const { bar, nFT, nFB, nBT, nBB } = goalCorners(left);
  g.save();
  g.lineCap = 'round'; g.lineJoin = 'round';
  g.strokeStyle = '#ffffff';
  g.lineWidth = bar * 0.8;
  line(g, nBT, nBB);                      // near post, at the wall
  line(g, nBB, nFB);                      // near ground rail
  g.lineWidth = bar;
  line(g, nFT, nBT);                      // the near top rail
  line(g, nFT, nFB);                      // the front post, on the goal line
  g.fillStyle = '#ffffff';
  g.beginPath(); g.arc(nFT[0], nFT[1], bar * 0.6, 0, 6.2832); g.fill();
  g.restore();
}

// THE NEAR NET OVER A BODY IN THE GOAL. The bodies are on #cvbody, above the pitch canvas that
// draws the net, so the net is laid over them again here — composited source-atop, so it lands
// on body pixels only and nowhere the pitch has already netted. Same bounding test as the heads.
function netOverBodies(g) {
  for (const left of [true, false]) {
    const box = goalBox(left);
    const xs = [box.wallX, box.wallX + box.wx, box.lineX, box.lineX + box.wx];
    const near = M.players.some((p) => {
      const d = depthPoint(p.x, p.y), r = C.HEAD_R * 2.3;
      return !(d.x + r < Math.min(...xs) || d.x - r > Math.max(...xs) || d.y < box.top + box.wy);
    });
    if (!near) continue;
    g.save();
    g.globalCompositeOperation = 'source-atop';
    drawGoalFront(g, left, true);
    g.restore();
  }
}

// SF2 stages are warm, saturated and built from hard bands — no gradients anywhere, and a
// dense pixel crowd behind a railing. The night-blue stadium this replaced was atmospheric
// but soft, which is the opposite of the look.
// A stage per match, drawn by public/stages.js. Everything from the hoardings down —
// boards, wall, grass, goals, players — stays here, because that furniture is the same
// wherever you are playing; only sky, horizon and crowd change.
let STAGE = pickStage();

// THE BACKDROP WAS THE ENTIRE FRAME.
//
// STAGE.draw repaints the whole stadium — sky, skyline and a 520-strong crowd drawn body by
// body — from scratch on every frame: 9,000-13,000 fillStyle/fillRect calls, measured, against
// well under 200 for everything that actually moves (both players, the ball, the ball's
// particles, the goals). Roughly 98% of the frame's draw work was ambient scenery that no part
// of the game reads, and at 60fps that is over half a million canvas calls a second — nothing
// on a phone survives it.
//
// It is safe to bake because it is a pure function of `t`: every scattered position is a hash
// of its own index (see `rnd` in art-directions.js, which exists precisely so the layout cannot
// strobe between frames) and the crowd array is only ever read. So the same call at the same
// `t` produces the same pixels. It is baked to an offscreen canvas at the same fixed internal
// resolution as the main one and re-baked BG_HZ times a second instead of sixty.
//
// What this costs: ambient motion only — drifting clouds, rain, a flickering sign, the crowd's
// bob — now updates at BG_HZ. Everything the player is actually looking at (ball, players,
// goals, the scrolling hoardings below) is untouched and stays at 60.
const BG_HZ = 12;
let bgCanvas = null, bgCtx = null, bgAt = -1e9, bgStage = null;
function stageLayer(t, scene) {
  if (!bgCanvas || bgCanvas.width !== Math.ceil(C.W / PIXEL)) {
    bgCanvas = document.createElement('canvas');
    bgAt = -1e9;
    bgCanvas.width = Math.ceil(C.W / PIXEL);
    bgCanvas.height = Math.ceil((C.H + BLEED) / PIXEL);
    bgCtx = bgCanvas.getContext('2d');
    bgCtx.setTransform(1 / PIXEL, 0, 0, 1 / PIXEL, 0, 0);
    bgCtx.imageSmoothingEnabled = true;
  }
  // A STATIC stage (HS's stadiums: a still crowd) is painted once per canvas and stage.
  if (STAGE.static && bgStage === STAGE && bgAt > -1e9) return bgCanvas;
  if (t - bgAt >= 1 / BG_HZ) {
    bgStage = STAGE;
    bgAt = t;
    bgCtx.clearRect(0, 0, C.W, C.H + BLEED);
    STAGE.draw(bgCtx, scene);
    STAGE.ground?.(bgCtx, scene);             // HS's boards and floor, baked in with the stands (hs-stadium.js)
  }
  return bgCanvas;
}

function drawStadium(g) {
  const t = performance.now() / 1000;
  const gy = C.GROUND_Y;
  // Bands measured off a real kickoff screenshot: stands 25-68% of screen height,
  // hoardings 69-78%, grass below.
  const standTop = gy * 0.30, standBot = gy * 0.81;
  const ledTop = gy * 0.82, ledBot = gy * 0.93;

  // The stage owns everything down to the wall, with its crowd band at the BOTTOM of its
  // own art. Handing it only the strip above standTop squeezed each backdrop into ~25% of
  // the frame and left a big flat crowd block underneath — the opposite of SF2, where the
  // backdrop IS most of what you see.
  g.drawImage(stageLayer(t, {
    W: C.W, t, crowd,
    horizon: gy * 0.60,
    crowdTop: gy * 0.61,
    crowdBot: standBot - 8,
    gy,
  }), 0, 0, C.W, C.H + BLEED);
  // The strip above world y=0 (SKY_TOP) is sky the stage art does not reach: carry on its top
  // colour, the same sample the letterbox bars are painted with.
  const topSky = STAGE.sky || barSky;
  if (SKY_TOP > 0 && topSky) R2(g, 0, -SKY_TOP, C.W, SKY_TOP + 1, topSky);

  // HS's own boards and floor are painted by the stadium itself, into the baked layer above
  if (STAGE.hs) return;

  // railing across the front of the crowd, common to every stage
  R2(g, 0, standBot - 6, C.W, 6, OUTLINE);
  R2(g, 0, standBot - 5, C.W, 2, '#c9c9d2');

  // perimeter wall down to the grass, tinted to the stage
  R2(g, 0, standBot, C.W, gy - standBot, STAGE.wall);
  g.globalAlpha = .25;
  for (let x = 0; x < C.W; x += 34) R2(g, x, standBot, 2, gy - standBot, '#ffffff');
  g.globalAlpha = 1;

  // hoardings
  const ledH = ledBot - ledTop;
  R2(g, C.GOAL_W, ledTop - 2, C.W - C.GOAL_W * 2, ledH + 4, OUTLINE);
  const scroll = 0;                         // HS's boards stand still (HS-GAP-AUDIT V10)
  g.save();
  g.beginPath(); g.rect(C.GOAL_W, ledTop, C.W - C.GOAL_W * 2, ledH); g.clip();
  // Set once, not once per board: the value is identical on every iteration, and assigning
  // ctx.font re-parses the font shorthand each time. The hoardings stay at 60fps — they scroll.
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = `900 ${Math.round(ledH * 0.62)}px -apple-system, Arial`;
  for (let x = -240; x < C.W + 240; x += 240) {
    R2(g, x + scroll, ledTop, 118, ledH, '#1b3f8a');
    R2(g, x + scroll + 120, ledTop, 118, ledH, '#c81e37');
    g.fillStyle = '#ffd23c';
    g.fillText('SALTIZ', x + scroll + 59, ledTop + ledH / 2);
    g.fillText('ראשים', x + scroll + 179, ledTop + ledH / 2);
  }
  g.restore();

  // pitch — flat mown stripes in the stage's own greens, drawn past the bottom of the world
  // into the BLEED so the strip behind the controls is grass rather than a hole.
  const grassH = C.H + BLEED - gy;
  R2(g, 0, gy, C.W, grassH, STAGE.grass[0]);
  for (let x = 0; x < C.W; x += 80) R2(g, x, gy, 40, grassH, STAGE.grass[1]);
  R2(g, 0, gy - 3, C.W, 3, OUTLINE);
  R2(g, 0, gy, C.W, 2, '#eaffea');
  R2(g, C.W / 2 - 1, gy, 2, grassH, '#eaffea');
  g.strokeStyle = '#eaffeaaa';
  g.lineWidth = 2;
  g.beginPath();
  g.ellipse(C.W / 2, gy, 68, (C.H - gy) * 0.5, 0, 0, Math.PI);
  g.stroke();
}

const R2 = (g, x, y, w, h, c) => { g.fillStyle = c; g.fillRect(Math.round(x), Math.round(y), Math.round(w), Math.round(h)); };

// A stone guardian, the way Sagat's temple stage frames its pitch. Blocky, three flat
// stone tones, black keyline — same rules as the fighters, so it sits in the same world.
function drawGuardian(g, cx, top, bot) {
  const h = bot - top;
  const w = 62;
  const x = Math.round(cx - w / 2);
  const stone = '#8a7a66', dark = '#5d5044', lite = '#b3a48c';

  g.fillStyle = OUTLINE;
  g.fillRect(x - 3, Math.round(top + h * 0.06) - 3, w + 6, Math.round(h * 0.94) + 3);

  // plinth, torso, shoulders
  g.fillStyle = dark;
  g.fillRect(x, Math.round(bot - h * 0.18), w, Math.round(h * 0.18));
  g.fillStyle = stone;
  g.fillRect(x + 6, Math.round(top + h * 0.34), w - 12, Math.round(h * 0.48));
  g.fillRect(x, Math.round(top + h * 0.30), w, Math.round(h * 0.10));
  g.fillStyle = lite;
  g.fillRect(x + 6, Math.round(top + h * 0.34), 4, Math.round(h * 0.48));

  // head with a hard shadow and two lit eyes
  const hw = Math.round(w * 0.52), hx = Math.round(cx - hw / 2), hh = Math.round(h * 0.24);
  g.fillStyle = OUTLINE;
  g.fillRect(hx - 2, Math.round(top + h * 0.06) - 2, hw + 4, hh + 4);
  g.fillStyle = stone;
  g.fillRect(hx, Math.round(top + h * 0.06), hw, hh);
  g.fillStyle = dark;
  g.fillRect(Math.round(cx + hw * 0.12), Math.round(top + h * 0.06), Math.round(hw * 0.38), hh);
  g.fillStyle = '#ffd23c';
  g.fillRect(hx + 5, Math.round(top + h * 0.13), 6, 4);
  g.fillRect(hx + hw - 11, Math.round(top + h * 0.13), 6, 4);
  // crossed arms
  g.fillStyle = dark;
  g.fillRect(x + 4, Math.round(top + h * 0.46), w - 8, 7);
}

// A GOAL AS A BOX, AND THE BOX IS ONE SHAPE PUSHED ONE STEP DEEPER.
//
// THE BOX IS DRAWN IN TWO PASSES, and that is the whole of the depth fix. It used to be one,
// before the bodies, so every part of the net — including the near side you are supposed to
// look THROUGH — was painted behind the ball and the players. A goal nothing can ever be
// behind is a sticker on the backdrop, which is exactly what it looked like.
//
//   drawGoalBack   the far side net, the back, the far half of the roof and the far frame.
//                  Drawn before the bodies: everything inside the goal is in front of it.
//   drawGoalFront  the near side net, the near half of the roof and the near frame. Drawn
//                  after the bodies, so a ball in the net is seen THROUGH it.
//
// Between the two sit the ball and the players, at the depth shared/goalbox.js gives them —
// which is how "inside the goal" stopped being a thing only the scoreline knew about.
//
// The pass before all this drew two frames that disagreed with each other: the far one was
// TALLER and HIGHER than the near one, and offset downwards as well. Nearer things are
// bigger, so the eye read the tall frame as the near one, then hit the offset pointing the
// other way and gave up. That is why it did not look like a box and why the back never
// showed — the "back" had ended up as a 20px splinter jammed against the canvas edge.
//
// This is an OBLIQUE projection, the one pixel art has always used: the far frame is the
// near frame translated, not shrunk. Same size, one step along the depth axis. It is not
// photographic — a photographic goal would need its far posts to shrink and the pitch to
// recede with them, and this pitch has no depth to recede into — but it is CONSISTENT,
// and consistency is what the eye reads as solid.
//
// THREE AXES, and every corner falls out of them:
//   depth   lineX -> wallX, along the ground: the net's front-to-back. Horizontal, because
//           the camera is side on and the sim scores on a vertical line.
//   height  GROUND_Y -> top.
//   width   post to post, running INTO the screen, so it projects to ONE offset (wx, wy).
//
// EVERY LINE IS AT LEAST 2 WORLD PX. The canvas renders at half resolution on purpose
// (PIXEL = 2), so a 1px cord is half a texel and comes out as grey mush — which is exactly
// what "the net looks blurry" was. A readable net here means FEWER, fatter cords with real
// gaps, not more of them.
//
// WHERE THE FAR FRAME GOES, and the one rule it may not break.
//
// It steps towards the vanishing point — which for a left goal is off to the RIGHT — and UP
// the screen, and that step is what puts a roof band above the near crossbar. The roof is
// the single cue doing most of the work here: take it away and the goal is a flat panel
// again, however many nets are hung on it.
//
// But its FEET DO NOT MOVE. This game draws the whole pitch on one ground line — near
// touchline and far touchline land on the same y — so a post that stops 25px short of that
// line is not "further back", it is hanging in the air, and that is exactly what it looked
// like. So the far posts step sideways and their tops step up, and then they run all the
// way down to GROUND_Y like everything else in this world.
//
// The price is that the far frame comes out slightly TALLER than the near one instead of
// slightly shorter. That is the wrong way round for a photograph and the right way round
// for this pitch: a real net is pegged to the grass behind the goal anyway, so the far side
// reaching the ground is what the eye expects. It is drawn dim and thin, and at the size a
// thumb sees it the extra 25px reads as net coming down to the floor, which is what it is.
function goalCorners(left) {
  const box = goalBox(left);
  const { lineX, wallX, top } = box;
  const G = C.GROUND_Y;
  // HS's box (goalbox.js): the FAR frame stands on the goal line and the near one a step
  // (wx) out towards the wall; the play plane runs between them (PLAY_Z), so the near feet are
  // NEAR_DROP below the grass and the far ones FAR_RISE above it. Posts and roof are the ones
  // the sim bounces the ball off: near rail at `top`, roof and roof edge at the far frame.
  const nx = lineX - box.wx;
  const c = {
    box,
    bar: C.POST_R * 2,
    nFT: [nx, top], nFB: [nx, G + NEAR_DROP],
    nBT: [wallX, top], nBB: [wallX, G + NEAR_DROP],
    fFT: [lineX, top + box.wy], fBT: [wallX, top + box.wy],
    fFB: [lineX, G - FAR_RISE], fBB: [wallX, G - FAR_RISE],
  };
  // The top corners on the PLAY plane — where a body inside the net is. The roof is cut here so
  // that its near part can go in front of a ball tucked under the bar while its far part stays
  // behind it.
  c.mFT = mix(c.nFT, c.fFT, PLAY_Z);
  c.mBT = mix(c.nBT, c.fBT, PLAY_Z);
  return c;
}

const mix = (a, b, t) => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
const poly = (g, pts) => { g.beginPath(); g.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) g.lineTo(pts[i][0], pts[i][1]); g.closePath(); };
const line = (g, a, b) => { g.beginPath(); g.moveTo(a[0], a[1]); g.lineTo(b[0], b[1]); g.stroke(); };
const wash = (g, pts, c, a) => { poly(g, pts); g.fillStyle = c; g.globalAlpha = a; g.fill(); g.globalAlpha = 1; };

// A mesh across any quad, walking both pairs of opposite edges. One routine for all the
// faces, so the cords line up where the faces meet instead of drifting apart at the seam.
function mesh(g, A, B, C2, D, nAB, nBC, alpha) {
  g.save(); poly(g, [A, B, C2, D]); g.clip();
  g.lineWidth = 2; g.lineCap = 'butt';
  g.strokeStyle = `rgba(255,255,255,${alpha})`;
  for (let i = 0; i <= nAB; i++) line(g, mix(A, B, i / nAB), mix(D, C2, i / nAB));
  for (let i = 0; i <= nBC; i++) line(g, mix(A, D, i / nBC), mix(B, C2, i / nBC));
  g.restore();
}

// PASS ONE: everything behind a body standing in the net. Drawn deepest first so each net
// shows through the one in front of it, and every one of them dimmer than the near side — it
// is a net, and a net you look through has to stay quieter than the net you look at.
// drawGoalBack/drawGoalFront are pure functions of the goal geometry alone — no ball, no
// player, nothing that changes between frames — yet the old code re-stroked every cord of
// every mesh (dozens of clipped line() calls per pass) on every single frame, up to four
// times over once drawHeadNet's per-head, per-goal passes are counted. That clip-heavy vector
// redraw was the actual FPS killer on Render: cheap on a dev machine, brutal on the phones
// kids actually play on. Since the pixels never change except on resize, each pass is baked
// once per goal side into an offscreen canvas at the same fixed internal resolution as the
// main canvas, and every frame just blits that bitmap instead of re-walking the mesh.
const goalLayerCache = new Map();
function goalLayer(key, left, painter) {
  const box = goalBox(left);
  const cacheKey = key + (left ? 'L' : 'R');
  let entry = goalLayerCache.get(cacheKey);
  if (!entry || entry.box !== box || entry.canvas.width !== Math.ceil(C.W / PIXEL)) {
    const cnv = document.createElement('canvas');
    cnv.width = Math.ceil(C.W / PIXEL);
    cnv.height = Math.ceil((C.H + BLEED) / PIXEL);
    const cg = cnv.getContext('2d');
    cg.setTransform(1 / PIXEL, 0, 0, 1 / PIXEL, 0, 0);
    cg.imageSmoothingEnabled = true;
    painter(cg, left);
    entry = { box, canvas: cnv };
    goalLayerCache.set(cacheKey, entry);
  }
  return entry.canvas;
}

function drawGoalBack(g, left) {
  g.drawImage(goalLayer('back', left, drawGoalBackRaw), 0, 0, C.W, C.H + BLEED);
}

function drawGoalFront(g, left, netOnly = false) {
  const layer = goalLayer(netOnly ? 'frontNet' : 'frontFull', left,
    (cg, l) => drawGoalFrontRaw(cg, l, netOnly));
  g.drawImage(layer, 0, 0, C.W, C.H + BLEED);
}

function drawGoalBackRaw(g, left) {
  const { box, bar, nBT, nBB, fFT, fBT, fFB, fBB, mFT, mBT } = goalCorners(left);

  g.save();

  // 1. THE FAR SIDE. This panel had no net at all, so the far half of the goal was an empty
  //    wire frame: the mouth opened onto bare crowd and the eye had nothing to read depth on.
  wash(g, [fFT, fBT, fBB, fFB], '#0a1220', 0.13);
  mesh(g, fFT, fBT, fBB, fFB, 9, 22, 0.36);

  // 2. THE BACK, the panel joining the two rear posts. Wholly behind anything in the net:
  //    a body inside the goal is at least its own radius in front of the back plane.
  wash(g, [nBT, fBT, fBB, nBB], '#0a1220', 0.16);
  mesh(g, nBT, fBT, fBB, nBB, 4, 20, 0.40);

  // 3. THE ROOF, far half. The face that says "box", and the reason the far frame steps up at
  //    all. Its near half is held back for the front pass — see goalCorners.
  wash(g, [mFT, mBT, fBT, fFT], '#0a1220', 0.20);
  mesh(g, mFT, mBT, fBT, fFT, 9, 2, 0.62);

  g.restore();

  // THE FAR FRAME, AND ALL OF IT IS WHITE.
  //
  // Every member used to be tinted by how far away it is — #76889d at the back through
  // #eef5ff at the mouth — on the theory that a dimmer bar reads as a deeper one. It does
  // not. At this size the tint just reads as unpainted metal, and a goal frame is one
  // colour in life. Depth is carried by the line WIDTHS instead, which still run from
  // 0.38 of a bar at the far side to a full bar at the mouth, and by the draw order: far
  // members first so the near ones cross in front of them.
  g.save();
  g.lineCap = 'round'; g.lineJoin = 'round';
  g.strokeStyle = '#ffffff';

  g.lineWidth = bar * 0.38;
  line(g, fFT, fBT);                      // far top rail
  line(g, fBB, fFB);                      // far ground rail
  line(g, fFB, fFT);                      // far post, on the line
  line(g, fBT, fBB);                      // far post, at the wall

  // The bar from the near frame to the far one across the back. The two along the bottom are
  // missing on purpose: both frames stand on GROUND_Y now, so a bar between the feet lies
  // along the ground line and the rails already drew it.
  g.lineWidth = bar * 0.6;
  line(g, nBT, fBT);                      // back top bar

  // The goal area painted on the grass. It belongs to the FLOOR, so it stays in the back
  // pass — put it in the front one and it paints a stripe across the boots of anyone
  // standing in their own six-yard box.
  g.fillStyle = '#ffffff88';
  g.fillRect(box.left ? 0 : C.W - C.GOAL_W, C.GROUND_Y - 2, C.GOAL_W, 3);
  g.restore();
}

// PASS TWO: the side of the net between the camera and anything standing in the goal. Drawn
// after the bodies, which is the entire reason a ball in the net now reads as being in it.
// `netOnly` leaves the white frame out. It is for the head layer: a head is a DOM node, so
// this pass is the only thing that can cover one — and a crossbar stroked across the face of a
// player STANDING AT THE POST reads as a head embedded in the bar, which is the exact illusion
// the crossbar fix is chasing out. The mesh is honest there (the head really is behind the
// near net at that depth); the frame is not, because those members sit on the near plane the
// player is standing on, and the rest of the bar recedes BEHIND them into the screen.
function drawGoalFrontRaw(g, left, netOnly = false) {
  const { bar, nFT, nFB, nBT, nBB, fFT, mFT, mBT } = goalCorners(left);

  g.save();
  // 4. THE ROOF, near half — in front of a ball tucked up under the bar, behind one sitting
  //    on the floor of the net only in the sense that it is nowhere near it.
  wash(g, [nFT, nBT, mBT, mFT], '#0a1220', 0.20);
  mesh(g, nFT, nBT, mBT, mFT, 9, 2, 0.62);

  // 5. THE NEAR SIDE, the big one the ball is seen through. Lightest wash of the four so the
  //    crowd still carries on behind it — a net you cannot see the stadium through reads as
  //    a hole, which is what the opaque cavity this replaced always looked like. Its cords
  //    are 2px on a ~9px grid, which is what lets a 24px ball behind it stay a ball.
  //
  //    There is no FLOOR face any more. Both frames stand on GROUND_Y now, so the floor is
  //    edge on and has no area; the dark quad that used to be drawn there was a shadow doing
  //    the job of feet that should never have been off the ground.
  wash(g, [nFT, nBT, nBB, nFB], '#0a1220', 0.10);
  mesh(g, nFT, nBT, nBB, nFB, 9, 20, 0.54);
  g.restore();
  if (netOnly) return;

  g.save();
  g.lineCap = 'round'; g.lineJoin = 'round';
  g.strokeStyle = '#ffffff';

  // THE CROSSBAR: post to post across the mouth.
  g.lineWidth = bar * 0.78;
  line(g, nFT, fFT);

  g.lineWidth = bar * 0.8;
  line(g, nBT, nBB);                      // near post, at the wall
  line(g, nBB, nFB);                      // near ground rail

  // The near top rail is the bar the ball actually bounces off, and the near front post is
  // the goal line. Thickest, drawn last so nothing crosses in front of them.
  g.lineWidth = bar;
  line(g, nFT, nBT);
  line(g, nFT, nFB);
  g.fillStyle = '#ffffff';
  g.beginPath(); g.arc(nFT[0], nFT[1], bar * 0.6, 0, 6.2832); g.fill();
  g.restore();
}


// THE BODY UNDER THE HEAD, drawn the way a Head Soccer character is built — see
// docs/HS-CHARACTER-LOOK.md for the frames this was measured from. HS has no gi, no arms and no
// legs: under the head there is a small dark suit with a coloured collar peeking out below the
// chin, and two chunky black football boots. The head is the character, the rest is a pedestal
// with feet. (Ours, not theirs: painted from paths in body-art.js; nothing traced from HS.)
//
// The art is painted ONCE into offscreen sprites at 3x (body-art.js) and blitted onto #cvbody,
// a layer at the screen's own resolution just under the DOM heads — not on the half-res pitch,
// where a 13-texel boot upscaled pixelated read as a wheel. drawBody works on any context in
// world units (the cut-in redraws the shooter on the effect layer with it).
const OUTLINE = '#0b0710';
// Team colour lives in the COLLAR (and the YOU bubble), not in a ring round the head: HS keeps
// the head clean and puts the kit colour under the chin.
const KIT = [
  { collar: '#2f8cff', collarDark: '#1a4aa8', collarLight: '#9fd0ff' },
  { collar: '#ff4a64', collarDark: '#a3182f', collarLight: '#ffb3bf' },
];
// The rim light — HS edges its dark suit and boots with a thin gold line on the back. Ours takes
// the colour of the card's rarity, so a legendary is trimmed in gold and a common in silver.
const TRIM = { legendary: '#ffcc33', epic: '#d08cff', rare: '#6fd0ff', common: '#c8d0da' };
// The sprites need the head's silhouette (the collar is cut to the jaw), which is declared
// further down — so the art is built on first use.
let BODY_ART = null, BODY_ART_R = 0;
function bodyArt() {
  if (!BODY_ART || BODY_ART_R !== C.HEAD_R) {
    const R = C.HEAD_R;
    BODY_ART = createBodyArt({ headShape: HEAD_SHAPE, headBox: { cy: -(C.BODY_H + R - C.NECK), rx: R * HEAD_W, ry: R * HEAD_H } });
    BODY_ART_R = R;
  }
  return BODY_ART;
}


// THE KICK: the boot's path (and its measurements) live in shared/kick.js, which the sim collides
// against — the boot drawn here is the boot the ball bounces off.

// The ground shadow — HS draws a soft dark ellipse ~2.6 R wide under every player (M4 29.98:
// 143 x 28 full-res px), and leaves it on the grass when they jump, a little smaller and
// fainter the higher they go. It is the only thing that tells you how high a jumping head is.
// On the pitch canvas, under the ball (a ball rolling under a jumping player rolls OVER his
// shadow) — the one part of the character that is not on #cvbody.
function drawShadow(g, p) {
  const s = depthPoint(p.x, C.GROUND_Y);
  const k = Math.max(0, Math.min(1, (C.GROUND_Y - p.y) / 130));
  const rx = C.HEAD_R * 1.5 * (1 - 0.3 * k), ry = C.HEAD_R * 0.33 * (1 - 0.3 * k);   // HS: 145 x 28 px at the same edge
  g.save();
  g.translate(s.x, s.y + ry * 0.35);                        // mostly on the grass, as HS's is
  g.scale(rx, ry);
  const gr = g.createRadialGradient(0, 0, 0, 0, 0, 1);
  const a = 0.5 * (1 - 0.45 * k);
  gr.addColorStop(0, `rgba(20,10,4,${a})`);
  gr.addColorStop(0.8, `rgba(20,10,4,${a * 0.9})`);   // HS's is solid nearly to its rim (140 px wide)
  gr.addColorStop(1, 'rgba(20,10,4,0)');
  g.fillStyle = gr;
  g.beginPath(); g.arc(0, 0, 1, 0, 6.2832); g.fill();
  g.restore();
}

const CUT_SWING = [-1, -1];            // per player: the kickCd latched at his cut-in (drawBody)
function drawBody(g, p, ghost = false) {
  const art = bodyArt();
  const own = p.char && kitFor(p.char.rarity, p.char.number);
  const kit = own ? { ...(KIT[p.index] || KIT[0]), ...own } : (KIT[p.index] || KIT[0]);
  const trim = TRIM[p.char && p.char.rarity] || TRIM.legendary;
  const R = C.HEAD_R;
  // Projected at the FEET, which is the anchor the whole sprite hangs off.
  const d = depthPoint(p.x, p.y);
  g.save();
  g.translate(d.x, d.y);
  // Facing: `side`, the goal this player attacks — which is also the opponent. HS characters
  // face the other player the whole match, running backwards included, and the sim latches the
  // kick to the same rule (kickDir), so the boot that swings is the boot that can reach.
  const face = p.side;
  // KNOCKED BACK THROUGH THE AIR (HS M4 43.3, 62.8 s: a power shot; 106.0 s: a boot to a
  // player in mid-air): the whole character tips back ~40° away from the hit, head included, and
  // is carried backwards. Pivoted at the head's centre so the body stays under the head, which
  // means the boots swing out forward — the "feet taken out" look. ON THE GRASS only the head
  // tips (a boot's reel, the knockout under the stars — headPose): the boots stay planted.
  if (bodyReel(p)) {
    const ny = -(C.BODY_H + R - C.NECK);                    // the head's centre: head and body turn as one
    g.translate(0, ny);
    g.rotate(-face * reelTilt(p));
    g.translate(0, -ny);
  }
  const air = !p.onGround;
  // THE BOOT IS OUT FOR KICK_TIME FROM THE PRESS, whatever it met. HS holds it up in front of
  // the victim's face after it connects (M4 103.3–104.2 s, 119.3 s) and toe-up after a strike —
  // 16 frames out every time (HS-CHARACTER-LOOK). The sim spends kickT on a hit, so the picture
  // runs off the press clock (kickCd) instead.
  const kickK = p.kickT > 0 ? 1 - p.kickT / C.KICK_TIME : (C.KICK_COOLDOWN - (p.kickCd || 0)) / C.KICK_TIME;
  // A POWER FIRED OFF THE BOOT (his own, or a counter kicked into the other's) freezes him
  // mid-swing for the cut-in: the boot hung in the air through the whole wind-up and finished its
  // swing after the release (Idan: "the boots fly"). HS shows the shooter standing in his wind-up.
  // So the swing that fired it is dropped: from the cut-in until his next press (a new press
  // restarts kickCd above the value latched here).
  if (!ghost) {
    if (M.cutin > 0 && M.cutinBy === p.index) CUT_SWING[p.index] = p.kickCd || 0;
    else if ((p.kickCd || 0) > CUT_SWING[p.index] + 1e-6 || !(p.kickCd > 0)) CUT_SWING[p.index] = -1;
  }
  const dropSwing = CUT_SWING[p.index] >= 0;
  const kicking = !dropSwing && (p.kickT > 0 || (p.kickCd > 0 && kickK < 1));
  // THE RUN: a flipbook of RUN_FRAMES paddle poses (body-art.js), stepped at HS's cadence —
  // a pair of feet shuffling under a head that does not bob or lean.
  const running = !air && Math.abs(p.vx) > 20;
  let pose = 'stand';
  if (kicking) pose = 'kick';
  else if (air) pose = 'air';
  else if (running) {
    // (window.__RUN_T: _charshots.mjs pins the cycle's clock to pose its four phases)
    const t = typeof window.__RUN_T === 'number' ? window.__RUN_T : performance.now() / 1000;
    pose = 'run' + (Math.floor(t / 0.28 * RUN_FRAMES) % RUN_FRAMES);
  }
  art.lower(g, kit, trim, pose, face);

  if (kicking) {
    const k = Math.min(1, Math.max(0, kickK));
    const [fx, fy, ang] = kickPose(k);
    // the swoosh: a faint arc behind the rising boot, only while it is climbing
    if (k < 0.3 && !ghost) {
      g.save();
      g.globalAlpha *= 0.55 * (1 - k / 0.3);
      g.strokeStyle = '#ffffff';
      g.lineWidth = 2.5;
      g.lineCap = 'round';
      g.beginPath();
      g.arc(0, -R * 0.2, R * 1.9, face > 0 ? -0.95 : Math.PI - 0.2, face > 0 ? 0.2 : Math.PI + 0.95);
      g.stroke();
      g.restore();
    }
    art.boot(g, trim, face * fx * R, -fy * R + BOOT_H / 2, face, ang);
  }
  g.restore();
}

// THE DASH AFTERIMAGES (HS M4 57.9 s and 66.4 s): two see-through copies of the whole
// character strung out behind a dash, fading over about six frames after it ends. The body copy
// is drawn here from a short position history; the head copies are DOM clones — see drawHeads.
const TRAIL = [{ hist: [], until: 0 }, { hist: [], until: 0 }];
// HS's copies overlap the player by more than half a head — two of them, close behind.
const TRAIL_AGES = [0.02, 0.045];                            // s behind the player
const TRAIL_ALPHA = [0.45, 0.25];
const GHOSTS = [[], []];
const TRAIL_CLOCK = { t: 0, wall: 0 };
function trackTrail(p, now) {
  const tr = TRAIL[p.index];
  tr.hist.push({ now, x: p.x, y: p.y, onGround: p.onGround, vx: p.vx, kickT: p.kickT });
  while (tr.hist.length > 2 && now - tr.hist[0].now > 0.2) tr.hist.shift();
  const dashing = !(p.stunned > 0) && (p.dashT > 0 || Math.abs(p.vx) > C.PLAYER_SPEED * (p.stats?.speed ?? 1) * 1.8);
  if (dashing) tr.until = now + 0.12;
}
// The ghost poses for player i right now: [{x, y, ..., alpha}], empty when there is no trail.
function trailGhosts(p, now) {
  const tr = TRAIL[p.index];
  if (now >= tr.until) return [];
  const fade = Math.min(1, (tr.until - now) / 0.12 * 0.65 + 0.35);
  const out = [];
  TRAIL_AGES.forEach((age, i) => {
    let best = null;
    for (const h of tr.hist) if (!best || Math.abs(now - h.now - age) < Math.abs(now - best.now - age)) best = h;
    if (best && Math.abs(best.x - p.x) > 6) out.push({ ...p, ...best, stunned: 0, shoved: 0, kickCd: 0, alpha: TRAIL_ALPHA[i] * fade });
  });
  return out;
}

function roundRect(g, x, y, w, h, r) {
  g.beginPath();
  g.moveTo(x + r, y);
  g.arcTo(x + w, y, x + w, y + h, r);
  g.arcTo(x + w, y + h, x, y + h, r);
  g.arcTo(x, y + h, x, y, r);
  g.arcTo(x, y, x + w, y, r);
  g.closePath();
}

function drawBall(g, b) {
  // After a goal the ball is not on the pitch until it drops in (m.ballWait, HS's 0.555s).
  if (M.ballWait > 0 && b === M.ball) return;
  // Inside a net the ball is drawn one step along the goal's width axis, which is what puts
  // it BETWEEN the two side nets rather than flat against the front of the box. Out on the
  // pitch this is the identity — see shared/goalbox.js.
  // Held through a power's cut-in the ball has its own path round the shooter (champ-vfx cutBall).
  const cp = b.fake ? null : VFXR.cutBall(b);
  if (cp && cp.hide) return;
  const d = cp ? depthPoint(cp.x, cp.y) : depthPoint(b.x, b.y);
  // NO SHADOW. HS draws none under its ball, on the grass or in the air (M4 31.0 s at rest,
  // 34.51 s 169 px up and nowhere near a player: plain floor under it). Ours had a dark ellipse
  // under the ball, and ball plus shadow read as one bigger ball (Idan: "the ball feels bigger").

  // A POWER BALL is the plain ball at the nose of its family's comet (champ-vfx.js draws the
  // comet under it, docs/HS-POWER-SHOTS.md §3). An Aerial up off the top of the screen is not drawn.
  if (VFXR.drawBall(g, b)) return;
  // KICK OFF: the ball flies in from the camera — huge, then down to its spot (HS M1–M4).
  const zoom = b === M.ball ? kickoffZoom() : 1;
  if (zoom === 0) return;
  g.save();
  g.translate(d.x, d.y);
  g.scale(C.OVAL_X, C.OVAL_Y);          // HS's 1.2x sideways stretch, in screen axes (constants.js)
  if (zoom !== 1) g.scale(zoom, zoom);
  if (cp) { g.scale(cp.sx, cp.sy); g.globalAlpha *= cp.a; }
  // It ROLLS: turned by the distance it has travelled over its own radius (it was 1/5 of that,
  // so a ball skidding across the grass looked like it was sliding on ice).
  const spin = b.x / b.r;
  g.rotate(spin);
  const r = b.r;
  g.fillStyle = '#f6f9ff';
  g.beginPath(); g.arc(0, 0, r, 0, 6.2832); g.fill();

  // The panels are a truncated icosahedron seen face-on to one pentagon: the five neighbours
  // sit out along the centre pentagon's corners, one corner pointing back at it, squashed
  // radially because they face away. Clipped to the ball, so the rim cuts them. No seams —
  // at a 12-texel ball a hairline is half a texel and only greys the white.
  g.save();
  g.clip();
  const P = r * .38;
  g.fillStyle = '#1b2436';
  g.beginPath();
  for (let i = 0; i < 5; i++) {
    const a = i / 5 * 6.2832 - 1.5708;
    g.lineTo(Math.cos(a) * P, Math.sin(a) * P);
  }
  g.closePath(); g.fill();
  for (let i = 0; i < 5; i++) {
    const a = i / 5 * 6.2832 - 1.5708, ca = Math.cos(a), sa = Math.sin(a);
    // (at .92 r and a full P wide they joined into a dark ring round ~65% of the rim; HS's rim is
    // mostly white, the outer panels separate black patches on it — M4 31.0 s)
    const cx = ca * r * 1.0, cy = sa * r * 1.0;
    g.beginPath();
    for (let k = 0; k < 5; k++) {
      const q = Math.PI + k / 5 * 6.2832;               // k=0 is the corner pointing inward
      const u = Math.cos(q) * P * .7, v = Math.sin(q) * P * .8;
      g.lineTo(cx + ca * u - sa * v, cy + sa * u + ca * v);
    }
    g.closePath(); g.fill();
  }
  g.restore();

  // Light does not spin with the ball, so the shading is laid over it unrotated: a lit
  // upper-left, a cool shadowed crescent lower-right, a glint, and a one-texel outline.
  g.rotate(-spin);
  g.fillStyle = ballShade(r);
  g.beginPath(); g.arc(0, 0, r, 0, 6.2832); g.fill();
  g.fillStyle = '#ffffff';
  g.beginPath(); g.arc(-r * .42, -r * .42, r * .16, 0, 6.2832); g.fill();
  // HS's keyline is ~2.5 screen px on the 2556 phone (M4 31.0 s, a profile through the ball's
  // middle), 1.2 world. Ours was 2 world, twice as heavy, and a heavy rim reads as a bigger ball.
  g.strokeStyle = '#0e1422';
  g.lineWidth = 1.2;
  g.beginPath(); g.arc(0, 0, r - 0.6, 0, 6.2832); g.stroke();
  g.restore();
}

let ballShadeCache = null;
function ballShade(r) {
  if (ballShadeCache?.r === r) return ballShadeCache.grad;
  const grad = ctx.createRadialGradient(-r * .4, -r * .4, 0, -r * .1, -r * .1, r * 1.1);
  grad.addColorStop(0, 'rgba(255,255,255,.25)');
  grad.addColorStop(.55, 'rgba(255,255,255,0)');
  // HS's ball is flat white right out to its thin keyline (M4 31.0 s: 250+ up to the rim). A
  // .45 navy rim here ringed the whole ball in dark and made it read bigger than HS's.
  grad.addColorStop(.82, 'rgba(60,80,130,.08)');
  grad.addColorStop(1, 'rgba(30,42,80,.16)');
  ballShadeCache = { r, grad };
  return grad;
}

function drawParts(g, front) {
  for (const p of parts) {
    const k = 1 - p.t / p.life;
    // A spark lives in the world like everything else, so one struck inside a net steps into
    // the box with the ball that struck it. Without this, a ball bouncing in the goal throws
    // its sparks 18px to one side of itself, onto the near plane it is no longer on.
    const d = depthPoint(p.x, p.y);
    if (p.k === 'w') {
      if (front) continue;
      g.save();
      g.globalAlpha = k * .8;
      g.strokeStyle = p.color;
      g.lineWidth = 5 * k + 1;
      g.beginPath(); g.arc(d.x, d.y, (1 - k) * 150 + 8, 0, 6.2832); g.stroke();
      g.restore();
    } else if (p.k === 'g') {
      if (front) continue;
      g.save();
      g.globalAlpha = Math.min(1, k * 2);
      g.strokeStyle = p.color;
      g.lineWidth = 7;
      g.lineCap = 'round';
      for (let i = 0; i < 6; i++) {
        const a = i / 6 * 6.2832 + p.t * 2;
        g.beginPath();
        g.moveTo(d.x, C.GROUND_Y);
        g.quadraticCurveTo(d.x + Math.cos(a) * 70, d.y + 20, d.x + Math.cos(a) * 34, d.y - 40 + Math.sin(a) * 20);
        g.stroke();
      }
      g.restore();
    } else if (p.k === 's') {
      if (front) continue;
      g.save();
      g.globalAlpha = Math.min(1, (p.life - p.t) / 0.3) * 0.9;
      g.fillStyle = '#c8141e';
      g.beginPath(); g.ellipse(d.x, d.y, p.r * 1.35, p.r * 0.5, 0, 0, 6.2832); g.fill();
      g.restore();
    } else if (front === (p.k === 'c')) {
      g.save();
      g.globalAlpha = k;
      g.fillStyle = p.color;
      g.beginPath(); g.arc(d.x, d.y, p.r * (p.k === 'c' ? 1 : k), 0, 6.2832); g.fill();
      g.restore();
    }
  }
}

// THE BANNERS, timed by the sim (m.banner / m.bannerT): KICK OFF for the 2.17s the kickoff
// holds, GOAL! for the 2.05s after a goal (HS M3/M4). They are presentation, but HS times its
// restarts off them, so they live on the match clock rather than on a CSS animation.
// When the KICK OFF ball comes in: hidden under the banner's slide-in, then from the camera.
const ZOOM_AT = 0.45, ZOOM_FOR = 0.55;
function kickoffZoom() {
  if (M.phase !== 'kickoff') return 1;
  const t = C.KICKOFF_FREEZE - M.freeze;
  if (t < ZOOM_AT) return 0;
  const k = Math.min(1, (t - ZOOM_AT) / ZOOM_FOR);
  return 1 + 7 * (1 - k) * (1 - k);          // 8x → 1x, easing out as it lands
}

// THE BANNERS, timed by the sim (m.banner / m.bannerT / m.freeze): KICK OFF for the 2.17 s the
// kickoff holds, GOAL! for the 2.05 s after a goal (HS M3/M4). HS draws them as gold-chrome
// italic lettering that slides in from the right and out to the left (KICK OFF), or flies in
// letter by letter and drops out the same way (GOAL!), with no dimming of the pitch. They are an
// HD DOM layer (#hsb) rather than pitch texels, so they are sharp on every screen.
let HSB_TXT = '';
const easeOut = (x) => 1 - (1 - x) * (1 - x) * (1 - x);
function hsbSet(txt) {
  const el = $('#hsb');
  if (txt === HSB_TXT) return el;
  HSB_TXT = txt;
  el.innerHTML = [...txt].map((c) => `<span>${c === ' ' ? '&nbsp;' : c}</span>`).join('');
  el.className = 'hsb' + (txt ? ' on' : '');
  return el;
}
function drawReady(g) {
  if (M.phase === 'over' || !(M.banner === 'goal' && M.bannerT > 0) && M.phase !== 'kickoff') { hsbSet(''); return; }
  if (M.banner === 'goal') {
    const el = hsbSet('GOAL!');
    const t = C.GOAL_BANNER - M.bannerT;                  // seconds since the goal
    const spans = el.children, n = spans.length;
    for (let i = 0; i < n; i++) {
      const tin = (t - i * 0.07) / 0.28;                  // each letter flies in from the right…
      const tout = (t - (C.GOAL_BANNER - 0.6) - i * 0.06) / 0.3;   // …and drops out in turn, all gone by the end
      const x = tin < 1 ? (1 - easeOut(Math.max(0, tin))) * 70 : 0;
      const y = tout > 0 ? easeOut(Math.min(1, tout)) * 60 : 0;
      const sweep = -Math.min(t, C.GOAL_BANNER) * 1.5;      // the word drifts left as it holds
      spans[i].style.transform = `translate(${x + sweep}vw, ${y}vh)`;
      spans[i].style.opacity = tin <= 0 || tout >= 1 ? 0 : 1;
    }
    return;
  }
  if (M.phase !== 'kickoff') { hsbSet(''); return; }
  const el = hsbSet('KICK OFF');
  const t = C.KICKOFF_FREEZE - M.freeze, T = C.KICKOFF_FREEZE;
  const x = t < 0.3 ? (1 - easeOut(t / 0.3)) * 100 : t > T - 0.3 ? -easeOut((t - (T - 0.3)) / 0.3) * 100 : 0;
  for (const sp of el.children) { sp.style.transform = `translate(${x}vw, 0)`; sp.style.opacity = 1; }

  // Desktop has no touch pad to read the controls off, so the very first kickoff lists them
  // under the banner (on the pitch, no dimming). HS has no keyboard; phones never see this.
  if (!document.body.classList.contains('no-touch') || M.score[0] + M.score[1] > 0 || M.t > C.KICKOFF_FREEZE + 0.1) return;
  const rows = [
    ['זוז', BINDS.left.filter(Boolean).map(keyLabel).join(' / ') + '  ' + BINDS.right.filter(Boolean).map(keyLabel).join(' / ')],
    ['בעיטה', BINDS.kick.filter(Boolean).map(keyLabel).join(' / ')],
    ['קפיצה', BINDS.jump.filter(Boolean).map(keyLabel).join(' / ')],
    ['כוח', BINDS.power.filter(Boolean).map(keyLabel).join(' / ')],
    ['ריצה', 'לחיצה כפולה'],
  ];
  g.save();
  g.textBaseline = 'middle';
  g.font = '700 15px -apple-system, Arial';
  g.lineJoin = 'round'; g.lineWidth = 4; g.strokeStyle = OUTLINE;
  for (let i = 0; i < rows.length; i++) {
    const y = C.H * 0.56 + i * 21;
    g.textAlign = 'right'; g.strokeText(rows[i][0], C.W / 2 + 110, y); g.fillStyle = '#dfe7f5'; g.fillText(rows[i][0], C.W / 2 + 110, y);
    g.textAlign = 'left'; g.strokeText(rows[i][1], C.W / 2 - 100, y); g.fillStyle = '#ffd166'; g.fillText(rows[i][1], C.W / 2 - 100, y);
  }
  g.restore();
}

// EVERY DOM NODE THE FRAME TOUCHES, LOOKED UP ONCE.
//
// drawHeads, paintFaces and syncHud all run on every frame, and between them they used to
// re-query a dozen elements per frame — sixty times a second, for a row of nodes that are
// written in index.html and never replaced. (The innerHTML rewrites in this file are the pick
// grid, the lobby seats, a callout and the tuner body; none of them reach into here, so none of
// these handles can go stale.) The lookups were the work; the writes are what the HUD is for.
//
// Declared above its first user on purpose: these are `const`, so a call that landed before
// this line would hit the temporal dead zone rather than a missing element.
const HUD = {
  s: [$('#s0'), $('#s1')],
  clock: $('#clock'),
  gauge: [$('.gauge.g0'), $('.gauge.g1')],
  gaugeName: [$('.gauge.g0 .nm'), $('.gauge.g1 .nm')],
  face: [$('#face0'), $('#face1')],
  head: [$('#head0'), $('#head1')],
  power: $('#powerBtn'),
  rtt: $('#rtt'),
};

// ---- DOM heads -------------------------------------------------------------
// THE HEAD IS A HEAD SOCCER SHAPE, NOT A COIN. HS's head sprite is 62 px wide and 56-57 tall on
// the 1280 frame (M3 6.8 s, M4 29.98 s, full resolution) around a 52.8 px head: a wide cartoon
// head — dome on top, full cheeks, a flat chin sitting on the collar — with one thick near-black
// keyline round it. So ours is drawn HEAD_W x HEAD_H of the hitbox diameter, in that silhouette
// (the polygon in style.css), with the card face zoomed until face and hair FILL it. The sim
// never sees any of this: its head is still the 26.4 circle, and the drawn one overhangs it a
// few px at the cheeks and chin exactly as HS's hair and cheeks overhang its own.
// Drawn at exactly the hitbox, the body showed 17 px under the chin (3.1:1 head to body) where
// HS shows 15 (3.8:1).
// RE-MEASURED 2026-09-30 at full resolution (M3 15.2 s, M4 29.98 and 31.0 s, both players, 2556 x
// 1180): HS's head sprite is 133-139 px wide and 108-113 tall, i.e. 67.7 x 55 world — 1.23:1,
// because HS stretches its whole picture 1.2x sideways (constants.js HS_STRETCH). The 62 above
// was cheek to cheek and left out the side hair, so ours was drawn 9% narrower than HS's head and
// narrower than its own 63-wide hitbox. 1.28 x 1.04 is HS's box; its chin sits 15.5 off the grass
// and its crown 70 up, as HS's do. Photo faces are cropped to the wider box (never stretched); the
// painted characters are stretched into it (paintPitchChar), as HS stretches its own sprites.
const HEAD_W = 1.28, HEAD_H = 1.04;
// The silhouette, as points in a unit box (0..1 across, 0..1 down): a superellipse that is
// ROUND on top (exponent 2.1, a dome) and squarer below (2.9: full cheeks and a flat chin),
// widest a little below the middle, the jaw drawn in a touch at the bottom corners. One list, two users: the CSS clip-path on
// the DOM head (--head-shape) and the canvas path the near net is clipped to (drawHeadNet).
const HEAD_SHAPE = (() => {
  const pts = [];
  for (let i = 0; i < 48; i++) {
    const t = (i / 48) * 2 * Math.PI, c = Math.cos(t), s = Math.sin(t);
    const n = s < 0 ? 2.1 : 2.9;
    let x = Math.sign(c) * Math.abs(c) ** (2 / n);
    const y = Math.sign(s) * Math.abs(s) ** (2 / n);
    x *= 1 - 0.1 * Math.max(0, y) ** 2;
    // the widest line sits BELOW the middle: a tall dome, then the cheeks and a short flat jaw
    pts.push([0.5 + x / 2, 0.56 + y * (y < 0 ? 0.56 : 0.44)]);
  }
  return pts;
})();
document.documentElement.style.setProperty('--head-shape',
  `polygon(${HEAD_SHAPE.map(([x, y]) => `${(x * 100).toFixed(1)}% ${(y * 100).toFixed(1)}%`).join(',')})`);
// The crop for that shape (head-crop.js opts): 1.35x tighter than the measured head, and the
// window lifted a tenth of a head so there is hair over the brow and the chin reaches the flat
// bottom. Chosen on a lineup of the album (_charshots.mjs → heads-lineup.png).
const HEAD_CROP = { zoom: 1.3, lift: -0.06 };
// The head's picture for a power that wears it (champ-vfx headArt): the face file and its frame in
// world px from the head's centre — exactly where paintPitchChar lays it in the DOM head.
function headArt(p) {
  const ch = p && p.char ? characterFor(p.char.rarity, p.char.number) : null;
  if (!ch) return null;
  const R = headR(M, p), w = 2 * R * HEAD_W, h = 2 * R * HEAD_H, f = charFrame(w, h);
  return { url: charUrl(ch, 'normal'), x: f.x - w / 2, y: f.y - h / 2, w: f.w, h: f.h, flip: p.index === 1 };
}
function headBox(p) {
  const d = headR(M, p) * 2 * SC;
  return { w: d * HEAD_W, h: d * HEAD_H };
}
// A REAL-FACE CHARACTER ON THE GRASS. The WebP carries its own keyline, lighting and silhouette
// (docs/CHARACTERS.md), so the card layers stand down (.head.char in style.css) and the art is
// laid over the head box at its built scale: the box is 100 units wide, and the file reaches
// CHAR_BOX.x/y units beyond it on the left/top so the hair can break the outline the way HS hair
// does. Characters face right; player two's is mirrored.
// THE PAINTED HEAD IS HS'S HEAD. Each character's drawn head — hair and keyline included, ch.fit —
// is ~128 x 114 frame units, 1.24x the 100 x 91.5 box the art was laid out round, so laid over the
// box at its built scale a character stood 168 px wide on HS's 2556 screen where HS's own sprite
// (hair included, M3/M4) is 135. So the art is scaled for the drawn head to BE the head box
// (HS's 1.28 x 1.04 of the hitbox), stretched sideways as HS stretches its sprites, its chin on the
// box's bottom and its middle on the box's middle. One scale for all five, so none is distorted
// against another. Returns the art's frame in px, from the head box's top-left.
const CHAR_FIT = { w: 128, h: 114, cx: 75.2, bot: 118.2 };
function charFrame(w, h) {
  const u = w / CHAR_FIT.w, v = h / CHAR_FIT.h;
  return { x: w / 2 - CHAR_FIT.cx * u, y: h - CHAR_FIT.bot * v, w: CHAR_BOX.w * u, h: CHAR_BOX.h * v };
}
function paintPitchChar(inner, ch, w, h, expr, flip) {
  warmCharacter(ch);
  const f = charFrame(w, h);
  Object.assign(inner.style, {
    left: `${f.x}px`, top: `${f.y}px`, right: 'auto', bottom: 'auto',
    width: `${f.w}px`, height: `${f.h}px`,
    backgroundImage: `url("${charUrl(ch, expr)}")`, backgroundSize: '100% 100%', backgroundPosition: '0 0',
    transform: flip ? 'scaleX(-1)' : '',
  });
  // the hit marks (style.css) sit on this face's own nose and eyes, not the photo head's
  const [nx, ny] = ch.nose || [0.5, 0.6];
  const [[bx, by], [fx, fy]] = ch.eyes || [[0.475, 0.5], [0.75, 0.5]];
  const pc = (v) => `${(v * 100).toFixed(1)}%`;
  for (const [k, v] of [['--nose-x', nx], ['--nose-y', ny], ['--eye-bx', bx], ['--eye-by', by], ['--eye-fx', fx], ['--eye-fy', fy]]) inner.style.setProperty(k, pc(v));
}
function clearPitchChar(inner) {
  for (const k of ['left', 'top', 'right', 'bottom', 'width', 'height', 'transform']) inner.style[k] = '';
}
// A PLAYER STANDING, outside a match (the home screen's podium): the match's own body (bodyArt,
// the card's kit and rarity trim) on a canvas, and the match's own head node over it, sized and
// placed as drawHeads places it — the same player you will see on the pitch, filling `host`.
// Feet on the host's bottom edge.
function paintStanding(host, card) {
  let cv = host.querySelector('canvas'), el = host.querySelector('.head');
  if (!cv) {
    cv = document.createElement('canvas');
    el = document.createElement('div');
    el.className = 'head';
    el.appendChild(document.createElement('i'));
    host.append(cv, el);
  }
  const R = C.HEAD_R, bw = 2 * R * HEAD_W, bh = 2 * R * HEAD_H, headCy = -(C.BODY_H + R - C.NECK);
  const top = headCy - bh / 2 - 4, sideW = bw * 0.75;        // the world box: the crown to the soles
  const W = host.clientWidth, H = host.clientHeight;
  if (!W || !H) return;
  const s = Math.min(W / (2 * sideW), H / (-top + 3)), dpr = window.devicePixelRatio || 1;
  const fx = W / 2, fy = H - 3 * s;                          // the feet, in host px
  cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr);
  const g = cv.getContext('2d');
  g.setTransform(dpr * s, 0, 0, dpr * s, fx * dpr, fy * dpr);
  const own = kitFor(card.rarity, card.number);
  bodyArt().lower(g, own ? { ...KIT[0], ...own } : KIT[0], TRIM[card.rarity] || TRIM.legendary, 'stand', 1);
  const w = bw * s, h = bh * s, ol = Math.max(1.5, h * 0.05);
  const ch = characterFor(card.rarity, card.number);
  el.style.width = w + 'px'; el.style.height = h + 'px';
  el.style.setProperty('--ol', ol.toFixed(1) + 'px');
  el.classList.toggle('char', !!ch);
  if (ch) paintPitchChar(el.firstElementChild, ch, w, h, 'normal', false);
  else { clearPitchChar(el.firstElementChild); paintHead(el.firstElementChild, card.rarity, card.number, w - 2 * ol, { ...HEAD_CROP, h: h - 2 * ol }); }
  el.style.transform = `translate(${fx - w / 2}px, ${fy + headCy * s - h / 2}px)`;
}
function drawHeads() {
  for (let i = 0; i < 2; i++) {
    const p = M.players[i];
    // The head is a DOM node, so a big-head pickup is a CSS size change, not a canvas one.
    // The card art is repainted at the new size rather than transform-scaled: a scaled-up
    // background is a blurry card, and the whole hook is being able to tell who it is.
    const { w, h } = headBox(p);
    const el = HUD.head[i];
    const key = `${p.char.rarity}_${p.char.number}_${Math.round(w)}`;
    const ch = characterFor(p.char.rarity, p.char.number);
    const expr = ch ? expressionFor(M, p) : '';
    if (el.dataset.card !== key) {
      // the keyline is about one texel of the half-res canvas, whatever size the head is
      const ol = Math.max(1.5, h * 0.05);
      el.style.width = w + 'px';
      el.style.height = h + 'px';
      el.style.setProperty('--ol', ol.toFixed(1) + 'px');
      el.classList.toggle('char', !!ch);
      if (ch) paintPitchChar(el.firstElementChild, ch, w, h, expr, i === 1);
      else {
        clearPitchChar(el.firstElementChild);
        // The card is painted into the box INSIDE the keyline, so it is cropped for that box.
        paintHead(el.firstElementChild, p.char.rarity, p.char.number, w - 2 * ol, { ...HEAD_CROP, h: h - 2 * ol });
      }
      el.dataset.card = key;
      el.dataset.expr = expr;
    } else if (ch && el.dataset.expr !== expr) {
      // Only the face changes: the same box, a different file (all of them already fetched).
      el.firstElementChild.style.backgroundImage = `url("${charUrl(ch, expr)}")`;
      el.dataset.expr = expr;
    }
    // Through the same projection as the body, or a player walking into the goal leaves their
    // head behind on the goal line.
    const d = depthPoint(p.x, headY(p));
    const x = OX + d.x * SC, y = OY + d.y * SC;
    // UPRIGHT. An HS head does not lean into a run — it rides level on the feet paddling under
    // it — and only tips back, with the body (drawBody), when a hit knocks the player back.
    // (caught in Nigeria's tornado he spins as he flies — hs-powers `twister`)
    const hp = headPose(p);
    el.style.transform = `translate(${x + hp.dx * SC - w / 2}px, ${y + hp.dy * SC - h / 2}px) rotate(${hp.tilt}rad)`;
    // WORN BY A POWER (champ-vfx ownsHead — the Cannoneer turned into his cannon): the power paints
    // the whole head on the layer over the heads, from his own face (headArt), so this one and its
    // dash ghosts stand aside, as for no head at all (below)
    const worn = VFXR.ownsHead(p);
    if (worn) { for (const gh of HEAD_GHOSTS[i]) gh.hidden = true; } else drawHeadGhosts(i, el, w, h);
    // ARMED: THE PLAYER GLOWS LIKE A FULL POWER BAR.
    //
    // Deliberately the BAR's gold and not the character's shot colour, which is what this
    // used to be. Armed means "the meter is full and spent the moment I reach the ball", so
    // the head and the meter are saying one thing and they should say it in one colour — see
    // the gaugeReady keyframes in style.css, which this is the head's half of.
    el.classList.toggle('armed', p.armed > 0);
    if (p.armed > 0) el.style.setProperty('--glow', '#ffc400');
    // BEHEADED (the ailment): no head for its few seconds — champ-vfx draws the empty ring.
    const gone = p.ail === 'beheaded';
    if (el.classList.contains('gone') !== gone) el.classList.toggle('gone', gone);
    if ((el.style.visibility === 'hidden') !== (gone || worn)) el.style.visibility = gone || worn ? 'hidden' : '';
    // THE HIT MARKS, one per hurt that did not knock out (`hurt`, kickDamage in sim.js) — not
    // health: HS keeps them on the face through goals and knockouts to the final whistle (M3, M4).
    // In order — blue eye, red nose, violet bruise, grey cheek — the same for both players, so the
    // first hurt already shows the blue (Idan: he never saw it when it came fourth on the CPU). HS's
    // own order varies (M4's player blue → red → grey, M3's grey → red → blue).
    // style.css paints them off --mk-v/r/u/g.
    const marks = Math.min(4, p.hurt | 0);
    if (el.dataset.marks !== String(marks)) {
      for (let k = 0; k < 4; k++) el.style.setProperty('--mk-' + 'vrug'[k], k < marks ? '1' : '0');
      el.classList.toggle('marked', marks > 0);
      el.dataset.marks = String(marks);
    }
  }
}
// Rocked back: the knockback of a kick that landed (`shoved`), or down under the stars.
const reeling = (p) => p.stunned > 0 || p.shoved > 0;
// HS tips a knocked-out head back further than a kick rocks it (M4 119.5–121 s: ~37° under the
// stars against ~25° for a boot).
const reelTilt = (p) => (p.stunned > 0 ? 0.65 : 0.45);
// The whole character tips only while a hit carries it through the air (drawBody).
const bodyReel = (p) => reeling(p) && !p.onGround;
// THE HEAD'S POSE: its tilt, and how far (world px) its centre moves for it. On the grass HS tips
// the HEAD ALONE back, about the neck — the chin stays on the body, the crown goes back away from
// the hit, the boots never leave the grass (M4 103.3–104.2 s, four boots; 119.3 s the knockout).
// In the air head and body turn as one about the head's centre (bodyReel), so it does not move.
function headPose(p) {
  if (p.ail === 'twister' && !p.onGround) return { tilt: (performance.now() / 1000) * 14 * p.side, dx: 0, dy: 0 };
  // the power cut-in's wind-up: the head alone tips back, then whips forward (champ-vfx cutTilt)
  // — unless a hit is rocking it (the lean runs on past the release). HS turns it about its OWN
  // CENTRE, over a body that does not move (M4 40.20 s: the centre stays put to 59° back, and dips
  // only 2–4 px leaning forward); turned about the neck it swung off the body and the boots showed.
  const ct = reeling(p) ? 0 : VFXR.cutTilt(p);
  if (ct) { const fwd = Math.max(0, ct * p.side) * 180 / Math.PI; return { tilt: ct, dx: 0, dy: Math.min(4, fwd / 27 * 2.5) }; }
  if (!reeling(p)) return { tilt: 0, dx: 0, dy: 0 };
  const t = -p.side * reelTilt(p);
  if (bodyReel(p)) return { tilt: t, dx: 0, dy: 0 };
  const d = headR(M, p) * HEAD_H * 0.85;              // centre to the neck, just above the chin
  return { tilt: t, dx: d * Math.sin(t), dy: d * (1 - Math.cos(t)) };
}

// The head half of a dash afterimage: see-through copies of the head node, placed where the
// body ghosts were drawn (GHOSTS, filled by draw). Cloned once per card and hidden the rest of
// the time, so a match without a dash costs one `hidden` check per copy per frame.
const HEAD_GHOSTS = [[], []];
function drawHeadGhosts(i, el, w, h) {
  const want = GHOSTS[i], pool = HEAD_GHOSTS[i];
  if (!want.length && !pool.length) return;
  if (pool.key !== el.dataset.card) {                 // new card or size: re-clone
    for (const gh of pool) gh.remove();
    pool.length = 0;
    pool.key = el.dataset.card;
  }
  while (pool.length < want.length) {
    const gh = el.cloneNode(true);
    gh.removeAttribute('id');
    gh.className = `head ghost g${i}${el.classList.contains('char') ? ' char' : ''}`;
    el.parentNode.insertBefore(gh, el);               // under the live head
    pool.push(gh);
  }
  for (let k = 0; k < pool.length; k++) {
    const gh = pool[k], q = want[k];
    if (!q) { gh.hidden = true; continue; }
    const d = depthPoint(q.x, headY(q));
    gh.hidden = false;
    gh.style.opacity = q.alpha.toFixed(2);
    gh.style.transform = `translate(${OX + d.x * SC - w / 2}px, ${OY + d.y * SC - h / 2}px)`;
  }
}

// ABOVE THE HEADS — the kickoff's YOU marker. It has to sit over a head, and a head is a DOM
// node, so it goes on the net layer (ctxNet) the same way the near net does. (A stunned player's
// stars are champ-vfx.js's now, painted with the other power effects.)
function drawOverHeads(g) {
  const t = performance.now() / 1000;
  // YOU, over the local player's head for as long as the KICK OFF banner stands (HS: the
  // bubble is up through the banner and gone the moment play starts).
  if (M.phase === 'kickoff') {
    const p = M.players[ONLINE && NET ? (NET.you ?? 0) : 0];
    if (p) youMarker(g, p, t);
  }
  TUT.drawOver(g, M);                // the tutorial's arrow at the ball
}
function youMarker(g, p, t) {
  const r = headR(M, p);
  const top = depthPoint(p.x, headY(p) - r);
  const bob = Math.sin(t * 5) * 2;
  const w = r * 2.8, h = r * 1.45, x = top.x, y = top.y - 12 - h / 2 + bob;
  const col = '#8b3dff';                                   // HS's YOU bubble is purple, whichever side
  g.save();
  // the bubble and its tail, one keyline round both
  const shape = () => {
    roundRect(g, x - w / 2, y - h / 2, w, h, h / 2);
    g.moveTo(x - 6, y + h / 2 - 1); g.lineTo(x, y + h / 2 + 8); g.lineTo(x + 6, y + h / 2 - 1);
  };
  shape(); g.lineWidth = 4; g.strokeStyle = OUTLINE; g.lineJoin = 'round'; g.stroke();
  shape(); g.fillStyle = col; g.fill();
  g.fillStyle = '#ffffff55';                               // gloss along the top
  roundRect(g, x - w / 2 + 5, y - h / 2 + 3, w - 10, h * 0.3, h * 0.15); g.fill();
  g.direction = 'ltr';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = `900 ${Math.round(h * 0.72)}px -apple-system, Arial`;
  g.lineWidth = 4; g.strokeStyle = OUTLINE; g.strokeText('YOU', x, y + 1);
  g.fillStyle = '#ffd23c'; g.fillText('YOU', x, y + 1);
  g.restore();
}

// ---- HUD -------------------------------------------------------------------
// THE TWO FACES ON THE SCOREBOARD. Where a Head Soccer scoreboard flies two national flags,
// this one shows the two cards actually being played — which is the same information and a
// better answer, because the card is a thing the player chose.
//
// No new art path and no second copy of "who is player i": the portrait goes through the
// SAME paintHead → head-crop pipeline as the head on the grass and the cards under the
// pitch, reading p.char straight off the match. So a face that is centred in its circle
// down there is centred up here, and a player who swaps card gets a new portrait for free
// on the next frame.
//
// Repainting is keyed on card AND size, so calling this every frame costs one string
// compare per player; the background only gets rewritten when the character or the screen
// actually changed. The size comes from resize() rather than from a measurement here —
// reading a box back mid-frame, after drawHeads has just written transforms, forces a
// synchronous layout sixty times a second.
let FACE_PX = 44;
function paintFaces() {
  if (!M) return;
  for (let i = 0; i < 2; i++) {
    const el = HUD.face[i];
    const p = M.players[i], { rarity, number } = p.char;
    // A real-face character pulls the same face up here as on the grass (and faces the middle).
    const expr = characterFor(rarity, number) ? expressionFor(M, p) : '';
    const key = `${rarity}_${number}_${FACE_PX}_${expr}_${CHAR_RAD.get(characterFor(rarity, number)?.dir) | 0}`;   // (repaints once the face is measured)
    if (el.dataset.card === key) continue;
    // a character fits whole inside the circle (hats and crowns included), a photo keeps its close crop
    paintHead(el.firstElementChild, rarity, number, FACE_PX, characterFor(rarity, number) ? { expr, flip: i === 1, circle: 0.86 } : { expr, flip: i === 1 });
    el.dataset.card = key;
  }
}

// THE HUD IS WRITTEN SIXTY TIMES A SECOND FOR VALUES THAT CHANGE ONCE.
//
// Assigning .textContent tears the old text node down and builds a new one even when the
// string is identical, and a custom-property write invalidates style for the subtree. Doing
// both unconditionally every frame meant the scoreboard alone dirtied layout on every frame
// of every match — measured at exactly 1.00 layout per frame, for a score that changes a
// handful of times and a clock that changes once a second. Reading these back is cheap
// (inline style and text, no geometry), so each write is now guarded by what is already there.
const txt = (el, v) => { const s = String(v); if (el.textContent !== s) el.textContent = s; };
const prop = (el, k, v) => { if (el.style.getPropertyValue(k) !== v) el.style.setProperty(k, v); };

function syncHud() {
  txt(HUD.s[0], M.score[0]);
  txt(HUD.s[1], M.score[1]);
  const clk = HUD.clock;
  // M:SS rather than a bare count of seconds — see clockText. The board is a football
  // scoreboard now and "59" on one is a shirt number.
  txt(clk, clockText(M.clock, M.golden));
  clk.classList.toggle('low', !M.golden && M.clock <= 10);
  paintFaces();
  for (let i = 0; i < 2; i++) {
    const p = M.players[i];
    const gEl = HUD.gauge[i];
    const gv = gaugeView(p);
    const armed = gv.armed;
    // THE PRESS EMPTIES THE BAR (HS M4 36.49 s) and the refill climbs from there while the
    // head glows; the `armed` class and the ⚡ in the name are what say "loaded, go and touch
    // the ball". See gaugeView.
    //
    // The fill is ONE continuous ramp painted across the whole track and revealed by a
    // clip, rather than a growing box. Growing a box squeezes the gradient into whatever
    // is filled, so the colour under the tip never changes and you get a shorter rainbow
    // instead of a climbing one. Revealing a fixed ramp is what makes the leading edge
    // travel green -> yellow -> orange -> red with nothing to step over.
    // in half-percent steps: written every frame it restyled (and restarted the clip transition
    // of) the bar 60 times a second while it filled; 0.5 % is 75 ms of fill, smoothed by the .08 s transition
    prop(gEl, '--p', gv.pct - (gv.pct % 0.5) + '%');
    gEl.classList.toggle('full', gv.full);
    gEl.classList.toggle('powered', armed);
    txt(HUD.gaugeName[i], 'POWER');                  // HS letters the bar POWER; the arm shows as the glow
  }
  const me = ONLINE ? NET.you : 0;
  const mine = M.players[me];
  const pb = HUD.power;
  // Up only when a press would arm: HS hides the POWER plaque on the press and shows it again
  // when the bar is full (M4 36.56 s → 54.88 s). The glow on the head is what says armed.
  const ready = gaugeView(mine).button;
  if (!ready && pb.classList.contains('ready')) {
    pb.classList.add('fired');                     // the flash, then the fade (style.css)
    requestAnimationFrame(() => pb.classList.add('fade'));
    setTimeout(() => pb.classList.remove('fired', 'fade'), 180);
  }
  pb.classList.toggle('ready', ready);
  txt(HUD.rtt, ONLINE ? `${NET.rtt}ms` : '');
}

// ═══════════════════════════════════════════════════════════════════════════
// TUNER — drag the feel while the match is running
// ═══════════════════════════════════════════════════════════════════════════
const RANGES = {
  // Absolute per-second values now — the PACE dial that used to rescale them is gone — so the
  // ranges sit round Head Soccer's measured numbers (PLAYER_SPEED 195, JUMP_V 221, DASH_V 1680 — HS's level 0).
  PLAYER_SPEED: [80, 600], SLIP_ACCEL: [200, 5000],
  PLAYER_GRAV: [200, 2000], JUMP_V: [120, 600], JUMP_REJUMP: [0, .3], DASH_V: [300, 3000], DASH_TIME: [.016, .3],
  BOOT_R: [4, 20], BOOT_BOUNCE: [0, 1], BOOT_GRIP: [0, 1], KICK_REACH: [20, 130], KICK_R: [10, 60],
  KICK_TIME: [.05, .6],
  BALL_GRAV: [200, 2000], BALL_BOUNCE: [.2, 1], BALL_AIR: [.97, 1], BALL_GROUND_FRICTION: [.9, 1],
  BAR_BOUNCE: [0, 1], CEIL_BOUNCE: [0, 1], CEIL_KEEP_X: [0, 1],
  BALL_MAX_SPEED: [300, 2000],
  GOAL_H: [90, 300], GOAL_W: [40, 160], HEAD_R: [16, 60], GROUND_Y: [360, 500],
  GAUGE_PASSIVE: [0, .25], GAUGE_LEAD: [0, 6], POWER_CUTIN: [0, 3], POWER_BLOCK_STUN: [0, 2],
  POWER_SHOT_SPEED: [300, 3200],
  POWER_SHOT_LIFE: [.4, 4], POWER_BLOCK_REBOUND: [0, 1],

  COUNTER_WINDOW: [40, 320], MATCH_DURATION: [15, 180],
  // jump feel
  COYOTE_TIME: [0, .3], JUMP_BUFFER: [0, .3],
  // kick shaping
  // tackling
  TACKLE_PUSH: [0, 900], TACKLE_LIFT: [0, 600], TACKLE_IMMUNE: [0, 4], TACKLE_SHOVE: [0, 1.5],
  // The knockdown a power can cause. The health dials (KICK_DAMAGE, HP_*) that sat here went
  // with the hidden health itself — Head Soccer has none.
  STUN_TIME: [.2, 3],
  // impact
  HIT_STOP_KICK: [0, .2], HIT_STOP_POWER: [0, .3], HIT_STOP_TACKLE: [0, .2],
  BALL_IDLE_RESET: [2, 20],
};
const BASE = C.snapshot();

function buildTuner() {
  const body = $('#tunerBody');
  body.innerHTML = '';
  // Read the LIVE values, not the boot snapshot: a reset moves every row at once, and a panel
  // still showing their old values is worse than no panel.
  const cur = C.snapshot();
  for (const k of C.TUNABLE) {
    const [lo, hi] = RANGES[k] || [0, BASE[k] * 3 || 1];
    const stepv = (hi - lo) / 200;
    const row = document.createElement('div');
    row.className = 'tune-row';
    row.innerHTML = `<label>${k}</label><output>${fmt(cur[k])}</output>
      <input type="range" min="${lo}" max="${hi}" step="${stepv}" value="${cur[k]}">`;
    const inp = row.querySelector('input'), out = row.querySelector('output');
    inp.oninput = () => {
      const v = +inp.value;
      out.textContent = fmt(v);
      C.tune({ [k]: v });
      if (k === 'HEAD_R' || k === 'GROUND_Y') { for (let i = 0; i < 2; i++) $('#head' + i).dataset.card = ''; }

    };
    body.appendChild(row);
  }
}
const fmt = (v) => (Math.abs(v) < 10 ? (+v).toFixed(3).replace(/0+$/, '').replace(/\.$/, '') : Math.round(v));

$('#gear').onclick = () => { $('#tuner').classList.toggle('hidden'); };
$('#sndBtn').onclick = () => {
  const on = !audioEnabled();
  setAudioEnabled(on);
  $('#sndBtn').textContent = on ? '🔊' : '🔇';
  $('#sndBtn').classList.toggle('off', !on);
  if (on) SFX.whistle();          // also serves as the WKWebView audio unlock gesture
  if (on && running && !paused) startBed();
};
$('#tunerClose').onclick = () => $('#tuner').classList.add('hidden');
$('#tunerReset').onclick = () => { C.tune(BASE); buildTuner(); for (let i = 0; i < 2; i++) $('#head' + i).dataset.card = ''; };
$('#tunerCopy').onclick = async () => {
  const now = C.snapshot();
  const diff = {};
  for (const k of C.TUNABLE) if (Math.abs(now[k] - BASE[k]) > 1e-9) diff[k] = +now[k].toFixed(4);
  const text = JSON.stringify(diff, null, 2);
  try { await navigator.clipboard.writeText(text); $('#tunerCopy').textContent = 'הועתק ✓'; }
  catch { $('#tunerCopy').textContent = text; }
  setTimeout(() => ($('#tunerCopy').textContent = 'העתק JSON'), 1600);
};

// ═══════════════════════════════════════════════════════════════════════════
// BOOT
// ═══════════════════════════════════════════════════════════════════════════
(async function boot() {
  try {
    const res = await fetch('data/head-anchors.json');
    if (res.ok) ANCHORS = await res.json();
  } catch { /* fall back to the centre-of-card default */ }

  // The socket opens on every page, whatever mode it ends up in: that is how the server counts
  // who is playing (showOnline). Online play reuses this same connection.
  try { net(); } catch { /* no host to reach (a file:// page) — just no count */ }

  // ?me=legendary_3&foe=epic_7&diff=4 — so a screenshot harness can pin a matchup.
  const q = new URLSearchParams(location.search);
  const DEV_HOST = IS_DEV_HOST;
  // ?hs=1 — the Head Soccer ruleset switch (C.HS, see shared/constants.js), for trying the
  // migration on a phone. Dev hosts only, like ?unlockall: on production a URL must not be
  // able to change the rules. Set here at boot, before any match is created.
  if (DEV_HOST && q.has('hs')) C.setHS(q.get('hs') !== '0');
  for (const [key, who] of [['me', 'me'], ['foe', 'foe']]) {
    const v = q.get(key);
    if (!v) continue;
    const [r, n] = v.split('_');
    if (!(RARITIES.includes(r) || r === MYTHIC) || !(+n >= 1 && +n <= MN.cardsIn(r))) continue;
    // The album gates the URL too. Greying a card out in the picker is not a guard if
    // `?me=legendary_1` walks straight past it — and inside the app this query string is one
    // WebView inspector away. The opponent stays free: choosing who to play against is not a
    // claim to own them.
    // (On a dev machine or the local network any of the four Mythics plays, to try each one's
    // power colour — a testing link, like ?unlockall.)
    if (who === 'me' && !owns(r, +n) && !(DEV_HOST && r === MYTHIC)) continue;
    pick[who] = { rarity: r, number: +n };
  }
  // (?pickups and ?cards used to switch the two power systems on and off from a URL. Both
  // systems are gone — see archive/README.md — so the flags are gone with them rather than
  // left as links that quietly do nothing.)
  // (?pace= used to run the whole match in slow motion. The PACE dial is gone — every constant
  // is Head Soccer's own per-second number now — so the flag went with it.)
  // ?points=N / ?points=inf / ?resetstats — testing links for the upgrade shop: N Arcade Points
  // more, as good as endless (9,999,999,999 — every stat to 10 costs 2,557,500), or a fresh player on
  // level 0 with none. A dev machine or the local network only, like ?unlockall.
  // ?lv=power:0 (or speed:3,kick:10) sets those stat levels, points untouched.
  if (DEV_HOST && (q.has('points') || q.has('resetstats') || q.has('lv'))) {
    if (q.has('resetstats')) STATS = UPG.freshStats();
    for (const part of (q.get('lv') || '').split(',')) {
      const [k, v] = part.split(':');
      if (UPG.STAT_KEYS.includes(k) && v !== undefined) STATS = UPG.setLevel(STATS, pick.me, k, v);   // (the card in use)
    }
    if (q.get('points') === 'inf') STATS = { ...STATS, points: 9999999999 };
    else {
      const add = Math.max(0, Math.floor(Number(q.get('points')) || 0));
      if (add) STATS = { ...STATS, points: Math.min(9999999999, STATS.points + add) };
    }
    UPG.saveStats(STORE, STATS);
  }
  if (q.has('diff')) pick.level = Math.max(0, Math.min(5, +q.get('diff')));

  buildTuner();
  if (q.has('solo')) window.BOT_OFF = true;
  // ?stage=japan|harbor|china|airbase|jungle|temple|factory pins one, for screenshots.
  // ?stage= pins any of the eleven. Falls back to the old lookup so an unknown id still
  // yields a stage rather than a blank screen.
  if (q.has('stage')) PIN_STAGE = findStage(q.get('stage')) || stageById(q.get('stage'));
  if (q.has('room') && ROOM_FIRST) {
    // the first launch comes first: PENDING_ROOM opens the lobby when the tutorial is over
  } else if (q.has('room')) {
    // A share link is an invite: land straight in the lobby, pre-joined.
    const code = String(q.get('room')).trim().toUpperCase().slice(0, 4);
    $('#codeInput').value = code;
    openLobby('join', code);
    dropRoomParam();
  } else if (q.has('play')) startMatch();
  // ?arcade opens the board; ?arcade=7 starts stage 7 — if, and only if, it is unlocked.
  else if (q.has('arcade') || q.has('unlockall') || q.has('resetarcade')) {
    // ?unlockall / ?resetarcade — testing links: every stage open, or a fresh campaign, on this
    // device. Only on a dev machine or the local network, never on production: there they would
    // hand anyone all 45 champions for typing a word.
    if (DEV_HOST && (q.has('unlockall') || q.has('resetarcade'))) {
      PROG = ARC.parseProgress(JSON.stringify({ v: 1, cleared: q.has('unlockall') ? 45 : 0, record: {} }));
      ARC.saveProgress(STORE, PROG);
      ARC_SEL = ARC.currentStage(PROG);
    }
    const n = Number(q.get('arcade'));
    if (!(n && startArcadeStage(n))) openArcade();
  }
})();

// Handy from the console / screenshot harness. MATCH must be a live getter — Object.assign
// would copy the value at boot (null) and every probe would read stale.
// goalBox/depthPoint are here so a harness can ask the SAME geometry the renderer drew with
// where a body in the net should have landed, instead of re-deriving it and drifting.
Object.assign(window, { goalBox, goalAt, depthPoint, INSIDE_Z });
// drawBody, for looking at the sprite itself at a zoom a 79px body can be judged at. The
// boots are 23px long on screen and no screenshot of a match will ever settle whether one
// reads as a football boot — see _bootshots.mjs, which calls this.
Object.assign(window, { drawBody, HEAD_CROP, HEAD_W, HEAD_H });
Object.assign(window, { C, startMatch, pick, paintHead, callout, VFXR, drainEvents });
// The arcade, for the harness: the same entry points the buttons use, and the live progress.
Object.assign(window, { startArcadeStage, startTournamentMatch, openArcade, openModes, selectStage, CHAMPIONS });
Object.defineProperty(window, 'TOURNEY', { get: () => TOURNEY });
Object.defineProperty(window, 'ARCADE', { get: () => ARCADE });
Object.defineProperty(window, 'ARCADE_PROGRESS', { get: () => PROG });
// The measured head anchors, for the crop tools — see head-crop.js and test-heads.mjs.
Object.defineProperty(window, '__ANCHORS', { get: () => ANCHORS });
Object.assign(window, { headCrop });
// The real-face characters, for _charfaces.mjs: re-render the pick slots, end a match on demand.
Object.assign(window, { endMatch, characterFor, MENU });
Object.defineProperty(window, 'MATCH', { get: () => M });
Object.defineProperty(window, 'TUTORIAL', { get: () => TUT });
Object.defineProperty(window, 'TEAMS_UI', { get: () => TEAMS_UI });
Object.defineProperty(window, 'PROFILE', { get: () => PROFILE });
Object.defineProperty(window, 'ARENA_UI', { get: () => ARENA_UI });
Object.defineProperty(window, 'ARENA_RES', { get: () => ARENA_RES });
Object.defineProperty(window, 'MODE', { get: () => MODE });
Object.assign(window, { playArena });
Object.defineProperty(window, 'NET', { get: () => NET });
Object.defineProperty(window, 'AUDIO_STATE', { get: () => audioState() });
Object.defineProperty(window, 'AUDIO_LEVEL', { get: () => audioLevel() });
Object.defineProperty(window, 'VOICE_LEFT', { get: () => voiceLeft() });
Object.defineProperty(window, 'HELD', { get: () => held });
Object.defineProperty(window, 'EVENTS', { get: () => EVENT_LOG });
// Which backdrop is live. A getter, not a copy: STAGE is reassigned on every kickoff, so a
// value captured at boot would report the first match forever.
Object.defineProperty(window, 'STAGE', { get: () => STAGE });
Object.defineProperty(window, 'STAGE_POOL', { get: () => POOL.map((s) => s.id) });
