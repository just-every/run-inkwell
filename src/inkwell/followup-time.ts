import type { UsTimeZone } from './zone'

export const localDate = (at: number, timeZone: UsTimeZone) => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at)
export const localHour = (at: number, timeZone: UsTimeZone) => Number(new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' }).format(at))
export const dayOfWeek = (date: string) => new Date(date + 'T12:00:00Z').getUTCDay()

/** Step through calendar dates in UTC so a day always advances once across local offset changes. */
export function addBusinessDays(date: string, count: number) {
  const day = new Date(date + 'T12:00:00Z')
  while (count > 0) {
    day.setUTCDate(day.getUTCDate() + 1)
    const weekday = day.getUTCDay()
    if (weekday >= 1 && weekday <= 5) count--
  }
  return day.toISOString().slice(0, 10)
}
