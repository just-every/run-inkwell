import { AuthError } from '../operator-auth/errors.mjs';
import { escapeHtml, securityHeaders } from '../operator-auth/http.mjs';
import { readInput } from '../operator-auth/input.mjs';
import { pageResponse } from '../operator-auth/page.mjs';
import { safeReturnTo } from '../operator-auth/policy.mjs';

const path = '/auth/two-factor';
const methodNames = { passkey: 'Passkey', totp: 'Authenticator app' };

function codeForm(operation, label, button, numeric = true) {
  return `<form class="stack" data-operation="${operation}" method="post" action="${path}/${operation}">
    <label>${label}<input name="code" ${numeric ? 'inputmode="numeric" autocomplete="one-time-code" pattern="[0-9]{6}" maxlength="6"' : 'autocomplete="off" spellcheck="false" maxlength="35"'} required></label>
    <button type="submit">${button}</button>
  </form>`;
}

function controls(state, signin) {
  if (state.sso) return '<p>You signed in with your identity provider.</p>';
  if (state.method && !state.pending) return `<p>Enrolled factor: ${methodNames[state.method]}.</p>`;
  if (!state.fresh) return `<p>Sign in again to continue two-factor setup or verification.</p><p><a class="action" href="${signin}">Sign in again</a></p>`;
  const passkeyHost = '<p>Passkeys require a named host. For local use, open the workspace on its configured localhost address.</p>';
  if (!state.method) return `<p>Use a passkey or an authenticator app to protect your account. Save the recovery codes after setup.</p>
    ${state.passkeys ? '' : passkeyHost}
    <div class="stack">
      ${state.passkeys ? '<button type="button" data-passkey="enroll">Create a passkey</button>' : ''}
      <button type="button" class="secondary" id="start-authenticator">Set up an authenticator app</button>
    </div>
    <section id="authenticator-setup" hidden>
      <h2>Set up your authenticator app</h2>
      <p>Scan the QR code or enter the setup key in your app.</p>
      <p><img id="authenticator-qr" alt="Authenticator setup QR code" width="192" height="192"></p>
      <p>Setup key <code id="authenticator-key"></code></p>
      ${codeForm('totp-enroll', 'Authenticator code', 'Verify and finish setup')}
    </section>`;
  const main = state.method === 'totp'
    ? codeForm('totp-verify', 'Authenticator code', 'Verify authenticator code')
    : state.passkeys ? '<p><button type="button" data-passkey="verify">Verify with your passkey</button></p>' : passkeyHost;
  return `${main}<h2>Recovery code</h2><p>Use one of your saved codes if your second factor is unavailable.</p>
    ${codeForm('recovery', 'Recovery code', 'Verify recovery code', false)}`;
}

export async function twoFactorResponse(auth, request) {
  const url = new URL(request.url);
  if (url.pathname !== path && !url.pathname.startsWith(path + '/')) return null;
  const methodNotAllowed = () => Response.json({ error: 'method_not_allowed' }, { status: 405, headers: securityHeaders() });
  if (url.pathname !== path) {
    if (request.method !== 'POST') return methodNotAllowed();
    try {
      const { cookie, ...value } = await auth.twoFactor.act(request, url.pathname.slice(path.length + 1), await readInput(request));
      return Response.json(value, { headers: { ...securityHeaders(), ...(cookie ? { 'Set-Cookie': cookie } : {}) } });
    } catch (error) {
      return error instanceof AuthError
        ? Response.json({ error: error.code }, { status: error.status, headers: securityHeaders() })
        : Response.json({ error: 'auth_unavailable' }, { status: 503, headers: securityHeaders() });
    }
  }
  if (!['GET', 'HEAD'].includes(request.method)) return methodNotAllowed();
  const returnTo = safeReturnTo(url.searchParams.get('returnTo'));
  const continueTo = path + '?' + new URLSearchParams({ returnTo });
  const signinUrl = auth.presentation.signInPath + '?' + new URLSearchParams({ returnTo: continueTo });
  const signin = escapeHtml(signinUrl);
  const state = await auth.twoFactor.info(request);
  if (!state) return new Response(null, { status: 303, headers: { ...securityHeaders(), Location: signinUrl } });
  const heading = state.pending ? state.method ? 'Verify your sign-in' : 'Set up two-factor sign-in' : 'Two-factor sign-in';
  const policyControls = state.fresh ? `<form class="stack" data-operation="policy" method="post" action="${path}/policy">
      <label class="check"><input type="checkbox" name="required" ${state.required ? 'checked' : ''}>Require two-factor sign-in for members who use email or another non-SSO method</label>
      <button type="submit">Save policy</button>
    </form>` : `<p>Two-factor sign-in is ${state.required ? 'required' : 'optional'} for non-SSO members. <a href="${signin}">Sign in again</a> to edit this policy.</p>`;
  const policy = state.owner ? '<h2>Workspace policy</h2>' + policyControls : '';
  const content = `<div id="two-factor" data-return-to="${escapeHtml(returnTo)}">
    <noscript><p>Enable JavaScript to set up or verify two-factor sign-in.</p></noscript>
    <p id="factor-error" class="notice" role="alert" hidden></p>
    <p id="factor-status" role="status" hidden></p>
    <div id="factor-controls">${controls(state, signin)}${policy}
      ${state.pending ? '<p class="secondary-link"><a href="' + signin + '">Use a different account</a></p>' : '<a class="action" href="/app">Back to app</a>'}
    </div>
    <section id="factor-recovery" hidden aria-labelledby="recovery-heading">
      <h2 id="recovery-heading" tabindex="-1">Save your recovery codes</h2>
      <p>Store these codes somewhere safe. Each code works once, and this is the only time these codes are shown.</p>
      <ul id="factor-recovery-codes"></ul>
      <a class="action" href="${escapeHtml(returnTo)}">Continue to Inkwell</a>
    </section>
  </div><script defer src="/app/two-factor.js"></script>`;
  const page = await pageResponse({ branding: auth.presentation, heading, content, method: request.method, referrer: 'strict-origin' });
  const headers = new Headers(page.headers);
  const policyHeader = headers.get('Content-Security-Policy')
    .replace("img-src 'self'", "img-src 'self' data:") + "; script-src 'self'; connect-src 'self'";
  headers.set('Content-Security-Policy', policyHeader);
  return new Response(page.body, { status: page.status, headers });
}
