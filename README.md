# Tempo

A League of Legends teacher that works **before** and **after** the game, never during it.

- **Draft**: follows your champion select live and suggests several picks and bans with the reasoning (what you play well, the lane matchup, what your team needs, what is winning on this patch). A guide at the top reads where you are in the draft: good blind picks while your lane opponent is unknown, answers once they show (the bot lane is read as a 2v2), and picks that pair with your lane partner, jungler and team. A practice lab lets you rehearse any draft without the client.
- **Matchup briefing**: who has the edge at each stage, how both champions trade, which abilities to play around, what to do and avoid, build notes for the enemy team, and three things to remember for the loading screen.
- **Debrief**: every game is reviewed. What went well, what cost you (with timestamps and numbers), one thing to work on, a gold chart with your key moments, and stats against your lane opponent. Supports are reviewed on income instead of farming: gold against other supports, how early the support item paid out, and gold left unspent.
- **Progress**: patterns that repeat across games, strengths, per-champion results, and up to three measurable goals that each debrief checks.
- **Champions**: how each champion plays and how to play against it, plus any matchup on demand.

## The Mac app

```bash
npm install
npm run package
```

That builds `release/Tempo-darwin-arm64/Tempo.app` (about 255 MB, nearly all of it the Electron runtime). Drag it to Applications. It is not signed with an Apple Developer ID, so the first launch may need right-click, Open.

- The server runs inside the app; there is no terminal and no separate process to start.
- Closing the window frees the interface's memory. Tempo stays in the menu bar, keeps following the League client, opens its window when champion select starts and notifies you when a debrief is ready.
- "Start at login" is in the menu bar menu.
- Your settings, API key, history and win-rate sample live in `~/Library/Application Support/Tempo/data`.

## Run it from source

```bash
npm install
npm run build
npm start
```

That opens http://localhost:5175 in the browser. Needs Node 24 or newer.

| Command | What it does |
| --- | --- |
| `npm run app` | Builds and runs the desktop app without packaging. |
| `npm run package` | Builds the Mac app. |
| `npm start` | Runs the server and opens the UI in a browser. |
| `npm run dev` | API server with reload plus the Vite dev server. |
| `npm run demo:live` | Simulated League client: watch a full champion select, game and post-game without queueing (port 5180, separate data). |
| `npm test` | 143 tests. |
| `npm run validate:profiles` | Checks every champion profile against the current patch's game data. |

## Where the data comes from

| Source | Needs | Gives |
| --- | --- | --- |
| League client (local) | The client running | Live champion select, your account, rank, mastery, match history |
| Riot API | An API key (Settings) | Richer match data and timelines, plus a sample of current-patch ranked games around your rank for win rates, matchups, lane pairings, builds and benchmarks |
| Data Dragon | Nothing | Champions, abilities, items, runes for the current patch |
| Sample games | Nothing | 20 generated games so the app is usable before anything is connected |

With no key and no client you see sample games. With only the client, everything works except sampled win rates. With a key, everything works.

## Staying current with the meta

Nothing about champion strength is hardcoded.

- Game data reloads when a new patch ships.
- Win rates, matchups, builds and benchmarks are rebuilt from games on the current patch. Early in a patch the previous patch is blended in at reduced weight; small samples are pulled toward 50%.
- Champion knowledge (`server/knowledge/profiles/*.json`) describes durable things: kit shape, power curve, how to trade, what beats it. Each file records the patch it was reviewed on, and the validator catches renamed abilities. A champion with no profile gets a generated stand-in marked "not reviewed".

## Fair play

Built to Riot's third-party rules (see `NOTES.md` for the sources):

- No advice during a live game. The in-game data feed is never read; the plan shown in game is frozen from champion select.
- Read-only. The client module refuses anything but GET; it never picks, bans or accepts.
- Ranked anonymity. Only champions and positions are read from champion select, never who the players are.
- Suggestions always offer several options with reasons, never a single answer.

## Resource use

Tempo sits next to a game all day, so it is built to stay out of the way:

- The background sampler stops from champion select until the game's stats are in, and slows down as the sample for the current patch grows (flat out below 1,500 games, then one request every 5 seconds, then one a minute).
- Lists, counts and trends never load full match records; only opening a debrief does. Every API route answers in about 2 ms or less.
- With the window closed the app uses about 70 MB and no measurable CPU.
- Real blur is used only on a few surfaces (sidebar, banners, focus panel, dialogs). Cards are translucent without blur, so scrolling stays cheap.

## Layout

```
shared/types.ts          contracts shared by server and UI
server/app.ts            orchestration: identity, sync, debriefs, live draft
server/index.ts          HTTP API (loopback only) + static UI
server/lcu/              League client connector (read-only)
server/riot/             Riot API client, rate limiter, match normaliser, sync
server/meta/             current-patch sample: store + background sampler
server/engine/           draft, matchup, synergy, composition, debrief, trends, goals
server/knowledge/        champion profiles
server/demo/             sample game generator
web/                     React UI
electron/                Mac app shell: window, menu bar icon, notifications
scripts/                 app build, dev runner, simulated client, profile validator
```
