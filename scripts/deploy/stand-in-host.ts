// A stand-in for the private host, for tests that run the scripts in this folder for real: a
// temporary HOME holding the server's launchd plist and secrets.env, and a bin/ folder (first on
// PATH) with the tools a Linux machine lacks. Nothing here can reach a real host.
import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

export const REPO = fileURLToPath(new URL('../..', import.meta.url)).replace(/\/$/, '')
const hasZsh = spawnSync('zsh', ['-c', 'exit 0']).status === 0
/**
 * CI installs zsh for these tests. There they run whatever happens, so a missing zsh fails them
 * instead of skipping them unseen.
 */
export const skipWithoutZsh = !hasZsh && !process.env.CI
const REAL_PLISTBUDDY = '/usr/libexec/PlistBuddy'

/**
 * `PlistBuddy -c 'Print :A:B' file`, for machines without it: strings in nested dicts and arrays.
 * `Set :A:B value` changes a string that is there.
 */
const FAKE_PLISTBUDDY = `
const [, , , command, file] = process.argv
const [, verb, path, , given] = /^(Print|Set) :([^ ]*)( (.*))?$/.exec(command)
const keys = path.split(':')
const tokens = require('node:fs').readFileSync(file, 'utf8')
  .match(/<(key|string)>[^<]*<\\/\\1>|<\\/?(dict|array)>/g)
let at = 0
const text = (t) => t.replace(/<[^>]+>/g, '')
  .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&')
function value() {
  const t = tokens[at++]
  if (t === '<dict>') {
    const dict = {}
    while (tokens[at] !== '</dict>') { const key = text(tokens[at++]); dict[key] = value() }
    at++
    return dict
  }
  if (t === '<array>') {
    const list = []
    while (tokens[at] !== '</array>') list.push(value())
    at++
    return list
  }
  return text(t)
}
const root = value()
let found = root
if (verb === 'Set') {
  for (const key of keys.slice(0, -1)) found = found[key]
  found[keys.at(-1)] = given
  const esc = (t) => t.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  const xml = (v) => typeof v === 'string' ? '<string>' + esc(v) + '</string>'
    : Array.isArray(v) ? '<array>' + v.map(xml).join('') + '</array>'
    : '<dict>' + Object.entries(v).map(([k, x]) => '<key>' + esc(k) + '</key>' + xml(x)).join('') + '</dict>'
  require('node:fs').writeFileSync(file, '<plist version="1.0">' + xml(root) + '</plist>')
  process.exit(0)
}
for (const key of keys) found = found?.[key]
if (typeof found !== 'string') { console.error('Print: Entry, ":' + keys.join(':') + '", Does Not Exist'); process.exit(1) }
console.log(found)
`

const xml = (text: string) =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

export interface StandInHost {
  dir: string
  home: string
  /** The host's gym-next folder: ~/Library/Application Support/gym-next. */
  gymNext: string
  /** PATH and HOME for a script run on this host, and PLISTBUDDY where the real one is absent. */
  env: Record<string, string>
  /**
   * The server's launchd agent, as deploy-server.sh leaves it: this repository is the running
   * release. `program` replaces the release's run-server.sh in the program slot.
   */
  writePlist(agent: {
    env?: Record<string, string>
    workingDirectory?: string
    program?: string
  }): void
  /** The host's secrets.env, which run-server.sh loads for the server. */
  writeSecrets(text: string, mode?: number): void
  remove(): void
}

export function createStandInHost(prefix: string): StandInHost {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  const home = join(dir, 'home')
  const gymNext = join(home, 'Library/Application Support/gym-next')
  for (const folder of [join(dir, 'bin'), join(home, 'Library/LaunchAgents'), gymNext])
    mkdirSync(folder, { recursive: true })
  writeFileSync(join(dir, 'bin/fake-plistbuddy.cjs'), FAKE_PLISTBUDDY)
  writeFileSync(
    join(dir, 'bin/PlistBuddy'),
    `#!/bin/sh\nexec '${process.execPath}' '${join(dir, 'bin/fake-plistbuddy.cjs')}' "$@"\n`,
    { mode: 0o755 },
  )
  if (process.platform !== 'darwin')
    // run-server.sh asks BSD stat for the file mode; GNU stat spells that differently.
    writeFileSync(
      join(dir, 'bin/stat'),
      `#!/bin/sh\nif [ "$1" = -f ] && [ "$2" = %Lp ]; then exec /usr/bin/stat -c %a "$3"; fi\nexec /usr/bin/stat "$@"\n`,
      { mode: 0o755 },
    )
  return {
    dir,
    home,
    gymNext,
    env: {
      PATH: `${join(dir, 'bin')}:${process.env.PATH}`,
      HOME: home,
      ...(existsSync(REAL_PLISTBUDDY) ? {} : { PLISTBUDDY: join(dir, 'bin/PlistBuddy') }),
    },
    writePlist(agent) {
      const env = { GYM_NEXT_NODE: process.execPath, PORT: '3000', ...agent.env }
      const entries = Object.entries(env)
        .map(([key, value]) => `<key>${key}</key><string>${xml(value)}</string>`)
        .join('')
      const wd = agent.workingDirectory
        ? `<key>WorkingDirectory</key><string>${xml(agent.workingDirectory)}</string>`
        : ''
      writeFileSync(
        join(home, 'Library/LaunchAgents/dev.gym-next.server.plist'),
        `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
<key>Label</key><string>dev.gym-next.server</string>
<key>ProgramArguments</key><array>
<string>${xml(agent.program ?? join(REPO, 'scripts/deploy/run-server.sh'))}</string>
<string>${xml(join(REPO, 'server/src/main.ts'))}</string>
</array>
<key>EnvironmentVariables</key><dict>${entries}</dict>
${wd}
</dict></plist>
`,
      )
    },
    writeSecrets(text, mode = 0o600) {
      const file = join(gymNext, 'secrets.env')
      writeFileSync(file, text)
      chmodSync(file, mode)
    },
    remove: () => rmSync(dir, { recursive: true, force: true }),
  }
}

/**
 * A stand-in for `gh api` on this repository's deployments, kept in `<dir>/deployments.json`, newest
 * first. Answers go through the real jq, as gh's own --jq would. STAND_IN_GH_DOWN makes it fail.
 */
export function writeFakeGh(dir: string): void {
  writeFileSync(
    join(dir, 'bin/fake-gh.cjs'),
    `
const fs = require('node:fs')
const { spawnSync } = require('node:child_process')
const file = ${JSON.stringify(join(dir, 'deployments.json'))}
if (process.env.STAND_IN_GH_DOWN) { console.error('gh: could not connect'); process.exit(1) }
if (process.env.GH_TOKEN) fs.appendFileSync(file.replace('deployments.json', 'gh-token'), process.env.GH_TOKEN + '\\n')
const args = process.argv.slice(2)
const all = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')) : []
const path = args.find((a) => a.startsWith('repos/'))
const post = args.includes('POST')
const body = post ? JSON.parse(fs.readFileSync(0, 'utf8')) : null
const [, id] = /deployments\\/(\\d+)\\/statuses/.exec(path) ?? []
let answer
if (id) {
  const found = all.find((d) => d.id === Number(id))
  if (post) found.statuses.unshift({ state: body.state })
  answer = post ? found.statuses[0] : found.statuses
} else if (post) {
  answer = { id: all.length + 1, sha: body.ref, environment: body.environment, statuses: [] }
  all.unshift(answer)
} else {
  if (!path.includes('environment=server')) throw new Error('unexpected ' + path)
  answer = all.slice(0, 1)
}
fs.writeFileSync(file, JSON.stringify(all))
const jq = args[args.indexOf('--jq') + 1]
process.stdout.write(args.includes('--jq')
  ? spawnSync('jq', ['-r', jq], { input: JSON.stringify(answer), encoding: 'utf8' }).stdout
  : JSON.stringify(answer))
`,
  )
  writeFileSync(
    join(dir, 'bin/gh'),
    `#!/bin/sh\nexec '${process.execPath}' '${join(dir, 'bin/fake-gh.cjs')}' "$@"\n`,
    { mode: 0o755 },
  )
}
