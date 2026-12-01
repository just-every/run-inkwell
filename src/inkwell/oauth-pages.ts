import { fontHead } from '../base/font-head'
import { themeFrame } from '../base/theme-frame'
import branding from '../branding.json'
import type { Actor } from './model'
import { oauthAppsPath, oauthAuthorizePath, oauthScopeLabels, type oauthAuthorization, type oauthConnections } from './oauth'

const escape = (value: string) => value.replace(/[&<>"']/g, character => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]!)
const hidden = (name: string, value: string) => `<input type="hidden" name="${name}" value="${escape(value)}">`
const scopeList = (scopes: (keyof typeof oauthScopeLabels)[]) =>
  `<ul>${scopes.map(scope => `<li>${escape(oauthScopeLabels[scope])}</li>`).join('')}</ul>`

async function page(title: string, body: string, status = 200, callbackScheme = '') {
  const frame = await themeFrame({ href: '/frame.css', productName: branding.name, accentColor: branding.primaryColor })
  return new Response(`<!doctype html><html lang="en"${frame.htmlClass}><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${escape(title)} · Inkwell</title>${fontHead}${frame.head}</head><body><main>${frame.brand}<h1>${escape(title)}</h1>${body}</main></body></html>`, {
    status,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      // A no-referrer document sends a null Origin on Chromium form submissions.
      // Same-origin retains the Origin check and suppresses referrers to callbacks.
      'referrer-policy': 'same-origin',
      'content-security-policy': `default-src 'none'; base-uri 'none'; form-action 'self'${callbackScheme}; frame-ancestors 'none'; ${frame.policy}`,
      'x-robots-tag': 'noindex, nofollow',
    },
  })
}

export function oauthConsentPage(actor: Actor, authorization: Awaited<ReturnType<typeof oauthAuthorization>>, consentId: string) {
  return page('Connect an app', `<p><strong>${escape(authorization.client.name)}</strong> requests access to this Inkwell through your account (${escape(actor.email)}).</p>
    ${scopeList(authorization.scopes)}
    <dl><dt>App callback</dt><dd>${escape(authorization.redirect)}</dd></dl>
    <p>You can disconnect this app in Connected apps.</p>
    <form action="${oauthAuthorizePath}" method="post">
      ${hidden('consent', consentId)}
      <button type="submit" name="decision" value="allow">Allow access</button>
      <button type="submit" name="decision" value="deny">Deny access</button>
    </form>`, 200, ` ${new URL(authorization.redirect).protocol}`)
}

export function oauthAppsPage({ clients, grants }: Awaited<ReturnType<typeof oauthConnections>>) {
  const grantList = grants.map(grant => `<section><h3>${escape(grant.name)}</h3>
    <p>${escape(grant.redirect_uri)}</p>${scopeList(JSON.parse(grant.scopes))}
    <form action="${oauthAppsPath}" method="post">
      ${hidden('id', grant.id)}<button type="submit" name="action" value="disconnect">Disconnect ${escape(grant.name)}</button>
    </form></section>`).join('')
  const registration = clients && `<h2>App registrations</h2>
    ${clients.map(client => `<section><h3>${escape(client.name)}${client.disabled_at === null ? '' : ' (disabled)'}</h3>
      <dl><dt>Client ID</dt><dd><code>${escape(client.id)}</code></dd><dt>Callback</dt><dd>${escape(client.redirect_uri)}</dd></dl>
      ${scopeList(JSON.parse(client.scopes))}
      ${client.disabled_at === null ? `<form action="${oauthAppsPath}" method="post">
        ${hidden('id', client.id)}<button type="submit" name="action" value="disable">Disable ${escape(client.name)} for everyone</button>
      </form>` : ''}</section>`).join('')}
    <h3>Register an app</h3>
    <form action="${oauthAppsPath}" method="post">
      <label>App name <input name="name" required maxlength="100"></label>
      <label>Callback URL <input name="redirect_uri" type="url" required maxlength="500"></label>
      <fieldset><legend>Scopes this app may request</legend>
        ${Object.entries(oauthScopeLabels).map(([scope, label]) => `<label><input type="checkbox" name="scope" value="${scope}"> ${escape(label)}</label>`).join('')}
      </fieldset>
      <button type="submit" name="action" value="register">Register app</button>
    </form>`
  return page('Connected apps', `<p><a href="/app">Return to workspace</a> · <a href="/api/v1/openapi.json">OpenAPI description</a></p>
    <h2>Your connections</h2>${grantList || '<p>You have no active connections.</p>'}${registration ?? ''}`)
}

export function oauthPageError(title: string, message: string, status: number) {
  return page(title, `<p>${escape(message)}</p><p><a href="${oauthAppsPath}">Connected apps</a></p>`, status)
}
