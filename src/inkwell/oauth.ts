import { selfServiceKeyGuard } from './api-key-permissions'
import { apiScopes, type ApiScope } from './api-keys'
import { readBytes } from './body'
import { id, insist, Refusal, secret, sha256, text, type Actor, type Env, type Role } from './model'
import { liveOAuthGrant, oauthClock, oauthGrantJoins, oauthMemberRole } from './oauth-authority'
import { atomic, roleGuard, type Guard } from './storage'

export const oauthAuthorizePath = '/api/oauth/authorize'
export const oauthTokenPath = '/api/oauth/token'
export const oauthRevokePath = '/api/oauth/revoke'
export const oauthAppsPath = '/api/inkwell/oauth/apps'
export const oauthRoles = ['owner', 'admin', 'sender'] as const
export const oauthScopeLabels = {
  'envelopes:read': 'Read and list envelopes',
  'artifacts:read': 'Download envelope documents and certificates',
  'templates:read': 'Read and list templates',
  'envelopes:prepare': 'Create unsigned drafts',
  'envelopes:send': 'Send envelopes under your company’s API sending policy',
  'envelopes:manage': 'Correct, resend and void envelopes',
} satisfies Record<ApiScope, string>

const consentLifetime = 10 * 60_000
const codeLifetime = 5 * 60_000
const accessLifetime = 3600
const grantLifetime = 30 * 86_400_000
const accessPattern = /^iwa_[a-f0-9]{64}$/
const refreshPattern = /^iwr_[a-f0-9]{64}$/
const codePattern = /^[a-f0-9]{64}$/
const clientAdmins = ['owner', 'admin'] as const
const clientActive = 'EXISTS(SELECT 1 FROM iw_oauth_clients WHERE id=? AND disabled_at IS NULL)'
const authorizationFields = ['client_id', 'redirect_uri', 'code_challenge', 'scope', 'state']

interface OAuthClient {
  id: string
  name: string
  redirect_uri: string
  scopes: string
  disabled_at: number | null
}

function invalidGrant() {
  return new Refusal('The code or refresh token is invalid, expired or no longer authorized.', 400, 'invalid_grant')
}

function parseScopes(scopes: string[]) {
  if (!scopes.length || !scopes.every(scope => apiScopes.includes(scope as ApiScope))) {
    throw new Refusal('Choose one or more supported scopes.', 400, 'invalid_scope')
  }
  return [...new Set(scopes as ApiScope[])].sort()
}

export async function readOAuthForm(request: Request) {
  if (request.headers.get('content-type')?.split(';')[0] !== 'application/x-www-form-urlencoded') {
    throw new Refusal('Use application/x-www-form-urlencoded.', 400, 'invalid_request')
  }
  return new URLSearchParams(new TextDecoder().decode(await readBytes(request, 8192)))
}

function single(params: URLSearchParams, name: string) {
  if (params.getAll(name).length !== 1 || !params.get(name)) {
    throw new Refusal(`Provide exactly one ${name}.`, 400, 'invalid_request')
  }
  return params.get(name)!
}

async function registeredClient(env: Env, clientId: string) {
  const client = await env.DB.prepare('SELECT id,name,redirect_uri,scopes,disabled_at FROM iw_oauth_clients WHERE id=? AND disabled_at IS NULL')
    .bind(clientId).first<OAuthClient>()
  if (!client) throw new Refusal('This client is not registered and active in this Inkwell installation.', 400, 'invalid_client')
  return client
}

function registeredRedirect(input: string) {
  insist(/^https?:\/\//i.test(input) && !/[#\\\s\u0000-\u001f\u007f]/.test(input), 'Enter an absolute callback URL without a fragment.')
  const url = URL.canParse(input) ? new URL(input) : null
  const loopback = url?.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname)
  insist(url && (url.protocol === 'https:' || loopback) && !url.username && !url.password,
    'Use an HTTPS callback, or an HTTP callback on 127.0.0.1 or [::1] for a local client.')
  insist(!['code', 'state', 'error', 'error_description', 'error_uri'].some(key => url.searchParams.has(key)),
    'Keep OAuth response parameter names out of the registered callback.')
  insist(url.href.length <= 500, 'Use a callback URL of at most 500 characters.')
  return url.href
}

export async function registerOAuthClient(env: Env, actor: Actor, params: URLSearchParams) {
  insist(actor.sessionId && clientAdmins.some(role => role === actor.role), 'Only an owner or admin can register an app.', 403)
  const name = text(single(params, 'name'), 'an app name', 100)
  const redirect = registeredRedirect(text(single(params, 'redirect_uri'), 'a callback URL', 500))
  const scopes = parseScopes(params.getAll('scope'))
  await atomic(env.DB, [roleGuard(actor, [...clientAdmins])], [
    env.DB.prepare('INSERT INTO iw_oauth_clients(id,name,redirect_uri,scopes,created_at) VALUES(?,?,?,?,?)')
      .bind(id(), name, redirect, JSON.stringify(scopes), Date.now()),
  ])
}

export async function disableOAuthClient(env: Env, actor: Actor, clientId: string) {
  insist(actor.sessionId && clientAdmins.some(role => role === actor.role), 'Only an owner or admin can disable an app.', 403)
  await atomic(env.DB, [roleGuard(actor, [...clientAdmins])], [
    env.DB.prepare('UPDATE iw_oauth_clients SET disabled_at=? WHERE id=? AND disabled_at IS NULL').bind(Date.now(), clientId),
  ])
}

export async function oauthConnections(env: Env, actor: Actor) {
  const administer = clientAdmins.some(role => role === actor.role)
  const [clients, grants] = await Promise.all([
    administer ? env.DB.prepare('SELECT id,name,redirect_uri,scopes,disabled_at FROM iw_oauth_clients ORDER BY created_at,id').all<OAuthClient>() : null,
    env.DB.prepare(`SELECT g.id,c.name,c.redirect_uri,g.scopes
      FROM iw_oauth_grants g${oauthGrantJoins}
      WHERE g.member_id=? AND ${liveOAuthGrant}
      ORDER BY g.created_at DESC,g.id`).bind(actor.id, Date.now())
      .all<{id: string; name: string; redirect_uri: string; scopes: string}>(),
  ])
  return { clients: clients?.results, grants: grants.results }
}

export async function disconnectOAuthGrant(env: Env, actor: Actor, grantId: string) {
  insist(actor.sessionId, 'Sign in to manage connected apps.', 401)
  await atomic(env.DB, [roleGuard(actor, [...oauthRoles, 'viewer'])], [
    env.DB.prepare('UPDATE iw_oauth_grants SET revoked_at=? WHERE id=? AND member_id=? AND revoked_at IS NULL')
      .bind(Date.now(), grantId, actor.id),
  ])
}

export function oauthSignInReturnTo(authorization: Awaited<ReturnType<typeof oauthAuthorization>>) {
  const { client, redirect, challenge, scopes, state } = authorization
  // The native sign-in flow repeatedly decodes return URLs. Carry the validated
  // request in URL-safe form so an escaped callback query survives sign-in.
  const request = JSON.stringify([client.id, redirect, challenge, scopes.join(' '), state])
  return oauthAuthorizePath + '?resume=' + base64url(new TextEncoder().encode(request))
}

function resumeAuthorization(params: URLSearchParams) {
  if (!params.has('resume')) return params
  const resume = single(params, 'resume')
  insist(params.size === 1 && /^[A-Za-z0-9_-]+$/.test(resume), 'This sign-in return request is invalid.')
  let values: unknown
  try {
    const bytes = Uint8Array.from(atob(resume.replaceAll('-', '+').replaceAll('_', '/')), character => character.charCodeAt(0))
    values = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    throw new Refusal('This sign-in return request is invalid.')
  }
  insist(Array.isArray(values) && values.length === authorizationFields.length && values.every(value => typeof value === 'string'),
    'This sign-in return request is invalid.')
  const restored = new URLSearchParams({ response_type: 'code', code_challenge_method: 'S256' })
  for (const [index, field] of authorizationFields.entries()) restored.set(field, values[index])
  return restored
}

type AuthorizationRequest = {
  client: OAuthClient
  redirect: string
  challenge: string
  scopes: ApiScope[]
  state: string
}

export async function oauthAuthorization(env: Env, query: URLSearchParams): Promise<AuthorizationRequest> {
  const params = resumeAuthorization(query)
  const client = await registeredClient(env, single(params, 'client_id'))
  const redirect = single(params, 'redirect_uri')
  insist(redirect === client.redirect_uri, 'The callback must match the registered URL exactly.')
  insist(single(params, 'response_type') === 'code', 'Use the authorization-code response type.')
  const challenge = single(params, 'code_challenge')
  insist(single(params, 'code_challenge_method') === 'S256' && /^[A-Za-z0-9_-]{43}$/.test(challenge), 'Use an S256 PKCE challenge.')
  const scopes = parseScopes(single(params, 'scope').split(' '))
  insist(scopes.every(scope => JSON.parse(client.scopes).includes(scope)), 'This app is not registered for all requested scopes.')
  const state = single(params, 'state')
  insist(/^[A-Za-z0-9._~-]{1,256}$/.test(state), 'Provide an opaque state of 1–256 URL-safe characters.')
  return { client, redirect, challenge, scopes, state }
}

export async function beginOAuthConsent(env: Env, actor: Actor, authorization: Awaited<ReturnType<typeof oauthAuthorization>>) {
  const { client, redirect, scopes, challenge, state } = authorization
  const consentId = id(), at = Date.now()
  await atomic(env.DB, [roleGuard(actor), ...await selfServiceKeyGuard(env, actor), { sql: clientActive, values: [client.id] }], [
    env.DB.prepare(`INSERT INTO iw_oauth_authorizations(id,client_id,redirect_uri,scopes,challenge,state,
      session_id,member_id,member_version,member_role,expires_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(consentId, client.id, redirect, JSON.stringify(scopes), challenge, state,
        actor.sessionId, actor.id, actor.version, actor.role, at + consentLifetime),
  ])
  return consentId
}

export async function finishOAuthConsent(env: Env, actor: Actor, params: URLSearchParams) {
  const consentId = single(params, 'consent'), decision = single(params, 'decision')
  insist(decision === 'allow' || decision === 'deny', 'Choose whether to allow this app.')
  const pending = 'id=? AND session_id=? AND member_id=? AND member_version=? AND member_role=? AND code_hash IS NULL'
  const binding = [consentId, actor.sessionId, actor.id, actor.version, actor.role]
  const row = await env.DB.prepare(`SELECT client_id,redirect_uri,scopes,state FROM iw_oauth_authorizations
    WHERE ${pending} AND expires_at>${oauthClock}`)
    .bind(...binding, Date.now()).first<{ client_id: string; redirect_uri: string; scopes: string; state: string }>()
  insist(row, 'This consent page expired or was already submitted. Start again from the app.', 409)
  const guards = [
    roleGuard(actor), { sql: clientActive, values: [row.client_id] },
    { sql: `EXISTS(SELECT 1 FROM iw_oauth_authorizations WHERE ${pending} AND expires_at>${oauthClock})`, values: [...binding, Date.now()] },
  ]
  const response = new URLSearchParams({ state: row.state })
  if (decision === 'deny') {
    await atomic(env.DB, guards, [env.DB.prepare('DELETE FROM iw_oauth_authorizations WHERE id=?').bind(consentId)])
    response.set('error', 'access_denied')
  } else {
    const code = secret(), grantId = id(), at = Date.now(), expiresAt = at + codeLifetime
    await atomic(env.DB, [...guards, ...await selfServiceKeyGuard(env, actor)], [
      env.DB.prepare(`INSERT INTO iw_oauth_grants(id,client_id,member_id,member_version,member_role,scopes,created_at,expires_at)
        VALUES(?,?,?,?,?,?,?,?)`).bind(grantId, row.client_id, actor.id, actor.version, actor.role, row.scopes, at, expiresAt),
      env.DB.prepare(`UPDATE iw_oauth_authorizations SET code_hash=?,grant_id=?,expires_at=?,session_id=NULL,state=NULL WHERE id=?`)
        .bind(await sha256(code), grantId, expiresAt, consentId),
    ])
    response.set('code', code)
  }
  const separator = row.redirect_uri.includes('?') ? '&' : '?'
  return row.redirect_uri + separator + response.toString()
}

const byCode = `FROM iw_oauth_authorizations a JOIN iw_oauth_grants g ON g.id=a.grant_id${oauthGrantJoins}
 WHERE a.code_hash=? AND a.client_id=? AND a.redirect_uri=? AND a.challenge=?
 AND a.expires_at>${oauthClock} AND ${liveOAuthGrant}`
const byRefresh = `FROM iw_oauth_tokens t JOIN iw_oauth_grants g ON g.id=t.grant_id${oauthGrantJoins}
 WHERE t.refresh_hash=? AND g.client_id=? AND ${liveOAuthGrant}`
const base64url = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes))
  .replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')

async function issueOAuthTokens(env: Env, grantId: string, scopes: string, guard: Guard, consume: D1PreparedStatement) {
  const access = 'iwa_' + secret(), refresh = 'iwr_' + secret()
  const [accessHash, refreshHash] = await Promise.all([sha256(access), sha256(refresh)])
  const at = Date.now()
  await atomic(env.DB, [guard], [
    consume,
    env.DB.prepare('UPDATE iw_oauth_grants SET expires_at=? WHERE id=?').bind(at + grantLifetime, grantId),
    env.DB.prepare('INSERT INTO iw_oauth_tokens(access_hash,refresh_hash,grant_id,access_expires_at) VALUES(?,?,?,?)')
      .bind(accessHash, refreshHash, grantId, at + accessLifetime * 1000),
  ])
  return { access_token: access, token_type: 'Bearer', expires_in: accessLifetime, refresh_token: refresh, scope: (JSON.parse(scopes) as string[]).join(' ') }
}

async function exchangeCode(env: Env, clientId: string, params: URLSearchParams) {
  const code = single(params, 'code'), redirect = single(params, 'redirect_uri'), verifier = single(params, 'code_verifier')
  if (!codePattern.test(code) || !/^[A-Za-z0-9._~-]{43,128}$/.test(verifier)) throw invalidGrant()
  const challenge = base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))))
  const at = Date.now(), values = [await sha256(code), clientId, redirect, challenge, at, at]
  const row = await env.DB.prepare(`SELECT a.id,g.id AS grant_id,g.scopes ${byCode}`).bind(...values)
    .first<{id: string; grant_id: string; scopes: string}>()
  if (!row) throw invalidGrant()
  try {
    return await issueOAuthTokens(env, row.grant_id, row.scopes, { sql: `EXISTS(SELECT 1 ${byCode})`, values },
      env.DB.prepare('DELETE FROM iw_oauth_authorizations WHERE id=?').bind(row.id))
  } catch (error) {
    if (error instanceof Refusal && error.status === 409) throw invalidGrant()
    throw error
  }
}

async function exchangeRefresh(env: Env, clientId: string, params: URLSearchParams) {
  const refresh = single(params, 'refresh_token')
  if (!refreshPattern.test(refresh)) throw invalidGrant()
  const at = Date.now(), values = [await sha256(refresh), clientId, at]
  const lookup = () => env.DB.prepare(`SELECT t.refresh_used_at,g.id,g.scopes ${byRefresh}`).bind(...values)
    .first<{refresh_used_at: number | null; id: string; scopes: string}>()
  const row = await lookup()
  if (!row) throw invalidGrant()
  const revokeReplay = () => env.DB.prepare('UPDATE iw_oauth_grants SET revoked_at=? WHERE id=? AND revoked_at IS NULL').bind(Date.now(), row.id).run()
  if (row.refresh_used_at !== null) {
    await revokeReplay()
    throw invalidGrant()
  }
  if (params.has('scope')) {
    const requested = parseScopes(single(params, 'scope').split(' '))
    if (JSON.stringify(requested) !== row.scopes) throw new Refusal('A refresh keeps its original consented scopes.', 400, 'invalid_scope')
  }
  try {
    return await issueOAuthTokens(env, row.id, row.scopes,
      { sql: `EXISTS(SELECT 1 ${byRefresh} AND t.refresh_used_at IS NULL)`, values },
      env.DB.prepare('UPDATE iw_oauth_tokens SET refresh_used_at=? WHERE refresh_hash=?').bind(at, values[0]))
  } catch (error) {
    if (!(error instanceof Refusal) || error.status !== 409) throw error
    const current = await lookup()
    if (current && current.refresh_used_at !== null) await revokeReplay()
    throw invalidGrant()
  }
}

async function publicClient(request: Request, env: Env, params: URLSearchParams) {
  if (request.headers.has('authorization') || params.has('client_secret')) {
    throw new Refusal('Identify the public app with client_id.', 400, 'invalid_client')
  }
  return registeredClient(env, single(params, 'client_id'))
}

export async function oauthToken(request: Request, env: Env) {
  const params = await readOAuthForm(request), client = await publicClient(request, env, params)
  switch (single(params, 'grant_type')) {
    case 'authorization_code': return exchangeCode(env, client.id, params)
    case 'refresh_token': return exchangeRefresh(env, client.id, params)
    default: throw new Refusal('Use authorization_code or refresh_token.', 400, 'unsupported_grant_type')
  }
}

export async function oauthRevoke(request: Request, env: Env) {
  const params = await readOAuthForm(request), client = await publicClient(request, env, params)
  const token = single(params, 'token')
  const column = refreshPattern.test(token) ? 'refresh_hash' : accessPattern.test(token) ? 'access_hash' : null
  if (column) {
    await env.DB.prepare(`UPDATE iw_oauth_grants SET revoked_at=? WHERE client_id=? AND revoked_at IS NULL
      AND id=(SELECT grant_id FROM iw_oauth_tokens WHERE ${column}=?)`).bind(Date.now(), client.id, await sha256(token)).run()
  }
}

export async function authenticateOAuthAccess(header: string, env: Env, scope?: ApiScope): Promise<Actor> {
  const access = header.slice('Bearer '.length)
  insist(accessPattern.test(access), 'Provide an OAuth access token in the Bearer header.', 401)
  const accessHash = await sha256(access), at = Date.now()
  const row = await env.DB.prepare(`SELECT g.id AS grant_id,g.client_id,g.scopes,o.id,o.display_name,o.email,o.version,${oauthMemberRole} AS role
    FROM iw_oauth_tokens t JOIN iw_oauth_grants g ON g.id=t.grant_id${oauthGrantJoins}
    WHERE t.access_hash=? AND t.access_expires_at>${oauthClock} AND ${liveOAuthGrant}`)
    .bind(accessHash, at, at)
    .first<{grant_id: string; client_id: string; scopes: string; id: string; display_name: string; email: string; version: number; role: Role}>()
  insist(row, 'This OAuth access token is invalid, expired, revoked or suspended.', 401)
  insist(scope === undefined || JSON.parse(row.scopes).includes(scope), `This OAuth grant needs the ${scope} scope.`, 403)
  return {
    id: row.id, name: row.display_name, email: row.email, role: row.role, version: row.version,
    oauth: { grantId: row.grant_id, clientId: row.client_id, accessHash }, apiScope: scope,
  }
}

/** After a grant ends, its hashes and consent state no longer serve a request. */
export async function purgeOAuthCredentials(env: Env, at: number) {
  const closed = `expires_at<=? OR revoked_at IS NOT NULL OR suspended_at IS NOT NULL
    OR client_id IN (SELECT id FROM iw_oauth_clients WHERE disabled_at IS NOT NULL)`
  await env.DB.batch([
    env.DB.prepare(`DELETE FROM iw_oauth_authorizations WHERE expires_at<=? OR grant_id IN
      (SELECT id FROM iw_oauth_grants WHERE ${closed})`).bind(at, at),
    env.DB.prepare(`DELETE FROM iw_oauth_tokens WHERE grant_id IN
      (SELECT id FROM iw_oauth_grants WHERE ${closed})`).bind(at),
    env.DB.prepare(`DELETE FROM iw_oauth_grants WHERE ${closed}`).bind(at),
  ])
}
