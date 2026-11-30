export const ACCESS_LEVELS = ['read', 'drafts', 'full'] as const
export type AccessLevel = (typeof ACCESS_LEVELS)[number]

/** The levels as offered to a user, most first: Everything, Drafts only, Read only. */
export const ACCESS_CHOICES = ['full', 'drafts', 'read'] as const satisfies readonly AccessLevel[]

export function isAccessLevel(value: unknown): value is AccessLevel {
  return typeof value === 'string' && (ACCESS_LEVELS as readonly string[]).includes(value)
}

/** `null` or `undefined` is `'full'` (from before levels existed); anything else unrecognized is `'read'`. */
export function storedAccess(value: unknown): AccessLevel {
  if (value === null || value === undefined) return 'full'
  return isAccessLevel(value) ? value : 'read'
}

/** The longest name recorded as the one who made a change. */
export const MAX_VIA = 64

/**
 * A name an assistant or key chose for itself, made safe to show beside a change: no control characters, no
 * bidirectional formatting that could reorder the text around it, whitespace collapsed, at most `MAX_VIA`
 * characters. `fallback` (a client or key id) when nothing is left.
 */
export function viaName(name: string | null | undefined, fallback: string): string {
  const cleaned = (name ?? '')
    .replace(/\p{Cc}/gu, ' ')
    .replace(/[؜‎‏‪-‮⁦-⁩]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const capped = Array.from(cleaned).slice(0, MAX_VIA).join('').trimEnd()
  return capped === '' ? fallback : capped
}

/** Whether a caller at `level` may use something that needs `needed`. */
export function allows(level: AccessLevel, needed: AccessLevel): boolean {
  return ACCESS_LEVELS.indexOf(level) >= ACCESS_LEVELS.indexOf(needed)
}
