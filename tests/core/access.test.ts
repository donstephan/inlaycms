import { ACCESS_LEVELS, allows, isAccessLevel, MAX_VIA, storedAccess, viaName } from '../../src/core/auth/access.js'

describe('access levels', () => {
  it('knows the three levels', () => {
    expect(ACCESS_LEVELS).toEqual(['read', 'drafts', 'full'])
    expect(isAccessLevel('drafts')).toBe(true)
    expect(isAccessLevel('admin')).toBe(false)
    expect(isAccessLevel(undefined)).toBe(false)
  })

  it('reads a stored level', () => {
    expect(storedAccess(undefined)).toBe('full')
    expect(storedAccess(null)).toBe('full')
    expect(storedAccess('drafts')).toBe('drafts')
    expect(storedAccess('admin')).toBe('read')
    expect(storedAccess(3)).toBe('read')
  })

  it('orders the levels', () => {
    expect(allows('full', 'drafts')).toBe(true)
    expect(allows('drafts', 'drafts')).toBe(true)
    expect(allows('drafts', 'full')).toBe(false)
    expect(allows('read', 'drafts')).toBe(false)
    expect(allows('read', 'read')).toBe(true)
  })
})

describe('viaName', () => {
  it('keeps an ordinary name', () => {
    expect(viaName('Claude', 'client-1')).toBe('Claude')
    expect(viaName('Café ☕ Bot', 'client-1')).toBe('Café ☕ Bot')
  })

  it('drops bidirectional formatting, so a name cannot reorder what follows it', () => {
    expect(viaName('Claude‮txt.exe', 'client-1')).toBe('Claudetxt.exe')
    expect(viaName('⁦A⁩‏', 'client-1')).toBe('A')
  })

  it('turns control characters into spaces and collapses whitespace', () => {
    expect(viaName('  Claude\n\tby\u0000 \u0085 Anthropic  ', 'client-1')).toBe('Claude by Anthropic')
  })

  it('caps a long name', () => {
    const name = viaName('x'.repeat(10_000), 'client-1')
    expect(name).toBe('x'.repeat(MAX_VIA))
    expect(MAX_VIA).toBe(64)
    expect(viaName(`${'a'.repeat(63)}😀😀`, 'client-1')).toBe(`${'a'.repeat(63)}😀`)
  })

  it('falls back when nothing is left', () => {
    expect(viaName('', 'client-1')).toBe('client-1')
    expect(viaName(null, 'client-1')).toBe('client-1')
    expect(viaName(' ‮\u0007 ', 'key-1')).toBe('key-1')
  })
})
