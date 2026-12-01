type RecordValue = { type: 'MX' | 'TXT' | 'CNAME'; name: string; value: string; priority?: number }
type SendingRecord = Omit<RecordValue, 'type' | 'priority'> & { type: 'TXT' | 'CNAME' }
type Check = 'mx' | 'spf' | 'dkim' | 'dmarc'
interface Plan { mx: RecordValue[]; spf: SendingRecord[]; dkim: SendingRecord[]; dmarc: SendingRecord[] }
export interface DnsItem {
  id: Check
  status: 'pending' | 'not_checked'
  records: RecordValue[]
  nextSteps: string[]
  evidence: { state: 'unchecked'; expectedRecordsSupplied: boolean }
}
export function recordPlan(input?: unknown): Plan
export function dnsPlan(domain: string, provider: string, plan: Plan): DnsItem[]
