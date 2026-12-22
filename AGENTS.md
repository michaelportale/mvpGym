# Agent rules

These apply to every agent, local or cloud. Keep this file under 40 lines; it is rules, not notes.

## Where things go

- `.work/` = scrap: brainstorms, session notes, drafts. Git-ignored; it lives and dies with the session. This overrides any skill's default, including `docs/superpowers/`.
- `docs/` = real docs: `ARCHITECTURE.md`, `CHANGELOG.md` (dated, append-only history of progress and decisions), `docs/adr/`. Update them when work lands.
- `docs/plans/` = committed plans and handoffs meant for the next session or another agent. Dated filenames (`YYYY-MM-DD-topic.md`). Delete or move to `docs/adr/` once done.
- Commit shared agent files (`CLAUDE.md`, the repo-root `.claude/`). Never commit personal or machine files: `CLAUDE.local.md`, `.claude/settings.local.json`, `.claude/worktrees/`, `.claude/launch.json`, or other tools' run state (`.superpowers/`, caches). Shared tool config is committed: `.codex/config.toml`, `.serena/project.yml`, and Impeccable's `config.json`, `design.json` and `surfaces/`.

## Privacy

- Never commit personal information: real names, emails, phone numbers, account or league IDs, friends' names, transcripts, health data, or absolute home-folder paths. Use placeholders and synthetic fixtures.
- Never commit secrets. Read them from the environment; keep `.env*` out of git.
- Commit as a GitHub noreply address, never a personal email.
- Commits are privacy-checked (secrets, personal denylist, docs paths). If a check fails, fix the content; never bypass it.

## This project

- Build/test: `npm install`, then `npm run check` (typecheck + lint + test; Node 24 per `.nvmrc`). Single test: `npx vitest run core/src/units.test.ts`. Format: `npm run format` (Biome). App: `npm --prefix app run check`.
- Hooks (`.claude/settings.json`): Biome formats each edited file; on stop, `.claude/hooks/stop-checks.sh` typechecks the touched parts and runs `vitest related`. Exit 2 means fix it before you stop. Run `npm run check` before a PR. Stage with `git add -- <paths>`, `-A`, `-u` or `.`; other `git add` forms prompt.
- Layout: `core/` pure domain logic (no I/O, no `node:*`, export via `core/src/index.ts`, sibling `*.test.ts`); `server/` node:http + node:sqlite API; `scripts/` tooling; `mcp/` stdio MCP server over the HTTP API (never imports `node:sqlite`/`node:fs`). `app/` standalone Expo app (`cd app && npm run check`). Design: `docs/ARCHITECTURE.md`.
- Client kernel in `core/`: `createSyncEngine` (`sync-engine.ts`), `replica.ts`, `store-rules.ts`; `planSession` (`session-plan.ts`), `checkSet` (`plausibility.ts`). Check before adding new sync/planning code.
- All writes go through one validated `defineMutation` definition shared by app, OpenAPI and MCP. Never hand-edit `core/src/catalogue.json` (use `npm run catalogue`).
- TS is strict with `erasableSyntaxOnly`: relative imports end in `.ts`; no enums, namespaces or parameter properties. Never copy code or data from `openGym`.
- Ask before adding dependencies (version must be >= 7 days old) or changing CI, public contracts or migrations. Commit subjects: `area: lowercase summary`.
