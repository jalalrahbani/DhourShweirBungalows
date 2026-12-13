import { api } from './booking-api.js';

const form = document.getElementById('owner-setup');
const status = document.getElementById('setup-status');
const password = document.getElementById('setup-password');
const confirmPassword = document.getElementById('setup-confirm');
const submit = form.querySelector('button');
const parameters = new URLSearchParams(location.hash.slice(1));
let invitation = parameters.get('invite');
let accessToken = '';

if (invitation) {
  history.replaceState(null, '', location.pathname + location.search);
  form.hidden = false;
  status.textContent = '';
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  if (submit.disabled || (!invitation && !accessToken)) return;
  if (password.value !== confirmPassword.value) {
    status.textContent = 'The passwords don’t match.';
    confirmPassword.focus();
    return;
  }

  const newPassword = password.value;
  submit.disabled = true;
  status.textContent = 'Setting your password…';
  try {
    if (!accessToken) {
      const session = await api('/auth/v1/verify', { token_hash: invitation, type: 'invite' });
      accessToken = session.access_token;
      invitation = '';
    }
    await api('/auth/v1/user', { password: newPassword }, accessToken, 'PUT');
    void api('/auth/v1/logout?scope=local', {}, accessToken).catch(() => {});
    accessToken = '';
    form.reset();
    form.hidden = true;
    status.textContent = 'Your password is set. Go to owner sign-in to log in.';
  } catch (error) {
    if ([400, 401, 403, 422].includes(error.status) && (!accessToken || [401, 403].includes(error.status))) {
      accessToken = '';
      invitation = '';
      form.reset();
      form.hidden = true;
      status.textContent = 'This invitation is invalid or has expired. Ask for a new invitation.';
    } else {
      status.textContent = accessToken && error.status < 500
        ? error.message
        : 'Setup is temporarily unavailable. Try again in a moment.';
    }
  } finally {
    submit.disabled = false;
  }
});
