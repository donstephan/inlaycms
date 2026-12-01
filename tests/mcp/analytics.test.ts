import { DEFAULT_RETENTION } from '../../src/core/analytics/ranges.js'
import type { Core } from '../../src/core/core.js'
import type { AnalyticsBatch, AnalyticsPeriod, Ctx } from '../../src/core/types.js'
import { webSite } from '../fixtures/web.js'
import { makeCore } from '../helpers/core.js'
import { mcpClient, type McpTestClient } from '../helpers/mcp.js'

const now = new Date('2026-03-10T15:30:00Z')
const retention = DEFAULT_RETENTION

const traffic = (period: AnalyticsPeriod, bucket: string, status: number, requests: number, bytes = 0) => ({ period, bucket, status, requests, bytes })
const page = (period: AnalyticsPeriod, bucket: string, path: string, requests: number) => ({ period, bucket, path, requests })
const batch = (b: Partial<AnalyticsBatch>): AnalyticsBatch => ({ traffic: [], pages: [], ...b })

let core: Core
let editor: Ctx
const open: McpTestClient[] = []

beforeEach(async () => {
  ;({ core, editor } = await makeCore({ site: webSite }))
  await core.applyShippedContent()
})

afterEach(async () => {
  for (const mcp of open.splice(0)) await mcp.close()
})

async function connect(opts: { analytics?: typeof retention } = {}) {
  const mcp = await mcpClient({ core, actor: editor.actor, access: 'read', now: () => now, ...opts })
  open.push(mcp)
  return mcp
}

describe('get_analytics', () => {
  it('gives the last 7 days by hour by default, with totals, the series and the top pages', async () => {
    await core.recordAnalytics(
      batch({
        traffic: [traffic('hour', '2026-03-10T15', 200, 5, 500), traffic('hour', '2026-03-10T14', 404, 2), traffic('hour', '2026-03-09T10', 500, 1)],
        pages: [page('hour', '2026-03-10T15', '/about', 3), page('hour', '2026-03-10T15', '/', 2)],
      }),
      { retention, now },
    )
    await core.recordAnalytics(batch({ traffic: [traffic('day', '2026-03-09', 200, 1)] }), { retention, now })
    const mcp = await connect()

    const { isError, text, json } = await mcp.call('get_analytics')

    expect(isError, text).toBe(false)
    expect(json).toMatchObject({
      days: 7,
      granularity: 'hour',
      since: '2026-03-09',
      totals: { requests: 8, bytes: 500, serverErrors: 1, notFound: 2 },
    })
    expect(json.series).toHaveLength(7 * 24)
    expect(json.series.at(-1)).toEqual({ bucket: '2026-03-10T15', ok: 5, redirect: 0, notFound: 0, refused: 0, error: 0, bytes: 500 })
    expect(json.topPages.map((p: { path: string; url: string; requests: number }) => [p.path, p.url, p.requests])).toEqual([
      ['/about', 'https://example.com/about', 3],
      ['/', 'https://example.com/', 2],
    ])
    const about = (await core.findSingleton('about'))!
    expect(json.topPages[0].document).toEqual({ id: about.id, groupId: about.groupId, type: 'about', locale: 'en', title: about.title })
  })

  it('names the document behind a translated address and one with a trailing slash, and null for an address with none', async () => {
    await core.recordAnalytics(
      batch({
        pages: [page('hour', '2026-03-10T15', '/es/acerca', 3), page('hour', '2026-03-10T15', '/about/', 2), page('hour', '2026-03-10T15', '/gone', 1)],
      }),
      { retention, now },
    )
    const mcp = await connect()

    const { json } = await mcp.call('get_analytics', { days: 1 })

    const byPath = Object.fromEntries(json.topPages.map((p: { path: string; document: unknown }) => [p.path, p.document]))
    expect(byPath['/es/acerca']).toMatchObject({ type: 'about', locale: 'es' })
    expect(byPath['/about/']).toMatchObject({ type: 'about', locale: 'en' })
    expect(byPath['/gone']).toBeNull()
  })

  it('gives longer ranges by day, and by day when asked for a short one', async () => {
    await core.recordAnalytics(batch({ traffic: [traffic('day', '2026-02-20', 200, 4)] }), { retention, now })
    const mcp = await connect()

    const month = await mcp.call('get_analytics', { days: 30 })
    expect(month.json).toMatchObject({ days: 30, granularity: 'day', totals: { requests: 4 } })
    expect(month.json.series).toHaveLength(30)

    const week = await mcp.call('get_analytics', { days: 7, granularity: 'day' })
    expect(week.json.granularity).toBe('day')
    expect(week.json.series).toHaveLength(7)
    expect(week.json.series.at(-1).bucket).toBe('2026-03-10')
  })

  it('refuses counts by hour past 7 days', async () => {
    const mcp = await connect()

    const { isError, text } = await mcp.call('get_analytics', { days: 30, granularity: 'hour' })

    expect(isError).toBe(true)
    expect(text).toContain('Counts by hour are only given for up to 7 days')
  })

  it('keeps to the retention the host was given', async () => {
    const mcp = await connect({ analytics: { hourlyDays: 2, dailyDays: 10 } })

    expect((await mcp.call('get_analytics', { days: 11 })).isError).toBe(true)
    const hourly = await mcp.call('get_analytics', { days: 3, granularity: 'hour' })
    expect(hourly.isError).toBe(true)
    expect(hourly.text).toContain('up to 2 days')
    const { json } = await mcp.call('get_analytics', { days: 10 })
    expect(json).toMatchObject({ days: 10, granularity: 'day' })
  })
})
