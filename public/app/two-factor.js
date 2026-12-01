const root = document.querySelector('#two-factor');
const message = root.querySelector('#factor-error');
const status = root.querySelector('#factor-status');
const controls = root.querySelector('#factor-controls');
const errors = {
  unauthenticated: 'Your session ended. Sign in again.',
  factor_fresh_signin: 'Sign in again before changing this setting.',
  invalid_factor: 'That proof is invalid or has already been used. Try again.',
  factor_challenge_expired: 'Setup or verification expired. Start it again.',
  factor_changed: 'This sign-in changed. Reload the page and try again.',
  factor_rate_limited: 'Too many attempts. Wait up to ten minutes before trying again.',
};

async function post(operation, input = {}) {
  const response = await fetch('/auth/two-factor/' + operation, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...input, returnTo: root.dataset.returnTo }),
  });
  const value = await response.json();
  if (!response.ok) throw new Error(errors[value.error] ?? 'The request could not be completed. Try again.');
  return value;
}

async function run(action) {
  message.hidden = true;
  status.hidden = true;
  const buttons = [...controls.querySelectorAll('button')];
  buttons.forEach(button => { button.disabled = true; });
  try {
    await action();
  } catch (error) {
    message.textContent = error instanceof Error ? error.message : 'The request could not be completed. Try again.';
    message.hidden = false;
  } finally {
    buttons.forEach(button => { button.disabled = false; });
  }
}

function finish(value) {
  if (!value.recoveryCodes) {
    location.assign(value.returnTo);
    return;
  }
  const list = root.querySelector('#factor-recovery-codes');
  for (const code of value.recoveryCodes) {
    const item = list.appendChild(document.createElement('li'));
    item.appendChild(document.createElement('code')).textContent = code;
  }
  controls.hidden = true;
  root.querySelector('#factor-recovery').hidden = false;
  root.querySelector('#recovery-heading').focus();
}

for (const button of root.querySelectorAll('[data-passkey]')) {
  button.addEventListener('click', () => run(async () => {
    if (!globalThis.PublicKeyCredential?.parseCreationOptionsFromJSON) {
      throw new Error('Passkeys are unavailable in this browser. Try a current browser or use an authenticator app or recovery code.');
    }
    const operation = 'passkey-' + button.dataset.passkey;
    const { options } = await post(operation + '-options');
    let credential;
    try {
      credential = button.dataset.passkey === 'enroll'
        ? await navigator.credentials.create({ publicKey: PublicKeyCredential.parseCreationOptionsFromJSON(options) })
        : await navigator.credentials.get({ publicKey: PublicKeyCredential.parseRequestOptionsFromJSON(options) });
    } catch {
      throw new Error('The browser could not complete the passkey request. Try again or use another available method.');
    }
    if (!credential) throw new Error('The passkey request was cancelled.');
    finish(await post(operation, { credential: credential.toJSON() }));
  }));
}

root.querySelector('#start-authenticator')?.addEventListener('click', () => run(async () => {
  const value = await post('totp-enroll-options');
  root.querySelector('#authenticator-key').textContent = value.secret;
  root.querySelector('#authenticator-qr').src = value.qr;
  const setup = root.querySelector('#authenticator-setup');
  setup.hidden = false;
  setup.querySelector('input').value = '';
  setup.querySelector('input').focus();
}));

for (const form of root.querySelectorAll('[data-operation]')) {
  form.addEventListener('submit', event => {
    event.preventDefault();
    const operation = form.dataset.operation;
    void run(async () => {
      if (operation === 'policy') {
        const value = await post(operation, { required: form.elements.required.checked });
        if (value.pending) { location.reload(); return; }
        status.textContent = 'Two-factor sign-in policy saved.';
        status.hidden = false;
      } else {
        finish(await post(operation, { code: form.elements.code.value }));
      }
    });
  });
}
