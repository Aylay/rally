# Decisions

The product and architecture decisions behind Rally, and the reason for each one. This file describes what is built, not what is planned.

## Ground rules

- **No real money, in any form.** Rally is about points and nothing else.
- **Nothing is presented as live when it is not.** The match is a replay and its feed is simulated. Both are labelled. CPU players are labelled as CPU.
- **Shared results are deterministic.** Anything that several players must see identically never uses `Math.random`, locale-dependent sorting, or the uncorrected clock of a player's machine.
- **The match data is fixed.** The 73 events were checked against the quarter and final scores. A hash in the tests protects them. The simulated feed can be wrong for a few seconds, but every loop ends on these events.

## Product

### One match, in a loop

The demo replays France v Australia, the bronze medal game of the 2019 FIBA World Cup, which ended 67-59. Each event lasts 1.5 seconds. Half time lasts 15 seconds, and so does the break after the final buzzer, so a loop takes about two minutes and 20 seconds. There is always something to watch, at any hour and in any time zone.

### Three predictions per loop

| Prediction | Opens at event | Closes at event | Resolves at event |
|---|---|---|---|
| Leader at the end of the first quarter | 3 | 11 | 16 |
| Top scorer of the first half | 17 | 24 | 31 |
| Winner of the bronze medal | 32 | 60 | 72 |

The windows never overlap, so there is only one question at a time. Picks close before the answer is known. A correct pick is worth 10 points, and when the answer is a tie, every tied option is correct.

### Half time is part of the game

The match stops for 15 seconds at half time. For the first ten, the panel shows who was top scorer, how the three players compare and how your pick went. Then the last prediction opens, a few seconds before play resumes, so nobody has to choose between watching and picking.

### A nickname, no account

A nickname is all it takes to play, and Rally asks for no personal details. It has 2 to 20 characters: Latin letters, digits, single spaces and single hyphens. Case does not make two nicknames different. The names of the CPU players, "CPU" and "You" are reserved. There is no word filter.

### Three CPU players

Chalk mostly follows the leading option, Flip is close to a coin toss, and Rebel goes against the grain. They keep the leaderboard alive for a visitor who comes alone.

### Points belong to the loop

The points on screen are those of the current loop. Every loop starts from zero, so a newcomer is never behind for more than one loop.

### Out of scope

Real-time NBA data, other sports and leagues, accounts, badges, trivia and a permanent leaderboard are not part of this version.

## Interface

### One line tells the match

The lead is drawn over time, France above and Australia below. On the same axis, a solid marker shows where the room is and a dashed one shows where picks close. A score says who leads, and the line says how the match got there.

### Colour belongs to the teams

Blue is France and gold is Australia, and nothing else uses them. Purple belongs to the sponsor, and to nothing else. What belongs to the player is in the colour of the text. A single red is kept for errors, and a lost connection is not one. A colour never carries information alone: a shape, a word or a position says the same thing.

### Light and dark, from the system

The page follows the setting of the device and has no switch of its own. Both versions are tested.

### Dashed means not official yet

A result that a correction could still change has a dashed mark. The outline becomes solid when the result is official. The word "Provisional" goes with it.

### Nothing moves without the match

An animation only runs when the match or the player does something. There is no idle loop, no pulse and no animated placeholder. When the device asks for reduced motion, every change is immediate.

### The page never states what it does not know

Until the first request for the shared clock succeeds or fails, there is no score, no time and no rank. After a reload, a pick that the server has not given back yet is shown as unknown, never as missing. A result appears on a row of the leaderboard together with its points, never before.

### The words live in one file

Every sentence of the interface is in `texts.json`, in Australian English, except the descriptions of the baskets, which come from the match data. The code holds no sentence of its own.

### Nothing comes from a third party

The site serves its own fonts, under an open licence. There is no cookie and no analytics tool. The only thing that Rally measures is its campaign, and its own backend does the counting. The browser only talks to the site and to the backend.

### No logo, no photo

The two teams and the match are named as facts. Rally shows no official logo, no player photo and no competition brand.

## Sponsor

### The brand is made up, and the screen says so

Cuppledown Coffee presents the second prediction and the half-time break that follows, to show how a sponsor could fit into a match companion. "Fictional brand" is always written next to its name, and the name is never a link. There is no prize.

### The sponsor changes nothing in the game

A band above the question names the brand, and a correct pick gets a message once the result is official. The questions, the answers, the windows and the points are the same with or without a campaign. The campaign is one small file in the engine. Switch it off there, and the band, the message and the counting all stop. The results page stays.

### The numbers are real, and public

The `/campaign` page shows views, pick rate and correct picks, even when they are small. It also says how they are counted and what is left out.

### A view has a definition

At least half of the prediction panel must stay on screen for one second, in a visible tab, between the opening and the result. The server counts at most one view per connection and per loop.

### The pick rate only covers players with a nickname

Picks made without a nickname never reach the server. Counting those visitors as people who did not answer would make the rate wrong, so they only count as views.

### Picks are counted once, after the official result

The first request for the leaderboard after the official result counts the whole loop: players, picks and correct picks. A provisional result is not counted, because a correction can still change it. A conditional write makes sure that two requests at the same moment count once. A player who has seen the prediction asks for the leaderboard even when nobody has answered, so a loop without picks is counted too. If everyone leaves before the official result, that loop only counts for views.

### Only daily totals are kept

The totals hold no nickname, no cookie and no IP address. The marks that say who has seen the prediction stay with the connection and with the picks, and expire with them.

## Shared clock

### Derive, don't store

A single timestamp, the anchor, is stored. The current loop, event and break are computed from it with modulo arithmetic. No process has to advance the match, so none can stop or drift. A function runs once an hour, only to make sure that the anchor exists. It never moves it. Only the script that switches half time on or off does, once, so that loop numbers keep rising.

### Each browser corrects its own clock

The anchor comes with the time of the server. The browser computes the difference with its own clock once, then derives everything locally. Network travel time is ignored: the error is small next to an event of 1.5 seconds.

### The match never waits for the backend

If the anchor cannot be reached, the page plays a local replay and keeps retrying. It does not open a WebSocket without an anchor, because a room without a shared clock makes no sense.

## Engine

### Pure TypeScript, shared by both sides

`packages/engine` has no input or output. The match is an ordered stream of events, and any state is a fold over that stream. The browser and the Lambdas run the same code, so the rules exist only once.

### Seeded CPU players

The picks of the CPU players come from a pseudo-random generator seeded with the loop, the prediction and the player. Every machine finds the same picks without exchanging a message.

### Shared ranks

Tied players share a rank and the next rank is skipped: 1, 2, 2, 4. Within a tie, names are ordered by code unit, which gives the same order everywhere.

## Simulated feed

### The match comes in as messages

A match companion depends on a data provider, and its data can come late, twice or wrong. A made-up provider sends the 2019 match to the server with the same flaws, so that Rally shows how it deals with them. When the page follows the feed, the words "Simulated feed" stay in view.

### The flaws are drawn from the loop number

The same loop always has the same script, on every machine. One or two baskets come three to six seconds late, and two to four messages are sent twice. In odd loops, two baskets of Ingles are first given to Mills, which changes the top scorer until the correction. In even loops, one shot has the wrong value, which never changes an answer. Apart from the baskets given to Mills, no basket due just before picks close or a result lands is late or wrong.

### The state is a merge

Each message has an id, and each event has a version. The state of the match is the highest known version of every event. The order of arrival and the copies change nothing, so two pages that know the same messages show the same match.

### Provisional first, official later

A result counts as soon as it is known, because waiting would empty the most interesting moment of the loop. It is provisional at first. The official message comes nine seconds after the end of the quarter or of the match and says how many corrections to expect. Once they are in, the result never changes again.

### A correction is explained

When a correction changes the answer at half time, the panel says which basketball player gets the baskets, and what it does to your points. A corrected basket keeps a note for as long as it stays in the list.

### A gap is filled, and the log says so

A message that is still missing three seconds after its time is taken from the script, by the page and by the server with the same rule. If nothing has come in the loop, there is no delay. The match never stops, and the log marks these messages as filled in, never as received.

### The feed has a public log

A band at the bottom of the page lists every message of the loop: when it was due, when it came and what happened to it. Its counters stay in view when it is closed.

### The provider only works when someone is there

A page tells the server when someone is active on it. The first one starts `rally-feed`, and a lease in the database keeps a second one from starting. The provider stops after about 15 minutes without a gesture, or when no connection has received anything for 30 seconds. After ten minutes, it finishes the loop and stops, and a page starts the next one.

### The receiver does not trust the provider

`rally-ingest` checks the form, the loop and the time of every message, and refuses those that do not fit. A single conditional write keeps a message or counts one more copy of it. Neither function has a public address: only the right to call them opens them.

### One switch

`FeedEnabled` turns the feed off on a stack. Every message is then refused, and from the next loop the pages show the real match as if the feed did not exist.

## Referee

### The server decides which picks count

The first version let each browser check that picks were still open, which meant trusting every browser. The Lambda now derives the current event from the same anchor and judges each pick on arrival, without any tolerance.

### A pick can change until picks close

The last accepted choice counts. A player can send up to 10 picks per loop, changes included, which is plenty for a person and little for a script.

### Choices stay secret until picks close

Before that, other players only learn who has answered. The choices themselves do not leave the server, so reading the network traffic gives no advantage.

### The leaderboard is computed on request

Correct answers, points and ranks are never stored. Browsers ask for the leaderboard when picks close, when a result lands and when it changes or becomes official, at slightly different moments to spread the load. No leaderboard is computed between two requests.

### A reload or a cut does not lose the player

The tab keeps a random token, and the database only keeps a hash derived from it. With this token, a player gets their nickname and picks back. A nickname is held for five minutes after a disconnection, then becomes free. If the same token joins from a second tab, the first one is replaced.

### The room has a limit

Each stack accepts about 50 simultaneous connections. Beyond that, a visitor still sees the synced match and plays solo. The limit protects the free capacity of the database, and it is a parameter.

## Infrastructure

### Serverless, described in one template

AWS SAM describes six Lambdas, six DynamoDB tables and a WebSocket API. A portfolio project has long quiet periods, and this setup costs next to nothing when nobody is there. The Lambdas run Node 24 on arm64.

### Six tables

| Table | Content |
|---|---|
| `RallyState` | The anchor, and the lease of the feed |
| `RallyConnections` | Who is connected |
| `RallyNames` | The lease on each nickname |
| `RallyPicks` | The picks of each player, per loop |
| `RallyFeed` | The messages of the feed, per loop |
| `RallyStats` | The totals of the campaign, per day |

Connections, names, picks and messages have an expiry date, so old data removes itself. The daily totals stay.

### The numbers have their own function

`rally-stats` serves the totals of the campaign. It can only read their table, and it keeps its answer for one minute, so a popular page adds few reads.

### Nicknames rely on a conditional write

A nickname is claimed with a single conditional write. The database settles simultaneous claims, so there is no gap between checking a name and taking it.

### Fixed database capacity, except for the feed

Five tables use provisioned capacity without auto scaling. All stacks together use at most 25 read units and 25 write units, which the free tier covers. A burst of traffic can slow the room down, but it cannot raise the cost of these tables. `RallyFeed` came later, when the free units were all taken. It is billed per request, with a ceiling of 100 reads and 50 writes per second. The provider stops when nobody is there, so a quiet day costs next to nothing.

### Two stacks

Production and preview have separate tables, functions and endpoints. Each stack only accepts browsers from its own list of origins, and production only accepts the public site. Every backend change is tried on preview first.

### Least privilege

Each function has its own policy, limited to the tables and actions it uses. In `RallyState`, `rally-ws` and `rally-feed` can write the lease, never the anchor.

### One bundle for each Lambda that uses the engine

The engine is TypeScript in the monorepo, and `sam build` cannot reach it from the folder of a function. `pnpm backend:build` makes one file for each of the four Lambdas that need it: `rally-ws`, `rally-stats`, `rally-ingest` and `rally-feed`. Each file only holds the parts of the engine it uses. The tests load those same files.

### The backend goes out first

A release that changes the messages deploys the backend, then the site. A rollback goes the other way round.
