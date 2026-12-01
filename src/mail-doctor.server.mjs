import { parseAddress } from './modules/mail/src/core/validation.mjs'
import { checkDns } from './modules/mail/src/doctor/dns.mjs'
import { dnsPlan, recordPlan } from './modules/mail/src/doctor/records.mjs'

export function mailFromDomain(from) {
  return parseAddress(from).email.split('@')[1].toLowerCase()
}

export function sendingDnsRecords(input) {
  const { spf, dkim, dmarc } = recordPlan(input)
  return { spf, dkim, dmarc }
}

// Run the bundled doctor's DNS checks without its send/readback probe.
export function checkSendingDns(domain, provider, input) {
  return checkDns(dnsPlan(domain, provider, recordPlan(input)).filter(item => item.id !== 'mx'), {})
}
