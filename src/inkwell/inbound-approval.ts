import { insist, type Actor, type Envelope } from './model'

function inboundPreparation(envelope: Pick<Envelope, 'events'>) {
  return envelope.events.find(event => event.action === 'agent.inbound_prepared')
}

// The original preparation event predates the operator UI and records the assigned email.
function originalSigner(envelope: Pick<Envelope, 'events'>) {
  const signers = envelope.events.find(event => event.action === 'envelope.prepared')?.detail.orderedSigners
  return (signers as Envelope['signers'] | undefined)?.[0]
}

export function canApproveInbound(actor: Actor, envelope: Envelope) {
  const preparation = inboundPreparation(envelope)
  return !preparation || (Boolean(actor.sessionId) && !actor.agentId && !actor.apiKeyId && !actor.oauth
    && actor.id === preparation.detail.signer && actor.email.toLowerCase() === originalSigner(envelope)?.email)
}

function matchesInboundPreparation(envelope: Pick<Envelope, 'events' | 'originalSha256' | 'documents' | 'signers' | 'copies' | 'allowPaper' | 'allowReassign'>) {
  const preparation = inboundPreparation(envelope)
  if (!preparation) return true
  const signer = envelope.signers[0]
  return envelope.originalSha256 === preparation.detail.originalSha256
    && !envelope.documents?.length && !envelope.copies?.length
    && !envelope.allowPaper && !envelope.allowReassign
    && envelope.signers.length === 1 && signer.email === originalSigner(envelope)?.email
    && (!signer.role || signer.role === 'signer') && !signer.group && !signer.inPerson
    && !signer.includeWhen && !signer.removedAt && !signer.unresolvedIdentity
}

export function insistInboundDefinition(envelope: Parameters<typeof matchesInboundPreparation>[0]) {
  insist(matchesInboundPreparation(envelope), 'Keep the forwarded PDF and assigned internal signer. Use a new envelope to change the document, recipient or delivery options.', 409)
}

export function inboundSignedAsAssigned(envelope: Envelope) {
  const preparation = inboundPreparation(envelope)
  return preparation && matchesInboundPreparation(envelope) && envelope.signers[0].signedAt
    && envelope.events.findLast(event => event.action === 'envelope.approved')?.actor === preparation.detail.signer
}
