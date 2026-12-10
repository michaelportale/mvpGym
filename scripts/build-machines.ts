// Converts the machine research sheet into core/src/machine-catalogue.json (`npm run machines`).
// The sheet (scripts/data/07-machines.csv) is committed source data: makers, models and the
// manufacturers' own pages, nothing personal. The JSON is the generated result and is never
// edited by hand. Pulley ratios, stack sizes, start resistance and source links stay in the
// sheet: nothing in the app reads them yet.
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { parseCsvRows } from '../core/src/import/csv.ts'
import type {
  MachineArms,
  MachineLabelMeans,
  MachineLoadType,
  MachineModel,
} from '../core/src/machine-catalogue.ts'

const SOURCE = new URL('./data/07-machines.csv', import.meta.url)
const SOURCE_SHA256 = '821e6a75bab462809a893db2d8586c9ff0b6577017ad4b0a7c1f50837a0ed3f8'
const EXPECTED_COUNT = 447
const OUTPUT = new URL('../core/src/machine-catalogue.json', import.meta.url)

const COLUMNS = [
  'brand',
  'line',
  'model_name',
  'model_code',
  'movement_family',
  'load_type',
  'arms',
  'stacks',
  'label_semantics',
] as const
type Raw = Record<(typeof COLUMNS)[number], string>

const slug = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')

/** "Nautilus (Core Health & Fitness)" is the maker "Nautilus". */
const brandOf = (raw: string) => raw.replace(/\s*\(.*\)$/, '').trim()

/** A placeholder such as "(see brochure)" is not a model code. */
const codeOf = (raw: string) => (raw === '' || raw.startsWith('(') ? null : raw)

function armsOf(raw: string): MachineArms {
  const text = raw.toLowerCase()
  if (text.startsWith('independent')) return 'independent'
  if (text.startsWith('linked') || text.startsWith('single stack') || text.startsWith('dual axis'))
    return 'linked'
  // Empty, "not stated", ambiguous specs and arms the user can switch.
  return 'unknown'
}

function loadTypeOf(raw: Raw): MachineLoadType {
  const text = raw.load_type.toLowerCase()
  if (text.includes('smith')) return 'smith'
  if (text.startsWith('plate-loaded')) return 'plates'
  if (text.includes('dual stack') || raw.stacks === '2') return 'dualStack'
  if (text.includes('stack') || text === 'cable') return 'stack'
  throw new Error(`unknown load type: ${raw.load_type}`)
}

function labelMeansOf(raw: string): MachineLabelMeans {
  if (raw.startsWith('plates + bar')) return 'platesAndBar'
  if (raw.startsWith('plates_on_machine')) return 'plates'
  if (raw.startsWith('stack_selected per arm')) return 'stackPerArm'
  // Every other note describes a cable whose handle load differs from the stack number.
  if (/ratio|effective|at (each |the )?handle/i.test(raw)) return 'stackGeared'
  if (raw.startsWith('stack_selected')) return 'stack'
  throw new Error(`unknown label meaning: ${raw}`)
}

function modelOf(raw: Raw): MachineModel {
  const brand = brandOf(raw.brand)
  const code = codeOf(raw.model_code)
  return {
    id: `${slug(brand)}:${slug(code ?? raw.model_name)}`,
    brand,
    line: raw.line,
    model: raw.model_name,
    code,
    family: raw.movement_family,
    arms: armsOf(raw.arms),
    loadType: loadTypeOf(raw),
    labelMeans: labelMeansOf(raw.label_semantics),
  }
}

const body = readFileSync(SOURCE)
const sha256 = createHash('sha256').update(body).digest('hex')
console.log(`source sha256: ${sha256}`)
if (sha256 !== SOURCE_SHA256) throw new Error(`sha256 mismatch, expected ${SOURCE_SHA256}`)

const [header, ...lines] = parseCsvRows(body.toString('utf8'))
if (header === undefined) throw new Error('empty sheet')
const indexOf = (column: string) => {
  const index = header.indexOf(column)
  if (index < 0) throw new Error(`missing column ${column}`)
  return index
}
const indexes = COLUMNS.map((column) => [column, indexOf(column)] as const)
const models = lines
  .filter((cells) => cells.some((cell) => cell.trim() !== ''))
  .map((cells) =>
    modelOf(
      Object.fromEntries(indexes.map(([column, i]) => [column, (cells[i] ?? '').trim()])) as Raw,
    ),
  )
  .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))

if (models.length !== EXPECTED_COUNT)
  throw new Error(`expected ${EXPECTED_COUNT} models, got ${models.length}`)
const ids = new Set(models.map((model) => model.id))
if (ids.size !== models.length) throw new Error('two models share an id')
for (const model of models)
  if (model.model === '' || model.brand === '' || model.line === '' || model.family === '')
    throw new Error(`incomplete model ${model.id}`)

writeFileSync(OUTPUT, `${JSON.stringify(models, null, 2)}\n`)
console.log(`wrote ${models.length} machine models`)
