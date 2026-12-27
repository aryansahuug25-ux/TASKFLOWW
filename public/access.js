'use strict';

const recoveryParams = new URLSearchParams(location.search);
const emailProof = recoveryParams.get('recover') === '1' && recoveryParams.get('mode') === 'signIn' && recoveryParams.get('oobCode');
if (emailProof) history.replaceState(null, '', location.pathname);

function accessPost(path, data) {
  return request(path, { method: 'POST', body: JSON.stringify(data) });
}

let googleClient;
async function prepareGoogle() {
  const [app, sdk, config] = await Promise.all([
    import('https://www.gstatic.com/firebasejs/12.7.0/firebase-app.js'),
    import('https://www.gstatic.com/firebasejs/12.7.0/firebase-auth.js'),
    fetch('/firebase.json').then(r => r.json())
  ]);
  const auth = sdk.initializeAuth(app.initializeApp(config), {
    persistence: sdk.inMemoryPersistence, popupRedirectResolver: sdk.browserPopupRedirectResolver
  });
  const provider = new sdk.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: 'select_account' });
  return async () => {
    const result = await sdk.signInWithPopup(auth, provider);
    try { return await result.user.getIdToken(); }
    finally { await sdk.signOut(auth); }
  };
}

async function googleAccess(linking) {
  const status = $(linking ? '#securityStatus' : '#accessError');
  const button = $(linking ? '#linkGoogle' : '#google');
  button.disabled = true;
  status.textContent = 'Waiting for Google…';
  try {
    const getToken = await (googleClient ||= prepareGoogle());
    if (!getToken) throw new Error('Could not load Google. Check your connection and try again.');
    const token = await getToken();
    await accessPost(linking ? '/link-google' : '/google', { token });
    if (linking) {
      status.textContent = 'Google linked. You can now use either sign-in method.';
      button.hidden = true;
    } else location.reload();
  } catch (err) {
    status.textContent = err.code === 'auth/popup-closed-by-user' ? 'Sign-in cancelled.' :
      err.code ? 'Google sign-in failed. Allow pop-ups and try again.' : err.message;
    googleClient = null;
  } finally { button.disabled = false; }
}

function accountOptions(user) {
  $('#account').hidden = !user;
  if (!user) return;
  $('#accountLabel').textContent = user.email;
  $('#linkGoogle').hidden = !!user.linked;
  $('#account').onclick = () => $('#security').showModal();
  $('#linkGoogle').onclick = () => googleAccess(true);
  $('#security').onclose = () => {
    $('#privateCode').textContent = '';
    $('#securityStatus').textContent = '';
  };
  $('#generateCode').onclick = async () => {
    $('#generateCode').disabled = true;
    try {
      const result = await accessPost('/recovery-code', {});
      if ($('#security').open) $('#privateCode').textContent = result.code;
    } catch (err) { $('#securityStatus').textContent = err.message; }
    finally { $('#generateCode').disabled = false; }
  };
}

function setupAccess(current) {
  const dialog = $('#recovery');
  const form = $('#recoveryForm');
  const status = $('#resetStatus');
  const submit = $('#resetSubmit');
  const toggle = $('#useCode');
  let mode;
  function display(next) {
    mode = next;
    status.textContent = '';
    $('#resetHeading').textContent = next === 'email' ? 'Forgot password?' : 'Choose a new password';
    $('#resetInstructions').textContent = next === 'email'
      ? 'We’ll send a one-time Firebase sign-in link to verify your email. Open it to set a new TaskFlow password.'
      : 'Enter your account email. Resetting your password signs you out on all devices.';
    $('#codeField').hidden = $('#resetCode').disabled = next !== 'code';
    $('#newField').hidden = $('#newPassword').disabled = next === 'email';
    submit.textContent = next === 'email' ? 'Send email link' : 'Reset password';
    toggle.textContent = next === 'email' ? 'Use a saved recovery code' : 'Request another email link';
  }
  $$('[data-dismiss]').forEach(b => b.onclick = () => b.closest('dialog').close());
  const preload = () => { googleClient ||= prepareGoogle().catch(() => { googleClient = null; return null; }); };
  for (const b of [$('#google'), $('#linkGoogle')]) {
    b.addEventListener('pointerenter', preload);
    b.addEventListener('focus', preload);
  }
  $('#google').onclick = () => googleAccess(false);
  $('#forgot').onclick = () => {
    display('email');
    $('#resetEmail').value = $('#email').value;
    dialog.showModal();
  };
  dialog.onclose = () => {
    form.reset();
    if (current?.id && emailProof) location.reload();
  };
  toggle.onclick = () => display(mode === 'email' ? 'code' : 'email');
  form.onsubmit = async event => {
    event.preventDefault();
    const email = $('#resetEmail').value.trim();
    submit.disabled = toggle.disabled = true;
    status.textContent = 'Please wait…';
    try {
      if (mode === 'email') {
        await accessPost('/forgot', { email });
        status.textContent = 'If your account exists, look for “Sign in to TaskFlow Pro” from noreply@taskflow-pro-f45d6.firebaseapp.com. Check Spam too. Open the link to set a new password.';
      } else {
        await accessPost('/reset', { email, password: $('#newPassword').value,
          ...(mode === 'link' ? { oobCode: emailProof } : { code: $('#resetCode').value.trim() }) });
        resetChannel?.postMessage(email.toLowerCase());
        if (current?.id) {
          form.reset();
          form.hidden = true;
          $('#resetHeading').textContent = 'Password updated';
          $('#resetInstructions').textContent = current.email === email.toLowerCase()
            ? 'Close this window to sign in with your new password.'
            : 'Your other workspace is still signed in. Close this window to return to it.';
          return;
        }
        dialog.close();
        if ($('#password').autocomplete === 'new-password') $('#switchAccess').click();
        $('#email').value = email;
        $('#password').value = '';
        $('#accessError').textContent = 'Password updated. Sign in with your new password.';

      }
    } catch (err) { status.textContent = err.message; }
    finally { submit.disabled = toggle.disabled = false; }
  };
  if (emailProof) { display('link'); dialog.showModal(); }
}
