export const hourKey = (d: Date): string => d.toISOString().slice(0, 13)
export const dayKey = (d: Date): string => d.toISOString().slice(0, 10)
