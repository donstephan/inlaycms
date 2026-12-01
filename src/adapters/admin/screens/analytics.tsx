import type { FastifyInstance } from 'fastify'
import { analyticsRanges, defaultRange, DEFAULT_RETENTION, granularityFor } from '../../../core/analytics/ranges.js'
import { formatSize } from '../../../core/media/labels.js'
import { t } from '../../../core/messages/index.js'
import type { AnalyticsPeriod, AnalyticsReport } from '../../../core/types.js'
import type { Renderable } from '../../../jsx/html.js'
import { adminActor, HTML, type AdminContext } from '../context.js'
import { BarChart, formatCount } from '../views/chart.js'
import { DataTable } from '../views/data-table.js'
import { adminPage } from '../views/layout.js'

const HOUR_LABEL = new Intl.DateTimeFormat('en', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone: 'UTC' })
const DAY_LABEL = new Intl.DateTimeFormat('en', { dateStyle: 'medium', timeZone: 'UTC' })

/** A bucket (`YYYY-MM-DDTHH` or `YYYY-MM-DD`) as a UTC time for people. */
function bucketLabel(period: AnalyticsPeriod): (bucket: string) => string {
  return period === 'hour'
    ? (bucket) => t('admin.time.utc', { time: HOUR_LABEL.format(new Date(`${bucket}:00:00Z`)) })
    : (bucket) => DAY_LABEL.format(new Date(`${bucket}T00:00:00Z`))
}

const rangeLabel = (days: number): string => (days === 1 ? t('admin.analytics.range.day') : t('admin.analytics.range.days', { count: days }))

function RangeLinks({ ranges, current }: { ranges: number[]; current: number }) {
  return (
    <div class="tabs tabs-box tabs-sm" role="group" aria-label={t('admin.analytics.ranges')}>
      {ranges.map((days) => (
        <a href={`/admin/analytics?days=${days}`} class={days === current ? 'tab tab-active' : 'tab'} aria-current={days === current ? 'true' : undefined}>
          {rangeLabel(days)}
        </a>
      ))}
    </div>
  )
}

function Stat({ label, value }: { label: string; value: Renderable }) {
  return (
    <div class="rounded-box border border-base-300 bg-base-100 px-4 py-3">
      <dt class="text-sm text-base-content/70">{label}</dt>
      <dd class="mt-1 truncate text-2xl font-semibold tabular-nums">{value}</dd>
    </div>
  )
}

function formatPercent(percent: number): string {
  if (percent === 0) return '0'
  if (percent >= 1) return percent.toFixed(1)
  const text = percent.toFixed(2)
  return text === '0.00' ? '<0.01' : text
}

function Tiles({ totals }: { totals: AnalyticsReport['totals'] }) {
  const percent = totals.requests === 0 ? 0 : (totals.serverErrors / totals.requests) * 100
  return (
    <dl id="analytics-totals" class="grid grid-cols-2 gap-3 lg:grid-cols-4">
      <Stat label={t('admin.analytics.requests')} value={formatCount(totals.requests)} />
      <Stat label={t('admin.analytics.bytes')} value={formatSize(totals.bytes)} />
      <Stat
        label={t('admin.analytics.serverErrors')}
        value={t('admin.analytics.serverErrorsValue', { count: formatCount(totals.serverErrors), percent: formatPercent(percent) })}
      />
      <Stat label={t('admin.analytics.notFound')} value={formatCount(totals.notFound)} />
    </dl>
  )
}

/** The Analytics screen: requests to the public site over a range the retention allows, as totals, a chart and top pages. */
export function registerAnalytics(scope: FastifyInstance, ctx: AdminContext): void {
  const retention = ctx.analytics ?? DEFAULT_RETENTION

  scope.get('/admin/analytics', async (request, reply) => {
    const actor = adminActor(request)
    const ranges = analyticsRanges(retention)
    const asked = Number((request.query as Record<string, unknown>).days)
    const days = ranges.includes(asked) ? asked : defaultRange(retention)
    const granularity = granularityFor(days, retention)
    const report = await ctx.core.analyticsReport({ days, granularity, now: ctx.now() })
    const empty = report.totals.requests === 0 && report.since === null
    const label = bucketLabel(granularity)
    const chartTitle = t(granularity === 'hour' ? 'admin.analytics.chart.hour' : 'admin.analytics.chart.day')

    const body = (
      <div class="flex flex-col gap-5">
        <Tiles totals={report.totals} />
        {empty ? (
          <div id="analytics-empty" class="rounded-box border border-base-300 bg-base-100 px-4 py-12 text-center text-base-content/70">
            {t('admin.analytics.empty')}
          </div>
        ) : (
          <>
            <section id="analytics-chart" aria-labelledby="analytics-chart-heading" class="flex flex-col gap-3 rounded-box border border-base-300 bg-base-100 p-4">
              <h2 id="analytics-chart-heading" class="text-lg font-semibold">
                {chartTitle}
              </h2>
              <BarChart points={report.series} label={label} title={chartTitle} />
              {report.since !== null && (
                <p id="analytics-since" class="text-xs text-base-content/60">
                  {t('admin.analytics.since', { date: DAY_LABEL.format(new Date(`${report.since}T00:00:00Z`)) })}
                </p>
              )}
            </section>
            <section id="top-pages-section" aria-labelledby="top-pages-heading" class="flex flex-col gap-3">
              <div>
                <h2 id="top-pages-heading" class="text-lg font-semibold">
                  {t('admin.analytics.topPages')}
                </h2>
                <p class="text-sm text-base-content/70">{t('admin.analytics.topPagesNote')}</p>
              </div>
              <DataTable
                id="top-pages"
                caption={t('admin.analytics.topPages')}
                base="/admin/analytics"
                rows={report.topPages}
                rowKey={(p) => p.path}
                rowLabel={(p) => p.path}
                empty={t('admin.analytics.noPages')}
                columns={[
                  { key: 'path', label: t('admin.analytics.page'), class: 'max-w-md truncate', cell: (p) => <code>{p.path}</code> },
                  { key: 'requests', label: t('admin.analytics.requests'), align: 'end', class: 'tabular-nums', cell: (p) => formatCount(p.requests) },
                ]}
              />
            </section>
          </>
        )}
      </div>
    )
    const page = await adminPage(
      ctx,
      {
        title: t('admin.analytics.title'),
        description: t('admin.analytics.intro'),
        actions: <RangeLinks ranges={ranges} current={days} />,
        actor,
        section: 'analytics',
      },
      body,
    )
    return reply.type(HTML).send(page)
  })
}
