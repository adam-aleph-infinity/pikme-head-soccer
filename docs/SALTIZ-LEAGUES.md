# Saltiz weekly leagues — signed results (server/saltiz.js)

Saltiz pays a separate weekly-league score (15 points a game, at most 3 a day across its games) for a **completed,
verified** game. A score the phone reports is never proof, so this server signs a result **only for an arena match
between two players that its own simulation refereed**:

| match | result signed? |
|---|---|
| arena, two players (server-authoritative) | yes — `room: 'public'` |
| arena vs the CPU (played on the phone, `arenaLocal`) | no |
| a friend's room (code / link) | no — a friendly match |
| a forfeit (`left`) | no — not completed |

Nothing here changes trophies, the road, the teams' week, play stats or any message the game already sends.

- **Identity**: the Saltiz app injects `window.PIKME_HEADS_TOKEN` before the page boots; the page sends it in every hello
  (`saltiz`). The server binds the member only when it verifies: HS256 with `HEADS_TOKEN_SECRET`, `aud: 'heads-play'`,
  not expired, no `id` claim. No token / a bad one → the player plays exactly as today and gets no result.
- **Result**: at the final whistle (`league.over`, never `localOver`'s CPU match, never a forfeit), one
  `{ type: 'saltizResult', receipt }` to each signed-in player alone. The receipt is HS256 with the same secret:
  `{ v: 1, sub, aud: 'heads-match', mid, iat, exp: +10 min, result, gf, ga, dur, me, room: 'public', mode: 'arena' }`.
  `mid` = random boot id + counter (never repeats across restarts). `me` = seconds the player held a button, a gap
  longer than 10 s not credited (the rule of pikme-football-mock's receipt).
- **Relay**: the page posts `{ type: 'heads-result', receipt }` to `window.ReactNativeWebView`; the app sends it to
  pikme-server `POST /handle-leagues/heads/result`, which verifies it and applies the league's rules (≥ 20 s, public,
  eligible account, dedupe, the shared daily cap).
- **Switch**: `HEADS_TOKEN_SECRET` unset = all of this is off (the default). The same value must be set on pikme-server.

Tests: `node test-saltiz.mjs` (pure + a real server: two players, no token, a bad token, the CPU, a forfeit, a friend's room).
