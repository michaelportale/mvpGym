# Schedule edits send only what changed

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two schedule edits to different days both survive, whatever order they reach the server in.

**Architecture:** A new mutation `editPlan` merges a keyed difference into the one plan row. The app keeps every scheduling rule and derives the difference in its single write path, `writePlan`. `updatePlan` stays for older apps and queued edits.

**Tech Stack:** TypeScript strict, zod, vitest, the existing sync engine. No new dependencies, no database migration.

**Spec:** `.work/specs/2026-12-28-changed-days-only-design.md` (approved, git-ignored)

## Global Constraints

- The plan row gains no field: an older app stops syncing on an unknown one.
- `updatePlan` keeps its current meaning and schema.
- `core/` is pure: no I/O, no `node:*`, no clock. Relative imports end in `.ts`; no enums, namespaces or parameter properties. Export through `core/src/index.ts`.
- Never weaken or skip a failing test. Test first, see it fail, then make it pass.
- No em dashes anywhere, comments and commits included. Comments explain why.
- No real names, emails or home paths. Commit subjects `area: lowercase summary`. Stage with `git add -- <paths>`. Do not push.

## Review Focus

1. A 28-day history rewrite plus a clear can touch more keys than the row holds: the edit must be accepted.
2. Merging two devices' dates past the row's cap: the oldest go, the edit is not refused.
3. `clearRoutine` drops a date Adjust ahead set but must leave its undo entry: applying the difference must give exactly today's result.
4. An edit replayed over a newer plan (offline queue, retry) must not resurrect or drop keys it does not name.
5. A key cleared on one device and already gone on the server: no error.

---

### Task 1: `editPlan` in core, server and MCP

**Files:**
- Create: `core/src/plan-edit.ts`, `core/src/plan-edit.test.ts`
- Modify: `core/src/training-schemas.ts`, `core/src/training-mutations.ts`, `core/src/index.ts`, `core/src/sync-sim.test.ts`, `core/src/testing/store-conformance.ts`, `mcp/src/tools.ts`, `docs/ARCHITECTURE.md`, `docs/CHANGELOG.md`
- Test: also the lists in `core/src/training-mutations.test.ts`, `server/src/mutation-api.test.ts`, `server/src/isolation.test.ts`, `server/src/agents.test.ts`, `mcp/src/mcp.e2e.test.ts` that name every mutation or prove proposals

**Interfaces (produces):**

```ts
// training-schemas.ts: the wire patch, strict, every field optional, at least one supplied
export const planEditPatch // week: partial weekdays, routine id | null
                           // overrides: Record<day, routine id | 'rest' | null>, at most 120 keys
                           // dayMarks: Record<day, mark | null>, at most 800 keys
                           // aims: partial Record<muscle, aim | null>
                           // mode, loop, adjustment: as in planRow, whole
// plan-edit.ts
export type PlanEditPatch = z.output<typeof planEditPatch>
/** What `patch` changes in `plan`, or null when it changes nothing. */
export function planChanges(plan: Plan, patch: PlanPatch): PlanEditPatch | null
/** Merges an edit into whatever plan is there. */
export function applyPlanEdit(plan: Plan, edit: PlanEditPatch): Plan
```

The invariant: `applyPlanEdit(plan, planChanges(plan, patch))` deep-equals `{ ...plan, ...patch }`.

Rules for `applyPlanEdit`:
- `week`: each named weekday is replaced, null included. `overrides`, `dayMarks`, `aims`: each named key is replaced; null deletes it, and deleting a missing key does nothing.
- `mode`, `loop`, `adjustment`: replaced whole.
- When `overrides` is given without `adjustment`, the named dates leave `adjustment.replacedOverrides`; an emptied list makes `adjustment` null.
- After merging, over 60 overrides or 400 day marks the earliest dates are dropped until it fits. Reuse existing constants rather than adding copies.

`planChanges` compares by value (aims, loop and adjustment are objects). It sends `adjustment` only when the merge without it would not already give the patched one; that is what keeps the invariant for `clearRoutine`.

- [ ] **Step 1: failing tests in `plan-edit.test.ts`.** The invariant over every patch builder in `schedule.ts` and `adjust.ts` (`setWeekday`, `assignEvery`, `setOverride` set and clear, `moveSession`, `clearRoutine` with and without an adjustment naming the routine, `saveLoop`, `startOver`, `switchMode`, `acceptAdjustment`, `undoAdjustment`, `markDay`), in week and rotation mode. Then: `setWeekday` for Tuesday on a plan with other weekdays set names only `tue` in `week`; a patch equal to the plan gives null; both arrival orders of Tue=A / Fri=B, of two dates, and of a date and a weekday keep both; a hand-set date leaves the undo list without `adjustment` being sent; clearing a missing date is a no-op; merging past 60 dates keeps the newest 60 and the edited date; 88 changed dates are accepted.
- [ ] **Step 2: run it, see it fail.** `npx vitest run core/src/plan-edit.test.ts`
- [ ] **Step 3: implement the schema and both functions.** Pass.
- [ ] **Step 4: the mutation.** `editPlan`, scope `routines:write`, args `{ id, patch: planEditPatch }`; apply reads the plan row, merges with `applyPlanEdit`, parses with `planRow`, updates. Failing tests first in the store conformance suite and in the server lists (scope, isolation, idempotent retry, revert restores the row).
- [ ] **Step 5: the four reproduced losses, through `createSyncEngine` and `createFakeServer`,** in both arrival orders where there are two devices: Tue=A on one and Fri=B on the other; two dates; a date and a weekday; and a proposal naming Friday approved after the owner set Tuesday. Both edits must be in both devices' plans.
- [ ] **Step 6: the simulator.** Add `editPlan` to the v2 operations (a random weekday, a date set, a date cleared) and to its coverage list. If adding it shifts existing seeds, keep the documented regression seeds meaningful and say what you did.
- [ ] **Step 7: proposals.** `proposeChange` refuses an `updatePlan` change whose patch has `week`, `overrides`, `dayMarks`, `aims` or `adjustment`, with an `InvalidMutationError` that names `editPlan`. `decideProposal` still applies one already waiting. `mode` and `loop` through `updatePlan` stay allowed.
- [ ] **Step 8: MCP descriptions.** `editPlan` says it changes only the days it names and null clears; `updatePlan` says it replaces whole fields and to prefer `editPlan`; `proposeChange` says plan days go through `editPlan`.
- [ ] **Step 9: docs.** ARCHITECTURE: the Plan tab paragraph on overwriting and on `adjustment.replacedOverrides`, the conflicts paragraph, and a compatibility line: the server is updated before the app, because an older server refuses `editPlan`. CHANGELOG: a dated 2026-12-28 entry, including what is still last-one-wins.
- [ ] **Step 10:** `npm run typecheck`, `npm test`, Biome on changed files. Commit.

### Task 2: the app sends only what changed

**Files:**
- Modify: `app/src/features/plan/schedule-model.ts` (`writePlan`), `app/src/features/plan/plan-model.ts` (`PLAN_MUTATIONS`, `routineNameFor`), `app/src/sync/failure-text.ts`, `app/src/features/coach/coach-model.ts`, comments that say `updatePlan` where it is no longer true
- Test: the sibling tests of each

**Interfaces (consumes):** `planChanges(plan, patch)` and the `editPlan` mutation from Task 1.

- [ ] **Step 1: failing tests.** `writePlan` queues one `editPlan` naming only what changed (Tuesday edit names only `tue`, saving aims names only the changed muscle); an edit that changes nothing queues nothing and reports `saved`; two engines on one fake server editing different days through `chooseDay` or the function the day sheet calls both keep both days; a refused `editPlan` is listed by `heldPlanEdits` as "your schedule" and worded "Schedule change".
- [ ] **Step 2: implement in `writePlan` only.** No scheduling rule moves or changes. Existing tests that pin the name `updatePlan` for an app write change to `editPlan`; nothing else in them may loosen.
- [ ] **Step 3: proposal card.** Failing test, then: a plan change reads in words: `Fri: Pull`, `Tue: Rest day`, `Mon 28 Dec: Rest`, `Mon 28 Dec: as planned` for a cleared date, an unknown routine as `a deleted workout`, the loop as names in order, the mode by `MODE_NAMES`. Applies to `editPlan` and `updatePlan`. Keep the existing limit on details.
- [ ] **Step 4:** `npm --prefix app run check`, Biome on changed files. Commit.
