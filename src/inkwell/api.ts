import { pinRevision } from './approved-revision'
import { inkwellAgentDoor } from './door/index.ts'
import { prepareSalesforceEnvelope } from './salesforce'
import { getSalesforceWriteback, retrySalesforceWriteback } from './salesforce-writeback'
import { salesforceSyncConfig, salesforceSyncProgress, salesforceSyncOperation } from './salesforce-sync'
import { salesforceNativeAdministrator } from './salesforce-envelope-authority'
import { noticeReconciliation, repairNoticeConnection } from './notice-reconciliation'
import { deliveryReconciliation, repairDeliveryRecords } from './delivery-reconciliation'
import { prepareHubspotEnvelope } from './hubspot-envelope'
import { getHubspotWriteback, retryHubspotWriteback } from './hubspot-writeback'
import { hubspotSyncConfig, hubspotSyncProgress, hubspotSyncOperation } from './hubspot-sync'
import { remoteImportJob } from './remote-import-jobs'
import { draftFromDealContext, configureInbound, inboundGrantView, informationView, requestInformation, returnInbound, informationArtifact } from './agent-workflows'
import { microsoftSource, microsoftReply } from './microsoft'
import { previewRemoteImport, applyRemoteImport, previewDocusignReport } from './remote-import'
import { DOCUSIGN_REPORT_BYTES } from './docusign-report'
import { receiveGoogleReplies } from './google-replies'
import { googleDrive, googleMessage, googleAttachment } from './google'
import { matchedRoutes } from 'hono/route'
import { withAuditDatabase } from './account-audit-db'
import { listAccountAudit, auditCsv } from './account-audit'
import {apiMode} from './test-mode'
import { bulkIndex,previewBulk,bulkView,correctBulkRow,approveBulk,processBulk,saveBulkList } from './bulk'
import { paymentSessionState } from './payment-state'
import { startSigningPayment, checkSigningPayment } from './payments'
import { embedOrigins, changeEmbedOrigin, createEmbed, embedAudit } from './embedding'
import { embedResponse } from './embed-response'
import { filingView, saveFiling, retryFiling } from './filing'
import { chestSource, chestSources, chestSourceReady } from './chest'
import { onboardingActivity, onboardingRuleView, saveOnboardingRule } from './onboarding-tasks'
import { startProviderAuth, checkProviderAuth, providerAuthView } from './provider-auth'
import { usageView, setUsagePolicy } from './usage'
import { envelopeFolders, changeFolder, changeEnvelopeFolder } from './envelope-folders'
import { envelopeCsv } from './envelope-metadata'
import { submitForm } from './form-submissions'
import { formPermissions, setFormPermission, listForms, publishForm, disableForm, publicForm, formQr, requestFormCode, verifyFormEmail } from './web-forms'
import { apiKeyPermissions,setApiKeyPermission } from './api-key-permissions'
import { dispatchSms } from './sms'
import { receiveSmsReply } from './sms-replies'
import { previewComposition, combineTemplates } from './template-combine'
import { nominateWitnesses } from './witnesses'
import {completeDelegation} from './recipient-delegation'
import { completeRecipient } from './recipient-actions'
import { verifySignerIdentity, enrollPassword, authenticateSigner, endSignerIdentity } from './compliance/identity'
import { complianceRecords, saveComplianceRecord, signingMeanings } from './compliance/records'
import { uploadPdf, uploadedBytes, uploadWord } from './documents'
import { templateOriginal } from './template-documents'
import { assignTemplateBrand, loadTemplate } from './templates'
import { download } from './blobs'
import { commentView, memberCommentParticipant, signerCommentParticipant, writeComment } from './comments'
import { setFollowup, resumeFollowup, followupView } from './followup-store'
import { receiveFollowupReply } from './followup-inbound'
import { apiOpenApi } from './api-openapi'
import { apiCredentialLabel } from './api-command'
import {
  authenticateOAuthAccess, beginOAuthConsent, disableOAuthClient, disconnectOAuthGrant, finishOAuthConsent,
  oauthAppsPath, oauthAuthorization, oauthAuthorizePath, oauthConnections, oauthRevoke, oauthRevokePath,
  oauthRoles, oauthSignInReturnTo, oauthToken, oauthTokenPath, readOAuthForm, registerOAuthClient,
} from './oauth'
import { oauthAppsPage, oauthConsentPage, oauthPageError } from './oauth-pages'
import { apiCommandActor, apiKeyContext, authenticateApiKey, changeApiKey, listApiKeys, type ApiScope } from './api-keys'
import { admitApiRequest, ApiRateLimit } from './api-limits'
import { saveSendPolicyScope, sendPolicyScopes, encodedScope, principalScopes, senderPermissions } from './send-policy-scopes'
import { envelopeDefaultHistory, envelopeDefaults, setEnvelopeDefaults } from './envelope-defaults'
import { freeFormPolicy, freeFormHistory, setFreeFormPolicy } from './freeform-policy'
import { sendPolicy, sendSources, sendPolicies, sendPolicyHistory, setSendPolicy } from './send-policies'
import { addSupplement, removeSupplement, supplementDocument, acknowledgeSupplement } from './supplements'
import { enablePart11, requestSignatureCode } from './compliance/part11'
import { healthcareProfile, accessReview, setHealthcareProfile } from './compliance/profile'
import { templateProposals, applyTemplateProposal } from './template-maintenance'
import { hostSigning, hostedCookie } from './in-person'
import { Hono, type Context } from 'hono'
import { deploymentHealth } from '../base/deployment-health'
import { operatorAuth, runtimeBindings, type Bindings } from '../auth.server'
import { Refusal, clientEvidence, insist, object, text, sha256, canonical, type Actor, type Env, type Role } from './model'
import { getEnvelope, memberRoleSql, previousCommand } from './storage'
import { insistAccess, listDepartingSenders, listPeople, mayShare, setMemberRole, transferMemberWork } from './members'
import { shareEnvelope, unshareEnvelope } from './shares'
import { updateDraft } from './drafts'
import { approvalView, setAccountApproval } from './internal-approval'
import { listGroups, saveGroup } from './signing-groups'
import { decideInternalApproval, prepareEnvelope, approveEnvelope, copyEnvelope, voidEnvelope, envelopeArtifact, verifyEnvelope } from './envelopes'
import { authenticateAgent, issueAgent, revokeAgent, listAgents } from './agents'
import { dispatchMail } from './mail'
import { activityFeed, noticeSettings, saveNoticeSettings } from './notices'
import { receiveDeliveryEvents } from './delivery'
import { readEnvelopeDetail } from './envelope-detail'
import { mailSuppressed, reissueInvitation } from './manual-invitations'
import { openOwnSigning } from './own-signing'
import { readBytes } from './body'
import { publicVerification } from './verification'
import { extendEnvelope } from './expiry'
import { remindNow } from './reminders'
import { alertBounces, correctBounced } from './bounces'
import { correctEnvelope } from './corrections'
import { reassignSigning } from './reassign'
import { previewWordTemplate } from './template-word'
import { approveTemplateStage, listTemplates, removeTemplate, saveTemplate, templateDocument, templateFromEnvelope, updateTemplate, useTemplate } from './templates'
import { listSigningBrands, saveSigningBrand } from './brands'
import { matchTemplates } from './template-match'
import { documentFields, readAnchors } from './document-fields'
import { fromBase64 } from './blobs'
import { parsePdf } from './pdf'
import { createFolder, shareTemplate, unshareTemplate } from './template-shares'
import { resendInvitation } from './resend'
import { holdEnvelope, liftHold, retentionView, setRetention } from './retention'
import { reviewPaper, uploadPaper } from './paper'
import { saveProgress } from './progress'
import { importContacts, recentRecipients, removeContact, saveContact, searchContacts } from './contacts'
import { presentEnvelope, searchEnvelopes } from './search'
import { envelopeReport, reportCsv } from './reports'
import { savedSignature, sessionMember } from './saved-marks'
import { sendCompletedCopy, completedCopyDelivery, copyArtifact, copyContext, copyView, requestCopyCode, setCompletedCopies, verifyCopyCode } from './completed-copies'
import { signingContext, signingView, signingDocument, requestCode, verifyCode, signEnvelope, declineEnvelope, signerArtifact, enterAccessCode, acceptDisclosure, withdrawConsent, openLink } from './signing'
/** ROUTE-009 and SIGNX-002: the member's saved name and mark, offered on their in-app signing page. */
const savedMarkView=async(env: Env,member: string)=>{const saved=await savedSignature(env,member);return {savedInitials:saved?.initials??null,savedSignature:saved?.signature??null,savedMark:saved?{adoption:saved.adoption,...(saved.imageBase64?{imageBase64:saved.imageBase64}:{})}:null}}
export async function requireActor(request: Request, original: Bindings, roles: readonly Role[] = ['owner','admin','sender','viewer']):Promise<Actor> { insist(!request.headers.has('authorization'),'Bearer credentials cannot use member-session routes.',403);const env=runtimeBindings(original),session=await operatorAuth(env).getSession(request);insist(session,'Sign in to continue.',401);const role=(session.operator.role==='member'?(await env.DB.prepare(`SELECT ${memberRoleSql('?')} AS role`).bind(session.operator.id).first<{role:Role}>())!.role:session.operator.role) as Role;insist(roles.includes(role),'Your role does not allow this action.',403);return{id:session.operator.id,name:session.operator.displayName,email:session.operator.email,role,version:session.operator.version,sessionId:session.id,sessionSecondFactor:session.secondFactor} }
export function sameOrigin(request: Request, original: Bindings) { const env=runtimeBindings(original),origin=request.headers.get('origin');insist(origin===new URL(env.AUTH_ORIGIN).origin&&new URL(request.url).origin===new URL(env.AUTH_ORIGIN).origin,'Use this application’s own page to make changes.',403);insist(request.headers.get('sec-fetch-site')!=='cross-site','Cross-site changes are not allowed.',403) }
/** Bound JSON reads before decoding a base64 upload. */
export async function readJson(request: Request, max=3_000_000) { insist(request.headers.get('content-type')?.split(';')[0]==='application/json','Send JSON with Content-Type application/json.',415);const bytes=await readBytes(request,max);try{return object(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes)))}catch(error){if(error instanceof Refusal)throw error;throw new Refusal('Provide valid JSON.')} }
type ApiContext = { Bindings: Bindings; Variables: { apiPrincipal: string } }
export const api=new Hono<ApiContext>()
api.use('*',async(c,next)=>{
 const native=runtimeBindings(c.env);c.env=native
 if(c.req.path.startsWith('/api/') && matchedRoutes(c).some(route=>route.method!=='ALL')) {
  const memberRoute=c.req.path==='/api/inkwell'||c.req.path.startsWith('/api/inkwell/')
  const session=memberRoute?await operatorAuth(native).getSession(c.req.raw):null
  c.env={...native,DB:withAuditDatabase(native.DB,session?.operator.id??{kind:'system',id:'authentication'})}
 }
 await next()
 c.header('cache-control','no-store')
 if (!c.res.headers.has('referrer-policy')) c.header('referrer-policy','no-referrer')
 c.header('x-content-type-options','nosniff')
})
// COMPLY-002: only successful client requests count for the bound member.
// The outer compliance dispatcher retains fixed-schema logs without credentials, URLs or document content.
api.use('/api/v1/*', async (c, next) => {
  if (c.req.path !== '/api/v1/openapi.json') {
    const actor = await authenticateApiClient(c.req.raw, c.env)
    c.env = { ...c.env, DB: withAuditDatabase(runtimeBindings(c.env).DB, apiCredentialLabel(actor)!) }
    await admitApiRequest(c.env, actor.oauth?.grantId ?? actor.apiKeyId!)
  }
  await next()
  const principal = c.get('apiPrincipal')
  if (principal && c.res.status < 400) await c.env.DB.prepare(`INSERT INTO iw_member_access(operator_id,last_access_at) VALUES(?,?)
    ON CONFLICT(operator_id) DO UPDATE SET last_access_at=MAX(iw_member_access.last_access_at,excluded.last_access_at)`).bind(principal, new Date().toISOString()).run()
})
function authenticateApiClient(request: Request, env: Bindings, scope?: ApiScope) {
  const header = request.headers.get('authorization') ?? ''
  return header.startsWith('Bearer iwa_') ? authenticateOAuthAccess(header, env, scope) : authenticateApiKey(request, env, scope)
}
async function apiClient(c: Context<ApiContext>, scope: ApiScope) {
  const actor = await authenticateApiClient(c.req.raw, c.env, scope)
  c.set('apiPrincipal', actor.id); return actor
}
api.use('/api/embed/*',async(c,next)=>{const response=await embedResponse(c.req.raw,c.env,async(request,scope)=>await api.fetch(request,scope,c.executionCtx));if(response)return response;await next()})
api.onError(async(error,c)=>{if(c.req.path.startsWith('/api/inkwell/embed'))await embedAudit(c.env,'opaque:'+await sha256(c.req.header('cf-connecting-ip')??'unavailable'),'authority.refused','',{purpose:'authorization',outcome:'refused',status:error instanceof Refusal?error.status:500}).run();if(error instanceof ApiRateLimit)c.header('Retry-After',String(error.retryAfter));return c.json({error:error instanceof Refusal?error.message:'The request could not be completed. Please try again.',...(error instanceof Refusal&&error.code?{code:error.code}:{})},(error instanceof Refusal?error.status:500) as 400)})
api.get('/api/inkwell/embed-origins',async c=>{await requireActor(c.req.raw,c.env,['owner','admin']);return c.json(await embedOrigins(c.env))})
api.post('/api/inkwell/embed-origins',async c=>{sameOrigin(c.req.raw,c.env);return c.json(await changeEmbedOrigin(c.env,await requireActor(c.req.raw,c.env,['owner','admin']),c.req.raw,await readJson(c.req.raw,4096)))})
api.post('/api/inkwell/embeds',async c=>{sameOrigin(c.req.raw,c.env);return c.json(await createEmbed(c.env,await requireActor(c.req.raw,c.env,['owner','admin']),c.req.raw,await readJson(c.req.raw,4096)))})
api.post('/api/sign/:token/payment/start',async c=>{sameOrigin(c.req.raw,c.env);return c.json(await startSigningPayment(c.env,await signingContext(c.env,c.req.param('token'),c.req.raw),await readJson(c.req.raw,4096)))})
api.post('/api/sign/:token/payment/check',async c=>{sameOrigin(c.req.raw,c.env);return c.json(await checkSigningPayment(c.env,await signingContext(c.env,c.req.param('token'),c.req.raw)))})
api.get('/api/inkwell/audit',async c=>{await requireActor(c.req.raw,c.env,['owner','admin']);return c.json(await listAccountAudit(c.env,new URL(c.req.url).searchParams))})
api.get('/api/inkwell/audit.csv',async c=>{await requireActor(c.req.raw,c.env,['owner','admin']);return new Response(await auditCsv(c.env,new URL(c.req.url).searchParams),{headers:{'content-type':'text/csv; charset=utf-8','content-disposition':'attachment; filename="inkwell-account-audit.csv"'}})})
api.get('/health',c=>c.json({status:'ok',product:'Inkwell',...deploymentHealth(c.env)}))
// MANAGE-001: the workspace is who is signed in, their agent tokens and people; envelopes are read a page or one at a time.
api.get('/api/inkwell',async c=>{const actor=await requireActor(c.req.raw,c.env);return c.json({actor:{id:actor.id,name:actor.name,email:actor.email,role:actor.role,senderPermissions:senderPermissions(actor.role,actor.role==='sender'?(await principalScopes(c.env,actor.id)).list:[])},agents:actor.role==='owner'?await listAgents(c.env):[],people:['owner','admin'].includes(actor.role)?await listPeople(c.env):[],...(['owner','admin'].includes(actor.role)?{departingSenders:await listDepartingSenders(c.env),settings:{envelopeDefaults:await envelopeDefaults(c.env),freeForm:await freeFormPolicy(c.env),freeFormHistory:await freeFormHistory(c.env),completedCopies:await completedCopyDelivery(c.env),retention:await retentionView(c.env),healthcare:await healthcareProfile(c.env),internalApproval:await approvalView(c.env),sendPolicies:await sendPolicies(c.env),sendPolicyHistory:await sendPolicyHistory(c.env)}}:{}),...(actor.role==='viewer'?{}:{signingGroups:await listGroups(c.env)})})})
api.post('/api/inkwell/salesforce/prepare',async c=>{
 sameOrigin(c.req.raw,c.env)
 const actor=await requireActor(c.req.raw,c.env,['owner','admin']);salesforceNativeAdministrator(actor)
 const input=await readJson(c.req.raw,32768),commandId=text(input.commandId,'a command ID',100),fingerprint=await sha256(canonical({salesforce:input}))
 const result=await previousCommand(c.env.DB,actor.id,commandId,fingerprint)??await prepareSalesforceEnvelope(c.env,{actor,commandId,fingerprint,client:clientEvidence(c.req.raw)},input)
 if(input.send===true){await dispatchMail(c.env,(result as {id:string}).id);await dispatchSms(c.env,(result as {id:string}).id)}
 return c.json(result)
})
api.get('/api/inkwell/salesforce/config',async c=>c.json(await salesforceSyncConfig(c.env,await requireActor(c.req.raw,c.env,['owner','admin']))))
api.get('/api/inkwell/salesforce/progress',async c=>c.json(await salesforceSyncProgress(c.env,await requireActor(c.req.raw,c.env,['owner','admin']))))
api.post('/api/inkwell/salesforce/sync',async c=>{sameOrigin(c.req.raw,c.env);return c.json(await salesforceSyncOperation(c.env,await requireActor(c.req.raw,c.env,['owner','admin']),await readJson(c.req.raw,1200000)))})
api.get('/api/inkwell/salesforce/envelopes/:id/writeback',async c=>c.json(await getSalesforceWriteback(c.env,await requireActor(c.req.raw,c.env,['owner','admin']),c.req.param('id'))))
api.post('/api/inkwell/salesforce/envelopes/:id/writeback',async c=>{sameOrigin(c.req.raw,c.env);return c.json(await retrySalesforceWriteback(c.env,await requireActor(c.req.raw,c.env,['owner','admin']),c.req.param('id')))})
api.get('/api/inkwell/salesforce/writebacks',async c=>{
 const actor=await requireActor(c.req.raw,c.env,['owner','admin']);salesforceNativeAdministrator(actor)
 const rows=(await c.env.DB.prepare("SELECT s.envelope_id AS id,json_extract(e.data,'$.title') AS title FROM iw_salesforce_envelopes s JOIN iw_envelopes e ON e.id=s.envelope_id ORDER BY s.authorized_at DESC LIMIT 50").all<{id:string;title:string}>()).results
 return c.json({owner:actor.role==='owner',jobs:await Promise.all(rows.map(async row=>({...await getSalesforceWriteback(c.env,actor,row.id),title:row.title})))})
})
api.post('/api/inkwell/hubspot/prepare',async c=>{
 sameOrigin(c.req.raw,c.env)
 const actor=await requireActor(c.req.raw,c.env,['owner','admin']),input=await readJson(c.req.raw,32768),commandId=text(input.commandId,'a command ID',100),fingerprint=await sha256(canonical({hubspot:input}))
 const previous=await previousCommand(c.env.DB,actor.id,commandId,fingerprint)
 const result=previous??await prepareHubspotEnvelope(c.env,{actor,commandId,fingerprint,client:clientEvidence(c.req.raw)},input)
 if(input.send===true){await dispatchMail(c.env,(result as {id:string}).id);await dispatchSms(c.env,(result as {id:string}).id)}
 return c.json(result)
})
api.get('/api/inkwell/envelopes/:id/delivery-reconciliation',async c=>c.json(await deliveryReconciliation(c.env,await requireActor(c.req.raw,c.env,['owner']),c.req.param('id'))))
api.post('/api/inkwell/envelopes/:id/delivery-reconciliation',async c=>{
 sameOrigin(c.req.raw,c.env)
 const actor=await requireActor(c.req.raw,c.env,['owner']),input:Record<string,unknown>={...object(await readJson(c.req.raw,4096)),id:c.req.param('id')},commandId=text(input.commandId,'a command ID',100),fingerprint=await sha256(canonical(input))
 return c.json(await repairDeliveryRecords(c.env,{actor,commandId,fingerprint,client:clientEvidence(c.req.raw)},input))
})
api.get('/api/inkwell/hubspot/envelopes/:id/writeback',async c=>c.json(await getHubspotWriteback(c.env,await requireActor(c.req.raw,c.env,['owner','admin']),c.req.param('id'))))
api.post('/api/inkwell/hubspot/envelopes/:id/writeback',async c=>{
 sameOrigin(c.req.raw,c.env)
 const actor=await requireActor(c.req.raw,c.env,['owner','admin']),input:Record<string,unknown>={...await readJson(c.req.raw,4096),id:c.req.param('id')},commandId=input.commandId===undefined?crypto.randomUUID():text(input.commandId,'a command ID',100),fingerprint=await sha256(canonical(input))
 return c.json(await retryHubspotWriteback(c.env,{actor,commandId,fingerprint,client:clientEvidence(c.req.raw)},input))
})
api.get('/api/inkwell/hubspot/writebacks',async c=>{
 const actor=await requireActor(c.req.raw,c.env,['owner','admin'])
 const rows=(await c.env.DB.prepare("SELECT h.envelope_id AS id,json_extract(e.data,'$.title') AS title FROM iw_hubspot_envelopes h JOIN iw_envelopes e ON e.id=h.envelope_id ORDER BY h.authorized_at DESC LIMIT 50").all<{id:string;title:string}>()).results
 return c.json({owner:actor.role==='owner',jobs:await Promise.all(rows.map(async row=>({...await getHubspotWriteback(c.env,actor,row.id),title:row.title})))})
})
api.get('/api/inkwell/hubspot/config',async c=>c.json(await hubspotSyncConfig(c.env,await requireActor(c.req.raw,c.env,['owner','admin']))))
api.get('/api/inkwell/hubspot/progress',async c=>c.json(await hubspotSyncProgress(c.env,await requireActor(c.req.raw,c.env,['owner','admin']))))
api.post('/api/inkwell/hubspot/sync',async c=>{sameOrigin(c.req.raw,c.env);return c.json(await hubspotSyncOperation(c.env,await requireActor(c.req.raw,c.env,['owner','admin']),await readJson(c.req.raw,1200000)))})
api.post('/api/inkwell/microsoft/source',async c=>{sameOrigin(c.req.raw,c.env);return c.json(await microsoftSource(c.env,await requireActor(c.req.raw,c.env,['owner','admin']),await readJson(c.req.raw,8192)))})
api.post('/api/inkwell/microsoft/replies',async c=>{sameOrigin(c.req.raw,c.env);return c.json(await microsoftReply(c.env,await requireActor(c.req.raw,c.env,['owner','admin']),await readJson(c.req.raw,4096)))})
api.post('/api/inkwell/google/replies',async c=>await receiveGoogleReplies(c.env,c.req.raw))
// Google import uses the native administrator session; it never sends or changes a message.
api.post('/api/inkwell/google',async c=>{
 sameOrigin(c.req.raw,c.env)
 const actor=await requireActor(c.req.raw,c.env,['owner','admin']),body=await readJson(c.req.raw,4096)
 if(body.kind==='drive')return c.json(await googleDrive(c.env,body.id))
 if(body.kind==='message')return c.json(await googleMessage(c.env,body.id,actor.email))
 insist(body.kind==='attachment','Choose a Google source.')
 return c.json(await googleAttachment(c.env,body.id,body.attachmentId,actor.email))
})
api.get('/api/inkwell/chest/sources', async c => {
 await requireActor(c.req.raw, c.env, ['owner','admin','sender'])
 const cursor = c.req.query('cursor')
 insist(cursor === undefined || cursor.length <= 1000, 'Choose a valid Chest page.')
 return c.json(await chestSources(c.env, cursor))
})
api.post('/api/inkwell/chest/sources', async c => {
 sameOrigin(c.req.raw, c.env)
 await requireActor(c.req.raw, c.env, ['owner','admin','sender'])
 const { id } = await readJson(c.req.raw, 4096)
 return c.json(await chestSource(c.env, id))
})
api.get('/api/inkwell/filing',async c=>c.json(await filingView(c.env,await requireActor(c.req.raw,c.env,['owner','admin']))))
api.post('/api/inkwell/filing',async c=>{
 sameOrigin(c.req.raw,c.env)
 const actor=await requireActor(c.req.raw,c.env,['owner','admin']),body=object(await readJson(c.req.raw,8192)),commandId=text(body.commandId,'a command ID',100),fingerprint=await sha256(canonical({filing:body}))
 const previous=await previousCommand(c.env.DB,actor.id,commandId,fingerprint)
 if(previous)return c.json(previous)
 return c.json(await saveFiling(c.env,{actor,commandId,fingerprint,client:clientEvidence(c.req.raw)},body))
})
api.post('/api/inkwell/filing/retry',async c=>{
 sameOrigin(c.req.raw,c.env)
 return c.json(await retryFiling(c.env,await requireActor(c.req.raw,c.env,['owner','admin']),object(await readJson(c.req.raw,4096))))
})
api.get('/api/inkwell/usage',async c=>{await requireActor(c.req.raw,c.env,['owner','admin']);return c.json(await usageView(c.env,new URL(c.req.url).searchParams.get('month')??undefined))})
api.get('/api/inkwell/compliance/part11',async c=>{await requireActor(c.req.raw,c.env,['owner','admin']);return c.json(await complianceRecords(c.env))})
api.post('/api/inkwell/compliance/password',async c=>{sameOrigin(c.req.raw,c.env);return c.json(await enrollPassword(c.env,await requireActor(c.req.raw,c.env),await readJson(c.req.raw,4096)))})
api.post('/api/inkwell/compliance/identity/end',async c=>{sameOrigin(c.req.raw,c.env);c.header('set-cookie',await endSignerIdentity(c.env,c.req.raw));return c.json({ok:true})})
api.get('/api/inkwell/compliance/access-review',async c=>c.json(await accessReview(c.env,await requireActor(c.req.raw,c.env,['owner','admin']))))
api.get('/api/inkwell/envelopes.csv',async c=>{const actor=await requireActor(c.req.raw,c.env);return new Response(await envelopeCsv(c.env,actor,new URL(c.req.url).searchParams),{headers:{'content-type':'text/csv; charset=utf-8','content-disposition':'attachment; filename=envelopes.csv','cache-control':'no-store'}})})
api.get('/api/inkwell/envelopes',async c=>{const actor=await requireActor(c.req.raw,c.env);return c.json(await searchEnvelopes(c.env,actor,new URL(c.req.url).searchParams))})
// MANAGE-004: the envelope report over whole days in the account's zone, as JSON or as the same numbers in CSV.
api.get('/api/inkwell/reports/envelopes',async c=>{const actor=await requireActor(c.req.raw,c.env);return c.json(await envelopeReport(c.env,actor,new URL(c.req.url).searchParams))})
api.get('/api/inkwell/reports/envelopes.csv',async c=>{const actor=await requireActor(c.req.raw,c.env),report=await envelopeReport(c.env,actor,new URL(c.req.url).searchParams);return new Response(reportCsv(report),{headers:{'content-type':'text/csv; charset=utf-8','content-disposition':`attachment; filename="inkwell-envelopes-${report.from}-to-${report.to}.csv"`}})})
api.get('/api/inkwell/envelopes/:id',async c=>{const actor=await requireActor(c.req.raw,c.env);return c.json({envelope:await readEnvelopeDetail(c.env,actor,c.req.param('id'))})})
// TMPL-001: the templates this person may use (their own; owners and admins see all).
// TMPL-002: with folders and shares, searched by name or tag (`q`) and by folder.
api.get('/api/inkwell/templates',async c=>{const actor=await requireActor(c.req.raw,c.env,['owner','admin','sender']);return c.json(await listTemplates(c.env,actor,new URL(c.req.url).searchParams))})
// TMPL-005: the templates whose document an upload on the prepare screen matches; nothing is placed or stored.
// PREP-007: the fields an upload carries itself (text tags, anchors and PDF form fields), placed on the prepare screen
// for the sender to keep or change; nothing is stored.
api.post('/api/inkwell/documents/uploads',async c=>{sameOrigin(c.req.raw,c.env);const actor=await requireActor(c.req.raw,c.env,['owner','admin','sender']);return c.json(await uploadPdf(c.env,actor,c.req.raw))})
api.post('/api/inkwell/documents/word',async c=>{sameOrigin(c.req.raw,c.env);const actor=await requireActor(c.req.raw,c.env,['owner','admin','sender']);return uploadWord(c.env,actor,c.req.raw)})
api.put('/api/inkwell/documents/uploads/:id/parts/:part',async c=>{sameOrigin(c.req.raw,c.env);const actor=await requireActor(c.req.raw,c.env,['owner','admin','sender']);return c.json(await uploadPdf(c.env,actor,c.req.raw,c.req.param('id'),c.req.param('part')))})
api.post('/api/inkwell/documents/fields',async c=>{sameOrigin(c.req.raw,c.env);const actor=await requireActor(c.req.raw,c.env,['owner','admin','sender']);const input=object(await readJson(c.req.raw)),{document,pageSizes}=await parsePdf(input.uploadId?(await uploadedBytes(c.env,actor,input.uploadId)).bytes:fromBase64(input.pdfBase64));return c.json({fields:await documentFields(document,pageSizes,readAnchors(input.anchors))})})
api.post('/api/inkwell/templates/word-preview', async c => {
  sameOrigin(c.req.raw, c.env)
  await requireActor(c.req.raw, c.env, ['owner', 'admin', 'sender'])
  return previewWordTemplate(c.env, await readJson(c.req.raw))
})
api.post('/api/inkwell/templates/compose-preview',async c=>{sameOrigin(c.req.raw,c.env);const actor=await requireActor(c.req.raw,c.env,['owner','admin','sender']);return c.json(await previewComposition(c.env,actor,await readJson(c.req.raw,16384)))})
api.post('/api/inkwell/templates/match',async c=>{sameOrigin(c.req.raw,c.env);const actor=await requireActor(c.req.raw,c.env,['owner','admin','sender']);return c.json(await matchTemplates(c.env,actor,await readJson(c.req.raw)))})
api.get('/api/inkwell/templates/:id/proposals',async c=>{const actor=await requireActor(c.req.raw,c.env,['owner','admin','sender']);return c.json(await templateProposals(c.env,actor,c.req.param('id')))})
api.get('/api/inkwell/templates/:id/onboarding-rule', async c => {
 const actor = await requireActor(c.req.raw, c.env, ['owner'])
 return c.json(await onboardingRuleView(c.env, actor, c.req.param('id')))
})
api.post('/api/inkwell/templates/:id/onboarding-rule', async c => {
 sameOrigin(c.req.raw, c.env)
 const actor = await requireActor(c.req.raw, c.env, ['owner']), body = await readJson(c.req.raw, 4096)
 return c.json(await saveOnboardingRule(c.env, await apiKeyContext(c.req.raw, actor, body), c.req.param('id'), body))
})
api.get('/api/inkwell/onboarding-tasks', async c => {
 const actor = await requireActor(c.req.raw, c.env)
 return c.json(await onboardingActivity(c.env, actor, c.req.query('before') ?? null))
})
api.get('/api/inkwell/templates/:id/documents/:index',async c=>{const actor=await requireActor(c.req.raw,c.env,['owner','admin','sender']),{template}=await loadTemplate(c.env,actor,c.req.param('id'),'use'),index=Number(c.req.param('index'));insist(Number.isInteger(index)&&template.documents?.[index],'Template document not found.',404);return download(await templateOriginal(c.env,template,index),template.documents[index].filename)})
api.get('/api/inkwell/templates/:id/document',async c=>{const actor=await requireActor(c.req.raw,c.env,['owner','admin','sender']);return templateDocument(c.env,actor,c.req.param('id'))})
// DELIV-008: each member's activity feed and notification choices; every role has its own.
api.get('/api/inkwell/notices/reconciliation',async c=>{const actor=await requireActor(c.req.raw,c.env,['owner']);return c.json(await noticeReconciliation(c.env,actor,new URL(c.req.url).searchParams))})
api.post('/api/inkwell/notices/reconciliation',async c=>{sameOrigin(c.req.raw,c.env);const actor=await requireActor(c.req.raw,c.env,['owner']);return c.json(await repairNoticeConnection(c.env,actor,object(await readJson(c.req.raw,4096))))})
api.get('/api/inkwell/notices',async c=>{const actor=await requireActor(c.req.raw,c.env);return c.json(await activityFeed(c.env,actor,new URL(c.req.url).searchParams))})
api.get('/api/inkwell/signing-brands',async c=>{await requireActor(c.req.raw,c.env,['owner','admin']);return c.json({brands:await listSigningBrands(c.env)})})
api.get('/api/inkwell/envelope-defaults/history',async c=>{await requireActor(c.req.raw,c.env,['owner','admin']);return c.json({history:await envelopeDefaultHistory(c.env)})})
api.get('/api/inkwell/envelope-defaults',async c=>{const actor=await requireActor(c.req.raw,c.env,['owner','admin','sender']);return c.json({defaults:await envelopeDefaults(c.env),canConfigurePayments:['owner','admin'].includes(actor.role),chestSource:chestSourceReady(c.env)})})
api.get('/api/inkwell/freeform-policy',async c=>{await requireActor(c.req.raw,c.env);return c.json({policy:await freeFormPolicy(c.env)})})
// ADMIN-004: the per-source send policies, current versions and every saved version, for owners and admins.
api.get('/api/inkwell/send-policy-scopes',async c=>{await requireActor(c.req.raw,c.env,['owner','admin']);return c.json({scopes:await Promise.all((await sendPolicyScopes(c.env)).map(async scope=>({...scope,policies:await Promise.all(sendSources.map(source=>sendPolicy(c.env,source,encodedScope(scope))))})))})})
api.post('/api/inkwell/send-policy-scopes',async c=>{sameOrigin(c.req.raw,c.env);const actor=await requireActor(c.req.raw,c.env,['owner','admin']),body=await readJson(c.req.raw,131072);const context=await apiKeyContext(c.req.raw,actor,body);return c.json(await previousCommand(c.env.DB,actor.id,context.commandId,context.fingerprint)??await saveSendPolicyScope(c.env,context,body))})
api.get('/api/inkwell/send-policies',async c=>{await requireActor(c.req.raw,c.env,['owner','admin']);return c.json({policies:await sendPolicies(c.env),history:await sendPolicyHistory(c.env)})})
api.get('/api/inkwell/freeform-policy/history',async c=>{await requireActor(c.req.raw,c.env,['owner','admin']);return c.json({history:await freeFormHistory(c.env)})})
api.get('/api/inkwell/notices/settings',async c=>{const actor=await requireActor(c.req.raw,c.env);return c.json(await noticeSettings(c.env,actor))})
api.post('/api/inkwell/notices/settings',async c=>{sameOrigin(c.req.raw,c.env);const actor=await requireActor(c.req.raw,c.env);return c.json({ok:true,result:await saveNoticeSettings(c.env,actor,await readJson(c.req.raw,8192))})})
// ROUTE-008: the shared contact book and the member's recent recipients, for owners, admins and senders.
const contactRoles=['owner','admin','sender'] as const
api.post('/api/inkwell/remote-import/jobs/:action',async c=>{sameOrigin(c.req.raw,c.env);const actor=await requireActor(c.req.raw,c.env,['owner']),input=await readJson(c.req.raw,12000);return c.json(await remoteImportJob(c.env,actor,c.req.param('action'),input))})
api.post('/api/inkwell/remote-import/docusign/preview', async c => {
 sameOrigin(c.req.raw, c.env)
 const actor = await requireActor(c.req.raw, c.env, ['owner'])
 const input = await readJson(c.req.raw, DOCUSIGN_REPORT_BYTES * 2 + 2048)
 return c.json(await previewDocusignReport(c.env, actor, input))
})
api.post('/api/inkwell/remote-import/:action',async c=>{sameOrigin(c.req.raw,c.env);const actor=await requireActor(c.req.raw,c.env,['owner']),input=await readJson(c.req.raw,12000),action=c.req.param('action');insist(['preview','apply'].includes(action),'Import route not found.',404);return c.json(action==='preview'?await previewRemoteImport(c.env,actor,input):await applyRemoteImport(c.env,actor,input))})
api.get('/api/inkwell/contacts',async c=>{const actor=await requireActor(c.req.raw,c.env,contactRoles);return c.json({...await searchContacts(c.env,new URL(c.req.url).searchParams),recent:await recentRecipients(c.env,actor)})})
api.post('/api/inkwell/contacts',async c=>{sameOrigin(c.req.raw,c.env);const actor=await requireActor(c.req.raw,c.env,contactRoles);return c.json({ok:true,result:await saveContact(c.env,actor,await readJson(c.req.raw,8192))})})
api.post('/api/inkwell/contacts/remove',async c=>{sameOrigin(c.req.raw,c.env);await requireActor(c.req.raw,c.env,contactRoles);return c.json({ok:true,result:await removeContact(c.env,await readJson(c.req.raw,4096))})})
api.post('/api/inkwell/contacts/import',async c=>{sameOrigin(c.req.raw,c.env);const actor=await requireActor(c.req.raw,c.env,contactRoles);return c.json({ok:true,result:await importContacts(c.env,actor,c.req.raw)})})
// ACCESS-001: what a sender may do, each on an envelope they created (prepare makes a new one; signing is anyone's own turn).
api.get('/api/inkwell/folders',async c=>c.json(await envelopeFolders(c.env,await requireActor(c.req.raw,c.env))))
const senderCommands=['folder.change','envelope.folder','envelope.followup','envelope.followup_resume','envelope.supplement','envelope.remove_supplement','envelope.prepare','envelope.pin_revision','envelope.approve','envelope.internal_decide','envelope.remind','envelope.resend','envelope.correct_bounced','envelope.correct','envelope.copy','envelope.send_copy','envelope.extend','envelope.paper_review','envelope.void','envelope.open_signing','envelope.host','envelope.share','envelope.unshare','envelope.update','template.apply_proposal','template.save','template.update','template.from_envelope','template.use','template.draft_from_context','template.combine','template.remove','template.folder_create','template.share','template.unshare']
api.post('/api/inkwell/commands',async c=>{insist(!c.req.raw.headers.has('authorization'),'Bearer credentials cannot use member-session commands.',403);sameOrigin(c.req.raw,c.env);const actor=await requireActor(c.req.raw,c.env),body=await readJson(c.req.raw),command=text(body.command,'a command',80),commandId=text(body.commandId,'a command ID',100),input=object(body.input),fingerprint=await sha256(canonical({command,input}));// MANAGE-003: any member signs their own turn from the app; every other command needs an owner or admin.
insist(command==='envelope.open_signing'||['owner','admin'].includes(actor.role)||(actor.role==='sender'&&senderCommands.includes(command)),'Your role does not allow this action.',403);// ADMIN-001: a sender acts on envelopes they sent or that were shared with them to edit; sharing is the sender's own.
// ROUTE-004: a named approver decides without holding edit access; decideApproval checks they are named.
if(actor.role==='sender'&&command!=='envelope.prepare'&&command!=='envelope.open_signing'&&command!=='envelope.internal_decide'&&!command.startsWith('template.')&&!command.startsWith('folder.')){const target=await getEnvelope(c.env.DB,text(input.id,'an envelope ID'));if(command==='envelope.share'||command==='envelope.unshare')insist(mayShare(actor,target),'Only the envelope’s sender, an owner or an admin can share it.',403);else await insistAccess(c.env,actor,target,'edit')}insist(['folder.change','envelope.folder','envelope.followup','envelope.followup_resume','envelope.supplement','envelope.remove_supplement','envelope.prepare','envelope.pin_revision','envelope.approve','envelope.internal_decide','account.usage','account.freeform','account.envelope_defaults','account.signing_brand','template.assign_brand','account.send_policy','account.healthcare','account.part11_identity','account.part11_record','envelope.part11','account.internal_approval','account.signing_group','envelope.remind','envelope.resend','envelope.correct_bounced','envelope.correct','envelope.invite','envelope.open_signing','envelope.host','envelope.copy','envelope.extend','envelope.paper_review','envelope.void','agent.issue','agent.revoke','member.role','member.transfer_work','account.completed_copies','account.retention','envelope.hold','envelope.lift_hold','envelope.send_copy','envelope.share','envelope.unshare','envelope.update','template.apply_proposal','template.save','template.update','template.from_envelope','template.use','template.draft_from_context','template.approve_stage','template.combine','template.remove','template.folder_create','template.share','template.unshare'].includes(command),'Unknown command.');if(command==='envelope.invite')insist(actor.role==='owner','Only the owner can create a private signing link.',403);if(command.startsWith('agent.'))insist(actor.role==='owner','Only the owner can manage agent tokens.',403);const previous=await previousCommand(c.env.DB,actor.id,commandId,fingerprint);if(previous){if(command==='envelope.approve'||command==='envelope.internal_decide')await dispatchMail(c.env,previous.id);return c.json({ok:true,result:previous})}const context={actor,commandId,fingerprint,client:clientEvidence(c.req.raw)};const result=command==='account.signing_brand'?await saveSigningBrand(c.env,context,input):command==='template.assign_brand'?await assignTemplateBrand(c.env,context,input):command==='folder.change'?await changeFolder(c.env,context,input):command==='envelope.folder'?await changeEnvelopeFolder(c.env,context,input):command==='account.part11_identity'?await verifySignerIdentity(c.env,context,input):command==='account.part11_record'?await saveComplianceRecord(c.env,context,input):command==='envelope.part11'?await enablePart11(c.env,context,input):command==='envelope.followup'?await setFollowup(c.env,context,input):command==='envelope.followup_resume'?await resumeFollowup(c.env,context,input):command==='account.envelope_defaults'?await setEnvelopeDefaults(c.env,context,input):command==='account.usage'?await setUsagePolicy(c.env,context,input):command==='account.freeform'?await setFreeFormPolicy(c.env,context,input):command==='account.send_policy'?await setSendPolicy(c.env,context,input):command==='envelope.supplement'?await addSupplement(c.env,context,input):command==='envelope.remove_supplement'?await removeSupplement(c.env,context,input):command==='account.healthcare'?await setHealthcareProfile(c.env,context,input):command==='template.apply_proposal'?await applyTemplateProposal(c.env,context,input):command==='envelope.prepare'?await prepareEnvelope(c.env,context,input):command==='envelope.pin_revision'?await pinRevision(c.env,context,input):command==='envelope.internal_decide'?await decideInternalApproval(c.env,context,input):command==='account.internal_approval'?await setAccountApproval(c.env,context,input):command==='account.signing_group'?await saveGroup(c.env,context,input):command==='envelope.approve'?await approveEnvelope(c.env,context,input):command==='envelope.invite'?await reissueInvitation(c.env,context,input):command==='envelope.open_signing'?await (async()=>{const {cookie,...opened}=await openOwnSigning(c.env,context,input);c.header('set-cookie',cookie);return opened})():command==='envelope.host'?await (async()=>{const {cookie,...opened}=await hostSigning(c.env,context,input);c.header('set-cookie',cookie);return opened})():command==='envelope.copy'?await copyEnvelope(c.env,context,input):command==='envelope.extend'?await extendEnvelope(c.env,context,input):command==='envelope.remind'?await remindNow(c.env,context,input):command==='envelope.correct_bounced'?await correctBounced(c.env,context,input):command==='envelope.correct'?await correctEnvelope(c.env,context,input):command==='envelope.resend'?await resendInvitation(c.env,context,input):command==='envelope.paper_review'?await reviewPaper(c.env,context,input):command==='envelope.void'?await voidEnvelope(c.env,context,input):command==='agent.issue'?await issueAgent(c.env,context):command==='member.role'?await setMemberRole(c.env,context,input):command==='member.transfer_work'?await transferMemberWork(c.env,context,input):command==='account.completed_copies'?await setCompletedCopies(c.env,context,input):command==='account.retention'?await setRetention(c.env,context,input):command==='envelope.hold'?await holdEnvelope(c.env,context,input):command==='envelope.lift_hold'?await liftHold(c.env,context,input):command==='envelope.send_copy'?await sendCompletedCopy(c.env,context,input):command==='envelope.share'?await shareEnvelope(c.env,context,input):command==='envelope.update'?await updateDraft(c.env,context,input):command==='envelope.unshare'?await unshareEnvelope(c.env,context,input):command==='template.save'?await saveTemplate(c.env,context,input):command==='template.combine'?await combineTemplates(c.env,context,input):command==='template.use'?await useTemplate(c.env,context,input):command==='template.draft_from_context'?await draftFromDealContext(c.env,context,input):command==='template.approve_stage'?await approveTemplateStage(c.env,context,input):command==='template.update'?await updateTemplate(c.env,context,input):command==='template.from_envelope'?await templateFromEnvelope(c.env,context,input):command==='template.remove'?await removeTemplate(c.env,context,input):command==='template.folder_create'?await createFolder(c.env,context,input):command==='template.share'?await shareTemplate(c.env,context,input):command==='template.unshare'?await unshareTemplate(c.env,context,input):await revokeAgent(c.env,context,input);if(command==='envelope.approve'||command==='envelope.internal_decide'){await dispatchMail(c.env,(result as {id:string}).id);await dispatchSms(c.env,(result as {id:string}).id);}return c.json({ok:true,result})})
api.post('/api/inkwell/agent/prepare',async c=>{
 const actor=await authenticateAgent(c.req.raw,c.env),body=await readJson(c.req.raw),commandId=text(body.commandId,'a command ID',100)
 const {commandId:_commandId,...input}=body
 const person={id:actor.id,email:actor.email,name:actor.name,role:actor.role,active:true}
 const result=await inkwellAgentDoor(runtimeBindings(c.env)).invoke('inkwell.drafts.prepare.prep_001',{...input,idempotency_key:commandId},{person,agent:{id:actor.agentId!,name:'Inkwell preparation agent',specialist:'agreement operations'},scopes:['agreements:prepare'],clientId:`preparation:${actor.agentId}`})
 if(result.outcome==='done')return c.json({ok:true,result:result.result})
 return c.json({code:result.code??'approval_required',...result.fields,...(result.approval?{approval:result.approval,requestState:result.requestState}:{})},result.code==='unauthenticated'?401:result.code==='invalid_arguments'?400:result.code==='idempotency_conflict'||result.code==='revision_conflict'?409:403)
})
api.get('/api/inkwell/envelopes/:id/artifacts/:kind',async c=>{const actor=await requireActor(c.req.raw,c.env),envelope=await getEnvelope(c.env.DB,c.req.param('id'));await insistAccess(c.env,actor,envelope,'view');return envelopeArtifact(c.env,envelope,c.req.param('kind'))})
api.get('/api/inkwell/envelopes/:id/verify',async c=>{const actor=await requireActor(c.req.raw,c.env),envelope=await getEnvelope(c.env.DB,c.req.param('id'));await insistAccess(c.env,actor,envelope,'view');return c.json(await verifyEnvelope(c.env,envelope))})
// DELIV-001: the mail provider's signed delivery webhook (Resend or SendGrid), verified by Base's intake. No session.
// DELIV-002: a stored bounce alerts the sender before the provider is answered; a failed alert makes the provider retry.
api.post('/api/inkwell/mail/events',async c=>{const result=await receiveDeliveryEvents(c.env,c.req.raw);await alertBounces(c.env);return c.json({ok:true,...result})})
// SIGNX-009: comment text is never part of envelope projections or account-audit metadata.
api.get('/api/inkwell/envelopes/:id/comments',async c=>{const actor=await requireActor(c.req.raw,c.env),e=await getEnvelope(c.env.DB,c.req.param('id'));return c.json(await commentView(c.env,e,await memberCommentParticipant(c.env,e,actor)))})
api.post('/api/inkwell/envelopes/:id/comments',async c=>{sameOrigin(c.req.raw,c.env);const actor=await requireActor(c.req.raw,c.env),e=await getEnvelope(c.env.DB,c.req.param('id'));return c.json({ok:true,result:await writeComment(c.env,e,await memberCommentParticipant(c.env,e,actor),await readJson(c.req.raw,16384))})})
api.get('/api/inkwell/comments/audit',async c=>{await requireActor(c.req.raw,c.env,['owner','admin']);const rows=(await c.env.DB.prepare("SELECT envelope_id,data FROM iw_events WHERE json_extract(data,'$.action') LIKE 'comment.%' ORDER BY rowid").all<{envelope_id:string;data:string}>()).results;return c.json({events:rows.map(r=>({document:r.envelope_id,...JSON.parse(r.data)}))})})
api.get('/api/sign/:token/comments',async c=>{const context=await signingContext(c.env,c.req.param('token'),c.req.raw);return c.json(await commentView(c.env,context.envelope,signerCommentParticipant(context)))})
api.post('/api/sign/:token/comments',async c=>{sameOrigin(c.req.raw,c.env);const context=await signingContext(c.env,c.req.param('token'),c.req.raw);return c.json({ok:true,result:await writeComment(c.env,context.envelope,signerCommentParticipant(context),await readJson(c.req.raw,16384))})})
api.get('/api/inkwell/envelopes/:id/followup',async c=>{const actor=await requireActor(c.req.raw,c.env);return c.json(await followupView(c.env,actor,await getEnvelope(c.env.DB,c.req.param('id'))))})
// Twilio requires empty TwiML when no automatic reply is authorized: https://www.twilio.com/docs/usage/webhooks/messaging-webhooks
api.post('/api/inkwell/sms/replies',async c=>{await receiveSmsReply(c.env,c.req.raw);return c.body('<Response/>',200,{'content-type':'text/xml; charset=utf-8'})})
api.get('/api/inkwell/envelopes/:id/information/attachments/:attachment',async c=>informationArtifact(c.env,await requireActor(c.req.raw,c.env),c.req.param('id'),c.req.param('attachment')))
api.get('/api/inkwell/envelopes/:id/information',async c=>c.json(await informationView(c.env,await requireActor(c.req.raw,c.env),await getEnvelope(c.env.DB,c.req.param('id')))))
api.post('/api/inkwell/information',async c=>{sameOrigin(c.req.raw,c.env);return c.json(await requestInformation(c.env,await requireActor(c.req.raw,c.env),await readJson(c.req.raw,4096)))})
api.post('/api/inkwell/inbound-return',async c=>{sameOrigin(c.req.raw,c.env);return c.json(await returnInbound(c.env,await requireActor(c.req.raw,c.env,['owner']),await readJson(c.req.raw,4096)))})
api.get('/api/inkwell/inbound-grant', async c => c.json(await inboundGrantView(c.env, await requireActor(c.req.raw, c.env, ['owner']))))
api.post('/api/inkwell/inbound-grant',async c=>{sameOrigin(c.req.raw,c.env);return c.json(await configureInbound(c.env,await requireActor(c.req.raw,c.env,['owner']),await readJson(c.req.raw,4096)))})
api.post('/api/inkwell/mail/replies',async c=>receiveFollowupReply(c.env,c.req.raw))
api.post('/api/verify',async c=>c.json(await publicVerification(c.env,c.req.raw)))
// ROUTE-009: a member signing with their session is offered the signature they saved.
api.get('/api/sign/:token',async c=>{const context=await signingContext(c.env,c.req.param('token'),c.req.raw),member=context.verified?sessionMember(context.envelope,context.recipient.signer):undefined;const view=signingView(context,c.req.query('language'));return c.json({...view,...(view.payment?{payment:{...view.payment,...await paymentSessionState(c.env,context)}}:{}),...await providerAuthView(c.env,context),...(context.verified&&context.envelope.part11?{signingMeanings:await signingMeanings(c.env)}:{}),mailSuppressed:mailSuppressed(c.env),...(member?await savedMarkView(c.env,member):{})})})
api.get('/api/sign/:token/documents/:index',async c=>signingDocument(c.env,await signingContext(c.env,c.req.param('token'),c.req.raw),Number(c.req.param('index'))))
api.get('/api/sign/:token/supplements/:id/document',async c=>supplementDocument(c.env,await signingContext(c.env,c.req.param('token'),c.req.raw),c.req.param('id')))
api.post('/api/sign/:token/supplements/:id/acknowledge',async c=>{sameOrigin(c.req.raw,c.env);return c.json({ok:true,result:await acknowledgeSupplement(c.env,await signingContext(c.env,c.req.param('token'),c.req.raw),c.req.param('id'),await readJson(c.req.raw,4096))})})
api.get('/api/sign/:token/document',async c=>signingDocument(c.env,await signingContext(c.env,c.req.param('token'),c.req.raw)))
api.post('/api/sign/:token/provider/start',async c=>{sameOrigin(c.req.raw,c.env);return c.json(await startProviderAuth(c.env,await signingContext(c.env,c.req.param('token'),c.req.raw),await readJson(c.req.raw,4096)))})
api.post('/api/sign/:token/provider/check',async c=>{sameOrigin(c.req.raw,c.env);const result=await checkProviderAuth(c.env,await signingContext(c.env,c.req.param('token'),c.req.raw),await readJson(c.req.raw,4096));if(result.cookie)c.header('set-cookie',result.cookie);return c.json({ok:true,pending:result.pending===true})})
api.post('/api/sign/:token/access',async c=>{sameOrigin(c.req.raw,c.env);const context=await signingContext(c.env,c.req.param('token'),c.req.raw),body=await readJson(c.req.raw,4096);return c.json(await enterAccessCode(c.env,context,body))})
api.post('/api/sign/:token/code',async c=>{sameOrigin(c.req.raw,c.env);return c.json(await requestCode(c.env,await signingContext(c.env,c.req.param('token'),c.req.raw),c.req.query('language')))})
// IDV-001: a link-only recipient's session from the link alone.
api.post('/api/sign/:token/open',async c=>{sameOrigin(c.req.raw,c.env);c.header('set-cookie',await openLink(c.env,await signingContext(c.env,c.req.param('token'),c.req.raw)));return c.json({ok:true})})
api.post('/api/sign/:token/verify',async c=>{sameOrigin(c.req.raw,c.env);const context=await signingContext(c.env,c.req.param('token'),c.req.raw),body=await readJson(c.req.raw,4096),cookie=await verifyCode(c.env,context,body,c.req.query('language'));c.header('set-cookie',cookie);return c.json({ok:true})})
for (const role of ['approver','form_filler'] as const) api.post(`/api/sign/:token/${role==='approver'?'approve':'fill'}`,async c=>{sameOrigin(c.req.raw,c.env);return c.json({ok:true,result:await completeRecipient(c.env,await signingContext(c.env,c.req.param('token'),c.req.raw),await readJson(c.req.raw,128000),role)})})
for (const role of ['specify_recipients','editor'] as const) api.post(`/api/sign/:token/${role==='editor'?'edit':'specify-recipients'}`,async c=>{sameOrigin(c.req.raw,c.env);return c.json({ok:true,result:await completeDelegation(c.env,await signingContext(c.env,c.req.param('token'),c.req.raw),await readJson(c.req.raw,128000),role)})})
api.post('/api/sign/:token/witnesses',async c=>{sameOrigin(c.req.raw,c.env);return c.json({ok:true,result:await nominateWitnesses(c.env,await signingContext(c.env,c.req.param('token'),c.req.raw),await readJson(c.req.raw,4096))})})
api.post('/api/sign/:token/sign',async c=>{sameOrigin(c.req.raw,c.env);const context=await signingContext(c.env,c.req.param('token'),c.req.raw),body=await readJson(c.req.raw,800_000);const result=await signEnvelope(c.env,context,body,c.req.raw);const hosted=context.envelope.signers[context.recipient.signer].inPerson;if(hosted){c.header('set-cookie',hostedCookie(c.env));c.header('set-cookie',await endSignerIdentity(c.env,c.req.raw),{append:true})}return c.json({ok:true,result,...(hosted?{returnTo:'/signin'}:{})})})
api.post('/api/sign/:token/decline',async c=>{sameOrigin(c.req.raw,c.env);const context=await signingContext(c.env,c.req.param('token'),c.req.raw),body=await readJson(c.req.raw,4096);const result=await declineEnvelope(c.env,context,body,c.req.raw);const hosted=context.envelope.signers[context.recipient.signer].inPerson;if(hosted){c.header('set-cookie',hostedCookie(c.env));c.header('set-cookie',await endSignerIdentity(c.env,c.req.raw),{append:true})}return c.json({ok:true,result,...(hosted?{returnTo:'/signin'}:{})})})
api.post('/api/sign/:token/reassign',async c=>{sameOrigin(c.req.raw,c.env);const context=await signingContext(c.env,c.req.param('token'),c.req.raw),body=await readJson(c.req.raw,4096);return c.json({ok:true,result:await reassignSigning(c.env,context,body)})})
api.post('/api/sign/:token/disclosure',async c=>{sameOrigin(c.req.raw,c.env);const context=await signingContext(c.env,c.req.param('token'),c.req.raw),body=await readJson(c.req.raw,4096);return c.json({ok:true,result:await acceptDisclosure(c.env,context,body,c.req.raw)})})
api.post('/api/sign/:token/paper',async c=>{sameOrigin(c.req.raw,c.env);return c.json({ok:true,result:await uploadPaper(c.env,await signingContext(c.env,c.req.param('token'),c.req.raw),c.req.raw)})})
api.post('/api/sign/:token/identity',async c=>{sameOrigin(c.req.raw,c.env);const context=await signingContext(c.env,c.req.param('token'),c.req.raw);c.header('set-cookie',await authenticateSigner(c.env,context,await readJson(c.req.raw,4096)));return c.json({ok:true})})
api.post('/api/sign/:token/identity/end',async c=>{sameOrigin(c.req.raw,c.env);const context=await signingContext(c.env,c.req.param('token'),c.req.raw);insist(context.verified,'Verify your signing invitation first.',401);c.header('set-cookie',await endSignerIdentity(c.env,c.req.raw));return c.json({ok:true})})
api.post('/api/sign/:token/signature-code',async c=>{sameOrigin(c.req.raw,c.env);return c.json(await requestSignatureCode(c.env,await signingContext(c.env,c.req.param('token'),c.req.raw),c.req.raw))})
api.post('/api/sign/:token/progress',async c=>{sameOrigin(c.req.raw,c.env);const context=await signingContext(c.env,c.req.param('token'),c.req.raw),body=await readJson(c.req.raw,128000);return c.json({ok:true,result:await saveProgress(c.env,context,body)})})
api.post('/api/sign/:token/withdraw',async c=>{sameOrigin(c.req.raw,c.env);const context=await signingContext(c.env,c.req.param('token'),c.req.raw),body=await readJson(c.req.raw,4096);const result=await withdrawConsent(c.env,context,body,c.req.raw);const hosted=context.envelope.signers[context.recipient.signer].inPerson;if(hosted){c.header('set-cookie',hostedCookie(c.env));c.header('set-cookie',await endSignerIdentity(c.env,c.req.raw),{append:true})}return c.json({ok:true,result,...(hosted?{returnTo:'/signin'}:{})})})
api.get('/api/sign/:token/artifacts/:kind',async c=>signerArtifact(c.env,await signingContext(c.env,c.req.param('token'),c.req.raw),c.req.param('kind')))
// DELIV-007: a party's completed copy, opened with a code sent to their own mailbox.
api.get('/api/copy/:token',async c=>c.json(copyView(await copyContext(c.env,c.req.param('token'),c.req.raw))))
api.post('/api/copy/:token/code',async c=>{sameOrigin(c.req.raw,c.env);return c.json(await requestCopyCode(c.env,await copyContext(c.env,c.req.param('token'),c.req.raw)))})
api.post('/api/copy/:token/verify',async c=>{sameOrigin(c.req.raw,c.env);const context=await copyContext(c.env,c.req.param('token'),c.req.raw),body=await readJson(c.req.raw,4096);c.header('set-cookie',await verifyCopyCode(c.env,context,body));return c.json({ok:true})})
api.get('/api/copy/:token/artifacts/:kind',async c=>copyArtifact(c.env,await copyContext(c.env,c.req.param('token'),c.req.raw),c.req.param('kind')))
// FORM-001: publication/admission foundations; no submission or autonomous send door yet.
api.use('/api/forms/*',async(c,next)=>{insist(!c.req.header('authorization'),'Credentials cannot use public web-form admission.',403);await next()})
api.get('/api/inkwell/web-form-permissions',async c=>{await requireActor(c.req.raw,c.env,['owner','admin']);return c.json(await formPermissions(c.env))})
api.post('/api/inkwell/web-form-permissions',async c=>{sameOrigin(c.req.raw,c.env);const actor=await requireActor(c.req.raw,c.env,['owner','admin']),body=await readJson(c.req.raw,8192);return c.json(await setFormPermission(c.env,await apiKeyContext(c.req.raw,actor,body),body))})
api.get('/api/inkwell/forms',async c=>c.json(await listForms(c.env,await requireActor(c.req.raw,c.env,['owner','admin','sender']))))
api.post('/api/inkwell/forms',async c=>{sameOrigin(c.req.raw,c.env);const actor=await requireActor(c.req.raw,c.env,['owner','admin','sender']),body=await readJson(c.req.raw,32768);return c.json(await publishForm(c.env,await apiKeyContext(c.req.raw,actor,body),body))})
api.post('/api/inkwell/forms/:id/disable',async c=>{sameOrigin(c.req.raw,c.env);const actor=await requireActor(c.req.raw,c.env,['owner','admin','sender']),body=await readJson(c.req.raw,4096);return c.json(await disableForm(c.env,await apiKeyContext(c.req.raw,actor,body),c.req.param('id')))})
api.get('/api/forms/:id/qr.svg',async c=>formQr(c.env,c.req.param('id')))
api.get('/api/forms/:id',async c=>{insist(!c.req.header('authorization'),'Credentials cannot use public web-form admission.',403);return c.json(await publicForm(c.env,c.req.param('id')))})
for(const step of ['code','verify'] as const)api.post(`/api/forms/:id/${step}`,async c=>{sameOrigin(c.req.raw,c.env);insist(!c.req.header('authorization'),'Credentials cannot use public web-form admission.',403);return c.json(await (step==='code'?requestFormCode:verifyFormEmail)(c.env,c.req.raw,c.req.param('id'),await readJson(c.req.raw,4096)))})
api.post('/api/forms/:id/submit',async c=>{sameOrigin(c.req.raw,c.env);const {result,cookie}=await submitForm(c.env,c.req.raw,c.req.param('id'),await readJson(c.req.raw,4096));if(cookie)c.header('set-cookie',cookie);return c.json({result})})
// Bulk is a native member door; credentials cannot borrow a browser session.
api.get('/api/inkwell/bulk',async c=>c.json(await bulkIndex(c.env,await requireActor(c.req.raw,c.env,['owner','admin','sender']))))
api.post('/api/inkwell/bulk',async c=>{sameOrigin(c.req.raw,c.env);const actor=await requireActor(c.req.raw,c.env,['owner','admin','sender']),q=new URL(c.req.url).searchParams;return c.json(await previewBulk(c.env,actor,text(q.get('templateId'),'a template'),text(q.get('name'),'a batch name',100),c.req.raw,q.get('listId')??undefined))})
api.get('/api/inkwell/bulk/:id',async c=>c.json(await bulkView(c.env,await requireActor(c.req.raw,c.env,['owner','admin','sender']),c.req.param('id'))))
api.post('/api/inkwell/bulk/:id/correct-row',async c=>{
  sameOrigin(c.req.raw,c.env)
  const actor=await requireActor(c.req.raw,c.env,['owner','admin','sender'])
  return c.json(await correctBulkRow(c.env,actor,c.req.param('id'),await readJson(c.req.raw,262144)))
})
for(const step of ['approve','process','save-list'] as const)api.post(`/api/inkwell/bulk/:id/${step}`,async c=>{sameOrigin(c.req.raw,c.env);const actor=await requireActor(c.req.raw,c.env,['owner','admin','sender']),body=await readJson(c.req.raw,4096),key=c.req.param('id');return c.json(await(step==='approve'?approveBulk(c.env,actor,key,body.eligible,body.revision):step==='process'?processBulk(c.env,actor,key):saveBulkList(c.env,actor,key,body.name)))})
// OAuth uses native member sessions for browser decisions and no ambient authority for token requests.
function oauthSignIn(c: Context<ApiContext>, returnTo: string) {
  return c.redirect('/signin?' + new URLSearchParams({ returnTo }), 303)
}

async function oauthBrowserPage(c: Context<ApiContext>, title: string, run: () => Promise<Response>) {
  try {
    insist(new URL(c.req.url).origin === new URL(c.env.AUTH_ORIGIN).origin, 'Use this installation’s own address.', 403)
    return await run()
  } catch (error) {
    if (!(error instanceof Refusal)) throw error
    if (error.status === 401 && c.req.method === 'GET') {
      const url = new URL(c.req.url)
      return oauthSignIn(c, url.pathname + url.search)
    }
    return oauthPageError(title, error.message, error.status)
  }
}

api.get(oauthAuthorizePath, c => oauthBrowserPage(c, 'Connect an app', async () => {
  const url = new URL(c.req.url)
  insist((url.pathname + url.search).length <= 2048, 'This authorization request is too long.')
  const authorization = await oauthAuthorization(c.env, url.searchParams)
  const actor = await requireActor(c.req.raw, c.env, oauthRoles).catch(error => {
    if (error instanceof Refusal && error.status === 401) return null
    throw error
  })
  if (!actor) return oauthSignIn(c, oauthSignInReturnTo(authorization))
  const consentId = await beginOAuthConsent(c.env, actor, authorization)
  return oauthConsentPage(actor, authorization, consentId)
}))
api.post(oauthAuthorizePath, c => oauthBrowserPage(c, 'Connect an app', async () => {
  sameOrigin(c.req.raw, c.env)
  const actor = await requireActor(c.req.raw, c.env, oauthRoles)
  const location = await finishOAuthConsent(c.env, actor, await readOAuthForm(c.req.raw))
  return c.redirect(location, 303)
}))
api.get(oauthAppsPath, c => oauthBrowserPage(c, 'Connected apps', async () => {
  const actor = await requireActor(c.req.raw, c.env)
  return oauthAppsPage(await oauthConnections(c.env, actor))
}))
api.post(oauthAppsPath, c => oauthBrowserPage(c, 'Connected apps', async () => {
  sameOrigin(c.req.raw, c.env)
  const actor = await requireActor(c.req.raw, c.env)
  const form = await readOAuthForm(c.req.raw), target = form.get('id') ?? ''
  switch (form.get('action')) {
    case 'register': await registerOAuthClient(c.env, actor, form); break
    case 'disable': await disableOAuthClient(c.env, actor, target); break
    case 'disconnect': await disconnectOAuthGrant(c.env, actor, target); break
    default: throw new Refusal('Choose a connected-app action.')
  }
  return c.redirect(oauthAppsPath, 303)
}))

async function oauthProtocol(c: Context<ApiContext>, run: () => Promise<Response>) {
  c.header('pragma', 'no-cache')
  try { return await run() }
  catch (error) {
    if (!(error instanceof Refusal)) throw error
    return c.json({ error: error.code ?? 'invalid_request', error_description: error.message }, error.status === 413 ? 413 : 400)
  }
}
api.post(oauthTokenPath, c => oauthProtocol(c, async () => c.json(await oauthToken(c.req.raw, c.env))))
api.post(oauthRevokePath, c => oauthProtocol(c, async () => {
  await oauthRevoke(c.req.raw, c.env)
  return c.body(null, 200)
}))

api.get('/api/v1/openapi.json', c => c.json(apiOpenApi))
// API-001: key management is a member-session door; bearer credentials never borrow a browser session.
async function keyManager(request: Request, env: Bindings) {
  insist(!request.headers.has('authorization'), 'Bearer credentials cannot manage API keys. Use a native owner, admin or permitted sender session.', 403)
  return requireActor(request, env, ['owner', 'admin','sender'])
}
api.get('/api/inkwell/api-key-permissions',async c=>{await requireActor(c.req.raw,c.env,['owner','admin']);return c.json(await apiKeyPermissions(c.env))})
api.post('/api/inkwell/api-key-permissions',async c=>{sameOrigin(c.req.raw,c.env);const actor=await requireActor(c.req.raw,c.env,['owner','admin']),body=await readJson(c.req.raw,8192);return c.json(await setApiKeyPermission(c.env,await apiKeyContext(c.req.raw,actor,body),body))})
api.get('/api/inkwell/api-keys', async c => c.json(await listApiKeys(c.env, await keyManager(c.req.raw, c.env))))
api.post('/api/inkwell/api-keys', async c => {
  sameOrigin(c.req.raw, c.env)
  const actor = await keyManager(c.req.raw, c.env), body = await readJson(c.req.raw, 8192)
  return c.json(await changeApiKey(c.env, await apiKeyContext(c.req.raw, actor, body), 'mint', body))
})
for (const action of ['rotate', 'scopes', 'revoke'] as const) api.post(`/api/inkwell/api-keys/:id/${action}`, async c => {
  sameOrigin(c.req.raw, c.env)
  const actor = await keyManager(c.req.raw, c.env), body = await readJson(c.req.raw, 8192)
  return c.json(await changeApiKey(c.env, await apiKeyContext(c.req.raw, actor, body), action, { ...body, id: c.req.param('id') }))
})
api.use('/api/v1/envelopes/:id/*',async(c,next)=>{apiMode(await authenticateApiClient(c.req.raw,c.env),await getEnvelope(c.env.DB,c.req.param('id')));await next()})
api.use('/api/v1/envelopes/:id',async(c,next)=>{apiMode(await authenticateApiClient(c.req.raw,c.env),await getEnvelope(c.env.DB,c.req.param('id')));await next()})
// Public API credentials use only Authorization: Bearer, with no cookie fallback or ambient browser authority.
api.get('/api/v1/envelopes', async c => c.json(await searchEnvelopes(c.env, await apiClient(c, 'envelopes:read'), new URL(c.req.url).searchParams)))
api.get('/api/v1/envelopes/:id', async c => {
  const actor = await apiClient(c, 'envelopes:read'), envelope = await getEnvelope(c.env.DB, c.req.param('id'))
  const access = await insistAccess(c.env, actor, envelope, 'view')
  return c.json({ envelope: { ...envelope, status: presentEnvelope(c.env, actor, envelope, access).status } })
})
api.get('/api/v1/envelopes/:id/artifacts/:kind', async c => {
  const actor = await apiClient(c, 'artifacts:read'), envelope = await getEnvelope(c.env.DB, c.req.param('id'))
  await insistAccess(c.env, actor, envelope, 'view'); return envelopeArtifact(c.env, envelope, c.req.param('kind'))
})
api.get('/api/v1/templates', async c => c.json(await listTemplates(c.env, await apiClient(c, 'templates:read'), new URL(c.req.url).searchParams)))
api.post('/api/v1/envelopes', async c => {
  const body=await readJson(c.req.raw),sending=body.status==='sent'
  insist(body.status===undefined||body.status==='draft'||sending,'Choose draft or sent status.')
  insist(body.templateId===undefined||!['pdfBase64','fields','signers','documents','anchors','filename'].some(key=>Object.hasOwn(body,key)),'Use templateId, recipients and optional prefill, or a file definition; template content and fields are pinned.')
  insist(body.templateId !== undefined || body.merge === undefined, 'Merge values require a Word template.')
  const actor=await apiClient(c,sending?'envelopes:send':'envelopes:prepare'),context=await apiKeyContext(c.req.raw,actor,body)
  const previous=await previousCommand(c.env.DB,apiCommandActor(actor),context.commandId,context.fingerprint)
  const result=previous??await (body.templateId!==undefined?useTemplate(c.env,context,{...body,id:body.templateId},sending):prepareEnvelope(c.env,context,body,sending))
  if(sending)await dispatchMail(c.env,result.id)
  return c.json({result})
})
api.post('/api/v1/envelopes/:id/send',async c=>{
 const actor=await apiClient(c,'envelopes:send'),body=await readJson(c.req.raw,8192),envelope=await getEnvelope(c.env.DB,c.req.param('id'))
 await insistAccess(c.env,actor,envelope,'edit')
 const context=await apiKeyContext(c.req.raw,actor,body),previous=await previousCommand(c.env.DB,apiCommandActor(actor),context.commandId,context.fingerprint)
 const result=previous??await approveEnvelope(c.env,context,{...body,id:envelope.id});await dispatchMail(c.env,envelope.id);return c.json({result})
})
// Management changes use the same live edit-access and signed-field fences as the member commands.
for (const action of ['correct','resend'] as const) api.post(`/api/v1/envelopes/:id/${action}`,async c=>{
 const actor=await apiClient(c,'envelopes:manage'),body=await readJson(c.req.raw,action==='correct'?1_000_000:8192),envelope=await getEnvelope(c.env.DB,c.req.param('id'))
 await insistAccess(c.env,actor,envelope,'edit')
 const context=await apiKeyContext(c.req.raw,actor,body),previous=await previousCommand(c.env.DB,apiCommandActor(actor),context.commandId,context.fingerprint)
 const result=previous??await (action==='correct'?correctEnvelope:resendInvitation)(c.env,context,{...body,id:envelope.id})
 return c.json({result})
})
api.post('/api/v1/envelopes/:id/void',async c=>{
 const actor=await apiClient(c,'envelopes:manage'),body=await readJson(c.req.raw,8192),envelope=await getEnvelope(c.env.DB,c.req.param('id'))
 await insistAccess(c.env,actor,envelope,'edit')
 const context=await apiKeyContext(c.req.raw,actor,body),previous=await previousCommand(c.env.DB,apiCommandActor(actor),context.commandId,context.fingerprint)
 const result=previous??await voidEnvelope(c.env,context,{...body,id:envelope.id});await dispatchMail(c.env,envelope.id);return c.json({result})
})
api.notFound(c=>c.json({error:'This API route was not found.'},404))
