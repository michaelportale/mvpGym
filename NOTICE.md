# Notice

`core/src/catalogue.json` is derived from [yuhonas/free-exercise-db](https://github.com/yuhonas/free-exercise-db),
released under the Unlicense (public domain).

- Pinned commit: `f00c92c7dcf1216a928a52c3706c7ce8e2f71ed5`
- Source file: https://raw.githubusercontent.com/yuhonas/free-exercise-db/f00c92c7dcf1216a928a52c3706c7ce8e2f71ed5/dist/exercises.json
- Regenerate with `npm run catalogue` (`scripts/build-catalogue.ts` verifies the source SHA-256).

The exercise stills served by the server come from the same repository at the same commit. They
are not committed: `npm run stills` (`scripts/fetch-stills.ts`) downloads them into the server's
data directory and checks each against `scripts/stills.sha256.json`.
