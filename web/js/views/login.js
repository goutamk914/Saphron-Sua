import { el, setIcon } from '../ui.js';
import { providerLogo } from './providerLogos.js';
import {
  loginWithProvider, loginWithEmail, signUpWithEmail, firebaseConfigured, getState,
  recheckVerification, resendVerification, refresh, loginDemo,
} from '../auth.js';
import { signOutEverywhere } from '../signout.js';
import { parentCodeForm } from './parentCodeForm.js';
import { ageGateCard } from './ageGate.js';
import { toggleTheme, currentTheme } from '../theme.js';

const BIG = [['google', 'Continue with Google'], ['microsoft', 'Continue with Microsoft']];

function heroMarquee() {
  const group = () => el('span', {}, [
    ...Array.from({ length: 6 }).flatMap(() => [document.createTextNode('Education For All '), el('em', { text: '✳ ' })]),
  ]);
  return el('div', { class: 'hero-marquee' }, el('div', { class: 'hero-marquee__track' }, [group(), group()]));
}

/** Single-flight runner for button actions; errors go to showErr. */
function makeRunner(showErr) {
  let busy = false;
  return async (fn) => { if (busy) return; busy = true; try { await fn(); } catch (e) { showErr(e.message); } finally { busy = false; } };
}

const smallBtn = (text, cls, onclick) => el('button', { class: 'btn btn--sm ' + cls, text, onclick });

/** Shown instead of the form when the server says the email is not verified yet. */
function verifyPanel(message, run) {
  return el('div', { class: 'error-box', style: 'margin-top:14px;display:grid;gap:10px' }, [
    el('span', { text: message }),
    el('div', { style: 'display:flex;flex-wrap:wrap;gap:8px' }, [
      smallBtn("I've verified my email", 'btn--primary', () => run(recheckVerification)),
      smallBtn('Resend verification email', 'btn--ghost', () => run(resendVerification)),
      smallBtn('Sign out', 'btn--ghost', () => run(signOutEverywhere)),
    ]),
  ]);
}

/** The server will not create a general account for this email right now (age lockout). */
function ageLockedPanel(message, run) {
  return el('div', { class: 'error-box', role: 'alert', style: 'margin-top:14px;display:grid;gap:10px' }, [
    el('span', { text: message }),
    el('div', {}, smallBtn('Sign out', 'btn--ghost', () => run(signOutEverywhere))),
  ]);
}

/** A signed-in self-signup that a school admin has not approved yet. */
function pendingCard(pending) {
  const status = el('p', { class: 'helper', style: 'margin-top:12px' });
  const run = makeRunner((m) => { status.textContent = m; });
  const check = () => run(async () => {
    await refresh();
    if (getState().pending) status.textContent = "Still waiting. You'll get in as soon as an administrator approves your account.";
  });
  return el('div', { class: 'login__card' }, [
    el('h2', { class: 'display', style: 'font-size:28px', text: 'Waiting for approval' }),
    el('p', { class: 'helper', style: 'margin:8px 0 18px', text: `Thanks for signing up${pending.email ? ' as ' + pending.email : ''}. Your school administrator needs to approve your account before you can use Saphron Sua.` }),
    parentCodeForm({
      hint: 'Enter the one-time code your child’s school gave you and you’re in right away. No approval wait.',
      onLinked: () => run(refresh),
    }),
    el('p', { class: 'helper', style: 'margin:16px 0 8px', text: 'No code? You can keep waiting for an administrator instead.' }),
    el('div', { style: 'display:flex;flex-wrap:wrap;gap:8px' }, [
      smallBtn('Check again', 'btn--primary', check),
      smallBtn('Sign out', 'btn--ghost', () => run(signOutEverywhere)),
    ]),
    status,
  ]);
}

/** Shown only when the server reports demoMode (GET /api/auth/config); never in production. */
function demoPanel(run) {
  const email = el('input', { class: 'input', type: 'email', placeholder: 'admin@school.org', autocomplete: 'off', 'aria-label': 'Demo account email' });
  const go = () => run(async () => loginDemo(email.value));
  email.addEventListener('keydown', (e) => { if (e.key === 'Enter') go(); });
  return el('div', { class: 'demo-signin', role: 'note' }, [
    el('b', { text: 'Demo mode' }),
    el('p', { class: 'helper', text: 'This server accepts demo sign-in: enter any account email, no password.' }),
    el('div', { class: 'inline-form' }, [email, smallBtn('Demo sign-in', 'btn--ghost', go)]),
  ]);
}

export default function loginView() {
  const st = getState();
  const errBox = el('div');
  const showErr = (m) => errBox.replaceChildren(el('div', { class: 'error-box', style: 'margin-top:14px', text: m }));
  const run = makeRunner(showErr);
  if (st.pending) return loginShell(pendingCard(st.pending));
  if (st.ageCheck) return loginShell(ageGateCard(st.ageCheck));
  if (st.ageLocked && st.error) errBox.replaceChildren(ageLockedPanel(st.error, run));
  else if (st.needsVerification && st.error) errBox.replaceChildren(verifyPanel(st.error, run));
  else if (st.error) showErr(st.error);

  const hero = el('div', { class: 'login__hero' }, [
    el('div', { class: 'hero-brand' }, [
      el('span', { class: 'dashmark', style: 'width:30px;height:30px' }, el('img', { src: 'assets/logo.webp', alt: '' })),
      el('b', { text: 'Saphron Sua', style: 'font-size:17px' }),
    ]),
    el('div', { class: 'hero-body' }, [
      el('div', { class: 'hero-eyebrow', text: 'Saphron Initiative' }),
      el('h1', { class: 'hero-word' }, ['Saphron ', el('span', { class: 'g', text: 'Sua' })]),
      el('div', { class: 'hero-rule' }),
      el('p', { class: 'hero-tag', text: 'The school’s messages, tickets, events, documents and feedback — gathered into one calm place for families, teachers and admins.' }),
    ]),
    heroMarquee(),
  ]);

  // Provider buttons: Google + Microsoft.
  const providers = el('div', {}, BIG.map(([key, label]) =>
    el('button', { class: 'provider-big', disabled: !firebaseConfigured, onclick: () => run(() => loginWithProvider(key)), }, [providerLogo(key), el('span', { text: label })])));

  // Always-visible email + password form.
  let mode = 'signin';
  const email = el('input', { class: 'input', type: 'email', placeholder: 'you@school.org', autocomplete: 'email' });
  const pass = el('input', { class: 'input', type: 'password', placeholder: 'Password', autocomplete: 'current-password' });
  const submit = el('button', { class: 'btn btn--gold btn--block', style: 'padding:13px', text: 'Sign in',
    onclick: () => run(() => (mode === 'signup' ? signUpWithEmail(email.value, pass.value) : loginWithEmail(email.value, pass.value))) });
  const swap = el('button', { class: 'btn btn--ghost btn--block', style: 'border:0;color:var(--muted)', text: 'New here? Create an account',
    onclick: () => {
      mode = mode === 'signup' ? 'signin' : 'signup';
      submit.textContent = mode === 'signup' ? 'Create account' : 'Sign in';
      swap.textContent = mode === 'signup' ? 'Have an account? Sign in' : 'New here? Create an account';
    } });
  email.addEventListener('keydown', (e) => e.key === 'Enter' && pass.focus());
  pass.addEventListener('keydown', (e) => e.key === 'Enter' && submit.click());

  const emailForm = el('div', { style: 'display:grid;gap:12px' }, [
    el('label', { class: 'field' }, [el('span', {}, 'Email'), email]),
    el('label', { class: 'field' }, [el('span', {}, 'Password'), pass]),
    submit,
    swap,
  ]);

  const card = el('div', { class: 'login__card' }, [
    el('div', { class: 'login__card-mobilebrand' }, el('span', { class: 'dashmark', style: 'width:34px;height:34px' }, el('img', { src: 'assets/logo.webp', width: '34', alt: '' }))),
    el('h2', { class: 'display', style: 'font-size:32px', text: 'Sign in' }),
    el('p', { class: 'helper', style: 'margin:8px 0 22px', text: 'Welcome back to Saphron Sua.' }),
    providers,
    el('div', { class: 'or', text: 'or' }),
    emailForm,
    st.demoMode ? demoPanel(run) : null,
    !firebaseConfigured ? el('p', { class: 'helper', style: 'margin-top:12px', text: 'Sign-in is not configured yet.' }) : null,
    st.notice ? el('p', { class: 'helper login__notice', role: 'status', text: st.notice }) : null,
    errBox,
  ]);
  return loginShell(card, hero);
}

/** Page chrome around a card: back link, theme toggle, and the optional hero. */
function loginShell(card, hero = null) {
  const themeBtn = el('button', { class: 'iconbtn', style: 'position:absolute;top:16px;right:16px;z-index:5', icon: currentTheme() === 'dark' ? 'sun' : 'moon',
    onclick: (e) => { const t = toggleTheme(); setIcon(e.currentTarget, t === 'dark' ? 'sun' : 'moon'); } });

  // Back to the public landing site (served at "/"; absolute path ignores the /app base).
  const backLink = el('a', { href: '/', class: 'login__back', title: 'Back to home', icon: ['back', 15] }, el('span', { text: 'Home' }));

  return el('div', { class: 'login', style: 'position:relative' }, [backLink, themeBtn, el('div', { class: 'login__panel' }, card), hero]);
}
