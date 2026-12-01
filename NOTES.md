# Notes for later

## Not verified yet (needs things this machine did not have)

1. **The end-of-game hand-off after a matchmade game.** The real client is otherwise verified on this machine (EUW account): connection, account, rank, mastery, 40 ranked games with debriefs, and a live champion select in a custom draft lobby (ban phase, pick phase, lock-in, plan frozen at game start, quiet in-game state). Not yet seen for real: a ranked or normal game ending and its debrief appearing by itself. Custom games are deliberately not reviewed, so the test lobby could not show it.
2. **Live Riot API calls: verified** with a personal key on this machine. Account lookup, rank, mastery, match ids, matches and timelines all work; the 40 most recent games were replaced by the richer Riot records and the sampler runs. Still unseen: behaviour when the rate limit is actually hit (429), and how long a just-finished match takes to appear.
3. **Win rates, matchup data, builds, benchmarks at a useful sample size.** The sampler works and feeds the UI, but it had only counted about a hundred games when last checked. Tier lists and matchup win rates need a few thousand before they mean much, so how they read at scale has not been reviewed.
4. **Champion profiles flagged low-confidence by their authors**: Locke (written purely from ability text; roles are a guess), Yunara, Zaahen, Ambessa, Aurora, Mel, Milio, Hwei, K'Sante, Shyvana and Skarner (reworks), Naafiri, Smolder (stack thresholds from memory), Viktor. Thinner than the rest: Yorick, Yuumi, Zac, Ziggs, Zilean, Zoe, Zyra. Worth a read by someone who plays them.

## What the real client taught us (fixed)

- The client's match history has no position field, and its old lane/role values are often wrong (a support tagged "MIDDLE / SOLO"). Roles are now inferred from where each player stood in the laning phase, Smite, farm and champion play rates.
- It reports no time spent dead, no healing or shielding on allies, no ward or item events and no plates. Time dead is estimated from the timeline; the others are skipped rather than shown as zero.
- Overall scores bunched between 37 and 68, so nothing graded above B. They are now spread around 50 (an average game sits on the B/C line), calibrated on those 40 games.
- "Died before an enemy objective" fired in 26 of 40 games because it counted deaths in the objective fight itself. It now counts only being picked off beforehand.
- Champion comfort ignored role: twelve support games on Lulu made her a "comfort" mid pick. Comfort is now weighted by the role the games were played in.
- Matchup scoring counted "poke", "kiting" and "long range" as three separate weaknesses for melee champions. They are now one, and engage supports are no longer marked down for being outranged.

## What the live Riot API taught us (fixed)

- The League client and the Riot API use different ids for the same account (the API encrypts ids per key). Asking the API about the client's id returns HTTP 400. Tempo now looks up the API-side id from the Riot ID, uses it only for API calls, and stores every game under one player id.
- A startup race made the first sync use the client's history even when the key worked. The key is now checked before the first sync, and a sync requested mid-sync runs right after.
- The sampler had nowhere to go when the player's own games were already counted. It now branches out from the other players in those games.
- An HTTP 400 was reported as "could not reach the Riot API". It now says the request was rejected.
- Match data includes a team objective called `voidGator` that Tempo does not know about and ignores.

## Desktop app: not verified

- Start at login, the "debrief ready" notification and the window opening by itself at champion select are written but have not been exercised in the packaged app.
- CPU use during a real champion select and a real game has not been measured; the sampler's pause is covered by tests only.
- At start-up the Riot key is assumed valid while it is checked, so an expired key shows as working for a moment.

## Known limits

- A development API key expires every 24 hours. For daily use, register a personal product on developer.riotgames.com (keeps the same rate limits, does not expire).
- The meta sample grows at roughly 25 to 40 games a minute at personal-key limits (measured: 109 in the first 150 seconds) and is seeded from your own games, so it reflects your rank bracket, not high elo. Thin matchups fall back to champion knowledge.
- Debrief "you were dead for this objective" uses estimated respawn timers (the timeline has no respawn events).
- Bot lane is briefed as a 1v1 against the same-role opponent plus the other enemy's key ability; it is not a full 2v2 read. Pick suggestions and the draft guide do weigh the other enemy in the lane (35% of the matchup), from champion knowledge only.
- Synergy (kill lane, protect the carry, gank setup and so on) is read from the champion profiles' traits. Sampled results for a pair are blended in from 10 games, but pairings are only counted from games sampled after this was added, so that data starts empty and the read is knowledge-only for a while.
- Blind-pick safety uses sampled matchups only once a champion has 60 sampled lanes in the role; below that it is the kit read. For junglers no blind list is shown.
- A support's "support item wards" time is the first ward placed from the support item. The match data has no event for the item's quest upgrade, so this is the upgrade plus the next trip to base, not the upgrade itself. The typical time (8:25, about 55 seconds either way) was measured on the 60 supports in 30 real games around this account's rank; it is a constant in `server/engine/debrief/rules/income.ts`, not a sampled benchmark.
- The built-in support gold benchmark (270 per minute) is lower than what the live sample shows (about 315). It only applies before a sample exists.
- Enemy roles in champion select are inferred from play rates, so an off-meta flex pick can be read into the wrong lane.
- Other players' names are stored inside saved game records (they come with the match data) but are never sent to the UI.

## Before sharing this with other people

- Riot requires products to be registered and approved on the developer portal, and a production key for public use. Using the League client API should be declared in that registration.
- "Tempo" is a working name; check it is free.
- Sign and notarize the Mac app (needs an Apple Developer ID). It is ad-hoc signed today, which is fine on this Mac but triggers Gatekeeper warnings elsewhere.
- The app has only been built and run on Apple Silicon.

## Ideas not built

- AI coach: a written narrative and "ask about this game" on top of the debrief data. Deliberately left out for now: it needs an Anthropic API key and could not be tested here.
- Jungle pathing and support roam reviews from position data.
- Comparing a debrief against the pre-game plan automatically ("the plan said respect level 6; you died at 6:40").
- Champion pool advice ("three champions cover 80% of your games; this one is dragging your win rate").
- Per-rank benchmarks from the high-elo ladder as an alternative comparison.

## Riot policy sources

- General policies: https://developer.riotgames.com/policies/general (no altering game goals, no unfair advantage, no de-anonymising players, no MMR calculators, products "may highlight decisions that are important" and should offer choices).
- League of Legends docs: https://developer.riotgames.com/docs/lol (no dictating player decisions, no session-specific information the player would not already have, static pre-game data is fine, the client API is unsupported and should be declared).
- Player-facing stance: https://support-leagueoflegends.riotgames.com/hc/en-us/articles/225266848
