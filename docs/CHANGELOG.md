# Changelog

Newest first. Facts only; see git history for detail.

## 2026-12-29: A proposed superset names its exercises

- Why: a coach's superset change read only "Superset: yes", so the owner could not see which exercises it would put together.
- The card now reads "Superset: with Barbell Curl", and what it was before when there was one. It looks at the routine as the whole proposal would leave it, so the changes can come in any order.
- Only neighbours alternate, so an exercise whose partners are not next to it reads "no exercise to alternate with". So does a warm-up, which never takes turns.
- An answered card names the exercises it asked to group, going by the routine as it is now. It reads "yes" when it finds none, and so does a superset that the same proposal changes again.
- Known limit: a change that only moves or removes an exercise does not say that it splits a superset.
- App only: no contract or server change.

## 2026-12-29: A coach's proposal reads in plain words

- Why: the approval cards listed changes by their stored names, such as `restSeconds` and `ratePctPerWeek`, with raw values and ids.
- Every field now has the name its own screen uses, and its value a unit: "Rest between sets: 90 s (was 120 s)". Ids read as what they point at. An empty rest reads "your default", not "none". The words are in `app/src/features/coach/change-words.ts`; its test walks core's schemas and fails on a field or choice without words.
- What someone typed is shown as typed. Two values whose words would be the same are shown raw, so a difference is never hidden. A superset reads only "yes", without saying which exercises share it.
- An empty or zero value says what it does: Triple without a deload rule reads "the app's default", because it still deloads.
- An answered change now says which day it was for, a new name, and the nutrition targets it clears. A stored change this build cannot read no longer risks breaking the screen over its date.
- Known limit: an answered measurement shows the unit it was proposed in, which can differ from the unit that day is stored in.
- App only: no contract or server change.

## 2026-12-29: Bugs found by trying the app in the simulator

- Why: after a swap, the weight keypad moved up almost a row at the first digit, so typing 20 logged 2 kg.
- The keypad now sits right under the number it fills in, and the plate line and the "Last on" hint keep their room below it while a weight is typed. In Focus it opens at the top of the screen, and the Undo bar steps aside so no key is covered. Touches are ignored for half a second after it closes, so a double tap on Done typing cannot hit Done, Skip or Undo.
- Focus shows the unit above the weight ("Weight, kg total") instead of beside it, where it wrapped. The set buttons and the Why? links moved below Done, so weight, reps and Done fit on an iPhone 17. A finished rest takes one row.
- Today no longer counts a coach's proposals, or the owner's own approvals, as changes the coach made.
- An answered proposal still says which set, exercise or goal it was about. It does not show the old values; Undo puts them back. A change to the exercise itself is not named, since the row now has the new one.
- Smaller: the plan question after a swap has a "Not now" button, a folded exercise says when an edit is not saved, the server history label in Diagnostics is no longer squeezed out, and one set reads "1 set".

## 2026-12-29: Approving a coach's proposal is safer

- Why: the approval screen cut long values and hid fields past the eighth, a proposal could overwrite newer edits, and an approval could not be undone.
- The app now tries a waiting proposal out on the data as it is (`core/src/proposal-state.ts`) and shows the result: deletions first, then every value with the old one beside it, side effects too (a new main goal takes that from the old one). If it would be refused, the card says why instead of offering Approve.
- A proposal keeps a fingerprint of the values it would replace. Approving is refused when one of them has changed since, or after 14 days; a day more for an approval made offline. Other edits to the same row do not matter. Declining always works. A proposal from before this has no fingerprint, so only its age counts.
- Approving stores before-values on the server, as an agent's write does, so the owner can undo it as one change under Proposed changes or Agent changes. An undone proposal reads as declined. The undo is refused when a row was edited since, and now works when the rows need each other (a workout with drop sets).
- The coach preset is now `training:read` + `proposals:write`. Tokens made earlier keep their scopes.
- Contract: a proposal row has a new field `fingerprint`; `GET /v1/agent-mutations` also lists approved proposals, with `tokenId` null; `list_proposals` has `blocked`. No migration.
- Proposing never asks the limits that depend on the owner's weight, height or age, tries every change even after a refused one, and always stores a fingerprint of one length: the time it takes does not say whether those limits would refuse it. The push limit counts tables a token may not read at a flat cost, and the fingerprint leaves out heart-rate data. Exact timing may still hint at how many rows such a table has, or that a goal or supplement exists.
- Known limits: an approval that touched a row whose station or set was deleted earlier cannot be undone. An exercise proposed for a position that was filled since lands beside the other one. Undoing an approval that made a workout leaves a schedule day pointing at it, which reads as no workout. An approval made before this server version cannot be undone. The phone and the server must run the same version of the check, or a proposal can read as changed when it is not.
- Not tested on a phone.

## 2026-12-29: A careful running plan grows from very short runs

- Why: runs are rounded down to 0.1 km, so the 5% step of a careful plan (after an injury or a restart) was nothing for a long run under 2 km. An event plan then never built, yet showed as planned, even for a race far too close.
- The long run now grows by at least 0.1 km, which the 110% rule allows from 1 km up. A base plan no longer takes rounding for a week that was held back, so its 5% a week adds up. Careful base plans from longer runs grow a little faster for the same reason (at most 2% to 8% by week 11 from 5 km up).
- The note that the 110% rule holds your runs shorter no longer shows for rounding alone.
- Plans saved before this keep their weeks until they are rebuilt.

## 2026-12-29: Logging a workout cannot record the wrong thing

- Why: five ways the session screen could save numbers for the wrong set, or lose a correction.
- In Focus, swapping an exercise (or moving it to another machine) starts the editor again. Before, the old exercise's weight stayed in it and Done logged it on the new one.
- Done in Focus ignores a second tap within the guard time, as List does.
- Values typed over a logged set survive leaving the app. The row says "Edit not saved" until they are saved or the editor is closed.
- Finishing an hour or more after the last set offers that set's time as the end, next to ending now.
- Swap changes only the block it was opened from, not another block of the same exercise, and the swapped block keeps its own rest, target RIR and note.

## 2026-12-29: Calorie targets have limits

- Why: a 45 kg woman spending about 1,130 kcal a day was told to eat 640.
- No weight-loss target is given under 18 (or in the year someone turns 18, because only the birth year is known), at a current or goal BMI under 18.5, or when the owner turned such targets off. Birth year, height and a recent weigh-in are needed first. The rules are in `core/src/loss-limits.ts`.
- The deficit is at most 500 kcal and at most 20% of spending. A loss target stops at 1,200 kcal (women) or 1,500 (men, and when the sex is not given). Those floors are convention, not proven thresholds. If less than 100 kcal of deficit is left, there is no target.
- No target under 800 kcal is stated or saved.
- Contract: `createGoal`, `updateGoal`, `updateSettings` and `setNutritionTarget` refuse these with `invalid_input`, so the API and agents meet the same limits. `get_targets` has `refused`, and `carbsFloorG` is lower when 3 g/kg would not fit in the calories. Settings have a new field `noLossTargets`; the reason is never asked for.
- The same limits hold for goal weights. A proposal is held to them when it is approved, not when it is written: which ones were refused would tell a token without `body:read` the owner's weight. A calorie target under 800 cannot be proposed at all. A stored target under 800 reads as unset. A loss goal the person must not have shows as paused, and the coach and the summaries leave it out.
- Only the owner can turn weight-loss targets back on, in the app: a token gets 403 with scope `loss_limits:lift`, and a proposal cannot carry it. Without `body:read` a token reads the switch as off.
- Calories copied into Nutrition before a refusal stay, and Goals says so: they look the same as typed ones, so they are not cleared.
- Known limits: the API names the reason only as `invalid_input`; an agent with `body:write` can still change birth year and height; a goal is checked against the latest day anywhere, so it can be stored a few hours early, though its targets wait for the local day.
- Two comments in `energy.ts` claimed more than their sources: 500 kcal is a modelled point for muscle gain, not a safety limit, and the IOC does not set 3 g/kg of carbohydrate as an indicator.
- Put the new app on every phone before updating the server: an app from before tolerant reads cannot read settings with the new field. Then update the server before anyone uses the switch: an older server refuses it. Not tested on a phone.

## 2026-12-29: The next load follows the right history

- Why: a heavy day and a light day of one lift read each other's loads, 135 plus 10 became 150, a session cut short counted as a failed one, months off changed nothing, and anyone who finished close to failure never got more weight.
- An exercise in a routine now progresses from its own sets in that routine. When the routine has the exercise twice, all blocks of a session are matched to the items at once, by last load, rep range and number of sets, so a skipped, reordered or edited block does not lend its load to another. Before it has been trained there, only sets in the same rep band count (1 to 5, 6 to 12, 13 and up); with none, no load is suggested.
- A step is added to the weight that was lifted: 135 plus 10 is 145. It is no longer rounded to a multiple of the step.
- A session with fewer sets than planned, all of them good, holds the load and leaves the miss count alone. A done set below the range is still a miss.
- Time off (rule `time-off`): more than 14 days repeats the load, 28 restarts at 90%, 56 at 85%, 84 at 75%, 182 at 60%, and over a year starts fresh. The session says so, in both layouts. A deload and a restart round down to a loadable weight, and a barbell never goes under the bar. Misses before such a break no longer count. Work at the same reps in another routine or on another machine counts as training. Items without a rule, and pyramids, keep their loads. The percentages are a judgement, not a tested result.
- Owner decision C3 is reversed: reps in reserve no longer hold the load, they only change the note beside it.
- Estimated 1RM reads sets of up to 10 reps to failure (was 12) with at most 3 in reserve, so some old estimates disappear.
- Known limits: a set does not say which item it was for, so two items with overlapping ranges at almost the same load can still be mixed up (in 8,000 simulated plans, 58 came out too heavy). A bodyweight lift done twice in one superset reads as one block. An item edited from fives to eights in place keeps its old load. Changing the station and back during a session brings back the full load after time off.
- Not tested on a phone.

## 2026-12-29: An older app survives a newer server

- Why: rows are read with strict schemas, so one field added on the server broke every screen and edit that used the row on a phone not yet updated, and one new table stopped its syncing.
- The transport now leaves out fields and tables this build does not know (`tolerant-page.ts`). Edits send only the top-level fields they change, so the server keeps the rest. After an app update the phone reloads everything once, if the old build had left something out.
- A field added inside a nested object is not safe: an older app sends the whole object back and erases it. The same goes for any field of a weigh-in or a nutrition day, which are written whole. New data goes in new top-level fields; `synced-shape.test.ts` fails when that is broken.
- A new value in a field an older build already knows (say, another kind of set) is not covered: raise `APP_BUILDS.minimum` for that.
- Contract: a pull also carries `app` with the `minimum` and `recommended` build. Both are 0 now. An older app shows "Update the app"; logging and export keep working. It says so even when it cannot read the page itself.
- After an app update that needs the reload, new server changes arrive only once the whole reload succeeds in one sync.
- The server must not add a field until every phone has this build. Not tested on a phone.

## 2026-12-29: A server restart can no longer blank the phone

- Why: every server start has a new history ID, and the phone emptied its copy before loading the new one. If the server went away in between, the workout on screen was gone and logging a set failed.
- The sync engine now collects the whole new history first and swaps it in at once. Until then the old copy stays usable, and receipts from the new history wait with it.
- A sync that could not push, because the account is full, no longer marks queued writes as failed: the server may already have them.
- The simulator also restarts the server at random moments. Not tested on a phone.
- Keep the server's self-update off until every phone has this build.

## 2026-12-28: The server can update itself after a merge

- Why: a merge that changed the server still needed a deploy by hand, and the app release waited for it.
- The host fetches `main` every 5 minutes and, once the required checks passed on that commit, deploys it with the existing backup, health check and rollback (`self-update.sh`). GitHub never reaches in. Off until `updates.sh on`.
- Schema and Node changes stay manual. A rolled back release is not tried again, and a rollback by hand pauses the updates.
- The release workflow waits up to 25 minutes for the server, on Linux, instead of failing at once.
- Every deploy takes a lock on the host, and installs packages without running their install scripts.
- The first release from GitHub worked: built, signed with an Admin key and uploaded in 16 minutes.
- Tested on a stand-in host only. Not yet turned on.

## 2026-12-28: GitHub ships the app only when the server is ready

- Why: `release.yml` could upload an app that the live server refuses, and nothing stopped GitHub and `ship.sh` from uploading the same commit.
- `deploy-server.sh` records the commit it made live on GitHub (`server-state.sh`). The workflow builds only when that commit can take the app, decided on Linux before a macOS runner starts. GitHub never contacts the server, and the API is unchanged.
- `ship.sh` and GitHub claim a commit before they build it (`upload-claim.sh`, the tag `testflight/<commit>`), so it is uploaded once. An older commit is refused after a newer one.
- A merge that changes only tests, Markdown or `build-testflight.sh` no longer builds.
- The secrets belong in the environment `testflight`, limited to `main`. The job with the key has a read-only token and restores no cache. Docs now name Admin as the lowest key role that should work; App Manager was the earlier guess.
- Decided: a GitHub record and not a commit in `/health`, because the server may be private and GitHub could then never read it.
- Tested with stand-ins, and the tag on the real GitHub. No key exists yet, so no build or upload has run there.

## 2026-12-28: One command ships the server and the app

- Why: a release meant running two scripts by hand in the right order, and an older server refuses the new app's edits.
- `scripts/deploy/ship.sh` deploys the server only when something it runs changed since the live commit, or when it cannot tell. It then checks that the server is healthy and, after a deploy, on that commit, and only then builds and uploads the app. `--dry-run` says what it would do.
- It ships only `origin/main`, and makes the build's own checks (settings, clean tree, Xcode sign-in) before the deploy.
- Both scripts still work alone. `build-testflight.sh --check` stops after its checks, and `deploy-server.sh --paths` prints what a release holds.
- Tested with stand-ins only. Not yet run against the real host or TestFlight.

## 2026-12-28: Schedule edits send only what changed

- Why: every schedule edit carried the whole week or every set date, so the last one to reach the server undid the others. It happened with two devices, and on one phone when an agent's proposal was approved after another day was changed.
- The new `editPlan` mutation (scope `routines:write`) names only the weekdays, dates, day marks and aims it changes, and null clears one. The server merges it into the plan it holds, so edits to different days both stay, whatever order they arrive in.
- A date set by hand leaves Adjust ahead's undo list on the server; a client no longer has to do it. A merge past 60 dates or 400 day marks drops the earliest, so another device never gets an edit refused.
- Agents get `editPlan` as a tool. A new proposal that sends plan days, day marks, aims or the adjustment through `updatePlan` is refused, and the tool says to use `editPlan`. Proposals already waiting can still be approved, and can still overwrite.
- Still last one wins: the same day changed twice, the mode, the order of the rotation, and Adjust ahead accepted or undone. If two devices both accept Adjust ahead before syncing, all their dates stay and Undo removes only the later one's. Deleting a workout that Adjust ahead laid over a Rest or another workout can bring back this device's undo list over a newer one. One workout moved to two different days on two devices shows on both.
- The app sends every schedule change this way, and one that changes nothing sends nothing. A proposed schedule change reads in words, such as "Fri: Pull", not ids.
- `updatePlan` is unchanged, for older apps and edits already queued; until every device has the new app, an older one can still overwrite. Update the server before the app: an older server refuses `editPlan`. No migration.

## 2026-12-27: The Plan tab opens on your week

- Why: planning a week meant making routines first and then finding the schedule on another screen, and a change to the schedule could rewrite days that had passed.
- Plan shows this week or next as seven dated days. An empty day offers your routines, six starter workouts and **Build my own**; a planned one can be started, swapped, moved, rested or edited. A new workout is made and planned in one step, so a refused day leaves nothing behind.
- The rotation, resting today and set dates sit on the same tab, and the separate schedule screen is gone. "Next" there is the session Today names. The app now says rotation, not loop.
- Past days stay as they were for 28 days when a weekday changes. So does today once its workout is started: the new choice starts next week, and Today says done when it is finished. Changing how you train keeps today too, but only when its workout was set for that date and is started. Moving a missed workout turns its past day into Rest.
- Deleting a routine takes it out of the rotation, the weekdays and the dates. The past days it was planned on become Rest; its finished workouts stay in your history.
- A rotation's rest day names the next session, a workout set for today comes first until it is done, and an evening workout stamped in UTC counts on its local day. Changing how you train clears dates set from today on, except today's once its workout is started.
- After Adjust ahead, a workout trained before its date is not offered again on that date, and "Set for a date", planned runs and the coach no longer count it. A date set by hand still counts. Planned runs keep clear of legs on the day you really trained them. Setting today to a workout already done today says so instead of saving.
- Reminders name the workout Today names. A rotation day with nothing due, because the workouts left are set for later dates or the rotation is empty, gets no reminder. Today's summary and reminders also count a UTC-stamped workout on its local day.
- Starting or resuming a workout always shows it. Before, Train could still show the last workout's summary.
- **Add exercises** ticks several, across searches and filters, and adds them together or not at all. Exercises already in the routine say so. Reordering a routine is a mode, as it is for the list of routines.
- The exercise editor keeps **Save** on screen, above the keyboard. There, and when you make or edit an exercise of your own, Back or a second tap on the tab asks before dropping unsaved changes; so does resuming or starting a workout when Train holds them. Switching tabs keeps them.
- Today leads to Plan when nothing is scheduled, and a week without planned days no longer reads "0 of 0". Adjust ahead says what to do with a fixed week.
- Fixed: VoiceOver could not read a sheet opened after another had closed, and the keyboard covered the Squawk and session note sheets.
- Known limit: two devices that both change the schedule before syncing can still overwrite each other's change.
- Checked in the iPhone simulator, also at the largest text size. Not checked with VoiceOver on a real iPhone.

## 2026-12-26: Review before the server is public, and WHOOP for more than one account

- Why: two fresh reviews before the server is public and new accounts connect their own WHOOP. They found no way for one account to reach another's data, and these defects.
- A push now stops with the existing 413 when it has held the server for 250 ms. Approving 100 proposals that each rewrote one very large exercise 20 times held up everybody for 8.6 seconds.
- Restoring a backup: the steps left out moving the old write-ahead log aside, which could make the restored file unreadable. The server now also closes its database when it is stopped, so there is no log to leave behind.
- `invite.ts --expire-codes` also signs everybody out and revokes every agent token in a restored file. A restore used to bring back ended sessions and revoked tokens. It prints `sessions` and `tokens` beside `removed`.
- The deploy script says to restore the backup when going back fails too.
- One account can no longer use up the requests WHOOP allows the whole server, and the server leaves WHOOP alone for a while after it says "too many".
- Finishing a WHOOP connect works when the app opened on Train with a workout under way. Before, nothing listened for the link until Today had been shown.
- Disconnecting waits for a refresh under way, tries again after a 401, drops a connect that was still finishing and keeps one made meanwhile. The app says to remove mvpGym in the WHOOP app if it is still listed there.
- Signing out or disabling an account stops WHOOP work already under way, and disabling forgets the account's WHOOP access.

## 2026-12-24: Full storage, busy accounts and clear refusals

- Why: before the server is public, a full account must be able to recover, and one busy account must not hold up the others. Plan: `docs/plans/2026-12-24-public-signup-prd.md`.
- Full storage: the phone now knows this refusal from an outage. It keeps its queue, still receives changes, stops resending by itself and says so in the sync badge and Diagnostics. **Sync now** tries again.
- The operator can see and change one account's limit with `gym-admin.ts storage` and `storage-limit`, without a restart. Schema v12 adds the column for it, so going back to an older release needs the backup taken before the deploy.
- Undoing an agent's change now counts toward storage, as do settings and the plan. An account no longer pays for changes other accounts made.
- Friend cards are built in a worker thread when a friend opens them, not on the main thread after every write. On an account with 2,100 workouts that took 0.2 seconds a write.
- One push can change at most 5,000 rows; past that it gets the existing 413 `payload_too_large`, which the phone answers by sending the batch in halves. Deleting one workout of 60,000 sets used to hold up everybody for a second. The list of agent changes shortens long text, so one large change cannot push the others off it.
- After slow work an account rests for as long as that work took, so its waiting requests cannot run back to back while everybody else waits.
- A card is built for at most 5 seconds. Checking 10,000 sets logged by an agent took 4.6 seconds, now 0.5.
- A push reads each table it has to check once, not once per change: deleting 100 exercises beside 30,000 routine items took 3.5 seconds, now 0.1.
- Measured with `scripts/bench-busy-account.ts` on revision `030009a` (Node 24.22.1, Apple M1 Pro, 16 GB, 1 GB server heap): one account at 99 MB kept 12 expensive requests going while another did a push and a pull every second, three times five minutes.

  | Trial | Median | p95   | p99   | Slowest | Failed or throttled |
  | ----- | ------ | ----- | ----- | ------- | ------------------- |
  | 1     | 4 ms   | 61 ms | 89 ms | 128 ms  | 0 of 300            |
  | 2     | 4 ms   | 40 ms | 79 ms | 93 ms   | 0 of 300            |
  | 3     | 4 ms   | 52 ms | 80 ms | 85 ms   | 0 of 300            |

  Idle, the slowest was 29 ms. The goal was 250 ms for 95%, 500 ms for 99% and never over a second. Not measured on the host itself.
- Release drill on throwaway databases, from packaged releases: upgrade from `899e412`, block and unblock an account, recover a full one, close sign-up, back up, restore, and go back to `899e412` with the backup from before. `899e412` refuses the upgraded database.
- Run in the iPhone simulator on this code, against a local server: a fresh install, a mismatched password refused, sign-up in kilograms, the first sync, a logged weight, a third account refused, and a full account that kept its queue across a relaunch and sent it once after the limit was raised. iOS's strong-password suggestion did not run properly there, so check it on a real iPhone.
- Known limit: someone whose own friend card takes over 5 seconds to build gets an error on the Friends screen. That needs an extremely large account.
- The app and the agent server say "busy", "too many tries" or "storage is full" where they said the server could not be reached. The API document lists 429 on every operation and 507 on every write that is counted, and a test compares it with the real answers.
- Visitors who connect without the proxy are now counted the same way as those behind it.

## 2026-12-24: Create an account in the app

- Why: a new person should only need the TestFlight link, without Tailscale or a setup code. That needs a server on the public internet and a sign-up form.
- App: the sign-in screen has "Create account": name, username, new password twice, pounds or kilograms. "Login" now reads "Username" on every form, and an unreachable server no longer mentions Tailscale.
- Server: `POST /v1/auth/signup`, closed unless `SIGNUP_MAX_ACCOUNTS` is set, and closed again at that many accounts. New audit event `account.signup`. No migration.
- Sign-in limits now count each visitor separately behind Tailscale. Before, all of them looked like the same one, so a stranger's wrong guesses could lock the owner's login. One visitor also gets at most 20 attempts a minute across all logins.
- A security review before going public reproduced two ways to overload the host, both fixed: one visitor holding thousands of connections open, and one account storing gigabytes, which then crashed the server when a friend card read them. There are now limits on open requests, slow connections, and each account's stored bytes (100 MB, 507 `storage_full`), server time and new agent tokens.
- Also from the review: a malformed address is 400 instead of a logged 500; failed sign-ins can no longer push an account's other security events out; sign-up on a phone that already holds a training log sends nothing; `gym-admin.ts` ships with each release.
- `docs/OPERATIONS.md` has the steps for Funnel, sign-up and the TestFlight link. They replace sharing the host over Tailscale.
- Considered and not done: a key built into the TestFlight app that sign-up would require (owner's decision). Whoever reaches the server first while sign-up is open can take the free place.

## 2026-12-22: 899e412 deployed; TestFlight checks the Apple sign-in first

- The private host runs `899e412` (schema 11, no migration). Its data matched the copy pinned before the deploy. Details and rollback: `docs/plans/2026-12-22-deploy-899e412.md`.
- TestFlight build `202612230230` is uploaded. The one before it, `202612230221`, was archived but not uploaded because Xcode's Apple sign-in had expired, which showed only after the archive.
- `build-testflight.sh` now checks that sign-in before it builds anything and prints the steps to fix it. The check starts an upload of an empty stand-in archive that cannot be signed, and stops it once App Store Connect answers. Tried against Xcode 27.3: refused in 2 seconds with no usable account, accepted in 3 when signed in. Only a refused sign-in stops the build. API key uploads (CI) and `--no-upload` skip it.
- Fixed: Ctrl-C during a build left the server address in the tracked `app/app.json`. The file is now put back.
- `docs/OPERATIONS.md` has the steps to invite someone to the app.

## 2026-12-22: Codex runs the shared Stop checks directly

- Why: in a live Codex session the local wrapper around the Stop checks said "Stop retry skipped" when the checks had run again and still failed, so the real warning never showed.
- `.codex/config.toml` now runs `stop-checks.sh` itself, so Codex shows the same warnings as Claude. The hook needs approval in Codex once.
- `.gitignore` now covers personal agent files itself, instead of relying on a global ignore file.

## 2026-12-22: Two people on one server, checked route by route

- Why: before a second person joins, one test should show that an account cannot reach another's data through any route.
- `server/src/isolation.test.ts` seeds one account with a row of every kind, then has a second account try every route in the OpenAPI document and all 43 mutations with the first account's ids. None of the first account's data comes back, and every stored row of it is unchanged. A documented route or a mutation added later without an attempt there fails the test.
- Checked by breaking it: removing the owner condition from eleven queries, one at a time, failed the test each time.
- By design, a friend sees a display name and the precomputed card (main lifts, recent PRs, workout totals, weekly streak), only after one gives the other a code. Backups hold every account, so whoever runs the server can read them.
- No server behaviour changed. `docs/plans/2026-12-22-deploy-899e412.md` has the steps for the next deploy and its rollback; the deploy has not been run.

## 2026-12-22: Stop hook warnings

- Why: a live test showed two silent gaps. After blocking once, the Stop hook skipped its checks on the next stop, and a missing tool or environment skipped them with no visible message.
- The next stop now runs the checks again. It never blocks twice in a row, so it cannot loop, but the user sees a warning if a check still fails or was skipped.
- The Stop command merges the warning with Impeccable's output, because a hook may print only one JSON object.

## 2026-12-22: Codex follows the Claude rules

- Why: Codex could read `.deploy.env` and had none of this repository's own deny rules.
- Codex now follows the same rules as Claude: `.codex/config.toml` runs `.claude/hooks/codex-guard.py`, which applies the deny list in `.claude/settings.json`. Its sandbox also denies `.deploy.env` and `.work/ops`.
- Replaced em dashes in prose, comments and headings. The dash shown for a missing value stays.

## 2026-12-20: Tighter `git add` for agents; shellcheck for the hooks

- `.claude/settings.json` allowed every `git add` and denied `-f` by text, so `git add -Af .env`, `-vf` and the abbreviation `--fo` staged an ignored file without a prompt. Agents now get `git add -A`, `-u`, `.` and `-- <paths>` without a prompt; other forms prompt. `--f*` abbreviations are denied.
- `.gitignore` ignores `.env*` (was `.env`), so `.env.local` and similar are never staged.
- CI runs `shellcheck` on `.claude/hooks/*.sh`.

## 2026-12-19: Stop checks say when they fall back to HEAD

- Without a merge base with `origin/main`, `.claude/hooks/stop-checks.sh` still checks only uncommitted changes, but now prints `stop checks: no origin/main merge base, checking uncommitted changes only` to stderr so the gap is visible. `scripts/stop-checks.test.ts` asserts the line.

## 2026-12-19: Stop checks cover committed changes

- `.claude/hooks/stop-checks.sh` diffs from the merge base with `origin/main` (falling back to `HEAD`) instead of `HEAD`, so a change committed before Stop is still typechecked and tested. A commit before Stop had let a turn end with 5 failing tests.
- `scripts/stop-checks.test.ts` runs the hook on a throwaway repo with stub tools: a committed failing change exits 2.

## 2026-12-19: Rest timer defaults to 120 seconds

- The `rest-defaults` register rule now sets `restSeconds: 120` (was 90). It applies when neither the item nor synced training defaults set a rest; the app's training-defaults placeholder follows. The session-length estimate (`isolationRestSeconds: 90`) is unchanged.

## 2026-12-19: Claude Code hooks and shared permissions

- `.claude/settings.json` is committed: hooks, and allow and deny rules for every agent session in this repo.
- `.claude/hooks/format.sh` (after Edit, Write, MultiEdit): Biome formats the edited `.ts`, `.tsx`, `.js` or `.json` file. Never blocks.
- `.claude/hooks/stop-checks.sh` (Stop): typechecks the parts the uncommitted changes touch and runs `vitest related` on the changed files with four workers; a failure exits 2 with the last 40 lines. Skips on `stop_hook_active` or a missing tool. Measured: 0.8s for a server edit, 4.5s for an app edit, 27.5s for a `core` edit (worst case), 5.7s to catch a broken test.
- Impeccable's detector is wired at project level (SessionStart, after Edit and Write, and Stop after the checks pass). It added under 0.1s in the tests above.
- Denied to agents: reading `.env*`, `.deploy.env`, `*.db`, `*.p8` and `.work/ops/`; `git add -f`; force pushes; deploying, SSH, launchd, Tailscale, `gh workflow run`, `gh secret`, and agent token calls.

## 2026-12-18: Ready to go public

- Licensed MIT (`LICENSE`). The README no longer calls the source private and proprietary.
- The README now opens with what mvpGym is, why it exists, the features, the architecture in three lines and a quick start on a throwaway database with a synthetic account and CSV. It explains why the bundle ID still says `opengym`.
- Operations (private testing over Tailscale Serve, accounts and invites, the HTTP API, passkeys, the restore drill) moved word for word from the README to `docs/OPERATIONS.md`, which `.gitignore` now allows along with `docs/screenshots/`.
- `.gitignore` covers `.work/`, `.superpowers/` and Impeccable's runtime state, matching what `guard.sh` blocks, so a fresh clone no longer depends on a global ignore file.
- A full-history audit before going public (gitleaks on every branch, the personal denylist on every branch, every blob and commit message, every PR body and comment) found nothing to remove, so history is unchanged.

## 2026-12-18: The code says mvpGym

- npm packages are `mvpgym` and `@mvpgym/core`, `@mvpgym/server`, `@mvpgym/mcp` (were `gym-next`, `@gym-next/*`). Lockfiles changed names only.
- Environment variables: `MVPGYM_VAULT_KEY` for the WHOOP vault key, `MVPGYM_URL` and `MVPGYM_TOKEN` for the MCP server. The old `GYM_NEXT_*` names are still read, so the host's `secrets.env` and existing MCP client configs keep working; the new name wins when both are set, and the MCP server warns on stderr when it reads an old one. Both vault key names are removed from the server's environment once read.
- The passkey login context is `mvpgym/passkey-login/v1`. Its signing key is random per server process, so no stored challenge or credential depends on it.
- Kept: the bundle ID `io.github.michaelportale.opengym` (TestFlight listing, keychain and phone data) and the `gnt_` token prefix (issued tokens).
- Not yet changed: the host's folder, launchd labels, logs, backup file names and `GYM_NEXT_NODE`. A separate change migrates them.

## 2026-12-10: A second person joins with a one-time setup code

- The operator can add a person without choosing their password. `server/src/invite.ts <login> <display-name> [kg|lb]` (on the host: `scripts/deploy/invite.sh`) creates an account with no password and prints a setup code: 10 characters, good for 7 days and one use, stored only as a hash. Running it again for a login that is not set up yet replaces the code. A login that has a password is refused (409): an invite never resets a password.
- New public route `POST /v1/auth/setup` (`setUpAccount` in OpenAPI): login, code, new password, device. It stores the password, spends the code and signs in. A password under 15 characters or over 1,024 UTF-8 bytes is 400 and spends neither the code nor an attempt; the OpenAPI schema for setup states both limits. Every other refusal is the same 401 as a failed login, so the route does not reveal which logins exist. It shares login's attempt limit (429), and a refusal costs the password work a failed login costs, so setup cannot be used to fill that limit cheaply.
- Schema v11 adds the `setup_codes` table. Nothing else changes and nothing enters the sync feed. Rolling the server back after this migration needs the pre-deploy backup restored.
- App: the sign-in screen has "I have a setup code": login, setup code, new password twice, then "Create password". The form names a code that is not 10 characters or a login that is too long before sending. A refused code also says to sign in if the password was already created (a first try whose answer was lost). A server from before this change answers the form as unreachable. Settings → Security names the new events ("Account invited", "Password set").
- Audit: `account.invited`, `account.setup`, and `login.failed` with reason `setup`. No code, password or login name is recorded.
- `invite.ts` refuses a missing database file and a database on another schema version, so it never creates or migrates one. It opens the file once and checks the version on that handle, inside the transaction that writes. The path is resolved as the filesystem resolves it for the server (a symlink before a `..`), so the operator command and the server open the same file.
- Restores: a snapshot brings setup codes back as they were, so a replaced code would work again. `invite.ts --expire-codes` deletes every unused code (deleted, not expired, so a clock change cannot revive one). Run it on every restored database before starting the server; it never migrates the file and prints `{"removed":0}` for a snapshot from before v11, and refuses a file that is not this app's database (`database_not_recognized`), so a mistyped path cannot pass for a finished step. Then invite again everyone without a password. An account first invited after the snapshot comes back with a new ID, and a phone holding the old account's unsynced data cannot be attached to it.
- `scripts/deploy/invite.sh` runs `invite.ts` on the host the way launchd runs the server: through the release's `run-server.sh` (so `secrets.env` is loaded and can move the database), with the agent's `DATABASE_PATH` and `WorkingDirectory`. The wrapper is asked once which database the server ends up with, and `invite.ts` then runs on exactly that path, so a `secrets.env` that derives the path is not applied twice. It refuses a path it cannot establish, including a `DATABASE_PATH` that is set but empty, and prints the database it used. `scripts/deploy/invite.test.ts` runs a copy against a stand-in host and needs zsh.
- App, sign-in and setup: a new session's token is stored only for the account that owns this phone's data, or for a phone nobody owns yet, and is dropped if binding fails ("could not save the sign-in"). Before, a failed read of the local database during sign-in left the token stored, and the next launch would have synced the phone's queued changes under it. This ordering predates setup; password sign-in had it too. Sign-in and setup also save the token in the keychain before anything else on the phone can see it: until the save is confirmed (the keychain holds it, and no recorded sign-out delete is left to wipe it at the next launch) no screen shows a session, no request carries the token and the phone is not bound to the account. A refused save is "could not save", with nothing to undo, instead of a sign-in that is gone at the next launch. A save is refused, without a keychain write, once a sign-out or a later save has been asked for, so a slow keychain cannot undo a sign-out or leave one account's token on a phone bound to another. They always answer once the server has accepted (a locked local database could leave the form stuck).
- `scripts/deploy/nightly-backup.sh` backs up the database the server opens. Before, it always copied `data/app.db` under the host's gym-next folder, so on a host whose database was moved (the agent's `DATABASE_PATH` or `WorkingDirectory`, or `secrets.env`) the nightly and pre-deploy backups reported success for a file the server was not using. It now resolves the path as `invite.sh` does, fails loudly when it cannot (a deploy then stops before migrating), and prints the database with the snapshot. On a host in the standard layout the file is the same as before. When a deploy runs it, it also refuses unless the incoming release's wrapper will open that same file: the first switch from Node to the wrapper starts loading `secrets.env`, which could otherwise send the release to migrate a database that was not backed up. `deploy-server.sh` passes the wrapper (`INCOMING_WRAPPER`); nothing else in it changed.
- App: the setup form names a password over the server's 1,024 bytes instead of asking for at least 15 characters.
- Unchanged: `provision.ts`, password login, existing accounts and sessions.
- Not done: open sign-up, inviting from inside the app, password reset or change, an admin role. `scripts/deploy/invite.sh` has not been run against a host; the form has not been tried on a phone.

## 2026-12-10: Every shown name is mvpGym

- The last places that showed the codename now say mvpGym: the passkey sheet (`rpName`, was "Gym Next"), the friend-code share text, the OpenAPI title, the MCP server name (`mvpgym`), its instructions and error messages, server log lines, and the backup-failed notification.
- Kept on purpose, because a rename would break something that exists: the bundle ID (the TestFlight listing), `@gym-next/*` package names, `GYM_NEXT_*` environment variables, host paths and launchd labels, backup file names, and the `gnt_` token prefix.

## 2026-12-10: A body or nutrition write permission needs its read permission

Decision: stop hiding answers from write-only tokens and stop having write-only tokens. Three attempts to hide what such a token could infer (the row id in receipts, the empty measurement change, the receipt's sequence number) each left another route: `id_taken` on a reused row id, the pull cursor, `goal_exists`. Row ids are client-chosen and the change counter is shared, so the routes cannot all be closed.

- Agents: every mutation that needs `body:write` now also needs `body:read`; `nutrition:write` needs `nutrition:read`. That includes `updateSettings` fields those areas own. A token cannot be created with the write alone (400), and one created earlier is refused when it writes (403 naming the read scope). No migration.
- Removed as no longer reachable: the `result.id: null` hiding in receipts and the rule that an empty measurement change needs `body:read`. The length check against both units stays.
- App: in the token form, ticking a body or nutrition change permission ticks its read permission, and unticking the read unticks the change.
- Not done: hiding `appliedSeq` (PR 40, closed unmerged).

## 2026-12-10: Measurement days no longer leak to a write-only token

- Agents: a `setMeasurement` change that sets no value (empty, or only clearing) now also needs `body:read`. Before, a `body:write` token without `body:read` got 400 on an empty day and 200 on a day with a row, so it could map which days hold measurements. A change that sets a value is written as before, and so are the owner's session and tokens that hold `body:read`. No migration.
- A length is now checked against both units before any row is read. Before, a value such as 0.04 in or 120.04 in was taken or refused depending on the unit of the day's row, which told the same thing. Lengths that round to 0 or past 120 in (304.8 cm) in either unit are refused for everyone.
- Known and not fixed: the receipt's `appliedSeq` moves only when a write changes a row, so a write-only token can still tell from it whether a Health weigh-in was kept out by a manual one, or whether `clearNutritionDay` or a removal found a row.

## 2026-12-09: Delete permission covers weigh-ins and measurements

- Agents: `removeWeighIn` and `removeMeasurement` now also need `body:delete`, so the scope covers every removal in the body area. A `body:write` token can still set or overwrite a day's entry. The app's label reads "Delete weigh-ins, measurements, goals and plans". No migration.

## 2026-12-09: Delete permission for goals and plans

- Agents: new token scope `body:delete`. `deleteGoal` and `deletePlanVersion` now need it as well as `body:write`, so a token that may write goals can no longer remove one. Existing tokens do not hold it; the app offers it unticked as "Delete goals and plans". No migration.
- Not changed: `removeWeighIn` and `removeMeasurement` still need only `body:write`.
- App: the `body:read` and `body:write` labels now say they cover goals and plans, which they always did.
- Deploy order: the server first. An app build that offers the new scope to an older server gets a rejected token request if it is ticked.

The four minor findings left open by the pre-merge review.

- Heart-rate zones: one session's highest reading no longer sets the maximum. `observedMaxHr` returns the highest heart rate two sessions of the last year reached, so a single sensor spike changes nothing, and it places each session on its local day instead of the UTC date. The two-session rule is this app's guard, not a tested one.
- Rest Live Activity: "Rest over" is shown for two minutes after the deadline. After that the activity is removed the next time the app runs, and a launch no longer starts a new one for an old rest. The app cannot remove it while suspended, so on a locked phone it still stays until the app is opened.
- Voice: "12 x 60", "12 by 100" and "20 times 45" are rejected instead of read as 12 for 60 reps. "60 for 12", "12 at 60" and "60 kilos x 12" still work.
- Voice: a weight said in the other unit is shown in the account's unit and saved as said (100 kg stays 100 kg), unless the number is changed by hand.

An outside reviewer read the parts of the branch that had only had the author's review (steps 6, 9 and 10, the simulator fixes) and the v7 to v10 migrations as one chain.

- Agents: `deleteCardioSession` needed only `workouts:write`, so a token without `workouts:delete` could delete cardio sessions, heart rate included. It now needs `workouts:delete`, like `deleteWorkout` and `deleteSet`; the MCP tool list and the app's permission label follow.
- Voice: a fill that was heard and then dropped (editor closed, set skipped or kept as a draft, without Done) was not counted, so the field test read better than it was. It now counts as rejected.
- Left as they are, noted for later: one heart-rate spike can set the zone maximum for a year; "Rest over" stays on the Lock Screen until the next set; "12 x 60" is read as 12 for 60 reps; a weight said in the other unit is saved converted.

## 2026-12-09: Simulator pass

- A pass in the iOS Simulator against a local server (schema v6 copy migrated to v10) walked goals and targets, gym cardio, effort and training load, the 10K plan, coach suggestions, agent proposals, voice with the microphone declined, the rest Live Activity on the Lock Screen and the station catalogue.
- Fixed: forms printed each field error twice, once from the text field and once from the screen (gym cardio, goals, about you, gyms, stations, routine items, custom exercises). The text field's own line stays.
- Fixed: the set editor's sheet had two "Done" buttons, and the header one only closed the sheet without logging the set. The header button now reads "Close" there; other sheets keep "Done".
- Fixed: with a running plan on screen and no run logged in 30 days, "Plan again" (after a goal change, from now, or rebuilding after missed runs) only said to enter the longest run and weekly distance and showed no fields for them. It now shows the fields and keeps the request.
- A second pass walked bike and stair-climber saves, a too-close race (finish-only, a shorter race, a later date), a race-date change (new plan, old version kept), the typo guard and a half-finished left/right pair across an app restart.
- Not provable in a simulator: speech recognition, haptics, Health with real data, WHOOP, and the Dynamic Island on hardware.

## 2026-12-09: Step 10 review fixes

- FIT: a multisport file gave its first session every lap in the file, the other sports' included. It now gives the laps the session points at, and none when the file does not say.
- Garmin: the client refused every call once the hand-typed expiry date had passed, even with a renewed key. The date now only warns and names a refusal; Garmin decides.
- Goal kinds: the cycling and swim events' "no research covers this" line is tagged a product fact, and the strength line no longer reads as tested for those sports.

## 2026-12-09: Cycling and swim event goals, as data (step 10c)

Two goal kinds join the registry: "Cycling event" and "Swim event". The plan's evidence names them and gives no number for them, so they carry no taper length, no long session and no lead-time rule, and no plan is built for them; they are a dated goal with the usual strength sessions around it. Contract v13: the goal `kind` list is two values longer, with no migration. An app build from before v13 stops pulling once it meets one of these goals, so ship the app with the server.

## 2026-12-09: Garmin Personal API client, not live (step 10b)

`server/src/garmin.ts`: a client for Garmin's Personal API (official, owner-only, free since October 2026). It reads the key from `GARMIN_API_KEY` and the key's expiry date from `GARMIN_API_KEY_EXPIRES`, exchanges the key for a token and exchanges again before the 24 hours are up, warns inside 14 days of the key expiring, lists activities and summarises an activity's FIT file (own small zip reader, no new dependency). `scripts/garmin-check.ts` is the owner's first live call; it prints to the terminal and stores nothing.

Not live: no route, table, mutation or app screen uses it, and it has only talked to a fake Garmin in tests. Three things Garmin's pages do not document are assumed and marked in the code: the token answer's field names, the bearer header on API calls, and the units in the activity list.

## 2026-12-09: FIT summary parser (step 10a)

`core/src/fit.ts`: an own, small decoder of FIT activity files, summary only: the session (sport, start, distance, moving and elapsed time, heart rate, ascent) and its laps, with `lapSplits` for pace per lap. It checks the file's CRC and refuses a truncated or malformed file rather than guessing. No parser library was added. Nothing calls it yet: it is tested against synthetic files built in the tests, never a real watch file.

## 2026-12-09: Step 9 review fixes (speech port)

The listening flow moved from the native adapter into the tested port (`createSpeech`): it never starts where on-device recognition is unavailable, lets go of its listeners when a start throws, and tells a quiet microphone from a recogniser that failed. A recogniser failure is shown as such and no longer counted against voice in the kill criterion. Verified: a simulator build of the dev variant compiles with both native modules and the widget extension target.

## 2026-12-09: Step 9 review fixes (parser)

The voice parser now reads "-5" as minus 5 and "the 70s" as 70 each, and refuses "5 by 5" and "3 x 10" (sets and reps, not a weight): a small bare number is a weight only before "for", or with a unit or "each".

## 2026-12-09: Rest Live Activity (step 9d)

A display-only Live Activity for the rest timer: the countdown, the next set and a tap that opens Train. It flips to "Rest over" by itself at the deadline (stale date), shows the time left while paused, and goes away when the session ends. The rest notification is still the only rest-end alert. Built with `expo-widgets` and `@expo/ui`, no Swift.

Native change: the `expo-widgets` plugin adds a widget extension target (`<bundle id>.ExpoWidgetsTarget`) and an App Group (`group.<bundle id>`). A new development build is required, and both identifiers must be signed for the dev and the TestFlight bundle ids.

## 2026-12-09: Voice on the phone and its field-test count (step 9b, 9c)

New dependencies (pre-approved D43, D44, exact versions): `expo-speech-recognition@58.1.0`, `expo-widgets@58.0.30`, `@expo/ui@58.0.30`. Needs a new development build.

"Say the set" in the set editor, off until turned on in Settings. It listens on the phone only (on-device recognition is required, never optional), fills the editor with what it heard and shows what needs a look; nothing is saved until Done. Each use is counted as saved as heard, one fix, more than one fix or not understood, and Settings shows the rates against the kill criterion. The words are never stored. One tap starts listening and it ends on its own; it is not press-and-hold.

Decision: the image picker's `microphonePermission` is no longer `false`, because that deleted the microphone text the speech plugin sets and iOS would end the app on the first tap.

## 2026-12-09: Voice parser in core (step 9a)

`voice.ts`: normalize, grammar, resolve, with table tests over 250+ distinct phrasings and 31 that must be rejected. Handles "185 for 8", "70 each for 10", "8 at 185", "same again", "plus 5", units, bodyweight and RIR. `voiceTally` computes the kill criterion (90% exact of at least 100, at most 5% needing more than one fix). No app wiring yet.

## 2026-12-09: Step 8 review fixes

From my own pass and one outside review. A proposal is now shown to a token only with the read scope of every change in it (a `training:read` token could read proposed body and nutrition values). "No lifting last week" states only what was done: it no longer claims sessions were planned in a week the plan may not have covered. Coach distances read miles on lb accounts. A session finished today no longer counts as still ahead. Two citations reworded to match the plan's evidence; the load-spike line says "two to three weeks ago".

## 2026-12-09: Coach on the phone (step 8b)

Today shows the fired suggestions ("Worth a look") with what was done and each rule's source; the readiness card adds the readiness ones from HRV and sleep read on demand. Proposed changes screen (Today, Settings): each change in words, Approve or Decline. Token scope "Propose changes for you to approve" in Agent access.

## 2026-12-09: Proposals, contract v12, schema v10 (step 8b, D35)

New `proposals` table. `proposeChange` (scope `proposals:write`) stores a pending, versioned draft of 1 to 20 normal mutations and applies nothing. `decideProposal` is owner-session only (`proposals:decide`): approve runs every change through its normal mutation in one transaction, decline writes only the status. MCP: `list_proposals`, `get_week_summary`, `proposeChange`; no approve tool. `coach-rows.ts` reads the coach's state from rows for both the phone and MCP. Migration v10 creates one empty table.

## 2026-12-09: Coach rules in core (step 8a)

`coach.ts`: a deterministic, read-only rules pass that turns state into suggestions with a reason and tagged citations. Five triggers: readiness swap, load spike, missed session, goal conflict, stalled lift. Tested on synthetic histories.

## 2026-12-09: Step 7 review fixes

From my own pass and one outside review. Planner: a rounding path could put a run 0.1 km over the cap and a one-run week could shrink to nothing (both now covered by a sweep over 1,890 plans); taper weeks follow the day the race falls on; an injury or restart now slows event plans too (5% long-run steps); races over two years away are not planned; starts under 1 km are refused. Scheduler: one session a day, with what does not fit returned as unplaced; an `until` day; 48 hours clear of heavy legs outranks keeping key runs apart. App: shown runs are held to 110% of the 30 days before the run's own day; a typed start ages out after 30 days; no run on race day; the week a plan was made in is not counted as missed; finish-only wording no longer promises a finish.

## 2026-12-09: Running plan in the app (step 7d)

Plan tab: a Running card per base or event goal, and a plan screen that makes the plan, lists its weeks and places this week's runs around the lifting days. Today shows the runs still to do. Too-close races get finish-only, shorter or later; missed training gets carry on, rebuild, move later or start over. A changed race date plans again and keeps the previous version. Fixed the scheduler's tie-break, which used the calendar day instead of the day's place in the week.

## 2026-12-09: Plan versions table (step 7c)

Contract v11, schema v9: `plan_versions` stores each version of a running plan as made, with `createPlanVersion` and `deletePlanVersion`. The row schema refuses any plan with a run over 110% of the longest run of the prior 30 days, or a week with no strength session. Migration v9 only creates the empty table.

## 2026-12-09: Weekly scheduler in core (step 7b)

`week-schedule.ts` places runs and gym cardio around fixed lifting days: no heavy legs on the day of or before a long or quality run, lift first on a shared day, and notes where a rule is in hours. Lifting days are never moved or removed.

## 2026-12-09: Run planner in core (step 7a)

`run-plan.ts`: the no-event base plan and the backward event planner, with the 110% long-run rule as an invariant, lead time (16 km to 32 km is 13 weeks), options instead of compression when a race is too close, a growth check and a missed-training check. Triathlon and ultra are not planned.

## 2026-12-09: Step 6 review fixes

Readiness wording: the missing-history line says what is needed (nights going back 28 days), and a short night is stated as hours asleep, which is what WHOOP reports.

## 2026-12-09: Effort prompt, Training load and Readiness on the phone (step 6c)

One-tap effort rating on the finish summary and on Today for any unrated session of the last two days. Progress gains Training load (weekly sessions, minutes, load, zone minutes). Today shows readiness for a hard run from 31 days of WHOOP nights read on demand and not stored. The Health import counts zones against a session's highest recorded heart rate when it is above the age estimate.

## 2026-12-09: HRV band and short-night rule (step 6b)

Core `readiness.ts`: the 7-day mean of ln(RMSSD) against the 28-day mean plus or minus 0.5 SD, with an unknown answer when history is too short. Outside the band the advice is to swap a hard run for an easy one; lifting is never gated.

## 2026-12-09: Session effort and weekly load (step 6a)

Contract v10: a workout can carry an effort rating (CR-10, 0 to 10). Core adds session load (rating times minutes) and weekly totals of sessions, minutes, load and zone time, with unrated sessions counted and never guessed. Max heart rate now takes the highest heart rate a session recorded when that is above the age estimate. No acute:chronic ratio.

## 2026-12-09: Step 5 review fixes

Agent tokens can no longer write the heart-rate fields they cannot read, and heart rate counted from Apple Health is hidden from them like the wearable's. A wearable workout joins a session only when the two overlap for half of the longer one. One activity written to Health by two devices is one session. Zones are counted once a max heart rate is entered. The energy estimate counts days trained, not sessions. Counted zones are labelled as an assumption.

## 2026-12-09: Cardio screens and gym cardio log (step 5d)

Cardio list, session detail with effort rating and delete, and a gym cardio form for treadmill, bike and stair climber. Calories are the ACSM estimate from the settings entered, shown with a low-confidence reason above 10% incline; a bike without watts and a stair climber get no figure.

## 2026-12-09: Cardio import from Apple Health (step 5c)

The Health pass imports runs, rides and swims from the last 42 days, once each, and attaches intensity from the overlapping WHOOP workout, else from heart-rate samples in Health against the profile's max heart rate, else none. The Health port gained `readCardio` and `readHeartRate`; the permission sheet asks for both reads. Decision: the import never deletes; a phone already on Health must tap "Import runs, rides and swims" once.

## 2026-12-09: WHOOP workouts on demand (step 5b)

`GET /v1/whoop/workouts` returns scored WHOOP workouts for a date range: sport name, times, strain, heart rates and zone seconds. Owner session only; fetched per call and never stored server-side.

## 2026-12-09: Cardio sessions table and rules (step 5a)

Contract v9, schema v8: a synced `cardio_sessions` table with `logCardioSession`, `updateCardioSession` and `deleteCardioSession`. A Health import has a row id derived from the Health workout, so it is created once across devices and stays deleted when deleted. Core rules for heart-rate zones, joining a session to the wearable workout that overlaps it most, max heart rate, and ACSM net calories from machine settings with low-confidence flags. Agent tokens do not receive wearable-derived numbers. Decision: a device's own calorie figure is not stored at all.

## 2026-12-09: Step 4 review fixes

Found by review, one outside reviewer included. Weight change is now read between two weekly averages (two weigh-ins each), so one low reading no longer moves the adaptive estimate or the weekly rate. A weight over 60 days old seeds nothing. An adaptive estimate below resting energy is discarded as partly logged days. The carbohydrate range is cut to a floor of 3 g/kg on training days, because the load-based bands could exceed the calorie target in a deficit. With no body goal chosen the goal is to hold weight. A day with no type counts as training when a workout ended on it. Goal edits send only changed fields; a profile save keeps answers stored since the screen opened.

## 2026-12-09: Goals in the app (step 4d)

Goals screen with "Add goal", a body-composition picker with its pace, the base ceiling, events by date, a main-goal flag, the profile questions, and daily targets shown with their band. Today gains a Goals row. Targets become the nutrition targets only when the owner taps "Use as my nutrition targets". Height is entered in centimetres only. Not yet run on a phone or simulator.

## 2026-12-09: Goal and target reads for agents (step 4d)

`core/src/goal-targets.ts` reads goals and targets from replica rows for the app and MCP alike; `energyNotes` writes each estimate's band and caveats as plain sentences. MCP gains `get_goals` (`body:read`) and `get_targets` (`body:read` and `nutrition:read`).

## 2026-12-09: Energy estimate and targets (step 4c)

`core/src/energy.ts`: seed and adaptive daily spending, the observed weekly rate from the smoothed weight, targets from the body goal (calories, protein, carbohydrate range) with the 500 kcal deficit cap and 20% surplus cap, and a low-carbohydrate flag. Not built: energy availability per kg of fat-free mass and the Cunningham formula (no fat-free mass is stored); carbohydrate bands above 5-7 g/kg (no training-load measure before step 6). Two constants are conventions the evidence review does not cover: the activity factor and 7700 kcal/kg.

## 2026-12-09: Goals table and profile (step 4b)

Contract v8, schema v7. New synced `goals` table with `createGoal`, `updateGoal` and `deleteGoal` (`body:write`; read with `body:read`). One live body-composition goal and one live base goal are allowed, a second is refused with `goal_exists`; any number of events; at most one primary goal, kept by demoting the previous one. Settings gain `profile` (onboarding answers), null until answered. Migration v7 creates the empty table only; tested from a populated and an empty v6 database. Decision: goal mutations reuse `body:write` rather than adding a scope.

## 2026-12-09: Goal-kind registry (step 4a)

`core/src/goal-kinds.ts` declares every kind of goal as data: four body-composition kinds with their weekly rates and protein, the conditioning base with its ceiling, and nine event kinds with taper, peak long session, strength by phase and lead-time rule. Each number carries the plan's evidence tag. What the evidence does not give is null: a minimum peak long run exists for the marathon only, and no taper length is given for a sprint triathlon or an ultra.

## 2026-12-09: Machine sheet in the repo (step 3f)

`npm run machines` read a sheet that was git-ignored, so it failed on any other clone. The sheet is now source data at `scripts/data/07-machines.csv` (makers, models and manufacturer pages only). The generated catalogue is byte-identical.

## 2026-12-09: Plausibility check per machine and meaning

The "load jump" and "unit mix-up" checks compared a set with the exercise's best anywhere: 80 kg as a total after 45 kg per side at another gym asked for a confirm, and a typo on a light machine passed because a heavier machine held the best.

- A set is now judged on its own machine under its own load meaning. A machine never used falls back to the same meaning on other machines, the history planning reads there, so a first visit can still ask once. Logging never compares across load meanings.
- The friend card's filter for sets nobody confirmed goes one step further when nothing is comparable and judges on the exercise's whole history. Review found that without it an agent-written set under another meaning (1000 kg "each" on a barbell lift) reached the card unjudged.
- Decision: a first session on a new machine keeps the load-jump check against other machines rather than dropping it. It costs one confirm when a machine is much heavier, and keeps the net under a new gym's first entry.

## 2026-12-09: Drafts follow the same rule (PR review)

The review of the last two commits found one more way for a number to change meaning in place: a draft (a load typed and kept without logging) is shown and logged before the set's own load, and it survived both a station's convention change and a move to another station. 70 typed as a total could be logged as 70 per side. Both actions now drop the drafts of the sets they re-read; moving a block restores them on Undo.

- Left: the strength trend's number carries no basis, so a per-side lift shows a plain kg figure on Progress and in the MCP trend.

## 2026-12-09: Step 3 run in the simulator

Steps 3a to 3e were driven on an iPhone 17 Pro simulator against a local server and a test account: two gyms, a station from the machine catalogue, a routine at that station, a convention edited mid-workout, a second gym with its own station, the history filter and Progress.

- Found and fixed: the strength trend compared e1RM across machines and load meanings (a move from 90 kg total on one machine to 45 kg per side on another showed "−57 kg in 8 weeks"). It now reads one machine under one meaning, from where the lift was trained last.
- Seen and left: a set logged per side reads "each" once its station's convention is changed, because the set keeps only total or each; a routine item holds one station, so a routine used at two gyms is at its station in one of them and plans from the other gym's numbers in the rest.

## 2026-12-09: Review fixes for step 3

An independent review of steps 3a to 3e found four paths that could plan a load under one meaning and log it under another (a per-side number as a total, or the reverse). All four are fixed, each with a test that failed first.

- Planning now reads history only under the meaning the block's sets are logged as, in every case. Before, a block without a station, or a free weight, read any meaning: a routine item whose per-side station is at another gym started here with that per-side load, stamped as a total.
- A routine item added mid-session is written at its station when that station is at the current gym, as at session start; before, it was planned for the station and written without one.
- The finish summary's next-time lines plan for the station the next session will use here, not the routine item's station at another gym.
- Editing a station's convention mid-workout empties the loads of its unlogged sets instead of relabelling them. Logged sets are untouched.
- This also closes a limit stated in step 3e: a station's own history under an older convention is no longer read.
- Smaller: the "different machine" note only shows when a load under the same meaning exists elsewhere; the swap preview's "Next time starts from" carries its basis; the v6 migration test covers an owner with only archived stations.
- Left as they are: "best" lines take their basis from the exercise or station, not from the best set's own snapshot; the MCP session preview does not know a station's convention, so its fallback for an item at a station is not filtered by meaning; changing a block's station empties its warm-up and drop loads; the plausibility check still compares across machines and meanings.

## 2026-12-09: Per-machine history (step 3e)

- `core/src/machine-history.ts`: every set has a machine bucket, its station for machine and cable exercises logged at a station, and none for free weights and sets without a station. No history reader compares across buckets. No contract or schema change.
- Next-time loads, session start, the swap pre-fill and the load hint read only the same exercise at the same station when the block has one. A station with no history falls back to the exercise's other history under the same load meaning, and the block says "No history on this machine yet. Loads are from a different machine."
- Changing a block's station mid-session now re-reads its loads from that machine when the machine or the load meaning changes (empty when there is nothing comparable). A free weight moved between racks keeps its planned loads.
- Records run per exercise and machine: a first set on a new machine is not a record. All-time bests for the friend card and MCP, and the strength-balance ratios, count free weights and no-station sets only.
- Progress "Your lifts" keeps an exercise logged only on machines, showing the newest machine's best and naming it ("Best on Chest press: …"). The step 3 plan would have dropped those exercises from the list; they are kept and never compared across machines instead.
- Exercise detail (best set, last session, sessions and both charts) reads one machine at a time, with a station filter when the exercise has history on more than one. Sets without a station are their own choice and the default when present.
- Not done: the Progress strength trend and the plausibility check still read all machines together; a station's own history is read even if its convention was changed after those sets were logged; old sets are not given a station.

## 2026-12-09: One load label (step 3d)

- `loadLabel(set, exercise, station, unit)` in `core/src/load-label.ts` is the one place a set's load becomes text and spoken words: "185 lb total", "70 lb each", "90 lb per side", "Stack 120", "Setting 7". The app's three formatters (`loadText`, `loadWords` and the set editor's own suffix) now call it.
- The set's own `loadMeans` snapshot decides total against each. The station refines it only while its convention still matches that snapshot: per side reads "per side", a machine setting reads "Setting", and a total at a station whose machine model is a single stack reads "Stack". A stack or setting number is never unit-converted.
- Used in Train (set rows, the Done button, the set editor, the warm-up prompt, the load hint), the finish summary (records and next-time lines), workout history, Progress best lines, exercise detail, and the VoiceOver label of each. Train previously read the exercise's meaning, not the set's snapshot or its station.
- Visible change: a total now always says "total" ("100 kg total × 5"). Body weight, volume totals, goals and swap previews stay plain weights; assistance keeps "assist".
- Stated limits: a stack or setting number is still stored as a weight in the logging unit, so it counts toward volume and records as that weight; the set editor shows it converted if the display unit is later switched; "best" lines carry the exercise's meaning, not a station's (step 3e narrows what they count).

## 2026-12-09: Machine model catalogue (step 3c)

- `npm run machines` converts the machine research sheet (kept outside git; SHA-256 pinned in the script) into the committed `core/src/machine-catalogue.json`: 447 models from Hammer Strength, Life Fitness, Matrix, Nautilus, Precor and Hoist (plus one Cybex), each with maker, line, model, code, movement family, arms, load type and label meaning. Never edited by hand, never synced (decision D45).
- Contract v8: a station gains an optional `machineModelId` (in the JSON body, no migration). The station editor searches the catalogue; picking a model fills in maker, model, kind and load convention, and every field stays editable.
- The suggested convention: one stack is a total, one stack per arm is per side, two stacks behind two handles are per hand, plates on a machine are per side (as the owner already logs lever machines), and a Smith bar is a total.
- Stated limits: Rogue, Prime, Arsenal, Freemotion, EGYM and most Cybex are not listed and Precor is partial; a sample check found about a 2% error rate, so the editor says to check the decal. The link is a convenience: logging never reads it.
- Not carried over from the sheet: pulley ratios, stack sizes, start resistance and source links.
- Repo: Biome skips the generated JSON, like the exercise catalogue.

## 2026-12-09: Gyms (step 3b)

- Contract v7, schema v6 (decision D37): a synced `gyms` table (name, note) with `createGym`, `updateGym` and `deleteGym` (scope `routines:write`), a station's `gymId` and the settings' `currentGymId`. A null `gymId` reads as any gym. Stations were kept and extended; the v3 plan's `gym_machines` table was dropped as a rename with no benefit.
- Migration v6 creates the `gyms` table. Each user who already has stations gets one gym named "My gym" and their live stations point at it; archived stations and users without stations are untouched. The gym and the moved stations enter the change feed, gym first.
- The current gym is the one chosen on Train, else the only gym, else none. Train shows a gym switcher when more than one gym exists. Plan, Stations groups stations by gym and manages gyms; a new station starts at the current gym.
- Routines stay gym-agnostic: a routine item's station is linked at session start only at that station's gym; elsewhere the block starts without a station. Station pickers list the current gym's stations first and name the gym of the rest. Replacements no longer offer a machine found only at another gym.
- Deleting a gym keeps its stations, at no gym. Reverting an agent's change never restores a station into a deleted gym.
- Not compatible with older app builds: their sync parser rejects a change for the unknown `gyms` table, so they stop pulling (logging and pushing continue) until updated. The server and the app ship together. The step 3 plan's claim that old builds keep working was wrong.
- Not done: no Google place id, and a workout does not record which gym it was at.

## 2026-12-09: A station's load convention drives the set (step 3a)

- A station's load convention was stored but never read: a set at a "per side" station for an exercise the catalogue calls total was logged as total. The app now snapshots `loadMeans` from the set's station when it has one (`stationLoadMeans` in `core/src/load-meaning.ts`: per hand and per side are `each`, total and machine setting are `total`) and from the exercise only without one. No contract or schema change.
- Changing a block's station mid-session, swapping to a station, or editing a station's convention while a workout is open restamps the sets not yet logged. A logged set is never rewritten, so a block can hold both meanings if the convention is corrected after its first set.
- Not done: the server does not derive `loadMeans` from a station, so a set an agent writes at a station without `loadMeans` still reads as the exercise's meaning. A machine setting counts as a total until labels land (step 3d).
- Repo: Biome skips the local `.impeccable` folder, like the other agent-state folders.

## 2026-12-09: Sets record how their load counts

- Contract v6: each set carries `loadMeans` (`total`, or `each` for per hand or per side), snapshotted from its exercise when the app logs the set or swaps its exercise. Volume, history lines and load prefill read the set's own value; a null reads as the exercise's meaning, so sets logged before v6 read exactly as before. No schema migration (the field lives in the row's JSON body); agents and imports that omit it get null.
- The Dec 8 lever-machine change was right for existing history: the owner logged those sets per side, so they now read as `each`, and their volume, previously undercounted by half, is correct.
- A catalogue test pins the 100 `each` entries by hash; changing them fails until the old meanings are frozen for earlier sets.
- Not done here: richer load types (plates, stack, bar plus plates), machine profiles and display labels come with the machine catalogue (v3 plan step 3). PR "best" lines still use the exercise's meaning.

## 2026-12-08: Lever machines record weight per side

- The eight plate-loaded `Leverage_*` catalogue machines (high row, iso row, chest, incline, decline and shoulder press, shrug, deadlift) now record `loadMeans: each`, so a high row logged as 70 lb reads "70 lb each" and counts 140 lb toward volume, matching how they are loaded. Dumbbell pairs already worked this way; other machines still record the stack total.
- The custom-exercise toggle reads "Weight is per hand or side".

## 2026-12-07: Encrypted iCloud backups

- The nightly backup copied plaintext SQLite snapshots (token hashes, personal workout data) to iCloud Drive. It now copies only `gym-next-<ts>.db.age`, encrypted with age to the host's public recipient; the private key stays off the host. Local snapshots stay plaintext. The script is now in the repo (`scripts/deploy/nightly-backup.sh`) and each deploy installs it. Round trip checked: encrypt, decrypt, `restore-check`.
- iCloud pruning never ran: macOS lets launchd jobs read and write known iCloud Drive paths but not list folders, so the glob found nothing and copies piled up while the log still said "copied to iCloud". The script now verifies each copy by path and prunes from a local list of copied names (`backups/icloud-copies.txt`). Installed on the host and checked with a launchd kickstart. The 10 plaintext `gym-next-*.db` copies from before encryption were then deleted, and a decrypt plus `restore-check` from iCloud passed on a second machine.
- A failed iCloud copy went unnoticed: the host monitor only checked the local snapshot, which is written first. The script now writes `backups/icloud-last-ok` after each confirmed copy, and the monitor alerts when it is over 26 hours old.

## 2026-12-07: Exercise search ranking

- Short searches ranked obscure entries first ("bench" gave Bench Dips, "squat" Squat Jerk, "deadlift" Car Deadlift). Among name matches an exact name still wins; then exercises you have logged, then a short `STAPLE_LIFTS` list in `core/src/exercise-search.ts`, then prefix and length. "Did you mean" still ranks by edit distance.

## 2026-12-07: Sheet push freeze and keypad shift

- Pushing a screen from inside a sheet (the session's "How to and history", a routine's "New custom exercise") froze the stack: the screen was pushed while the sheet's Modal was still closing, and the stack then took no touches (the tab bar still did). The push now waits for the sheet's iOS `onDismiss` (`app/src/ui/after-dismiss.ts`, `Sheet` `onDismissed`). Found in the simulator walkthrough.
- While the weight keypad is open, the set editor keeps a blank line where the plate line appears, so the first digit no longer moves the keys under the finger.

## 2026-12-07: Nutrition on Today

- Today shows one nutrition row under the weigh-in: "Not logged today", or calories then protein against today's targets (`todaySummary` in `app/src/features/body/nutrition-model.ts`). Tapping it opens Nutrition. This restores the Home nutrition line that §6.1 had dropped while nutrition was a non-goal (parity row A11).

## 2026-12-07: Release automation

- `.github/workflows/release.yml` builds the app and uploads it to TestFlight on a `macos-26` runner for pushes to `main` touching `app/` or `core/`, and on dispatch; one run at a time, never cancelled mid-upload, actions pinned to commit SHAs. Without the five secrets (`ASC_KEY_ID`, `ASC_ISSUER_ID`, `ASC_KEY_P8`, `APPLE_TEAM`, `SERVER_URL`) it ends early with a notice.
- `scripts/deploy/build-testflight.sh` reads `SERVER_URL` and `APPLE_TEAM` from the environment when `.deploy.env` is absent, and passes `-authenticationKeyPath/-authenticationKeyID/-authenticationKeyIssuerID` to both `xcodebuild` calls when `ASC_KEY_PATH`, `ASC_KEY_ID` and `ASC_ISSUER_ID` are set (all three or none). The local path is unchanged.
- The release job installs root and `app/` dependencies before the key file exists and with no secrets in their environment; `build-testflight.sh` skips its own `npm ci` when `SKIP_NPM_CI=1`. The owner creates the key with the App Manager role and recreates it as Admin only if the first manual dispatch fails at export signing (cloud-managed distribution signing); one manual dispatch proves the setup before pushes are relied on.
- Review fixes: the secrets check runs in a small `ubuntu-latest` gate job, so no macOS runner starts until all five secrets exist, and its notice names the missing ones; releases run only from `main` (dispatch included); Xcode is pinned to 26.6 with `DEVELOPER_DIR`; the lockfiles and `build-testflight.sh` also trigger a release; a failed `gh run list` fails the expiry job instead of opening a false issue.
- `.github/workflows/testflight-expiry.yml` checks weekly for a release run whose upload step succeeded in the last 75 days and otherwise opens one "TestFlight build expires soon" issue.

## 2026-12-07: WHOOP connection

- Server (`server/src/whoop.ts`): `POST /v1/whoop/connect`, `GET /v1/whoop/callback`, `POST /v1/whoop/disconnect`, `GET /v1/whoop/days` (up to 31 days of recovery, HRV, resting HR, sleep performance, hours asleep and strain per local wake day; null when missing) and `GET /v1/whoop/status`. Every route but the public callback needs the owner's session (`whoop:manage`); no agent token scope reaches WHOOP. No migration: pending states are in memory (one process; a restart means tapping Connect again).
- Tokens are sealed in `whoop_tokens` with AES-256-GCM (user ID as AAD, key from `GYM_NEXT_VAULT_KEY`). Refresh is single-flight per user and persists the rotated pair before use; `invalid_grant` forgets the tokens (`whoop.refresh_revoked`), other failures keep them and answer 502. Without all four WHOOP settings the routes answer 503 and everything else works.
- App: a WHOOP card in Settings (connect in the browser, status re-checked on foreground, disconnect with confirm) and on Today (recovery, sleep, yesterday's strain) while connected.
- Ops: `scripts/deploy/whoop-secrets.sh` writes `secrets.env` (mode 600) on the host. The launchd agent now starts through the release's own `scripts/deploy/run-server.sh`, which loads it, so a rollback also reverts the wrapper. Redirect URI: `$SERVER_URL/v1/whoop/callback`.
- Security review fixes:
  - The callback no longer exchanges the code. It hands code and state to the app (`mvpgym://whoop/complete`, new app scheme, needs a new native build), and `POST /v1/whoop/complete` exchanges only when the state was issued to the caller's own session. A forwarded connect link can no longer link someone's WHOOP to another account.
  - `WHOOP_ALLOWED_LOGINS` optionally limits which accounts may connect.
  - Any 400/401 from the refresh grant except `invalid_client` now forgets the tokens. `invalid_client` answers 503 `whoop_misconfigured`.
  - Upstream bodies are cancelled past 1 MiB.
  - The client secret and vault key are removed from `process.env` after startup, so child processes never inherit them (the process's starting environment still shows them to the same user).
  - The WHOOP cards say when WHOOP itself is failing.
- Re-review fixes:
  - A refresh answer without `scope` keeps the stored scope instead of dropping the rotated pair.
  - `GET /v1/whoop/status` adds `allowed`; a login taken off `WHOOP_ALLOWED_LOGINS` still sees its stored tokens as connected and can disconnect them.
  - A completion link whose post failed can be retried.

## 2026-12-07: Cited Why sheets and strength balance

- The register cites sources for the first time: Ribeiro 2020 (warm-up loads, full text read), Enes 2026 (warm-up volume) and Robinson 2024 (effort proximity), plus Bartolomei 2020, Baker and Newton 2004 and van den Hoek 2024 for strength ratios. Every entry now carries a plain label; on a cited entry it says how the app sets its exact numbers, and the Why sheet shows it.
- The 4 reps-in-reserve note is described as a convention, not a research threshold, and reworded as information. It already never fired on warm-ups; behaviour is unchanged.
- Core: `structuralBalance` gives bench ÷ row (barbell row preferred over seated cable row), bench ÷ pull-up (body weight from the weigh-in on or before each set's day), squat ÷ deadlift, bench ÷ squat (one band joining the men's and women's ranges, since sex is not known) and overhead press ratios (number only), each with a balanced, borderline or unusual band against "the app's range" and its register entry.
- Squat ÷ deadlift and bench ÷ squat rest on van den Hoek 2024's 50th-percentile tables (full text read): bench ÷ squat is balanced from 0.46 to 0.78; squat ÷ deadlift keeps 0.8 to 0.95.
- Progress leads with Strength balance, with a Why link per ratio, when a ratio has a range; otherwise it keeps the share-of-sets view and lists any overhead press ratios after it.

## 2026-12-07: Session safety and workout correction

- Finish always asks first, even when every set is done (a Finish chosen on the overnight sheet asks only about deleting not-done sets). The finish summary offers Undo finish for 10 minutes: one `SyncEngine.transaction` clears `endedAt` and puts back the not-done sets the finish deleted (new ids, same places), then their drafts, swap records, Focus/List layout and overnight Resume; it returns to the live session. Refused while another workout is open. Finishing clears the session's last-action Undo, and an Undo whose rows are gone reports gone.
- Progress → workout: each set row opens the set editor with Save and Delete only (no Mark not done, so a correction never re-dates a set) through the session-model writes; Delete workout asks first and uses `deleteWorkout`. A workout reopened by Undo finish shows as in progress with a link to Train.
- The session exercise menu has How to and history (pushes the exercise detail screen). Focus view has a More button for that menu, plus Add exercise and the session note.
- Two adjacent blocks of one exercise (two routine items, or an exercise added after itself) stay separate. The device-local session store records each set's block (`local_set_blocks`, no contract change), kept after a finish; sets added later join their neighbour. On another device such blocks still read as one. Local records of workouts gone from the replica are swept.
- The engine host announces a `SyncEngine.transaction` once when the outermost level ends (also after a rollback that wrote), instead of once per write.

## 2026-12-07: Training defaults, assisted PRs, dev build

- Settings → Training defaults edits rest, burst rest, bar weight and plate sizes through `updateSettings`, validated like the settings schema with inline errors (plates at least 0.25; a comma between digits is refused as ambiguous); blank uses the default. The session plate line uses the saved plate sizes (converted into the load's unit; sizes that round to nothing are dropped, and the defaults are used when none remain or core refuses them), and a new rest-pause item starts from the saved burst rest. Core `platesPerSide` refuses plates below 0.001 instead of looping.
- Assisted exercises earn an `assistance` PR (least assistance; lower is better). A reps PR on an assisted exercise needs more reps than every earlier set on the same or less assistance (and no better set that session), whatever the set order; heavier assistance never earns a load PR. An assisted set with no assistance logged reads as unassisted (0 kg), as Your lifts already read it. The finish summary, friend card, workout detail and MCP lift stats show it; the OpenAPI friend card `metric` enum gains `assistance`.
- `app/app.config.ts`: unless `APP_VARIANT=production`, the bundle ID gains `.dev` and the name " Dev", so a dev build installs beside the TestFlight app. `build-testflight.sh` builds the production variant and fails unless the archive's `CFBundleIdentifier` is `io.github.michaelportale.opengym`.
- Settings → Security lists your own events from `GET /v1/audit`, newest first (sign-ins, failed sign-ins, agent token events and the rest), and each agent token's last use from `GET /v1/tokens`.

## 2026-12-07: Markdown history import

- Core: `parseMarkdownNote` / `parseMarkdownNotes` read session notes (YAML frontmatter, `## Actual warm-ups` and `## Actual working sets` tables; every other table is ignored) and a weigh-in table. Only `type: workout` with `status: complete` is read. A row whose load or reps is unreported or unclear is skipped and reported with its line and reason, never guessed; a linked drop set keeps its lead segment and reports the drop; effort sets RIR only when it states one number. Per hand / arm / side conventions set `loadMeans: 'each'` on the parsed set, and a new custom exercise gets it when every source set agrees. Machine and cable settings are kept as entered.
- Core: `planWeighIns` plans one manual `setWeighIn` per day and leaves a day that already has a weigh-in alone.
- `scripts/import-history.ts --markdown <dir> [--map <file.json>]` dry-runs without a server: counts, skipped rows, unmapped names with catalogue suggestions, and mappings whose load meaning differs. `--apply --server <url> --login <name>` reads the password from stdin and pushes through the sync engine; a second run is a no-op. The CSV mode is unchanged.
- Review fixes: RIR refuses decimals and qualified values (< > ≤ ≥ ~ + ?) and leaves them as notes; load meaning needs explicit per hand / arm / side phrasing; misaligned rows, cluster reps (`8 + 4` under one load) and out-of-range weigh-ins (the app's `parseWeighInInput` rule) are skipped with their own reasons; only tables directly under an `## Actual …` heading count; the fallback source key includes the file name; offsets use each item's zone at its own wall time. `--apply` skips a session whose local date already has another workout unless `--allow-same-day`, pushes each workout in its own request (one server transaction, so a failure leaves whole workouts only), prompts for the password without echo on a terminal, and says whether sign-in failed on credentials or on reaching the server.

## 2026-12-07: Apple Health

- The app adds the HealthKit bridge `@kingstinct/react-native-healthkit` 16.2.0 with its peer `react-native-nitro-modules` 0.37.2 (owner-approved, exact pins). Its config plugin adds the `com.apple.developer.healthkit` entitlement (no background delivery) and the two Health usage strings.
- `native/expo-health.ts` implements `HealthPort` with Apple's sync identifier and sync version keys; an undecodable anchor maps to `HealthAnchorError`. Where HealthKit is not available the adapter is null and Settings shows Health as unavailable.
- Settings → Apple Health: on/off (off can also remove everything mvpGym wrote), the status lines and Retry. A pass runs on enable, on Retry, on foreground (with the sync's one-minute throttle) and 3 s after local changes or a sync settle.
- Review fixes: a missing row removes its Health copy only once the replica is complete (a history reset no longer deletes everything mvpGym wrote); a future-dated or refused body-mass reading is skipped so the import anchor always moves; an unsaved HealthKit write is a failure; Settings shows save access per type and says when it was denied; the card refreshes when a pass ends; the remove-everything prompt says it reaches every device on the Apple Account.
- Forms read the latest typed text on save (`ui/latest-value.ts`), so fast typing then Save no longer stores a truncated value.

## 2026-12-07: App gaps

- A this-workout swap keeps the routine item's rest, note, target RIR, planned drop percent, progression step and warm-up step for the rest of the session. The mapping uses the device-local swap record; another device falls back to no item. "Also update plan" is unchanged.
- Undo keeps typed values. The open editor's typed values stay as a draft, and drafts that the undone log, delete or swap cleared come back on sets that are open after the undo (re-created sets included). A set the undo removes keeps no draft.
- CSV import writes each workout in one local transaction. A storage failure leaves nothing of that workout, so re-import finds it new instead of a conflict. The failure message says how many workouts were imported.
- Core: `SyncEngine.transaction(fn)` runs its mutates in one storage transaction. A throw rolls back the queue and the cached view.

## 2026-12-07: Agent reasons

- Migration v5: nullable `mutations.reason` (1 to 280 characters), no backfill.
- Mutations take an optional `reason` beside `args` (direct, sync push and MCP write tools): trimmed, 1 to 280 characters. A retry with the same id keeps the first reason and is not a conflict. Agent review (`GET /v1/agent-mutations`) returns it; OpenAPI and the MCP tool schemas describe it.
- Your own friend card: `GET /v1/friends/cards` also returns `own`, built by the server's rules, so it leaves out unconfirmed agent sets. The app shows it, and falls back to its local build with a note that it may include those sets when the server does not send it.

## 2026-12-07: Deploy and TestFlight scripts

- `scripts/deploy/deploy-server.sh`: backup, switch, health check, automatic rollback (rehearsed). `scripts/deploy/build-testflight.sh`: server address and build number only for the build, verified in the archive, uploaded with the Xcode account (rehearsed with `--no-upload`).

## 2026-12-07: Server moved to the Mac mini

- The private server and its nightly backup job moved to an always-on Mac mini (loopback listener behind Tailscale Serve on 443). Cut-over: MacBook server stopped, snapshot restored on the mini, integrity and row counts matched. The MacBook services are retired, with their data kept for rollback.

## 2026-12-07: Nightly backups

- Nightly snapshot job on the private host: local and iCloud Drive copies (30 each), integrity-checked, notifies on failure. Restore drill passed: the iCloud copy booted a server with counts equal to live.

## 2026-12-07: TestFlight takeover

- The app takes over the mvpGym TestFlight listing: bundle ID `io.github.michaelportale.opengym` (from the retired `openGym` app), build 2, `usesNonExemptEncryption: false`. `openGym` is retired; none of its code or data is used.
- The private server moved from the P2 release to `main` (schema v1 to v4) after a `VACUUM INTO` backup.

## 2026-12-06: Owner decisions

- Scopes: an `updateSettings` patch that changes `goalWeight` also needs `body:write`, and one that changes `nutritionTargets` also needs `nutrition:write` (`FIELD_SCOPES`); OpenAPI and MCP tool descriptions say so.
- Undo keeps the restored version's writer: undoing an agent's edit of an agent-written set leaves it unconfirmed and off friend cards; only the owner's own write confirms it. No migration.
- Supplements: a name matching a live supplement (trimmed, case-insensitive) is refused with `409 duplicate_name` in the shared store rules; an undo will not restore a supplement whose name was taken since.
- Drop and burst sets without a usable parent fail with `400 invalid_parent` instead of `row_not_found`; the set schema documents `parentId`.
- Not done: an agent `reason` on mutations needs a new `mutations` column (a migration), held for the owner's decision.

## 2026-12-06: Review fixes for the app PR

- Server: a friend card rebuild no longer fails a push unless SQLite rolled the write back; a failed `ROLLBACK` after SQLite already rolled back no longer replaces the original error; friendship lookups count only `accepted` rows.
- App review round: sign-out survives a failed keychain delete; an overnight finish confirms undone sets; a swap refuses split parent/child links; re-added Triple items size from history; a set deleted under an open editor reports as gone; the import preview and reminders recompute after local edits; the replacement picker excludes the replaced exercise.
- App minors: workouts stamped `Z` count on the device's local day (Today past days, weekly volume); sets and warm-ups added mid-session keep the block's station; a weigh-in edit can be cancelled and a failed remove shows its error; deleting a photo removes its row before its file and survives a failed file delete; a server address that cannot be saved after sign-out says so.

## 2026-12-05: mvpGym app screens

- App UI on the scaffold: theme tokens, UI kit, spoken labels and an own tab navigator; Train (sessions, rest timer and alerts, warm-ups, RIR, supersets, drop-sets, rest-pause, plates, per-side, Focus and List views), Plan (routines, item rules incl. pyramids, schedule, custom exercises, stations), Exercises (search, detail, history, muscle map, stills), Today (next session, weigh-in, coverage, adjust ahead, swaps with reasons), Progress (history, lifts, trends, balance as share of sets, body weight with goal line, weigh-ins, nutrition, measurements, phone-only photos), Settings (diagnostics, export, squawks, agent tokens and review, sessions, reminders, CSV import with remap).
- Settings gain `goalWeight` (D17), stored in `users.preferences`; tokens without `body:read` pull it as null.
- `GET /v1/exercise-images/:id/:n` and `npm run stills` serve verified exercise stills to signed-in clients.
- Not yet done: the HealthKit bridge, standards-based balance scoring (D20 needs cited research), the launch screen (needs `expo-splash-screen`), image share of the friend card, and device acceptance.

## 2026-12-05: Friends and share card (F13)

- Schema v4 (contract v3 content): `friendships`, `friend_cards` and `friend_codes`. Routes `POST /v1/friends/codes`, `POST /v1/friends/accept`, `DELETE /v1/friends/:id` and `GET /v1/friends/cards`, for owner sessions only; agent tokens get no friends access. Codes are 50-bit, single use, valid 15 minutes and stored as hashes; five wrong codes lock an account out of accepting for 15 minutes.
- `can()` gains `friend_card:read`, the only cross-owner path. The server rebuilds a card after any write or undo that touches workouts, sets or exercises, without warm-ups or unconfirmed implausible agent-written sets (`friendCardWorkouts` in `core/`).
- App: Settings > Friends (your card drawn with react-native-svg and shared as text, make and accept codes, end a friendship) and friend activity on Today.

## 2026-12-05: Review fixes for the roadmap PR

- A token with `body:write` or `nutrition:write` but not the matching read scope gets `result.id: null`, so a day-keyed upsert no longer reveals which days hold rows.
- MCP: tools reject invalid arguments before any network call, a write's receipt survives a failed follow-up pull, and the server instructions ask agents for local-offset timestamps.
- `previewSession` labels linear-progression reps as `routine`.
- App: keychain writes are serialized so a sign-out cannot wipe a later sign-in; an offline sync with queued writes retries with backoff (15 s doubling to 5 min). CI now runs `app/` checks.

## 2026-12-05: mvpGym app scaffold

- New standalone `app/` (Expo SDK 58, exact pins, own lockfile): core runs on Hermes, a SQLite replica passes the core store and replica conformance suites, and an engine host handles login, keychain token and sync status. Login and offline flows are not yet verified on a simulator or device.

## 2026-12-05: MCP server

- New `mcp/` workspace (`@modelcontextprotocol/sdk` 1.32.2, stdio): read tools over an in-memory replica pulled with the agent token, and one write tool per registered mutation, offered only when the token holds its scopes. Writes post to `POST /v1/mutations/:name`; `_meta.mutationId` makes a retry idempotent.
- New pure read projections in `core/`: `previewSession` (the planned session with the source of each number), `muscleBalance` and `listWorkoutSummaries`/`workoutIdsOn`.

## 2026-12-05: Separate body and nutrition read scopes

- Agent tokens need `body:read` or `nutrition:read` to pull those rows; without `nutrition:read` the settings row carries default nutrition targets. `GET /v1/me` reports the bearer's scopes.

## 2026-12-05: Contract v2, session and planning rules

- Schema v2: synced `settings` and `plan` rows (views over `users`), `stations`, per-day `weigh_ins`, `measurements` and `nutrition_days`, and `supplements`; sets gain drop/burst kinds, `parentId`, `side`, `group` and `stationId`; routine items gain `group`, `intensifier`, `stationId` and `pyramid`; progression adds Triple and Greyskull. Old rows still parse.
- Body and nutrition mutations under new `body:write` and `nutrition:write` scopes. Deleting an exercise a live routine uses is refused with `in_use`. No-op removals return a null id.
- Catalogue exercises carry `loadMeans` (`each` for paired dumbbells and kettlebells).
- Pure rule and planning modules in `core/` (see ARCHITECTURE), backed by a science register; owner decisions D1–D34 taken at their recommended defaults.
- The sync simulator and server e2e now race contract-v2 rows across two clients.

## 2026-12-05: Contract v3: agent tokens, revert, audit, session renewal

- Schema v3: `api_tokens`, mutation attribution (`actor_kind`, `token_id`, `applied_at`, `reverted_at`), `mutation_effects` before-values, `audit_events`, `users.disabled_at`, `sessions.last_used_at`, and an empty `whoop_tokens` vault.
- Scoped agent tokens with a fixed scope list; deleting workouts and sets needs `workouts:delete` (D26). Tokens never manage tokens, sessions or passkeys and get no WHOOP scope (D21).
- Owner review and revert of agent mutations through the change feed (D25); sessions list and revoke routes; self-only audit route.
- Sessions in use renew to 30 days when under 15 remain. Operator CLI `scripts/gym-admin.ts` replaces an admin screen (D27). Passkeys stay off (D28).

## 2026-12-04: Account switching and backup recovery

- Bound each sync run to one login and rejected stale responses after an account switch.
- Added a server history ID to sync pulls, push receipts and invalid-cursor responses. Replicas rebuild after server restart or backup restoration and retain unacknowledged local work. The nightly backup is the recovery point.

## 2026-12-01: Client kernel and app-first phase order

- Added the pure client kernel in `core/`: shared store rules, in-memory store, replica overlay, sync engine (ordered chunked push with quarantine and safety brake, paged pull, server-reset recovery), HTTP transport, session planning with fill-forward loads, and a set plausibility check; plus a conformance suite, fake server, seeded simulator and `scripts/gym.ts smoke`.
- Phases renumbered: P3 iPhone app, P4 scoped tokens and MCP, P5 friends (optional). Decided (owner-approved spec): the iPhone app (mvpGym) comes before agent tokens and MCP; friends become optional; public deployment and demo are dropped; `app/` will be a standalone Expo package, not a root workspace. v1 non-goals are unchanged.
- Recorded a known limitation: server restore detection relies on `invalid_cursor` only.

## 2026-12-01: P2 server implemented

- Added `server/` password sessions with scrypt, opt-in passkeys (stateless login challenges, discoverable credentials) and account provisioning with private SQLite files.
- Added SQLite migration, owner-scoped push/pull sync with idempotent mutation receipts, atomic batches of up to 100, tombstones for archived rows, and OpenAPI generated from the runtime Zod schemas.
- Defined shared training mutations in `core/` (mutation descriptor, friend card timestamp fix) so the API and later MCP use one write path.
- Bounded JSON request bodies, added loopback binding for private hosting (Tailscale Serve), and serialized test files that exercise password hashing. The P2 plan was completed and removed from the repo.
- Recorded private/proprietary ownership and the independent-of-`openGym` decision; merged as PR #3 (PR #2 carried the private P1 domain).

## 2026-11-28: P1 domain logic

- Added routine and progression rule types with validation, linear and double progression recommendations.
- Added personal records and the friend card projection; added workout routine link, finished check and chronological ordering.

## 2026-11-19: Docs clarified

- Architecture doc now states what exists today versus what is still planned, including that the public API is planned.

## 2026-11-18: Foundation

- Architecture draft, npm workspaces, strict TypeScript, Biome, Vitest and CI.
- `core/`: kg/lb units with increment rounding, UUIDv7 ids, exercise types and a catalogue built from free-exercise-db, set/workout types with entered-unit loads, estimated 1RM (Epley, Brzycki). `server/`: health endpoint over node:http with a SQLite handle. Merged as PR #1.
