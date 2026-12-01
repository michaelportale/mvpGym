<!-- FOR AI AGENTS - Human readability is a side effect, not a goal -->
<!-- Managed by agent: keep sections and order; edit content, not structure -->
<!-- Last updated: 2026-12-01 | Last verified: 2026-12-01 -->

# AGENTS.md

gym-next: private, proprietary iPhone-first strength-training app with a planned public HTTP API
and read/write MCP server for AI agents. Authoritative design: `docs/ARCHITECTURE.md` (read before
structural changes).

**Precedence:** the closest `AGENTS.md` to the files you change wins; explicit user prompts
override files.

## Commands (verified 2026-11-28; CI pins Node 24 via `.nvmrc`)

> Source: `.github/workflows/ci.yml` + `package.json`. Run from repo root.

| Task                                             | Command                                                     | ~Time |
| ------------------------------------------------ | ----------------------------------------------------------- | ----- |
| Install                                          | `npm install`                                               | ~5s   |
| Full check (typecheck + lint + test)             | `npm run check`                                             | <2s   |
| Typecheck                                        | `npm run typecheck`                                         | <1s   |
| Lint                                             | `npm run lint`                                              | <1s   |
| Format (writes files)                            | `npm run format`                                            | <1s   |
| Tests (all)                                      | `npm test`                                                  | <1s   |
| Test (single file)                               | `npx vitest run core/src/units.test.ts`                     | <1s   |
| Regenerate catalogue (network; output committed) | `npm run catalogue`                                         | ~2s   |
| Start server                                     | `PORT=3000 DATABASE_PATH=./data/app.db npm start -w server` | -     |

## File Map

```
core/     pure domain logic (no I/O, no node:*; tsconfig has types: []). Barrel: core/src/index.ts
server/   node:http API, auth, SQLite migration, validated mutations, owner sync and OpenAPI
mcp/      planned (P3): scoped agent tokens and MCP tools over the HTTP API
app/      planned (P5): Expo iPhone app over core/ + expo-sqlite sync
scripts/  repo tooling; build-catalogue.ts regenerates core/src/catalogue.json
docs/     ARCHITECTURE.md (authoritative design + phase plan)
```

## Golden Samples (follow these patterns)

| For                       | Reference                                      | Key patterns                                                                       |
| ------------------------- | ---------------------------------------------- | ---------------------------------------------------------------------------------- |
| Pure domain module + test | `core/src/e1rm.ts` + `core/src/e1rm.test.ts`   | pure functions, explicit `\| null`, `RangeError` on bad invariants, sibling Vitest |
| Server route + test       | `server/src/app.ts` + `server/src/app.test.ts` | `node:http`, `node:sqlite`, ephemeral temp dir per test, `listen(0)`               |
| Repo script               | `scripts/build-catalogue.ts`                   | Node 24 direct `.ts`, SHA-256 verification for external data                       |

## Utilities (check before creating new)

| Need                              | Use                                                 | Location                                                 |
| --------------------------------- | --------------------------------------------------- | -------------------------------------------------------- |
| Unit conversion & plate rounding  | `toKg`, `fromKg`, `convert`, `roundToIncrement`     | `core/src/units.ts`                                      |
| Time-ordered client IDs           | `uuidv7(nowMs, random)`                             | `core/src/ids.ts`                                        |
| Exercise model & catalogue lookup | `CATALOGUE`, `exerciseById`, `EQUIPMENT`, `MUSCLES` | `core/src/exercise.ts`, `catalogue.ts`                   |
| Set/workout helpers               | `loadKg`, `isDone`, `isFinished`, `compareWorkouts` | `core/src/workout.ts`                                    |
| Routines & prescriptions          | `Routine`, `RoutineItem`, `assertValidRoutineItem`  | `core/src/routine.ts`                                    |
| Estimated 1RM                     | `estimate1RM`, `bestE1RM`                           | `core/src/e1rm.ts`                                       |
| Progression                       | `recommendProgression` (linear & double)            | `core/src/progression.ts`                                |
| Personal records                  | `exercisePRs`, `findPrEvents`                       | `core/src/prs.ts`                                        |
| Friend card projection            | `buildFriendCard`                                   | `core/src/friend-card.ts`                                |
| Shared training mutation registry | `trainingMutations`, `defineMutation`               | `core/src/training-mutations.ts`, `core/src/mutation.ts` |
| Owner sync                        | `pushMutations`, `pullChanges`                      | `server/src/sync.ts`                                     |
| SQLite WAL handle                 | `openDatabase`, `schemaVersion`                     | `server/src/db.ts`                                       |

## Heuristics (quick decisions)

| When                           | Do                                                                                                                     |
| ------------------------------ | ---------------------------------------------------------------------------------------------------------------------- |
| Adding a new `core/` module    | Keep it pure (no `Date.now()`, `Math.random()`, or `node:*`), export from `core/src/index.ts`, add sibling `*.test.ts` |
| Formatting / style questions   | Run `npm run format` (Biome: 2 spaces, single quotes, no semicolons, 100-col)                                          |
| Adding writes (from P2 onward) | Route through a single validated `defineMutation` definition shared by app, OpenAPI, and MCP                           |
| Adding a dependency            | Ask first; require version published >= 7 days ago; avoid floating ranges                                              |

## Key Decisions

- TypeScript `strict`, `noUncheckedIndexedAccess`, `erasableSyntaxOnly`, `verbatimModuleSyntax`; relative imports end in `.ts`; no enums, namespaces, or parameter properties.
- Node 24 runs TypeScript directly. Zod v4 validates wire data and generates input schemas. SimpleWebAuthn verifies passkey ceremonies.
- Decoupled from `openGym`: build `gym-next` cleanly in its own model; never copy `openGym` code/data or mirror `training.js`.
- v1 agents get both read and scoped write access across HTTP API and MCP via the same mutation schemas.
- Personal testing uses Tailscale Serve and a loopback-only Node listener by default.

## Boundaries

### Always Do

- Work on a feature branch and merge via PR; keep commits atomic
- Commit subjects: `area: lowercase summary` (areas: `core`, `server`, `mcp`, `app`, `docs`, `repo`, `ci`)
- Run `npm run check` and show command output before claiming work is done
- **Changelog:** none; history is commit subjects plus merged PR titles

### Ask First

- Adding any dependency (runtime or dev)
- Changing `.github/workflows/ci.yml`, public API/mutation contracts, or SQLite migrations
- Pushing, force-pushing, or rewriting history

### Never Do

- Import `node:*` or perform I/O inside `core/`
- Copy code or exercise data from `openGym`
- Hand-edit `core/src/catalogue.json` (regenerate via `npm run catalogue`)
- Skip, delete, or weaken tests or lint rules to get green

## Codebase State

- Status: **P2 server implemented.** Password sessions, opt-in passkeys, SQLite migration, training mutations, owner-scoped sync and generated OpenAPI are available. **P3** adds scoped agent tokens and MCP.
- CI pins Node 24 (`.nvmrc`); local machine also runs cleanly on Node 26.
- P5 builds a separate Expo app with its own bundle ID and TestFlight listing.

## Terminology

| Term          | Means                                                                        |
| ------------- | ---------------------------------------------------------------------------- |
| `Load`        | Entered weight + unit (`{ value, unit: 'kg' \| 'lb' }`) preserved as entered |
| `e1RM`        | Estimated 1-rep max in kg (Epley default or Brzycki)                         |
| `RIR`         | Reps in reserve (non-negative integer added to reps for e1RM)                |
| `friend card` | Precomputed public summary for mutual friends; never exposes raw rows        |

## Scoped AGENTS.md (MUST read when working in these directories)

<!-- AGENTS-GENERATED:START scope-index -->
<!-- AGENTS-GENERATED:END scope-index -->
