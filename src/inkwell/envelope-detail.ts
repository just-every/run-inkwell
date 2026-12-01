import type { Actor, Env } from './model'
import { inboundAgreementView } from './agent-workflows'
import { insistAccess, mayShare } from './members'
import { presentEnvelope } from './search'
import { listShares } from './shares'
import { smsMessages } from './sms'
import { getEnvelope } from './storage'
import { envelopeTimeline } from './timeline'

/** The agreement detail shared by the workspace and the agent resource. */
export async function readEnvelopeDetail(env: Env, actor: Actor, id: string) {
  const envelope = await getEnvelope(env.DB, id)
  const access = await insistAccess(env, actor, envelope, 'view')
  const timeline = await envelopeTimeline(env, envelope)
  return {
    ...presentEnvelope(env, actor, envelope, access),
    ...(mayShare(actor, envelope) ? { shares: await listShares(env, envelope.id) } : {}),
    ...timeline,
    ...(actor.sessionId && access === 'edit' ? { inboundAgreement: await inboundAgreementView(env, actor, envelope) } : {}),
    messages: [...timeline.messages, ...await smsMessages(env, envelope.id)],
  }
}
