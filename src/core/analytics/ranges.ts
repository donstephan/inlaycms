import type { AnalyticsPeriod, AnalyticsRetention } from '../types.js'

export const DEFAULT_RETENTION: AnalyticsRetention = { hourlyDays: 7, dailyDays: 90 }

/** The longest retention allowed: hourly counts are only shown for 7 days or less, and ten years of days is plenty. */
export const MAX_RETENTION: AnalyticsRetention = { hourlyDays: 90, dailyDays: 3650 }

/** The ranges (in days) the screen offers: 1, 7 and 30 that fit, then the daily retention itself. */
export function analyticsRanges(r: AnalyticsRetention): number[] {
  const ranges = [1, 7, 30].filter((d) => d <= r.dailyDays)
  if (!ranges.includes(r.dailyDays)) ranges.push(r.dailyDays)
  if (ranges[0] !== 1) ranges.unshift(1)
  return ranges
}

export function granularityFor(days: number, r: AnalyticsRetention): AnalyticsPeriod {
  return days <= 7 && days <= r.hourlyDays ? 'hour' : 'day'
}

export function defaultRange(r: AnalyticsRetention): number {
  const ranges = analyticsRanges(r)
  return ranges.includes(7) ? 7 : (ranges[ranges.length - 1] ?? 1)
}
