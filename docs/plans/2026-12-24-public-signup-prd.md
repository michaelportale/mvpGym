# PRD for public signup and reliable sync

**2026-12-24 · Proposed · PR #63 · Reviewed revision `e8c2e67`**

A new lifter can create an account, record a workout and confirm that it reached the
server. An existing lifter can keep syncing while another account is busy. When a
limit intervenes, the phone protects unsent work and explains how to recover. The
operator can verify who has access and restore private service.

**Release rule.** Complete R1 through R4 before merging the fixes. Keep the service
private and enrollment closed until every row in the release checklist passes on the
candidate. A missing measurement or an untested recovery path blocks public rollout.

## Product decisions

- Preserve closed-by-default signup, the account ceiling, password policy and one
  account per phone. Count disabled and invited accounts. Commit the account,
  initial rows, credentials, audit events and session together or roll back everything.
- Keep the owner's first-come signup policy. A TestFlight link cannot reserve an
  account. For a specific recipient, keep public signup closed and use the existing
  invitation and one-time setup code. Never embed a shared enrollment secret in the app.
- Keep the 100 MiB default training quota, five-second work allowance, 25% sustained
  share, visitor limits and rolling 100-token creation limit. Define each precisely.
- The recovery mechanism and latency thresholds below are proposed decisions.
  Obtain approval before implementing public contract changes, migrations, new
  dependencies or CI changes. This PRD does not authorize deployment.

## R1. A full account can receive changes and recover

**Problem.** `core/src/http-transport.ts` classifies a push returning `507 storage_full`
as unavailable. In `core/src/sync-engine.ts` this exits the sync loop before pulling.
The app retries and promises later delivery even when capacity will never change.

### Required behavior

1. Recognize the exact status and code. Keep unknown 5xx responses, malformed
   bodies and lost connections on the transient path. Keep 401 on the sign-in path.
2. Preserve the refused batch and subsequent edits in order with their original IDs.
   Keep earlier receipts. Never split, quarantine, drop or acknowledge a mutation
   solely because storage is full.
3. Continue authenticated pulls and replay local edits over the updated base.
   Reconcile earlier receipts only after reaching their sequence. Preserve account
   binding, history reset and conflict handling. A pull cannot advance the last
   fully synced time while writes remain blocked.
4. Show a persistent, accessible warning in the sync badge and Diagnostics. Include
   the pending count. Suggested copy is “Server storage is full. Your changes are
   saved on this phone. Ask the server operator for more space, then tap Sync now.”
   Keep logging, export and **Sync now** available. Never recommend reinstalling.
5. Retain the warning across relaunch for the same account and server. Pause
   automatic push retries, including timers and triggers from new edits. Foreground
   sync can still pull. **Sync now** can attempt recovery. Keep the warning through
   a failed retry. Clear it after the queue is confirmed and normal scheduling resumes.
6. Give the operator a working recovery path. The proposed design shows current usage
   and effective capacity, then allows a bounded per-account increase after checking
   host disk headroom. Reject invalid settings, preserve other accounts' limits and
   document activation, verification and reversal. Lowering a limit must preserve
   existing data and reads. Deleting a workout cannot be assumed to free space
   because soft-deleted rows and history remain stored.

### Acceptance test

Use a small fixture budget, a previously acknowledged write, a refused batch and a
remote change committed by a second device before the refusal. Confirm that the
remote change arrives, local edits remain visible, and the pending count and last
successful sync time remain accurate. Add a local edit, restart and advance the
retry clock. Verify zero automatic repeat pushes. Fail one manual retry, restore
capacity, retry and verify exactly one effect per ID, matching replicas and an empty
queue. Repeat with a session change and a history reset. No account can inherit
another account's warning or queue.

Cover the HTTP transport, sync engine, app engine host, sync badge and Diagnostics.
Exercise the actual server response as well as client test doubles.

## R2. Every training write obeys the same storage budget

**Problem.** The recount in `server/src/storage-budget.ts` filters SQLite objects to
tables, omitting the settings and plan views. Undo in `server/src/agent-review.ts`
restores rows and emits changes outside the accounting path. The global sequence
difference used in `server/src/sync.ts` includes unrelated accounts' activity.

### Required behavior

- Define one billable total per account. Count UTF-8 bytes of current synced row
  bodies, including soft-deleted rows, settings and plan exactly once, stored mutation
  arguments and reasons, and retained before-values. Add the documented 512-byte
  allowance per stored mutation and change. Exclude shared catalogue rows and
  other accounts. Describe the result as a logical training quota.
- Apply the rule to sync batches, individual mutations, agent writes and owner
  reverts, including cascades. Allow an exact fit and idempotent receipt replay.
  On overflow return `507 storage_full` and roll back rows, changes, friend cards,
  audit events and revert markers together. A refused undo remains eligible later.
- Count actual changes for the account. Keep ordinary writes incremental, reconcile
  conservative estimates before refusal and prevent stale undercounts. Publish a
  cache change only after the outer transaction commits. Include initial rows,
  restarts, restore and other supported writers in the consistency model.
- Separately budget for indexes, the SQLite write-ahead log, retained credentials,
  audit history and backups. Document a host capacity calculation that leaves room
  for backup and restore before raising enrollment or an account quota.

### Acceptance tests

| Case                                                   | Required result                                                              |
| ------------------------------------------------------ | ---------------------------------------------------------------------------- |
| Exact fit, then one byte over                          | First commit succeeds. Second rolls back entirely.                           |
| Settings, plan, multibyte text and rewrites            | Independent SQL total agrees after reopening. No double billing.             |
| Two accounts alternate writes                          | Each pays only its own changes. Sequence gaps cause no recount.              |
| Agent edit and undo at the limit                       | Row, feed, audit, cache and marker agree after refusal and successful retry. |
| No-op with reason, duplicate receipt and failed commit | Stored text counts once. Replay and failure add nothing.                     |
| Account already above a lowered limit                  | Reads and replay work. No rows are removed. R1 recovery succeeds.            |

Extend `server/src/storage-budget.test.ts`, `server/src/agents.test.ts` and HTTP tests.
Compare against independently calculated fixture totals with warm and cold caches.

## R3. A busy account cannot stall ordinary sync for seconds

**Problem.** `server/src/account-time.ts` charges selected synchronous operations after
they finish. It cannot interrupt a long operation already running. The PR reported a
roughly seven-second pause despite a low median. That result fails the proposed gate.

### Required behavior

1. Inventory synchronous costs by route in `server/src/app.ts`, including validation,
   reads, writes, card refresh, review, undo, recount and response serialization.
   Identify where each cost is charged or independently bounded. Preserve access to
   sign-out, revocation and recovery when an account is throttled.
2. Share one budget across the account's sessions, devices and tokens. Use monotonic
   time, include failed work, reject excess work before the next costly operation and
   resume after recovery. Exclude other accounts' work and upstream waiting time.
3. Bound individual operations. Measure the slow paths and reduce repeated scans,
   precompute derived data or isolate long work as needed. Keep transactions atomic,
   reads consistent and queues bounded. A wording change or a longer timeout cannot
   satisfy the latency gate.
4. Document the five-second allowance as accumulated work debt draining at 250 ms
   per elapsed second. Test the sustained share separately from latency. Account for
   the initial allowance and final in-progress operation in the measurement.

### Proposed release benchmark

Use an isolated, resource-limited fixture with synthetic accounts on representative
hardware. Record runtime versions, resource limits, data sizes and idle baseline.
Run three five-minute trials. One account performs representative expensive supported
work near its quota while a second completes one small push and pull per second.
Measure each cycle from its scheduled start through completion, including queueing.
Retain all samples, including the first. Report median, p95, p99, maximum, failures
and throttles separately for each trial.

- Each trial must complete all 300 ordinary cycles with zero failures or throttles,
  p95 at most 250 ms, p99 at most 500 ms and maximum at most 1 second.
- The busy account makes progress, receives throttling when due and recovers.
  Fake-clock tests verify debt, failed work, refill and account isolation.
- Verify slot cleanup after completion and disconnect, idle cleanup and recovery
  from transient saturation in the isolated fixture. The phone keeps queued work
  during interruption and catches up afterward.

Record any proposed threshold revision with measurements and obtain an explicit
product decision before changing it. Never run this benchmark on a shared host.

## R4. Clients and the published API agree about limits

| Response                               | Required behavior                                                                                    |
| -------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| `429 too_many_requests`                | Say the server is busy. Preserve sessions and pending work. Use bounded backoff for background sync. |
| `429 too_many_attempts`                | Explain the relevant wait. Distinguish sign-in throttling from the rolling daily token limit.        |
| `507 storage_full`                     | Follow R1 for queued work. Explain refused writes and undo without claiming success.                 |
| Unexpected response or lost connection | Keep the safe fallback. Never assume success.                                                        |

- In `server/src/openapi.ts`, document JSON 429 on every operation, including health,
  sync, generated mutations, images and the separately defined WHOOP callback.
  Preserve each success content type. Document applicable codes and 507 on all
  quota-enforced writes, including undo.
- Cover sign-in, signup, setup, sync, owner controls and MCP. Preserve non-secret
  form fields on refusal. Never automatically resubmit passwords, create accounts,
  mint tokens or repeat undo. Keep the lost-signup-response path that suggests
  signing in when the account may already exist. Keep mutation IDs stable on retry.
- Enumerate the published operations with passkeys enabled and disabled. Assert
  response schemas and compare actual HTTP results with the contract. Test both
  429 variants in signup and other applicable flows. Verify a generic 5xx cannot
  be mistaken for a confirmed quota refusal.

## Operational checks before public access

### G1. Verify proxy identity and visitor limits

Record the intended Tailscale version and configuration. Use an isolated matching
proxy fixture with synthetic addresses. Verify that the effective visitor comes
from the expected local proxy and an absent or invalid forwarded address has a
safe fallback. Cover IPv4, IPv4-mapped addresses, IPv6 /48 grouping and independent
visitor counters. Apply the same normalization to supported direct connections.

Require operator confirmation that the release binds to loopback, only the intended
service occupies the public port and the installed proxy matches the verified
configuration. Measure actual timeout behavior with scheduling tolerance. Rehearse
the return to private Serve. Keep the port private if routing or identity is uncertain.

### G2. Decide WHOOP access before enrollment

An empty `WHOOP_ALLOWED_LOGINS` allows every account on a configured server.
Record an explicit operator choice. For restricted use, allow only existing accounts
controlled by the intended people. Never assign privileges to unclaimed usernames.
If the integration is unnecessary, leave it disabled.

Use dummy accounts and a stub provider to verify an allowed account, a new signup,
an agent token and a person removed from the list. Test status, connect, complete,
data reads and disconnect against the selected policy. An excluded person with an
existing connection must be able to disconnect it. No other account can see its data.

### G3. Prove recovery from the packaged release

Use the release layout with production dependencies, its Node runtime and bundled
`scripts/gym-admin.ts` outside the development checkout. On an isolated disposable
database, list synthetic accounts, disable one, verify its sessions and tokens stop
working, and confirm the other account still syncs. Re-enable the first and verify
old sessions and tokens stay revoked. A missing database must fail without being created.

Rehearse R1 capacity recovery, closing signup, restart, private routing, backup
verification and rollback. Closing signup must leave existing sessions usable.
A disabled account still counts toward the ceiling. Never use the live database for
this drill. Keep evidence free of personal data, credentials and raw request bodies.

## Delivery and release checklist

Implement R2 and the server contract first, then R1 and the client behavior in R4.
Measure R3 against the finished write paths. Complete G1 through G3 on the release
candidate. Update `docs/ARCHITECTURE.md`, `docs/OPERATIONS.md` and the dated
changelog when the fixes land. Attach results to the exact revision and package
tested. Repeat affected checks after any relevant change.

| Evidence                                                                  | Owner               | Status  |
| ------------------------------------------------------------------------- | ------------------- | ------- |
| R1 recovery, restart, account and history changes                         | Core and app        | Pending |
| R2 independent totals, rollback and undo tests                            | Server              | Pending |
| R3 budget tests and all three latency trials                              | Server              | Pending |
| R4 OpenAPI coverage and client error matrix                               | Server, app and MCP | Pending |
| G1 proxy identity, visitor isolation and private rollback                 | Operator            | Pending |
| G2 explicit WHOOP policy and provider-stub results                        | Operator and server | Pending |
| G3 packaged admin, capacity recovery, restore and rollback drill          | Release owner       | Pending |
| Node 24 root and app checks on final revision                             | Release owner       | Pending |
| Fresh iPhone signup, chosen units, first sync and relaunch on final build | App                 | Pending |

Run `npm run check` and `npm --prefix app run check` on the candidate. Retain
regression coverage for the last-slot race, duplicate and invited names, failed
session issuance, a phone already bound to an account, two-account isolation,
separate audit retention and the rolling token creation window.

**Stop rollout** for an unmet gate, incorrect access, lost work or failed recovery.
If a problem appears after launch, return the port to private access, close enrollment,
preserve queued work and the database, and follow the rehearsed rollback. Verify
existing account sync and repeat the failed gates before reopening.
