// Squawk notes and diagnostic exports are free text the owner may paste into. Anything that looks
// like a credential is removed before it leaves the phone.

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

const RULES: readonly [RegExp, (match: string, ...groups: string[]) => string][] = [
  [/gnt_[A-Za-z0-9_-]+/g, () => '[removed]'],
  [/\bBearer\s+\S+/gi, () => 'Bearer [removed]'],
  [
    /\b(password|passcode|pwd|secret|token)(\s*[:=]\s*)\S+/gi,
    (_m, key, sep) => `${key}${sep}[removed]`,
  ],
  // A long unbroken base64url run, such as a session token (43 characters); ids are kept.
  [
    /(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{32,}(?![A-Za-z0-9_-])/g,
    (match) => (UUID.test(match) ? match : '[removed]'),
  ],
]

export function redactSecrets(text: string): string {
  return RULES.reduce((out, [pattern, replace]) => out.replace(pattern, replace), text)
}
