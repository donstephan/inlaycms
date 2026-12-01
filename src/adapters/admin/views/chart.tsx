import { t, type MessageId } from '../../../core/messages/index.js'
import type { AnalyticsPoint } from '../../../core/types.js'

const NUMBER = new Intl.NumberFormat('en')

/** A count with thousands separators. */
export const formatCount = (n: number): string => NUMBER.format(n)

type Group = 'ok' | 'redirect' | 'notFound' | 'refused' | 'error'

/** The stack, bottom first, with each group's theme color. */
const GROUPS: ReadonlyArray<{ key: Group; legend: MessageId; fill: string; swatch: string }> = [
  { key: 'ok', legend: 'admin.analytics.legend.ok', fill: 'fill-success', swatch: 'bg-success' },
  { key: 'redirect', legend: 'admin.analytics.legend.redirect', fill: 'fill-info', swatch: 'bg-info' },
  { key: 'notFound', legend: 'admin.analytics.legend.notFound', fill: 'fill-warning', swatch: 'bg-warning' },
  { key: 'refused', legend: 'admin.analytics.legend.refused', fill: 'fill-base-content/40', swatch: 'bg-base-content/40' },
  { key: 'error', legend: 'admin.analytics.legend.error', fill: 'fill-error', swatch: 'bg-error' },
]

const SLOT = 10
const HEIGHT = 100

const totalOf = (p: AnalyticsPoint): number => p.ok + p.redirect + p.notFound + p.refused + p.error

/** The top of the scale: `n` rounded up to 1, 2 or 5 times a power of ten, and at least 2 so the middle is whole. */
function scaleMax(n: number): number {
  if (n <= 2) return 2
  const pow = 10 ** Math.floor(Math.log10(n))
  return ([1, 2, 5, 10].find((m) => m * pow >= n) ?? 10) * pow
}

/**
 * Requests per bucket as stacked bars, one group per point with a `<title>` for the pointer. The SVG is hidden from
 * screen readers, which get the same numbers from the table after it.
 */
export function BarChart({ points, label, title }: { points: AnalyticsPoint[]; label: (bucket: string) => string; title: string }) {
  const max = scaleMax(Math.max(0, ...points.map(totalOf)))
  const scale = HEIGHT / max
  const width = Math.max(1, points.length) * SLOT
  const first = points[0]
  const last = points[points.length - 1]
  return (
    <div class="flex flex-col gap-2">
      <ul class="flex flex-wrap gap-x-4 gap-y-1 text-xs text-base-content/70">
        {GROUPS.map((g) => (
          <li class="inline-flex items-center gap-1.5">
            <span class={`inline-block size-2.5 rounded-sm ${g.swatch}`} aria-hidden="true"></span>
            {t(g.legend)}
          </li>
        ))}
      </ul>
      <div class="flex gap-2">
        <div class="flex h-48 flex-col justify-between text-right text-xs text-base-content/60 tabular-nums" aria-hidden="true">
          <span>{formatCount(max)}</span>
          <span>{formatCount(max / 2)}</span>
          <span>0</span>
        </div>
        <svg
          class="h-48 min-w-0 flex-1"
          viewBox={`0 0 ${width} ${HEIGHT}`}
          preserveAspectRatio="none"
          aria-hidden="true"
          focusable="false"
        >
          <line x1="0" x2={width} y1="0.5" y2="0.5" class="stroke-base-300" stroke-dasharray="4 4" vector-effect="non-scaling-stroke" />
          <line x1="0" x2={width} y1={HEIGHT / 2} y2={HEIGHT / 2} class="stroke-base-300" stroke-dasharray="4 4" vector-effect="non-scaling-stroke" />
          <line x1="0" x2={width} y1={HEIGHT - 0.5} y2={HEIGHT - 0.5} class="stroke-base-300" vector-effect="non-scaling-stroke" />
          {points.map((p, i) => {
            let y = HEIGHT
            const x = i * SLOT
            return (
              <g data-bar class="group">
                <title>{t('admin.analytics.chart.bar', { label: label(p.bucket), requests: formatCount(totalOf(p)), errors: formatCount(p.error) })}</title>
                <rect x={x} y="0" width={SLOT} height={HEIGHT} class="fill-transparent group-hover:fill-base-content/10" />
                {GROUPS.map((g) => {
                  const h = p[g.key] * scale
                  if (h <= 0) return null
                  y -= h
                  return <rect x={x + 1} y={y} width={SLOT - 2} height={h} class={g.fill} />
                })}
              </g>
            )
          })}
        </svg>
      </div>
      {first !== undefined && last !== undefined && (
        <div class="flex justify-between gap-4 pl-8 text-xs text-base-content/60" aria-hidden="true">
          <span>{label(first.bucket)}</span>
          <span>{label(last.bucket)}</span>
        </div>
      )}
      <table class="sr-only">
        <caption>{title}</caption>
        <thead>
          <tr>
            <th scope="col">{t('admin.analytics.chart.time')}</th>
            {GROUPS.map((g) => (
              <th scope="col">{t(g.legend)}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {points.map((p) => (
            <tr>
              <th scope="row">{label(p.bucket)}</th>
              {GROUPS.map((g) => (
                <td>{formatCount(p[g.key])}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}

/** A small line of `values`, named by `label`. */
export function Sparkline({ values, label }: { values: number[]; label: string }) {
  const max = Math.max(1, ...values)
  const yOf = (v: number) => 22 - (v / max) * 20
  const points =
    values.length < 2
      ? `0,${yOf(values[0] ?? 0)} 100,${yOf(values[0] ?? 0)}`
      : values.map((v, i) => `${(i / (values.length - 1)) * 100},${yOf(v)}`).join(' ')
  return (
    <svg role="img" aria-label={label} viewBox="0 0 100 24" preserveAspectRatio="none" class="h-6 w-24 shrink-0">
      <polyline
        points={points}
        class="fill-none stroke-primary"
        stroke-width="2"
        stroke-linecap="round"
        stroke-linejoin="round"
        vector-effect="non-scaling-stroke"
      />
    </svg>
  )
}
