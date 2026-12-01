import { AuthError, deny } from '../../modules/operator-auth/errors.mjs';
import { escapeHtml, securityHeaders } from '../../modules/operator-auth/http.mjs';
import { readInput, readParameters } from '../../modules/operator-auth/input.mjs';
import { pageResponse, settingsRefusalPage } from '../../modules/operator-auth/page.mjs';
import { scimAccounts } from './accounts.mjs';

export const SCIM_SETTINGS = '/auth/settings/scim';
const SCIM_BASE = '/scim/v2';
export const SCIM_USERS = SCIM_BASE + '/Users';
const USER = 'urn:ietf:params:scim:schemas:core:2.0:User';
const LIST = 'urn:ietf:params:scim:api:messages:2.0:ListResponse';
const PATCH = 'urn:ietf:params:scim:api:messages:2.0:PatchOp';
const ERROR = 'urn:ietf:params:scim:api:messages:2.0:Error';

function scimJson(value, status = 200, headers = {}) {
  return Response.json(value, { status, headers: { ...securityHeaders(), 'Content-Type': 'application/scim+json', ...headers } });
}

function resource(row, url) {
  return {
    schemas: [USER], id: row.id, userName: row.email, displayName: row.displayName,
    ...(row.externalId === null ? {} : { externalId: row.externalId }),
    emails: [{ value: row.email, type: 'work', primary: true }],
    active: row.status === 'active',
    meta: { resourceType: 'User', created: new Date(row.createdAt).toISOString(), location: url + '/' + row.id },
  };
}

function listInput(url) {
  const query = readParameters(url.searchParams);
  function integer(key, fallback) {
    const value = query[key];
    if (value === undefined) return fallback;
    if (!/^-?\d+$/.test(value) || !Number.isSafeInteger(Number(value))) deny('invalid_input', 400);
    return Number(value);
  }
  let filter;
  if (query.filter !== undefined) {
    const match = /^(username|externalid)\s+eq\s+("(?:[^"\\]|\\.)*")$/i.exec(query.filter.trim());
    if (!match || match[2].length > 1024) deny('invalid_filter', 400);
    let value;
    try { value = JSON.parse(match[2]); } catch { deny('invalid_filter', 400); }
    filter = { field: match[1].toLowerCase() === 'username' ? 'userName' : 'externalId', value };
  }
  return { filter, startIndex: Math.max(1, integer('startIndex', 1)), count: Math.max(0, Math.min(100, integer('count', 100))) };
}

async function scimInput(request, schema) {
  const type = request.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (!['application/scim+json', 'application/json'].includes(type)) deny('unsupported_media_type', 415);
  const headers = new Headers(request.headers);
  headers.set('Content-Type', 'application/json');
  const input = scimAttributes(await readInput(new Request(request, { headers })));
  if (!Array.isArray(input.schemas) || !input.schemas.includes(schema)) deny('invalid_input', 400);
  return input;
}

function scimAttributes(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) deny('invalid_input', 400);
  const attributes = Object.create(null);
  for (const [name, attribute] of Object.entries(value)) {
    const key = name.toLowerCase();
    if (Object.hasOwn(attributes, key)) deny('invalid_input', 400);
    attributes[key] = attribute;
  }
  return attributes;
}

function createInput(input) {
  const { username: userName, displayname: displayName, externalid: externalId = null, active = true } = input;
  if (typeof active !== 'boolean'
    || (externalId !== null && (typeof externalId !== 'string' || !externalId.trim() || externalId.length > 254 || /[\x00-\x1f\x7f]/.test(externalId)))) deny('invalid_input', 400);
  return { userName, displayName, externalId, active };
}

function patchActive({ operations }) {
  if (!Array.isArray(operations) || !operations.length) deny('invalid_input', 400);
  let active;
  for (const operation of operations) {
    const { op, path, value } = scimAttributes(operation);
    if (typeof op !== 'string' || !['add', 'replace'].includes(op.toLowerCase())) deny('invalid_path', 400);
    if (path === undefined) {
      const attributes = scimAttributes(value);
      if (Object.keys(attributes).length !== 1 || !Object.hasOwn(attributes, 'active')) deny('invalid_path', 400);
      active = attributes.active;
    } else if (typeof path === 'string' && ['active', `${USER.toLowerCase()}:active`].includes(path.toLowerCase())) {
      active = value;
    } else deny('invalid_path', 400);
    if (typeof active !== 'boolean') deny('invalid_input', 400);
  }
  return active;
}

const failures = {
  invalid_host: { detail: 'Use the configured SCIM endpoint.' },
  loopback_required: { detail: 'Use the configured SCIM endpoint.' },
  invalid_credential: { detail: 'A current SCIM bearer credential is required.' },
  invalid_filter: { scimType: 'invalidFilter', detail: 'Use an equality filter on userName or externalId.' },
  invalid_path: { scimType: 'invalidPath', detail: 'Patch the active attribute with add or replace.' },
  invalid_input: { scimType: 'invalidValue', detail: 'Supply a valid SCIM resource or operation.' },
  invalid_email: { scimType: 'invalidValue', detail: 'Use an email address as userName.' },
  invalid_display_name: { scimType: 'invalidValue', detail: 'Provide a display name of up to 120 characters.' },
  email_not_allowed: { detail: 'This email is outside the installation’s sign-in policy.' },
  scim_user_not_found: { detail: 'User not found.' },
  scim_user_conflict: { scimType: 'uniqueness', detail: 'The userName or externalId is already in use.' },
  method_not_allowed: { detail: 'This method is unavailable on the resource.' },
  unsupported_media_type: { detail: 'Send application/scim+json or application/json.' },
  input_too_large: { detail: 'The request is too large.' },
  authority_changed: { detail: 'The user or provisioning credential changed. Retry with current values.' },
};

export async function scimUsersResponse(request, options) {
  const url = new URL(request.url), collection = url.origin + SCIM_USERS;
  const path = url.pathname.replace(/\/$/, '');
  const id = path === SCIM_USERS ? null : path.slice(SCIM_USERS.length + 1);
  const allow = id ? 'GET, PATCH' : 'GET, POST';
  try {
    const scim = scimAccounts(options);
    const digest = await scim.credential(request);
    if (id && !/^[0-9a-f-]{36}$/.test(id)) deny('scim_user_not_found', 404);
    if (request.method === 'GET') {
      if (id) return scimJson(resource(await scim.find(digest, id), collection));
      const input = listInput(url);
      const { total, users } = await scim.list(digest, input);
      return scimJson({ schemas: [LIST], totalResults: total, startIndex: input.startIndex, itemsPerPage: users.length,
        Resources: users.map(user => resource(user, collection)) });
    }
    if (request.method === 'POST' && !id) {
      const result = resource(await scim.create(digest, createInput(await scimInput(request, USER))), collection);
      return scimJson(result, 201, { Location: result.meta.location });
    }
    if (request.method === 'PATCH' && id) {
      const active = patchActive(await scimInput(request, PATCH));
      return scimJson(resource(await scim.setActive(digest, id, active), collection));
    }
    deny('method_not_allowed', 405);
  } catch (error) {
    const status = error instanceof AuthError ? error.status : 503;
    const failure = error instanceof AuthError ? failures[error.code] : null;
    const headers = status === 401 ? { 'WWW-Authenticate': 'Bearer' } : status === 405 ? { Allow: allow } : {};
    return scimJson({ schemas: [ERROR], status: String(status), ...(failure ?? { detail: 'Provisioning is unavailable.' }) }, status, headers);
  }
}

function settingsPage(request, branding, { enabled, token }) {
  const endpoint = new URL(SCIM_BASE, request.url).href;
  const tokenField = token ? `<p role="status">Copy this token to your identity provider now. It is shown once.</p>
    <label for="scim-token">Bearer token</label><input id="scim-token" readonly autocomplete="off" value="${escapeHtml(token)}">` : '';
  return pageResponse({
    branding, heading: 'SCIM provisioning', method: request.method, referrer: 'strict-origin',
    content: `<p role="status">Provisioning is ${enabled ? 'enabled' : 'disabled'}.</p>
      <p>Use this base URL and a bearer token in your identity provider. Add <code>/Users</code> if it asks for the Users endpoint. Map userName to the member’s work email. New members start as Viewers.</p>
      <label for="scim-endpoint">SCIM base URL</label><input id="scim-endpoint" readonly value="${escapeHtml(endpoint)}">
      ${tokenField}
      <div class="stack">
      <form action="${SCIM_SETTINGS}" method="post"><button name="action" value="rotate">${enabled ? 'Rotate bearer token' : 'Enable provisioning'}</button></form>
      ${enabled ? `<form action="${SCIM_SETTINGS}" method="post"><button class="secondary" name="action" value="disable">Disable provisioning</button></form>` : ''}
      </div><p class="secondary-link"><a href="/app">Back to app</a></p>`,
  });
}

export async function scimSettingsResponse(request, { db, config, auth }) {
  const { presentation, requireStepUp } = auth;
  try {
    const scim = scimAccounts({ db, config, requireStepUp });
    const { enabled } = await scim.settings(request);
    if (['GET', 'HEAD'].includes(request.method)) return settingsPage(request, presentation, { enabled });
    if (request.method !== 'POST') return new Response(null, { status: 405, headers: { ...securityHeaders(), Allow: 'GET, HEAD, POST' } });
    const { action } = await readInput(request);
    if (action !== 'rotate' && action !== 'disable') deny('invalid_input', 400);
    const token = await scim.configure(request, action === 'rotate');
    return settingsPage(request, presentation, { enabled: token !== null, token });
  } catch (error) {
    const code = error instanceof AuthError ? error.code : 'auth_unavailable';
    const status = error instanceof AuthError ? error.status : 503;
    if (code === 'step_up_required') {
      const content = `<p>Confirm your email before changing the SCIM credential.</p>
        <form action="/auth/step-up" method="post"><input type="hidden" name="action" value="credentials:mint">
        <input type="hidden" name="returnTo" value="${SCIM_SETTINGS}"><button>Send confirmation link</button></form>
        <p class="secondary-link"><a href="${SCIM_SETTINGS}">Back to SCIM provisioning</a></p>`;
      return pageResponse({ branding: presentation, heading: 'Confirm your identity', content, status, referrer: 'strict-origin' });
    }
    return settingsRefusalPage(request, presentation, code, status);
  }
}
