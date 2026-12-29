# Architecture

Status: v1 (2026-12-01). The product is mvpGym: the app, the npm packages (`@mvpgym/*`), the
environment variables (`MVPGYM_*`; the server and the MCP server still accept the old
`GYM_NEXT_*` names), the passkey login context, the OpenAPI title and the MCP server name
(`mvpgym`). Two names stay on purpose: the bundle ID `io.github.michaelportale.opengym` (the
TestFlight listing, the keychain and the phone's data are tied to it) and the `gnt_` agent
token prefix (tokens already issued carry it). The host still uses the old codename in its
folder (`~/Library/Application Support/gym-next`), launchd labels (`dev.gym-next.*`), logs,
backup names and `GYM_NEXT_NODE`; those are described below as they are today, and a
one-time host migration renames them.

An iPhone-first strength-training app for a small circle of people (the owner, a partner,
friends), with a public API and MCP server that AI agents use the same way the app does.

## Goals

1. **Works with no signal.** Gyms have bad reception. Logging a set never waits on the network.
2. **One way to change data.** The app, the HTTP API and AI agents (including MCP write tools)
   all go through the same validated mutations. There is no second write path to keep in sync.
3. **Private by construction.** A friend can only ever read a precomputed card, never your rows.
4. **Boring to run.** One process, one SQLite file, private host behind Tailscale Serve (or public through Funnel, by choice), nightly snapshot backups.

Non-goals for v1: web client, horizontal scaling, agent access to WHOOP data, synced
progress photos. Nutrition logging, body weight and measurements, and Triple, Greyskull and
pyramid progressions are in v1 (owner decisions D8, D16, 2026-12-05). The Health bridge and a
read-only WHOOP connection (owner session only) have landed; see WHOOP below.

## System

```
 iPhone app (Expo)                 Server (one Node 24 process)            Agents
 ┌───────────────────┐   push      ┌──────────────────────────────┐        ┌─────────────┐
 │ UI reads local DB │ mutations   │ HTTP API (OpenAPI contract)  │◄───────│ MCP server  │
 │ expo-sqlite       │────────────►│  ├ auth: passkeys, sessions, │ scoped │ (thin, read │
 │ mutation queue    │◄────────────│  │       scoped tokens       │ token  │  + write    │
 │ core/ (same code) │  pull diffs │  ├ mutations (validated)     │        │  over API)  │
 └───────────────────┘  by cursor  │  ├ authz: one can() check    │        └─────────────┘
                                   │  ├ projections (friend card) │
                                   │  └ core/ (same code)         │
                                   │ SQLite (WAL) ─► nightly VACUUM INTO snapshot
                                   └──────────────────────────────┘
                                     Private testing: Tailscale Serve → loopback on a Mac
```

## Repository

npm workspaces, TypeScript everywhere, strict mode. The application source is
private and proprietary. The exercise catalogue has its own Unlicense notice in `NOTICE.md`.

| Package   | What it is                                                                              | Runs on                                      |
| --------- | --------------------------------------------------------------------------------------- | -------------------------------------------- |
| `core/`   | Pure domain logic: units, exercises, sets, workouts, routines, e1RM, progression, PRs.  | phone + server + tests                       |
| `server/` | HTTP API, auth, mutations, sync, projections, SQLite.                                   | Node 24, `.ts` run directly (type stripping) |
| `mcp/`    | MCP server exposing read + scoped write tools over the HTTP API.                        | Node 24                                      |
| `app/`    | Standalone Expo iPhone app (own package, not a root workspace) on `core/` and sync, P3. | iOS                                          |

TypeScript rules: `strict`, `erasableSyntaxOnly` (no enums, namespaces or parameter
properties, so Node can strip types without a build), relative imports carry `.ts`.
`tsc --noEmit` is the type check; nothing is compiled for the server.

## Data model (schema v12)

All ids are client-generated (UUIDv7) so the phone can create rows offline. The server
migrates stepwise (`MIGRATIONS` in `server/src/db.ts`, `PRAGMA user_version`); v3 adds the
agent, audit and vault tables below to the v2 training, body and nutrition tables, v4 the
three friends tables (contract v3 content), and v5 the nullable `mutations.reason`. v11 adds
`setup_codes` for invited accounts (see Auth and authorization): the table is outside the sync
feed and writes nothing to `changes`, so no contract changes and no device sees it. A database
newer than the code is refused, so v11 is undone only by restoring the backup taken before it.
v12 adds the nullable `users.storage_limit_bytes`, one account's own storage limit (see Limits on
everyone); it is not synced and is undone the same way.
Contract v6 adds a set's `loadMeans` (`total` or `each`) inside the JSON body, so it needs no
migration: the app snapshots it whenever it writes a set, and a null (every set logged before v6,
or a writer that omits it) reads as the exercise's meaning (`setLoadMeans`). A catalogue test pins
which entries are `each`, so older sets can never be silently reinterpreted. The snapshot comes
from the station the set is at when it has one (`stationLoadMeans`: per hand and per side are
`each`; total and machine setting are `total`), else from the exercise. Changing a block's station,
or editing a station's convention during a workout, restamps only the sets not yet logged; a logged
set is never rewritten. The server does not derive it: an agent that writes a set at a station
sends `loadMeans` itself, or the set reads as the exercise's meaning.

Contract v7 (schema v6) adds gyms: the `gyms` table (name, note), a station's `gymId` and the
settings' `currentGymId`, the last two inside JSON bodies. A null `gymId` reads as any gym. The
current gym is the chosen one while it exists, else the only gym, else none (`currentGymId` in
`core/src/gyms.ts`); with none, every station counts. Routines stay gym-agnostic: a routine item's
station is linked at session start only when it is at the current gym, replacements count only the
stations there, and pickers list them first. Deleting a gym frees its stations (store rules), so
nothing that names a station changes. The v6 migration gives each user who has stations one gym,
"My gym", and points their live stations at it. An app build from before v7 cannot read a `gyms`
change (the change union is strict), so it stops pulling until it is updated: ship the app with
the server.

The machine model catalogue (`core/src/machine-catalogue.json`, 447 models from six makers) is
read-only reference data like the exercise catalogue: generated by `npm run machines` from
`scripts/data/07-machines.csv` (its SHA-256 is pinned in `scripts/build-machines.ts`), bundled
with core and never synced. A station may name one model in `machineModelId` (contract v8, inside
the JSON body). Picking a model only fills in the station's maker, model, kind and load
convention; nothing reads the link when a set is logged, so a wrong catalogue entry cannot change
a logged load.

Every load a set carries is labelled by one core function, `loadLabel(set, exercise, station,
unit)` in `core/src/load-label.ts`, which returns the shown text and the spoken words: "185 lb
total", "70 lb each", "90 lb per side", "Stack 120", "Setting 7". The set's `loadMeans` snapshot
decides total against each, so a label never disagrees with how the set counts toward volume and
records; the station only refines it (a side, a stack number, a machine setting) and only while
its convention still matches the snapshot. A stack or setting number is shown as logged and never
unit-converted; it still counts as a weight in that unit for volume and records. Assistance and
load added to bodyweight have no basis. The app's Train rows, set editor, finish summary, workout
history, Progress, exercise detail and VoiceOver labels all call it; body weight, volume totals
and goals are plain weights.

History is read per machine (`core/src/machine-history.ts`). A number read off a machine belongs
to that machine, while a free weight reads the same anywhere, so every set has a bucket
(`machineOf`): its station's id for machine and cable exercises logged at a station, and null for
free weights and for sets without a station. Nothing compares sets across buckets:

- Planning (`recommendNextTime`, `planItem`, `loadPrefill`) always reads history under the load
  meaning the block's sets are logged as (the station's convention, else the exercise's), with
  or without a station: a per-side number is never planned as a total. An item or block at a
  station reads only that exercise's sets at that station; a station with no history falls back
  to the exercise's other history, flagged `different` so the screen says "different machine".
  Without a station every machine is read.
- A routine item's station counts only at that station's gym (`itemsHere` in the app's session
  model). Session start, an item added mid-session and the finish summary's next-time lines all
  go through it, so the load planned and the station written always agree.
- A number never changes meaning in place: moving a block to another machine or meaning re-reads
  its unlogged loads, and editing a station's convention empties them. Both drop the sets'
  device-local drafts too, since a draft is shown and logged before the row's own load.
- Records (`findPrEvents`) run one line per exercise and machine: a first set on a new machine is
  not a record and a lighter stack elsewhere is not a step back.
- All-time bests (`exercisePRs`, used by the friend card and MCP) and strength-balance ratios
  count free weights and sets without a station only. `yourLifts` does the same, and for an
  exercise logged only on machines shows the newest machine's best with its station id.
- `exerciseHistory` reads one machine at a time and lists the others; the exercise detail screen
  offers them as a station filter.
- The plausibility check (`checkSet`) judges a load against the nearest history that has one:
  the same machine under the same load meaning, else the same meaning on other machines (what
  planning reads for a machine never used, so a first visit still catches an extra digit or the
  other unit). It never crosses load meanings when the person logs a set. The friend card's
  filter for sets nobody confirmed adds a last step, the exercise's whole history, because
  there the meaning itself may be the mistake.
- `strengthTrend` compares an e1RM only with estimates from the same machine under the same load
  meaning, read from where the lift was trained last. A move to another machine has no trend
  until that machine has two sessions.

Old sets have no station and are never backfilled, so they stay in the no-station bucket.

| Table                        | Key columns                                                                                              |
| ---------------------------- | -------------------------------------------------------------------------------------------------------- |
| `users`                      | id, display_name, unit (`kg`/`lb`), preferences JSON (v2), plan_body JSON (v2), disabled_at (v3)         |
| `settings` / `plan` (views)  | per-account synced rows over `users` (settings: week start, rest, bar, plates, nutrition targets)        |
| `credentials`                | user_id, kind (`passkey`/`password`), public data, created_at                                            |
| `sessions`                   | token hash, user_id, device name, expires_at, last_used_at (v3)                                          |
| `setup_codes`                | user_id (one row per account), code hash (SHA-256, unique), created/expires/used_at (v11)                |
| `api_tokens`                 | id, token hash, user_id, name, scopes (JSON), created/expires/last_used/revoked_at                       |
| `exercises`                  | id, owner_id (NULL = catalogue), name, equipment, primary/secondary muscles                              |
| `routines` / `routine_items` | routine, ordered exercises with target sets, rep range, progression rule                                 |
| `workouts` / `sets`          | workout (routine_id, started/ended); ordered sets (workout_id, position, load, reps, rir, load meaning)  |
| `stations`                   | owned machine/rack: equipment, exercise ids, load convention (v2), gym id (v6), machine model id         |
| `gyms`                       | owned place to train: name, note (v6)                                                                    |
| `weigh_ins` / `measurements` | one live row per owner and day (partial unique index on a generated `day` column) (v2)                   |
| `nutrition_days`             | one live row per owner and day: totals, day type, note, supplement ticks (v2)                            |
| `supplements`                | owned supplement names (v2)                                                                              |
| `friendships`                | id, user_a < user_b (one row per pair), status (`accepted`; `pending` reserved), created_at (v4)         |
| `friend_cards`               | user_id, card JSON, computed_at; only for people with a friend (v4)                                      |
| `friend_codes`               | code hash (SHA-256), user_id, created/expires/used_at (v4)                                               |
| `mutations`                  | id, user_id, name, args, applied_seq, result; actor_kind, token_id, applied_at, reverted_at; reason (v5) |
| `mutation_effects`           | user_id, mutation_id, ord, table, row_id, before body (NULL = created), before deleted_at                |
| `changes`                    | seq (server-wide, monotonic), user_id, table, row_id, op                                                 |
| `audit_events`               | seq (AUTOINCREMENT, never reused), at, user_id, kind, detail JSON                                        |
| `whoop_tokens`               | user_id, nonce, ciphertext, tag, key_id, expires_at, updated_at; AES-256-GCM vault (see WHOOP)           |

### Goals and targets (step 4)

- `goal-kinds.ts` is the goal-kind registry: body-composition kinds (lose, maintain, recomp,
  gain), the conditioning base and event kinds, each declaring its numbers as data with the
  plan's evidence tag (E, O, H, F). Adding a kind is a data change. A value the evidence does
  not give is null and is shown as unknown.
- Contract v8 (schema v7) adds the `goals` table. A goal row names a kind and carries only its
  family's field: a body goal a weekly rate in % of body weight (inside its kind's range), the
  base a weekly ceiling in miles (at most 35), an event a date. The store keeps one live body
  goal and one live base goal (`goal_exists`, 409, on a second; edit the first instead) and at
  most one primary goal: making a goal primary demotes the other in the same transaction.
  Events are not limited. Goal mutations need `body:write` and `body:read`, and `deleteGoal` also `body:delete`; goals
  pull only with `body:read`.
- The settings row gains `profile` (sex, birth year, height, measured max heart rate, injury in
  the last 12 months, restarting running), every field null until answered. Writing it needs
  `body:write` and `body:read`; without `body:read` it reads as unanswered. It lives in the settings JSON, so
  migration v7 only creates the empty `goals` table and writes nothing to the change feed.
- `energy.ts` turns the body goal into daily targets. There is always a body goal: until one
  is chosen it is to hold weight. Spending is seeded from Mifflin-St Jeor times a conventional
  activity factor (sessions a week over four weeks), shown with a 20% band; the weight is the
  7-day average at the newest weigh-in, and a weight over 60 days old seeds nothing. Once 14 of
  the last 21 days carry calories and both the first and last week of that window hold two
  weigh-ins, spending is read from intake and the change between those weekly averages instead
  (10% band), unless that falls below resting energy, which means days were only partly logged.
  The observed weekly rate compares the last 7 days with the 7 days two weeks earlier, again
  two weigh-ins each: one reading never moves an estimate. The goal's weekly rate becomes
  calories at 7700 kcal/kg; a deficit is capped at 500 kcal a day and a surplus at 20% of
  spending, and the view reports the rate the cap actually gives. Protein is 1.6 g/kg, or
  1.9 g/kg whenever calories are below spending. Carbohydrate is a floor only (3 g/kg on
  training days): the plan's bands by training load do not fit inside a deficit, and no load is
  measured before step 6. The only low-energy flag is logged training days averaging under that
  floor; energy availability per kg of fat-free mass is not computed because fat-free mass is
  not stored. `energyView` is the one entry point for the app and MCP. The activity factor and
  7700 kcal/kg are conventions (H), not verified evidence; the code says so beside each constant.
- App: `app/src/features/goals/` holds the Goals screen (list, "Add goal", daily targets with
  their band and caveats, "Use as my nutrition targets"), the goal editor (kind, then the one
  field its family needs, the main-goal flag and the kind's citations with their tags in plain
  words) and "About you" (the profile). Today shows one Goals row. All text and numbers come
  from `goals-model.ts` over core; the screens hold no arithmetic. Copying targets writes the
  calorie and protein targets for both day types and leaves fibre alone; nothing is copied
  until the owner taps it. An edit sends only the fields changed since the screen opened, so
  a stale screen cannot hand the main-goal flag back or overwrite an edit made elsewhere. The
  profile is one settings field: answers given on two devices while one is offline can lose
  one of them (the later push wins).
- Compatibility: the pull feed is strict, so an app build from before contract v8 stops
  pulling once a goal or a profile answer exists. Ship the app with the server.
- Contract v13 (schema unchanged, step 10c, D37) adds two event kinds to the registry: a
  cycling event and a swim event. Part A names them and gives no number for them, so every rule
  is null (no taper length, no long session, no lead time), their citations are tagged F and H, and
  the planner answers "no plan for this kind of event yet", as it does for a triathlon. The goal
  `kind` enum is two values wider and there is no migration. Compatibility: a build from before
  v13 stops pulling once it meets a goal of a new kind. Ship the app with the server.

### Cardio (step 5)

- Contract v9 (schema v8) adds the `cardio_sessions` table: source (`health`, `gym`, `manual`),
  sport, start and end, moving time, distance, and optionally average and max heart rate, seconds
  in zones 0 to 5, the wearable's strain, a machine with the settings entered on it, net
  calories, and an effort rating (0 to 10). A field means one thing whatever the source: the
  Health id only on a Health import, machine settings only on a gym session, strain only from
  the wearable. Migration v8 only creates the empty table and writes nothing to the change feed.
- Dedupe is the row id. A Health import derives it from the workout's Health UUID and start
  (`healthCardioId`), so every device computes the same id; `logCardioSession` treats a taken id
  as already imported, including one deleted here, and creates nothing.
- `cardio.ts` holds the rules. Zones counted from heart-rate samples are shares of max heart
  rate with floors at 50, 60, 70, 80 and 90% (each sample stands until the next, for at most a
  minute). Those cutoffs are an assumption, and whether the wearable's own zones use the same
  method is unconfirmed, so counted and wearable zones are not known to be comparable. Max
  heart rate is the measured one from the profile, else 208 - 0.7 x age; zones are not
  recounted when it changes later. Two records are the same activity when they overlap for at
  least half of the longer of the two: a session joins the wearable workout that shares most
  with it under that rule, and a long workout that merely contains it joins nothing.
- Machine calories come from the ACSM walking, running and leg-cycling equations on the
  settings entered, net of rest; never from a display or a wearable. An incline above 10%, a
  speed between walking and running, and watts outside 50 to 200 are marked low confidence. A
  bike without watts and a stair climber get no calorie figure.
- An agent token receives a session without its heart-rate data (heart rates, zones, strain,
  and where they came from), whichever way it arrived, until the owner opts in to sharing it
  with an AI (step 8). It may not write those fields either: `ownerOnlyFields` names them and
  the server answers 403 with scope `cardio:intensity`, an action only an owner session holds.
- The activity factor of the energy estimate counts days with a finished lift or cardio
  session, so a lift and a run on one day are one day.
- `GET /v1/whoop/workouts?from&to` (owner session only, like every WHOOP route) fetches the
  scored workouts around a date range on demand and returns only the sport name, start, end,
  strain, average and max heart rate and seconds per zone. Nothing of it is stored on the
  server; an unscored workout reports nothing, and zones are null unless all six are present.
- App import (`app/src/features/health/cardio-import.ts`), run inside the Apple Health pass. It
  reads running, cycling and swimming workouts of the last 42 days from every source but this
  app, and creates each once (a row known to the replica, live or deleted, is not queued again;
  nothing is created while the replica is being refilled). The same activity written by two
  devices is one session: the copy with a distance is kept, or lends its distance.
  Intensity, in order: the WHOOP workout with the greatest overlap (asked for sessions of the
  last 3 days on every pass, older ones once per launch, at most 31 days back); else heart-rate
  samples in Health from one source (WHOOP's if it wrote any, else the one with the most),
  counted against the profile's max heart rate, read on every pass for a session of the last 3
  days and once per launch for an older one; else the session keeps no intensity data. Without
  a max heart rate the heart rates are kept and zones are not guessed until one is entered. A
  later WHOOP score replaces counted zones. After WHOOP cannot be asked it is left alone for
  ten minutes. Nothing is deleted by the import:
  a workout removed in Health stays until it is deleted in the app.
- The Health permission sheet now also asks to read workouts and heart rate. A phone that turned
  Health on earlier reads no cardio until "Import runs, rides and swims" asks again
  (`HealthState.cardio`). The changed usage text needs a new native build.
- App screens (`app/src/features/cardio/`): the Cardio list (from Today and Progress), a session
  screen that says where each number came from or that there is none (and that counted zone
  times are too low when samples cover under 90% of the session), an effort rating (0 to
  10), and "Log gym cardio": machine, minutes and the settings entered. The form previews the
  ACSM estimate with its low-confidence reason, uses the 7-day average weight, and records no
  calorie figure where no equation applies or no recent weigh-in exists. Distance and speed
  follow the account unit (km for kg, miles for lb).

### Load and readiness (step 6)

- Contract v10 adds `rpe` to a workout row: how hard the whole session felt on the CR-10 scale,
  0 to 10 in half steps, null when not rated. It lives in the row's JSON body, so there is no
  SQL migration, and a workout stored before it reads as not rated. Cardio sessions use the
  same field. The pull feed is strict, so a build from before contract v10 stops pulling once
  it meets a rated workout.
- `load.ts`: session load is the rating times the minutes (moving time for cardio when the
  device gave one, else start to finish). `weeklyLoad` totals sessions, minutes, load and
  seconds in heart-rate zones per week. An unrated session is counted and its load left out,
  never guessed. Zone time from two methods is added and the week names both. There is no
  acute:chronic ratio anywhere, and nothing alerts on one.
- Max heart rate (`hrMaxOf`): an entered maximum, else the age estimate (208 - 0.7 x age)
  raised to the highest heart rate that two sessions of the last year reached
  (`observedMaxHr`). A session's highest heart rate is a lower bound on the true maximum, so
  it never lowers the estimate and is never used without one; a single reading is never used,
  because one sensor spike would move every zone for a year. Sessions count on their local day.
- `readiness.ts`: `hrvBand` compares the 7-day mean of nightly ln(RMSSD) with the owner's own
  28-day mean plus or minus 0.5 SD. It answers unknown, never a guess, without a night at
  least 28 days old, 3 valid nights of the last 7, and 14 valid nights in the baseline (that
  last number is this app's; the evidence gives none). Outside the band either way,
  `runAdvice` says to swap a hard run for an easy one; it never skips a session and says
  nothing about lifting, which is not gated by HRV or a recovery score. `shortNight` (6 hours
  or less) keeps the session and drops max attempts.
- App (`app/src/features/load/`, `readiness/`): the finish summary and a Today card ask how
  hard a session felt, one tap on 0 to 10, for any finished session of today or yesterday
  without a rating (lifting and cardio alike). Progress has "Training load": eight weeks of
  sessions, minutes, load and zone minutes, saying how many sessions are not rated and when
  zone time mixes two methods. Today's WHOOP card now reads 31 days in one request (the
  existing `/v1/whoop/days`), keeps them only in the card's state, and adds "Readiness for a
  hard run" from `hrvBand`, with what is missing when the range is not ready. WHOOP's own
  recovery and strain stay on screen as context; no rule uses them.

### Planner (step 7)

- `run-plan.ts` plans running in km. The one hard rule is that no planned run is over 110% of
  the longest run of the prior 30 days (`LONG_RUN_STEP`), checked for every run of every week;
  `longRunCapKm` gives the same cap from what was actually run. Everything else that shapes a
  plan (cutback every fourth week at 80%, the taper's slope inside the 41 to 60% cut, up to two
  peak weeks, half-rate growth after an injury or a restart) is a heuristic and is shown as low
  confidence.
- `runState` reads the owner's longest run of 30 days and the average of the last 4 full weeks.
  With no run in 30 days there is no state, and the owner is asked for a starting long run and
  weekly distance; nothing is invented.
- Base goal: 12 weeks ahead, weekly distance up 10% a week to the owner's ceiling, the long run
  at the owner's own share of the week, about 80% of time easy and at most one quality session.
- Event goal: one engine built backward from the race week: taper (length from the goal-kind
  registry), up to two peak weeks, a build of 110% long-run steps with a cutback after every
  third, and base weeks that hold. Weekly distance scales with the long run. `leadTime` is the
  count the plan uses: 16 km to a 32 km long run is 13 weeks with a marathon taper. Taper weeks
  are counted from the day the race falls on, so a race early in its week gets one more. After
  an injury or a restart the long run steps by 5% instead of 10%, which about doubles the lead
  time. A race more than 104 weeks away is not planned yet (`too-far`). A kind with
  no stated peak long run aims at the race distance. Triathlon and ultra are not planned: the
  registry gives them no lead-time rule or run distance.
- A date that is too close returns options and never a compressed plan (D41): a finish-only
  plan (the same steps cut short, then the taper), the shorter events that fit, and the first
  week a race could fall in.
- `growthFlag` compares a week with the higher of the two before it (20% allowed) and with two
  weeks back (warn above 30%). `missedTraining` offers skip, rebuild, extend or restart after
  more than 3 missed runs or an empty week in the last two finished plan weeks.
- `week-schedule.ts` places a week's runs and gym cardio around the owner's lifting days, which
  are input and come back untouched. It works on whole days. Hard rule, also exported as
  `checkWeek`: no heavy lower-body lifting on the day of, or the day before, a long or quality
  run. Where a rule is in hours the placement carries a note instead: lift first on a shared
  day (and leave 6 hours), leave 8 hours before tomorrow's leg session, heavy legs two days
  before a key run. One session a day: when the open days (`from` to `until`) run out, what
  does not fit comes back in `unplaced` and is never stacked. All runs are tried on all open
  days and the cheapest week wins; below the hard rule, the 48 hours clear of heavy legs
  outrank our own preference to keep key runs apart.
- Contract v11 (schema v9) adds the `plan_versions` table: one version of a running plan,
  stored as it was made (the goal it plans, why it was made in `cause`, where the owner
  started, and every week). Versions are never edited: `createPlanVersion` writes a new one
  and the newest per goal is the plan, so a changed date keeps the previous version.
  `planVersionRow` checks the 110% rule and that every week keeps at least one strength
  session, so no writer, agent or app, can store a compressed progression. Read under
  `body:read`, written under `body:write` with `body:read`, like goals; `deletePlanVersion`
  also needs `body:delete`. Migration v9 only creates the empty
  table and writes nothing to the change feed. As with every new table, a build from before
  contract v11 stops pulling once it meets a plan version.
- App (`features/running/`): `run-plan-model.ts` reads runs from `cardio_sessions`, asks the
  planner and stores the result with `createPlanVersion`. Plan tab has a Running card per base
  or event goal; the plan screen makes the plan (runs a week; a starting long run and weekly
  distance only when there is no run in 30 days), lists every week, and shows this week's
  runs placed around the lifting plan's days with the scheduler's notes. Today shows the same
  runs. A shown run is also held to 110% of the longest run actually logged in the 30 days
  before the run's own day, so the hard rule holds against real training and not only inside
  the plan. A start the owner typed stands in for a run on the day the plan was made and ages
  out like one; with nothing to measure against, no distance is shown and the owner is asked
  to plan again. In race week the race takes the place of the long run and no run is placed on
  race day.
- A race that is too close shows three choices and stores nothing until one is taken:
  finish only (`cause: 'finish-only'`), a shorter event, or a later date (the last two open
  the goal). Saving a goal with a new date or kind plans again (`date-changed`) and keeps the
  old version. After missed training the screen offers: carry on (`skipped`, the same weeks
  stored again so the miss is on record), rebuild to the same date, move the race later, or
  start over (`restarted`, slower growth). The week a plan was made in is not counted as
  missed. A base ceiling lowered under the plan also plans again. Nothing here writes to
  routines or the lifting plan.

### Coach (step 8)

- `coach.ts` is a deterministic, read-only rules pass: `coach(state)` returns suggestions, each
  with the numbers that fired it and citations carrying the plan's evidence tag. It writes
  nothing and learns nothing. Triggers: a readiness swap (7-day HRV outside the owner's band
  with a quality run today: run easy, do not skip; a night of 6 hours or less: keep the
  session, no max attempts), a load spike (a week over 30% above two weeks earlier; a logged
  run over 110% of the longest of the prior 30 days), missed sessions (the running plan's
  missed-training offer; a week with no lifting for someone who lifted before it and has
  lifting ahead, stated as what was done because the plan keeps no history), a goal conflict (a deficit
  with rising mileage, and lifting named as the third goal no trial has combined), and a
  stalled lift (the register's `deload-after-misses` convention, with no number suggested).
- Lifting is never gated on HRV. There is no acute-to-chronic ratio. "Rising mileage" (a build
  phase, or two weeks 10% over the two before) is our own heuristic.
- `coach-rows.ts` builds that state from the owner's rows (`coachStateFromRows`), so the phone
  and the MCP server fire the same suggestions. HRV and sleep are not rows: the phone reads
  them from WHOOP on demand and passes them in as signals for that one render; the MCP server
  has none, so the readiness rules never fire there. No heart-rate, HRV or sleep value reaches
  an agent.
- Contract v12 (schema v10) adds the `proposals` table (D35): a change drafted for the owner.
  A row holds a title, `why`, a `citation`, 1 to 20 `changes` (each a normal mutation by name
  with its arguments), a `status` (`pending`, `approved`, `declined`, `superseded`), a
  `version` and the proposal it `supersedes`.
- `proposeChange` (token scope `proposals:write`) checks every change against its own mutation
  schema and stores the row; it applies nothing. A proposal may hold any direct mutation,
  whatever write scopes its author holds, because the owner decides. It may not hold another
  proposal mutation or a heart-rate field. Nor may it propose `updatePlan` with `week`,
  `overrides`, `dayMarks`, `aims` or `adjustment`: approved later, that would undo plan days
  changed in between, so those go through `editPlan`. One already waiting can still be approved.
  Reading a proposal reads the values it proposes, so
  the pull feed shows one to a token only when the token holds the read side of every write
  scope its changes need (a proposed weigh-in needs `body:read`); the owner sees all.
- `decideProposal` needs the action `proposals:decide`, which only an owner session holds: no
  token can approve or decline, and the MCP server offers no such tool. Approving runs every
  change through its normal mutation's `apply` inside the same transaction and then marks the
  row; if one change no longer applies, the whole mutation is rejected, nothing is written and
  the proposal stays pending. Declining writes only the status. Nothing is ever applied and
  then reverted.
- MCP: `list_proposals`, `get_week_summary` (lifting and running against what was planned, the
  body goal, the fired suggestions with citations, pending count) and the `proposeChange`
  write tool.
- App: Today shows the fired suggestions under "Worth a look" with what was done and each
  rule's source and strength; the readiness card adds the readiness suggestions. Proposed
  changes (Today and Settings) lists each change in words with Approve and Decline. The word
  "AI" appears nowhere in this UI.
- Compatibility: the pull feed is strict, so a build from before contract v12 stops pulling
  once it meets a proposal. Ship the app with the server.

### Rest Live Activity (step 9d)

- Display only, built with `expo-widgets` and `@expo/ui` (no Swift): the rest countdown, the next
  set, and a tap that opens the app on Train (`mvpgym://train`). It has no buttons and never
  alerts. The rest notification stays the one rest-end alert, which departs from Apple's
  guidance for Live Activities on purpose: the app is not running at the deadline, so only a
  scheduled notification can make a sound then [F 10 + verify].
- `restActivityContent` (`app/src/features/train/rest-activity.ts`) derives what to show from the
  stored rest: running (counts down to the deadline), paused (the time left) or over. A running
  rest is sent with the deadline as its stale date; the layout reads "Rest over" once the system
  marks it stale, with the app suspended. No rest or no open session removes the activity, and
  so does a rest that ended more than two minutes ago (`REST_OVER_SHOWN_MS`): it is removed
  the next time the app runs, and a launch never starts one for an old rest. The app cannot
  remove it while suspended, so on a locked phone it stays until then.
- `createRestActivity` sends a change once, in order, and swallows native failures; it is synced
  wherever the rest alert is reconciled (launch, foreground, every rest change) and does not
  depend on the notification permission. The first sync removes an activity left by an earlier
  launch.
- `native/rest-activity-layout.tsx` is the layout. Its function runs in the widget extension's
  own runtime and can use only its props and what it declares itself. The `expo-widgets` plugin
  adds a widget extension target and an App Group (`group.<bundle id>`), so it needs a new
  build and both identifiers signed.

### Voice logging (step 9)

- `voice.ts` is the parser, pure and in three stages. `normalizeVoice` turns what a recogniser
  heard into tokens: number words to numbers ("one eighty five" 185, "four oh five" 405, "two
  and a half" 2.5), units, phrases ("per side", "in reserve", "same again") and the homophones
  a recogniser writes ("ate", "to", a "for" heard as "4"). The grammar reads a set ("185 for
  8", "8 at 185", "70 each for 10", "bodyweight for 12"), "same again", "plus 5" / "minus 5"
  and RIR, and must use every token or it rejects the phrase. `resolveVoice` turns a parse and
  the open set's context (account unit, prescription, last set, load kind and meaning) into the
  values the set editor writes.
- Nothing is guessed silently. A number alone is rejected. So is a bare whole number before a
  larger one with "x", "by" or "times" ("12 x 60": the order is not known). "each" on an exercise logged as a
  total is kept as said and flagged; reps or a load that were not said come from the set and
  are flagged; RIR is written only when said. The phone shows a confirm card before any write.
- `voiceTally` is the kill criterion: voice is dropped if fewer than 90% of at least 100 field
  utterances parse exactly, or more than 5% need more than one correction. Only outcomes are
  counted; transcripts are never kept.
- On the phone (`app/src/features/voice/`, off until turned on in Settings): a tap on "Say the
  set" in the set editor listens through the speech port (`native/speech.ts`; the adapter starts
  the recogniser with on-device recognition required, and reports voice as unsupported where
  the phone cannot do that). What was heard fills the editor (`fill` action) and is shown with
  its notes; the editor is the confirm step, every fix is a tap on its fields, and Done is the
  only write. A weight locked by the other side of a pair stays; RIR is never written on a set
  that records none. A weight said in the other unit is shown in the account's unit and saved
  as said (`saidLoad`) unless the number is changed by hand first.
- Each use is counted once in the phone's own database (`local_prefs`, never synced): saved as
  heard, one fix, more than one fix, or not understood. A field changed by hand is a fix and so
  is saying it again; nothing heard counts as not understood. Settings shows the two rates
  against the bar. A fill that is closed without Done is not counted.
- `app.json`: the image picker plugin deletes the microphone usage text when its own option is
  `false`, so it carries the same text as the speech plugin (a test guards this).

### FIT summaries (step 10a, not wired)

`core/src/fit.ts` decodes a FIT activity file to a summary: `parseFit(bytes)` gives the first
session (sport, start time, distance, timer and elapsed time, average and maximum heart rate,
ascent), its laps and the session count; `lapSplits` turns the laps into pace per lap. In a
multisport file the laps are the ones the first session points at, or none when it does not say. It reads the
file header, verifies the CRC, follows definition and data records (both byte orders, compressed
timestamp headers, developer fields stepped over) and reads only the `session` and `lap` messages.
A file that is not FIT, is cut short, fails its CRC or has no session is refused with a reason.

No coaching rule uses pace or splits (Part A 6, [F 09#5]); this exists for the Garmin path below
and has no caller in the app or the server routes. It has only been run on synthetic files.

## Mutations and sync

Every write is a named mutation defined once in `core/`. In P2, its argument schema is a
Zod v4 object. Validate incoming JSON with that schema and use
`z.toJSONSchema(args, { io: 'input' })` to describe the input for OpenAPI and MCP.

```ts
defineMutation({
  name: 'logSet',
  args: LogSetArgs, // one schema: validation, OpenAPI and MCP tool input
  scope: 'workouts:write',
  apply(tx, args, ctx) {
    /* the only code that writes */
  },
})
```

**Push.** The phone records each mutation locally (applies it optimistically to its own DB and
queues it), then posts the queue. The server re-runs every mutation inside a transaction with
full validation and authorization, records it in `mutations` (idempotent by id), and appends
each touched row to `changes`.

**Request shape.** A mutation is `{ id, args, reason? }` on `POST /v1/mutations/:name`, and
`{ id, name, args, reason? }` in a `POST /v1/sync/push` batch. `reason` (trimmed, 1 to 280
characters, `mutationReason` in `core/src/mutation.ts`) says why the caller made the change and is
shown in agent review; any caller may send it, the app does not. It sits beside `args`, never
inside: `args` is strictly parsed and compared on an idempotent retry, so a reason there would be
refused and a reworded retry would become a conflict. A retry keeps the first reason.

**Pull.** The phone asks for changes since its cursor (`seq`). The server returns current rows
for everything touched since then, plus the new cursor. The phone writes them, then replays its
still-unacknowledged mutations on top (rebase). The server is the single ordering authority.

**Conflicts.** Creating a new row (workout, set, routine) never conflicts because ids are
client UUIDv7s. Edits to existing sets, routines and settings resolve last-writer-wins per
field in server order (`seq`). The plan row holds a whole schedule in a few fields, so `editPlan`
goes finer: last-writer-wins per weekday, date, day mark and muscle aim, while `mode`, `loop` and
`adjustment` are still replaced whole. A merge past the row's limits (60 dates, 400 day marks)
drops the earliest dates instead of refusing the edit. Deletes are soft tombstones (`deleted_at`
on rows + tombstone entries in `changes`). Why not CRDTs: the only concurrent edits in this domain are routine edits
by a person and an agent (or rare multi-device corrections); per-field last-writer-wins in
server order is correct for that and needs no library.

The P2 transport accepts direct mutations or atomic batches of up to 100. Each mutation has a
client-generated UUIDv7 distinct from the row ID. Receipts are keyed by owner and mutation ID.
Replaying the same request returns the persisted result. Reusing that ID with different
arguments is a conflict. Store-rule refusals carry their own codes: `404 row_not_found`,
`409 id_taken`, `in_use` and `duplicate_name` (a live supplement of the same owner already has
the name, compared trimmed and case-insensitive), and `400 invalid_parent` (a drop or burst set
needs `parentId` naming a live set of the same workout and exercise). Pull reads one
consistent snapshot, advances over scanned events, and
returns current rows or tombstones. The bundled catalogue is available separately. Archiving a
workout or routine emits tombstones for its child rows. Existing references to archived custom
exercises or routines preserve training history.

**Client kernel (`core/`).** The offline client logic is pure and shared by every store.
`createTrainingTx` (`store-rules.ts`) holds the mutation rules used by both the server SQLite
store and client stores; `memory-store.ts` is the in-memory implementation. `replica.ts` keeps
base rows plus a pending queue (queued, acked, quarantined); the view is the base overlaid with
a replay of queued and not-yet-pulled acked mutations. `createSyncEngine` (`sync-engine.ts`)
exposes mutate, view, sync, retry and discard: it pushes in order in chunks of up to 100,
bisecting a rejected chunk to quarantine single rejected mutations, and pulls pages of up to
250. If every entry of a multi-entry chunk is rejected a safety brake stops further pushes but still pulls. Acked
entries are dropped after a pull in the same server history reaches their `appliedSeq`.
Account binding pins the HTTP credential. After login or session renewal, bind the user ID
from that login before syncing. Rebinding invalidates an in-flight run, and late responses
cannot change the replica. `http-transport.ts` maps the HTTP API onto the engine; only known per-mutation
server codes count as rejected, everything else is treated as unavailable. `session-plan.ts`
and `training-rows.ts` plan a session from a routine and fill forward first-set loads;
`plausibility.ts` flags implausible sets before logging. `core/src/testing/` holds a store
conformance suite, a fake server and a seeded simulator.

**Rule modules (`core/`).** Pure and clock-free (callers pass `now`/`today`). Training numbers
come from one register (`science.ts`, each value labelled Convention, Definition, Our inference
or Evidence gap; an entry may also cite one source from its approved list, checked against
PubMed). Session rules: progression (linear, double, Triple, Greyskull, with an RIR
gate on linear and double), pyramids, supersets, drop-sets and rest-pause (`intensifiers.ts`),
per-side pairs, warm-ups, rest timer, plates and steppers. Planning: schedule (week or rotation
loop, overrides, pass), coverage, future adjustments (a dated override queue only), roles,
explained replacements, custom exercises and a Today summary. Strength balance
(`structural-balance.ts`) divides best e1RMs on a fixed list of matching lifts over 12 weeks;
pull-ups add the weigh-in on or before each set's day. Body and nutrition: weigh-in trend,
measurements, nutrition targets. `core/src/import/` parses workout CSV exports and markdown
training notes (`markdown.ts`: frontmatter plus the actual warm-up and working-set tables, and a
weigh-in table) into deduplicated mutations for `scripts/import-history.ts`.

**Recovery from backup.** The nightly SQLite snapshot is the recovery point. Stop the
server, move `app.db`, `app.db-wal` and `app.db-shm` aside together (the last two may be
left by a crash), and only then put the snapshot in place as `app.db`. SQLite replays a log left
beside the file into whatever file is there, which can make the snapshot unreadable. Keep the files
you moved: they are the newest data. Then follow the steps below and start the server. Each server instance
generates a fresh `historyId` and includes it on sync pull pages, push receipt envelopes and
`invalid_cursor` responses. The replica stores that ID with its cursor and receipts. When the
ID changes, it pulls the new history from zero, and only once every page has arrived does it swap
that in for the old base and acknowledgements, in one transaction. Until then the old copy stays
usable, so a server that restarts and goes away again cannot blank a phone mid-workout. A refill
that stops early starts over on the next sync. Queued local
writes still go through normal validation and sync. Quarantined writes stay available for
review. A fully acknowledged change made after the backup can be lost on restore.

A snapshot also brings accounts, sessions, agent tokens and setup codes back as they were when it
was taken. So every restore, from the local snapshots or from iCloud, has these steps as well:

1. Before the server starts on the restored file, run
   `DATABASE_PATH=<restored file> node server/src/invite.ts --expire-codes` from the current
   release folder. It ends every session and revokes every agent token, so nothing signed out or
   revoked since the snapshot works again: everybody signs in again, and agents need new tokens.
   It also deletes every setup code not yet used, and prints how many of each. About the codes: a code that
   was replaced or used after the snapshot would otherwise work again until its first expiry.
   The rows are deleted rather than marked expired, so a later clock change cannot bring one
   back. The command never migrates the file and reads any snapshot up to its own schema. On
   one from before schema v11 (the backup a deploy takes before that migration) it prints
   `"removed":0`: no codes existed then. A file that is not a snapshot of this app fails
   with `database_not_recognized` instead, so `"removed":0` always means a real snapshot
   was checked. `restore-check.ts` prints a snapshot's `schemaVersion`.
2. Block again, with `gym-admin.ts disable <login>`, every account blocked since the snapshot. Run
   `gym-admin.ts audit` on the database you moved aside to see which.
3. Start the server, then invite again everyone whose restored account has no password. That
   includes anyone who finished setup after the snapshot: their password went with it. Their
   account keeps its ID, so once they set a password again their phone signs in and its queued
   changes sync.
4. An account first invited after the snapshot is not in it. Inviting that login again makes a
   new account with a new ID, and a phone that already holds the old account's data answers
   `other_account` to setup and to sign-in. That check stays: a phone's queue is never pushed
   under another account. Leave that phone's data alone and look for a later backup that holds
   the original account before recreating it. If there is none, the changes that phone had not
   synced cannot be attached to the new account. That is the limit of this recovery.

An ordinary server restart also triggers a full pull. This trades one rebuild per client
for automatic restore detection on the single-server deployment, without a database migration.
Deploy the server update before clients that require the history ID.

**Older apps, newer server.** Synced row schemas are strict. The client transport first removes
fields and tables its build does not know (`core/src/tolerant-page.ts`), and the replica records
which app version did that, so the next version reloads the full history once. Every pull also
names the `minimum` and `recommended` app build (`core/src/app-builds.ts`). Raise `minimum` with a
change older builds cannot read at all, such as a new value in an existing field.

The same mutation definitions generate the OpenAPI operations and the MCP tool schemas, so the
app, the API and the agents cannot drift apart.

## Auth and authorization

- **People:** locally provisioned accounts use scrypt password verification and revocable 30-day
  sessions. Passkeys can be enrolled after login when the operator supplies a relying-party ID
  and exact HTTPS origin. Native iOS passkeys also require Associated Domains. The server stores
  only a digest of each session token. The planned iPhone client will keep the token in the keychain.
- **In-app sign-up:** closed unless the operator sets `SIGNUP_MAX_ACCOUNTS`. The public
  `POST /v1/auth/signup` (`auth.signUp`) then creates an account and signs it in while the server
  holds fewer accounts than that, disabled and not yet set up ones included. The count is checked
  again in the transaction that stores the account, so two racing requests cannot both take the
  last place. A closed server answers 403 `signup_closed` before looking at anything else, so it
  says nothing about which logins exist; an open one has to answer 409 `login_taken`.
- **Who an attempt is counted against** (`client-key.ts`): the network peer, or on a loopback
  connection the last address in `X-Forwarded-For`, which Tailscale Serve and Funnel overwrite
  with the real visitor. An IPv6 visitor is their /48. The limit is 5 a minute per login and
  client and 20 a minute per client, so a stranger cannot lock someone else's login out or fill
  the limiter alone. Two password jobs at once is still a server-wide limit.
- **Limits on everyone** (`app.ts`, `storage-budget.ts`): a visitor can have 32 requests open (then
  429 `too_many_requests`), the server takes 2,048 connections, a request must arrive within 30
  seconds and a connection may sit idle for 120. An account can make 100 agent tokens in any 24
  hours.
- **An account's share of the server's time** (`account-time.ts`): the database work done for an
  account, over all its sessions, devices and tokens, adds up as a debt that drains by 250 ms every
  second. At 5 seconds of debt it gets 429 `too_many_requests` before any more work is done, until
  the debt is under 5 seconds again. So it can run 5 seconds ahead and then gets a quarter of the
  time. Work that fails counts too. After work of 10 ms or more the account also rests for as long
  as that work took, so its waiting requests never run back to back ahead of other people's. At most 8 may wait;
  more get 429.
- **An account's storage** (`storage-budget.ts`): 100 MB unless the operator gave it another limit
  (`gym-admin.ts storage-limit`, read on every write, so no restart). It is a logical total: the
  UTF-8 bytes of its synced rows (deleted ones, settings and the plan included), of its stored
  mutations with their reasons, and of the before-values kept for undo, plus 512 bytes for each
  mutation and change. Every push, single mutation and undo is charged in its own transaction. Over
  the limit it is rolled back whole with 507 `storage_full`; reads and repeats of accepted
  mutations still work.
- **What the phone does when storage is full** (`sync-engine.ts`, `engine-host.ts`): only a 507
  that says `storage_full` counts; any other 5xx is "try later". The queue stays as it was, with the
  same ids in the same order, and pulls go on. The phone stops sending by itself, also after a
  relaunch, and the sync badge and Diagnostics say why. **Sync now** tries again, and
  it is back to normal once the whole queue is accepted.

What each route costs the one thread that serves everybody:

| Work                                             | Route                        | Held to                                                                                                                                   |
| ------------------------------------------------ | ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| Validating a body                                | every POST                   | 256 KB a body, 32 open requests a visitor                                                                                                 |
| Writing, and recounting storage before a refusal | push, single mutations, undo | time share, 100 mutations, 5,000 changed rows and 500,000 checked rows a push, and no new mutation after 250 ms (413 `payload_too_large`) |
| Reading changes and turning them into JSON       | pull                         | time share, 1 MB a page                                                                                                                   |
| Agent changes for review                         | `GET /v1/agent-mutations`    | time share, 200 changes with long text and lists shortened                                                                                |
| Friend cards                                     | `GET /v1/friends/cards`      | built in a worker thread, one at a time, for at most 5 seconds; counts toward the share of the account whose card it is                   |
| Password checks                                  | login, setup, sign-up        | two at once, attempts per visitor and login                                                                                               |
| The API document and the exercise catalogue      | their own routes             | built once at startup                                                                                                                     |
| Sessions, tokens, audit, account                 | the rest                     | small indexed reads and writes, not charged                                                                                               |
| WHOOP                                            | `/v1/whoop/*`                | waits on WHOOP without holding the thread                                                                                                 |

Signing out, revoking a session or token, and ending a friendship are never charged, so they work
while an account is over its share. `scripts/bench-busy-account.ts` measures how long an ordinary
account waits while another keeps the server busy.

- **Adding a person by hand:** the operator makes the account on the host. `server/src/provision.ts` creates one with a password piped on stdin.
  `server/src/invite.ts` (`auth.invite`) creates one with no `credentials` row, which no
  password signs in to, and prints a one-time setup code: 10 Crockford base32 symbols (50
  random bits, shown as `XXXXX-XXXXX`; the helpers friend codes use), good for 7 days and one
  use, stored only as a SHA-256 hash in `setup_codes`. Inviting a login that is not set up yet
  replaces its code and nothing else (a lost or expired code); a login that has a password is
  409 `login_taken`, so an invite never resets a password. The person enters login, code and
  a new password of at least 15 characters in the app ("I have a setup code" on the sign-in
  screen), which posts the public `POST /v1/auth/setup` (`auth.setUp`). A password the server
  cannot accept is 400, checked before anything is looked up or counted, so it never spends
  the code or an attempt. Every other
  refusal is the same 401 `invalid_credentials` a failed login gets: a wrong, expired or used
  code, an unknown login, an account that already has a password, a disabled account. So the
  route tells nobody which logins exist or are waiting. A good code is checked again inside
  the transaction that stores the password, marks the code used and issues the session, so
  two racing requests set one password. Setup shares login's limit; there is no separate lockout. A refused setup does
  the dummy password check a failed login does, so refusals for made-up logins cannot fill
  the shared limiter faster than failed logins can. A used or expired code
  stays in the table until the next invite replaces it. `invite.ts` never creates or migrates
  a database: it refuses a missing file and a schema version other than its own. Its
  `--expire-codes` mode deletes every unused code and is the one job it also does on an older
  snapshot (see Recovery from backup); a file that is not this app's database (empty, or
  without the account tables) is refused as `database_not_recognized`, so a mistyped path
  does not read as "no codes to remove". It opens the file once, read/write and never
  creating it (`openExistingDatabase`), and checks the schema on that handle inside the
  transaction that writes. The path is resolved as the filesystem resolves it for the server
  (a symlink is followed before a `..` after it), so both open the same file.
- **A session on the phone:** the app trusts a stored token at launch as belonging to the
  account that owns the phone's replica, and syncs the replica's queue under it. So sign-in and
  setup (`adopt` in `app/src/sync/engine-host.ts`) read the replica's owner first and store a
  new token only for that account, or for a replica nobody owns yet. Another account's token
  is never stored. The new token goes to the keychain first and stays private while it does
  (`prepare` in `secure-value.ts`): no status shows a session, no request carries the token
  and the replica is not bound. It counts as saved only when the keychain holds it and no
  recorded sign-out delete is left to wipe it at the next launch. A save is good only while
  it is the latest request: a sign-out or another save asked for since, even while this one
  still waits behind a slow keychain call, refuses it before it is written. Then the token is
  published and the replica bound in one step with nothing awaited between. A save the keychain refused,
  or a bind that failed (the token is dropped again), is `not_saved`: not a sign-in that is
  gone at the next launch, and not an empty phone left bound to the account. Once the server
  has accepted, adoption always answers; it never throws at the form.
- **Session renewal:** authenticating a session with under 15 days left extends it to 30 days
  from now with one guarded `UPDATE` (an expired or revoked session is never extended) and
  records one `session.renewed` audit event. `last_used_at` is written at most once a minute.
- **Agents:** a signed-in person creates named tokens (`POST /v1/tokens`; secret `gnt_` plus 256
  random bits, shown once, stored as SHA-256). Every token expires: 1 to 365 days, default 90.
  Tokens are listed (`GET /v1/tokens`) and revoked (`DELETE /v1/tokens/{id}`) at once; at most
  20 live tokens per account. Both the HTTP API and MCP enforce the same token scopes.
- **Scopes (final list, `TOKEN_SCOPES` in `server/src/auth.ts`):** `training:read` (catalogue
  and the sync pull of training rows), `body:read` (weigh-ins, measurements), `nutrition:read`
  (nutrition days, supplements and the nutrition targets in settings; without it they pull as
  defaults), `exercises:write`,
  `routines:write` (routines, items, plan, stations), `workouts:write`, `workouts:delete`,
  `settings:write`, `body:write`, `body:delete`, `nutrition:write`. `deleteWorkout`, `deleteSet`
  and `deleteCardioSession` need `workouts:write` and `workouts:delete`; `deleteGoal`,
  `deletePlanVersion`, `removeWeighIn` and `removeMeasurement` need `body:write` and
  `body:delete` (`DELETE_SCOPES` in `server/src/auth.ts`). Grant a delete scope deliberately;
  the app leaves both unticked. **A body or nutrition write scope only comes with its read
  scope** (`READ_SCOPE_OF_WRITE` in `core/`): every mutation that needs `body:write` also needs
  `body:read`, and `nutrition:write` needs `nutrition:read`; a token cannot be made with the
  write alone, and one made before the rule is refused when it writes. The reason: a caller
  that writes rows it cannot read still learns which days hold one (a Health weigh-in kept out
  by a manual one, an `id_taken` on a reused row id, the shared change counter), and hiding
  those one at a time did not hold. `setMeasurement` checks its lengths against both units
  before any row is read (`lengthFitsAnyRow`). An
  `updateSettings` patch that changes `goalWeight` also needs `body:write` and `body:read`, and
  one that changes `nutritionTargets` also needs `nutrition:write` and `nutrition:read`
  (`FIELD_SCOPES` in `core/`, checked by
  `mutationActions`; stated in each OpenAPI operation and MCP tool description). A coach preset
  is `training:read` + `routines:write`. No scope grants WHOOP data, and none ever will without
  the owner asking.
- **`GET /v1/me`** tells any bearer who it is and which scopes it holds (MCP uses it to offer
  only the tools its token may call).
- **Session-only actions:** `session:manage` (logout, `GET /v1/sessions`,
  `DELETE /v1/sessions/{id}`), `passkeys:manage`, `tokens:manage`, `agents:review`,
  `audit:read` and `whoop:manage` (every WHOOP route). A token can never hold these, whatever its
  stored scopes say.
- **One permission check.** Every route and mutation calls `can(actor, action, ownerId)`. The
  actor is a session (every owner action) or a token (only its scopes); neither reaches another
  owner. A refusal is `403 {"error":"forbidden","scope":"<missing>"}`. `can()` has a test table.
- **Disabled accounts** (`users.disabled_at`, set by the operator CLI) cannot log in by password
  or passkey, and their sessions and tokens fail authentication.

### Agent review and revert

Agent writes apply directly and are attributed: each `mutations` row records `actor_kind` and
`token_id`. For token mutations the server also stores, per touched row, its state before the
mutation's first write (`mutation_effects`). The owner lists them (`GET /v1/agent-mutations`,
each with its validated `args` and the agent's `reason` or null) and reverts one (`POST /v1/agent-mutations/{id}/revert`): updated or archived rows get their
before-values back, created rows are archived through the store rules, and every restored row is
appended to `changes`, so clients pull the revert like any other write. A revert is refused with
`409 revert_conflict` (naming `table` and `rowId`) if a later change touched one of those rows or
undoing would reach a row the mutation did not touch, and with `409 already_reverted` after the
first. Revert is the one write that is not a registered mutation: it restores server-captured
rows rather than accepting new input, and only an owner session can call it. A restored row keeps
the attribution of the version it restores: undoing an agent's edit of an agent-written set
leaves the set agent-written, and only the owner's own write confirms it. No column records the
writer of a change; it is derived from `changes` and the token mutations' `applied_seq` (a token
mutation's write is the row's last change at or before it, an undo's write the row's first change
after the undone mutation).

### MCP

`mcp/` is a thin stdio MCP server, spawned by the owner's agent client:
`MVPGYM_URL=https://<host> MVPGYM_TOKEN=gnt_... node mcp/src/main.ts` (the old `GYM_NEXT_URL` and
`GYM_NEXT_TOKEN` still work, with a warning on stderr). Configuration comes
from the environment only; stdout carries protocol only, diagnostics go to stderr, and the token is
never logged. It holds no database, file access or session secret (a test scans `mcp/src`
imports). At start it calls `GET /v1/me` and offers only what the token allows:

- **Read tools** (`training:read`): `list_routines`, `get_routine` (as stored),
  `preview_next_session` (what the app will prescribe, each load, rep and set count labelled
  `routine`, `history` or `progression`; without a routine id it takes the schedule's next),
  `list_workouts` (newest first, duration, volume, PRs), `get_workout` (by id, or every id on a
  local date; agents are told to write timestamps with the local offset, since a workout's day is
  the date written in `startedAt`), `get_lift_stats` (PR table and e1RM trend), `get_muscle_balance` (working sets
  only) and `get_schedule` (next 7 days). `get_body_weight` and `get_goals` also need `body:read`; `get_targets` needs `body:read` and `nutrition:read`. Both goal tools read through `core/src/goal-targets.ts`, the same code the app uses, and return each estimate with its band and plain-language caveats. `new_ids`
  returns UUIDv7s for row ids. Reads pull into an in-memory replica (`createSyncEngine`) before
  answering and use the same `core/` functions as the app; loads keep the entered unit plus kg.
- **Write tools** are generated from `trainingMutations`: name, the `inputSchema()` JSON Schema
  verbatim, and a generated description. A tool is offered iff the token holds every scope the
  server checks (`mutationActions`). Each call posts `POST /v1/mutations/:name` with a mutation
  id from `_meta.mutationId` or a fresh UUIDv7; the result echoes it, and a retry with the same
  id returns the stored receipt. Each write tool's schema adds an optional top-level `reason`,
  which the tool sends beside `args`. After a write the replica pulls so the next read sees it.
- Failures (401, 403, validation, unreachable server) come back as tool errors with a JSON
  `error` code; a revoked token fails every call without stopping the server.

### Audit log

`audit_events` records `login.ok`, `login.failed` (account ID when the login exists, nothing
else), `logout`, `session.renewed`, `session.revoked`, `token.created`, `token.revoked`,
`mutation.reverted`, `account.disabled`, `account.enabled`, `account.invited`, `account.setup`, `account.signup`
(a failed setup try is `login.failed` with reason `setup`), `friend.added`, `friend.removed`,
`whoop.connected`, `whoop.connect_failed` (a reason code only), `whoop.disconnected`,
`whoop.refresh_revoked` and `pruned`. No passwords, codes, login
names, IPs, user agents or device labels. Retention: 90 days or the newest 10,000 events,
checked every 256 events; pruning records a `pruned` event and `seq` never reuses a number.
People read only their own events (`GET /v1/audit`). The app's Settings → Security lists them
newest first, beside each agent token's last use from `GET /v1/tokens` (token use is kept as
`last_used_at` on the token, not as audit events).

## Friends

Mutual and opt-in: one person makes a short-lived code, the other accepts, either can end it.
A write that touches workouts marks that user's `friend_cards` row stale. The next friend to
open it has it rebuilt first, with `core/` (main-lift e1RM, recent PRs, weekly streak, sessions per
week). A card reads every workout, so `card-builder.ts` builds it in a worker thread on its own
read-only connection, one card at a time. If a build fails or takes over 5 seconds, the last card is shown
and it is tried again after the next write, or in an hour. Friends can
read cards and nothing else; `can()` has no path from a friendship to `workouts` or `sets`.

PR metrics (`core/src/prs.ts`): `e1rm`, `load`, `assistance`, `reps`, `volume`; a card keeps one
PR per workout and exercise in that order of priority. On an assisted exercise the load is the
assistance: it never earns a `load` PR, `assistance` is the least assistance (lower is better),
and a set is a `reps` PR when no earlier set has as many reps on the same or less assistance and
no other set that session beats it (independent of set order). An assisted set with no
assistance logged reads as 0 kg, as Your lifts and the exercise history read it.

- Routes (owner sessions only; `friends:manage` is never a token scope): `POST /v1/friends/codes`,
  `POST /v1/friends/accept`, `DELETE /v1/friends/:id`, `GET /v1/friends/cards`. The cards
  response also carries `own`: your card built now by the same rules (even with no friend, and
  then not stored). It can be newer than the stored card friends read.
- Codes: 10 Crockford base32 symbols (50 random bits, shown `XXXXX-XXXXX`), valid 15 minutes,
  single use, one live code per person, stored only as a SHA-256. Unknown, expired and used codes
  all answer `invalid_code`; five wrong codes lock that account out of accepting for 15 minutes.
- `can(actor, 'friend_card:read', owner, { friend })` is the only cross-owner path: a session
  whose caller looked up the friendship. The card's main lifts are the four catalogue barbell
  lifts (`FRIEND_CARD_MAIN_LIFTS`).
- `friendCardWorkouts` drops warm-ups and unconfirmed implausible sets. A set counts as
  confirmed when the person wrote it (the app asks before logging a flagged set). A set whose
  current version an agent token wrote (an undo restores the undone version's writer) is
  unconfirmed and is dropped when `checkSet` flags it against the kept history. An undo also
  rebuilds the card.
- A card older than an hour is rebuilt when read, so the weekly streak never goes stale. The
  server has no time zone, so weeks are UTC weeks.
- Your own card in the app is the server's `own` card, because only the server knows which sets
  an agent wrote and you have not confirmed (the replica carries no writer). When the server does
  not send it, the phone builds the card from its replica, counting every set as confirmed, and
  says it may include unconfirmed agent sets. The share sheet sends the card shown and nothing
  else.

## WHOOP

Read-only recovery, sleep and strain from the WHOOP v2 API (`server/src/whoop.ts`). Every route
needs the owner's own session (`whoop:manage`); no agent token scope reaches WHOOP data, and
none ever will without the owner asking.

- **Settings.** `WHOOP_CLIENT_ID`, `WHOOP_CLIENT_SECRET`, `WHOOP_REDIRECT_URI`
  (`$SERVER_URL/v1/whoop/callback`, registered in the WHOOP developer dashboard) and
  `MVPGYM_VAULT_KEY` (32 bytes, base64; the host's `secrets.env` still names it
  `GYM_NEXT_VAULT_KEY`, which the server also reads). Missing any one turns WHOOP off: its routes answer
  `503 whoop_not_configured` and everything else works. Optional `WHOOP_ALLOWED_LOGINS`
  (comma-separated logins; unset means every account) limits who may connect: other accounts
  get `403 whoop_not_allowed` on connect, complete and days. A login taken off the list keeps
  any stored row, shown as connected with `allowed: false`, and may still disconnect it. A
  malformed key, redirect URI or
  login list stops startup. `main.ts` removes the client secret and vault key from
  `process.env` once read, so child processes never inherit them; the process's starting
  environment (`ps eww`, same user only) still holds them, as does the mode-600 `secrets.env`.
  Backups and `restore-check` never need the key.
- **Connect.** `POST /v1/whoop/connect` returns the authorize URL (scopes `read:sleep
  read:recovery read:cycles read:workout offline`) with a 256-bit state, bound to the account,
  one use, 10 minutes, at most five pending per account. The app opens it in the browser (which
  does not carry the app's session). States live in process memory, kept as SHA-256: one
  process, and a restart only means tapping Connect again.
- **Callback, then complete in the app.** `GET /v1/whoop/callback` is public and exchanges
  nothing: the browser that lands there has no session, so it cannot prove who finished the
  flow. For a live state and a well-formed code it returns a fixed HTML page (strict CSP,
  `no-referrer`, `no-store`) that opens `mvpgym://whoop/complete?code=…&state=…` (meta refresh
  plus a visible link; both values validated and URL-encoded, the link HTML-escaped). A denial
  consumes the state and audits `denied`. The app (scheme `mvpgym` in `app.json`) posts them to
  `POST /v1/whoop/complete` with its session. The server consumes the state first, whatever
  follows, and exchanges the code (`client_secret_post`, WHOOP's documented form) only if the
  state was issued to that session's account. A mismatch is `400 invalid_state`, audited
  `state_mismatch`. So a connect link someone else started and forwarded can never put the
  owner's WHOOP under the other account. Replays and expired states are also `400
  invalid_state`; a failed exchange is `502 whoop_exchange_failed`. Another app claiming the
  `mvpgym` scheme could only steal a code it cannot use without the owner's session.
- **Vault.** `{access, refresh, scope}` is sealed with AES-256-GCM, a fresh 12-byte nonce per
  write, the user ID as AAD, and `key_id` = the first 8 hex of SHA-256(key). A row under another
  key, altered, or moved to another user does not open and counts as not connected.
- **Refresh.** When the access token has under 60 s left, or after a 401 (one refresh, one
  retry). One refresh in flight per user. The rotated pair is written (compare-and-swap on the
  nonce, so a refresh never resurrects a disconnected row or overwrites a reconnect) before the
  new access token is used. A refresh answer must list every requested scope; one that leaves
  `scope` out keeps the stored scope rather than dropping the rotated pair. Any 400/401 from the refresh grant except `invalid_client`
  (`invalid_grant`, `token_inactive`, an empty body; for example, a rotation whose answer was
  lost) deletes the row, audits `whoop.refresh_revoked` and answers `409 whoop_not_connected`.
  `invalid_client` keeps the tokens and answers `503 whoop_misconfigured`. Network errors,
  timeouts (10 s on every call), 5xx and other statuses keep the tokens and answer
  `502 whoop_unavailable`. Bodies are read as a stream and cancelled past 1 MiB. WHOOP's error
  bodies are never echoed or logged.
- **Days.** `GET /v1/whoop/days?from&to` (at most 31 days) reads cycles, recoveries and sleeps
  (following `next_token`) and returns one entry per date: `recoveryScore`, `hrvMs`, `restingHr`,
  `sleepPerformance`, `sleepHours`, `strain`, null when missing or unscored (never 0 for
  missing). A cycle joins its recovery by cycle ID and its main sleep by the recovery's sleep ID
  (else the cycle's first non-nap sleep), and is dated by that sleep's wake time at WHOOP's
  per-record `timezone_offset`. Users have no stored time zone, so UTC is the fallback.
- **Disconnect.** `POST /v1/whoop/disconnect` revokes at WHOOP (`DELETE /v2/user/access`, best
  effort: it waits for a refresh under way and tries once more after a 401) and deletes the row.
  A connect still waiting for WHOOP's answer is dropped and its access revoked; a connection made
  while the disconnect waits is kept. Disabling an account deletes its row too, but the operator's
  tool cannot tell WHOOP, so the person removes mvpGym in the WHOOP app. `GET /v1/whoop/status` says `{ connected, configured, allowed }`.
- **Shared allowance.** WHOOP allows the whole server 100 requests a minute and 10,000 a day. One
  account may use 40 and 4,000, counted in memory; past that it gets `429 too_many_requests`. After
  a 429 from WHOOP itself the server asks it for no data until the time WHOOP names (at most 10
  minutes, or a minute when it names none) and answers `502 whoop_unavailable`.
- **App.** Settings has a WHOOP card (Connect, status re-checked when the app returns to the
  foreground or a connect completes, Disconnect with confirm whenever tokens are stored). Today shows today's recovery and
  sleep and yesterday's strain while connected, "—" for missing values, and nothing when WHOOP
  is off or disconnected. Today's always-mounted service hosts the `mvpgym://whoop/complete`
  handler, so it works when the app opened on Train; a link whose post failed can be tapped again. Only the WHOOP cards opt in to the server's 5xx codes
  (`appApi({ serverErrors: true })`), so they say WHOOP is not answering instead of "can't reach
  the server".

## Garmin (step 10b, not live)

Garmin's Personal API is the official, owner-only path to an activity's laps and pace (Part A 6,
[F 09#5]); unofficial Garmin scrapers stay ruled out. `server/src/garmin.ts` is a client only:

- **Key.** `GARMIN_API_KEY`, created by the owner in Garmin Connect (shown once; expires after 30,
  90, 180 or 365 days). `GARMIN_API_KEY_EXPIRES` (YYYY-MM-DD) is the date Garmin Connect shows.
  The key is sent only to the token endpoint, as `Authorization: ApiKey`.
- **Token.** Valid 24 hours or until the key expires; there is no refresh token. The client keeps
  it in memory, exchanges the key again an hour early and once more on a 401, and does not keep
  a token past the key's expiry date. That date is typed by hand, so it warns and names a
  refusal but never blocks a call: Garmin decides whether the key still works.
- **Warning.** `garminKeyWarning` speaks inside 14 days of expiry, on expiry, and when no expiry
  date was given.
- **Data.** `activities` (date range, type) and `activityFile` (the original file as a zip; the
  FIT file inside goes through `parseFit`). Downloads are size-capped; errors never carry the
  key, the token or Garmin's text.

Nothing calls the client except `scripts/garmin-check.ts`, which the owner runs by hand. Going
live needs, in order: the owner's key (which means accepting Garmin's terms), one run of that
script (it proves the token field names, the bearer header and the list units, which Garmin does
not document), then a decision on where splits are stored. That last step is a contract change.

## Operations

During personal testing, the Node server runs on the owner's MacBook, with the Mac mini as the
next host. Bind Node to loopback and use Tailscale Serve for private HTTPS. Give this service
its own SQLite database. Sync and agent requests require the host to be awake and reachable.

Operator CLI (no admin screen): `DATABASE_PATH=<file> node scripts/gym-admin.ts` with `users`,
`disable <login>` (signs out everywhere and blocks login), `enable <login>`,
`revoke-tokens <login>`, `audit [count]` and `audit-prune`. It refuses a missing database file
and prints login names and counts only, never display names, hashes or tokens. Accounts are
still provisioned with `server/src/provision.ts`, or invited with `server/src/invite.ts`. From
the operator's own machine, `scripts/deploy/invite.sh <login> <display-name> [kg|lb]` runs the
running release's `invite.ts` on the host over SSH (`DEPLOY_HOST` from `.deploy.env`), on the
database the server opens. It asks that release's `run-server.sh`, started as launchd starts
it (the agent's `GYM_NEXT_NODE` and `DATABASE_PATH`, from its `WorkingDirectory`), which path
the server ends up with: the wrapper loads `secrets.env` as it does for the server, so a path
set or derived there is followed. `invite.ts` then runs on exactly that path with the agent's
Node, not through the wrapper a second time. The path is
resolved as `main.ts` resolves it (`./data/app.db` only when unset). If it is relative and the
agent has no `WorkingDirectory`, if it is set but empty (the server would then be on a
temporary database), or if the wrapper refuses `secrets.env`, nothing runs. The database
used is printed. `scripts/deploy/invite.test.ts` runs a copy of the script against a
stand-in host (stub `ssh`, temporary `HOME`); it needs zsh.

Backups: a launchd job (03:30, run on wake if missed) runs `scripts/deploy/nightly-backup.sh`
(installed into the host's `bin/` by each deploy). It takes a `VACUUM INTO` snapshot with
`scripts/backup.ts`, checks it with `scripts/restore-check.ts` and keeps 30 plaintext snapshots
locally for fast restores. iCloud Drive gets only an age-encrypted copy,
`gym-next-<ts>.db.age` (30 kept), encrypted to the host's public age recipient file; the private
key is kept off the host. launchd jobs cannot list iCloud folders, so the script prunes iCloud
from its own list of copied names (`backups/icloud-copies.txt`, oldest first), never a glob. After each confirmed iCloud copy it writes `backups/icloud-last-ok`, which the host monitor
alerts on (Telegram) when it is over 26 hours old. It posts a macOS notification on failure. To restore from iCloud:
`age -d -i key.txt gym-next-<ts>.db.age > app.db`, then
`node scripts/restore-check.ts app.db` before stopping the server; then follow every step under Recovery from backup, which says how to swap the file. A restore drill (start the
server on a copied snapshot, compare row counts with live) is run when the host changes.
Litestream is a possible later upgrade.

The backup script snapshots the database the server opens, found the way `invite.sh` finds
it: the agent plist's `DATABASE_PATH`, or the one the release's `run-server.sh` ends up with
after loading `secrets.env`; `./data/app.db` when none is set; a relative path against the
plist's `WorkingDirectory`. (An agent that still starts Node directly never loaded
`secrets.env`, so only the plist is read.) If that cannot be established, or the file is not
there, the backup fails and notifies; it never falls back to a fixed file, so a deploy stops
before it migrates. Its first output line, which a deploy prints, names the snapshot and the
database it came from. A deploy also passes the incoming release's wrapper
(`INCOMING_WRAPPER`): the backup then goes ahead only if that wrapper, started as the deploy
will leave the agent, opens the same file the server uses now. The first switch from Node to
the wrapper starts loading `secrets.env`, which could otherwise send the new release to
migrate a database that was not the one backed up. `scripts/deploy/nightly-backup.test.ts` runs the script against a
stand-in host (stub `age`, temporary `HOME` and iCloud folder); like the `invite.sh` test it
needs zsh.

Shipping both: `scripts/deploy/ship.sh [--dry-run]` deploys the server if it needs it, checks it,
then builds the app and uploads it, in that order because an older server refuses the new app's
edits. It runs the two scripts below, which also work alone. Neither of them checks the branch
(one deploys a ref, the other builds what is checked out), so it ships only when the commit checked
out is `origin/main`. First it runs `build-testflight.sh --check` (settings, clean tree, Xcode
sign-in), so a build that would be refused stops before the deploy. It then compares the live
commit with that one over the paths a release holds (`deploy-server.sh --paths`), tests left out and `deploy-server.sh` itself added,
and deploys when they differ or when it cannot tell. No API route reports the commit: it is read
over SSH from the command line of the process on the server's port, which names the release folder,
and not from the launchd plist, which a deploy cut short leaves naming a release that never
started. Unless the server then answers `/openapi.json` on the host, and after a deploy runs that
commit, nothing is built. It then claims the commit as GitHub does (Release automation, below): one
that is already uploaded is not built again. A dry run stops before the deploy; it does ask origin, the host and
Apple. `scripts/deploy/ship.test.ts` runs it with stand-ins for both scripts and the host.

The scripts: `scripts/deploy/deploy-server.sh [ref]` builds a release of `core`, `server` and `mcp`
locally (production dependencies), copies it to the host, takes a backup, points the launchd
agent at it, restarts and checks `/openapi.json`. The agent runs the release's own
`scripts/deploy/run-server.sh` (Node in `GYM_NEXT_NODE`), which sources `secrets.env` (WHOOP
settings and vault key, mode 600, written on the host by `scripts/deploy/whoop-secrets.sh`;
deploys never touch it) when present and execs Node. On failure it restores the previous plist
(the previous release and its wrapper) and
says to restore the backup if a migration ran. It keeps three releases.
`scripts/deploy/build-testflight.sh [--no-upload | --check]` archives the app with the server address and a
UTC-time build number written into `app/app.json` for the build only, checks both in the archive,
and uploads with the Xcode account. Before an upload with that account it checks Xcode's App Store
Connect sign-in with an empty stand-in archive that cannot be signed, so an expired sign-in fails in seconds and not after the
archive; the check stops Xcode before the step that would create an upload record at Apple. Both read host, address and team from the git-ignored
`.deploy.env`; `build-testflight.sh` falls back to the environment when the file is absent and,
when `ASC_KEY_PATH`, `ASC_KEY_ID` and `ASC_ISSUER_ID` are set, signs and uploads with that App
Store Connect API key instead of the Xcode account. There is no public deployment. GitHub
Actions runs typecheck, lint and tests on PRs.

The server updating itself: `scripts/deploy/self-update.sh`, installed on the host by each deploy and
off until `scripts/deploy/updates.sh on` starts it (launchd `dev.gym-next.updater`, every 5 minutes).
The host asks GitHub; GitHub has no way in. A run:

1. Stops while `updates-paused` exists or another deploy holds `deploy.lock`, which every deploy takes.
2. Fetches `main` over public HTTPS into its own clone and stops until the checks `check` and `guard`
   passed on exactly that commit. Nothing from a commit runs on the host before that.
3. Stops when nothing the server runs changed. If GitHub's record of the live commit is wrong or
   missing it is written again, from the process that is really running.
4. Leaves to a person, with one desktop notification: another number of migrations in `db.ts` (a
   rollback cannot undo one), a changed `.nvmrc`, and a live commit that is unknown or not on `main`.
5. Runs that commit's `deploy-server.sh` with `DEPLOY_HOST=local`, which does the same backup, health
   check and rollback without SSH. `FROM` names the release it means to replace, so it never undoes
   a deploy that finished meanwhile. Server code that was rolled back is not tried again, also not in
   a later commit that leaves it as it is. Any other failure is tried three times, because each try
   makes a backup and 30 are kept.
6. Notifies when the newest release is live but not healthy.

Deploying anything but the newest `main` by hand creates `updates-paused`, or the next run would undo
a rollback. `updates.sh on` ends the pause. `on` and `off` wait for a
deploy to end, as stopping one half way could leave the server stopped. A deploy cut off before the
restart is put right by the next one. The price of this: whoever can merge to `main` can run
code on the host with nobody in between, so a stolen GitHub account could. The host holds one GitHub
credential, a fine-grained token for this repository with Deployments: write, in
`updater/github-token` (mode 600), read only by `server-state.sh`. It cannot change code, tags, workflows or secrets; stolen, it
could make GitHub build an app before the server is ready. Not caught: a release that is healthy but
wrong. `scripts/deploy/self-update.test.ts` runs all of this on a stand-in host.

Release automation: `.github/workflows/release.yml` runs `build-testflight.sh` on a `macos-26`
runner (Xcode pinned with `DEVELOPER_DIR`, now 26.6) for every push to `main` that touches what the
app is built from: `app/`, `core/` (tests and Markdown left out) or either lockfile. It can also be
started by hand from `main`. One release runs at a time and none is cancelled mid-upload. Linux jobs
decide before a macOS runner starts:

1. `gate` names any of the five secrets that is missing and ends the run with a notice. It then asks
   `scripts/deploy/server-state.sh wait` whether the live server can take this commit's app: it can
   when the live commit includes this one, or when nothing the server runs differs between them (the
   rule `ship.sh` uses). It asks again for 25 minutes, long enough for the checks to pass and the
   host to update itself, or for a deploy by hand. Then the run fails with what to do. Update the server, then choose
   **Re-run all jobs** on that run, or run `ship.sh`, which deploys and uploads itself.
2. `claim` creates the tag `testflight/<commit>` with `scripts/deploy/upload-claim.sh`. Only one
   claim can exist, and `ship.sh` makes the same one, so a commit is not uploaded by both. A commit
   older than one already claimed is refused, as it would reach testers as the newest build. After
   the upload the tag stays and names the build. A failed build deletes it (`record` job), also one
   cut off while uploading, so look in App Store Connect before running that one again. `ship.sh`
   stopped by hand while uploading keeps it.
   `build-testflight.sh` run alone neither checks nor makes a claim. To upload a commit again on
   purpose, or free a claim left by a Mac that was switched off:
   `git push origin :refs/tags/testflight/<commit>`.

How GitHub knows what is live: it never contacts the server, which may be private to the tailnet.
`deploy-server.sh` records the commit as a GitHub deployment in the environment `server`, with the
Mac's `gh` sign-in, after its health check. It withdraws the previous record before it switches, so
a failed, rolled back or interrupted deploy leaves GitHub with no live commit and no app is built.
If GitHub cannot be told, only the newest `main` is deployed, unless `UNRECORDED=1` is set: going back
to an older commit would leave GitHub naming the newer one.
`ship.sh` records the live commit when it finds it healthy without a deploy. The record is public:
anyone can see which commit is live and since when, so also that a fix is not deployed yet. It does
not hold the server's address. It is a record, not a live check: a server that has stopped, or was
moved to another release by hand on the host, is not noticed until the next deploy or `ship.sh`.

Cost: standard GitHub runners, `macos-26` included, are free while this repository is public. If it
becomes private, macOS minutes are billed ($0.062 each in December 2026, after the plan's included
amount), and on the Free plan environments, and so these secrets, stop working.

`.github/workflows/testflight-expiry.yml` runs weekly: if no release run uploaded a build in the last
75 days (TestFlight builds expire after 90), it opens one "TestFlight build expires soon" issue.
Uploads from the Mac are not seen by it, so after one the issue may still open; close it by hand.

Who can reach the App Store Connect key:

- The workflow starts only from a push to `main` or by hand, both of which need write access, held
  by the owner alone. A pull request from a fork gets no secrets and a read-only token, starts only
  after the owner approves it, and never runs `release.yml`. Merging one does run its code here.
- The secrets live in the environment `testflight`, which only `main` may use. As plain repository
  secrets, any pushed branch could read them with a workflow of its own.
- Only the `testflight` job sees their values. Its token can only read the repository; the jobs that
  can write tags have no secrets. Actions are pinned by commit and no cache is restored.
- What remains: Expo prebuild, CocoaPods, Metro and Xcode build phases run package code beside the
  key, and an npm install script could leave a process waiting for it. The lockfiles pin the npm
  packages. A malicious dependency merged to `main` could take the key, so read dependency updates.

Owner setup, once, in this order:

1. Create the environment and limit it to `main`: repository Settings → Environments → `testflight`
   (New environment if it is not listed) → Deployment branches and tags → Selected branches and tags
   → add `main`.
2. App Store Connect → Users and Access → Integrations → Team Keys: generate a key. Only the Account
   Holder or an Admin can; the first time the Account Holder must request access there. Download the
   `.p8` (only once) and note the key ID and the issuer ID. Role: **Admin**. It built, signed and
   uploaded here on 2026-12-28. No lower role has been tried. Uploading needs only Developer, but the runner has no signing certificate, so the export signs with a cloud-managed
   one. Apple gives that to Admin, and to other people by a permission that a team key reportedly
   cannot have; App Manager keys are reported to fail with "Cloud signing permission error". An Admin
   key can also manage users and every app. To use a lesser key, sign with a stored certificate
   instead (below).
3. Add the secrets to that environment: `gh secret set ASC_KEY_P8 --env testflight < AuthKey_<id>.p8`,
   and `gh secret set <name> --env testflight` for `ASC_KEY_ID`, `ASC_ISSUER_ID`, `APPLE_TEAM` and
   `SERVER_URL`. Without `--body` it prompts for the value, which keeps it out of shell history. Then
   delete the local `.p8` or keep it in a password manager.
4. Run `scripts/deploy/deploy-server.sh` once from an up-to-date `main`, which makes the first record
   of what is live.
5. Start one run by hand (Actions → release → Run workflow, or
   `gh workflow run release.yml --ref main`) and confirm the build reaches TestFlight. The first one
   took 16 minutes on macOS; raise `timeout-minutes` (60) if it ever runs past about 40.

Risk: each fresh runner has no development certificate, so the archive step may create a new
Apple Development certificate per run, and a team has a small cap on them; after a few releases
the archive can fail on the cap. If a run fails on
signing or the cap, revoke the stale "Created via API" development certificates in Certificates,
Identifiers & Profiles; if it keeps happening, switch to manual signing: store a distribution
certificate (`.p12` and password) and App Store profile as secrets and import them into a
temporary keychain in the job. Until fixed, upload locally with `build-testflight.sh`.

## Independent app and data import

- `core/` and `server/` are built cleanly in mvpGym's own domain model. Ideas and formulas
  (Epley, linear/double progression) are free to use; `openGym`'s code and exercise catalogue
  are never copied, and `core/` does not imitate `openGym`'s legacy `training.js` API.
- The catalogue starts from `yuhonas/free-exercise-db` (Unlicense, filtered to 678 strength
  exercises; see `NOTICE.md`).
- In P3, build a new Expo iPhone app named mvpGym in `app/`, a standalone package (not a root
  npm workspace). It takes over the existing mvpGym TestFlight listing and its bundle ID
  `io.github.michaelportale.opengym` (inherited from the retired `openGym` app; only the ID is
  reused, never its code or data). `app/app.config.ts` extends `app.json`: unless
  `APP_VARIANT=production` the bundle ID gains `.dev` and the name " Dev" (so `npx expo run:ios`
  builds "mvpGym Dev" beside the TestFlight app, as `ios/mvpGymDev.xcworkspace`).
  `scripts/deploy/build-testflight.sh` exports the production variant and checks the archive's
  bundle ID. Its data layer uses `core/`,
  local `expo-sqlite`, and push/pull sync. Built so far (Expo SDK 58): the scaffold, a SQLite `ReplicaStorage` behind a `SqlDb` port (expo-sqlite
  on the phone, `node:sqlite` in Vitest; nestable savepoint transactions) that passes the core
  conformance suites, and an engine host (login, token in the keychain via expo-secure-store,
  debounced sync, sync status). Run `npm install` at the root first (Metro resolves `core`'s
  dependencies there), then `cd app && npm ci && npm run check`; `npx expo run:ios` needs
  `LANG=en_US.UTF-8` for CocoaPods.
- App layout: `theme/` tokens (the only source of colours, sizes and durations), `ui/` kit
  (the only place `Pressable` is used), `a11y/` spoken labels, a small hand-rolled `nav/` (tab
  bar plus per-tab stacks; no navigation library), `native/` ports with fakes (haptics,
  notifications, keep-awake, photos, files, Apple Health), and `features/<area>/` with a pure
  `*-model.ts` per screen tested under Node. Tabs: Today, Plan, Train, Progress, Exercises;
  Settings is pushed from the header gear.
- Plan tab: `week-model.ts` holds the dated week and `schedule-model.ts` the rotation and what
  every Plan screen shares. Their rules are the pure functions in `core/src/schedule.ts`; the
  starter workouts are in `core/src/starters.ts`. The whole schedule is one plan row, so a change
  is sent as `editPlan` (`plan-edit.ts`): `planChanges` finds what a rule's patch changes and
  `applyPlanEdit` merges it into the row the server holds, so changes to different days both
  stay. `updatePlan` replaces whole fields and is kept for older apps and edits already queued:
  one of those can still overwrite another device's change. What belongs together (a
  workout and its day, several added exercises, a deleted routine and its dates) is written in
  one `engine.transaction`. Past days, and today once its workout is started, are recorded as
  overrides for `OVERRIDE_HISTORY_DAYS`, so an edit does not rewrite them. In a rotation, a date
  Adjust ahead set is ignored once its workout was trained on an earlier day
  (`withoutSpentDates`); one set by hand is not. The two are told apart by
  `adjustment.replacedOverrides`: an `editPlan` that sends `overrides` without `adjustment` takes
  the dates it names out of that list (`adjustment` is null once it is empty). A client that
  writes `overrides` through `updatePlan` must do so itself. Otherwise a date the user set can
  count as spent, and undoing the adjustment would overwrite it. Accepting Adjust ahead sends every
  date on its new list, so the list and the dates agree. If two devices both accept before syncing,
  all their dates stay and Undo removes only the later one's.
- Compatibility: update the server before the app, because an older server refuses `editPlan` and
  the app would hold its schedule changes as failed. The plan row itself is unchanged, so an older
  app keeps syncing.
- Unsaved edits: a screen passes `onBack` to `Screen` and calls `useHoldLeave`, which has the
  navigator ask it (`nav/leave-guards.ts`) before a second tap on its tab drops it. No other
  navigation drops a screen: there is no edge swipe, and a hidden tab stays mounted. A sync can
  still drop unsaved edits without asking: when another device replaces or removes the exercise
  being edited, its draft has nothing left to apply to. `Screen`'s `footer`
  is pinned above the keyboard, and the focused field is scrolled into what is left.
- The session token is stored with the origin that issued it and attached only to requests to
  that origin (`tokenFor`); changing the server address checks `/health` and signs out first.
- Phone-only data, never synced: session drafts and UI state, progress photos (stored by file
  name), reminder settings, a server-address override and the last sync time.
- Exercise stills: `npm run stills` fetches the catalogue's images at the pinned upstream commit
  into the data directory (SHA-256 checked against a committed manifest); signed-in clients read
  them from `GET /v1/exercise-images/:id/:n` and cache them on the phone.
- Apple Health sync is logic behind a `HealthPort` (`features/health/`, tested with a fake); the
  only module importing the HealthKit bridge (`@kingstinct/react-native-healthkit`) is
  `native/expo-health.ts`. It is off until turned on in Settings; where HealthKit is not
  available Settings shows it as unavailable. A row missing from the replica deletes its Health
  copy only while the replica is known complete (a clean sync this launch, none running), so a
  history reset never empties Health.
- Owners can opt to import their own exported workout history and custom exercises.

## Phases

| Phase | Delivers                                                                                                         |
| ----- | ---------------------------------------------------------------------------------------------------------------- |
| P0    | Repo, TypeScript setup, CI, this document, `core/` and `server/` skeletons                                       |
| P1    | `core/`: units, ids, exercises + catalogue, sets/workouts, e1RM, routines, linear & double progression, PRs/card |
| P2    | `server/`: schema + migrations, auth, validated mutations, push/pull sync, OpenAPI                               |
| P3    | Independent Expo iPhone app (mvpGym) on `core/` + sync, optional personal history import                         |
| P4    | Scoped API tokens, `mcp/` with read + scoped write tools generated from mutation schemas                         |
| P5    | Friends (optional): invite codes, precomputed cards, revoke                                                      |

## Build, test, run

- `npm install`, then `npm run check` (typecheck, Biome lint, Vitest). Node 24 is pinned in `.nvmrc`.
- Run the server: `PORT=3000 DATABASE_PATH=./data/app.db npm start -w server`.
- `npm run catalogue` regenerates `core/src/catalogue.json` from the pinned upstream data (SHA-256 verified); never edit it by hand.

## Agent tooling

Shared Claude Code settings live in `.claude/settings.json` and apply to every agent session in
this repo; personal overrides go in the git-ignored `.claude/settings.local.json`.

- **Format on edit.** `PostToolUse` on Edit, Write and MultiEdit runs `.claude/hooks/format.sh`:
  Biome formats the one edited file if it is `.ts`, `.tsx`, `.js` or `.json` inside the repo. It
  never blocks an edit.
- **Checks on stop.** `Stop` runs `.claude/hooks/stop-checks.sh` on everything the branch
  changed: `git diff` from the merge base with `origin/main` (commits made during the turn and
  the working tree) plus untracked files, or from `HEAD` when there is no `origin/main` (it then
  warns that only uncommitted changes are checked). Diffing
  against `HEAD` alone let a commit made before Stop skip every check. It typechecks each touched part (`core`, `server`,
  `scripts`, `mcp`, `app`; a `core` change typechecks every part, since all of them import it)
  and runs `vitest related` on the changed files, with four workers at the root. A failure prints
  the last 40 lines and exits 2, which sends the agent back to fix it. It blocks once per turn: the
  next stop (`stop_hook_active`) checks again, and the user sees a warning if a check still fails.
  A check whose tool is not installed also shows a warning. Measured on 2026-12-19: about 1s
  for a server edit, 5s for an app edit, 28s for a `core` edit (the worst case, 67 related test
  files). The full suite stays in `npm run check` and CI.
- **Codex.** `.codex/config.toml` runs the same deny list and the same Stop checks, once the folder
  is trusted and each hook is approved in Codex. The format hook stays in the git-ignored
  `.codex/hooks.json`; a `Stop` entry left there runs the checks a second time.
- **Impeccable.** The design detector runs on `SessionStart`, after Edit and Write, and as a deep
  pass on `Stop` after the checks pass (chained in one command, because hooks for one event
  otherwise run in parallel). Each entry does nothing when the skill is not installed.
- **Permissions.** Allowed without a prompt: the check, typecheck, test and Biome commands, git
  status, diff, log, commit, `switch -c` and non-force push, `git add` only as `-A`, `-u`, `.`
  or `-- <paths>`, and `gh pr` create, view, checks and squash merge. Denied: reading `.env*`,
  `.deploy.env`, `*.db` (health data), `*.p8` and `.work/ops/`; `git add -f` and `--force` (and
  its abbreviations such as `--fo`); force pushes; the deploy scripts, SSH, launchd and Tailscale;
  `gh workflow run` and `gh secret`; anything that names `/v1/tokens`, an agent token variable or
  the host's data folders. A deny rule matches text, not parsed options, so `git add -Af .env`
  slips past it; that is why `git add` is allowed only in the four forms above, and every other
  form prompts. CI runs shellcheck on `.claude/hooks/*.sh`.
