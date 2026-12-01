import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Fastify from 'fastify'
import { AnalyticsCounter, isBot, isInlayPath, MAX_FAILED_FLUSHES, pagePath, registerAnalytics, skipAnalytics } from '../../src/adapters/site/analytics.js'
import { inlay } from '../../src/adapters/site/plugin.js'
import { DEFAULT_RETENTION } from '../../src/core/analytics/ranges.js'
import type { Core } from '../../src/core/core.js'
import type { AnalyticsBatch } from '../../src/core/types.js'
import { openDatabase } from '../../src/core/db/connection.js'
import { png } from '../fixtures/media.js'
import { appOptions, makeApp, type MakeAppOptions } from '../helpers/app.js'

const BROWSER = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:120.0) Gecko/20100101 Firefox/120.0'

describe('helpers', () => {
  it('knows Inlay paths', () => {
    for (const p of ['/_inlay', '/_inlay/health', '/admin', '/admin/x', '/api/auth/x', '/mcp', '/.well-known/x']) expect(isInlayPath(p)).toBe(true)
    for (const p of ['/', '/administrator', '/blog', '/media/abc']) expect(isInlayPath(p)).toBe(false)
  })

  it('spots bots', () => {
    for (const ua of ['Googlebot/2.1', 'Mozilla/5.0 (compatible; bingbot/2.0)', 'curl/8.4.0', 'python-requests/2.31', '', undefined]) expect(isBot(ua)).toBe(true)
    expect(isBot('Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15')).toBe(false)
    expect(isBot(BROWSER)).toBe(false)
  })

  it('cuts the page path', () => {
    expect(pagePath('/blog?utm=x#top')).toBe('/blog')
    expect(pagePath('/blog#top?x')).toBe('/blog')
    expect(pagePath('/' + 'a'.repeat(300))).toHaveLength(200)
  })
})

describe('AnalyticsCounter', () => {
  const at = new Date('2026-03-10T15:30:00Z')

  it('counts into the hour and the day', () => {
    const counter = new AnalyticsCounter()
    counter.add({ at, status: 200, bytes: 100, page: '/a' })
    counter.add({ at, status: 200, bytes: 100, page: '/a' })
    const batch = counter.take()
    expect(batch.traffic).toEqual([
      { period: 'hour', bucket: '2026-03-10T15', status: 200, requests: 2, bytes: 200 },
      { period: 'day', bucket: '2026-03-10', status: 200, requests: 2, bytes: 200 },
    ])
    expect(batch.pages).toEqual([
      { period: 'hour', bucket: '2026-03-10T15', path: '/a', requests: 2 },
      { period: 'day', bucket: '2026-03-10', path: '/a', requests: 2 },
    ])
  })

  it('stops taking new paths past the cap but keeps counting totals', () => {
    const counter = new AnalyticsCounter(2)
    for (const page of ['/a', '/b', '/c', '/a']) counter.add({ at, status: 200, bytes: 0, page })
    const batch = counter.take()
    const day = batch.pages.filter((p) => p.period === 'day')
    expect(day.map((p) => p.path).sort()).toEqual(['/a', '/b'])
    expect(day.find((p) => p.path === '/a')?.requests).toBe(2)
    expect(batch.traffic.find((r) => r.period === 'day')?.requests).toBe(4)
  })

  it('empties on take and adds a batch back with putBack', () => {
    const counter = new AnalyticsCounter(1)
    counter.add({ at, status: 404, bytes: 10, page: null })
    counter.add({ at, status: 200, bytes: 5, page: '/a' })
    const first = counter.take()
    expect(counter.take()).toEqual({ traffic: [], pages: [] })
    counter.add({ at, status: 200, bytes: 5, page: '/b' })
    counter.putBack(first)
    const again = counter.take()
    const day = again.traffic.filter((r) => r.period === 'day')
    expect(day.find((r) => r.status === 200)).toMatchObject({ requests: 2, bytes: 10 })
    expect(day.find((r) => r.status === 404)).toMatchObject({ requests: 1, bytes: 10 })
    // The cap of one holds for a batch put back too: '/b' came first, so '/a' is dropped (its totals still count).
    expect(again.pages.filter((p) => p.period === 'day').map((p) => p.path)).toEqual(['/b'])
  })
})

describe('registerAnalytics flush failure', () => {
  it('puts the counts back so the next flush saves them once', async () => {
    const saved: AnalyticsBatch[] = []
    let failed = false
    const core = {
      recordAnalytics: async (batch: AnalyticsBatch) => {
        if (!failed && batch.traffic.length > 0) {
          failed = true
          throw new Error('disk full')
        }
        saved.push(batch)
      },
    } as unknown as Core
    const errors: unknown[] = []
    const app = Fastify()
    const analytics = registerAnalytics(app, { core, now: () => new Date('2026-03-10T15:30:00Z'), retention: DEFAULT_RETENTION, onError: (e) => errors.push(e), onDropped: () => {} })
    app.get('/', async (_request, reply) => reply.type('text/html').send('<p>hi</p>'))
    await app.ready()
    await app.inject({ url: '/', headers: { 'user-agent': BROWSER } })
    await analytics.stop()
    expect(errors).toHaveLength(1)
    expect(saved.flatMap((b) => b.traffic)).toEqual([])
    await analytics.stop()
    await app.close()
    const day = saved.flatMap((b) => b.traffic).filter((r) => r.period === 'day')
    expect(day).toMatchObject([{ status: 200, requests: 1 }])
    expect(saved.flatMap((b) => b.pages).filter((p) => p.period === 'day')).toMatchObject([{ path: '/', requests: 1 }])
  })

  it('passes the time of the last successful save, and none on the first', async () => {
    const seen: (Date | undefined)[] = []
    let fail = false
    const core = {
      recordAnalytics: async (_batch: AnalyticsBatch, opts: { lastSaved?: Date }) => {
        seen.push(opts.lastSaved)
        if (fail) throw new Error('disk full')
      },
    } as unknown as Core
    let at = new Date('2026-03-10T15:00:00Z')
    const app = Fastify()
    const analytics = registerAnalytics(app, { core, now: () => at, retention: DEFAULT_RETENTION, onError: () => {}, onDropped: () => {} })
    await app.ready()
    at = new Date('2026-03-10T15:01:00Z')
    fail = true
    await analytics.stop()
    at = new Date('2026-03-10T15:02:00Z')
    fail = false
    await analytics.stop()
    at = new Date('2026-03-10T15:03:00Z')
    await analytics.stop()
    await app.close()
    expect(seen).toEqual([
      undefined,
      new Date('2026-03-10T15:00:00Z'),
      new Date('2026-03-10T15:00:00Z'),
      new Date('2026-03-10T15:02:00Z'),
    ])
  })

  it('drops the unsaved counts after an hour of failed saves', async () => {
    const saved: AnalyticsBatch[] = []
    let failing = true
    const core = {
      // The empty save when the app becomes ready succeeds, so the failures counted start with the request's batch.
      recordAnalytics: async (batch: AnalyticsBatch) => {
        if (failing && batch.traffic.length > 0) throw new Error('disk full')
        saved.push(batch)
      },
    } as unknown as Core
    let dropped = 0
    const app = Fastify()
    const analytics = registerAnalytics(app, {
      core,
      now: () => new Date('2026-03-10T15:30:00Z'),
      retention: DEFAULT_RETENTION,
      onError: () => {},
      onDropped: () => (dropped += 1),
    })
    app.get('/', async (_request, reply) => reply.type('text/html').send('<p>hi</p>'))
    await app.ready()
    await app.inject({ url: '/', headers: { 'user-agent': BROWSER } })
    await analytics.stop()
    for (let i = 1; i < MAX_FAILED_FLUSHES - 1; i++) await analytics.stop()
    expect(dropped).toBe(0)
    await analytics.stop()
    expect(dropped).toBe(1)
    failing = false
    await analytics.stop()
    await app.close()
    expect(saved.flatMap((b) => b.traffic)).toEqual([])
  })
})

describe('in the site plugin', () => {
  const dirs: string[] = []

  afterEach(async () => {
    await Promise.all(dirs.splice(0).map((d) => rm(d, { recursive: true, force: true })))
  })

  async function dbFile(): Promise<string> {
    const dir = await mkdtemp(join(tmpdir(), 'inlay-analytics-'))
    dirs.push(dir)
    return join(dir, 'site.db')
  }

  async function counted(file: string) {
    const db = openDatabase(file)
    try {
      const traffic = await db.selectFrom('analytics_traffic').selectAll().where('period', '=', 'day').orderBy('status').execute()
      const pages = await db.selectFrom('analytics_pages').selectAll().where('period', '=', 'day').orderBy('path').execute()
      return { traffic, pages }
    } finally {
      await db.destroy()
    }
  }

  async function withApp(opts: MakeAppOptions = {}) {
    const file = await dbFile()
    const made = await makeApp({ db: file, analytics: {}, ...opts })
    return { ...made, file }
  }

  it('counts pages, 404s and bytes, and saves on close', async () => {
    const { app, file } = await withApp()
    const home = await app.inject({ url: '/', headers: { 'user-agent': BROWSER } })
    expect(home.statusCode).toBe(200)
    expect((await app.inject({ url: '/nope', headers: { 'user-agent': BROWSER } })).statusCode).toBe(404)
    await app.close()
    const { traffic, pages } = await counted(file)
    expect(traffic).toHaveLength(2)
    expect(traffic[0]).toMatchObject({ status: 200, requests: 1, bytes: Number(home.headers['content-length']) })
    expect(traffic[0]!.bytes).toBeGreaterThan(0)
    expect(traffic[1]).toMatchObject({ status: 404, requests: 1 })
    expect(pages.map((p) => [p.path, p.requests])).toEqual([['/', 1]])
  })

  it('leaves Inlay paths out, encoded ones too', async () => {
    const { app, file } = await withApp()
    for (const url of ['/_inlay/health', '/admin', '/%61dmin/x', '/mcp']) await app.inject({ url, headers: { 'user-agent': BROWSER } })
    await app.close()
    expect((await counted(file)).traffic).toEqual([])
  })

  it('counts bots in totals but not in pages', async () => {
    const { app, file } = await withApp()
    await app.inject({ url: '/', headers: { 'user-agent': 'Googlebot/2.1' } })
    await app.close()
    const { traffic, pages } = await counted(file)
    expect(traffic).toMatchObject([{ status: 200, requests: 1 }])
    expect(pages).toEqual([])
  })

  it('counts a 304 and a HEAD as no bytes', async () => {
    const { app, file } = await withApp()
    const first = await app.inject({ url: '/', headers: { 'user-agent': BROWSER } })
    const again = await app.inject({ url: '/', headers: { 'user-agent': BROWSER, 'if-none-match': String(first.headers.etag) } })
    expect(again.statusCode).toBe(304)
    const head = await app.inject({ method: 'HEAD', url: '/', headers: { 'user-agent': BROWSER } })
    expect(head.statusCode).toBe(200)
    await app.close()
    const { traffic, pages } = await counted(file)
    expect(traffic).toMatchObject([
      { status: 200, requests: 2, bytes: Number(first.headers['content-length']) },
      { status: 304, requests: 1, bytes: 0 },
    ])
    expect(pages.map((p) => [p.path, p.requests])).toEqual([['/', 2]])
  })

  it('counts a 304 for a page as a page, but not for a bot', async () => {
    const { app, file } = await withApp()
    const first = await app.inject({ url: '/', headers: { 'user-agent': 'Googlebot/2.1' } })
    const etag = String(first.headers.etag)
    for (const agent of [BROWSER, 'Googlebot/2.1']) {
      expect((await app.inject({ url: '/', headers: { 'user-agent': agent, 'if-none-match': etag } })).statusCode).toBe(304)
    }
    await app.close()
    const { pages } = await counted(file)
    expect(pages.map((p) => [p.path, p.requests])).toEqual([['/', 1]])
  })

  it('counts a HEAD for media as no bytes', async () => {
    const { app, core, owner, file } = await withApp()
    const { media } = await core.addMedia({ data: await png(800, 400), filename: 'team.png' }, owner)
    const head = await app.inject({ method: 'HEAD', url: `/media/${media.id}`, headers: { 'user-agent': BROWSER } })
    expect(head.statusCode).toBe(200)
    await app.close()
    const { traffic } = await counted(file)
    expect(traffic).toMatchObject([{ status: 200, requests: 1, bytes: 0 }])
  })

  it('counts media bytes from the file size', async () => {
    const { app, core, owner, file } = await withApp()
    const { media } = await core.addMedia({ data: await png(800, 400), filename: 'team.png' }, owner)
    const original = await app.inject({ url: `/media/${media.id}`, headers: { 'user-agent': BROWSER } })
    expect(original.statusCode).toBe(200)
    await app.close()
    const { traffic, pages } = await counted(file)
    expect(traffic).toMatchObject([{ status: 200, requests: 1, bytes: media.size }])
    expect(original.headers['content-length']).toBeUndefined()
    expect(pages).toEqual([])
  })

  it('counts a media variant by its file size', async () => {
    const { app, core, owner, file } = await withApp()
    const { media } = await core.addMedia({ data: await png(800, 400), filename: 'team.png' }, owner)
    const variant = await app.inject({ url: `/media/${media.id}/640.webp`, headers: { 'user-agent': BROWSER } })
    expect(variant.statusCode).toBe(200)
    await app.close()
    const { traffic } = await counted(file)
    expect(traffic).toMatchObject([{ status: 200, requests: 1, bytes: variant.rawPayload.length }])
  })

  it('skips a request marked with skipAnalytics', async () => {
    const { app, file } = await withApp()
    app.get('/skipped', async (request, reply) => {
      skipAnalytics(request)
      return reply.type('text/html').send('<p>skipped</p>')
    })
    expect((await app.inject({ url: '/skipped', headers: { 'user-agent': BROWSER } })).statusCode).toBe(200)
    await app.close()
    expect((await counted(file)).traffic).toEqual([])
  })

  it('counts nothing with analytics: false or readOnly', async () => {
    for (const opts of [{ analytics: false as const }, { readOnly: true }]) {
      const { app, file } = await withApp(opts)
      expect((await app.inject({ url: '/', headers: { 'user-agent': BROWSER } })).statusCode).toBe(200)
      await app.close()
      expect((await counted(file)).traffic).toEqual([])
    }
  })

  it('refuses an analytics retention under 1 or over the limit', async () => {
    for (const analytics of [{ dailyDays: 0 }, { hourlyDays: 1.5 }, { hourlyDays: 91 }, { dailyDays: 3651 }]) {
      const app = Fastify()
      await expect(app.register(inlay, await appOptions({ analytics }))).rejects.toMatchObject({
        code: 'config',
        messageId: 'config.analyticsDays',
      })
      await app.close()
    }
  })
})
