import QRCode from 'qrcode/lib/browser.js';
import { oaSessions } from '../operator-auth/accounts/oa.mjs';
import { AuthStore } from '../operator-auth/accounts/store.mjs';
import { configure } from '../operator-auth/config.mjs';
import { constantEqual, opaqueToken } from '../operator-auth/crypto.mjs';
import { deny } from '../operator-auth/errors.mjs';
import { requirePost, sessionCookie } from '../operator-auth/http.mjs';
import { safeReturnTo } from '../operator-auth/policy.mjs';
import { decode, encode, utf8 } from '../operator-auth/identity/oidc/aes-gcm.mjs';
import { factorStore } from './store.mjs';
import { newAuthenticatorKey, sealedAuthenticatorKeys, verifyAuthenticatorCode } from './totp.mjs';

// Load the metadata initializer first even when the production bundler splits these dependencies.
async function webAuthn() {
  await import('reflect-metadata');
  return import('@simplewebauthn/server');
}

const freshMs = 15 * 60_000;
const challengeMs = 5 * 60_000;
const attemptWindow = 10 * 60_000;
const attemptLimit = 10;
const codePattern = /^[a-f0-9]{8}(?:-[a-f0-9]{8}){3}$/;

function recoveryCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(bytes, byte => byte.toString(16).padStart(2, '0')).join('').match(/.{8}/g).join('-');
}

export function createTwoFactor({ db, config: input, clock = Date.now }) {
  const config = configure(input);
  const store = new AuthStore(db);
  const { authenticate: authenticatePrimary, hash } = oaSessions({ config, store, clock });
  const data = factorStore(store);
  const keys = sealedAuthenticatorKeys(hash);
  const rpID = new URL(config.origin).hostname;
  const passkeys = !/^\d+(\.\d+){3}$|^\[/.test(rpID);
  const recoveryDigest = (actor, code) => hash('two-factor:recovery', actor.operator.id + ':' + code);
  const fresh = (actor, state) => clock() - Math.max(actor.createdAt, state.verifiedAt ?? 0) < freshMs;

  async function access(request) {
    const actor = await authenticatePrimary(request);
    if (!actor) return null;
    const state = await data.state(actor, clock());
    if (!state) return null;
    const sso = actor.kind === 'oidc';
    const pending = !sso && !state.secondFactor && Boolean(state.required || state.method);
    return { actor, state, sso, pending };
  }

  async function info(request) {
    const value = await access(request);
    if (!value) return null;
    const { actor, state, sso, pending } = value;
    return {
      pending, sso, passkeys, method: state.method, required: Boolean(state.required),
      owner: !pending && actor.operator.role === 'owner',
      fresh: fresh(actor, state),
    };
  }

  async function act(request, operation, input) {
    requirePost(request, config);
    const accessState = await access(request);
    if (!accessState) deny('unauthenticated', 401);
    const { actor, state, sso, pending } = accessState;
    const now = clock();
    if (operation === 'policy') {
      if (pending || actor.operator.role !== 'owner') deny('owner_required');
      if (typeof input.required !== 'boolean') deny('invalid_input');
      if (!fresh(actor, state)) deny('factor_fresh_signin', 403);
      await data.setPolicy(actor, input.required, now);
      return { required: input.required, pending: input.required && !sso && !state.secondFactor };
    }

    if (sso || state.secondFactor) deny('factor_unavailable', 403);
    if (!passkeys && operation.startsWith('passkey-')) deny('factor_unavailable', 403);
    if (!fresh(actor, state)) deny('factor_fresh_signin', 403);
    const start = async (kind, payload) => data.start(actor, { id: crypto.randomUUID(), operation: kind, payload, expiresAt: now + challengeMs }, now);
    if (operation === 'totp-enroll-options' && !state.method) {
      const secret = newAuthenticatorKey();
      const issuer = config.branding.productName.replaceAll(':', ' ');
      const label = encodeURIComponent(issuer) + ':' + encodeURIComponent(actor.operator.email);
      const uri = `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(issuer)}&digits=6&period=30`;
      const svg = await QRCode.toString(uri, { type: 'svg', width: 192 });
      await start('totp-enroll', await keys.seal(actor.operator.id, secret));
      return { secret, qr: 'data:image/svg+xml;base64,' + btoa(svg) };
    }
    if (operation === 'passkey-enroll-options' && !state.method) {
      const options = await (await webAuthn()).generateRegistrationOptions({
        rpID, rpName: config.branding.productName, userName: actor.operator.email,
        userID: utf8.encode(actor.operator.id), attestationType: 'none',
        authenticatorSelection: { residentKey: 'preferred', userVerification: 'required' },
        supportedAlgorithmIDs: [-7, -257], timeout: 60_000,
      });
      await start('passkey-enroll', options.challenge);
      return { options };
    }
    if (operation === 'passkey-verify-options' && state.method === 'passkey') {
      const member = await data.member(actor);
      const options = await (await webAuthn()).generateAuthenticationOptions({
        rpID, allowCredentials: [{ id: member.passkeyId }], userVerification: 'required', timeout: 60_000,
      });
      await start('passkey-verify', options.challenge);
      return { options };
    }

    const enrolling = !state.method && ['totp-enroll', 'passkey-enroll'].includes(operation);
    const verifying = (state.method === 'totp' && operation === 'totp-verify')
      || (state.method === 'passkey' && operation === 'passkey-verify') || (state.method && operation === 'recovery');
    if (!enrolling && !verifying) deny('factor_unavailable', 403);
    const [attempts] = await store.limits([await hash('two-factor:attempts', actor.operator.id)], now, attemptWindow);
    if (attempts > attemptLimit) deny('factor_rate_limited', 429);

    const member = enrolling ? null : await data.member(actor);
    const method = operation.split('-')[0];
    let challenge, credential, passkeyId, counter, recoveryHash;
    if (enrolling || method === 'passkey') {
      challenge = await data.challenge(actor, operation, now);
      if (!challenge) deny('factor_challenge_expired');
    }
    if (method === 'totp') {
      credential = enrolling ? challenge.payload : member.credential;
      const secret = await keys.open(actor.operator.id, credential);
      counter = await verifyAuthenticatorCode(secret, input.code, now, member?.counter);
      if (counter === null) deny('invalid_factor');
    } else if (method === 'passkey') {
      const expected = { response: input.credential, expectedChallenge: challenge.payload, expectedOrigin: config.origin, expectedRPID: rpID, requireUserVerification: true };
      try {
        if (enrolling) {
          const { verified, registrationInfo } = await (await webAuthn()).verifyRegistrationResponse(expected);
          if (!verified) deny('invalid_factor');
          ({ id: passkeyId, counter } = registrationInfo.credential);
          credential = encode(registrationInfo.credential.publicKey);
        } else {
          if (input.credential?.id !== member.passkeyId) deny('invalid_factor');
          const userHandle = input.credential?.response?.userHandle;
          if (userHandle && !constantEqual(userHandle, encode(utf8.encode(actor.operator.id)))) deny('invalid_factor');
          const result = await (await webAuthn()).verifyAuthenticationResponse({
            ...expected,
            credential: { id: member.passkeyId, publicKey: decode(member.credential), counter: member.counter },
          });
          if (!result.verified) deny('invalid_factor');
          counter = result.authenticationInfo.newCounter;
        }
      } catch { deny('invalid_factor'); }
    } else {
      const code = typeof input.code === 'string' ? input.code.trim().toLowerCase() : '';
      if (!codePattern.test(code)) deny('invalid_factor');
      recoveryHash = await recoveryDigest(actor, code);
    }

    const token = opaqueToken();
    const newHash = await hash('session', token);
    const recoveryCodes = enrolling ? Array.from({ length: 8 }, recoveryCode) : [];
    const enrollment = enrolling ? { credential, passkeyId, recoveryHashes: await Promise.all(recoveryCodes.map(code => recoveryDigest(actor, code))) } : null;
    const completedAt = clock();
    await data.finish({ actor, challenge, now: completedAt, newHash, method, enrollment, member, counter, recoveryHash });
    const cookie = sessionCookie(token, config, Math.floor((actor.expiresAt - completedAt) / 1000));
    return { cookie, returnTo: safeReturnTo(input.returnTo), ...(enrollment ? { recoveryCodes } : {}) };
  }

  return {
    info,
    act,
    async getSession(request) {
      const value = await access(request);
      if (!value || value.pending) return null;
      const { hash: _, ...session } = value.actor;
      return value.state.secondFactor ? { ...session, secondFactor: value.state.secondFactor } : session;
    },
    // Base's HTTP handlers keep their own origin, role and proof checks. A
    // first-factor cookie is useful only to finish authentication or sign out.
    async protect(request) {
      if (!(await access(request))?.pending) return request;
      const headers = new Headers(request.headers);
      const cookies = headers.get('cookie').split(';').map(part => part.trim())
        .filter(part => !part.startsWith(config.cookieName + '='));
      if (cookies.length) headers.set('cookie', cookies.join('; '));
      else headers.delete('cookie');
      return new Request(request, { headers });
    },
  };
}
