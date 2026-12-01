type Kind = 'spf' | 'dkim' | 'dmarc'
type DnsRecord = { type: 'TXT' | 'CNAME'; name: string; value: string }
type CheckState = 'match' | 'missing' | 'mismatch' | 'error'
export type SendingDnsCheck = {
  id: Kind
  status: 'pass' | 'fail' | 'not_checked'
  records: DnsRecord[]
  nextSteps: string[]
  evidence: { checks?: { state: CheckState }[] }
}
export function mailFromDomain(from: string): string
export function sendingDnsRecords(input: unknown): Record<Kind, DnsRecord[]>
export function checkSendingDns(domain: string, provider: string, input?: unknown): Promise<SendingDnsCheck[]>
