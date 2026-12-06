import { createMemoryStore } from './memory-store.ts'
import { createTrainingTx } from './store-rules.ts'
import { storeConformance } from './testing/store-conformance.ts'

storeConformance('memory', () => {
  const store = createMemoryStore({
    settings: { id: '019adc00-0000-7000-8000-000000000999', displayName: 'Tester', unit: 'kg' },
    plan: { id: '019adc00-0000-7000-8000-000000000999' },
  })
  return { tx: createTrainingTx(store, '2026-11-30T12:00:00Z'), list: (table) => store.list(table) }
})
