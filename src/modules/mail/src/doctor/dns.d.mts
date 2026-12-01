import type { DnsItem } from './records.mjs'
type State = 'match' | 'missing' | 'mismatch' | 'error'
export function checkDns(items: DnsItem[], dependencies: { fetch?: typeof fetch }): Promise<(DnsItem | (Omit<DnsItem, 'status' | 'evidence'> & {
  status: 'pass' | 'fail'
  evidence: { state: State; checks: { type: string; name: string; state: State }[] }
}))[]>
