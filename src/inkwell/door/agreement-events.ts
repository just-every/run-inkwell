import type { AgentEvent, EventActor, PreparedBy } from '../../modules/agent-door/types.ts'
import { eventWrite } from '../../modules/agent-door/events.ts'
import { id, now, type Actor, type AuditEvent, type Envelope } from '../model'

export const agreementUriPrefix = 'inkwell://agreement/'
export const agreementUri = (envelopeId: string) => agreementUriPrefix + envelopeId

function eventActor(source: AuditEvent | undefined, actor: Actor | null): EventActor {
  // The native preparation path supplies these identities from the Agent Door.
  const preparedBy = source?.detail.preparedBy as PreparedBy | undefined
  if (preparedBy) {
    const { agent, for: person, label } = preparedBy
    return { kind: 'agent', agent: { id: agent.id, name: agent.name }, for: { id: person.id, name: person.name }, label }
  }
  if (actor) return { kind: 'person', person: { id: actor.id, name: actor.name } }
  if (source && /^signer:\d+$/.test(source.actor)) {
    return { kind: 'person', person: { id: source.actor, name: 'Signer' } }
  }
  return { kind: 'business' }
}

export function agreementChangeEvent(before: Pick<Envelope, 'status'> | null, after: Pick<Envelope, 'id' | 'version' | 'status'>, actor: Actor | null, source?: AuditEvent): AgentEvent {
  const changed = before && before.status !== after.status
  return {
    id: id(),
    uri: agreementUri(after.id),
    type: !before ? 'agreement.created' : changed ? 'agreement.status_changed' : 'agreement.updated',
    actor: eventActor(source, actor),
    at: source?.at ?? now(),
    version: after.version,
    status: after.status,
    ...(changed ? { previousStatus: before.status } : {}),
  }
}

export function agreementEventWrite(db: D1Database, before: Envelope | null, after: Envelope, actor: Actor | null) {
  return eventWrite(db, agreementChangeEvent(before, after, actor, after.events[before?.events.length ?? 0]))
}

export function eraseAgreementEvents(db: D1Database, envelopeId: string) {
  // Keep only the opaque cursor position so erasure cannot strand another record's replay.
  return db.prepare(`UPDATE agent_door_events SET uri='',event='{"uri":""}' WHERE uri=?`).bind(agreementUri(envelopeId))
}
