import { png } from '../fixtures/media.js'
import { makeApp } from '../helpers/app.js'

const stat = vi.hoisted(() => ({ paths: [] as string[] }))

vi.mock('node:fs/promises', async (importOriginal) => {
  const fs = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...fs,
    stat: (...args: Parameters<typeof fs.stat>) => {
      stat.paths.push(String(args[0]))
      return fs.stat(...args)
    },
  }
})

describe('media variant', () => {
  it('answers a matching If-None-Match with 304 without reading the file size', async () => {
    const { app, core, owner } = await makeApp()
    const { media } = await core.addMedia({ data: await png(800, 400), filename: 'team.png' }, owner)
    const url = `/media/${media.id}/640.webp`
    const first = await app.inject({ url })
    expect(first.statusCode).toBe(200)
    expect(stat.paths.filter((p) => p.endsWith('640.webp'))).toHaveLength(1)
    stat.paths.length = 0
    const again = await app.inject({ url, headers: { 'if-none-match': String(first.headers.etag) } })
    expect(again.statusCode).toBe(304)
    expect(stat.paths.filter((p) => p.endsWith('640.webp'))).toEqual([])
    await app.close()
  })
})
