import { describe, expect, it } from 'vitest'
import { redactSecrets } from './redact.ts'

describe('redactSecrets', () => {
  it('removes agent tokens, bearer headers, session-token-like strings and passwords', () => {
    const session = 'Q2hhbmdlIG1lIGJlZm9yZSB1c2UgdGhpcyBpcyBub3QgcmVhbA'
    const text = [
      'pasted gnt_AbCdEf0123456789_-xyz by mistake',
      'authorization: Bearer abc.def-123',
      `token ${session}`,
      'password: hunter22',
      'Password=letmein',
    ].join('\n')
    const out = redactSecrets(text)
    expect(out).not.toContain('gnt_AbCd')
    expect(out).not.toContain('abc.def-123')
    expect(out).not.toContain(session)
    expect(out).not.toContain('hunter22')
    expect(out).not.toContain('letmein')
    expect(out).toContain('[removed]')
  })

  it('leaves ordinary notes, ids and numbers alone', () => {
    const text = 'Bench 100 kg × 5 felt heavy; workout 019adc00-0000-7000-8000-000000000001'
    expect(redactSecrets(text)).toBe(text)
  })
})
