import { blobWrites } from './blobs'
import { appendEvent, canonical, insist, now, sha256, type Actor, type Env, type Envelope } from './model'
import { atomic, envelopeInsertWrites, memberRoleSql, roleGuard } from './storage'
import { docusignId, emailAddress, entities, instant, readDocusignEvidence, readDocusignSource, type Entity, type SourceItem } from './docusign-source'

type Member = { id: string; email: string; name: string; role: string; status: string; version: number }
type Checkpoint = { id: string; digest: string; target_id: string; exists_now: number }
type Count = { in: number; carried: number; notCarried: number }
type ReceiptRow = SourceItem & { reason: string }
const memberRole = `CASE WHEN o.role='member' THEN ${memberRoleSql('o.id')} ELSE o.role END`
const stableId = async (values: string[]) => {
 const hash = await sha256(canonical(values))
 return [hash.slice(0, 8), hash.slice(8, 12), '5' + hash.slice(13, 16), '8' + hash.slice(17, 20), hash.slice(20, 32)].join('-')
}

export async function docusignImport(env: Env, actor: Actor, input: Record<string, unknown>, approved?: string) {
 const { account, envelopes, users, details } = readDocusignSource(input)
 const counts = Object.fromEntries(entities.map(entity => [entity, { in: 0, carried: 0, notCarried: 0 }])) as Record<Entity, Count>
 const notCarried: ReceiptRow[] = [], notes: ReceiptRow[] = [], carried: (SourceItem & { target?: string })[] = []
 const writes: D1PreparedStatement[] = [], matched = new Map<string, Member>()
 const bySourceUser = new Map<string, Member>()
 const at = now()
 const userKeys = await Promise.all(users.map(row => sha256(canonical([account, 'user', row.userId]))))
 const envelopeKeys = await Promise.all(envelopes.map(({ row }) => sha256(canonical([account, 'envelope', row.envelopeId]))))
 const emails = users.flatMap(row => emailAddress(row.email) ? [row.email.toLowerCase()] : [])
 const [members, history] = await env.DB.batch<Member | Checkpoint>([
  env.DB.prepare(`SELECT o.id,o.email,o.display_name AS name,o.status,o.version,${memberRole} AS role FROM oa_operators o WHERE o.email IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(emails)),
  env.DB.prepare(`SELECT s.*,CASE WHEN e.id IS NULL THEN 0 ELSE 1 END AS exists_now FROM iw_docusign_sources s
   LEFT JOIN iw_envelopes e ON e.id=s.target_id WHERE s.id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify([...userKeys, ...envelopeKeys])),
 ])
 const byEmail = new Map((members.results as Member[]).map(row => [row.email, row]))
 const checkpoints = new Map((history.results as Checkpoint[]).map(row => [row.id, row]))
 const check = (key: string, digest: string, target: string) =>
  env.DB.prepare('INSERT INTO iw_docusign_sources(id,digest,target_id) VALUES(?,?,?)').bind(key, digest, target)
 const tally = (item: SourceItem, reason?: string, target?: string) => {
  const count = counts[item.entity]
  count.in++
  if (reason) {
   count.notCarried++
   notCarried.push({ ...item, reason })
  } else {
   count.carried++
   carried.push({ ...item, ...(target ? { target } : {}) })
  }
 }
 const seenUsers = new Set<string>(), seenEmails = new Set<string>()
 for (const [index, user] of users.entries()) {
  const sourceId = typeof user.userId === 'string' && user.userId ? user.userId : `row-${index + 1}`
  const item = { entity: 'users' as const, id: sourceId }
  const email = emailAddress(user.email) ? user.email.toLowerCase() : ''
  const role = user.permissionProfileName === 'DS Sender' ? 'sender' : user.permissionProfileName === 'DS Admin' ? 'admin' : ''
  const key = userKeys[index], digest = await sha256(canonical({ email, role, status: user.userStatus })), previous = checkpoints.get(key)
  const existing = byEmail.get(email)
  const reason = seenUsers.has(sourceId) || (email && seenEmails.has(email)) ? 'Duplicate source user ID or email.'
   : !email || !docusignId.test(sourceId) || typeof user.userName !== 'string' || !user.userName.trim() ? 'The source user has no usable ID, name or email.'
   : user.userStatus !== 'Active' ? 'Source account is not active. No account or invitation was created.'
   : !role ? 'This permission profile has no automatic Inkwell mapping. A viewer role would grant workspace-wide reads.'
   : previous && (previous.digest !== digest || (existing && existing.id !== previous.target_id)) ? 'Source identity or destination account differs from the recorded import.'
   : existing && (existing.status !== 'active' || (existing.role !== role && !(role === 'admin' && existing.role === 'owner')))
    ? 'An existing account has a different role or status. Its access was preserved.' : undefined
  seenUsers.add(sourceId)
  if (email) seenEmails.add(email)
  if (reason || !email || typeof user.userName !== 'string') { tally(item, reason ?? 'Unusable source user.'); continue }
  let member = existing
  if (member) {
   matched.set(member.id, member)
   if (member.name !== user.userName) notes.push({ ...item, reason: 'Matched an existing account by email and kept its local display name.' })
  } else {
   const id = previous?.target_id ?? await stableId([account, 'user', sourceId])
   member = { id, email, name: user.userName, role, status: 'active', version: 1 }
   const created = instant(user.userAddedToAccountDateTime) ? Date.parse(user.userAddedToAccountDateTime) : Date.now()
   writes.push(env.DB.prepare("INSERT INTO oa_operators(id,email,display_name,role,status,created_at) VALUES(?,?,?,?,'active',?)")
    .bind(id, email, member.name, role === 'sender' ? 'member' : 'admin', created))
   if (role === 'sender') writes.push(env.DB.prepare('INSERT INTO iw_member_roles(operator_id,role,updated_at,updated_by) VALUES(?,?,?,?)')
    .bind(id, role, at, actor.id))
  }
  if (!previous) writes.push(check(key, digest, member.id))
  bySourceUser.set(sourceId, member)
  tally(item, undefined, member.id)
 }

 const seenEnvelopes = new Set<string>()
 for (const [index, { row, deleted }] of envelopes.entries()) {
  const sourceId = typeof row.envelopeId === 'string' && row.envelopeId ? row.envelopeId : `row-${index + 1}`
  const item = { entity: 'envelopes' as const, id: sourceId }
  if (seenEnvelopes.has(sourceId)) { tally(item, 'Duplicate envelope ID in the saved listings.'); continue }
  seenEnvelopes.add(sourceId)
  const { evidence, children, blobs, signers, omitted, reason: evidenceProblem } = await readDocusignEvidence(sourceId, row, details[sourceId])
  const key = envelopeKeys[index], previous = checkpoints.get(key)
  const { envelope: envelopeSource } = evidence
  const sender = envelopeSource.sender as Record<string, unknown> | undefined
  const member = typeof sender?.userId === 'string' ? bySourceUser.get(sender.userId) : undefined
  const status = envelopeSource.status
  const digest = await sha256(canonical(evidence))
  const reason = deleted || row.status === 'deleted' ? 'The envelope is in the source Deleted folder.'
   : !['completed', 'declined', 'voided'].includes(String(row.status)) ? 'Live or draft workflow must finish in Docusign. Existing links and actions cannot transfer.'
   : !docusignId.test(sourceId) ? 'The source envelope has no valid Docusign envelope ID.'
   : evidenceProblem
   ?? (!member || !emailAddress(sender?.email) || member.email !== sender.email.toLowerCase()
    ? 'The source sender did not map to an active destination account. Ownership was not reassigned.'
    : previous && !previous.exists_now ? 'This previously imported envelope was erased. Reimport will not recreate it.'
    : previous && previous.digest !== digest ? 'This source ID already has different evidence. The stored record was preserved.' : undefined)
  for (const { problem, ...child } of children) tally(child, problem ?? (reason ? `Parent envelope was not carried. ${reason}` : undefined))
  if (reason || !member) { tally(item, reason ?? 'Unmapped source sender.'); continue }
  const id = previous?.target_id ?? await stableId([account, 'envelope', sourceId])
  const terminal = status === 'completed' ? envelopeSource.completedDateTime
   : status === 'voided' ? envelopeSource.voidedDateTime : envelopeSource.declinedDateTime
  if (omitted.length) notes.push({ ...item, reason: 'Did not carry source access secrets or old signing links. Fields: ' + omitted.join(', ') })
  if (!instant(terminal)) notes.push({ ...item, reason: 'No source terminal instant. Retention uses the import time.' })
  tally(item, undefined, id)
  if (previous) continue
  const envelope: Envelope = {
   id, version: 1, title: envelopeSource.emailSubject as string, filename: evidence.artifacts[0].name,
   status: 'imported', imported: true, createdBy: member.id, createdAt: new Date(envelopeSource.createdDateTime as string).toISOString(),
   expiresAt: at, fields: [], pageSizes: [], signers, events: [], originalSha256: '',
   docusign: evidence, source: { provider: 'docusign', id: sourceId, account, status, ownerEmail: member.email, importedAt: at,
    ...(instant(terminal) ? { terminalAt: terminal } : { basis: 'terminal time not in the source' }) },
  }
  await appendEvent(envelope, 'envelope.imported', actor.id, { source: envelope.source, evidenceSha256: digest }, at)
  writes.push(check(key, digest, id), ...envelopeInsertWrites(env.DB, envelope),
   ...[...blobs].flatMap(([kind, bytes]) => blobWrites(env.DB, id, kind, bytes)))
 }
 const fingerprint = await sha256(canonical({ input, carried, notCarried, notes }))
 const receipt = { fingerprint, counts, notCarried, notes, carried }
 if (approved === undefined) return receipt
 insist(approved === fingerprint, 'Review this export again. The file or its destination mapping changed.', 409)
 const baseline = JSON.stringify([...matched.values()])
 await atomic(env.DB, [roleGuard(actor, ['owner']), {
  sql: `NOT EXISTS (SELECT 1 FROM json_each(?) m LEFT JOIN oa_operators o ON o.id=json_extract(m.value,'$.id')
   WHERE o.id IS NULL OR o.version!=json_extract(m.value,'$.version') OR o.email!=json_extract(m.value,'$.email')
    OR o.display_name!=json_extract(m.value,'$.name') OR o.status!='active' OR (${memberRole})!=json_extract(m.value,'$.role'))`,
  values: [baseline],
 }, {
  sql: `NOT EXISTS (SELECT 1 FROM json_each(?) j LEFT JOIN iw_envelopes e ON e.id=j.value WHERE e.id IS NULL)`,
  values: [JSON.stringify([...checkpoints.values()].filter(row => row.exists_now).map(row => row.target_id))],
 }], writes)
 return receipt
}
