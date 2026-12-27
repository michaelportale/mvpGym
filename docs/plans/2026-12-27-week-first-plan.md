# Week-first Plan tab Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the Plan tab open on the user's week, where any day can be filled, swapped, moved, rested or started, with starter workouts.

**Architecture:** Schedule rules stay pure in `core/`. App models turn the plan row into view data and `updatePlan` patches. Small components (picker, day sheet, week card, rotation card) are composed by `PlanScreen`; `ScheduleScreen` goes away.

**Tech Stack:** TypeScript strict (`erasableSyntaxOnly`), React Native 0.88 / Expo 58, zod, vitest, Biome.

**Spec:** `.work/specs/2026-12-27-week-first-plan-design.md` (approved; read it whole).

## Global Constraints

- No new dependencies, migrations, CI changes or mutation contract changes.
- Relative imports end in `.ts`/`.tsx`. No enums, namespaces or parameter properties. `core/` has no I/O and no clock; export through `core/src/index.ts`.
- Never use em dashes anywhere. No personal data or home-folder paths in committed files.
- Touch targets through `Tap`/`ListRow`/`Button`; no raw Pressable. Every row has a VoiceOver label; state never by colour alone.
- Two iOS Modals must never overlap: change steps inside one `Sheet`, or use `useAfterDismiss` before opening a sheet or pushing a screen.
- Tests may change only where the spec's "Schedule rules that change" reverses them.
- Commit subjects: `area: lowercase summary`. Stage with `git add -- <paths>`. Do not push.
- Checks: root `npm run check`; app `npm --prefix app run check`.

## Review Focus

1. Double tap on a starter or on Create: exactly one routine is made (Task 3).
2. Offline: starter created and assigned offline, then synced: nothing quarantined, plan points at the routine (Task 2).
3. The day changes at midnight with a sheet open: writes use the date the user tapped; a refused date shows its reason in the sheet (Task 3).
4. A routine deleted on another device while its day sheet is open: the sheet says so, no crash (Task 3).
5. Long routine names and the largest text size: name wraps, state words stay readable (Tasks 3, 4).

---

### Task 1: Schedule rules in core

**Files:** Modify `core/src/schedule.ts`, `core/src/adjust.ts`, `core/src/index.ts` (if exports are listed), and the one caller of `setWeekday` in `app/src/features/plan/schedule-model.ts` (pass `ctx.today`; its signature gains `ctx: ScheduleCtx`, also at its call sites). Test: `core/src/schedule.test.ts`, `core/src/adjust.test.ts`.

**Produces:**

```ts
export const OVERRIDE_HISTORY_DAYS = 28
setWeekday(plan: Plan, day: Weekday, routineId: string | null, live: ReadonlySet<string>, today: string): PlanPatch
assignEvery(plan: Plan, date: string, routineId: string | null, live: ReadonlySet<string>, today: string): PlanPatch
moveSession(plan: Plan, from: string, to: string, live: ReadonlySet<string>, today: string): PlanEdit<'outside_window' | 'nothing_to_move'>
clearRoutine(plan: Plan, routineId: string, today: string): PlanPatch   // week, overrides, adjustment; not the loop
switchMode(plan: Plan, mode: PlanMode, today: string): { patch: PlanPatch; confirm: boolean; clearsDates: boolean }
```

- [ ] **Step 1: Write failing tests** (fixtures as in the existing files; TODAY is Monday 2026-12-07):
  - `rotation: rest today returns the next session tomorrow`: loop [A,B], today `'rest'` gives `{ routineId: A, reason: 'rest', on: '2026-12-08', doneToday: false }`; tomorrow also `'rest'` gives on `2026-12-09`; tomorrow pinned to C (outside the loop) gives C on `2026-12-08`.
  - `rotation: today's pin wins outside the loop and when done this pass`: loop [A,B], today C gives C/`override`; A done 2026-12-05 and today A gives A/`override`.
  - `rotation: a finished pin is not offered again`: loop [A,B], A done 2026-12-05, today pinned B and B finished today gives A/`loop`.
  - `past rest survives an unrelated edit`: week mon A, override TODAY `'rest'`; on 2026-12-08 `setOverride(..., '2026-12-11', B, ...)` keeps TODAY `'rest'`; an override 29 days old is pruned, 28 days old is kept.
  - `setWeekday keeps past days as they were`: week mode, mon A, today Wed 2026-12-09, set mon B: overrides hold A for 2026-12-07, 11-30, 11-23, 11-16 and `scheduledOn` 2026-12-14 is B. Null weekday records `'rest'`. An existing past override is untouched. In modes other than `week` nothing is recorded.
  - `assignEvery clears the tapped date's override only when it is today or later`.
  - `moveSession swaps two planned days`, `...onto an empty day leaves Rest`, `...from a past day writes the target and rests the past date`, `...drops an override equal to the weekday`, `...refuses a target outside today..today+13`, `...refuses an empty source`. Any source or target date it writes leaves the adjustment restore list.
  - `clearRoutine`: weekdays holding it become null; past dates it was planned on become `'rest'`; overrides from today on are deleted; past overrides on it become `'rest'`; entries for it in `adjustment.replacedOverrides` become null.
  - `switchMode clears overrides from today and the adjustment, keeps past ones, week and loop`; `clearsDates` is true only if any were cleared; `confirm` is true when leaving a non-empty loop or when `clearsDates`.
  - adjust: `a second accept replaces the first one's dates`; `undo leaves a date edited by hand`; `undo and restore never touch past dates`.
- [ ] **Step 2: Run** `npx vitest run core/src/schedule.test.ts core/src/adjust.test.ts`; expect the new tests to fail.
- [ ] **Step 3: Implement.** One shared prune helper (keep dates >= today - 28) used by every patch that writes overrides, including `acceptAdjustment`. `setOverride`, `assignEvery` and `moveSession` drop hand-edited dates from `adjustment.replacedOverrides` (include `adjustment` in the patch only when it changes). `acceptAdjustment` starts from the plan with the previous adjustment's dates (today on) restored. The override map must always stay at 60 keys or fewer. Update only these existing tests to the new rules: the done half of "a pin on a past date or a done routine is ignored", "accept prunes past overrides..." (now: nothing older than 28 days, still valid), `switchMode` signature, and exact patch-key assertions the rules require.
- [ ] **Step 4: Run** the two files, then `npm run check`, then `npm --prefix app run check`. Expect all pass. Check `nextSessionLine` reads well for the rotation rest result ("Rest day. Next: ...").
- [ ] **Step 5: Commit** `core: schedule honours rest, pins and past days`.

### Task 2: Starters and plan models

**Files:** Create `core/src/starters.ts` + test, `app/src/features/plan/starter-model.ts` + test, `app/src/features/plan/week-model.ts` + test. Modify `core/src/index.ts`, `schedule-model.ts`, `plan-model.ts` and their tests.

**Consumes:** Task 1.

**Produces:**

```ts
// core/src/starters.ts
export interface Starter { id: string; name: string; exerciseIds: readonly string[] }
export const STARTERS: readonly Starter[]            // six, exactly the spec's table and order
// starter-model.ts
starterChoices(view: RowReader): Starter[]           // hides a starter whose name matches a live routine, trimmed and case-insensitive
createStarter(engine, starterId: string, unit: Unit, deps: { newId: () => string }): { status: 'saved'; id: string } | { status: 'failed'; error: unknown }
// week-model.ts
export type DayScope = 'every' | 'just'
export interface WeekDay { date: string; weekday: Weekday; label: string /* "Mon 28" */; routineId: string | null; name: string; count: number;
  state: 'done' | 'today' | 'changed' | null; isToday: boolean; past: boolean; done: boolean;
  changed: boolean /* override on today or later */; unplanned: boolean }
export interface PlanWeek { days: WeekDay[]; empty: boolean }
planWeek(view: RowReader, ctx: ScheduleCtx, which: 0 | 1): PlanWeek | null
defaultScope(day: WeekDay, action: 'add' | 'swap' | 'rest'): DayScope
assignDay(engine, date: string, value: string | 'rest', scope: DayScope, ctx): ScheduleWrite
backToPlan(engine, date: string, ctx): ScheduleWrite
moveTargets(view, from: string, ctx): { date: string; label: string; name: string; needsConfirm: boolean }[]
moveDay(engine, from: string, to: string, ctx): ScheduleWrite
pinnedDates(view, ctx): { date: string; label: string; name: string }[]   // rotation's "Set for a date"
routineUses(view, routineId: string): { days: Weekday[]; inLoop: boolean; dates: string[] }
// plan-model.ts: deleteRoutine(engine, routineId, ctx: ScheduleCtx): loop via saveLoop, then clearRoutine, then the delete
```

- [ ] **Step 1: Write failing tests:** every starter exercise id is in the catalogue and unique within its starter; `createStarter` makes the named routine last in the order with items in order at 3 sets, 8 to 12; `starterChoices` hides "push " when a routine is called "Push"; `planWeek` for both weeks, Monday and Sunday start, all states (done wins over today, today over changed, a past override is never `changed`), `empty`; a date overridden to Rest has `changed: true`, `unplanned: false`; default scopes (add on unplanned is `every`; add on a rested date, swap and rest are `just`; past unplanned is `every`); each write round-trips through `planWeek`; `moveTargets` leaves out the source and done days, and `needsConfirm` is true only from a past day onto a planned one; `moveDay` refuses a done source; `deleteRoutine` keeps pass credit (loop [A,B,C], history A, B, A, delete C: next stays consistent with A and B already credited, not B again) and clears week and dates. Review Focus 2: with the in-memory server pattern used in `server/src/*.test.ts` or `core/src/testing`'s fake server, a starter created and assigned offline syncs with nothing quarantined.
- [ ] **Step 2: Run** them; expect failures.
- [ ] **Step 3: Implement.** Reuse `createRoutine`, `addItem`, `defaultItem`, `writePlan`, `scheduledOn`, `workoutsOf`. All of a move or assignment is one `updatePlan`.
- [ ] **Step 4: Run** both checks; expect pass.
- [ ] **Step 5: Commit** `app: starter workouts and week model for plan`.

### Task 3: Fixed-week Plan tab

**Files:** Create in `app/src/features/plan/`: `WorkoutPicker.tsx`, `DaySheet.tsx`, `WeekCard.tsx`, `ModeCard.tsx`, `RoutinesCard.tsx`. Modify `PlanScreen.tsx`, `RoutineScreen.tsx` (delete confirmation only).

**Consumes:** Task 2, `useWriteFeedback`, `useStartSession`, `useAfterDismiss`, `Chip`, `Sheet`, `ListRow`.

**Produces:** `WorkoutPicker` content usable inside a `Sheet`:

```ts
{ scope?: { value: DayScope; every: string; just: string | null; onChange(v: DayScope): void }; allowRest: boolean; exclude?: readonly string[];
  error: string | null; onPick(value: string | 'rest'): void }   // starters and "Build my own" create first, then call onPick with the new id
```
Build my own is a name step inside the same sheet; after a successful assignment it pushes `RoutineScreen` through `useAfterDismiss`.

- [ ] **Step 1:** Put any logic beyond wiring (sheet step transitions, announcement sentences, delete confirmation text) in a pure `plan-sheet-model.ts` with failing tests first: steps `day | pick | name | move`, reset on close; "Push, every Wednesday", "Rest, just Wed 30 Dec"; delete text names days, loop and dates; a second submit while one is in progress is ignored (Review Focus 1).
- [ ] **Step 2:** Run; expect failures. **Step 3:** Implement the screen per the spec's "No schedule", "Fixed week", "Workout picker", "Move" and "Your routines" sections. Order: refused edits, schedule, Your routines, Running, Library. A write error stays inside the open sheet. Success plays the `saved` haptic and announces. The deleted-routine and stale-date cases (Review Focus 3, 4) show a sentence and Close. Until Task 4, rotation mode keeps a row opening the existing `ScheduleScreen`.
- [ ] **Step 4:** Both checks pass. **Step 5: Commit** `app: plan tab opens on your week`.

### Task 4: Rotation view, and ScheduleScreen removed

**Files:** Create `app/src/features/plan/RotationCard.tsx`. Modify `PlanScreen.tsx`, `schedule-model.ts` + test. Delete `ScheduleScreen.tsx`.

**Consumes:** Task 3's picker and day-sheet pieces, `pinnedDates`, `setDay`, `addToLoop`, `removeFromLoop`, `moveInLoop`, `restartLoop`.

- [ ] **Step 1: Failing tests** for new model behaviour: `restToday` toggles today's `'rest'` override; adding a starter to an empty loop leaves it next; the mode-switch confirmation text mentions one-off dates only when `clearsDates`, and says the weekly routine and loop are kept.
- [ ] **Step 2:** Run; expect failures. **Step 3:** Implement the spec's "Rotation" section, including "Set a date" (choose one of 14 dates, then the picker with Rest and no scope). An empty loop has "Add workout" with starters, never a dead end. Reorder is a mode with Up/Down and the existing move announcements. Remove code `ScheduleScreen` alone used.
- [ ] **Step 4:** Both checks pass; `grep -rn ScheduleScreen app/src` finds nothing. **Step 5: Commit** `app: rotation lives on the plan tab`.

### Task 5: Faster routine editing, Today fixes, docs

**Files:** Modify `app/src/features/exercises/ExerciseSearch.tsx`, `plan/ExercisePickerSheet.tsx`, `plan/RoutineScreen.tsx`, `plan/ItemScreen.tsx`, `ui/Screen.tsx`, `today/TodayScreen.tsx`, `today/AdjustScreen.tsx`, `plan/plan-model.ts` + tests, `docs/CHANGELOG.md`, `docs/ARCHITECTURE.md`.

**Produces:** `addExerciseItems(engine, routineId, exerciseIds: readonly string[], unit, deps)`; optional `multi` mode on the picker (ticks, search text and filters kept, button "Add 3" always visible); `Screen` props `onBack?: () => void` (replaces the header Back action) and `footer?: ReactNode` (pinned under the scroll).

- [ ] **Step 1: Failing tests:** `addExerciseItems` appends in tick order after existing items and does nothing for an empty list.
- [ ] **Step 2:** Run; expect failure. **Step 3:** Implement. Other picker users keep single choice. `ItemScreen`: Save in `footer`; Back with unsaved edits confirms "Discard changes?". Routine Reorder is a mode. Today's `nothing` card gets "Set your week" (opens Plan). Adjust ahead without a loop reads: "Adjust ahead lays out a rotation. With a fixed week, open the day in Plan and choose Move."
- [ ] **Step 4:** Both checks pass. **Step 5:** Changelog entry (what, why, known limit: two devices editing the schedule before syncing can still overwrite each other) and architecture paragraph; commit `app: add several exercises at once and guard unsaved edits`.

### Task 6: Whole-branch verification (orchestrator)

- [ ] Whole-branch review by a fresh reviewer; fix all real findings; review again until clean.
- [ ] Simulator, empty account on a local server: three-tap setup, swap, move, rest, rotation rest, Set a date, delete, multi-add, discard guard, VoiceOver tree, largest text size. Fix what looks or feels wrong.
- [ ] Delete this plan file, open one pull request, wait for green CI, merge.
