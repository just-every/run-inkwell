import { blobWrites } from './blobs'
import { appendEvent, canonical, insist, now, sha256, type Actor, type Env, type Envelope } from './model'
import { atomic, envelopeInsertWrites, memberRoleSql, roleGuard } from './storage'
import { docusignId, emailAddress, entities, instant, readDocusignEvidence, readDocusignSource, type Entity, type SourceItem } from './docusign-source'

type Member = { id: string; email: string; name: string; role: string; status: string; version: number }
type Checkpoint = { id: string; digest: string; target_id: string; exists_now: number }
type Count = { in: number; carried: number; notCarried: number }
type ReceiptRow = SourceItem & { reason: string }
const memberRole = `CASE WHEN o.role='member' THEN ${memberRoleSql('o.id')} ELSE o.role END`
const mappedUserFields = new Set(['userId', 'userName', 'email', 'userStatus', 'permissionProfileName', 'isAdmin', 'loginStatus', 'userAddedToAccountDateTime'])
const stableId = async (values: string[]) => {
 const hash = await sha256(canonical(values))
 return [hash.slice(0, 8), hash.slice(8, 12), '5' + hash.slice(13, 16), '8' + hash.slice(17, 20), hash.slice(20, 32)].join('-')
}

// An overlapping search can repeat an identity. Only identical access facts may be collapsed.
function conflictingUserKeys(users: Record<string, unknown>[]) {
 const first = new Map<string, string>(), conflicts = new Set<string>()
 for (const user of users) {
  const id = String(user.userId).toLowerCase(), email = String(user.email).toLowerCase()
  const access = canonical([id, email, user.userStatus, user.loginStatus, user.permissionProfileName, user.isAdmin])
  for (const key of [id, email]) {
   if (first.has(key) && first.get(key) !== access) conflicts.add(key)
   first.set(key, access)
  }
 }
 return conflicts
}

export async function docusignImport(env: Env, actor: Actor, input: Record<string, unknown>, approved?: string) {
 const { account, envelopes, users, details } = readDocusignSource(input)
 const counts = Object.fromEntries(entities.map(entity => [entity, { in: 0, carried: 0, notCarried: 0 }])) as Record<Entity, Count>
 const notCarried: ReceiptRow[] = [], notes: ReceiptRow[] = [], carried: (SourceItem & { target?: string })[] = []
 const writes: D1PreparedStatement[] = [], matched = new Map<string, Member>()
 const bySourceUser = new Map<string, Member>()
 const at = now()
 const userKeys = await Promise.all(users.map(row => sha256(canonical([account, 'user', String(row.userId).toLowerCase()]))))
 const envelopeKeys = await Promise.all(envelopes.map(({ row }) => sha256(canonical([account, 'envelope', String(row.envelopeId).toLowerCase()]))))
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
 const conflicts = conflictingUserKeys(users)
 const seenUsers = new Set<string>(), seenEmails = new Set<string>()
 for (const [index, user] of users.entries()) {
  const sourceId = typeof user.userId === 'string' && user.userId ? user.userId : `row-${index + 1}`
  const item = { entity: 'users' as const, id: sourceId }
  const email = emailAddress(user.email) ? user.email.toLowerCase() : ''
  const role = user.permissionProfileName === 'DS Sender' ? 'sender' : user.permissionProfileName === 'DS Admin' ? 'admin' : ''
  const key = userKeys[index], digest = await sha256(canonical({ email, role, status: user.userStatus })), previous = checkpoints.get(key)
  const existing = byEmail.get(email)
  const reason = conflicts.has(sourceId.toLowerCase()) || conflicts.has(email) ? 'Conflicting source identity or access across directory rows.'
   : seenUsers.has(sourceId.toLowerCase()) || (email && seenEmails.has(email)) ? 'Duplicate source user ID or email.'
   : !email || !docusignId.test(sourceId) || typeof user.userName !== 'string' || !user.userName.trim() ? 'The source user has no usable ID, name or email.'
   : user.userStatus !== 'Active' ? 'Source account is not active. No account or invitation was created.'
   : user.loginStatus && !['true', 'false', 'password_active'].includes(String(user.loginStatus).toLowerCase()) ? 'The source login is restricted or unrecognized. Its access needs owner review.'
   : role === 'admin' && user.isAdmin !== undefined && String(user.isAdmin).toLowerCase() !== 'true'
    ? 'The admin profile conflicts with the source administrator flag. No administrator access was granted.'
   : !role ? 'This permission profile has no automatic Inkwell mapping. A viewer role would grant workspace-wide reads.'
   : previous && (previous.digest !== digest || existing?.id !== previous.target_id) ? 'Source identity or destination account differs from the recorded import.'
   : existing && (existing.status !== 'active' || (existing.role !== role && !(role === 'admin' && existing.role === 'owner')))
    ? 'An existing account has a different role or status. Its access was preserved.' : undefined
  seenUsers.add(sourceId.toLowerCase())
  if (email) seenEmails.add(email)
  if (reason || !email || typeof user.userName !== 'string') { tally(item, reason ?? 'Unusable source user.'); continue }
  let member = existing
  if (member) {
   matched.set(member.id, member)
   if (member.name !== user.userName) notes.push({ ...item, reason: 'Matched an existing account by email and kept its local display name.' })
  } else {
   const id = await stableId([account, 'user', sourceId.toLowerCase()])
   member = { id, email, name: user.userName, role, status: 'active', version: 1 }
   const created = instant(user.userAddedToAccountDateTime) ? Date.parse(user.userAddedToAccountDateTime) : Date.now()
   writes.push(env.DB.prepare("INSERT INTO oa_operators(id,email,display_name,role,status,created_at) VALUES(?,?,?,?,'active',?)")
    .bind(id, email, member.name, role === 'sender' ? 'member' : 'admin', created))
   if (role === 'sender') writes.push(env.DB.prepare('INSERT INTO iw_member_roles(operator_id,role,updated_at,updated_by) VALUES(?,?,?,?)')
    .bind(id, role, at, actor.id))
  }
  if (!previous) writes.push(check(key, digest, member.id))
  const omitted = Object.keys(user).filter(key => !mappedUserFields.has(key)).sort()
  if (omitted.length) notes.push({ ...item, reason: 'Source user fields without a destination mapping: ' + omitted.join(', ') })
  bySourceUser.set(sourceId.toLowerCase(), member)
  tally(item, undefined, member.id)
 }

 const purgePending = (state: unknown) => Boolean(state && state !== 'unpurged' && state !== 'documents_dequeued')
 const purgedIds = new Set(envelopes.filter(({ row }) => purgePending(row.purgeState)).map(({ row }) => String(row.envelopeId).toLowerCase()))
 const deletedIds = new Set(envelopes.filter(({ row, deleted }) => deleted || row.status === 'deleted' || row.deletedDateTime)
  .map(({ row }) => String(row.envelopeId).toLowerCase()))
 const seenEnvelopes = new Set<string>()
 for (const [index, { row }] of envelopes.entries()) {
  const sourceId = typeof row.envelopeId === 'string' && row.envelopeId ? row.envelopeId : `row-${index + 1}`
  const item = { entity: 'envelopes' as const, id: sourceId }
  if (seenEnvelopes.has(sourceId.toLowerCase())) { tally(item, 'Duplicate envelope ID in the saved listings.'); continue }
  seenEnvelopes.add(sourceId.toLowerCase())
  const { evidence, children, blobs, signers, omitted, uncollected, reason: evidenceProblem } = await readDocusignEvidence(account, sourceId, row, details.get(sourceId.toLowerCase()))
  const key = envelopeKeys[index], previous = checkpoints.get(key)
  const { envelope: envelopeSource } = evidence
  const sender = envelopeSource.sender as Record<string, unknown> | undefined
  const member = typeof sender?.userId === 'string' ? bySourceUser.get(sender.userId.toLowerCase()) : undefined
  const status = envelopeSource.status
  const digest = await sha256(canonical(evidence))
  const reason = deletedIds.has(sourceId.toLowerCase()) || envelopeSource.deletedDateTime ? 'The envelope is in the source Deleted folder.'
   : purgedIds.has(sourceId.toLowerCase()) || purgePending(envelopeSource.purgeState) ? 'The source purge state prevents retaining these documents.'
   : !['completed', 'declined', 'voided'].includes(String(row.status)) ? 'Live or draft workflow must finish in Docusign. Existing links and actions cannot transfer.'
   : !docusignId.test(sourceId) ? 'The source envelope has no valid Docusign envelope ID.'
   : evidenceProblem
   ?? (!member || !emailAddress(sender?.email) || member.email !== sender.email.toLowerCase()
    ? 'The source sender did not map to an active destination account. Ownership was not reassigned.'
    : previous && !previous.exists_now ? 'This previously imported envelope was erased. Reimport will not recreate it.'
    : previous && previous.digest !== digest ? 'This source ID already has different evidence. The stored record was preserved.' : undefined)
  for (const { problem, ...child } of children) tally(child, problem ?? (reason ? `Parent envelope was not carried. ${reason}` : undefined))
  if (reason || !member) { tally(item, reason ?? 'Unmapped source sender.'); continue }
  const id = previous?.target_id ?? await stableId([account, 'envelope', sourceId.toLowerCase()])
  const terminal = status === 'completed' ? envelopeSource.completedDateTime
   : status === 'voided' ? envelopeSource.voidedDateTime : envelopeSource.declinedDateTime
  if (uncollected.length) notes.push({ ...item, reason: 'Source response sets were not collected: ' + uncollected.join(', ') })
  if (omitted.length) notes.push({ ...item, reason: 'Omitted private access fields or inline file bodies: ' + omitted.join(', ') })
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
