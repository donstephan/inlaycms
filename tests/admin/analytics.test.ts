import type { FastifyInstance } from 'fastify'
import { DEFAULT_RETENTION } from '../../src/core/analytics/ranges.js'
import type { Core } from '../../src/core/core.js'
import { formatSize } from '../../src/core/media/labels.js'
import { t } from '../../src/core/messages/index.js'
import type { AnalyticsBatch } from '../../src/core/types.js'
import { makeApp } from '../helpers/app.js'
import { parseHtml, signIn, type AdminClient } from '../helpers/admin.js'

const NOW = new Date('2026-01-01T00:00:00.000Z')

/** The same counts into hour `2026-01-01T00` and day `2026-01-01`. */
function batch(): AnalyticsBatch {
  const traffic = [
    { status: 200, requests: 10, bytes: 2048 },
    { status: 404, requests: 2, bytes: 0 },
    { status: 503, requests: 1, bytes: 0 },
  ]
  const pages = [
    { path: '/blog', requests: 3 },
    { path: '/', requests: 7 },
  ]
  const buckets = [
    { period: 'hour', bucket: '2026-01-01T00' },
    { period: 'day', bucket: '2026-01-01' },
  ] as const
  return {
    traffic: buckets.flatMap((b) => traffic.map((row) => ({ ...b, ...row }))),
    pages: buckets.flatMap((b) => pages.map((row) => ({ ...b, ...row }))),
  }
}

describe('admin analytics', () => {
  let app: FastifyInstance
  let core: Core
  let eddie: AdminClient

  beforeEach(async () => {
    ;({ app, core } = await makeApp({ withOwner: true }))
    await app.ready()
    eddie = await signIn(app, 'editor@example.com')
  })
  afterEach(() => app.close())

  const seed = () => core.recordAnalytics(batch(), { retention: DEFAULT_RETENTION, now: NOW })
  const page = async (url: string) => {
    const res = await eddie.get(url)
    expect(res.statusCode).toBe(200)
    return parseHtml(res.body)
  }
  const ranges = (doc: Document) =>
    [...doc.querySelectorAll('[aria-label="Time range"] a')].map((a) => ({ href: a.getAttribute('href'), current: a.getAttribute('aria-current') }))

  it('shows totals, a chart and top pages to an editor', async () => {
    await seed()
    const doc = await page('/admin/analytics')
    const tiles = [...doc.querySelectorAll('#analytics-totals > div')].map((d) => [
      d.querySelector('dt')?.textContent.trim(),
      d.querySelector('dd')?.textContent.trim(),
    ])
    expect(tiles).toEqual([
      ['Requests', '13'],
      ['Data sent', formatSize(2048)],
      ['Server errors', '1 (7.7%)'],
      ['Not found', '2'],
    ])
    expect(doc.querySelector('#analytics-chart svg')).not.toBeNull()
    expect(doc.querySelector('#analytics-chart svg g:last-of-type title')?.textContent).toBe('Jan 1, 00:00 UTC: 13 requests, 1 server error')
    expect(doc.querySelector('#analytics-since')?.textContent).toBe('Counting since Jan 1, 2026')
    const rows = [...doc.querySelectorAll('#top-pages tbody tr')].map((r) => [...r.children].map((c) => c.textContent.trim()))
    expect(rows).toEqual([
      ['/', '7'],
      ['/blog', '3'],
    ])
    expect(doc.querySelector('#analytics-empty')).toBeNull()
  })

  it('shows a small server error share with two decimals', async () => {
    const rows = (status: number, requests: number) => [
      { period: 'hour' as const, bucket: '2026-01-01T00', status, requests, bytes: 0 },
      { period: 'day' as const, bucket: '2026-01-01', status, requests, bytes: 0 },
    ]
    await core.recordAnalytics({ traffic: [...rows(200, 12477), ...rows(503, 3)], pages: [] }, { retention: DEFAULT_RETENTION, now: NOW })
    const doc = await page('/admin/analytics')
    const tile = [...doc.querySelectorAll('#analytics-totals > div')].find((d) => d.querySelector('dt')?.textContent.trim() === 'Server errors')
    expect(tile?.querySelector('dd')?.textContent.trim()).toBe('3 (0.02%)')
  })

  it('lists the menu item for editors and owners, after Dashboard', async () => {
    const olivia = await signIn(app, 'owner@example.com')
    for (const client of [eddie, olivia]) {
      const doc = parseHtml((await client.get('/admin')).body)
      const hrefs = [...doc.querySelectorAll('nav[aria-label="Main menu"] a[href]')].map((a) => a.getAttribute('href'))
      expect(hrefs.slice(0, 2)).toEqual(['/admin', '/admin/analytics'])
      expect(doc.querySelector('nav a[href="/admin/analytics"]')?.textContent.trim()).toBe(t('admin.nav.analytics'))
    }
    const current = (await page('/admin/analytics')).querySelectorAll('nav [aria-current="page"]')
    expect([...current].map((a) => a.getAttribute('href'))).toEqual(['/admin/analytics'])
  })

  it('offers the ranges the retention allows and marks the current one', async () => {
    const all = ['/admin/analytics?days=1', '/admin/analytics?days=7', '/admin/analytics?days=30', '/admin/analytics?days=90']
    const marked = (days: number) => all.map((href) => ({ href, current: href.endsWith(`=${days}`) ? 'true' : null }))
    expect(ranges(await page('/admin/analytics'))).toEqual(marked(7))
    expect(ranges(await page('/admin/analytics?days=30'))).toEqual(marked(30))
    expect(ranges(await page('/admin/analytics?days=999'))).toEqual(marked(7))
    expect([...(await page('/admin/analytics')).querySelectorAll('[aria-label="Time range"] a')].map((a) => a.textContent.trim())).toEqual([
      '24 hours',
      '7 days',
      '30 days',
      '90 days',
    ])
  })

  it('follows a retention other than the default', async () => {
    const made = await makeApp({ withOwner: true, analytics: { hourlyDays: 7, dailyDays: 14 } })
    await made.app.ready()
    try {
      const client = await signIn(made.app, 'editor@example.com')
      const doc = parseHtml((await client.get('/admin/analytics?days=14')).body)
      expect(ranges(doc).map((r) => r.href)).toEqual(['/admin/analytics?days=1', '/admin/analytics?days=7', '/admin/analytics?days=14'])
      expect(ranges(doc).find((r) => r.current === 'true')?.href).toBe('/admin/analytics?days=14')
    } finally {
      await made.app.close()
    }
  })

  it('reads hourly buckets for 24 hours and daily ones for 90 days', async () => {
    await seed()
    const bars = (doc: Document) => doc.querySelectorAll('#analytics-chart svg g[data-bar]').length
    const day = await page('/admin/analytics?days=1')
    expect(bars(day)).toBe(24)
    expect(day.querySelector('#analytics-chart h2')?.textContent.trim()).toBe('Requests by hour')
    const quarter = await page('/admin/analytics?days=90')
    expect(bars(quarter)).toBe(90)
    expect(quarter.querySelector('#analytics-chart h2')?.textContent.trim()).toBe('Requests by day')
    expect(quarter.querySelector('#analytics-chart svg g[data-bar]:last-of-type title')?.textContent).toBe('Jan 1, 2026: 13 requests, 1 server error')
    expect(quarter.querySelectorAll('#analytics-chart table.sr-only tbody tr')).toHaveLength(90)
  })

  it('shows the empty state before anything was counted', async () => {
    const doc = await page('/admin/analytics')
    expect(doc.querySelector('#analytics-empty')?.textContent.trim()).toBe(t('admin.analytics.empty'))
    expect([...doc.querySelectorAll('#analytics-totals dd')].map((d) => d.textContent.trim())).toEqual(['0', formatSize(0), '0 (0%)', '0'])
    expect(doc.querySelector('#analytics-chart')).toBeNull()
    expect(doc.querySelector('#top-pages')).toBeNull()
  })
})
