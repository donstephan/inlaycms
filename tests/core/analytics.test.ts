import { analyticsRanges, defaultRange, DEFAULT_RETENTION, granularityFor } from '../../src/core/analytics/ranges.js'
import { readOnlyCore } from '../../src/core/core.js'
import type { AnalyticsBatch, AnalyticsPeriod } from '../../src/core/types.js'
import { makeCore } from '../helpers/core.js'

const now = new Date('2026-03-10T15:30:00Z')
const retention = DEFAULT_RETENTION

const traffic = (period: AnalyticsPeriod, bucket: string, status: number, requests: number, bytes = 0) => ({ period, bucket, status, requests, bytes })
const page = (period: AnalyticsPeriod, bucket: string, path: string, requests: number) => ({ period, bucket, path, requests })
const batch = (b: Partial<AnalyticsBatch>): AnalyticsBatch => ({ traffic: [], pages: [], ...b })

describe('analytics', () => {
  it('adds counts from two flushes into the same bucket', async () => {
    const { core } = await makeCore()
    const b = batch({ traffic: [traffic('hour', '2026-03-10T15', 200, 2, 100)] })
    await core.recordAnalytics(b, { retention, now })
    await core.recordAnalytics(b, { retention, now })
    const report = await core.analyticsReport({ days: 1, granularity: 'hour', now })
    expect(report.totals.requests).toBe(4)
    expect(report.totals.bytes).toBe(200)
  })

  it('groups statuses: 304 is served, 404 is not found, other 4xx refused, 5xx error', async () => {
    const { core } = await makeCore()
    const bucket = '2026-03-10T15'
    await core.recordAnalytics(
      batch({
        traffic: [
          traffic('hour', bucket, 200, 3),
          traffic('hour', bucket, 304, 4),
          traffic('hour', bucket, 301, 1),
          traffic('hour', bucket, 404, 2),
          traffic('hour', bucket, 401, 5),
          traffic('hour', bucket, 429, 1),
          traffic('hour', bucket, 503, 1),
        ],
      }),
      { retention, now },
    )
    const report = await core.analyticsReport({ days: 1, granularity: 'hour', now })
    expect(report.series[report.series.length - 1]).toMatchObject({ ok: 7, redirect: 1, notFound: 2, refused: 6, error: 1 })
    expect(report.totals).toMatchObject({ requests: 17, serverErrors: 1, notFound: 2 })
  })

  it('zero-fills the range: 24 hourly points and 7 daily points, oldest first', async () => {
    const { core } = await makeCore()
    const hourly = await core.analyticsReport({ days: 1, granularity: 'hour', now })
    expect(hourly.series).toHaveLength(24)
    expect(hourly.series[0]?.bucket).toBe('2026-03-09T16')
    expect(hourly.series[23]?.bucket).toBe('2026-03-10T15')
    const daily = await core.analyticsReport({ days: 7, granularity: 'day', now })
    expect(daily.series).toHaveLength(7)
    expect(daily.series[0]?.bucket).toBe('2026-03-04')
    expect(daily.series[6]?.bucket).toBe('2026-03-10')
    expect(daily.series[3]).toMatchObject({ ok: 0, redirect: 0, notFound: 0, refused: 0, error: 0, bytes: 0 })
  })

  it('sums top pages over the range, most requested first, at most 20', async () => {
    const { core } = await makeCore()
    const pages = [page('day', '2026-03-09', '/a', 5), page('day', '2026-03-10', '/a', 7)]
    for (let i = 0; i < 24; i++) pages.push(page('day', '2026-03-10', `/p${String(i).padStart(2, '0')}`, i + 1))
    pages.push(page('day', '2026-02-01', '/old', 1000))
    await core.recordAnalytics(batch({ pages }), { retention, now })
    const report = await core.analyticsReport({ days: 7, granularity: 'day', now })
    expect(report.topPages).toHaveLength(20)
    expect(report.topPages[0]).toEqual({ path: '/p23', requests: 24 })
    expect(report.topPages.find((p) => p.path === '/a')).toEqual({ path: '/a', requests: 12 })
    expect(report.topPages.some((p) => p.path === '/old')).toBe(false)
  })

  it('prunes hourly buckets past hourlyDays and daily buckets past dailyDays', async () => {
    const { core, db } = await makeCore()
    const keep = async (period: AnalyticsPeriod) =>
      (await db.selectFrom('analytics_traffic').select('bucket').where('period', '=', period).orderBy('bucket').execute()).map((r) => r.bucket)
    await core.recordAnalytics(
      batch({
        traffic: [
          traffic('hour', '2026-03-03T16', 200, 1),
          traffic('hour', '2026-03-03T15', 200, 1),
          traffic('day', '2025-12-11', 200, 1),
          traffic('day', '2025-12-10', 200, 1),
          traffic('day', '2026-02-08', 200, 1),
          traffic('day', '2026-02-09', 200, 1),
        ],
      }),
      { retention, now },
    )
    expect(await keep('hour')).toEqual(['2026-03-03T16'])
    expect(await keep('day')).toEqual(['2025-12-11', '2026-02-08', '2026-02-09'])
    await core.recordAnalytics(batch({}), { retention: { hourlyDays: 7, dailyDays: 30 }, now })
    expect(await keep('day')).toEqual(['2026-02-09'])
  })

  it('trims closed buckets to the top 100 paths per hour and 200 per day, never the current one', async () => {
    const { core, db } = await makeCore()
    const many = (period: AnalyticsPeriod, bucket: string, n: number) =>
      Array.from({ length: n }, (_, i) => page(period, bucket, `/p${String(i).padStart(3, '0')}`, n - i))
    await core.recordAnalytics(
      batch({
        pages: [
          ...many('hour', '2026-03-10T14', 150),
          ...many('hour', '2026-03-10T15', 150),
          ...many('day', '2026-03-09', 250),
        ],
      }),
      { retention, now },
    )
    const rows = async (period: AnalyticsPeriod, bucket: string) =>
      db.selectFrom('analytics_pages').select(['path', 'requests']).where('period', '=', period).where('bucket', '=', bucket).orderBy('requests', 'desc').execute()
    const closedHour = await rows('hour', '2026-03-10T14')
    expect(closedHour).toHaveLength(100)
    expect(closedHour[0]?.path).toBe('/p000')
    expect(closedHour[99]?.path).toBe('/p099')
    expect(await rows('hour', '2026-03-10T15')).toHaveLength(150)
    const closedDay = await rows('day', '2026-03-09')
    expect(closedDay).toHaveLength(200)
    expect(closedDay[199]?.path).toBe('/p199')
  })

  it('with lastSaved, trims only the buckets that closed since then', async () => {
    const { core, db } = await makeCore()
    const many = (period: AnalyticsPeriod, bucket: string, n: number) =>
      Array.from({ length: n }, (_, i) => page(period, bucket, `/p${String(i).padStart(3, '0')}`, n - i))
    const lastSaved = new Date('2026-03-10T23:59:00Z')
    await core.recordAnalytics(batch({ pages: [...many('hour', '2026-03-10T23', 150), ...many('day', '2026-03-10', 250)] }), {
      retention,
      now: lastSaved,
    })
    // Rows past the limit in buckets that closed before the last save stand for buckets trimmed back then.
    await db
      .insertInto('analytics_pages')
      .values([...many('hour', '2026-03-10T20', 150), ...many('day', '2026-03-08', 250)])
      .execute()
    await core.recordAnalytics(batch({}), { retention, now: new Date('2026-03-11T00:00:30Z'), lastSaved })
    const count = async (period: AnalyticsPeriod, bucket: string) =>
      (await db.selectFrom('analytics_pages').select('path').where('period', '=', period).where('bucket', '=', bucket).execute()).length
    expect(await count('hour', '2026-03-10T23')).toBe(100)
    expect(await count('day', '2026-03-10')).toBe(200)
    expect(await count('hour', '2026-03-10T20')).toBe(150)
    expect(await count('day', '2026-03-08')).toBe(250)
  })

  it('trims the current buckets only once they pass 1000 paths per hour and 2000 per day', async () => {
    const { core, db } = await makeCore()
    const many = (period: AnalyticsPeriod, bucket: string, n: number) =>
      Array.from({ length: n }, (_, i) => page(period, bucket, `/p${String(i).padStart(4, '0')}`, n - i))
    await core.recordAnalytics(batch({ pages: [...many('hour', '2026-03-10T15', 1200), ...many('day', '2026-03-10', 2500)] }), {
      retention,
      now,
    })
    const rows = async (period: AnalyticsPeriod, bucket: string) =>
      db.selectFrom('analytics_pages').select(['path', 'requests']).where('period', '=', period).where('bucket', '=', bucket).orderBy('requests', 'desc').execute()
    const hour = await rows('hour', '2026-03-10T15')
    expect(hour).toHaveLength(1000)
    expect(hour[999]?.path).toBe('/p0999')
    const day = await rows('day', '2026-03-10')
    expect(day).toHaveLength(2000)
    expect(day[1999]?.path).toBe('/p1999')
  })

  it('reports since as the earliest day and null when empty', async () => {
    const { core } = await makeCore()
    expect((await core.analyticsReport({ days: 7, granularity: 'day', now })).since).toBeNull()
    await core.recordAnalytics(
      batch({ traffic: [traffic('day', '2026-03-08', 200, 1), traffic('day', '2026-03-05', 200, 1), traffic('hour', '2026-03-01T10', 200, 1)] }),
      { retention, now },
    )
    expect((await core.analyticsReport({ days: 7, granularity: 'day', now })).since).toBe('2026-03-05')
  })

  it('refuses to record on a read-only core', async () => {
    const { core } = await makeCore()
    await expect(readOnlyCore(core).recordAnalytics(batch({}), { retention, now })).rejects.toMatchObject({
      code: 'read_only',
      messageId: 'error.previewReadOnly',
    })
  })
})

describe('ranges', () => {
  it('offers 1/7/30/90 by default', () => expect(analyticsRanges(DEFAULT_RETENTION)).toEqual([1, 7, 30, 90]))
  it('follows the daily retention', () => {
    expect(analyticsRanges({ hourlyDays: 7, dailyDays: 365 })).toEqual([1, 7, 30, 365])
    expect(analyticsRanges({ hourlyDays: 7, dailyDays: 14 })).toEqual([1, 7, 14])
    expect(analyticsRanges({ hourlyDays: 1, dailyDays: 1 })).toEqual([1])
  })
  it('reads hours only for 7 days or less, and only as far as hours are kept', () => {
    expect(granularityFor(7, DEFAULT_RETENTION)).toBe('hour')
    expect(granularityFor(7, { hourlyDays: 2, dailyDays: 90 })).toBe('day')
    expect(granularityFor(30, { hourlyDays: 60, dailyDays: 90 })).toBe('day')
  })
  it('defaults to 7 days, or the largest range offered', () => {
    expect(defaultRange(DEFAULT_RETENTION)).toBe(7)
    expect(defaultRange({ hourlyDays: 1, dailyDays: 3 })).toBe(3)
  })
})
