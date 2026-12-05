# Architecture

Status: v1 (2026-12-01). Codename `gym-next`; the product is named mvpGym.

An iPhone-first strength-training app for a small circle of people (the owner, a partner,
friends), with a public API and MCP server that AI agents use the same way the app does.

## Goals

1. **Works with no signal.** Gyms have bad reception. Logging a set never waits on the network.
2. **One way to change data.** The app, the HTTP API and AI agents (including MCP write tools)
   all go through the same validated mutations. There is no second write path to keep in sync.
3. **Private by construction.** A friend can only ever read a precomputed card, never your rows.
4. **Boring to run.** One process, one SQLite file, private host behind Tailscale Serve, nightly snapshot backups.

Non-goals for v1: web client, nutrition, body measurements, WHOOP/HealthKit, advanced
progression schemes, horizontal scaling.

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

## Data model (v1)

All ids are client-generated (UUIDv7) so the phone can create rows offline.

| Table                        | Key columns                                                                                     |
| ---------------------------- | ----------------------------------------------------------------------------------------------- |
| `users`                      | id, display_name, unit (`kg`/`lb`), created_at                                                  |
| `credentials`                | user_id, kind (`passkey`/`password`), public data, created_at                                   |
| `sessions`                   | token hash, user_id, device name, expires_at                                                    |
| `api_tokens`                 | token hash, user_id, name, scopes (JSON), expires_at, revoked_at                                |
| `exercises`                  | id, owner_id (NULL = catalogue), name, equipment, primary/secondary muscles                     |
| `routines` / `routine_items` | routine, ordered exercises with target sets, rep range, progression rule                        |
| `workouts` / `sets`          | workout (routine_id, started/ended); ordered sets (workout_id, position, load, reps, rir, etc.) |
| `friendships`                | user_a, user_b, status (`pending`/`accepted`), created_at                                       |
| `friend_cards`               | user_id, card JSON, computed_at                                                                 |
| `mutations`                  | id, user_id, name, args, applied_seq, result                                                    |
| `changes`                    | seq (server-wide, monotonic), user_id, table, row_id, op                                        |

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

**Pull.** The phone asks for changes since its cursor (`seq`). The server returns current rows
for everything touched since then, plus the new cursor. The phone writes them, then replays its
still-unacknowledged mutations on top (rebase). The server is the single ordering authority.

**Conflicts.** Creating a new row (workout, set, routine) never conflicts because ids are
client UUIDv7s. Edits to existing sets, routines and settings resolve last-writer-wins per
field in server order (`seq`). Deletes are soft tombstones (`deleted_at` on rows + tombstone
entries in `changes`). Why not CRDTs: the only concurrent edits in this domain are routine edits
by a person and an agent (or rare multi-device corrections); per-field last-writer-wins in
server order is correct for that and needs no library.

The P2 transport accepts direct mutations or atomic batches of up to 100. Each mutation has a
client-generated UUIDv7 distinct from the row ID. Receipts are keyed by owner and mutation ID.
Replaying the same request returns the persisted result. Reusing that ID with different
arguments is a conflict. Pull reads one consistent snapshot, advances over scanned events, and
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

**Recovery from backup.** The nightly SQLite snapshot is the recovery point. Stop the
server before restoring a snapshot and start it again after restoration. Each server instance
generates a fresh `historyId` and includes it on sync pull pages, push receipt envelopes and
`invalid_cursor` responses. The replica stores that ID with its cursor and receipts. When the
ID changes, it clears the old base and acknowledgements and pulls from zero. Queued local
writes still go through normal validation and sync. Quarantined writes stay available for
review. A fully acknowledged change made after the backup can be lost on restore.

An ordinary server restart also triggers a full pull. This trades one rebuild per client
for automatic restore detection on the single-server deployment, without a database migration.
Deploy the server update before clients that require the history ID.

The same mutation definitions generate the OpenAPI operations and the MCP tool schemas, so the
app, the API and the agents cannot drift apart.

## Auth and authorization

- **People:** locally provisioned accounts use scrypt password verification and revocable 30-day
  sessions. Passkeys can be enrolled after login when the operator supplies a relying-party ID
  and exact HTTPS origin. Native iOS passkeys also require Associated Domains. The server stores
  only a digest of each session token. The planned iPhone client will keep the token in the keychain.
- **Agents:** scoped API tokens a person creates in the app (a recognisable prefix, 256 random
  bits, stored as SHA-256, expiry, revocable). Scopes are per category: `workouts`, `routines`,
  `bodyweight`, each `read` or `write`. Both the HTTP API and MCP enforce the same token scopes.
- **One permission check.** Every route and mutation calls `can(actor, action, resource)`. It
  is the only authorization code and has its own test table.

## Friends

Mutual and opt-in: one person makes a short-lived code, the other accepts, either can end it.
After every mutation that touches workouts, the server recomputes that user's `friend_cards`
row with `core/` (main-lift e1RM, recent PRs, weekly streak, sessions per week). Friends can
read cards and nothing else; `can()` has no path from a friendship to `workouts` or `sets`.

## Operations

During personal testing, the Node server runs on the owner's MacBook, with the Mac mini as the
next host. Bind Node to loopback and use Tailscale Serve for private HTTPS. Give this service
its own SQLite database. Sync and agent requests require the host to be awake and reachable.

Backups: a nightly `VACUUM INTO` snapshot is copied to iCloud Drive and checked by a restore
test; Litestream is a possible later upgrade. There is no public deployment. GitHub Actions runs typecheck, lint and tests on PRs. A future release
workflow will build the iOS app and upload it to TestFlight.

## Independent app and data import

- `core/` and `server/` are built cleanly in `gym-next`'s own domain model. Ideas and formulas
  (Epley, linear/double progression) are free to use; `openGym`'s code and exercise catalogue
  are never copied, and `core/` does not imitate `openGym`'s legacy `training.js` API.
- The catalogue starts from `yuhonas/free-exercise-db` (Unlicense, filtered to 678 strength
  exercises; see `NOTICE.md`).
- In P3, build a new Expo iPhone app named mvpGym in `app/`, a standalone package (not a root
  npm workspace), with its own bundle ID and TestFlight listing. Its data layer uses `core/`,
  local `expo-sqlite`, and push/pull sync.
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
