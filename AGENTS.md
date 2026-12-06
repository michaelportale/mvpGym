# Agent rules

These apply to every agent, local or cloud. Keep this file under 40 lines; it is rules, not notes.

## Where things go

- Plans, specs, handoffs, ideation, reviews and other working notes go in `.work/` (git-ignored). This overrides any skill's default, including `docs/superpowers/`. Never put them in `docs/` or the repo root.
- `docs/` holds only `ARCHITECTURE.md`, `CHANGELOG.md` (dated, append-only history of progress and decisions) and `adr/` where it exists. Update them when work lands; add nothing else to `docs/` unless asked.
- Never commit agent state or rule files other than this one: `CLAUDE.md`, `.claude/`, `.codex/`, `.serena/`, `.impeccable/`, `.superpowers/`, `.agents/`.

## Privacy

- Never commit personal information: real names, emails, phone numbers, account or league IDs, friends' names, transcripts, health data, or absolute home-folder paths. Use placeholders and synthetic fixtures.
- Never commit secrets. Read them from the environment; keep `.env*` out of git.
- Commit as a GitHub noreply address, never a personal email.
- Commits are privacy-checked (secrets, personal denylist, docs paths). If a check fails, fix the content; never bypass it.

## This project

- Build/test: `npm install`, then `npm run check` (typecheck + lint + test; Node 24 per `.nvmrc`). Single test: `npx vitest run core/src/units.test.ts`. Format: `npm run format` (Biome).
- Layout: `core/` pure domain logic (no I/O, no `node:*`, export via `core/src/index.ts`, sibling `*.test.ts`); `server/` node:http + node:sqlite API; `scripts/` tooling; `mcp/` stdio MCP server over the HTTP API (never imports `node:sqlite`/`node:fs`). `app/` standalone Expo app (`cd app && npm run check`). Design: `docs/ARCHITECTURE.md`.
- Client kernel in `core/`: `createSyncEngine` (`sync-engine.ts`), `replica.ts`, `store-rules.ts`; `planSession` (`session-plan.ts`), `checkSet` (`plausibility.ts`). Check before adding new sync/planning code.
- All writes go through one validated `defineMutation` definition shared by app, OpenAPI and MCP. Never hand-edit `core/src/catalogue.json` (use `npm run catalogue`).
- TS is strict with `erasableSyntaxOnly`: relative imports end in `.ts`; no enums, namespaces or parameter properties. Never copy code or data from `openGym`.
- Ask before adding dependencies (version must be >= 7 days old) or changing CI, public contracts or migrations. Commit subjects: `area: lowercase summary`.
