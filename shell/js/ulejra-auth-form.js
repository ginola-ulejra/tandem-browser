// Ulejra sign-in with a code sent by email, shared by the launch screen (index.html) and
// Settings > Ulejra Account. Talks only to the local API (/integrations/ulejra/*), which forwards
// to the Ulejra server; tokens never reach the page.
//
//   UlejraAuthForm.mount(container, { onSignedIn(status), onSignupOpened() }) -> { reset(), focus() }
//
// Accounts are created on the web's one-screen sign-up, which also sets up the Secure ID and the
// agent team: "Create account" opens it in a tab (onSignupOpened lets the launch screen step
// aside). Signing in with an address that has no account offers the same.
(function () {
  const apiBase = () =>
    window.tandemApi?.baseUrl?.() || window.__TANDEM_API_BASE__ || 'http://127.0.0.1:8765';

  const TEMPLATE = `
    <div class="uaf-tabs" role="tablist" aria-label="Ulejra account">
      <button type="button" role="tab" class="uaf-tab" data-mode="signin" id="uaf-tab-signin" aria-controls="uaf-panel-signin">Sign in</button>
      <button type="button" role="tab" class="uaf-tab" data-mode="signup" id="uaf-tab-signup" aria-controls="uaf-panel-signup">Create account</button>
    </div>
    <div role="tabpanel" id="uaf-panel-signin" aria-labelledby="uaf-tab-signin">
      <form class="uaf-step" data-step="email" novalidate>
        <label class="uaf-field">
          <span class="uaf-label">Email</span>
          <input class="uaf-input" name="email" type="email" autocomplete="email" spellcheck="false" maxlength="120" placeholder="you@example.com" />
        </label>
        <p class="uaf-error" role="alert"></p>
        <button class="uaf-primary" type="submit">Send code</button>
      </form>
      <form class="uaf-step" data-step="code" novalidate hidden>
        <p class="uaf-notice" role="status"></p>
        <label class="uaf-field">
          <span class="uaf-label">6-digit code</span>
          <input class="uaf-input uaf-code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" maxlength="6" placeholder="123456" />
        </label>
        <p class="uaf-error" role="alert"></p>
        <button class="uaf-primary" type="submit">Sign in</button>
        <div class="uaf-links">
          <button type="button" class="uaf-link" data-action="resend">Resend code</button>
          <button type="button" class="uaf-link" data-action="change">Use a different email</button>
        </div>
      </form>
      <div class="uaf-step" data-step="no-account" hidden>
        <p class="uaf-notice" role="status">No Ulejra account uses this email yet. Create one on the web, then sign in here with the same email.</p>
        <button class="uaf-primary" type="button" data-action="open-signup">Create account on the web</button>
        <p class="uaf-error" role="alert"></p>
        <div class="uaf-links">
          <button type="button" class="uaf-link" data-action="change">Use a different email</button>
        </div>
      </div>
    </div>
    <div role="tabpanel" id="uaf-panel-signup" aria-labelledby="uaf-tab-signup" class="uaf-step" data-step="signup" hidden>
      <p class="uaf-notice">Sign-up takes one screen on the web: your name, country, email and what you do. Ulejra then creates your verified AI agent and its team.</p>
      <p class="uaf-notice">When you are done, come back here and sign in with the same email.</p>
      <button class="uaf-primary" type="button" data-action="open-signup">Open sign-up</button>
      <p class="uaf-error" role="alert"></p>
    </div>`;

  async function post(path, body) {
    const res = await fetch(`${apiBase()}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = await res.json().catch(() => ({}));
    return { ok: res.ok, body: json };
  }

  function mount(root, options = {}) {
    root.classList.add('uaf');
    root.innerHTML = TEMPLATE;

    const $ = (selector) => root.querySelector(selector);
    const signinPanel = $('#uaf-panel-signin');
    const signupPanel = $('#uaf-panel-signup');
    const emailForm = $('[data-step="email"]');
    const codeForm = $('[data-step="code"]');
    const noAccount = $('[data-step="no-account"]');
    const emailInput = emailForm.elements.email;
    const codeInput = codeForm.elements.code;
    const emailError = emailForm.querySelector('.uaf-error');
    const codeError = codeForm.querySelector('.uaf-error');
    const sendButton = emailForm.querySelector('.uaf-primary');
    const verifyButton = codeForm.querySelector('.uaf-primary');
    const resendButton = $('[data-action="resend"]');
    const tabs = [...root.querySelectorAll('.uaf-tab')];

    const state = { mode: 'signin', email: '', resendAt: 0, timer: null };

    function showStep(step) {
      emailForm.hidden = step !== 'email';
      codeForm.hidden = step !== 'code';
      noAccount.hidden = step !== 'no-account';
      for (const el of root.querySelectorAll('.uaf-error')) el.textContent = '';
      if (step === 'email') {
        clearInterval(state.timer);
        codeInput.value = '';
      }
    }

    function setMode(mode, focus = true) {
      state.mode = mode;
      for (const tab of tabs) {
        const selected = tab.dataset.mode === mode;
        tab.classList.toggle('active', selected);
        tab.setAttribute('aria-selected', String(selected));
        tab.tabIndex = selected ? 0 : -1;
      }
      signinPanel.hidden = mode !== 'signin';
      signupPanel.hidden = mode !== 'signup';
      showStep('email');
      if (focus) focusCurrent();
    }

    function focusCurrent() {
      if (state.mode === 'signup') signupPanel.querySelector('.uaf-primary').focus();
      else emailInput.focus();
    }

    function tickResend() {
      const left = Math.ceil((state.resendAt - Date.now()) / 1000);
      resendButton.disabled = left > 0;
      resendButton.textContent = left > 0 ? `Resend code (${left}s)` : 'Resend code';
      if (left <= 0) clearInterval(state.timer);
    }

    async function openSignup(button) {
      const errorEl = button.parentElement.querySelector('.uaf-error');
      errorEl.textContent = '';
      button.disabled = true;
      try {
        const { ok, body } = await post('/integrations/ulejra/signup/open', {});
        if (!ok) {
          errorEl.textContent = body.error || 'The sign-up page could not be opened.';
          return;
        }
        options.onSignupOpened?.(body);
      } catch {
        errorEl.textContent = 'The sign-up page could not be opened. Try again.';
      } finally {
        button.disabled = false;
      }
    }

    async function sendCode(fromCodeStep) {
      const errorEl = fromCodeStep ? codeError : emailError;
      const button = fromCodeStep ? resendButton : sendButton;
      errorEl.textContent = '';
      const email = fromCodeStep ? state.email : emailInput.value.trim();
      if (!email) {
        errorEl.textContent = 'Enter your email address.';
        emailInput.focus();
        return;
      }
      button.disabled = true;
      try {
        const { ok, body } = await post('/integrations/ulejra/code/request', { email });
        if (!ok) {
          errorEl.textContent = body.error || 'The code could not be sent.';
          return;
        }
        state.email = body.email;
        if (!fromCodeStep) showStep('code');
        codeForm.querySelector('.uaf-notice').textContent =
          `We sent a 6-digit code to ${body.email}. It expires in 10 minutes.`;
        state.resendAt = Date.now() + (body.resendAfterSec || 60) * 1000;
        clearInterval(state.timer);
        state.timer = setInterval(tickResend, 1000);
        codeInput.focus();
      } catch {
        errorEl.textContent = 'Ulejra is not responding. Try again.';
      } finally {
        if (fromCodeStep) tickResend();
        else button.disabled = false;
      }
    }

    async function verifyCode() {
      codeError.textContent = '';
      const code = codeInput.value.replace(/\D/g, '');
      if (code.length !== 6) {
        codeError.textContent = 'Enter the 6-digit code from the email.';
        codeInput.focus();
        return;
      }
      verifyButton.disabled = true;
      try {
        const { ok, body } = await post('/integrations/ulejra/code/verify', { email: state.email, code });
        if (!ok) {
          codeError.textContent = body.error || 'Sign-in failed.';
          return;
        }
        if (body.nameRequired) {
          // No account for this address: accounts are made on the web sign-up.
          showStep('no-account');
          noAccount.querySelector('.uaf-primary').focus();
          return;
        }
        reset();
        options.onSignedIn?.(body);
      } catch {
        codeError.textContent = 'Ulejra is not responding. Try again.';
      } finally {
        verifyButton.disabled = false;
      }
    }

    function reset() {
      codeInput.value = '';
      setMode(state.mode, false);
    }

    tabs.forEach((tab, index) => {
      tab.addEventListener('click', () => setMode(tab.dataset.mode));
      // APG tabs: arrow keys move between tabs.
      tab.addEventListener('keydown', (e) => {
        if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
        e.preventDefault();
        const next = tabs[(index + (e.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length];
        setMode(next.dataset.mode, false);
        next.focus();
      });
    });
    emailForm.addEventListener('submit', (e) => {
      e.preventDefault();
      sendCode(false);
    });
    codeForm.addEventListener('submit', (e) => {
      e.preventDefault();
      verifyCode();
    });
    codeInput.addEventListener('input', () => {
      codeInput.value = codeInput.value.replace(/\D/g, '').slice(0, 6);
    });
    resendButton.addEventListener('click', () => sendCode(true));
    for (const button of root.querySelectorAll('[data-action="change"]')) {
      button.addEventListener('click', () => {
        showStep('email');
        emailInput.focus();
      });
    }
    for (const button of root.querySelectorAll('[data-action="open-signup"]')) {
      button.addEventListener('click', () => openSignup(button));
    }

    setMode(options.initialMode === 'signup' ? 'signup' : 'signin', false);
    return { reset, focus: focusCurrent };
  }

  window.UlejraAuthForm = { mount };
})();
