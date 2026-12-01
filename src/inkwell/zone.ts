/** Default for workspaces without a saved time zone. */
export const accountTimeZone = 'America/New_York'
export const usTimeZones = {
  'America/New_York': 'Eastern',
  'America/Chicago': 'Central',
  'America/Denver': 'Mountain',
  'America/Phoenix': 'Arizona',
  'America/Los_Angeles': 'Pacific',
  'America/Anchorage': 'Alaska',
  'Pacific/Honolulu': 'Hawaii',
} as const
export type UsTimeZone = keyof typeof usTimeZones
export const isUsTimeZone = (value: unknown): value is UsTimeZone => typeof value === 'string' && Object.hasOwn(usTimeZones, value)

/** A zone's offset from UTC at an instant, in milliseconds. */
export function zoneOffset(at: number, zone = accountTimeZone) {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: zone, year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', hourCycle: 'h23' }).formatToParts(new Date(at)).map(part => [part.type, Number(part.value)]))
  return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(at / 1000) * 1000
}
/** The instant a wall-clock time (UTC fields of `wall`) happens in `zone`. */
export const zoneInstant = (wall: number, zone = accountTimeZone) => wall - zoneOffset(wall - zoneOffset(wall, zone), zone)

/** An instant as the account reads it, in ASCII: "2026-10-18 22:30:00 EDT". */
export function localStamp(at: string | number, timeZone: UsTimeZone) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'short' }).formatToParts(new Date(at)).map(part => [part.type, part.value]))
  return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}:${parts.second} ${parts.timeZoneName}`
}
