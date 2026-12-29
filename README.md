# Rally 🏀

**A shared real-time match companion where every client derives the same clock, and the server only steps in where trust matters.**

Everyone who opens Rally sees the exact same second of a replayed basketball game: France v Australia, the bronze medal game of the 2019 FIBA World Cup. Join with a nickname, make three predictions, and climb a shared leaderboard against other visitors and three CPU players. No accounts, no money, just points.

**▶ Demo: [rally.lucas-attali.me](https://rally.lucas-attali.me)**

**📖 Full technical write-up: [lucas-attali.me](https://lucas-attali.me/en/projets/rally/write-up)**

---

## What you see

- **One line tells the game.** The lead is drawn over time: France above, Australia below. A solid marker shows where everyone is right now, a dashed one shows where picks close.
- **Three predictions per loop.** Who leads at quarter time, who is top scorer at half time, who wins bronze. Each one is worth 10 points. You can change your pick until picks close.
- **A leaderboard you can check.** Every row shows how each prediction went. Tied players share a rank, and CPU players are always labelled.
- **A sponsor that does not exist.** A made-up coffee roaster presents the second prediction and half time, always labelled as a fictional brand. Its [real numbers](https://rally.lucas-attali.me/campaign) are public.
- **A feed with real-world flaws.** The game comes in message by message from a made-up data provider. Some messages are late, some come twice, some are wrong and corrected later. A log at the bottom of the page lists every one, and every loop still ends on the real score.
- **A replay that says so.** The Replay label sits next to the name in every state, and the words "Simulated feed" stay in view while the page follows the feed. A loop lasts a little over two minutes, then the game tips off again.

The interface follows your system's light or dark setting, works with a keyboard, respects reduced motion and never relies on colour alone.

## The two rules that shape the system

1. **Derive, don't store.** The whole game clock is one fixed timestamp (`baseStartedAt`) in DynamoDB. Current event, loop index and breaks are all modulo arithmetic, computed on demand. The game "runs" around the clock because nothing has to run at all.
2. **The server only stores what cannot be derived.** Presence, nicknames, the picks of the current loop, the messages received from the feed and the daily totals of the campaign. CPU decisions, correct answers, points and tie-aware ranks are never stored: they are derived on demand by the same engine, in the browser and in the Lambda.

No process drives the game. One Lambda plays the data provider while someone is active, then stops. Without it, every page plays the same script by itself. The server's own clock says whether a pick arrived while picks were open, and when a missing message has been missing for too long. Everything else in the leaderboard depends on the loop, the sequence, the picks and the messages.

## Architecture

```
            ┌────────────────────────── AWS (eu-west-3, SAM) ─────────────────────────┐
            │                                                                         │
 Browser ───┼─ GET anchor ──► Lambda rally-state ──► DynamoDB RallyState (the fixed   │
   │        │   (Function URL, returns serverNow      baseStartedAt anchor)           │
   │        │    for clock offset sync)                        ▲                      │
   │        │                                                  │ ensure/self-heal     │
   │        │                              EventBridge (1h) ──► Lambda rally-roll     │
   │        │                                                                         │
   ├────────┼─ GET numbers ─► Lambda rally-stats ──► RallyStats (campaign totals      │
   │        │   (Function URL)                       per day)                         │
   │        │                                                                         │
   └─ WSS ──┼─► API Gateway WebSocket ──► Lambda rally-ws ──► RallyConnections        │
            │   $connect / join / pick /    (referee: lock,    RallyNames (nickname   │
            │   sync / seen / watch /       leaderboard on     lease)                 │
            │   $disconnect                 demand)            RallyPicks (per loop)  │
            │        ▲                         │               RallyStats             │
            │        │                         │ starts it when a visitor is active   │
            │        │                         ▼                                      │
            │        │ each message     Lambda rally-feed (the made-up provider)      │
            │        │                         │ one message at a time                │
            │        │                         ▼                                      │
            │        └──────────────── Lambda rally-ingest ──► RallyFeed (per loop)   │
            └─────────────────────────────────────────────────────────────────────────┘

 Front: Next.js on Vercel. Derives the sequence and the loop from the shared
 clock, merges the messages of the feed into the score, and asks the server for
 the leaderboard when picks close, when a result lands and when it changes or
 becomes official. Falls back to a local replay if the anchor is unreachable.
```

**Key mechanics**

- **Shared clock**: clients fetch the anchor once, compute `offset = serverNow - Date.now()`, then derive everything from `Date.now() + offset`. The client interval only repaints. It owns no state.
- **Identity = the connection**: on `pick`, the server uses the nickname stored against your `connectionId`. Names inside a pick are never trusted. A random token kept in the tab lets you take your spot back after a reload. Only a hash of it reaches the database.
- **Server-side lock**: the Lambda derives the current sequence from the same anchor as the browser and rejects any pick outside its window. Choices stay hidden from other players until picks close.
- **Leaderboard on demand**: ranks are never stored. Clients ask when picks close, when a result lands and when it changes or becomes official. The Lambda folds the stored picks and the messages of the loop with `@rally/engine`.
- **A merge, not a queue**: every message has an id, a version and a planned time. The state of the game is the highest known version of each event, so the order of arrival and the copies change nothing. The browser and the Lambda run the same merge.
- **Provisional, then official**: a result counts as soon as it is known, and a correction can still change it. It becomes official once its corrections are in, about nine seconds later. The sponsor thanks the winners and counts the picks only then.
- **Nobody waits for a silent feed**: a message still missing three seconds after its time is filled in from the script, on the page and on the server. If nothing comes at all, the script plays without delay. The log never shows a filled-in message as received.
- **One provider at a time**: an active visitor starts `rally-feed`, and a lease taken with a conditional write keeps the others from starting it again. It stops when the room is empty, or after about 15 minutes without a gesture.
- **Atomic nickname lease**: `join` claims a name with a single conditional write to `RallyNames`. DynamoDB serialises conditional writes, so two people claiming the same name in the same millisecond can never both win. A dropped player keeps the name for five minutes.
- **Views without tracking**: a view counts when at least half of the prediction panel stays on screen for one second. The Lambda counts it at most once per connection and per loop, with a conditional write. Picks are counted once per loop, after the official result. Only daily totals are kept, with no nickname, cookie or IP address.
- **Deterministic CPU players**: a seeded PRNG (xmur3, then mulberry32, 32-bit integer ops) keyed on `(cycleIndex, predictionId, botId)`. Same decisions everywhere, zero communication, fresh behaviour every loop.
- **Tie-aware shared ranking**: standard competition ranking (1, 2, 2, 4). Tied players are ordered by code-unit comparison, not `localeCompare`, which depends on the locale and would break determinism across clients.

The product and architecture decisions behind all this are in [docs/decisions.md](docs/decisions.md).

## Monorepo

```
packages/engine    @rally/engine: pure TypeScript, no I/O. Event stream, shared clock,
                   feed script and merge, state folds, prediction resolution, CPU
                   players, leaderboard. The same code runs in the browser and in
                   the Lambdas.
apps/web           @rally/web: Next.js App Router front (Vercel).
apps/backend       AWS SAM project (outside the pnpm workspace): template.yaml,
                   6 Lambdas (state / roll / ws / stats / feed / ingest), Node 24
                   on arm64.
```

## Run it locally

You need Node 24 and pnpm.

```bash
pnpm install
pnpm --filter @rally/web dev        # http://localhost:3210
```

Without environment variables, the app runs as a **local replay**: no shared clock, no other visitors. To plug into a deployed backend, set these in `apps/web/.env.local`:

```bash
NEXT_PUBLIC_RALLY_STATE_URL=...     # SAM output: StateUrl
NEXT_PUBLIC_RALLY_WS_URL=...        # SAM output: WebSocketUrl
NEXT_PUBLIC_RALLY_STATS_URL=...     # SAM output: StatsUrl, for the campaign page
```

The backend only accepts browsers from the origins listed in its `AllowedOrigins` parameter.

## Tests and CI

Two jobs run on every pull request, and both must pass before anything reaches `main`.

- **checks**: lint, types, engine and backend tests, production build, and a lint of the AWS template. The backend tests run without AWS, and also load the bundles that get deployed.
- **e2e**: a real browser plays the app against a simulated backend. It covers the shared clock, nicknames, reconnection, picks and their refusals, the leaderboard, the feed with its corrections and its log, the campaign and its page, and the fallback to a local replay. It also checks the layout on phones and desktops, keyboard use, and accessibility with axe, in light and dark.

The engine tests replay the match event by event and check the 67-59 final score. They also shuffle the messages of the feed 1,000 times and expect the same match each time. A hash of the match data makes sure that it cannot change unnoticed.

```bash
pnpm run check                                              # lint, types, tests and builds
pnpm --filter @rally/web exec playwright install chromium   # once
pnpm run e2e
```

## Deploy the backend

```bash
pnpm backend:build && cd apps/backend && sam build   # bundles the engine, then packages the Lambdas
ls .aws-sam/build/{Ws,Stats,Ingest,Feed}Function/index.mjs && sam deploy   # stack: rally-backend (eu-west-3)
```

`sam build` succeeds even when a bundle is missing, which is why the second line looks for all four first. A second stack, `rally-backend-preview`, takes its settings from `samconfig.toml`: deploy it with `sam deploy --config-env preview`.

The feed is off by default, and the preview settings turn it on. For `rally-backend`, `sam deploy --parameter-overrides FeedEnabled=true` turns it on, and the stack keeps that value until you change it. The template also reserves 20 simultaneous executions, which AWS refuses on an account whose limit is too low. A new account can start with a limit of 10: ask for a higher one first.

Outputs include the public anchor URL, the WSS endpoint and the URL of the campaign numbers. On a new stack, the anchor is created by the first hourly run of `rally-roll`. Invoke that function once if you don't want to wait. Teardown: `sam delete --stack-name rally-backend`.

## Honest limits

- The server decides which picks count, but it cannot tell a person from a script. The origin check and rate limits filter abuse. They do not prove identity.
- Shared play is capped at 50 simultaneous connections. Beyond that, visitors still see the synced game and play solo.
- The campaign numbers count views, not people. A reload during the prediction counts again, and a script could inflate them.
- Nicknames are checked for format and reserved names, nothing more, and last as long as the tab.
- The feed is **simulated**. The provider is a Lambda of this repository, and the page knows its script, which is how it fills in a missing message. With a real provider, a gap would stay a gap.
- The game is a **replay** built from 73 verified play-by-play events, and it is labelled as such. No fake "live".

**Never in scope:** real money, in any form.

## Credits

Typefaces: Sofia Sans and Sofia Sans Extra Condensed, under the SIL Open Font License. Rally is an independent project, not affiliated with FIBA or with either team.

---

Personal portfolio project by [Lucas Attali](https://lucas-attali.me) · [LinkedIn](https://www.linkedin.com/in/lucasattali/)
