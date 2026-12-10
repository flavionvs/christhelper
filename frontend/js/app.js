const FINANCIAL_SUPPORT_ENABLED = false;
const FINANCIAL_SUPPORT_NOTICE = "Financial support is not managed through the platform. You may include financial needs in the description, but any financial assistance must be arranged outside the platform.";
const isFinancialType = value => /financial|fundraising|donation/i.test(String(value || ''));

const DEFAULT_API_BASE = 'https://api.christhelper.com';
const GA_MEASUREMENT_ID = 'G-VEBD7Q9H0S';
const GOOGLE_TAG_ID = '';
const GA_ALLOWED_EVENTS = new Set([
  'page_view',
  'sign_up',
  'login',
  'project_list_view',
  'project_view',
  'project_created',
  'project_response_submitted',
  'prayer_submitted',
  'signup_nudge_shown',
  'signup_nudge_clicked',
  'signup_nudge_dismissed',
  'reply_submitted',
  'project_report_submitted',
  'feedback_submitted',
  'volunteer_application_submitted',
  'payment_started',
  'payment_completed',
  'platform_support_started',
  'platform_support_completed',
  'profile_view',
  'admin_view',
  'stripe_onboarding_started',
  'stripe_dashboard_opened',
  'project_card_clicked',
  'project_shared',
  'hero_verse_changed',
  'mobile_menu_toggled'
]);
const trackedOnceKeys = new Set();
let gaReady = false;

function loadGoogleAnalytics() {
  if (!GA_MEASUREMENT_ID) return;
  if (window.__christhelperGaInit) return;
  window.__christhelperGaInit = true;

  window.dataLayer = window.dataLayer || [];
  window.gtag = window.gtag || function gtag(){ window.dataLayer.push(arguments); };
  window.gtag('js', new Date());
  window.gtag('config', GA_MEASUREMENT_ID, {
    send_page_view: true,
    anonymize_ip: true
  });

  const script = document.createElement('script');
  script.async = true;
  script.src = `https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(GOOGLE_TAG_ID || GA_MEASUREMENT_ID)}`;
  script.onload = () => { gaReady = true; };
  document.head.appendChild(script);
}

function trackEvent(name, params = {}) {
  if (!GA_MEASUREMENT_ID || !GA_ALLOWED_EVENTS.has(name)) return;
  if (typeof window.gtag !== 'function') return;

  const cleanParams = {};
  Object.entries(params || {}).forEach(([key, value]) => {
    if (value === undefined || value === null || value === '') return;
    if (Array.isArray(value)) {
      cleanParams[key] = value.join(',');
      return;
    }
    if (typeof value === 'object') return;
    cleanParams[key] = value;
  });

  window.gtag('event', name, cleanParams);
}

function trackOnce(key, name, params = {}) {
  if (trackedOnceKeys.has(key)) return;
  trackedOnceKeys.add(key);
  trackEvent(name, params);
}

function trackPageContext() {
  const pageName = document.body?.dataset?.page || document.title || window.location.pathname;
  trackOnce(`page:${window.location.pathname}${window.location.search}`, 'page_view', {
    page_title: document.title,
    page_path: window.location.pathname,
    page_location: window.location.href,
    page_name: pageName
  });

  if (window.location.pathname.endsWith('/profile.html')) {
    trackOnce('profile_view', 'profile_view', { page_path: window.location.pathname });
  }

  if (window.location.pathname.endsWith('/admin.html')) {
    trackOnce('admin_view', 'admin_view', { page_path: window.location.pathname });
  }

  if (window.location.pathname.endsWith('/success.html')) {
    const params = new URLSearchParams(window.location.search);
    const flowType = params.get('type') || 'project';
    trackOnce(`payment_success:${flowType}`, flowType === 'platform' ? 'platform_support_completed' : 'payment_completed', {
      flow_type: flowType,
      page_path: window.location.pathname
    });
  }
}

loadGoogleAnalytics();
const SITE_ORIGIN = window.location.origin.replace(/\/+$/, '');

function getFixedApiBase() {
  const stored = String(localStorage.getItem('christhelper.api') || '').trim().replace(/\/+$/, '');

  if (stored === DEFAULT_API_BASE) return DEFAULT_API_BASE;

  // Ignore old or broken values saved from local/dev or same-origin fallbacks.
  if (!stored) return DEFAULT_API_BASE;
  if (stored.includes('localhost') || stored.includes('127.0.0.1')) return DEFAULT_API_BASE;
  if (stored === SITE_ORIGIN || stored === `${SITE_ORIGIN}/api`) return DEFAULT_API_BASE;
  if (stored.endsWith('.azurestaticapps.net') || stored.endsWith('.azurefd.net')) return DEFAULT_API_BASE;
  if (!/^https:\/\//i.test(stored)) return DEFAULT_API_BASE;

  return stored;
}

let API_BASE = getFixedApiBase();
localStorage.setItem('christhelper.api', API_BASE);
const API_CANDIDATES = [API_BASE];
let token = localStorage.getItem('christhelper.token');
let currentUser = JSON.parse(localStorage.getItem('christhelper.user') || 'null');
// Admin role is only trusted after the server confirms it via /auth/me.
// The cached user in localStorage is never enough to show admin options.
let adminVerified = false;

function $(selector) {
  return document.querySelector(selector);
}

function $all(selector) {
  return Array.from(document.querySelectorAll(selector));
}

function appPath(path = '') {
  const cleanPath = String(path || '').replace(/^\/+/, '');
  return cleanPath ? `${SITE_ORIGIN}/${cleanPath}` : `${SITE_ORIGIN}/`;
}

function apiUrl(path = '') {
  const cleanPath = String(path || '').replace(/^\/+/, '');
  return cleanPath ? `${API_BASE}/${cleanPath}` : API_BASE;
}


function rememberWorkingApiBase(base) {
  API_BASE = String(base || '').replace(/\/+$/, '');
  localStorage.setItem('christhelper.api', API_BASE);
}

function normalizeFetchError(error) {
  const message = String(error?.message || error || 'Request failed');
  return message === 'Failed to fetch'
    ? `Failed to fetch from ${API_BASE}. Check Frontend env, CORS, Front Door route, and DNS.`
    : message;
}

async function fetchJsonWithBase(base, path, options = {}) {
  const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
  if (token) headers.Authorization = `Bearer ${token}`;
  const response = await fetch(`${String(base).replace(/\/+$/, '')}${path}`, { ...options, headers });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(data.error || `Request failed (${response.status})`);
    err.status = response.status;
    throw err;
  }
  return data;
}

function normalizeBrowserPath() {
  const normalizedPath = window.location.pathname.replace(/\/{2,}/g, '/');
  const normalizedSearch = window.location.search || '';
  const normalizedHash = window.location.hash || '';
  const normalizedUrl = `${normalizedPath}${normalizedSearch}${normalizedHash}`;
  const currentUrl = `${window.location.pathname}${normalizedSearch}${normalizedHash}`;

  if (normalizedUrl !== currentUrl) {
    window.history.replaceState({}, '', normalizedUrl);
  }
}

function formatMoney(value) {
  return new Intl.NumberFormat('en-NZ', { style: 'currency', currency: 'NZD' }).format(Number(value || 0));
}

function formatUsd(value) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(Number(value || 0));
}

function formatCurrencyByCode(value, currency) {
  const normalizedCurrency = String(currency || 'NZD').toUpperCase();
  return new Intl.NumberFormat('en-NZ', { style: 'currency', currency: normalizedCurrency }).format(Number(value || 0));
}

function formatIsoDateTime(value) {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return safeHtml(String(value));
  return date.toLocaleString();
}

function safeHtml(text) {
  return String(text || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function setStoredAuth(nextToken, user) {
  token = nextToken || '';
  currentUser = user || null;
  if (!currentUser || currentUser.role !== 'admin') adminVerified = false;
  if (token) localStorage.setItem('christhelper.token', token);
  else localStorage.removeItem('christhelper.token');
  if (user) localStorage.setItem('christhelper.user', JSON.stringify(user));
  else localStorage.removeItem('christhelper.user');
}

async function api(path, options = {}) {
  const normalizedPath = String(path || '').startsWith('/') ? String(path) : `/${String(path || '')}`;

  let lastError = null;
  for (const base of API_CANDIDATES) {
    try {
      const data = await fetchJsonWithBase(base, normalizedPath, options);
      rememberWorkingApiBase(base);
      return data;
    } catch (error) {
      if (error && error.status) throw error;
      lastError = error;
      console.warn('API attempt failed', { base, path: normalizedPath, message: error?.message || String(error) });
    }
  }

  throw new Error(normalizeFetchError(lastError));
}

function isVerifiedAdmin() {
  return Boolean(adminVerified && token && currentUser && currentUser.role === 'admin');
}

async function refreshCurrentUser() {
  adminVerified = false;
  if (!token) {
    if (currentUser) setStoredAuth('', null);
    setAuthUi();
    return null;
  }
  try {
    const data = await api('/auth/me');
    setStoredAuth(token, data.user);
    adminVerified = data?.user?.role === 'admin';
    setAuthUi();
    return data.user;
  } catch (error) {
    console.warn('Unable to refresh user', error.message);
    if (error && (error.status === 401 || error.status === 403)) {
      // Token expired or invalid: clear the stale session.
      setStoredAuth('', null);
    }
    setAuthUi();
    return currentUser;
  }
}

function syncAdminLinks() {
  const showAdmin = isVerifiedAdmin();

  // Remove any admin links first, then add them back only for verified admins.
  document.querySelectorAll('[data-admin]').forEach(el => el.remove());
  if (!showAdmin) return;

  document.querySelectorAll('#navMenu').forEach(nav => {
    const link = document.createElement('a');
    link.href = 'admin.html';
    link.textContent = 'Admin Page';
    link.setAttribute('data-admin', '');
    if (isAdminPagePath()) link.setAttribute('aria-current', 'page');
    const profileLink = nav.querySelector('[data-auth][href="profile.html"]');
    if (profileLink) profileLink.insertAdjacentElement('afterend', link);
    else nav.appendChild(link);
  });

  document.querySelectorAll('.site-footer nav[aria-label="Get involved"]').forEach(col => {
    const link = document.createElement('a');
    link.href = 'admin.html';
    link.textContent = 'Admin Dashboard';
    link.setAttribute('data-admin', '');
    col.appendChild(link);
  });
}

function isAdminPagePath() {
  return /\/admin(\.html)?\/?$/.test(window.location.pathname);
}

function guardAdminPage() {
  if (!isAdminPagePath()) return true;
  if (isVerifiedAdmin()) {
    document.documentElement.style.visibility = '';
    return true;
  }
  window.location.replace(appPath(currentUser ? 'index.html' : 'login.html'));
  return false;
}

function setAuthUi() {
  document.querySelectorAll('[data-auth]').forEach(el => {
    el.classList.toggle('hide', !currentUser);
  });

  document.querySelectorAll('[data-guest]').forEach(el => {
    el.classList.toggle('hide', !!currentUser);
  });

  syncAdminLinks();

  const nameEl = $('#navUserName');
  if (nameEl) nameEl.textContent = currentUser ? currentUser.name : '';
  syncNavAvatar();

  const stripeStateEls = document.querySelectorAll('[data-stripe-state]');
  stripeStateEls.forEach((el) => {
    if (!currentUser?.stripe_account_id) {
      el.textContent = 'Stripe not connected';
    } else if (currentUser?.stripe_charges_enabled) {
      el.textContent = 'Stripe ready';
    } else {
      el.textContent = 'Stripe setup pending';
    }
  });
}

// A small, quiet avatar next to "Hi, name" in the header (only when one was chosen).
function syncNavAvatar() {
  document.querySelectorAll('.nav-user-greeting').forEach((greeting) => {
    greeting.querySelector('.nav-user-avatar')?.remove();
    const key = currentUser?.avatar;
    if (!currentUser || !getAvatarDef(key)) return;
    const link = document.createElement('a');
    link.href = appPath('profile.html');
    link.className = 'nav-user-avatar';
    link.setAttribute('aria-label', 'Your profile');
    link.innerHTML = avatarBadge({ avatar: key, size: 'xs', fallback: 'none' });
    greeting.prepend(link);
  });
}

function logout() {
  setStoredAuth('', null);
  window.location.href = appPath('index.html');
}

function getReplyCount(project) {
  if (typeof project.reply_count === 'number') return project.reply_count;
  if (typeof project.replyCount === 'number') return project.replyCount;
  if (typeof project.repliesCount === 'number') return project.repliesCount;
  if (typeof project.replies === 'number') return project.replies;
  if (Array.isArray(project.replies)) return project.replies.length;
  return 0;
}

function getPrayerCount(project) {
  if (typeof project.prayer_count === 'number') return project.prayer_count;
  if (typeof project.prayerCount === 'number') return project.prayerCount;
  if (typeof project.prayersCount === 'number') return project.prayersCount;
  if (typeof project.prayers === 'number') return project.prayers;
  if (Array.isArray(project.prayers)) return project.prayers.length;
  return 0;
}


function getResponseCount(project) {
  return getReplyCount(project) + getPrayerCount(project);
}

function responseCountBadge(project) {
  return `<span class="badge">${formatResponseCountLabel(getResponseCount(project))}</span>`;
}

function getProjectShareUrl(projectId) {
  const id = encodeURIComponent(String(projectId || '').trim());
  return new URL(`/project.html?id=${id}`, window.location.origin).href;
}

function getShareIcon() {
  return `
    <svg aria-hidden="true" viewBox="0 0 24 24" focusable="false">
      <path d="M18 16.08c-.76 0-1.44.3-1.96.77L8.91 12.7c.05-.23.09-.46.09-.7s-.04-.47-.09-.7l7.05-4.11A2.99 2.99 0 1 0 15 5c0 .24.04.47.09.7L8.04 9.81A3 3 0 1 0 8.04 14.2l7.12 4.18c-.05.2-.08.41-.08.62a2.92 2.92 0 1 0 2.92-2.92Z" fill="currentColor"/>
    </svg>
  `;
}

function shareButton(project, extraClass = '') {
  const id = project?.id || '';
  const title = project?.title || 'ChristHelper request';
  return `
    <button
      type="button"
      class="share-project-btn ${extraClass}"
      data-project-id="${safeHtml(id)}"
      data-project-title="${safeHtml(title)}"
      data-project-url="${safeHtml(getProjectShareUrl(id))}"
      aria-label="Share this request"
      title="Share this request"
    >
      ${getShareIcon()}
      <span class="share-project-label">Share</span>
    </button>
  `;
}

async function copyTextFallback(text) {
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand('copy');
  textarea.remove();
}

function showShareFeedback(button, message) {
  const label = button?.querySelector('.share-project-label');
  if (!label) {
    window.alert(message);
    return;
  }
  const original = label.textContent;
  label.textContent = message;
  button.classList.add('is-copied');
  window.setTimeout(() => {
    label.textContent = original || 'Share';
    button.classList.remove('is-copied');
  }, 1800);
}

async function handleProjectShare(button) {
  const url = button.dataset.projectUrl || getProjectShareUrl(button.dataset.projectId);
  const title = button.dataset.projectTitle || 'ChristHelper request';
  const text = `Please see this ChristHelper request: ${title}`;

  try {
    if (navigator.share) {
      await navigator.share({ title, text, url });
      showShareFeedback(button, 'Shared');
    } else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(url);
      showShareFeedback(button, 'Copied');
    } else {
      await copyTextFallback(url);
      showShareFeedback(button, 'Copied');
    }

    trackEvent('project_shared', {
      project_id: button.dataset.projectId || '',
      page_path: window.location.pathname
    });
  } catch (error) {
    if (error?.name === 'AbortError') return;
    try {
      await copyTextFallback(url);
      showShareFeedback(button, 'Copied');
    } catch (_) {
      window.prompt('Copy this request link:', url);
    }
  }
}

function initProjectShareButtons() {
  document.addEventListener('click', (event) => {
    const button = event.target.closest('.share-project-btn');
    if (!button) return;
    event.preventDefault();
    event.stopPropagation();
    handleProjectShare(button);
  });
}

function getProjectDescriptionText(project) {
  return project?.description || project?.summary || '';
}

function projectReadMoreLink(project) {
  return `<a class="project-read-more" href="project.html?id=${project.id}" hidden>Read More</a>`;
}

/* ===== Prayer helpers (shared by request cards and the Request Details page) ===== */
const PRAYED_REQUESTS_KEY = 'christhelper.prayedRequests';

function getPrayIcon() {
  return '<span class="pray-icon" aria-hidden="true">🙏</span>';
}

// Browser-side memory of prayers, scoped to the logged-in account so two people
// sharing a browser never see each other's "prayed" state. Anonymous visitors
// keep the original device-only key.
function getPrayedRequestsStorageKey() {
  return currentUser?.id ? `${PRAYED_REQUESTS_KEY}.user.${currentUser.id}` : PRAYED_REQUESTS_KEY;
}

function getPrayedRequestIds() {
  try {
    const ids = JSON.parse(localStorage.getItem(getPrayedRequestsStorageKey()) || '[]');
    return Array.isArray(ids) ? ids.map(String) : [];
  } catch (_) {
    return [];
  }
}

// serverHasPrayed comes from the API (project.has_prayed / viewer.has_prayed).
// When logged in, the server is the source of truth, so the state follows the
// account across devices (pray on mobile -> shows as prayed on desktop).
function hasPrayedForRequest(projectId, serverHasPrayed) {
  if (serverHasPrayed === true) return true;
  if (currentUser && typeof serverHasPrayed === 'boolean') return serverHasPrayed;
  return getPrayedRequestIds().includes(String(projectId));
}

function rememberPrayedRequest(projectId) {
  try {
    const ids = getPrayedRequestIds().filter(id => id !== String(projectId));
    ids.push(String(projectId));
    localStorage.setItem(getPrayedRequestsStorageKey(), JSON.stringify(ids.slice(-500)));
  } catch (_) {
    /* storage unavailable: the prayer is still recorded on the server */
  }
}

function getDefaultResponderName() {
  return currentUser?.name ? String(currentUser.name) : '';
}

// email / country / continent are only sent for a visitor who just created an
// account in the prayer popup (logged-in people get the country from their profile).
async function submitPrayer(projectId, { name = '', message = '', anonymous = false, email = '', country = '', continent = '' } = {}) {
  const trimmedMessage = String(message || '').trim();
  const result = await api(`/projects/${projectId}/respond`, {
    method: 'POST',
    body: JSON.stringify({
      kind: 'prayer',
      name: anonymous ? 'Anonymous' : (String(name || '').trim() || 'Anonymous'),
      is_anonymous: Boolean(anonymous),
      message: trimmedMessage,
      ...(email ? { email: String(email).trim() } : {}),
      ...(country ? { country: String(country).trim(), continent: String(continent || '').trim() } : {})
    })
  });

  rememberPrayedRequest(projectId);
  trackEvent('project_response_submitted', {
    project_id: projectId,
    kind: 'prayer',
    reply_type: '',
    with_message: Boolean(trimmedMessage),
    page_path: window.location.pathname
  });
  trackEvent('prayer_submitted', {
    project_id: projectId,
    reply_type: '',
    with_message: Boolean(trimmedMessage),
    page_path: window.location.pathname
  });

  return result;
}

/* ===== "Where is this prayer coming from?" popup for logged-out visitors =====
   Shown BEFORE a logged-out visitor's prayer is sent. Two choices:
   1. Create a free account (name, email, password, country -> continent auto)
      and send the prayer with their name and country, or sign in inline.
   2. Send the prayer without an account (works exactly as before).
   resolvePrayerIdentity() resolves with how to send the prayer, or null when
   the visitor closes the popup (nothing is sent). */
const PRAYER_GATE_SKIPPED_KEY = 'christhelper.prayerGateSkippedAt';
// After someone chooses "pray without an account", don't ask again for this long.
const PRAYER_GATE_SNOOZE_HOURS = 24;
let prayerGateOpen = false;

function shouldShowPrayerGate() {
  if (currentUser || token || prayerGateOpen) return false;
  try {
    const skippedAt = Number(localStorage.getItem(PRAYER_GATE_SKIPPED_KEY) || 0);
    if (skippedAt && Date.now() - skippedAt < PRAYER_GATE_SNOOZE_HOURS * 3600000) return false;
  } catch (error) { /* storage unavailable: still ask */ }
  return true;
}

function resolvePrayerIdentity(prayerForm, projectId) {
  if (!shouldShowPrayerGate()) return Promise.resolve({ mode: currentUser || token ? 'member' : 'guest' });
  return openPrayerGate(prayerForm, projectId);
}

function openPrayerGate(prayerForm, projectId) {
  return new Promise((resolve) => {
    prayerGateOpen = true;
    let settled = false;
    const settle = (value) => {
      if (settled) return;
      settled = true;
      resolve(value);
    };

    const id = encodeURIComponent(String(projectId || ''));
    const uid = `pgate-${Date.now().toString(36)}`;
    const verifyHref = (email) => appPath(`verify-email.html?email=${encodeURIComponent(email || '')}&next=project&id=${id}`);
    const typedName = String(prayerForm?.querySelector('[name="name"]')?.value || '').trim();
    const prayAnonymously = Boolean(prayerForm?.querySelector('[name="prayer_anonymous"]')?.checked);
    const prefillName = /^anonymous$/i.test(typedName) ? '' : typedName;
    const previousFocus = document.activeElement;

    const backdrop = document.createElement('div');
    backdrop.className = 'modal-backdrop prayer-gate-backdrop';
    backdrop.innerHTML = `
      <div class="modal-card prayer-gate" role="dialog" aria-modal="true" aria-labelledby="${uid}-title">
        <button type="button" class="signup-nudge__close" data-gate-close aria-label="Close">&times;</button>
        <div class="signup-nudge__head">
          <span class="signup-nudge__icon" aria-hidden="true">🌍</span>
          <div>
            <strong class="signup-nudge__title" id="${uid}-title" data-gate-title>People love to know where their prayers come from</strong>
            <p class="signup-nudge__text" data-gate-text>Create a free account and your prayer will show your name and country, so the person you are praying for can see the support coming from around the world.</p>
          </div>
        </div>

        <form class="signup-nudge__form" data-gate-step="signup" novalidate>
          ${prayAnonymously ? '<p class="prayer-gate__note">You ticked <strong>Anonymous</strong>, so this prayer will still be shown without your name or country.</p>' : ''}
          <div class="signup-nudge__field">
            <label for="${uid}-name">Full name</label>
            <input id="${uid}-name" name="name" type="text" autocomplete="name" placeholder="e.g. Maria Silva" value="${safeHtml(prefillName)}" required>
          </div>
          <div class="signup-nudge__field">
            <label for="${uid}-email">Email</label>
            <input id="${uid}-email" name="email" type="email" autocomplete="email" inputmode="email" placeholder="you@example.com" required>
          </div>
          <div class="prayer-gate__row">
            <div class="signup-nudge__field">
              <label for="${uid}-country">Country</label>
              <select id="${uid}-country" name="country" autocomplete="country-name" required></select>
            </div>
            <div class="signup-nudge__field">
              <label for="${uid}-continent">Continent</label>
              <input id="${uid}-continent" name="continent" type="text" readonly tabindex="-1" placeholder="Filled in automatically">
            </div>
          </div>
          <div class="signup-nudge__field">
            <label for="${uid}-password">Password</label>
            <div class="signup-nudge__pw">
              <input id="${uid}-password" name="password" type="password" autocomplete="new-password" placeholder="At least 6 characters" minlength="6" required>
              <button type="button" class="signup-nudge__toggle" data-gate-pw-toggle aria-label="Show password" aria-pressed="false">Show</button>
            </div>
          </div>
          <label class="signup-nudge__check">
            <input name="terms_accepted" type="checkbox" required>
            <span>I agree to the <a href="${appPath('terms.html')}" target="_blank" rel="noopener">Terms &amp; Conditions</a>.</span>
          </label>
          <p class="signup-nudge__error" role="alert" hidden></p>
          <button type="submit" class="btn signup-nudge__cta">🙏 Create account &amp; send my prayer</button>
          <div class="prayer-gate__or"><span>or</span></div>
          <button type="button" class="btn-outline prayer-gate__guest" data-gate-guest>Send my prayer without an account</button>
          <p class="signup-nudge__minor">Already have an account? <button type="button" class="btn-link" data-gate-show-login>Sign in</button></p>
        </form>

        <form class="signup-nudge__form" data-gate-step="login" hidden novalidate>
          <div class="signup-nudge__field">
            <label for="${uid}-login-email">Email</label>
            <input id="${uid}-login-email" name="email" type="email" autocomplete="email" inputmode="email" placeholder="you@example.com" required>
          </div>
          <div class="signup-nudge__field">
            <label for="${uid}-login-password">Password</label>
            <input id="${uid}-login-password" name="password" type="password" autocomplete="current-password" required>
          </div>
          <p class="signup-nudge__error" role="alert" hidden></p>
          <button type="submit" class="btn signup-nudge__cta">🙏 Sign in &amp; send my prayer</button>
          <p class="signup-nudge__minor">
            <a href="${appPath('forgot-password.html')}">Forgot password?</a>
            · <button type="button" class="btn-link" data-gate-show-signup>Create an account instead</button>
            · <button type="button" class="btn-link" data-gate-guest>Pray without an account</button>
          </p>
        </form>

        <div class="prayer-gate__sending" data-gate-step="sending" hidden>
          <span class="auth-spinner" aria-hidden="true"></span> Sending your prayer...
        </div>

        <form class="signup-nudge__form" data-gate-step="verify" hidden novalidate>
          <div class="signup-nudge__field">
            <label for="${uid}-code">6-digit code</label>
            <input id="${uid}-code" name="code" type="text" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]*" maxlength="7" placeholder="000000" class="signup-nudge__code" required>
          </div>
          <p class="signup-nudge__error" role="alert" hidden></p>
          <button type="submit" class="btn signup-nudge__cta">Verify and finish</button>
          <p class="signup-nudge__minor">
            <button type="button" class="btn-link" data-gate-resend>Resend code</button>
            · <button type="button" class="btn-link" data-gate-close>I'll do it later</button>
          </p>
        </form>

        <div class="signup-nudge__done" data-gate-step="done" hidden></div>
      </div>
    `;
    document.body.appendChild(backdrop);
    document.body.classList.add('modal-open');
    trackEvent('signup_nudge_shown', { project_id: projectId, page_path: window.location.pathname, placement: 'before_prayer' });

    const $g = (sel) => backdrop.querySelector(sel);
    const card = $g('.prayer-gate');
    const steps = Array.from(backdrop.querySelectorAll('[data-gate-step]'));
    const signupForm = $g('[data-gate-step="signup"]');
    const loginForm = $g('[data-gate-step="login"]');
    const verifyForm = $g('[data-gate-step="verify"]');
    const doneBox = $g('[data-gate-step="done"]');
    const title = $g('[data-gate-title]');
    const text = $g('[data-gate-text]');
    let signupEmail = '';
    let currentStep = 'signup';

    setupCountryContinentFields(signupForm.querySelector('[name="country"]'), signupForm.querySelector('[name="continent"]'));

    const showStep = (step) => {
      currentStep = step;
      steps.forEach((el) => { el.hidden = el.dataset.gateStep !== step; });
      // Closing is safe at any step except while the prayer is being sent.
      backdrop.querySelectorAll('.prayer-gate > [data-gate-close]').forEach((btn) => { btn.hidden = step === 'sending'; });
    };
    const setError = (form, message) => {
      const box = form.querySelector('.signup-nudge__error');
      box.innerHTML = message || '';
      box.hidden = !message;
    };
    const setBusy = (form, busy, label) => {
      const button = form.querySelector('button[type="submit"]');
      button.dataset.label = button.dataset.label || button.innerHTML;
      button.disabled = busy;
      button.innerHTML = busy ? `<span class="auth-spinner" aria-hidden="true"></span>${safeHtml(label)}` : button.dataset.label;
    };

    const close = () => {
      if (currentStep === 'sending') return;
      if (!settled) {
        trackEvent('signup_nudge_dismissed', { project_id: projectId, page_path: window.location.pathname, placement: 'before_prayer' });
        settle(null);
      }
      document.removeEventListener('keydown', onKeydown);
      document.body.classList.remove('modal-open');
      backdrop.remove();
      prayerGateOpen = false;
      if (previousFocus && typeof previousFocus.focus === 'function') previousFocus.focus();
    };
    const onKeydown = (event) => {
      if (event.key === 'Escape') close();
    };
    document.addEventListener('keydown', onKeydown);
    backdrop.addEventListener('click', (event) => { if (event.target === backdrop) close(); });
    backdrop.querySelectorAll('[data-gate-close]').forEach((btn) => btn.addEventListener('click', close));

    // Option 2: pray without an account (same as before).
    backdrop.querySelectorAll('[data-gate-guest]').forEach((btn) => btn.addEventListener('click', () => {
      try { localStorage.setItem(PRAYER_GATE_SKIPPED_KEY, String(Date.now())); } catch (error) { /* ignore */ }
      trackEvent('signup_nudge_dismissed', { project_id: projectId, page_path: window.location.pathname, placement: 'before_prayer', choice: 'guest' });
      settle({ mode: 'guest' });
      close();
    }));

    $g('[data-gate-pw-toggle]').addEventListener('click', (event) => {
      const input = signupForm.querySelector('[name="password"]');
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      event.currentTarget.textContent = show ? 'Hide' : 'Show';
      event.currentTarget.setAttribute('aria-pressed', String(show));
      event.currentTarget.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
    });

    $g('[data-gate-show-login]').addEventListener('click', () => {
      const typedEmail = signupForm.querySelector('[name="email"]').value;
      if (typedEmail) loginForm.querySelector('[name="email"]').value = typedEmail;
      title.textContent = 'Welcome back';
      text.textContent = 'Sign in and your prayer will be sent with your name and the country on your profile.';
      showStep('login');
      loginForm.querySelector(typedEmail ? '[name="password"]' : '[name="email"]').focus();
    });
    $g('[data-gate-show-signup]').addEventListener('click', () => {
      title.textContent = 'People love to know where their prayers come from';
      text.textContent = 'Create a free account and your prayer will show your name and country, so the person you are praying for can see the support coming from around the world.';
      showStep('signup');
    });

    // Option 1a: create an account, then the prayer is sent with name + country.
    signupForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!signupForm.reportValidity()) return;
      const fd = new FormData(signupForm);
      const payload = {
        name: String(fd.get('name') || '').trim(),
        email: String(fd.get('email') || '').trim(),
        password: String(fd.get('password') || ''),
        country: String(fd.get('country') || '').trim(),
        continent: String(fd.get('continent') || '').trim(),
        terms_accepted: fd.get('terms_accepted') === 'on'
      };
      setError(signupForm, '');
      setBusy(signupForm, true, 'Creating account...');
      trackEvent('signup_nudge_clicked', { project_id: projectId, page_path: window.location.pathname, placement: 'before_prayer' });
      try {
        const data = await api('/auth/register', { method: 'POST', body: JSON.stringify(payload) });
        trackEvent('sign_up', { method: 'email', page_path: window.location.pathname, source: 'prayer_gate' });
        signupEmail = data.email || payload.email;
        showStep('sending');
        settle({
          mode: 'account',
          extra: { name: payload.name, email: signupEmail, country: payload.country, continent: payload.continent },
          onPrayed: () => {
            const where = !prayAnonymously && payload.country ? ` from ${safeHtml(payload.country)}` : '';
            title.textContent = 'Amen! Your prayer was sent 🙏';
            text.innerHTML = `Your prayer${where} is on its way. One last step to finish your account: enter the 6-digit code we sent to <strong>${safeHtml(signupEmail)}</strong>. Can't find it? Check your spam folder.`;
            showStep('verify');
            verifyForm.querySelector('[name="code"]').focus();
          },
          onPrayFailed: (error) => {
            title.textContent = 'Your account was created';
            text.innerHTML = `We could not send your prayer (${safeHtml(error?.message || 'please try again')}). Enter the 6-digit code we sent to <strong>${safeHtml(signupEmail)}</strong>, then tap Prayed again.`;
            showStep('verify');
          }
        });
      } catch (error) {
        const exists = /already|exists|registered/i.test(error.message || '');
        setError(signupForm, exists
          ? 'An account with this email already exists. <button type="button" class="btn-link" data-gate-error-login>Sign in instead</button>.'
          : safeHtml(error.message || 'Could not create your account.'));
        signupForm.querySelector('[data-gate-error-login]')?.addEventListener('click', () => $g('[data-gate-show-login]').click());
      } finally {
        setBusy(signupForm, false);
      }
    });

    // Option 1b: sign in, then the prayer is sent as that account.
    loginForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (!loginForm.reportValidity()) return;
      const fd = new FormData(loginForm);
      const loginEmail = String(fd.get('email') || '').trim();
      setError(loginForm, '');
      setBusy(loginForm, true, 'Signing in...');
      try {
        const data = await api('/auth/login', { method: 'POST', body: JSON.stringify({ email: loginEmail, password: String(fd.get('password') || '') }) });
        trackEvent('login', { method: 'email', page_path: window.location.pathname, source: 'prayer_gate' });
        setStoredAuth(data.token, data.user);
        setAuthUi();
        showStep('sending');
        settle({
          mode: 'member',
          onPrayed: () => {
            const firstName = String(data.user?.name || '').trim().split(/\s+/)[0];
            const where = !prayAnonymously && data.user?.country ? ` from ${data.user.country}` : '';
            title.textContent = `Thank you${firstName ? `, ${firstName}` : ''}! Your prayer${where} was sent 🙏`;
            text.innerHTML = data.user?.country
              ? 'You are signed in. Your prayers are now saved to your account.'
              : `You are signed in. <a href="${appPath('profile.html')}">Add your country to your profile</a> so people can see where your prayers come from.`;
            doneBox.innerHTML = '<button type="button" class="btn signup-nudge__cta" data-gate-close>Close</button>';
            doneBox.querySelector('[data-gate-close]').addEventListener('click', close);
            showStep('done');
          },
          onPrayFailed: (error) => {
            title.textContent = 'You are signed in';
            text.textContent = `We could not send your prayer (${error?.message || 'please try again'}). Please tap Prayed again.`;
            doneBox.innerHTML = '<button type="button" class="btn signup-nudge__cta" data-gate-close>Close</button>';
            doneBox.querySelector('[data-gate-close]').addEventListener('click', close);
            showStep('done');
          }
        });
      } catch (error) {
        setError(loginForm, /verify your email/i.test(error.message || '')
          ? `Please verify your email first. <a href="${verifyHref(loginEmail)}">Verify now</a> or send your prayer without an account.`
          : safeHtml(error.message || 'Could not sign in.'));
      } finally {
        setBusy(loginForm, false);
      }
    });

    // Finish: verify the email code, which also signs them in.
    verifyForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const code = String(new FormData(verifyForm).get('code') || '').replace(/\D/g, '');
      if (code.length !== 6) {
        setError(verifyForm, 'Please enter the 6-digit code from your email.');
        return;
      }
      setError(verifyForm, '');
      setBusy(verifyForm, true, 'Verifying...');
      try {
        const data = await api('/auth/verify-email', { method: 'POST', body: JSON.stringify({ email: signupEmail, code }) });
        setStoredAuth(data.token, data.user);
        setAuthUi();
        const firstName = String(data.user?.name || '').trim().split(/\s+/)[0];
        title.textContent = `Welcome to ChristHelper${firstName ? `, ${firstName}` : ''}!`;
        text.textContent = 'Your account is ready and you are signed in. Your future prayers will show your name and country.';
        doneBox.innerHTML = `<a class="btn signup-nudge__cta" href="${appPath('profile.html')}">Go to my profile</a>
          <button type="button" class="btn-outline prayer-gate__guest" data-gate-close>Keep browsing requests</button>`;
        doneBox.querySelector('[data-gate-close]').addEventListener('click', close);
        showStep('done');
      } catch (error) {
        setError(verifyForm, safeHtml(error.message || 'That code did not work. Please try again.'));
      } finally {
        setBusy(verifyForm, false);
      }
    });

    $g('[data-gate-resend]').addEventListener('click', async (event) => {
      const button = event.currentTarget;
      button.disabled = true;
      try {
        const data = await api('/auth/resend-verification', { method: 'POST', body: JSON.stringify({ email: signupEmail }) });
        setError(verifyForm, '');
        text.innerHTML = `${safeHtml(data.message || 'A new code is on its way')} to <strong>${safeHtml(signupEmail)}</strong>.`;
        let seconds = 30;
        const tick = () => {
          if (seconds <= 0) { button.disabled = false; button.textContent = 'Resend code'; return; }
          button.textContent = `Resend in ${seconds}s`;
          seconds -= 1;
          window.setTimeout(tick, 1000);
        };
        tick();
      } catch (error) {
        button.disabled = false;
        setError(verifyForm, safeHtml(error.message || 'Could not resend the code.'));
      }
    });

    showStep('signup');
    window.setTimeout(() => {
      const first = signupForm.querySelector(prefillName ? '[name="email"]' : '[name="name"]');
      first?.focus();
    }, 30);
    card.scrollTop = 0;
  });
}

function formatResponseCountLabel(count) {
  return `🙏 ${count} ${count === 1 ? 'prayer/reply' : 'prayers/replies'}`;
}

function projectCardPrayForm(project) {
  const id = safeHtml(project.id);
  return `
    <div class="project-card-pray" data-card-pray-panel hidden>
      <form class="pray-form" data-card-pray-form data-project-id="${id}" autocomplete="off">
        <div class="pray-form-head">
          <strong>${getPrayIcon()} Pray for this request</strong>
          <button type="button" class="btn-link response-close-btn" data-card-pray-close>Close</button>
        </div>
        <p class="pray-form-hint">Take a moment to pray. Leaving a message is optional.</p>
        <div class="pray-form-actions">
          <button type="submit" class="btn btn-pray-submit">${getPrayIcon()} Prayed</button>
          <span class="pray-form-status" data-card-pray-status role="status"></span>
        </div>
        <label class="pray-field">
          <span>Words of encouragement <em>optional</em></span>
          <textarea name="message" rows="3" placeholder="e.g. Praying for strength and peace for you this week."></textarea>
        </label>
        <div class="prayer-name-row"><label class="pray-field">
          <span>Your name <em>optional</em></span><input name="name" placeholder="Anonymous" value="${safeHtml(getDefaultResponderName())}" autocomplete="off">
        </label>
        <label class="prayer-anonymous"><input type="checkbox" name="prayer_anonymous"> Anonymous</label></div>
      </form>
    </div>
  `;
}

function projectCardResponseForm(project) {
  const id = safeHtml(project.id);
  return `
    <div class="project-card-response" data-card-response-panel hidden>
      <div class="project-card-response-head">
        <strong>Respond</strong>
        <button type="button" class="btn-link response-close-btn" data-card-response-close>Close</button>
      </div>
      <form class="simple-form project-card-response-form" data-card-response-form data-project-id="${id}" autocomplete="off">
        <input type="hidden" name="kind" value="reply">
        <select name="type" data-card-reply-type required>
          <option value="">How would you like to help?</option>
          <option value="guidance">Guidance</option>
          <option value="volunteer">Volunteer</option>
          <option value="resources">Resources</option>
          <option value="services">Services</option>
          <option value="mentorship">Mentorship</option>
          <option value="general">General encouragement</option>
        </select>
        <input name="name" placeholder="Your name or Anonymous" autocomplete="off">
        <input name="email" type="email" placeholder="Email (optional)" autocomplete="off" data-card-email>
        <textarea name="message" rows="4" required placeholder="Write your message, offer, guidance, or encouragement"></textarea>
        <div class="project-card-response-actions">
          <button type="submit" class="btn" data-submit-label>Send response</button>
          <span class="muted" data-card-response-status></span>
        </div>
      </form>
    </div>
  `;
}

function projectCard(project) {
  const pct = project.funding_goal > 0
    ? Math.min(100, Math.round((project.amount_raised / project.funding_goal) * 100))
    : 0;

  const reviewedIcon = (project.admin_reviewed || !project.needs_financial_support)
    ? '<span class="review-status-icon" title="Visible" aria-label="Visible">✓</span>'
    : '';

  const goalText = project.funding_goal_currency === 'USD'
    ? formatUsd(project.funding_goal)
    : formatMoney(project.funding_goal);

  const prayed = hasPrayedForRequest(project.id, project.has_prayed);
  const location = [project.country, project.continent].filter(Boolean).map(safeHtml).join(' · ');

  return `
    <article class="card project-card">
      ${shareButton(project, 'share-project-btn-card')}
      <div class="project-meta">
        ${project.category ? `<span class="badge badge-category">${safeHtml(project.category)}</span>` : ''}
        ${location ? `<span class="badge badge-location"><span aria-hidden="true">📍</span> ${location}</span>` : ''}
      </div>
      <div class="project-title-row">
        <h3>${safeHtml(project.title)}</h3>
        ${reviewedIcon}
      </div>
      <p class="project-summary project-summary-clamp">${safeHtml(getProjectDescriptionText(project))}</p>
      ${projectReadMoreLink(project)}
      <p class="project-card-org"><strong>Organization:</strong> ${safeHtml(project.is_anonymous ? 'Anonymous request' : (project.organization_name || 'Not specified'))}</p>
      ${FINANCIAL_SUPPORT_ENABLED && project.needs_financial_support && project.funding_approved ? `
        <div class="progress-wrap">
          <div style="display:flex;justify-content:space-between;gap:12px;">
            <strong>${formatMoney(project.amount_raised)}</strong>
            <span class="muted">Goal ${goalText}</span>
          </div>
          <div class="progress-bar"><div class="progress-fill" style="width:${pct}%"></div></div>
        </div>
      ` : ''}
      <div class="project-card-footer">
        <div class="project-action-stats">
          ${responseCountBadge(project)}
        </div>
        <div class="project-actions">
          <a class="btn" href="project.html?id=${project.id}">View details</a>
          <button class="btn-pray ${prayed ? 'is-prayed' : ''}" type="button" data-card-pray-toggle aria-expanded="false"${prayed ? ' title="You prayed for this request. Tap to pray again."' : ''}>
            ${getPrayIcon()}<span data-pray-label>Pray</span>
          </button>
          <button class="btn-outline" type="button" data-card-respond-toggle aria-expanded="false">Respond</button>
        </div>
      </div>
      ${projectCardPrayForm(project)}
      ${projectCardResponseForm(project)}
    </article>
  `;
}


function updateProjectReadMoreLinks(scope = document) {
  scope.querySelectorAll('.project-card').forEach((card) => {
    const summary = card.querySelector('.project-summary-clamp');
    const readMore = card.querySelector('.project-read-more');
    if (!summary || !readMore) return;

    window.requestAnimationFrame(() => {
      const isClamped = summary.scrollHeight > summary.clientHeight + 2;
      readMore.hidden = !isClamped;
    });
  });
}

function syncCardResponseForm(form) {
  // The Respond form is reply-only now that prayers have their own Pray button.
  const replyType = form?.querySelector('[data-card-reply-type]');
  if (replyType) {
    replyType.classList.remove('hide');
    replyType.required = true;
  }
}

function incrementCardResponseCount(card) {
  const stat = card?.querySelector('.project-action-stats .badge');
  if (!stat) return;
  const match = stat.textContent.match(/(\d+)/);
  const next = match ? Number(match[1]) + 1 : 1;
  stat.textContent = formatResponseCountLabel(next);
}

function setCardPanelOpen(card, which, open) {
  if (!card) return;
  const prayPanel = card.querySelector('[data-card-pray-panel]');
  const respondPanel = card.querySelector('[data-card-response-panel]');
  const prayToggle = card.querySelector('[data-card-pray-toggle]');
  const respondToggle = card.querySelector('[data-card-respond-toggle]');

  // Only one panel open at a time keeps the card compact.
  if (prayPanel) prayPanel.hidden = !(open && which === 'pray');
  if (respondPanel) respondPanel.hidden = !(open && which === 'respond');

  prayToggle?.setAttribute('aria-expanded', String(open && which === 'pray'));
  prayToggle?.classList.toggle('is-open', open && which === 'pray');
  respondToggle?.setAttribute('aria-expanded', String(open && which === 'respond'));
  respondToggle?.classList.toggle('is-open', open && which === 'respond');

  if (open) {
    const panel = which === 'pray' ? prayPanel : respondPanel;
    const field = panel?.querySelector('textarea[name="message"]');
    window.setTimeout(() => field?.focus(), 50);
  }
}

function initProjectCardResponses(scope = document) {
  const root = scope.querySelector ? scope : document;

  root.querySelectorAll('[data-card-response-form]').forEach(syncCardResponseForm);

  root.querySelectorAll('[data-card-pray-toggle]').forEach((button) => {
    button.addEventListener('click', () => {
      const card = button.closest('.project-card');
      const panel = card?.querySelector('[data-card-pray-panel]');
      setCardPanelOpen(card, 'pray', Boolean(panel?.hidden));
    });
  });

  root.querySelectorAll('[data-card-pray-close]').forEach((button) => {
    button.addEventListener('click', () => setCardPanelOpen(button.closest('.project-card'), 'pray', false));
  });

  root.querySelectorAll('[data-card-respond-toggle]').forEach((button) => {
    button.addEventListener('click', () => {
      const card = button.closest('.project-card');
      const panel = card?.querySelector('[data-card-response-panel]');
      setCardPanelOpen(card, 'respond', Boolean(panel?.hidden));
    });
  });

  root.querySelectorAll('[data-card-response-close]').forEach((button) => {
    button.addEventListener('click', () => setCardPanelOpen(button.closest('.project-card'), 'respond', false));
  });

  root.querySelectorAll('[data-card-pray-form]').forEach((form) => {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (form.dataset.submitting === '1') return;

      const projectId = form.dataset.projectId;
      const card = form.closest('.project-card');
      const fd = new FormData(form);
      const submitButton = form.querySelector('button[type="submit"]');
      const status = form.querySelector('[data-card-pray-status]');

      form.dataset.submitting = '1';
      if (submitButton) submitButton.disabled = true;

      // Logged-out visitors are first offered an account so their name and country show.
      const identity = await resolvePrayerIdentity(form, projectId);
      if (!identity) {
        form.dataset.submitting = '0';
        if (submitButton) submitButton.disabled = false;
        if (status) status.textContent = 'Your prayer has not been sent yet. Tap Prayed when you are ready.';
        return;
      }
      if (status) status.textContent = 'Sending...';

      try {
        const result = await submitPrayer(projectId, { name: fd.get('name'), message: fd.get('message'), anonymous: fd.get('prayer_anonymous') === 'on', ...(identity.extra || {}) });
        identity.onPrayed?.(result);
        const messageField = form.querySelector('textarea[name="message"]');
        if (messageField) messageField.value = '';
        incrementCardResponseCount(card);

        const toggle = card?.querySelector('[data-card-pray-toggle]');
        toggle?.classList.add('is-prayed');
        toggle?.setAttribute('title', 'You prayed for this request. Tap to pray again.');

        if (status) status.textContent = 'Amen. Thank you for praying.';
        window.setTimeout(() => {
          setCardPanelOpen(card, 'pray', false);
          if (status) status.textContent = '';
        }, 1800);
      } catch (error) {
        identity.onPrayFailed?.(error);
        if (status) status.textContent = error.message || 'Could not record your prayer.';
      } finally {
        form.dataset.submitting = '0';
        if (submitButton) submitButton.disabled = false;
      }
    });
  });

  root.querySelectorAll('[data-card-response-form]').forEach((form) => {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (form.dataset.submitting === '1') return;

      const projectId = form.dataset.projectId;
      const fd = new FormData(form);
      const kind = 'reply';
      const submitButton = form.querySelector('button[type="submit"]');
      const status = form.querySelector('[data-card-response-status]');
      const originalText = submitButton?.textContent || 'Send response';

      form.dataset.submitting = '1';
      if (submitButton) {
        submitButton.disabled = true;
        submitButton.textContent = 'Sending...';
      }
      if (status) status.textContent = 'Sending your response...';

      try {
        const result = await api(`/projects/${projectId}/respond`, {
          method: 'POST',
          body: JSON.stringify({
            kind,
            type: kind === 'reply' ? (fd.get('type') || 'general') : '',
            name: fd.get('name') || 'Anonymous',
            email: fd.get('email'),
            message: fd.get('message')
          })
        });

        trackEvent('project_response_submitted', {
          project_id: projectId,
          kind,
          reply_type: kind === 'reply' ? String(fd.get('type') || 'general') : '',
          page_path: window.location.pathname
        });
        trackEvent(kind === 'prayer' ? 'prayer_submitted' : 'reply_submitted', {
          project_id: projectId,
          reply_type: kind === 'reply' ? String(fd.get('type') || 'general') : '',
          page_path: window.location.pathname
        });

        form.reset();
        syncCardResponseForm(form);
        if (status) status.textContent = result?.message || 'Your response has been sent.';
        incrementCardResponseCount(form.closest('.project-card'));
      } catch (error) {
        if (status) status.textContent = error.message || 'Could not send response.';
        else alert(error.message);
      } finally {
        form.dataset.submitting = '0';
        if (submitButton) {
          submitButton.disabled = false;
          submitButton.textContent = originalText;
        }
      }
    });
  });
}

async function loadProjects() {
  const grid = $('#projectsGrid');
  if (!grid) return;

  const params = new URLSearchParams();
  const fields = ['q', 'country', 'continent', 'category', 'helpType'];

  fields.forEach(id => {
    const el = document.getElementById(id);
    if (el?.value) params.set(id, el.value);
  });

  if ($('#financialOnly')?.checked) params.set('financialOnly', '1');
  if ($('#reviewedOnly')?.checked) params.set('reviewedOnly', '1');
  if ($('#verifiedOnly')?.checked) params.set('verifiedOnly', '1');

  grid.innerHTML = '<p>Loading requests...</p>';

  try {
    const { items } = await api(`/projects?${params.toString()}`);
    if ($('#projectCount')) $('#projectCount').textContent = `${items.length} active requests`;
    grid.innerHTML = items.length
      ? items.map(projectCard).join('')
      : '<div class="card panel"><p>No requests found with these filters.</p></div>';

    updateProjectReadMoreLinks(grid);
    initProjectCardResponses(grid);

    trackOnce(`project_list_view:${window.location.pathname}:${params.toString()}`, 'project_list_view', {
      page_path: window.location.pathname,
      request_count: items.length,
      filter_count: Array.from(params.keys()).length
    });

    grid.querySelectorAll('a[href*="project.html?id="]').forEach((link) => {
      link.addEventListener('click', () => {
        const href = link.getAttribute('href') || '';
        const projectId = href.split('id=')[1]?.split('#')[0] || '';
        trackEvent('project_card_clicked', {
          project_id: projectId,
          action: href.includes('#respond') ? 'respond' : 'view',
          page_path: window.location.pathname
        });
      });
    });
  } catch (error) {
    const candidates = API_CANDIDATES.map(safeHtml).join('<br>');
    grid.innerHTML = `<div class="card panel"><p>${safeHtml(error.message)}</p><p class="muted" style="margin-top:10px;">API candidates tried:</p><div class="muted">${candidates}</div></div>`;
  }
}

async function loadAllProjectsForSubmitPage() {
  const wrap = $('#allProjectsList');
  if (!wrap) return;

  wrap.innerHTML = '<p class="muted">Loading requests...</p>';

  try {
    const { items } = await api('/projects');
    wrap.innerHTML = items.length
      ? items.map(project => `
          <div class="item">
            <strong>${safeHtml(project.title)}</strong>
            <div class="muted" style="margin-top:6px;">
              ${safeHtml(project.country || '')}${project.continent ? ` · ${safeHtml(project.continent)}` : ''}${project.category ? ` · ${safeHtml(project.category)}` : ''}
            </div>
            <div style="margin-top:10px;display:flex;gap:8px;flex-wrap:wrap;">
              ${responseCountBadge(project)}
              <a class="btn-outline" href="project.html?id=${project.id}">Open</a>
            </div>
          </div>
        `).join('')
      : '<p class="muted">No requests found yet.</p>';
  } catch (error) {
    wrap.innerHTML = `<p>${safeHtml(error.message)}</p>`;
  }
}

function buildCombinedResponses(prayers = [], replies = []) {
  const prayerItems = prayers.map(item => ({
    id: item.id,
    deleteKind: 'prayers',
    kind: 'Prayer',
    name: item.name || 'Anonymous',
    // The API already hides the country of anonymous prayers; double-check here.
    country: item.is_anonymous ? '' : (item.country || ''),
    avatar: item.is_anonymous ? '' : (item.avatar || ''),
    message: item.message || '',
    typeLabel: 'Prayer',
    createdAt: item.created_at || item.createdAt || ''
  }));

  const replyItems = replies.map(item => ({
    id: item.id,
    deleteKind: 'replies',
    kind: 'Reply',
    name: item.name || 'Anonymous',
    country: item.country || '',
    avatar: item.avatar || '',
    message: item.message || '',
    typeLabel: item.type || 'Reply',
    createdAt: item.created_at || item.createdAt || ''
  }));

  return [...prayerItems, ...replyItems].sort((a, b) => {
    const aTime = a.createdAt ? new Date(a.createdAt).getTime() : 0;
    const bTime = b.createdAt ? new Date(b.createdAt).getTime() : 0;
    return bTime - aTime;
  });
}

/* ===== Request Details page ===== */
function formatFriendlyDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  return date.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

function formatRelativeTime(value) {
  if (!value) return '';
  const date = new Date(value);
  const time = date.getTime();
  if (Number.isNaN(time)) return '';
  const seconds = Math.round((Date.now() - time) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.round(hours / 24);
  if (days < 7) return `${days}d ago`;
  return formatFriendlyDate(value);
}

function getInitials(name) {
  const parts = String(name || 'A').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return 'A';
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

/* ===== Biblical avatars ===== */
// Each avatar is a small inline SVG (64x64) so it works offline, scales crisply and
// needs no image hosting. `key` is what the API stores on the user (users.avatar).
const CH_AVATARS = [
  {
    key: 'lamb', name: 'Lamb', ref: 'John 1:29', note: 'Behold, the Lamb of God',
    bg: ['#eef6ff', '#dbeafe'],
    svg: `<path d="M12 55c8-3 32-3 40 0" stroke="#9cc58a" stroke-width="2" fill="none" stroke-linecap="round"/>
    <g transform="translate(4 1)"><g stroke="#6b7a8f" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round">
      <path d="M22 44v8M28 45v8M38 45v8M44 44v8" stroke="#4b5563" stroke-width="2.6"/>
      <g fill="#fff">
        <circle cx="22" cy="36" r="7"/><circle cx="29" cy="31" r="7.5"/><circle cx="37" cy="31" r="7.5"/>
        <circle cx="43" cy="37" r="7"/><circle cx="36" cy="42" r="7"/><circle cx="27" cy="42" r="7"/>
        <circle cx="32" cy="37" r="8" stroke="none"/>
      </g>
      <ellipse cx="18" cy="29" rx="6" ry="7.5" fill="#f5e9dc" transform="rotate(-15 18 29)"/>
      <path d="M13 24c-4 0-6 2-6 3.5 2.5.6 5 0 7-1.5" fill="#f5e9dc"/>
      <circle cx="20" cy="21.5" r="3.6" fill="#fff"/>
    </g>
    <circle cx="16.4" cy="28.5" r="1.3" fill="#1f2937"/>
    <path d="M15.5 34.2c1 .7 2.2.7 3.1 0" stroke="#9a7b62" stroke-width="1.2" fill="none" stroke-linecap="round"/></g>`
  },
  {
    key: 'dove', name: 'Dove', ref: 'Matthew 3:16', note: 'The Spirit descending like a dove',
    bg: ['#f0f9ff', '#d6ecfb'],
    svg: `<g stroke="#5b7083" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" fill="#fff">
      <path d="M14 38c6-1 10-4 13-8l9-2c4 0 7 2 9 5l7 1-5 3c-2 4-7 7-14 7-7 0-14-2-19-6z"/>
      <path d="M27 31c-2-8 0-15 6-21 2 7 3 13 3 18" />
      <path d="M33 30c3-6 8-10 15-12-2 6-5 11-10 13"/>
      <path d="M17 40l-6 4 9-1" />
    </g>
    <circle cx="44.5" cy="32" r="1.2" fill="#1f2937"/>
    <path d="M52 34l3.5-.5" stroke="#e2a23b" stroke-width="2.2" stroke-linecap="round"/>
    <path d="M53 37c-2 2-5 3-8 3" stroke="#6aa84f" stroke-width="1.8" fill="none" stroke-linecap="round"/>
    <ellipse cx="47" cy="40.5" rx="2.4" ry="1.2" fill="#8bc34a" transform="rotate(-20 47 40.5)"/>`
  },
  {
    key: 'fish', name: 'Ichthys', ref: 'Matthew 4:19', note: 'I will make you fishers of men',
    bg: ['#ecfeff', '#cdeff5'],
    svg: `<path d="M10 32c8-11 22-14 34-6l10-7v26l-10-7c-12 8-26 5-34-6z" fill="#fff" stroke="#1d6f86" stroke-width="2.2" stroke-linejoin="round"/>
    <path d="M10 32c8-11 22-14 34-6M10 32c8 11 22 14 34 6" fill="none" stroke="#1d6f86" stroke-width="2.2" stroke-linecap="round"/>
    <circle cx="20" cy="30" r="1.6" fill="#1d6f86"/>
    <path d="M28 52c3-2 6-2 9 0s6 2 9 0" stroke="#7cc4d6" stroke-width="1.8" fill="none" stroke-linecap="round"/>`
  },
  {
    key: 'cross', name: 'Cross', ref: '1 Corinthians 1:18', note: 'The message of the cross is the power of God',
    bg: ['#fff8eb', '#fde9c2'],
    svg: `<circle cx="32" cy="27" r="15" fill="#fff3d1"/>
    <path d="M28 10h8v12h11v8H36v24h-8V30H17v-8h11z" fill="#8a5a2b" stroke="#5e3a17" stroke-width="1.6" stroke-linejoin="round"/>
    <path d="M30.5 13v38M20 26h24" stroke="#a87443" stroke-width="1" opacity=".7"/>
    <path d="M12 55c6-3 34-3 40 0" stroke="#b9a37a" stroke-width="2" fill="none" stroke-linecap="round"/>`
  },
  {
    key: 'olive', name: 'Olive branch', ref: 'Genesis 8:11', note: 'A freshly plucked olive leaf — peace',
    bg: ['#f3f9ec', '#ddeccb'],
    svg: `<path d="M14 52C24 42 34 30 50 13" stroke="#6b4f2a" stroke-width="2.4" fill="none" stroke-linecap="round"/>
    <g fill="#7aa64a" stroke="#4f7a2b" stroke-width="1.2">
      <ellipse cx="23" cy="38" rx="7" ry="3" transform="rotate(-70 23 38)"/>
      <ellipse cx="27" cy="44" rx="7" ry="3" transform="rotate(10 27 44)"/>
      <ellipse cx="31" cy="28" rx="7" ry="3" transform="rotate(-75 31 28)"/>
      <ellipse cx="36" cy="34" rx="7" ry="3" transform="rotate(5 36 34)"/>
      <ellipse cx="40" cy="19" rx="7" ry="3" transform="rotate(-80 40 19)"/>
      <ellipse cx="45" cy="24" rx="7" ry="3" transform="rotate(0 45 24)"/>
    </g>
    <circle cx="20" cy="47" r="3" fill="#4b5d2a"/><circle cx="33" cy="38.5" r="2.6" fill="#4b5d2a"/>`
  },
  {
    key: 'lamp', name: 'Lamp', ref: 'Psalm 119:105', note: 'Your word is a lamp to my feet',
    bg: ['#fff7ed', '#fde3c3'],
    svg: `<circle cx="47" cy="22" r="10" fill="#ffe8a3" opacity=".8"/>
    <path d="M47 14c4 4 4 9 0 12-4-3-4-8 0-12z" fill="#f59e0b" stroke="#c26a06" stroke-width="1.2"/>
    <path d="M47 19c1.6 2 1.6 4 0 5.5-1.6-1.5-1.6-3.5 0-5.5z" fill="#fde68a"/>
    <path d="M10 36c0-5 8-8 20-8 8 0 14 1 18 3l2 3c-3 6-12 10-21 10-11 0-19-3-19-8z" fill="#c9824a" stroke="#7c4a22" stroke-width="1.8" stroke-linejoin="round"/>
    <path d="M44 31l3-4" stroke="#7c4a22" stroke-width="3" stroke-linecap="round"/>
    <path d="M11 36c-4 0-5-5-1-6" fill="none" stroke="#7c4a22" stroke-width="2" stroke-linecap="round"/>
    <ellipse cx="27" cy="30.5" rx="6" ry="1.6" fill="#7c4a22"/>
    <path d="M22 46h12v4H22z" fill="#a8653a" stroke="#7c4a22" stroke-width="1.4"/>`
  },
  {
    key: 'bread', name: 'Bread of life', ref: 'John 6:35', note: 'I am the bread of life',
    bg: ['#fffaf0', '#f8e4c8'],
    svg: `<path d="M9 40c0-11 10-18 23-18s23 7 23 18c0 4-3 7-7 7H16c-4 0-7-3-7-7z" fill="#e3a45a" stroke="#9a5a1f" stroke-width="1.8" stroke-linejoin="round"/>
    <path d="M18 27c3 3 3 7 1 10M27 23c3 4 3 9 1 13M37 23c3 4 3 9 1 13M46 27c2 3 2 7 0 10" stroke="#fbe2b8" stroke-width="2.2" fill="none" stroke-linecap="round"/>
    <path d="M12 51h40" stroke="#c99a64" stroke-width="2.2" stroke-linecap="round"/>`
  },
  {
    key: 'vine', name: 'True vine', ref: 'John 15:5', note: 'I am the vine; you are the branches',
    bg: ['#f6f2ff', '#e4dcf8'],
    svg: `<path d="M18 10c6 2 10 6 12 12" stroke="#6b4f2a" stroke-width="2.4" fill="none" stroke-linecap="round"/>
    <path d="M14 12c-3 3-2 8 3 9 3-4 1-8-3-9z" fill="#7aa64a" stroke="#4f7a2b" stroke-width="1.2"/>
    <path d="M38 16c5-3 11 0 11 5-5 3-10 0-11-5z" fill="#7aa64a" stroke="#4f7a2b" stroke-width="1.2"/>
    <path d="M30 22c3-3 6-5 9-6" stroke="#6b4f2a" stroke-width="1.6" fill="none" stroke-linecap="round"/>
    <g fill="#7c5cc4" stroke="#4c3489" stroke-width="1.1">
      <circle cx="25" cy="27" r="4"/><circle cx="33" cy="27" r="4"/><circle cx="41" cy="28" r="3.6"/>
      <circle cx="29" cy="34" r="4"/><circle cx="37" cy="34" r="4"/>
      <circle cx="25" cy="34.5" r="3.4"/>
      <circle cx="33" cy="41" r="4"/><circle cx="27.5" cy="41" r="3.2"/><circle cx="38.5" cy="40.5" r="3.2"/>
      <circle cx="31" cy="48" r="3.6"/><circle cx="36" cy="47" r="2.8"/>
    </g>
    <circle cx="23.8" cy="25.8" r="1" fill="#fff" opacity=".6"/><circle cx="31.8" cy="25.8" r="1" fill="#fff" opacity=".6"/>`
  },
  {
    key: 'staff', name: 'Shepherd’s staff', ref: 'Psalm 23:4', note: 'Your rod and your staff, they comfort me',
    bg: ['#f1f7f2', '#d7eadb'],
    svg: `<path d="M30 56V20c0-7 5-11 11-11s10 4 10 9-3 8-7 8" stroke="#7c4a22" stroke-width="4" fill="none" stroke-linecap="round"/>
    <path d="M30 56V20c0-7 5-11 11-11s10 4 10 9-3 8-7 8" stroke="#b07a46" stroke-width="1.4" fill="none" stroke-linecap="round"/>
    <path d="M12 56c5-6 10-6 14 0M36 56c5-6 12-7 17 0" stroke="#6aa84f" stroke-width="2" fill="none" stroke-linecap="round"/>`
  },
  {
    key: 'ark', name: 'Noah’s ark', ref: 'Genesis 9:13', note: 'I set my bow in the cloud',
    bg: ['#eef7ff', '#d6e8fb'],
    svg: `<path d="M8 30a24 24 0 0 1 48 0" fill="none" stroke="#f87171" stroke-width="2.4"/>
    <path d="M12 30a20 20 0 0 1 40 0" fill="none" stroke="#fbbf24" stroke-width="2.4"/>
    <path d="M16 30a16 16 0 0 1 32 0" fill="none" stroke="#34d399" stroke-width="2.4"/>
    <path d="M20 30a12 12 0 0 1 24 0" fill="none" stroke="#60a5fa" stroke-width="2.4"/>
    <path d="M22 34h20v-6H22z" fill="#d6a66d" stroke="#7c4a22" stroke-width="1.6" stroke-linejoin="round"/>
    <path d="M20 28l12-5 12 5" fill="#b9773a" stroke="#7c4a22" stroke-width="1.6" stroke-linejoin="round"/>
    <path d="M9 36h46l-6 9H15z" fill="#a8653a" stroke="#6b3a14" stroke-width="1.8" stroke-linejoin="round"/>
    <path d="M8 50c4-2 8-2 12 0s8 2 12 0 8-2 12 0 8 2 12 0" stroke="#3b82f6" stroke-width="2" fill="none" stroke-linecap="round"/>`
  },
  {
    key: 'star', name: 'Star of Bethlehem', ref: 'Matthew 2:10', note: 'When they saw the star, they rejoiced',
    bg: ['#eef2ff', '#d9defa'],
    svg: `<circle cx="32" cy="28" r="13" fill="#fff7d6" opacity=".9"/>
    <path d="M32 8l4 15 15 5-15 5-4 23-4-23-15-5 15-5z" fill="#fbbf24" stroke="#b7791f" stroke-width="1.4" stroke-linejoin="round"/>
    <circle cx="14" cy="14" r="1.3" fill="#a5b4fc"/><circle cx="50" cy="12" r="1.6" fill="#a5b4fc"/><circle cx="52" cy="44" r="1.2" fill="#a5b4fc"/><circle cx="12" cy="42" r="1.4" fill="#a5b4fc"/>`
  },
  {
    key: 'crown', name: 'Crown of life', ref: 'Revelation 2:10', note: 'Be faithful, and I will give you the crown of life',
    bg: ['#fffbea', '#fbecb8'],
    svg: `<path d="M12 44l-2-22 11 10 11-16 11 16 11-10-2 22z" fill="#fcd34d" stroke="#b7791f" stroke-width="1.8" stroke-linejoin="round"/>
    <path d="M12 44h40v6H12z" fill="#f59e0b" stroke="#b7791f" stroke-width="1.8" stroke-linejoin="round"/>
    <circle cx="32" cy="38" r="3" fill="#ef4444" stroke="#991b1b" stroke-width="1"/>
    <circle cx="21" cy="40" r="2" fill="#3b82f6"/><circle cx="43" cy="40" r="2" fill="#10b981"/>
    <circle cx="10" cy="21" r="2.2" fill="#fcd34d" stroke="#b7791f" stroke-width="1.2"/><circle cx="32" cy="15" r="2.4" fill="#fcd34d" stroke="#b7791f" stroke-width="1.2"/><circle cx="54" cy="21" r="2.2" fill="#fcd34d" stroke="#b7791f" stroke-width="1.2"/>`
  }
];

const CH_AVATAR_MAP = new Map(CH_AVATARS.map((a) => [a.key, a]));

function getAvatarDef(key) {
  return CH_AVATAR_MAP.get(String(key || '').trim()) || null;
}

// Returns the bare <svg> for an avatar key (or '' when the key is unknown / "none").
function avatarSvg(key, { title = '' } = {}) {
  const def = getAvatarDef(key);
  if (!def) return '';
  const gid = `chav-${def.key}-${Math.random().toString(36).slice(2, 8)}`;
  return `<svg class="ch-avatar-svg" viewBox="0 0 64 64" xmlns="http://www.w3.org/2000/svg" ${title ? `role="img" aria-label="${safeHtml(title)}"` : 'aria-hidden="true" focusable="false"'}>
    <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${def.bg[0]}"/><stop offset="1" stop-color="${def.bg[1]}"/></linearGradient></defs>
    <rect width="64" height="64" fill="url(#${gid})"/>
    ${def.svg}
  </svg>`;
}

// A round avatar badge. Falls back to initials when the person chose no avatar.
function avatarBadge({ avatar = '', name = '', size = 'sm', className = '', fallback = 'initials' } = {}) {
  const def = getAvatarDef(avatar);
  const sizeClass = `ch-avatar--${size}`;
  if (def) {
    return `<span class="ch-avatar ${sizeClass} ${className}" title="${safeHtml(def.name)}">${avatarSvg(def.key)}</span>`;
  }
  if (fallback === 'none') return '';
  return `<span class="ch-avatar ch-avatar--initials ${sizeClass} ${className}" aria-hidden="true">${safeHtml(getInitials(name))}</span>`;
}


function renderDetailResponseItem(item, canManage) {
  const isPrayer = item.kind === 'Prayer';
  const hasMessage = Boolean(String(item.message || '').trim());
  return `
    <li class="pd-response ${isPrayer ? 'is-prayer' : 'is-reply'}">
      ${getAvatarDef(item.avatar)
        ? `<span class="pd-avatar pd-avatar--art" title="${safeHtml(getAvatarDef(item.avatar).name)}">${avatarSvg(item.avatar)}${isPrayer ? '<span class="pd-avatar-pray" aria-hidden="true">🙏</span>' : ''}</span>`
        : `<span class="pd-avatar" aria-hidden="true">${isPrayer && !hasMessage ? '🙏' : safeHtml(getInitials(item.name))}</span>`}
      <div class="pd-response-body">
        <div class="pd-response-head">
          <strong>${safeHtml(item.name)}</strong>
          ${item.country ? `<span class="pd-response-country" title="${isPrayer ? 'Praying from' : 'From'} ${safeHtml(item.country)}"><span aria-hidden="true">📍</span> ${safeHtml(item.country)}</span>` : ''}
          <span class="pd-tag ${isPrayer ? 'pd-tag-prayer' : ''}">${safeHtml(item.typeLabel)}</span>
          ${item.createdAt ? `<time class="pd-response-time" datetime="${safeHtml(item.createdAt)}">${safeHtml(formatRelativeTime(item.createdAt))}</time>` : ''}
          ${canManage && item.id ? `<button class="pd-icon-btn response-delete-btn" type="button" data-response-kind="${safeHtml(item.deleteKind)}" data-response-id="${safeHtml(item.id)}" aria-label="Delete ${safeHtml(item.kind)}" title="Delete ${safeHtml(item.kind)}">🗑️</button>` : ''}
        </div>
        ${hasMessage
          ? `<p class="pd-response-message">${safeHtml(item.message)}</p>`
          : `<p class="pd-response-message is-silent">${isPrayer ? 'Prayed for this request' : ''}</p>`}
      </div>
    </li>
  `;
}

async function loadProjectDetails() {
  const root = $('#projectDetails');
  if (!root) return;

  const id = new URLSearchParams(location.search).get('id');
  if (!id) {
    root.innerHTML = '<div class="pd-card"><p>Missing request id.</p></div>';
    return;
  }

  root.innerHTML = '<div class="pd-card pd-loading"><p>Loading request...</p></div>';

  try {
    const data = await api(`/projects/${id}`);
    const { project, prayers = [], replies = [], updates = [], stats = {}, response_visibility, viewer = {} } = data;

    trackOnce(`project_view:${id}`, 'project_view', {
      project_id: id,
      category: project.category || '',
      country: project.country || '',
      help_types: Array.isArray(project.help_types) ? project.help_types.join(',') : '',
      needs_financial_support: Boolean(project.needs_financial_support)
    });

    if (project.title) document.title = `${project.title} | ChristHelper`;

    const pct = project.funding_goal > 0
      ? Math.min(100, Math.round((project.amount_raised / project.funding_goal) * 100))
      : 0;
    const donationAvailable = FINANCIAL_SUPPORT_ENABLED && project.needs_financial_support && project.funding_approved && project.owner_can_receive_payments;
    const canManageResponses = Boolean(currentUser && (currentUser.id === project.created_by || currentUser.role === 'admin'));
    const goalText = project.funding_goal_currency === 'USD'
      ? formatUsd(project.funding_goal)
      : formatMoney(project.funding_goal);
    const responsesVisible = response_visibility?.showing_responses !== false;
    const combined = buildCombinedResponses(prayers, replies);
    let prayerCount = Number(stats.prayer_count || 0);
    let replyCount = Number(stats.reply_count || 0);
    const prayed = hasPrayedForRequest(id, viewer.has_prayed);
    const isReviewed = project.admin_reviewed || !project.needs_financial_support;
    const organization = project.is_anonymous ? 'Anonymous request' : (project.organization_name || '');
    const place = project.is_online ? 'Online' : [project.city, project.country].filter(Boolean).join(', ');
    const whyItMatters = String(project.why_it_matters || '').trim();
    const links = Array.isArray(project.project_links) ? project.project_links.filter(Boolean) : [];

    const facts = [
      organization ? { label: 'Organization', value: safeHtml(organization) } : null,
      place ? { label: 'Location', value: safeHtml(place) + (project.continent ? ` <span class="pd-fact-sub">${safeHtml(project.continent)}</span>` : '') } : null,
      project.category ? { label: 'Category', value: safeHtml(project.category) } : null,
      project.campaign_expiry_date ? { label: 'Campaign ends', value: safeHtml(formatFriendlyDate(project.campaign_expiry_date)) } : null
    ].filter(Boolean);

    root.innerHTML = `
      <div class="pd">
        <a class="pd-back" href="explore-projects.html"><span aria-hidden="true">←</span> All requests</a>

        <header class="pd-hero">
          ${shareButton(project, 'share-project-btn-detail')}
          <div class="pd-eyebrow">
            ${project.category ? `<span class="pd-chip pd-chip-strong">${safeHtml(project.category)}</span>` : ''}
            ${place ? `<span class="pd-chip"><span aria-hidden="true">📍</span> ${safeHtml(place)}</span>` : ''}
            ${project.verified_ministry ? '<span class="pd-chip pd-chip-good">✓ Verified church/ministry</span>' : ''}
            ${project.is_anonymous ? '<span class="pd-chip">Anonymous</span>' : ''}
          </div>
          <div class="pd-title-row">
            <h1>${safeHtml(project.title)}</h1>
            ${isReviewed ? '<span class="review-status-icon review-status-icon-lg" title="Visible" aria-label="Visible">✓</span>' : ''}
          </div>
          <p class="pd-byline">
            ${organization ? `<span class="pd-byline-who">${!project.is_anonymous && getAvatarDef(project.requester_avatar) ? avatarBadge({ avatar: project.requester_avatar, size: 'xs', fallback: 'none' }) : ''}${safeHtml(organization)}</span>` : ''}
            ${project.created_at ? `<span>Posted ${safeHtml(formatFriendlyDate(project.created_at))}</span>` : ''}
          </p>

          <div class="pd-stats">
            <div class="pd-stat"><strong data-pd-prayer-count>${prayerCount}</strong><span>${prayerCount === 1 ? 'Prayer' : 'Prayers'}</span></div>
            <div class="pd-stat"><strong data-pd-reply-count>${replyCount}</strong><span>${replyCount === 1 ? 'Reply' : 'Replies'}</span></div>
            ${FINANCIAL_SUPPORT_ENABLED && project.needs_financial_support && project.funding_approved ? `
              <div class="pd-stat"><strong>${formatMoney(project.amount_raised)}</strong><span>of ${goalText}</span></div>
            ` : ''}
          </div>

          <div class="pd-hero-actions">
            <button type="button" class="btn-pray btn-pray-lg ${prayed ? 'is-prayed' : ''}" data-pd-jump="pray">${getPrayIcon()}<span data-pray-label>${prayed ? 'Prayed - pray again' : 'Pray for this'}</span></button>
            <button type="button" class="pd-btn-secondary" data-pd-jump="respond"><span aria-hidden="true">💬</span> Respond</button>
            ${donationAvailable ? '<button type="button" class="pd-btn-secondary" data-pd-jump="support"><span aria-hidden="true">💛</span> Give</button>' : ''}
          </div>
        </header>

        <div class="pd-layout">
          <section class="pd-card pd-about" aria-labelledby="pdAboutTitle">
            <h2 id="pdAboutTitle">About this request</h2>
            <div class="pd-description">${safeHtml(getProjectDescriptionText(project))}</div>

            ${whyItMatters ? `
              <div class="pd-why">
                <h3>Why it matters</h3>
                <p>${safeHtml(whyItMatters)}</p>
              </div>
            ` : ''}

            ${(project.help_types || []).filter(h => !isFinancialType(h)).length ? `
              <div class="pd-help">
                <h3>How you can help</h3>
                <div class="pd-chip-row">
                  ${(project.help_types || []).filter(h => !isFinancialType(h)).map(h => `<span class="pd-chip">${safeHtml(h)}</span>`).join('')}
                </div>
              </div>
            ` : ''}

            ${facts.length ? `
              <dl class="pd-facts">
                ${facts.map(f => `<div class="pd-fact"><dt>${f.label}</dt><dd>${f.value}</dd></div>`).join('')}
              </dl>
            ` : ''}

            ${links.length ? `
              <div class="pd-links">
                <h3>Links</h3>
                <ul>
                  ${links.map(link => `<li><a href="${safeHtml(link)}" target="_blank" rel="noopener noreferrer">${safeHtml(link)}</a></li>`).join('')}
                </ul>
              </div>
            ` : ''}
          </section>

          <aside class="pd-side">
            <section class="pd-card pd-pray-card" id="pray" aria-labelledby="pdPrayTitle">
              <div class="pd-pray-head">
                <span class="pd-pray-badge" aria-hidden="true">🙏</span>
                <div>
                  <h2 id="pdPrayTitle">Pray for this request</h2>
                  <p>Pray now and let them know. A message is optional.</p>
                </div>
              </div>
              <form id="prayForm" class="pd-form" autocomplete="off">
                <button type="submit" class="btn btn-pray-submit pd-full">${getPrayIcon()} Prayed</button>
                <p class="pd-form-status" id="prayStatus" role="status"></p>
                <label class="pd-field">
                  <span>Words of encouragement <em>optional</em></span>
                  <textarea name="message" rows="3" placeholder="e.g. Praying for peace and provision for you."></textarea>
                </label>
                <div class="prayer-name-row"><label class="pd-field">
                  <span>Your name <em>optional</em></span><input name="name" placeholder="Anonymous" value="${safeHtml(getDefaultResponderName())}">
        </label>
        <label class="prayer-anonymous"><input type="checkbox" name="prayer_anonymous"> Anonymous</label></div>
              </form>
            </section>

            <section class="pd-card" id="respond" aria-labelledby="pdRespondTitle">
              <h2 id="pdRespondTitle">Respond</h2>
              <p class="pd-card-sub">Offer guidance, your time, resources or encouragement.</p>
              <form id="respondForm" class="pd-form">
                <input type="hidden" name="kind" value="reply">
                <select name="type" id="responseSupportType" required>
                  <option value="">How would you like to help?</option>
                  <option>Guidance</option>
                  <option>Volunteer</option>
                  <option>Mentorship</option>
                  <option>Services</option>
                  <option>Encouragement</option>
                </select>
                <input name="name" placeholder="Your name${token ? '' : ' (optional)'}">
                <input name="email" id="responseEmail" type="email" placeholder="Your email (optional)">
                <textarea name="message" id="responseMessage" rows="4" placeholder="Write your message, offer, guidance, or encouragement" required></textarea>
                <button class="btn pd-full" type="submit">Send response</button>
                <p class="pd-form-status" id="respondStatus" role="status"></p>
              </form>
            </section>

            ${project.needs_financial_support ? `<p class="pd-card">${FINANCIAL_SUPPORT_NOTICE}</p>` : ''}
          </aside>

          <div class="pd-main">
            <section class="pd-card" id="responses" aria-labelledby="pdResponsesTitle">
              <div class="pd-card-head">
                <h2 id="pdResponsesTitle">Community responses</h2>
                ${responsesVisible ? `<span class="pd-count" data-pd-total-count>${prayerCount + replyCount}</span>` : ''}
              </div>
              ${!responsesVisible
                ? '<p class="pd-empty">Prayers and replies are private for this request. Only the request creator can view them.</p>'
                : `<ul id="responseList" class="pd-responses">
                    ${combined.length
                      ? combined.map(item => renderDetailResponseItem(item, canManageResponses)).join('')
                      : '<li class="pd-empty" data-pd-empty>No responses yet. Be the first to pray.</li>'}
                  </ul>`}
            </section>

            <section class="pd-card" aria-labelledby="pdUpdatesTitle">
              <h2 id="pdUpdatesTitle">Updates</h2>
              ${updates.length ? `
                <ol class="pd-timeline">
                  ${updates.map(item => `
                    <li>
                      <time datetime="${safeHtml(item.created_at || '')}">${safeHtml(formatFriendlyDate(item.created_at))}</time>
                      <strong>${safeHtml(item.title)}</strong>
                      <p>${safeHtml(item.content)}</p>
                    </li>
                  `).join('')}
                </ol>
              ` : '<p class="pd-empty">No updates yet.</p>'}
            </section>

            <div class="pd-report">
              <button type="button" class="pd-report-toggle" id="reportToggle" aria-expanded="false" aria-controls="reportPanel">
                <span aria-hidden="true">⚑</span> Report this request
              </button>
              <div class="pd-report-panel" id="reportPanel" hidden>
                <form id="reportForm" class="pd-form">
                  <p class="pd-card-sub">Tell us what's wrong. Reports are reviewed by the ChristHelper team.</p>
                  <select name="reason" required>
                    <option value="">Select a reason</option>
                    <option>Suspicious or misleading request</option>
                    <option>False information</option>
                    <option>Inappropriate content</option>
                    <option>Other safety concern</option>
                  </select>
                  <textarea name="details" rows="3" placeholder="Extra details (optional)"></textarea>
                  <div class="pd-report-actions">
                    <button class="pd-btn-secondary" type="submit">Submit report</button>
                    <button class="btn-link" type="button" id="reportCancel">Cancel</button>
                  </div>
                  <p class="pd-form-status" id="reportStatus" role="status"></p>
                </form>
              </div>
            </div>
          </div>
        </div>
      </div>
    `;

    /* --- counts + list helpers --- */
    function refreshCounts() {
      const p = root.querySelector('[data-pd-prayer-count]');
      const r = root.querySelector('[data-pd-reply-count]');
      const t = root.querySelector('[data-pd-total-count]');
      if (p) {
        p.textContent = prayerCount;
        p.nextElementSibling.textContent = prayerCount === 1 ? 'Prayer' : 'Prayers';
      }
      if (r) {
        r.textContent = replyCount;
        r.nextElementSibling.textContent = replyCount === 1 ? 'Reply' : 'Replies';
      }
      if (t) t.textContent = prayerCount + replyCount;
    }

    function prependResponse(kind, item) {
      const list = $('#responseList');
      if (!list || !item) return;
      list.querySelector('[data-pd-empty]')?.remove();
      const [entry] = buildCombinedResponses(kind === 'prayer' ? [item] : [], kind === 'reply' ? [item] : []);
      if (entry) list.insertAdjacentHTML('afterbegin', renderDetailResponseItem(entry, canManageResponses));
    }

    function markPrayed() {
      const heroPray = root.querySelector('.pd-hero [data-pd-jump="pray"]');
      heroPray?.classList.add('is-prayed');
      const label = heroPray?.querySelector('[data-pray-label]');
      if (label) label.textContent = 'Prayed - pray again';
    }

    /* --- hero jump buttons --- */
    $all('[data-pd-jump]').forEach((button) => {
      button.addEventListener('click', () => {
        const target = document.getElementById(button.dataset.pdJump);
        if (!target) return;
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        target.classList.add('is-highlighted');
        window.setTimeout(() => target.classList.remove('is-highlighted'), 1400);
        const field = target.querySelector('textarea, input:not([type="radio"])');
        window.setTimeout(() => field?.focus({ preventScroll: true }), 450);
      });
    });

    /* --- pray form --- */
    const prayForm = $('#prayForm');
    prayForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (prayForm.dataset.submitting === '1') return;
      const fd = new FormData(prayForm);
      const submitButton = prayForm.querySelector('button[type="submit"]');
      const status = $('#prayStatus');

      prayForm.dataset.submitting = '1';
      if (submitButton) submitButton.disabled = true;

      // Logged-out visitors are first offered an account so their name and country show.
      const identity = await resolvePrayerIdentity(prayForm, id);
      if (!identity) {
        prayForm.dataset.submitting = '0';
        if (submitButton) submitButton.disabled = false;
        if (status) status.textContent = 'Your prayer has not been sent yet. Tap Prayed when you are ready.';
        return;
      }
      if (status) status.textContent = 'Sending...';

      try {
        const result = await submitPrayer(id, { name: fd.get('name'), message: fd.get('message'), anonymous: fd.get('prayer_anonymous') === 'on', ...(identity.extra || {}) });
        identity.onPrayed?.(result);
        prayerCount += 1;
        refreshCounts();
        if (!result?.duplicate) prependResponse('prayer', result?.item);
        markPrayed();
        const messageField = prayForm.querySelector('textarea[name="message"]');
        if (messageField) messageField.value = '';
        if (status) status.textContent = 'Amen. Thank you for praying.';
      } catch (error) {
        identity.onPrayFailed?.(error);
        if (status) status.textContent = error.message || 'Could not record your prayer.';
      } finally {
        prayForm.dataset.submitting = '0';
        if (submitButton) submitButton.disabled = false;
      }
    });

    /* --- respond form --- */
    const respondForm = $('#respondForm');

    respondForm?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (respondForm.dataset.submitting === '1') return;
      const fd = new FormData(respondForm);
      const kind = 'reply';
      const submitButton = respondForm.querySelector('button[type="submit"]');
      const originalSubmitText = submitButton?.textContent || 'Send response';
      const status = $('#respondStatus');

      respondForm.dataset.submitting = '1';
      if (submitButton) {
        submitButton.disabled = true;
        submitButton.textContent = 'Sending...';
      }

      try {
        const result = await api(`/projects/${id}/respond`, {
          method: 'POST',
          body: JSON.stringify({
            kind,
            type: fd.get('type'),
            name: fd.get('name') || 'Anonymous',
            email: fd.get('email'),
            message: fd.get('message')
          })
        });

        trackEvent('project_response_submitted', {
          project_id: id,
          kind,
          reply_type: kind === 'reply' ? String(fd.get('type') || 'general') : '',
          page_path: window.location.pathname
        });
        trackEvent(kind === 'prayer' ? 'prayer_submitted' : 'reply_submitted', {
          project_id: id,
          reply_type: kind === 'reply' ? String(fd.get('type') || 'general') : '',
          page_path: window.location.pathname
        });

        if (kind === 'prayer') {
          prayerCount += 1;
          rememberPrayedRequest(id);
          markPrayed();
        } else {
          replyCount += 1;
        }
        refreshCounts();
        if (!result?.duplicate) prependResponse(kind === 'prayer' ? 'prayer' : 'reply', result?.item);

        respondForm.reset();
        if (status) status.textContent = result?.message || 'Your response has been sent.';
      } catch (error) {
        if (status) status.textContent = error.message || 'Could not send your response.';
      } finally {
        respondForm.dataset.submitting = '0';
        if (submitButton) {
          submitButton.disabled = false;
          submitButton.textContent = originalSubmitText;
        }
      }
    });

    /* --- delete responses (owner/admin) --- */
    $('#responseList')?.addEventListener('click', async (event) => {
      const button = event.target.closest('.response-delete-btn');
      if (!button) return;
      const responseId = button.dataset.responseId;
      const responseKind = button.dataset.responseKind;
      if (!responseId || !responseKind) return;
      if (!confirm('Delete this prayer/reply?')) return;

      try {
        await api(`/projects/${id}/${responseKind}/${responseId}`, { method: 'DELETE' });
        button.closest('.pd-response')?.remove();
        if (responseKind === 'prayers') prayerCount = Math.max(0, prayerCount - 1);
        else replyCount = Math.max(0, replyCount - 1);
        refreshCounts();
        const list = $('#responseList');
        if (list && !list.querySelector('.pd-response')) {
          list.innerHTML = '<li class="pd-empty" data-pd-empty>No responses yet. Be the first to pray.</li>';
        }
      } catch (error) {
        alert(error.message);
      }
    });

    /* --- collapsible report --- */
    const reportToggle = $('#reportToggle');
    const reportPanel = $('#reportPanel');
    function setReportOpen(open) {
      if (!reportPanel || !reportToggle) return;
      reportPanel.hidden = !open;
      reportToggle.setAttribute('aria-expanded', String(open));
      reportToggle.classList.toggle('is-open', open);
      if (open) window.setTimeout(() => reportPanel.querySelector('select')?.focus(), 30);
    }
    reportToggle?.addEventListener('click', () => setReportOpen(reportPanel?.hidden));
    $('#reportCancel')?.addEventListener('click', () => setReportOpen(false));

    $('#reportForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const form = e.target;
      const fd = new FormData(form);
      const status = $('#reportStatus');
      const submitButton = form.querySelector('button[type="submit"]');
      if (submitButton) submitButton.disabled = true;
      try {
        await api(`/projects/${id}/report`, { method: 'POST', body: JSON.stringify(Object.fromEntries(fd)) });
        trackEvent('project_report_submitted', { project_id: id, page_path: window.location.pathname });
        form.reset();
        if (status) status.textContent = 'Thank you. Your report was submitted.';
        window.setTimeout(() => {
          setReportOpen(false);
          if (status) status.textContent = '';
        }, 2200);
      } catch (error) {
        if (status) status.textContent = error.message || 'Could not submit the report.';
      } finally {
        if (submitButton) submitButton.disabled = false;
      }
    });

    /* --- donations --- */
    $('#projectDonationForm')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = Object.fromEntries(new FormData(e.target));
      try {
        trackEvent('payment_started', {
          project_id: id,
          currency: 'USD',
          amount_project: Number(fd.amount_project || 0),
          amount_platform: Number(fd.amount_platform || 0),
          page_path: window.location.pathname
        });
        const data = await api('/payments/project-checkout', {
          method: 'POST',
          body: JSON.stringify({ ...fd, project_id: id })
        });
        if (data.url) {
          window.location.href = data.url;
        } else {
          alert(data.message || 'Donation recorded in demo mode.');
        }
      } catch (error) {
        alert(error.message);
      }
    });

    if (location.hash) {
      const target = document.getElementById(location.hash.slice(1));
      if (target) window.setTimeout(() => target.scrollIntoView({ block: 'start' }), 60);
    }
  } catch (error) {
    root.innerHTML = `<div class="pd-card"><p>${safeHtml(error.message)}</p></div>`;
  }
}

/* =========================
   AUTH PAGES (login / register / verify / forgot / reset)
========================= */

// Where to send someone after they sign in, sign up or verify.
// Supports ?next=submit (resume a saved request) and ?next=project&id=X
// (return to the prayer request they were looking at).
function getAuthNext() {
  const params = new URLSearchParams(window.location.search);
  const next = params.get('next');
  if (next === 'submit') return { next: 'submit' };
  if (next === 'project') {
    const id = String(params.get('id') || '');
    if (/^[\w-]{1,80}$/.test(id)) return { next: 'project', id };
  }
  return null;
}

function authNextQuery() {
  const next = getAuthNext();
  if (!next) return '';
  return next.next === 'project' ? `next=project&id=${encodeURIComponent(next.id)}` : 'next=submit';
}

function withAuthNext(path, extra = '') {
  const parts = [extra, authNextQuery()].filter(Boolean).join('&');
  return parts ? `${path}?${parts}` : path;
}

function getPostAuthDestination() {
  const next = getAuthNext();
  if (next?.next === 'submit' && getPendingSubmitRequest()) return 'submit.html?resume=1';
  if (next?.next === 'project') return `project.html?id=${encodeURIComponent(next.id)}`;
  return 'profile.html';
}

// Inline message box at the top of an auth form (replaces alert()).
function showAuthMessage(form, message, type = 'error') {
  let box = form.querySelector('[data-auth-message]');
  if (!box) {
    box = document.createElement('div');
    box.setAttribute('data-auth-message', '');
    form.prepend(box);
  }
  box.className = `auth-message auth-message--${type}`;
  box.setAttribute('role', type === 'error' ? 'alert' : 'status');
  box.textContent = message;
  box.hidden = !message;
}

function setAuthBusy(form, busy, busyLabel) {
  const button = form.querySelector('button[type="submit"]');
  if (!button) return;
  if (busy) {
    button.dataset.label = button.dataset.label || button.innerHTML;
    button.disabled = true;
    button.classList.add('is-loading');
    button.innerHTML = `<span class="auth-spinner" aria-hidden="true"></span>${safeHtml(busyLabel || 'Please wait...')}`;
  } else {
    button.disabled = false;
    button.classList.remove('is-loading');
    if (button.dataset.label) button.innerHTML = button.dataset.label;
  }
}

function passwordStrength(value) {
  const v = String(value || '');
  if (!v) return { score: 0, label: '' };
  let score = 0;
  if (v.length >= 6) score += 1;
  if (v.length >= 10) score += 1;
  if (/[A-Z]/.test(v) && /[a-z]/.test(v)) score += 1;
  if (/\d/.test(v) && /[^A-Za-z0-9]/.test(v)) score += 1;
  if (v.length < 6) return { score: 1, label: 'Too short' };
  return { score: Math.max(1, score), label: ['', 'Weak', 'Fair', 'Good', 'Strong'][Math.max(1, score)] };
}

function initAuthUi() {
  if (!document.querySelector('.auth-shell')) return;
  const params = new URLSearchParams(window.location.search);

  // Show / hide password buttons.
  document.querySelectorAll('[data-password-toggle]').forEach((button) => {
    button.addEventListener('click', () => {
      const input = button.closest('.auth-field__control')?.querySelector('input');
      if (!input) return;
      const show = input.type === 'password';
      input.type = show ? 'text' : 'password';
      button.setAttribute('aria-pressed', String(show));
      button.setAttribute('aria-label', show ? 'Hide password' : 'Show password');
      button.textContent = show ? 'Hide' : 'Show';
    });
  });

  // Password strength meter (register / reset).
  document.querySelectorAll('[data-password-strength]').forEach((meter) => {
    const input = document.getElementById(meter.dataset.passwordStrength);
    const label = meter.querySelector('[data-strength-label]');
    input?.addEventListener('input', () => {
      const { score, label: text } = passwordStrength(input.value);
      meter.dataset.score = String(score);
      if (label) label.textContent = text;
    });
  });

  // Keep ?next=... when moving between sign in / sign up / verify pages.
  document.querySelectorAll('a[data-auth-link]').forEach((link) => {
    const base = link.getAttribute('href').split('?')[0];
    const email = link.hasAttribute('data-carry-email') ? params.get('email') : '';
    link.href = withAuthNext(base, email ? `email=${encodeURIComponent(email)}` : '');
  });

  // Context banner when the visitor arrives from a prayer request.
  const contextBox = document.querySelector('[data-auth-context]');
  if (contextBox) {
    const from = params.get('from');
    if (from === 'prayer') {
      contextBox.hidden = false;
    } else if (getAuthNext()?.next === 'submit') {
      contextBox.hidden = false;
      contextBox.innerHTML = '<span aria-hidden="true">📝</span><span>Your request details are saved. Sign in or create an account to post it.</span>';
    }
  }

  // Prefill email / name from the URL (e.g. coming from the prayer signup prompt).
  document.querySelectorAll('.auth-shell form').forEach((form) => {
    const email = form.querySelector('[name="email"]');
    if (email && !email.value && params.get('email')) email.value = params.get('email');
  });
  const focusTarget = Array.from(document.querySelectorAll('.auth-shell form input:not([type="hidden"]):not([type="checkbox"])')).find((input) => !input.value);
  if (focusTarget && window.matchMedia('(min-width: 720px)').matches) focusTarget.focus();
}

function handleAuthForms() {
  initAuthUi();

  const registerForm = $('#registerForm');
  if (registerForm) {
    setupCountryContinentFields($('#registerCountry'), $('#registerContinent'));
    registerForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const formData = new FormData(registerForm);
      const payload = Object.fromEntries(formData);
      payload.terms_accepted = formData.get('terms_accepted') === 'on';
      if (!payload.terms_accepted) {
        showAuthMessage(registerForm, 'Please agree to the Terms & Conditions to continue.');
        return;
      }
      showAuthMessage(registerForm, '');
      setAuthBusy(registerForm, true, 'Creating account...');
      try {
        const data = await api('/auth/register', { method: 'POST', body: JSON.stringify(payload) });
        trackEvent('sign_up', { method: 'email', page_path: window.location.pathname, source: new URLSearchParams(window.location.search).get('from') || '' });
        const email = data.email || payload.email || '';
        window.location.href = appPath(withAuthNext('verify-email.html', `email=${encodeURIComponent(email)}&sent=1`));
      } catch (error) {
        setAuthBusy(registerForm, false);
        const exists = /already|exists|registered/i.test(error.message || '');
        showAuthMessage(registerForm, exists
          ? 'An account with this email already exists. Try signing in instead.'
          : (error.message || 'Could not create your account.'));
      }
    });
  }

  const loginForm = $('#loginForm');
  if (loginForm) {
    loginForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = Object.fromEntries(new FormData(loginForm));
      showAuthMessage(loginForm, '');
      setAuthBusy(loginForm, true, 'Signing in...');
      try {
        const data = await api('/auth/login', { method: 'POST', body: JSON.stringify(payload) });
        trackEvent('login', { method: 'email', page_path: window.location.pathname });
        setStoredAuth(data.token, data.user);
        window.location.href = appPath(getPostAuthDestination());
      } catch (error) {
        setAuthBusy(loginForm, false);
        if (/verify your email/i.test(error.message || '')) {
          window.location.href = appPath(withAuthNext('verify-email.html', `email=${encodeURIComponent(payload.email || '')}&unverified=1`));
          return;
        }
        showAuthMessage(loginForm, error.message || 'Could not sign you in.');
      }
    });
  }

  const verifyForm = $('#verifyEmailForm');
  if (verifyForm) {
    const emailField = verifyForm.querySelector('[name="email"]');
    const params = new URLSearchParams(window.location.search);
    if (emailField && !emailField.value) emailField.value = params.get('email') || '';
    const shownEmail = $('[data-verify-email]');
    if (shownEmail && emailField?.value) shownEmail.textContent = emailField.value;
    if (params.get('sent') === '1') showAuthMessage(verifyForm, 'We sent a 6-digit code to your email. It expires in 30 minutes.', 'success');
    if (params.get('unverified') === '1') showAuthMessage(verifyForm, 'Please verify your email before signing in. Enter the code we sent you, or resend it.', 'info');

    verifyForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = Object.fromEntries(new FormData(verifyForm));
      payload.code = String(payload.code || '').replace(/\D/g, '');
      setAuthBusy(verifyForm, true, 'Verifying...');
      try {
        const data = await api('/auth/verify-email', { method: 'POST', body: JSON.stringify(payload) });
        setStoredAuth(data.token, data.user);
        showAuthMessage(verifyForm, data.message || 'Email verified. Welcome to ChristHelper!', 'success');
        window.location.href = appPath(getPostAuthDestination());
      } catch (error) {
        setAuthBusy(verifyForm, false);
        showAuthMessage(verifyForm, error.message || 'Could not verify your email.');
      }
    });

    $('#resendVerificationBtn')?.addEventListener('click', async (event) => {
      const button = event.currentTarget;
      const email = emailField?.value?.trim();
      if (!email) {
        showAuthMessage(verifyForm, 'Enter your email first.');
        emailField?.focus();
        return;
      }
      button.disabled = true;
      try {
        const data = await api('/auth/resend-verification', { method: 'POST', body: JSON.stringify({ email }) });
        showAuthMessage(verifyForm, data.message || 'A new code is on its way.', 'success');
        let seconds = 30;
        const original = 'Resend code';
        const tick = () => {
          if (seconds <= 0) { button.disabled = false; button.textContent = original; return; }
          button.textContent = `Resend in ${seconds}s`;
          seconds -= 1;
          window.setTimeout(tick, 1000);
        };
        tick();
      } catch (error) {
        button.disabled = false;
        showAuthMessage(verifyForm, error.message || 'Could not resend the code.');
      }
    });
  }

  const forgotForm = $('#forgotPasswordForm');
  if (forgotForm) {
    forgotForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = Object.fromEntries(new FormData(forgotForm));
      setAuthBusy(forgotForm, true, 'Sending code...');
      try {
        await api('/auth/forgot-password', { method: 'POST', body: JSON.stringify(payload) });
        window.location.href = appPath(`reset-password.html?email=${encodeURIComponent(payload.email || '')}&sent=1`);
      } catch (error) {
        setAuthBusy(forgotForm, false);
        showAuthMessage(forgotForm, error.message || 'Could not send the reset code.');
      }
    });
  }

  const resetForm = $('#resetPasswordForm');
  if (resetForm) {
    const emailField = resetForm.querySelector('[name="email"]');
    const params = new URLSearchParams(window.location.search);
    if (emailField && !emailField.value) emailField.value = params.get('email') || '';
    if (params.get('sent') === '1') showAuthMessage(resetForm, 'If an account exists for that email, a reset code is on its way.', 'success');

    resetForm.addEventListener('submit', async (e) => {
      e.preventDefault();
      const payload = Object.fromEntries(new FormData(resetForm));
      if (payload.password !== payload.confirm_password) {
        showAuthMessage(resetForm, 'Passwords do not match.');
        return;
      }
      setAuthBusy(resetForm, true, 'Updating password...');
      try {
        const data = await api('/auth/reset-password', {
          method: 'POST',
          body: JSON.stringify({ email: payload.email, code: String(payload.code || '').replace(/\D/g, ''), password: payload.password })
        });
        setStoredAuth(data.token, data.user);
        showAuthMessage(resetForm, data.message || 'Password updated.', 'success');
        window.location.href = appPath('profile.html');
      } catch (error) {
        setAuthBusy(resetForm, false);
        showAuthMessage(resetForm, error.message || 'Could not reset your password.');
      }
    });
  }
}

/* =========================
   SUBMIT PAGE HELPERS
========================= */

const COUNTRY_ISO_CODES = (
  "AF,AX,AL,DZ,AS,AD,AO,AI,AQ,AG,AR,AM,AW,AU,AT,AZ,BS,BH,BD,BB,BY,BE,BZ,BJ" +
  ",BM,BT,BO,BQ,BA,BW,BV,BR,IO,BN,BG,BF,BI,KH,CM,CA,CV,KY,CF,TD,CL,CN,CX,CC,CO,KM,CG,CD" +
  ",CK,CR,CI,HR,CU,CW,CY,CZ,DK,DJ,DM,DO,EC,EG,SV,GQ,ER,EE,SZ,ET,FK,FO,FJ,FI,FR,GF,PF,TF" +
  ",GA,GM,GE,DE,GH,GI,GR,GL,GD,GP,GU,GT,GG,GN,GW,GY,HT,HM,VA,HN,HK,HU,IS,IN,ID,IR,IQ,IE" +
  ",IM,IL,IT,JM,JP,JE,JO,KZ,KE,KI,KP,KR,KW,KG,LA,LV,LB,LS,LR,LY,LI,LT,LU,MO,MG,MW,MY,MV" +
  ",ML,MT,MH,MQ,MR,MU,YT,MX,FM,MD,MC,MN,ME,MS,MA,MZ,MM,NA,NR,NP,NL,NC,NZ,NI,NE,NG,NU,NF" +
  ",MK,MP,NO,OM,PK,PW,PS,PA,PG,PY,PE,PH,PN,PL,PT,PR,QA,RE,RO,RU,RW,BL,SH,KN,LC,MF,PM,VC" +
  ",WS,SM,ST,SA,SN,RS,SC,SL,SG,SX,SK,SI,SB,SO,ZA,GS,SS,ES,LK,SD,SR,SJ,SE,CH,SY,TW,TJ,TZ" +
  ",TH,TL,TG,TK,TO,TT,TN,TR,TM,TC,TV,UG,UA,AE,GB,US,UM,UY,UZ,VU,VE,VN,VG,VI,WF,EH,YE,ZM,ZW"
).split(',');

const CONTINENT_CODE_GROUPS = {
  Africa: "DZ AO BJ BW BF BI CM CV CF TD KM CG CD CI DJ EG GQ ER SZ ET GA GM GH GN GW KE LS LR LY MG MW ML MR MU YT MA MZ NA NE NG RE RW SH ST SN SC SL SO ZA SS SD TZ TG TN UG EH ZM ZW".split(' '),
  Antarctica: "AQ BV TF HM GS".split(' '),
  Asia: "AF AM AZ BH BD BT IO BN KH CN CX CC CY GE HK IN ID IR IQ IL JP JO KZ KP KR KW KG LA LB MO MY MV MN MM NP OM PK PS PH QA SA SG LK SY TW TJ TH TL TR TM AE UZ VN YE".split(' '),
  Europe: "AX AL AD AT BY BE BA BG HR CZ DK EE FO FI FR DE GI GR GG HU IS IE IM IT JE LV LI LT LU MT MD MC ME NL MK NO PL PT RO RU SM RS SK SI ES SJ SE CH UA GB VA".split(' '),
  NorthAmerica: "AI AG AW BS BB BZ BM BQ KY CR CU CW DM DO SV GL GD GP GT HT HN JM MQ MX MS NI PA PR BL KN LC MF PM VC SX TC TT US UM VG VI CA".split(' '),
  Oceania: "AS AU CK FJ PF GU KI MH FM NR NC NZ NU NF MP PW PG PN WS SB TK TO TV VU WF".split(' '),
  SouthAmerica: "AR BO BR CL CO EC FK GF GY PY PE SR UY VE".split(' ')
};

const COUNTRY_CONTINENT_MAP = Object.entries(CONTINENT_CODE_GROUPS).reduce((acc, [continentKey, codes]) => {
  const continentName = continentKey
    .replace('NorthAmerica', 'North America')
    .replace('SouthAmerica', 'South America');

  codes.forEach((code) => {
    acc[code] = continentName;
  });

  return acc;
}, {});

let COUNTRY_OPTIONS = [];
let COUNTRY_NAME_TO_META = {};

// Full list of countries (ISO 3166) with their continent, sorted by name.
function getCountryOptions() {
  if (COUNTRY_OPTIONS.length) return COUNTRY_OPTIONS;

  let displayNames = null;
  try {
    displayNames = typeof Intl !== 'undefined' && typeof Intl.DisplayNames === 'function'
      ? new Intl.DisplayNames(['en'], { type: 'region' })
      : null;
  } catch (error) {
    displayNames = null;
  }

  COUNTRY_OPTIONS = COUNTRY_ISO_CODES
    .map((code) => {
      let name = code;
      try { name = displayNames?.of(code) || code; } catch (error) { name = code; }
      return { code, name, continent: COUNTRY_CONTINENT_MAP[code] || '' };
    })
    .filter((item) => item.name)
    .filter((item, index, arr) => arr.findIndex((entry) => entry.name === item.name) === index)
    .sort((a, b) => a.name.localeCompare(b.name));

  COUNTRY_NAME_TO_META = COUNTRY_OPTIONS.reduce((acc, item) => {
    acc[item.name] = item;
    acc[item.name.toLowerCase()] = item;
    return acc;
  }, {});

  return COUNTRY_OPTIONS;
}

function findCountryMeta(value) {
  const name = String(value || '').trim();
  if (!name) return null;
  getCountryOptions();
  return COUNTRY_NAME_TO_META[name] || COUNTRY_NAME_TO_META[name.toLowerCase()] || null;
}

// <option> list for a country <select>. A saved value that is not in the list
// (older free-text profiles, e.g. "NZ") is kept as the first option so it is not lost.
function countryOptionsHtml(selected = '', placeholder = 'Select your country') {
  const options = getCountryOptions();
  const selectedMeta = findCountryMeta(selected);
  const selectedName = selectedMeta?.name || '';
  const legacy = String(selected || '').trim() && !selectedMeta ? String(selected).trim() : '';

  return `<option value="">${safeHtml(placeholder)}</option>`
    + (legacy ? `<option value="${safeHtml(legacy)}" data-continent="" selected>${safeHtml(legacy)}</option>` : '')
    + options.map((item) => `<option value="${safeHtml(item.name)}" data-code="${safeHtml(item.code)}" data-continent="${safeHtml(item.continent)}"${item.name === selectedName ? ' selected' : ''}>${safeHtml(item.name)}</option>`).join('');
}

// Fills a country <select> and keeps a read-only continent field in sync with it.
function setupCountryContinentFields(countrySelect, continentInput, selected = '') {
  if (!countrySelect) return;
  countrySelect.innerHTML = countryOptionsHtml(selected || countrySelect.value || '');
  const sync = () => {
    if (!continentInput) return;
    const option = countrySelect.selectedOptions?.[0];
    continentInput.value = option?.dataset?.continent || findCountryMeta(countrySelect.value)?.continent || '';
  };
  countrySelect.addEventListener('change', sync);
  sync();
}

function buildCountryDropdown() {
  const el = document.getElementById('projectCountry') || document.querySelector('[name="country"]');
  if (!el) return;

  const currentValue = el.value;
  const options = getCountryOptions();

  el.innerHTML =
    '<option value="">-- Select country --</option>' +
    options.map((item) => `
      <option value="${safeHtml(item.name)}" data-code="${safeHtml(item.code)}" data-continent="${safeHtml(item.continent)}">
        ${safeHtml(item.name)}
      </option>
    `).join('');

  if (currentValue && COUNTRY_NAME_TO_META[currentValue]) {
    el.value = currentValue;
  }
}

function normalizeCountryName(value) {
  return String(value || '').trim();
}

function detectContinentFromCountry(country) {
  const normalized = normalizeCountryName(country);
  if (!normalized) return '';

  return findCountryMeta(normalized)?.continent || '';
}

function fillContinentFromCountry() {
  const countryEl = document.getElementById('projectCountry') || document.querySelector('[name="country"]');
  const continentEl = document.getElementById('projectContinent') || document.querySelector('[name="continent"]');
  if (!countryEl || !continentEl) return;

  const selectedOption = countryEl.selectedOptions?.[0];
  const continent = selectedOption?.dataset?.continent || detectContinentFromCountry(countryEl.value);
  continentEl.value = continent || '';
}

function isStripeReadyForFinancialSupport() {
  return Boolean(currentUser?.stripe_account_id && currentUser?.stripe_charges_enabled);
}

function toggleFinancialFields() {
  const selected = Array.from(document.querySelectorAll('[name="help_types"], [name="category"]')).some(input => (input.checked || input.tagName === 'SELECT') && isFinancialType(input.value));
  const notice = $('#financialSupportNotice');
  if (notice) notice.classList.toggle('hide', !selected);
}

function syncAnonymousOption() {
  const input = $('#submitAnonymousOption');
  if (input) input.disabled = false;
}

function syncCampaignExpiry() {
  const enabled = Boolean($('#enableCampaignExpiry')?.checked);
  $('#campaignExpiryWrap')?.classList.toggle('hide', !enabled);
  const input = $('#campaignExpiryDate');
  if (input) {
    input.disabled = !enabled;
    input.required = enabled;
    if (!enabled) input.value = '';
  }
}

function parseProjectLinks(rawValue) {
  return String(rawValue || '')
    .split(/\n|,/) 
    .map(item => item.trim())
    .filter(Boolean);
}

function renderSubmitInfoIcons() {
  const infoEls = $all('[data-info]');
  infoEls.forEach((el) => {
    const text = el.getAttribute('data-info');
    if (!text) return;

    if (el.querySelector('.info-help')) return;

    const span = document.createElement('span');
    span.className = 'info-help';
    span.title = text;
    span.setAttribute('aria-label', text);
    span.textContent = 'ⓘ';
    span.style.marginLeft = '6px';
    span.style.cursor = 'help';
    span.style.color = 'var(--primary)';
    span.style.fontWeight = '700';
    el.appendChild(span);
  });
}

function setSubmitMinDate() {
  const expiryInput = $('#campaignExpiryDate') || $('[name="campaign_expiry_date"]');
  if (!expiryInput) return;

  const now = new Date();
  const yyyy = now.getFullYear();
  const mm = String(now.getMonth() + 1).padStart(2, '0');
  const dd = String(now.getDate()).padStart(2, '0');
  expiryInput.min = `${yyyy}-${mm}-${dd}`;
}


const PENDING_SUBMIT_REQUEST_KEY = 'christhelper.pendingSubmitRequest';

function getSubmitRequestPayload(form) {
  const fd = new FormData(form);
  const payload = Object.fromEntries(fd);

  payload.is_online = fd.get('is_online') === 'on';
  payload.is_anonymous = fd.get('is_anonymous') === 'on';
  payload.responses_public = fd.get('responses_public') !== null;
  payload.help_types = fd.getAll('help_types').filter(value => !isFinancialType(value));
  payload.needs_financial_support = false;
  payload.category = payload.category || 'Other';
  payload.campaign_expiry_date = fd.get('campaign_expiry_date') || '';
  payload.project_links = parseProjectLinks(payload.project_links);
  payload.continent = payload.continent || detectContinentFromCountry(payload.country);
  payload.summary = payload.description || payload.summary || '';
  delete payload.why_it_matters;

  if (payload.needs_financial_support) {
    payload.funding_goal_currency = 'USD';
    payload.is_anonymous = false;
  } else {
    payload.funding_goal = payload.funding_goal || 0;
    payload.funding_goal_currency = '';
  }

  return payload;
}

function savePendingSubmitRequest(payload) {
  localStorage.setItem(PENDING_SUBMIT_REQUEST_KEY, JSON.stringify({
    payload,
    saved_at: new Date().toISOString()
  }));
}

function getPendingSubmitRequest() {
  try {
    return JSON.parse(localStorage.getItem(PENDING_SUBMIT_REQUEST_KEY) || 'null');
  } catch (error) {
    return null;
  }
}

function clearPendingSubmitRequest() {
  localStorage.removeItem(PENDING_SUBMIT_REQUEST_KEY);
}

function showSubmitAuthModal(payload) {
  savePendingSubmitRequest(payload);
  const modal = $('#submitAuthModal');
  if (!modal) {
    alert('Please sign up or log in to submit your request. Your request details were saved in this browser.');
    window.location.href = appPath('login.html?next=submit');
    return;
  }

  modal.classList.remove('hide');
  const signup = $('#submitAuthSignup');
  const login = $('#submitAuthLogin');
  if (signup) signup.href = appPath('register.html?next=submit');
  if (login) login.href = appPath('login.html?next=submit');
}

function initSubmitAuthModal() {
  const modal = $('#submitAuthModal');
  if (!modal) return;
  modal.querySelectorAll('[data-submit-auth-close]').forEach((el) => {
    el.addEventListener('click', () => modal.classList.add('hide'));
  });
}

function validateSubmitPayloadBeforePost(payload) {
  // Also normalize drafts saved before platform payments were disabled.
  payload.help_types = (payload.help_types || []).filter(value => !isFinancialType(value));
  payload.needs_financial_support = false;
  payload.funding_goal = 0;
  payload.funding_goal_currency = '';
  payload.category = payload.category || 'Other';
  return true;
}

// ---- Submit lock: prevents duplicate requests from double/multiple clicks ----
let submitRequestInFlight = false;

function setSubmitRequestLocked(locked) {
  submitRequestInFlight = locked;
  const btn = $('#submitRequestBtn');
  const form = $('#submitProjectForm');
  if (form) form.setAttribute('aria-busy', locked ? 'true' : 'false');
  if (!btn) return;
  if (!btn.dataset.originalHtml) btn.dataset.originalHtml = btn.innerHTML;
  btn.disabled = locked;
  btn.classList.toggle('is-submitting', locked);
  btn.setAttribute('aria-disabled', locked ? 'true' : 'false');
  btn.innerHTML = locked
    ? '<span class="sm-submit__spinner" aria-hidden="true"></span> Submitting…'
    : btn.dataset.originalHtml;
}

async function submitRequestPayload(payload, form = null) {
  if (!validateSubmitPayloadBeforePost(payload)) return;

  const data = await api('/projects', { method: 'POST', body: JSON.stringify(payload) });
  trackEvent('project_created', {
    category: payload.category || '',
    country: payload.country || '',
    is_online: Boolean(payload.is_online),
    needs_financial_support: Boolean(payload.needs_financial_support),
    help_types: Array.isArray(payload.help_types) ? payload.help_types.join(',') : '',
    page_path: window.location.pathname
  });

  clearPendingSubmitRequest();
  alert(payload.needs_financial_support
    ? 'Request submitted successfully. Your financial request is waiting for admin review.'
    : 'Request submitted successfully.');

  if (form) {
    form.reset();
    syncCampaignExpiry();
    buildCountryDropdown();
    fillContinentFromCountry();
    toggleFinancialFields();
  }

  const projectId = data?.id || data?.project?.id;
  window.location.href = appPath(projectId ? `project.html?id=${encodeURIComponent(projectId)}` : 'profile.html');
}

async function resumePendingSubmitRequestIfNeeded() {
  const params = new URLSearchParams(window.location.search);
  if (params.get('resume') !== '1') return;
  if (!token) return;

  const pending = getPendingSubmitRequest();
  if (!pending?.payload) return;
  if (submitRequestInFlight) return;

  setSubmitRequestLocked(true);
  try {
    await submitRequestPayload(pending.payload);
    // Success: stay locked while the browser redirects.
  } catch (error) {
    setSubmitRequestLocked(false);
    alert(error.message);
  }
}

function handleSubmitProject() {
  const form = $('#submitProjectForm');
  if (!form) return;

  buildCountryDropdown();
  renderSubmitInfoIcons();
  fillContinentFromCountry();
  toggleFinancialFields();
  setSubmitMinDate();
  syncCampaignExpiry();
  $('#enableCampaignExpiry')?.addEventListener('change', syncCampaignExpiry);
  loadAllProjectsForSubmitPage();
  form.querySelector('[name="category"]')?.addEventListener('change', toggleFinancialFields);

  const countryEl = $('#projectCountry') || $('[name="country"]');
  countryEl?.addEventListener('change', fillContinentFromCountry);
  countryEl?.addEventListener('blur', fillContinentFromCountry);

  Array.from(document.querySelectorAll('input[name="help_types"]')).forEach((el) => {
    el.addEventListener('change', toggleFinancialFields);
  });

  initSubmitAuthModal();

  // If the user comes back with the browser Back button, the page may be restored
  // from cache with the button still locked — unlock it so they can submit a new request.
  window.addEventListener('pageshow', (event) => {
    if (event.persisted) setSubmitRequestLocked(false);
  });

  resumePendingSubmitRequestIfNeeded();

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    // Lock: ignore any further clicks / Enter presses while a submission is in progress.
    if (submitRequestInFlight) return;

    const payload = getSubmitRequestPayload(form);

    if (!token) {
      showSubmitAuthModal(payload);
      return;
    }

    setSubmitRequestLocked(true);
    try {
      await submitRequestPayload(payload, form);
      // Success: keep the button locked until the redirect finishes,
      // so the user cannot submit the same request again.
    } catch (error) {
      setSubmitRequestLocked(false);
      if (error.message.includes('Missing token')) {
        showSubmitAuthModal(payload);
        return;
      }
      alert(error.message);
    }
  });
}

// Platform donations are independent of disabled financial support for requests.
function handlePlatformDonation() {
  const form = $('#platformDonationForm');
  if (!form) return;

  // Quick-pick amount chips (Get Involved page)
  const amountInput = form.querySelector('[name="amount_platform"]');
  const chips = Array.from(form.querySelectorAll('[data-amount]'));
  const syncChips = () => {
    const value = Number(amountInput ? amountInput.value : 0);
    let matched = false;
    chips.forEach((chip) => {
      const chipValue = chip.dataset.amount;
      const isMatch = chipValue !== '' && Number(chipValue) === value;
      if (isMatch) matched = true;
      chip.classList.toggle('is-selected', isMatch);
      chip.setAttribute('aria-pressed', String(isMatch));
    });
    const other = chips.find((chip) => chip.dataset.amount === '');
    if (other && !matched && amountInput && amountInput.value !== '') {
      other.classList.add('is-selected');
      other.setAttribute('aria-pressed', 'true');
    }
  };
  chips.forEach((chip) => {
    chip.addEventListener('click', () => {
      if (!amountInput) return;
      if (chip.dataset.amount === '') {
        amountInput.value = '';
        chips.forEach((c) => { c.classList.toggle('is-selected', c === chip); c.setAttribute('aria-pressed', String(c === chip)); });
        amountInput.focus();
        return;
      }
      amountInput.value = chip.dataset.amount;
      syncChips();
    });
  });
  if (amountInput) amountInput.addEventListener('input', syncChips);

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (amountInput && !(Number(amountInput.value) >= 1)) {
      amountInput.setCustomValidity('Please enter an amount of at least NZ$1.');
      amountInput.reportValidity();
      amountInput.setCustomValidity('');
      return;
    }
    const emailInput = form.querySelector('[name="donor_email"]');
    if (emailInput && emailInput.value && !emailInput.checkValidity()) {
      emailInput.reportValidity();
      return;
    }
    const payload = Object.fromEntries(new FormData(form));
    try {
      trackEvent('platform_support_started', {
        currency: 'NZD',
        amount_platform: Number(payload.amount_platform || payload.amount || 0),
        page_path: window.location.pathname
      });
      trackEvent('payment_started', {
        flow_type: 'platform',
        currency: 'NZD',
        amount_platform: Number(payload.amount_platform || payload.amount || 0),
        page_path: window.location.pathname
      });
      const data = await api('/payments/platform-checkout', { method: 'POST', body: JSON.stringify(payload) });
      if (data.url) {
        window.location.href = data.url;
      } else {
        alert(data.message || 'Donation recorded in demo mode.');
      }
    } catch (error) {
      alert(error.message);
    }
  });
}

function getProfileFieldValue(source, ...keys) {
  for (const key of keys) {
    if (source && source[key] !== undefined && source[key] !== null) return source[key];
  }
  return '';
}


function renderStripeSummarySection(summary, options = {}) {
  const stripeConnected = Boolean(options.stripeConnected);
  const stripeReady = Boolean(options.stripeReady);

  if (!stripeConnected) {
    return `
      <section class="card panel">
        <h2>Stripe Earnings</h2>
        <p class="muted">Connect Stripe first to view your balance, recent transactions, and payouts.</p>
      </section>
    `;
  }

  if (!summary) {
    return `
      <section class="card panel">
        <h2>Stripe Earnings</h2>
        <p class="muted">${stripeReady ? 'Loading Stripe balance and recent activity...' : 'Finish Stripe onboarding to unlock your Stripe earnings view.'}</p>
        <div style="display:flex;gap:12px;flex-wrap:wrap;margin-top:16px;">
          <button class="btn" id="openStripeDashboardBtn" type="button">Open Stripe dashboard</button>
          <button class="btn-outline" id="refreshStripeSummaryBtn" type="button">Refresh earnings</button>
        </div>
      </section>
    `;
  }

  const balance = summary.balance || {};
  const account = summary.account || {};
  const local = summary.local_summary || {};
  const recentTransactions = Array.isArray(summary.recent_transactions) ? summary.recent_transactions : [];
  const payouts = Array.isArray(summary.payouts) ? summary.payouts : [];
  const recentDonations = Array.isArray(local.recent_donations) ? local.recent_donations : [];
  const currency = balance.currency || local.currency || account.default_currency || 'NZD';

  return `
    <section class="card panel">
      <h2>Stripe Earnings</h2>
      <p class="muted">This section shows your Stripe connected account balance plus recent donation records from ChristHelper.</p>

      <div class="stats-grid stripe-summary-grid">
        <div class="stat">
          <strong>${formatCurrencyByCode(balance.available || 0, currency)}</strong>
          <span class="muted">Available balance</span>
        </div>
        <div class="stat">
          <strong>${formatCurrencyByCode(balance.pending || 0, currency)}</strong>
          <span class="muted">Pending balance</span>
        </div>
        <div class="stat">
          <strong>${formatCurrencyByCode(local.total_received || 0, local.currency || currency)}</strong>
          <span class="muted">Received on ChristHelper</span>
        </div>
      </div>

      <div style="display:flex;gap:12px;flex-wrap:wrap;margin-top:16px;">
        <button class="btn" id="openStripeDashboardBtn" type="button">Open Stripe dashboard</button>
        <button class="btn-outline" id="refreshStripeSummaryBtn" type="button">Refresh earnings</button>
      </div>

      <div class="notice" style="margin-top:16px;">
        Stripe Express access uses a secure login link. Use the dashboard button whenever you want to open Stripe.
      </div>

      <div class="list" style="margin-top:16px;">
        <div class="item"><strong>Stripe account</strong>${safeHtml(account.id || 'Not connected')}</div>
        <div class="item"><strong>Charges enabled</strong>${account.charges_enabled ? 'Yes' : 'No'}</div>
        <div class="item"><strong>Payouts enabled</strong>${account.payouts_enabled ? 'Yes' : 'No'}</div>
      </div>

      <div class="table-wrap" style="margin-top:18px;">
        <h3 style="margin-bottom:10px;">Recent Stripe transactions</h3>
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Type</th>
              <th>Net</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            ${recentTransactions.length
              ? recentTransactions.map((item) => `
                <tr>
                  <td>${safeHtml(formatIsoDateTime(item.created))}</td>
                  <td>${safeHtml(item.description || item.type || 'Transaction')}</td>
                  <td>${safeHtml(formatCurrencyByCode(item.net || 0, item.currency || currency))}</td>
                  <td>${safeHtml(item.status || '-')}</td>
                </tr>
              `).join('')
              : '<tr><td colspan="4">No Stripe transactions found yet.</td></tr>'}
          </tbody>
        </table>
      </div>

      <div class="table-wrap" style="margin-top:18px;">
        <h3 style="margin-bottom:10px;">Recent payouts</h3>
        <table>
          <thead>
            <tr>
              <th>Created</th>
              <th>Arrival</th>
              <th>Amount</th>
              <th>Status</th>
            </tr>
          </thead>
          <tbody>
            ${payouts.length
              ? payouts.map((item) => `
                <tr>
                  <td>${safeHtml(formatIsoDateTime(item.created))}</td>
                  <td>${safeHtml(formatIsoDateTime(item.arrival_date))}</td>
                  <td>${safeHtml(formatCurrencyByCode(item.amount || 0, item.currency || currency))}</td>
                  <td>${safeHtml(item.status || '-')}</td>
                </tr>
              `).join('')
              : '<tr><td colspan="4">No payouts found yet.</td></tr>'}
          </tbody>
        </table>
      </div>

      <div class="table-wrap" style="margin-top:18px;">
        <h3 style="margin-bottom:10px;">Recent ChristHelper donations</h3>
        <table>
          <thead>
            <tr>
              <th>Date</th>
              <th>Donor</th>
              <th>Request amount</th>
              <th>Payment intent</th>
            </tr>
          </thead>
          <tbody>
            ${recentDonations.length
              ? recentDonations.map((item) => `
                <tr>
                  <td>${safeHtml(formatIsoDateTime(item.processed_at || item.created_at))}</td>
                  <td>${safeHtml(item.donor_name || 'Anonymous')}</td>
                  <td>${safeHtml(formatCurrencyByCode(item.amount_project || 0, item.currency || currency))}</td>
                  <td>${safeHtml(item.stripe_payment_intent_id || '-')}</td>
                </tr>
              `).join('')
              : '<tr><td colspan="4">No paid donations recorded yet.</td></tr>'}
          </tbody>
        </table>
      </div>
    </section>
  `;
}

async function openStripeDashboard() {
  if (!FINANCIAL_SUPPORT_ENABLED) return;
  try {
    const data = await api('/stripe/connect/dashboard-link');
    if (data?.url) {
      window.location.href = data.url;
      return;
    }
    alert('Unable to open Stripe dashboard.');
  } catch (error) {
    alert(error.message || 'Unable to open Stripe dashboard.');
  }
}

function normalizeProfilePreferences(user) {
  return {
    show_email_publicly: Boolean(user?.show_email_publicly),
    allow_financial_support: user?.allow_financial_support !== false,
    allow_prayer_requests: user?.allow_prayer_requests !== false,
    allow_replies: user?.allow_replies !== false,
    hide_archived_projects: Boolean(user?.hide_archived_projects),
    exclude_closed_projects: Boolean(user?.exclude_closed_projects),
    receive_engagement_emails: user?.receive_engagement_emails !== false
  };
}

function profileProjectStatus(project) {
  if (project.excluded || project.is_excluded) return 'excluded';
  if (project.archived || project.is_archived) return 'archived';
  if (project.status === 'draft') return 'draft';
  return 'active';
}

const PROFILE_STATUS_LABELS = { active: 'Active', draft: 'Draft', archived: 'Archived', excluded: 'Excluded' };

function renderProfileProjectList(projects, filter = 'all') {
  const list = $('#profileProjectsList');
  if (!list) return;

  const items = (projects || []).filter((project) => filter === 'all' || profileProjectStatus(project) === filter);

  if (!items.length) {
    list.innerHTML = `
      <div class="pf-empty">
        <span class="pf-empty-icon" aria-hidden="true">🕊️</span>
        <p>${filter === 'all' ? 'You have not shared a request yet.' : `No ${safeHtml((PROFILE_STATUS_LABELS[filter] || filter).toLowerCase())} requests.`}</p>
        ${filter === 'all' ? `<a class="btn" href="${appPath('submit.html')}">Share your first request</a>` : ''}
      </div>`;
    return;
  }

  list.innerHTML = items.map((project) => {
    const status = profileProjectStatus(project);
    const prayers = Number(project.prayer_count || 0);
    const replies = Number(project.reply_count || 0);
    const id = encodeURIComponent(project.id);
    const reviewLabel = project.needs_financial_support ? (project.admin_reviewed ? 'Reviewed' : 'Pending review') : 'Live';
    return `
      <article class="pf-request">
        <div class="pf-request-main">
          <div class="pf-request-top">
            <span class="pf-status pf-status--${safeHtml(status)}">${safeHtml(PROFILE_STATUS_LABELS[status] || status)}</span>
            ${status === 'active' ? `<span class="pf-request-review">${safeHtml(reviewLabel)}</span>` : ''}
            ${project.created_at ? `<span class="pf-request-date">${safeHtml(formatFriendlyDate(project.created_at))}</span>` : ''}
          </div>
          <h3><a href="${appPath(`project.html?id=${id}`)}">${safeHtml(project.title || 'Untitled request')}</a></h3>
          ${project.summary ? `<p>${safeHtml(project.summary)}</p>` : ''}
          <div class="pf-request-counts">
            <span><span aria-hidden="true">🙏</span> ${prayers} ${prayers === 1 ? 'prayer' : 'prayers'}</span>
            <span><span aria-hidden="true">💬</span> ${replies} ${replies === 1 ? 'reply' : 'replies'}</span>
          </div>
        </div>
        <div class="pf-request-actions">
          <a class="pf-btn" href="${appPath(`project.html?id=${id}`)}">View</a>
          ${status !== 'archived'
            ? `<button class="pf-btn" type="button" data-project-action="archive" data-project-id="${safeHtml(project.id)}">Archive</button>`
            : `<button class="pf-btn" type="button" data-project-action="restore" data-project-id="${safeHtml(project.id)}">Restore</button>`}
          ${status !== 'excluded'
            ? `<button class="pf-btn" type="button" data-project-action="exclude" data-project-id="${safeHtml(project.id)}" title="Hide from public listings">Exclude</button>`
            : `<button class="pf-btn" type="button" data-project-action="include" data-project-id="${safeHtml(project.id)}">Include</button>`}
        </div>
      </article>
    `;
  }).join('');
}

/* ----- small UI helpers for the profile page ----- */
function profileToast(message, tone = 'success') {
  let host = $('#pfToast');
  if (!host) {
    host = document.createElement('div');
    host.id = 'pfToast';
    host.className = 'pf-toast';
    host.setAttribute('role', 'status');
    host.setAttribute('aria-live', 'polite');
    document.body.appendChild(host);
  }
  host.textContent = message;
  host.dataset.tone = tone;
  host.classList.add('is-visible');
  clearTimeout(profileToast.timer);
  profileToast.timer = setTimeout(() => host.classList.remove('is-visible'), 2600);
}

function profileMemberSince(user) {
  if (!user?.created_at) return '';
  const date = new Date(user.created_at);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
}

function profileHeroAvatar(user) {
  const def = getAvatarDef(user?.avatar);
  return def
    ? avatarSvg(def.key, { title: `${def.name} avatar` })
    : `<span class="pf-hero-initials">${safeHtml(getInitials(user?.name || ''))}</span>`;
}

function profileAvatarCaption(user) {
  const def = getAvatarDef(user?.avatar);
  if (!def) return '<span class="muted">No avatar — your initials are shown.</span>';
  return `<strong>${safeHtml(def.name)}</strong> <span class="pf-dot" aria-hidden="true">·</span> <em>${safeHtml(def.note)}</em> <span class="pf-ref">${safeHtml(def.ref)}</span>`;
}

function renderAvatarPicker(user) {
  const current = getAvatarDef(user?.avatar)?.key || '';
  const tiles = CH_AVATARS.map((a) => `
    <label class="pf-avatar-option" title="${safeHtml(a.name)} — ${safeHtml(a.ref)}">
      <input type="radio" name="pfAvatar" value="${a.key}" ${current === a.key ? 'checked' : ''}>
      <span class="pf-avatar-tile">${avatarSvg(a.key)}</span>
      <span class="pf-avatar-name">${safeHtml(a.name)}</span>
    </label>`).join('');

  return `
    <div class="pf-avatar-grid" role="radiogroup" aria-label="Choose an avatar">
      <label class="pf-avatar-option" title="No avatar — show my initials">
        <input type="radio" name="pfAvatar" value="" ${current ? '' : 'checked'}>
        <span class="pf-avatar-tile pf-avatar-tile--none"><span>${safeHtml(getInitials(user?.name || ''))}</span></span>
        <span class="pf-avatar-name">No avatar</span>
      </label>
      ${tiles}
    </div>`;
}

const PROFILE_PREF_GROUPS = [
  {
    title: 'Privacy',
    items: [
      { id: 'showEmailPublicly', key: 'show_email_publicly', label: 'Show my email on my requests', hint: 'People can contact you directly.' },
      { id: 'hideArchivedProjects', key: 'hide_archived_projects', label: 'Hide archived requests', hint: 'Archived requests stay private to you.' },
      { id: 'excludeClosedProjects', key: 'exclude_closed_projects', label: 'Hide completed requests from listings', hint: 'Closed requests drop out of Explore.' }
    ]
  },
  {
    title: 'Community',
    items: [
      { id: 'allowPrayerRequests', key: 'allow_prayer_requests', label: 'Allow prayers and prayer counters', hint: 'Others can pray for your requests.' },
      { id: 'allowReplies', key: 'allow_replies', label: 'Allow replies and encouragement', hint: 'Others can leave public messages.' }
    ]
  },
  {
    title: 'Email',
    items: [
      { id: 'receiveEngagementEmails', key: 'receive_engagement_emails', label: 'Twice-weekly prayer request emails', hint: 'A short list of requests to pray for.' }
    ]
  }
];

function renderPreferenceToggles(prefs) {
  return PROFILE_PREF_GROUPS.map((group) => `
    <div class="pf-pref-group">
      <h3>${safeHtml(group.title)}</h3>
      ${group.items.map((item) => `
        <label class="pf-switch-row" for="${item.id}">
          <span class="pf-switch-text">
            <span class="pf-switch-label">${safeHtml(item.label)}</span>
            <span class="pf-switch-hint">${safeHtml(item.hint)}</span>
          </span>
          <span class="pf-switch">
            <input type="checkbox" role="switch" id="${item.id}" data-pref-key="${item.key}" ${prefs[item.key] ? 'checked' : ''}>
            <span class="pf-switch-track" aria-hidden="true"></span>
          </span>
        </label>`).join('')}
    </div>`).join('');
}

function attachProfileProjectActions(onChanged) {
  const paths = { archive: 'archive', restore: 'restore', exclude: 'exclude', include: 'include' };
  const messages = { archive: 'Request archived.', restore: 'Request restored.', exclude: 'Request hidden from listings.', include: 'Request back in listings.' };

  $all('[data-project-action]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const id = btn.getAttribute('data-project-id');
      const action = btn.getAttribute('data-project-action');
      if (!id || !paths[action]) return;

      btn.disabled = true;
      try {
        await api(`/projects/${encodeURIComponent(id)}/${paths[action]}`, { method: 'POST', body: '{}' });
        profileToast(messages[action]);
        await onChanged?.();
      } catch (error) {
        btn.disabled = false;
        profileToast(error.message || 'That did not work. Please try again.', 'error');
      }
    });
  });
}

async function handleProfilePage() {
  const root = $('#profilePage');
  if (!root) return;

  if (!token) {
    root.innerHTML = `
      <section class="pf-card pf-signin">
        <span class="pf-empty-icon" aria-hidden="true">🕊️</span>
        <h1>Your profile</h1>
        <p class="muted">Sign in to manage your details, avatar and requests.</p>
        <a class="btn" href="${appPath('login.html')}">Sign in</a>
      </section>`;
    return;
  }

  root.innerHTML = `
    <div class="pf pf-loading" aria-busy="true">
      <section class="pf-hero"><span class="pf-hero-avatar pf-skel"></span><div class="pf-hero-text"><span class="pf-skel pf-skel-line"></span><span class="pf-skel pf-skel-line short"></span></div></section>
    </div>`;

  let user;
  let projects;
  try {
    ({ user, projects = [] } = await api('/profile'));
  } catch (error) {
    root.innerHTML = `<section class="pf-card"><p>${safeHtml(error.message || 'Unable to load your profile.')}</p></section>`;
    return;
  }

  setStoredAuth(token, user);
  setAuthUi();

  const prefs = normalizeProfilePreferences(user);
  const countsFor = (list) => ({
    all: list.length,
    active: list.filter((p) => profileProjectStatus(p) === 'active').length,
    draft: list.filter((p) => profileProjectStatus(p) === 'draft').length,
    archived: list.filter((p) => profileProjectStatus(p) === 'archived').length,
    excluded: list.filter((p) => profileProjectStatus(p) === 'excluded').length
  });
  const totals = (list) => list.reduce((acc, p) => {
    acc.prayers += Number(p.prayer_count || 0);
    acc.replies += Number(p.reply_count || 0);
    return acc;
  }, { prayers: 0, replies: 0 });

  const t = totals(projects);
  const since = profileMemberSince(user);
  const meta = [
    user.country ? `<span><span aria-hidden="true">📍</span> ${safeHtml(user.country)}</span>` : '',
    user.organization_name ? `<span><span aria-hidden="true">⛪</span> ${safeHtml(user.organization_name)}</span>` : '',
    since ? `<span>Member since ${safeHtml(since)}</span>` : ''
  ].filter(Boolean).join('');

  root.innerHTML = `
    <div class="pf">
      <section class="pf-hero">
        <a class="pf-hero-avatar" href="#pf-avatar" aria-label="Change your avatar" data-pf-hero-avatar>
          ${profileHeroAvatar(user)}
          <span class="pf-hero-avatar-edit" aria-hidden="true">✎</span>
        </a>
        <div class="pf-hero-text">
          <span class="pf-eyebrow">My profile</span>
          <h1 data-pf-hero-name>${safeHtml(user.name || 'Friend')}</h1>
          <p class="pf-hero-email">${safeHtml(user.email || '')}${user.email_verified ? ' <span class="pf-verified" title="Email verified">✓ Verified</span>' : ''}</p>
          ${meta ? `<div class="pf-hero-meta">${meta}</div>` : ''}
        </div>
        <dl class="pf-stats">
          <div><dt>Requests</dt><dd data-pf-stat="requests">${projects.length}</dd></div>
          <div><dt>Prayers received</dt><dd data-pf-stat="prayers">${t.prayers}</dd></div>
          <div><dt>Replies received</dt><dd data-pf-stat="replies">${t.replies}</dd></div>
        </dl>
      </section>

      <nav class="pf-tabs" aria-label="Profile sections">
        <a href="#pf-details">Details</a>
        <a href="#pf-avatar">Avatar</a>
        <a href="#pf-preferences">Preferences</a>
        <a href="#pf-requests">My requests</a>
        <a href="#pf-account">Account</a>
        ${isVerifiedAdmin() ? `<a href="${appPath('admin.html')}" class="pf-tab-admin">Admin</a>` : ''}
      </nav>

      <div class="pf-grid">
        <section class="pf-card" id="pf-details" aria-labelledby="pfDetailsTitle">
          <header class="pf-card-head">
            <h2 id="pfDetailsTitle">Personal details</h2>
            <p>How you appear to others on ChristHelper.</p>
          </header>
          <form id="pfDetailsForm" class="pf-form" novalidate>
            <label class="pf-field">
              <span>Name</span>
              <input type="text" id="profileName" value="${safeHtml(getProfileFieldValue(user, 'name'))}" placeholder="Your full name" autocomplete="name" required>
            </label>
            <label class="pf-field">
              <span>Email</span>
              <input type="email" id="profileEmail" value="${safeHtml(getProfileFieldValue(user, 'email'))}" placeholder="you@example.com" autocomplete="email" required>
            </label>
            <div class="pf-form-row">
              <label class="pf-field">
                <span>Country</span>
                <select id="profileCountry" autocomplete="country-name"></select>
              </label>
              <label class="pf-field">
                <span>Continent</span>
                <input type="text" id="profileContinent" readonly tabindex="-1" placeholder="Filled in automatically">
              </label>
            </div>
            <p class="pf-field-hint">Your country is shown next to your prayers and replies, never when you pray anonymously.</p>
            <label class="pf-field">
              <span>Church / organisation <em>optional</em></span>
              <input type="text" id="profileOrganisation" value="${safeHtml(getProfileFieldValue(user, 'organization_name', 'organisation_name', 'church_name'))}" placeholder="e.g. St Paul's Church" autocomplete="organization">
            </label>
            <div class="pf-form-actions">
              <button class="btn" id="saveProfileBtn" type="submit" disabled>Save changes</button>
              <span class="pf-save-state" data-pf-details-state></span>
            </div>
          </form>
        </section>

        <section class="pf-card" id="pf-avatar" aria-labelledby="pfAvatarTitle">
          <header class="pf-card-head">
            <h2 id="pfAvatarTitle">Your avatar</h2>
            <p>Pick a symbol from Scripture. It appears quietly next to your prayers and replies — never when you pray anonymously.</p>
          </header>
          <div class="pf-avatar-current">
            <span class="pf-avatar-preview" data-pf-avatar-preview>${profileHeroAvatar(user)}</span>
            <p data-pf-avatar-caption>${profileAvatarCaption(user)}</p>
          </div>
          ${renderAvatarPicker(user)}
        </section>

        <section class="pf-card pf-card--wide" id="pf-preferences" aria-labelledby="pfPrefsTitle">
          <header class="pf-card-head">
            <h2 id="pfPrefsTitle">Preferences</h2>
            <p>Changes save automatically.</p>
          </header>
          <div class="pf-prefs">${renderPreferenceToggles(prefs)}</div>
        </section>

        <section class="pf-card pf-card--wide" id="pf-requests" aria-labelledby="pfRequestsTitle">
          <header class="pf-card-head pf-card-head--row">
            <div>
              <h2 id="pfRequestsTitle">My requests</h2>
              <p>Requests you have shared on ChristHelper.</p>
            </div>
            <a class="btn" href="${appPath('submit.html')}">+ New request</a>
          </header>
          <div class="pf-segment" role="tablist" aria-label="Filter requests" data-pf-filters></div>
          <div id="profileProjectsList" class="pf-request-list"></div>
        </section>

        <section class="pf-card pf-card--wide" id="pf-account" aria-labelledby="pfAccountTitle">
          <header class="pf-card-head">
            <h2 id="pfAccountTitle">Account</h2>
            <p>Security and your data.</p>
          </header>
          <div class="pf-account-list">
            <div class="pf-account-row">
              <div><strong>Password</strong><span>We will email you a code to set a new password.</span></div>
              <button class="pf-btn" id="changePasswordBtn" type="button">Change password</button>
            </div>
            <div class="pf-account-row">
              <div><strong>Your data</strong><span>Download your profile, requests and responses as a JSON file.</span></div>
              <button class="pf-btn" id="downloadDataBtn" type="button">Download my data</button>
            </div>
            <div class="pf-account-row pf-account-row--danger">
              <div><strong>Deactivate account</strong><span>Your requests are archived and you are signed out.</span></div>
              <button class="pf-btn pf-btn--danger" id="deactivateAccountBtn" type="button">Deactivate</button>
            </div>
          </div>
        </section>
      </div>
    </div>
  `;

  /* ----- details form ----- */
  setupCountryContinentFields($('#profileCountry'), $('#profileContinent'), getProfileFieldValue(user, 'country'));
  if (!$('#profileContinent')?.value && user?.continent) $('#profileContinent').value = user.continent;

  const detailsForm = $('#pfDetailsForm');
  const saveBtn = $('#saveProfileBtn');
  const detailsState = root.querySelector('[data-pf-details-state]');
  const readDetails = () => ({
    name: $('#profileName')?.value?.trim() || '',
    email: $('#profileEmail')?.value?.trim() || '',
    country: $('#profileCountry')?.value?.trim() || '',
    continent: $('#profileContinent')?.value?.trim() || '',
    organization_name: $('#profileOrganisation')?.value?.trim() || ''
  });
  let savedDetails = JSON.stringify(readDetails());
  const syncDirty = () => {
    const dirty = JSON.stringify(readDetails()) !== savedDetails;
    saveBtn.disabled = !dirty;
    if (dirty) detailsState.textContent = 'Unsaved changes';
    else if (detailsState.textContent === 'Unsaved changes') detailsState.textContent = '';
  };
  detailsForm.addEventListener('input', syncDirty);
  detailsForm.addEventListener('change', () => setTimeout(syncDirty, 0));

  detailsForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    const payload = readDetails();
    if (!payload.name) { profileToast('Please enter your name.', 'error'); $('#profileName')?.focus(); return; }
    if (!/^\S+@\S+\.\S+$/.test(payload.email)) { profileToast('Please enter a valid email.', 'error'); $('#profileEmail')?.focus(); return; }

    saveBtn.disabled = true;
    detailsState.textContent = 'Saving…';
    try {
      const data = await api('/profile/update', { method: 'POST', body: JSON.stringify(payload) });
      if (data?.user) {
        user = data.user;
        setStoredAuth(token, data.user);
        setAuthUi();
      }
      savedDetails = JSON.stringify(readDetails());
      detailsState.textContent = 'Saved';
      root.querySelector('[data-pf-hero-name]').textContent = user.name || 'Friend';
      profileToast('Profile updated.');
    } catch (error) {
      detailsState.textContent = '';
      saveBtn.disabled = false;
      profileToast(error.message || 'Could not save your profile.', 'error');
    }
  });

  /* ----- avatar picker ----- */
  const applyAvatarPreview = (nextUser) => {
    const heroAvatar = root.querySelector('[data-pf-hero-avatar]');
    heroAvatar.innerHTML = `${profileHeroAvatar(nextUser)}<span class="pf-hero-avatar-edit" aria-hidden="true">✎</span>`;
    root.querySelector('[data-pf-avatar-preview]').innerHTML = profileHeroAvatar(nextUser);
    root.querySelector('[data-pf-avatar-caption]').innerHTML = profileAvatarCaption(nextUser);
  };

  $all('input[name="pfAvatar"]').forEach((input) => {
    input.addEventListener('change', async () => {
      const previous = user.avatar || '';
      const avatar = input.value;
      applyAvatarPreview({ ...user, avatar });
      try {
        const data = await api('/profile/avatar', { method: 'POST', body: JSON.stringify({ avatar }) });
        user = data?.user || { ...user, avatar };
        setStoredAuth(token, user);
        setAuthUi();
        profileToast(avatar ? `${getAvatarDef(avatar)?.name || 'Avatar'} chosen.` : 'Avatar removed.');
      } catch (error) {
        applyAvatarPreview({ ...user, avatar: previous });
        const prevInput = root.querySelector(`input[name="pfAvatar"][value="${previous}"]`);
        if (prevInput) prevInput.checked = true;
        profileToast(error.message || 'Could not update your avatar.', 'error');
      }
    });
  });

  /* ----- preferences (auto-save) ----- */
  $all('[data-pref-key]').forEach((input) => {
    input.addEventListener('change', async () => {
      const key = input.getAttribute('data-pref-key');
      const value = input.checked;
      input.disabled = true;
      try {
        const data = await api('/profile/preferences', { method: 'POST', body: JSON.stringify({ [key]: value }) });
        if (data?.user) {
          user = data.user;
          setStoredAuth(token, data.user);
        }
        profileToast('Preference saved.');
      } catch (error) {
        input.checked = !value;
        profileToast(error.message || 'Could not save that preference.', 'error');
      } finally {
        input.disabled = false;
      }
    });
  });

  /* ----- requests ----- */
  let activeProjectFilter = 'all';
  const filterHost = root.querySelector('[data-pf-filters]');
  const renderRequests = () => {
    const counts = countsFor(projects);
    filterHost.innerHTML = ['all', 'active', 'draft', 'archived', 'excluded'].map((key) => `
      <button type="button" role="tab" aria-selected="${key === activeProjectFilter}" class="${key === activeProjectFilter ? 'is-active' : ''}" data-project-filter="${key}">
        ${key === 'all' ? 'All' : safeHtml(PROFILE_STATUS_LABELS[key])}<span class="pf-count">${counts[key]}</span>
      </button>`).join('');
    filterHost.querySelectorAll('[data-project-filter]').forEach((btn) => {
      btn.addEventListener('click', () => {
        activeProjectFilter = btn.getAttribute('data-project-filter') || 'all';
        renderRequests();
      });
    });
    renderProfileProjectList(projects, activeProjectFilter);
    attachProfileProjectActions(async () => {
      const data = await api('/profile');
      projects = data.projects || [];
      const next = totals(projects);
      root.querySelector('[data-pf-stat="requests"]').textContent = projects.length;
      root.querySelector('[data-pf-stat="prayers"]').textContent = next.prayers;
      root.querySelector('[data-pf-stat="replies"]').textContent = next.replies;
      renderRequests();
    });
  };
  renderRequests();

  /* ----- account ----- */
  $('#downloadDataBtn')?.addEventListener('click', async (event) => {
    const btn = event.currentTarget;
    btn.disabled = true;
    try {
      const data = await api('/profile/export');
      if (data?.url) {
        window.location.href = data.url;
        return;
      }
      const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = `christhelper-my-data-${new Date().toISOString().slice(0, 10)}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 1000);
      profileToast('Your data is downloading.');
    } catch (error) {
      profileToast(error.message || 'Could not export your data.', 'error');
    } finally {
      btn.disabled = false;
    }
  });

  $('#changePasswordBtn')?.addEventListener('click', async (event) => {
    const email = user?.email || '';
    if (!email) return;
    if (!window.confirm(`We will email a reset code to ${email}. Continue?`)) return;
    const btn = event.currentTarget;
    btn.disabled = true;
    try {
      await api('/auth/forgot-password', { method: 'POST', body: JSON.stringify({ email }) });
      window.location.href = appPath(`reset-password.html?email=${encodeURIComponent(email)}&sent=1`);
    } catch (error) {
      btn.disabled = false;
      profileToast(error.message || 'Could not send the reset code.', 'error');
    }
  });

  $('#deactivateAccountBtn')?.addEventListener('click', async () => {
    const ok = window.confirm('Deactivate your account? Your requests will be archived and you will be signed out.');
    if (!ok) return;
    try {
      await api('/profile/deactivate', { method: 'POST', body: JSON.stringify({}) });
      logout();
    } catch (error) {
      profileToast(error.message || 'Could not deactivate your account.', 'error');
    }
  });
}


function handleFeedbackForm() {
  const form = $('#feedbackForm');
  if (!form) return;

  const statusEl = $('#feedbackStatus');
  const submitBtn = $('#feedbackSubmitBtn');
  const params = new URLSearchParams(window.location.search);
  const requestIdInput = form.querySelector('[name="request_id"]');
  if (requestIdInput && params.get('request_id')) requestIdInput.value = params.get('request_id');

  if (currentUser) {
    const nameInput = form.querySelector('[name="name"]');
    const emailInput = form.querySelector('[name="email"]');
    if (nameInput && !nameInput.value) nameInput.value = currentUser.name || '';
    if (emailInput && !emailInput.value) emailInput.value = currentUser.email || '';
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submitBtn) submitBtn.disabled = true;
    if (statusEl) {
      statusEl.textContent = 'Sending...';
      statusEl.classList.remove('is-success', 'is-error');
    }

    const formData = new FormData(form);
    const payload = {
      name: String(formData.get('name') || '').trim(),
      email: String(formData.get('email') || '').trim(),
      type: String(formData.get('type') || 'Other').trim(),
      message: String(formData.get('message') || '').trim(),
      request_id: String(formData.get('request_id') || '').trim()
    };

    try {
      const data = await api('/feedback', {
        method: 'POST',
        body: JSON.stringify(payload)
      });
      form.reset();
      if (statusEl) {
        statusEl.textContent = data.message || 'Thanks! Your feedback has been sent.';
        statusEl.classList.remove('is-error');
        statusEl.classList.add('is-success');
      }
      trackEvent('feedback_submitted', { feedback_type: payload.type, has_request_id: Boolean(payload.request_id) });
    } catch (error) {
      if (statusEl) {
        statusEl.textContent = error.message || 'Unable to send feedback.';
        statusEl.classList.remove('is-success');
        statusEl.classList.add('is-error');
      }
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });
}


function handleVolunteerForm() {
  const form = $('#volunteerForm');
  if (!form) return;

  const statusEl = $('#volunteerStatus');
  const submitBtn = $('#volunteerSubmitBtn');
  const setStatus = (text, state) => {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.classList.toggle('is-success', state === 'success');
    statusEl.classList.toggle('is-error', state === 'error');
  };

  if (currentUser) {
    const nameInput = form.querySelector('[name="name"]');
    const emailInput = form.querySelector('[name="email"]');
    const countryInput = form.querySelector('[name="country"]');
    if (nameInput && !nameInput.value) nameInput.value = currentUser.name || '';
    if (emailInput && !emailInput.value) emailInput.value = currentUser.email || '';
    if (countryInput && !countryInput.value) countryInput.value = currentUser.country || '';
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (!form.checkValidity()) {
      form.reportValidity();
      return;
    }

    const formData = new FormData(form);
    const areas = formData.getAll('areas').map((v) => String(v).trim()).filter(Boolean);
    const country = String(formData.get('country') || '').trim();
    const availability = String(formData.get('availability') || '').trim();
    const about = String(formData.get('about') || '').trim();

    const message = [
      'VOLUNTEER APPLICATION',
      `Areas of interest: ${areas.length ? areas.join(', ') : 'Not specified'}`,
      `Availability: ${availability || 'Not specified'}`,
      `Country: ${country || 'Not specified'}`,
      '',
      'About:',
      about
    ].join('\n');

    const payload = {
      name: String(formData.get('name') || '').trim(),
      email: String(formData.get('email') || '').trim(),
      type: 'Volunteer Application',
      message,
      request_id: ''
    };

    if (submitBtn) submitBtn.disabled = true;
    setStatus('Sending...', '');

    try {
      await api('/feedback', { method: 'POST', body: JSON.stringify(payload) });
      form.reset();
      setStatus('Thank you for offering to serve! We will be in touch by email soon.', 'success');
      trackEvent('volunteer_application_submitted', { areas_count: areas.length, availability });
    } catch (error) {
      setStatus(error.message || 'Unable to send your application. Please try again.', 'error');
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  });
}

function initFooterYear() {
  const year = String(new Date().getFullYear());
  document.querySelectorAll('[data-year]').forEach((el) => { el.textContent = year; });
}


let adminProjectsCache = [];
let adminDonationsCache = [];
let adminUsersCache = [];
let adminFeedbackCache = [];

function getAdminFundingStatus(project) {
  if (!project?.needs_financial_support) return 'Not applied';
  if (project?.financial_denied) return 'Denied';
  if (project?.funding_approved) return 'Approved';
  return 'Pending';
}

function getAdminProjectStatusBadge(project) {
  const status = String(project?.status || 'active');
  if (status === 'cancelled') return '<span class="badge alert">Cancelled</span>';
  if (status === 'archived') return '<span class="badge warn">Archived</span>';
  if (status === 'inactive') return '<span class="badge warn">Inactive</span>';
  return '<span class="badge good">Active</span>';
}

function getAdminReviewedBadge(project) {
  if (!project?.needs_financial_support) return '<span class="badge good">Not required</span>';
  return project?.admin_reviewed
    ? '<span class="badge good">Reviewed</span>'
    : '<span class="badge warn">Pending</span>';
}

function getAdminFundingBadge(project) {
  const status = getAdminFundingStatus(project);
  if (status === 'Approved') return '<span class="badge good">Approved</span>';
  if (status === 'Denied') return '<span class="badge alert">Denied</span>';
  if (status === 'Not applied') return '<span class="badge">Not applied</span>';
  return '<span class="badge warn">Pending</span>';
}

function matchesAdminFilters(project) {
  const title = ($('#adminFilterTitle')?.value || '').trim().toLowerCase();
  const requester = ($('#adminFilterRequester')?.value || '').trim().toLowerCase();
  const status = $('#adminFilterStatus')?.value || '';
  const financial = $('#adminFilterFinancial')?.value || '';
  const fundingStatus = $('#adminFilterFundingStatus')?.value || '';
  const reviewed = $('#adminFilterReviewed')?.value || '';

  if (title && !String(project.title || '').toLowerCase().includes(title)) return false;
  if (requester && !(`${String(project.requester_name || '')} ${String(project.organization_name || '')}`.toLowerCase()).includes(requester)) return false;
  if (status && String(project.status || 'active') !== status) return false;
  if (financial === 'yes' && !project.needs_financial_support) return false;
  if (financial === 'no' && project.needs_financial_support) return false;

  const normalizedFundingStatus = getAdminFundingStatus(project).toLowerCase().replace(/\s+/g, '_');
  if (fundingStatus && normalizedFundingStatus !== fundingStatus) return false;

  if (reviewed === 'yes' && !(project.needs_financial_support ? project.admin_reviewed : true)) return false;
  if (reviewed === 'no' && (project.needs_financial_support ? project.admin_reviewed : true)) return false;

  return true;
}

function formatAdminYesNo(value) {
  return value ? 'Yes' : 'No';
}

function adminDetailItem(label, value, options = {}) {
  const isFull = options.full ? ' full' : '';
  const renderedValue = value === undefined || value === null || String(value).trim() === '' ? '-' : value;
  return `
    <div class="admin-detail-item${isFull}">
      <span class="admin-detail-label">${safeHtml(label)}</span>
      <div class="admin-detail-value">${options.html ? renderedValue : safeHtml(renderedValue)}</div>
    </div>
  `;
}

function getAdminProjectById(id) {
  return (adminProjectsCache || []).find((project) => String(project.id) === String(id));
}

function renderAdminProjectDetails(project) {
  if (!project) return '<p>Request not found.</p>';
  const fundingGoal = project.funding_goal || project.goal_amount || project.target_amount || project.amount_needed;
  const createdBy = project.created_by || project.user_id || '';
  const publicUrl = `${window.location.origin}/project.html?id=${encodeURIComponent(project.id)}`;

  return `
    <div class="admin-detail-grid">
      ${adminDetailItem('ID', project.id)}
      ${adminDetailItem('Created', formatIsoDateTime(project.created_at))}
      ${adminDetailItem('Title', project.title, { full: true })}
      ${adminDetailItem('Requester / organization', project.organization_name || project.requester_name || '-')}
      ${adminDetailItem('Created by user ID', createdBy)}
      ${adminDetailItem('Country', project.country)}
      ${adminDetailItem('Continent', project.continent)}
      ${adminDetailItem('Category', project.category)}
      ${adminDetailItem('Help type', project.help_type || project.support_type || project.type)}
      ${adminDetailItem('Status', getAdminProjectStatusBadge(project), { html: true })}
      ${adminDetailItem('Reviewed', getAdminReviewedBadge(project), { html: true })}
      ${adminDetailItem('Verified ministry', formatAdminYesNo(project.verified_ministry))}
      ${adminDetailItem('Campaign expiry date', project.campaign_expiry_date || project.expires_at || '-')}
      ${adminDetailItem('Prayer/reply count', project.prayer_count ?? project.responses_count ?? project.response_count ?? '-')}
      ${adminDetailItem('Description', project.description || project.summary || '-', { full: true })}
      ${project.denied_reason ? adminDetailItem('Denied reason', project.denied_reason, { full: true }) : ''}
      ${project.cancellation_reason ? adminDetailItem('Cancellation reason', project.cancellation_reason, { full: true }) : ''}
    </div>
    <div class="admin-detail-actions">
      <a class="btn-outline btn-xs" href="${safeHtml(publicUrl)}" target="_blank" rel="noopener">Open public page</a>
      ${FINANCIAL_SUPPORT_ENABLED && project.needs_financial_support ? `<button class="btn-outline btn-xs" type="button" onclick="approveProject('${safeHtml(project.id)}')">Approve financial support</button>` : ''}
      ${FINANCIAL_SUPPORT_ENABLED && project.needs_financial_support ? `<button class="btn-outline btn-xs btn-danger" type="button" onclick="denyProject('${safeHtml(project.id)}')">Deny financial support</button>` : ''}
      <button class="btn-outline btn-xs" type="button" onclick="markReviewed('${safeHtml(project.id)}')">Mark reviewed</button>
      ${project.status === 'cancelled'
        ? `<button class="btn-outline btn-xs" type="button" onclick="reactivateProject('${safeHtml(project.id)}')">Reactivate</button>`
        : `<button class="btn-outline btn-xs btn-warn" type="button" onclick="cancelProject('${safeHtml(project.id)}')">Cancel request</button>`}
    </div>
  `;
}

function openAdminProjectDetails(id) {
  const modal = $('#adminProjectModal');
  const body = $('#adminProjectModalBody');
  const title = $('#adminProjectModalTitle');
  const project = getAdminProjectById(id);
  if (!modal || !body) return;

  if (title) title.textContent = project?.title || 'Request information';
  body.innerHTML = renderAdminProjectDetails(project);
  modal.classList.remove('hide');
  document.body.classList.add('modal-open');
}

function closeAdminProjectDetails() {
  const modal = $('#adminProjectModal');
  if (!modal) return;
  modal.classList.add('hide');
  document.body.classList.remove('modal-open');
}

function renderAdminProjects(items) {
  const table = $('#adminProjectsTable');
  if (!table) return;

  const filtered = (items || []).filter(matchesAdminFilters);
  const countEl = $('#adminProjectsCount');
  if (countEl) countEl.textContent = `${filtered.length} request${filtered.length === 1 ? '' : 's'}`;
  updateAdminSummary();

  if (!filtered.length) {
    table.innerHTML = '<tr><td colspan="6">No requests found with these filters.</td></tr>';
    return;
  }

  table.innerHTML = filtered.map(item => `
    <tr>
      <td>${safeHtml(item.id)}</td>
      <td>
        <strong>${safeHtml(item.title)}</strong>
        ${item.cancellation_reason ? `<div class="muted" style="margin-top:6px;">Cancelled: ${safeHtml(item.cancellation_reason)}</div>` : ''}
        ${item.denied_reason ? `<div class="muted" style="margin-top:6px;">Denied: ${safeHtml(item.denied_reason)}</div>` : ''}
      </td>
      <td class="admin-request-organization-cell">${safeHtml(item.organization_name || '-')}</td>
      <td>${getAdminProjectStatusBadge(item)}</td>

      <td>${getAdminReviewedBadge(item)}</td>
      <td>
        <div class="admin-actions">
          <input
            type="text"
            class="admin-reason-input"
            id="adminReason-${safeHtml(item.id)}"
            placeholder="Optional reason"
            value="${safeHtml(item.status === 'cancelled' ? (item.cancellation_reason || '') : (item.denied_reason || ''))}"
          >
          <div class="admin-actions-row">
            <button class="btn-outline btn-xs" type="button" onclick="openAdminProjectDetails('${safeHtml(item.id)}')">View</button>
            ${FINANCIAL_SUPPORT_ENABLED && item.needs_financial_support ? `<button class="btn-outline btn-xs" onclick="approveProject('${item.id}')">Approve</button>` : ''}
            ${FINANCIAL_SUPPORT_ENABLED && item.needs_financial_support ? `<button class="btn-outline btn-xs btn-danger" onclick="denyProject('${item.id}')">Deny</button>` : ''}
            <button class="btn-outline btn-xs" onclick="markReviewed('${item.id}')">Review</button>
            ${item.status === 'cancelled'
              ? `<button class="btn-outline btn-xs" onclick="reactivateProject('${item.id}')">Reactivate</button>`
              : `<button class="btn-outline btn-xs btn-warn" onclick="cancelProject('${item.id}')">Cancel</button>`}
          </div>
        </div>
      </td>
    </tr>
  `).join('');
}

function getAdminReasonValue(id) {
  return $(`#adminReason-${CSS.escape(id)}`)?.value?.trim() || '';
}

async function loadAdmin() {
  const table = $('#adminProjectsTable');
  if (!table) return;

  try {
    const { items } = await api('/admin/projects');
    adminProjectsCache = Array.isArray(items) ? items : [];
    renderAdminProjects(adminProjectsCache);

    if (!FINANCIAL_SUPPORT_ENABLED) return;
    const donations = await api('/admin/donations');
    adminDonationsCache = Array.isArray(donations.items) ? donations.items : [];
    $('#adminDonationTable').innerHTML = adminDonationsCache.length
      ? adminDonationsCache.map(item => `
          <tr>
            <td>${item.id}</td>
            <td>${safeHtml(item.donation_type)}</td>
            <td>${safeHtml(item.donor_name || 'Anonymous')}</td>
            <td>${formatMoney((item.amount_project || 0) + (item.amount_platform || 0))}</td>
            <td>${safeHtml(item.payment_status)}</td>
            <td>${new Date(item.created_at).toLocaleString()}</td>
          </tr>
        `).join('')
      : '<tr><td colspan="6">No donations found.</td></tr>';
  } catch (error) {
    table.innerHTML = `<tr><td colspan="8">${safeHtml(error.message)}. Login as admin first.</td></tr>`;
  }
}

async function updateAdminProject(id, payload, successMessage) {
  try {
    await api(`/admin/projects/${id}/review`, {
      method: 'POST',
      body: JSON.stringify(payload)
    });
    alert(successMessage || 'Request updated.');
    closeAdminProjectDetails();
    await loadAdmin();
  } catch (error) {
    alert(error.message);
  }
}

async function approveProject(id) {
  await updateAdminProject(id, {
    funding_approved: true,
    financial_denied: false,
    denied_reason: '',
    admin_reviewed: true
  }, 'Financial support approved.');
}

async function denyProject(id) {
  await updateAdminProject(id, {
    funding_approved: false,
    financial_denied: true,
    denied_reason: getAdminReasonValue(id),
    admin_reviewed: true
  }, 'Financial support denied.');
}

async function cancelProject(id) {
  await updateAdminProject(id, {
    status: 'cancelled',
    cancellation_reason: getAdminReasonValue(id),
    admin_reviewed: true
  }, 'Request cancelled.');
}

async function reactivateProject(id) {
  await updateAdminProject(id, {
    status: 'active',
    cancellation_reason: '',
    admin_reviewed: true
  }, 'Request reactivated.');
}

async function markReviewed(id) {
  try {
    await api(`/admin/projects/${id}/review`, {
      method: 'POST',
      body: JSON.stringify({ admin_reviewed: true })
    });
    alert('Request marked as reviewed.');
    await loadAdmin();
  } catch (error) {
    alert(error.message);
  }
}

function initAdminFilters() {
  const table = $('#adminProjectsTable');
  if (!table) return;

  $('#adminApplyFiltersBtn')?.addEventListener('click', () => renderAdminProjects(adminProjectsCache));
  $('#adminClearFiltersBtn')?.addEventListener('click', () => {
    ['adminFilterTitle', 'adminFilterRequester', 'adminFilterStatus', 'adminFilterFinancial', 'adminFilterFundingStatus', 'adminFilterReviewed']
      .forEach((id) => {
        const el = document.getElementById(id);
        if (el) el.value = '';
      });
    renderAdminProjects(adminProjectsCache);
  });

  ['adminFilterTitle', 'adminFilterRequester'].forEach((id) => {
    document.getElementById(id)?.addEventListener('input', () => renderAdminProjects(adminProjectsCache));
  });

  ['adminFilterStatus', 'adminFilterFinancial', 'adminFilterFundingStatus', 'adminFilterReviewed'].forEach((id) => {
    document.getElementById(id)?.addEventListener('change', () => renderAdminProjects(adminProjectsCache));
  });

  $('#adminProjectModalClose')?.addEventListener('click', closeAdminProjectDetails);
  $('#adminProjectModal')?.addEventListener('click', (event) => {
    if (event.target?.id === 'adminProjectModal') closeAdminProjectDetails();
  });
  document.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') closeAdminProjectDetails();
  });
}


function getFeedbackStatusBadge(item) {
  return String(item?.status || 'New') === 'Reviewed'
    ? '<span class="badge good">Reviewed</span>'
    : '<span class="badge warn">New</span>';
}

function feedbackPreview(message) {
  const value = String(message || '').trim();
  return value.length > 120 ? `${value.slice(0, 117).trim()}...` : value;
}

function renderAdminFeedback(items) {
  const table = $('#adminFeedbackTable');
  if (!table) return;

  syncAdminFeedbackTypeOptions(items);
  const list = [...(items || [])]
    .filter(matchesAdminFeedbackFilters)
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  const countEl = $('#adminFeedbackCount');
  if (countEl) countEl.textContent = `${list.length} item${list.length === 1 ? '' : 's'}`;
  updateAdminSummary();

  if (!list.length) {
    table.innerHTML = `<tr><td colspan="8">${(items || []).length ? 'No feedback found with these filters.' : 'No feedback found.'}</td></tr>`;
    return;
  }

  table.innerHTML = list.map((item) => `
    <tr>
      <td>${formatIsoDateTime(item.created_at)}</td>
      <td>${safeHtml(item.name || '-')}</td>
      <td>${safeHtml(item.email || '-')}</td>
      <td>${safeHtml(item.type || 'Other')}</td>
      <td>${safeHtml(feedbackPreview(item.message))}</td>
      <td>${item.request_id ? `<a href="project.html?id=${encodeURIComponent(item.request_id)}">${safeHtml(item.request_id)}</a>` : '-'}</td>
      <td>${getFeedbackStatusBadge(item)}</td>
      <td>
        <div class="admin-actions-row wrap">
          <button class="btn-outline btn-xs" onclick="viewFeedbackDetails('${safeHtml(item.id)}')">View</button>
          <button class="btn-outline btn-xs" onclick="markFeedbackReviewed('${safeHtml(item.id)}')" ${String(item.status || 'New') === 'Reviewed' ? 'disabled' : ''}>Mark as Reviewed</button>
          <button class="btn-outline btn-xs btn-danger" onclick="deleteFeedbackItem('${safeHtml(item.id)}')">Delete</button>
        </div>
      </td>
    </tr>
  `).join('');
}

async function loadAdminFeedback() {
  const table = $('#adminFeedbackTable');
  if (!table) return;

  try {
    const { items } = await api('/admin/feedback');
    adminFeedbackCache = Array.isArray(items) ? items : [];
    renderAdminFeedback(adminFeedbackCache);
  } catch (error) {
    table.innerHTML = `<tr><td colspan="8">${safeHtml(error.message)}. Login as admin first.</td></tr>`;
  }
}

function viewFeedbackDetails(id) {
  const item = adminFeedbackCache.find((feedback) => feedback.id === id);
  if (!item) return alert('Feedback not found.');
  alert([
    `Date Submitted: ${formatIsoDateTime(item.created_at)}`,
    `Name: ${item.name || '-'}`,
    `Email: ${item.email || '-'}`,
    `Type: ${item.type || 'Other'}`,
    `Request ID: ${item.request_id || '-'}`,
    `Status: ${item.status || 'New'}`,
    '',
    item.message || ''
  ].join('\n'));
}

async function markFeedbackReviewed(id) {
  try {
    await api(`/admin/feedback/${id}/review`, { method: 'POST', body: JSON.stringify({}) });
    alert('Feedback marked as reviewed.');
    await loadAdminFeedback();
  } catch (error) {
    alert(error.message);
  }
}

async function deleteFeedbackItem(id) {
  const ok = window.confirm('Are you sure you want to delete this feedback?');
  if (!ok) return;

  try {
    await api(`/admin/feedback/${id}`, { method: 'DELETE' });
    alert('Feedback deleted.');
    await loadAdminFeedback();
  } catch (error) {
    alert(error.message);
  }
}


function matchesAdminUserFilters(user) {
  const search = ($('#adminUserSearch')?.value || '').trim().toLowerCase();
  const role = $('#adminUserRoleFilter')?.value || '';
  const status = $('#adminUserStatusFilter')?.value || '';

  if (search) {
    const haystack = [
      user.name,
      user.email,
      user.country,
      user.organization_name,
      user.role,
      user.id
    ].filter(Boolean).join(' ').toLowerCase();
    if (!haystack.includes(search)) return false;
  }

  if (role && String(user.role || '') !== role) return false;
  if (status === 'active' && user.is_active === false) return false;
  if (status === 'inactive' && user.is_active !== false) return false;

  return true;
}

function getAdminUserRoleBadge(user) {
  return String(user?.role || '') === 'admin'
    ? '<span class="badge good">Admin</span>'
    : '<span class="badge">Supporter</span>';
}

function getAdminUserStatusBadge(user) {
  return user?.is_active === false
    ? '<span class="badge warn">Inactive</span>'
    : '<span class="badge good">Active</span>';
}

function renderAdminUsers(items) {
  const table = $('#adminUsersTable');
  if (!table) return;

  const filtered = (items || []).filter(matchesAdminUserFilters);
  const countEl = $('#adminUsersCount');
  if (countEl) countEl.textContent = `${filtered.length} user${filtered.length === 1 ? '' : 's'}`;
  updateAdminSummary();

  if (!filtered.length) {
    table.innerHTML = '<tr><td colspan="8">No users found with these filters.</td></tr>';
    return;
  }

  table.innerHTML = filtered.map((user) => {
    const isSelf = currentUser?.id && user.id === currentUser.id;
    const inactive = user.is_active === false;
    return `
      <tr>
        <td>
          <div class="admin-user-cell">
            <strong>${safeHtml(user.name || 'Unnamed user')}</strong>
            <span class="admin-user-meta">${safeHtml(user.email || '-')}</span>
            <span class="admin-user-meta">ID: ${safeHtml(user.id)}</span>
          </div>
        </td>
        <td>${getAdminUserRoleBadge(user)}</td>
        <td>${getAdminUserStatusBadge(user)}</td>
        <td>${safeHtml(user.country || '-')}</td>
        <td class="admin-organization-cell">${safeHtml(user.organization_name || '-')}</td>
        <td>${Number(user.request_count || 0)}</td>
        <td>${formatIsoDateTime(user.created_at)}</td>
        <td>
          <div class="admin-actions">
            <div class="admin-user-meta" style="margin-bottom:8px;">
              ${user.last_login_at ? `Last login: ${safeHtml(formatIsoDateTime(user.last_login_at))}` : 'Last login: -'}
              ${isSelf ? '<br>Your account' : ''}
            </div>
            <div class="admin-actions-row wrap">
              <button class="btn-outline btn-xs ${inactive ? '' : 'btn-warn'}" onclick="toggleUserActive('${safeHtml(user.id)}', ${inactive ? 'true' : 'false'})" ${isSelf ? 'disabled' : ''}>
                ${inactive ? 'Activate' : 'Inactivate'}
              </button>
              <button class="btn-outline btn-xs" onclick="promoteUserToAdmin('${safeHtml(user.id)}')" ${String(user.role) === 'admin' ? 'disabled' : ''}>
                Promote to Admin
              </button>
              <button class="btn-outline btn-xs btn-danger" onclick="deleteUserAccount('${safeHtml(user.id)}')" ${isSelf ? 'disabled' : ''}>
                Exclude
              </button>
            </div>
          </div>
        </td>
      </tr>
    `;
  }).join('');
}

async function loadAdminUsers() {
  const table = $('#adminUsersTable');
  if (!table) return;

  try {
    const { items } = await api('/admin/users');
    adminUsersCache = Array.isArray(items) ? items : [];
    renderAdminUsers(adminUsersCache);
  } catch (error) {
    table.innerHTML = `<tr><td colspan="8">${safeHtml(error.message)}. Login as admin first.</td></tr>`;
  }
}

async function toggleUserActive(id, currentlyInactive) {
  const action = currentlyInactive ? 'activate' : 'inactivate';
  const ok = window.confirm(`Are you sure you want to ${action} this user?`);
  if (!ok) return;

  try {
    await api(`/admin/users/${id}/${action}`, { method: 'POST', body: JSON.stringify({}) });
    alert(`User ${action}d successfully.`);
    await loadAdminUsers();
  } catch (error) {
    alert(error.message);
  }
}

async function promoteUserToAdmin(id) {
  const ok = window.confirm('Are you sure you want to promote this user to admin?');
  if (!ok) return;

  try {
    await api(`/admin/users/${id}/promote`, { method: 'POST', body: JSON.stringify({}) });
    alert('User promoted to admin.');
    await loadAdminUsers();
  } catch (error) {
    alert(error.message);
  }
}

async function deleteUserAccount(id) {
  const ok = window.confirm('Are you sure you want to exclude this user? This permanently removes the account when allowed.');
  if (!ok) return;

  try {
    await api(`/admin/users/${id}`, { method: 'DELETE' });
    alert('User removed successfully.');
    await loadAdminUsers();
  } catch (error) {
    alert(error.message);
  }
}

function initAdminUserFilters() {
  const table = $('#adminUsersTable');
  if (!table) return;

  $('#adminApplyUserFiltersBtn')?.addEventListener('click', () => renderAdminUsers(adminUsersCache));
  $('#adminClearUserFiltersBtn')?.addEventListener('click', () => {
    ['adminUserSearch', 'adminUserRoleFilter', 'adminUserStatusFilter'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.value = '';
    });
    renderAdminUsers(adminUsersCache);
  });

  document.getElementById('adminUserSearch')?.addEventListener('input', () => renderAdminUsers(adminUsersCache));
  ['adminUserRoleFilter', 'adminUserStatusFilter'].forEach((id) => {
    document.getElementById(id)?.addEventListener('change', () => renderAdminUsers(adminUsersCache));
  });
}

/* ---------- Admin dashboard: feedback filters ---------- */
const ADMIN_VOLUNTEER_TYPE = 'Volunteer Application';

function isFeedbackNew(item) {
  return String(item?.status || 'New') !== 'Reviewed';
}

function matchesAdminFeedbackFilters(item) {
  const search = ($('#adminFeedbackSearch')?.value || '').trim().toLowerCase();
  const type = $('#adminFeedbackTypeFilter')?.value || '';
  const status = $('#adminFeedbackStatusFilter')?.value || '';

  if (search) {
    const haystack = [item.name, item.email, item.type, item.message, item.request_id]
      .filter(Boolean).join(' ').toLowerCase();
    if (!haystack.includes(search)) return false;
  }
  if (type && String(item.type || 'Other') !== type) return false;
  if (status === 'New' && !isFeedbackNew(item)) return false;
  if (status === 'Reviewed' && isFeedbackNew(item)) return false;
  return true;
}

// Builds the "Type" dropdown from the types that actually exist in the data.
function syncAdminFeedbackTypeOptions(items) {
  const select = $('#adminFeedbackTypeFilter');
  if (!select) return;
  const current = select.value || select.dataset.pending || '';
  const types = [...new Set((items || []).map((item) => String(item.type || 'Other')))];
  if (current && !types.includes(current)) types.push(current);
  types.sort((a, b) => a.localeCompare(b));
  select.innerHTML = '<option value="">All types</option>' + types
    .map((type) => `<option value="${safeHtml(type)}">${safeHtml(type)}</option>`).join('');
  select.value = current;
  delete select.dataset.pending;
}

function setAdminFeedbackTypeFilter(type) {
  const select = $('#adminFeedbackTypeFilter');
  if (!select) return;
  if (type && ![...select.options].some((opt) => opt.value === type)) {
    select.insertAdjacentHTML('beforeend', `<option value="${safeHtml(type)}">${safeHtml(type)}</option>`);
  }
  select.value = type || '';
  if (!adminFeedbackCache.length) select.dataset.pending = type || '';
  renderAdminFeedback(adminFeedbackCache);
}

function initAdminFeedbackFilters() {
  if (!$('#adminFeedbackTable')) return;
  $('#adminFeedbackSearch')?.addEventListener('input', () => renderAdminFeedback(adminFeedbackCache));
  ['adminFeedbackTypeFilter', 'adminFeedbackStatusFilter'].forEach((id) => {
    document.getElementById(id)?.addEventListener('change', () => renderAdminFeedback(adminFeedbackCache));
  });
  $('#adminClearFeedbackFiltersBtn')?.addEventListener('click', () => {
    ['adminFeedbackSearch', 'adminFeedbackTypeFilter', 'adminFeedbackStatusFilter'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.value = '';
    });
    renderAdminFeedback(adminFeedbackCache);
  });
}

/* ---------- Admin dashboard: summary numbers ---------- */
function isAdminProjectPendingReview(project) {
  return Boolean(project?.needs_financial_support && !project?.admin_reviewed);
}

function setAdminStat(name, value) {
  document.querySelectorAll(`[data-admin-stat="${name}"]`).forEach((el) => {
    el.textContent = Number(value || 0).toLocaleString();
  });
}

function setAdminTabBadges(tab, total, alertCount) {
  const countEl = document.querySelector(`[data-admin-tab-count="${tab}"]`);
  if (countEl) countEl.textContent = Number(total || 0).toLocaleString();
  const alertEl = document.querySelector(`[data-admin-tab-alert="${tab}"]`);
  if (alertEl) {
    alertEl.textContent = alertCount > 0 ? Number(alertCount).toLocaleString() : '';
    alertEl.classList.toggle('hide', !(alertCount > 0));
  }
}

function updateAdminSummary() {
  if (!$('.admin-stats')) return;

  const projects = adminProjectsCache || [];
  const feedback = adminFeedbackCache || [];
  const users = adminUsersCache || [];

  const requestsPending = projects.filter(isAdminProjectPendingReview).length;
  const feedbackNew = feedback.filter(isFeedbackNew).length;
  const volunteers = feedback.filter((item) => String(item.type || '') === ADMIN_VOLUNTEER_TYPE);
  const volunteersNew = volunteers.filter(isFeedbackNew).length;
  const usersActive = users.filter((user) => user.is_active !== false).length;
  const usersAdmins = users.filter((user) => String(user.role || '') === 'admin').length;

  setAdminStat('requestsTotal', projects.length);
  setAdminStat('requestsPending', requestsPending);
  setAdminStat('feedbackTotal', feedback.length);
  setAdminStat('feedbackNew', feedbackNew);
  setAdminStat('volunteersTotal', volunteers.length);
  setAdminStat('volunteersNew', volunteersNew);
  setAdminStat('usersTotal', users.length);
  setAdminStat('usersActive', usersActive);
  setAdminStat('usersAdmins', usersAdmins);

  setAdminTabBadges('requests', projects.length, requestsPending);
  setAdminTabBadges('feedback', feedback.length, feedbackNew);
  setAdminTabBadges('users', users.length, 0);

  document.querySelectorAll('.admin-stat').forEach((tile) => {
    const sub = tile.querySelector('[data-admin-stat$="Pending"], [data-admin-stat$="New"]');
    tile.classList.toggle('needs-attention', Boolean(sub && Number(sub.textContent.replace(/\D/g, '')) > 0));
  });
}

/* ---------- Admin dashboard: tab menu ---------- */
const ADMIN_TABS = ['requests', 'feedback', 'users'];

function showAdminTab(name, options = {}) {
  const tab = ADMIN_TABS.includes(name) ? name : 'requests';

  document.querySelectorAll('[data-admin-tab]').forEach((button) => {
    const active = button.dataset.adminTab === tab;
    button.setAttribute('aria-selected', active ? 'true' : 'false');
    button.tabIndex = active ? 0 : -1;
    button.classList.toggle('is-active', active);
    if (active && options.focus) button.focus();
  });

  document.querySelectorAll('[data-admin-panel]').forEach((panel) => {
    panel.classList.toggle('hide', panel.dataset.adminPanel !== tab);
  });

  document.querySelectorAll('.admin-stat').forEach((tile) => {
    tile.classList.toggle('is-current', tile.dataset.adminGoto === tab && !tile.dataset.adminFeedbackType);
  });

  if (options.updateHash !== false && window.location.hash !== `#${tab}`) {
    history.replaceState(null, '', `#${tab}`);
  }

  if (options.scroll) {
    const bar = $('#adminTabsBar');
    if (bar && bar.getBoundingClientRect().top < 0) {
      const headerHeight = $('.header')?.offsetHeight || 0;
      window.scrollTo({ top: window.scrollY + bar.getBoundingClientRect().top - headerHeight - 8, behavior: 'smooth' });
    }
  }
}

function syncAdminStickyOffset() {
  const headerHeight = $('.header')?.offsetHeight || 0;
  document.documentElement.style.setProperty('--admin-header-offset', `${headerHeight}px`);
}

function initAdminTabs() {
  const tabs = [...document.querySelectorAll('[data-admin-tab]')];
  if (!tabs.length) return;

  tabs.forEach((button, index) => {
    button.addEventListener('click', () => showAdminTab(button.dataset.adminTab, { scroll: true }));
    button.addEventListener('keydown', (event) => {
      let next = null;
      if (event.key === 'ArrowRight') next = tabs[(index + 1) % tabs.length];
      if (event.key === 'ArrowLeft') next = tabs[(index - 1 + tabs.length) % tabs.length];
      if (event.key === 'Home') next = tabs[0];
      if (event.key === 'End') next = tabs[tabs.length - 1];
      if (!next) return;
      event.preventDefault();
      showAdminTab(next.dataset.adminTab, { focus: true });
    });
  });

  document.querySelectorAll('[data-admin-goto]').forEach((tile) => {
    tile.addEventListener('click', () => {
      const target = tile.dataset.adminGoto;
      if (target === 'feedback') setAdminFeedbackTypeFilter(tile.dataset.adminFeedbackType || '');
      showAdminTab(target, { scroll: true });
    });
  });

  $('#adminRefreshBtn')?.addEventListener('click', async (event) => {
    const button = event.currentTarget;
    button.disabled = true;
    button.classList.add('is-loading');
    try {
      await Promise.all([loadAdmin(), loadAdminUsers(), loadAdminFeedback()]);
    } finally {
      button.disabled = false;
      button.classList.remove('is-loading');
    }
  });

  window.addEventListener('hashchange', () => {
    const hash = window.location.hash.replace('#', '');
    if (ADMIN_TABS.includes(hash)) showAdminTab(hash, { updateHash: false });
  });

  syncAdminStickyOffset();
  window.addEventListener('resize', syncAdminStickyOffset);

  const initial = window.location.hash.replace('#', '');
  showAdminTab(ADMIN_TABS.includes(initial) ? initial : 'requests', { updateHash: false });
}

function initFilterPanels() {
  const mobileFilterQuery = window.matchMedia('(max-width: 900px)');

  document.querySelectorAll('.filter-panel').forEach((panel) => {
    const toggle = panel.querySelector('[data-filter-toggle]');
    const content = panel.querySelector('[data-filter-content]');
    if (!toggle || !content) return;

    const syncFilterState = () => {
      const isMobile = mobileFilterQuery.matches;
      const isOpen = panel.classList.contains('is-open');

      if (isMobile) {
        content.hidden = !isOpen;
        toggle.setAttribute('aria-expanded', String(isOpen));
      } else {
        content.hidden = false;
        panel.classList.remove('is-open');
        toggle.setAttribute('aria-expanded', 'true');
      }
    };

    panel.classList.remove('is-open');
    syncFilterState();

    toggle.addEventListener('click', () => {
      if (!mobileFilterQuery.matches) return;

      const isOpen = panel.classList.toggle('is-open');
      content.hidden = !isOpen;
      toggle.setAttribute('aria-expanded', String(isOpen));
      trackEvent('request_filters_toggled', { is_open: isOpen, page_path: window.location.pathname });
    });

    panel.querySelectorAll('[data-load-projects]').forEach((button) => {
      button.addEventListener('click', () => {
        if (mobileFilterQuery.matches) {
          panel.classList.remove('is-open');
          content.hidden = true;
          toggle.setAttribute('aria-expanded', 'false');
        }
      });
    });

    if (typeof mobileFilterQuery.addEventListener === 'function') {
      mobileFilterQuery.addEventListener('change', syncFilterState);
    } else if (typeof mobileFilterQuery.addListener === 'function') {
      mobileFilterQuery.addListener(syncFilterState);
    }
  });
}

function initButtons() {
  document.querySelectorAll('[data-logout]').forEach(el => el.addEventListener('click', logout));
  document.querySelectorAll('[data-load-projects]').forEach(el => el.addEventListener('click', loadProjects));
}

document.addEventListener('DOMContentLoaded', async () => {
  // Keep the admin dashboard hidden until the server confirms the admin role.
  if (isAdminPagePath()) document.documentElement.style.visibility = 'hidden';
  normalizeBrowserPath();
  trackPageContext();
  setAuthUi();
  initButtons();
  initProjectShareButtons();
  initMobileMenu();
  initFooterYear();
  initFilterPanels();
  initHeroVerseCarousel();
  handleAuthForms();
  handleSubmitProject();
  handlePlatformDonation();
  await refreshCurrentUser();
  const adminPageAllowed = guardAdminPage();
  toggleFinancialFields();
  loadProjects();
  loadProjectDetails();
  handleProfilePage();
  handleUnsubscribePage();
  handleFeedbackForm();
  handleVolunteerForm();
  if (!adminPageAllowed || !isAdminPagePath()) return;
  initAdminTabs();
  initAdminFilters();
  initAdminUserFilters();
  initAdminFeedbackFilters();
  loadAdmin();
  loadAdminUsers();
  loadAdminFeedback();
});

window.approveProject = approveProject;
window.denyProject = denyProject;
window.cancelProject = cancelProject;
window.reactivateProject = reactivateProject;
window.markReviewed = markReviewed;
window.toggleUserActive = toggleUserActive;
window.promoteUserToAdmin = promoteUserToAdmin;
window.deleteUserAccount = deleteUserAccount;
window.viewFeedbackDetails = viewFeedbackDetails;
window.markFeedbackReviewed = markFeedbackReviewed;
window.deleteFeedbackItem = deleteFeedbackItem;




// ===== HERO VERSE CAROUSEL =====
function initHeroVerseCarousel() {
  const carousel = document.querySelector('[data-verse-carousel]');
  if (!carousel) return;

  const slides = Array.from(carousel.querySelectorAll('[data-verse-slide]'));
  const dots = Array.from(carousel.querySelectorAll('[data-verse-dot]'));
  const prev = carousel.querySelector('[data-verse-prev]');
  const next = carousel.querySelector('[data-verse-next]');
  if (!slides.length) return;

  let currentIndex = Math.max(0, slides.findIndex((slide) => slide.classList.contains('is-active')));
  if (currentIndex < 0) currentIndex = 0;
  let autoplay = null;
  let touchStartX = 0;
  let touchDeltaX = 0;

  function render(index) {
    currentIndex = (index + slides.length) % slides.length;
    slides.forEach((slide, i) => slide.classList.toggle('is-active', i === currentIndex));
    dots.forEach((dot, i) => {
      const isActive = i === currentIndex;
      dot.classList.toggle('is-active', isActive);
      dot.setAttribute('aria-current', isActive ? 'true' : 'false');
    });

    trackEvent('hero_verse_changed', {
      slide_index: currentIndex + 1,
      page_path: window.location.pathname
    });
  }

  function stopAutoplay() {
    if (autoplay) {
      window.clearInterval(autoplay);
      autoplay = null;
    }
  }

  function startAutoplay() {
    stopAutoplay();
    autoplay = window.setInterval(() => render(currentIndex + 1), 4500);
  }

  prev?.addEventListener('click', () => {
    render(currentIndex - 1);
    startAutoplay();
  });

  next?.addEventListener('click', () => {
    render(currentIndex + 1);
    startAutoplay();
  });

  dots.forEach((dot, index) => {
    dot.addEventListener('click', () => {
      render(index);
      startAutoplay();
    });
  });

  carousel.addEventListener('touchstart', (event) => {
    touchStartX = event.changedTouches[0]?.clientX || 0;
    touchDeltaX = 0;
  }, { passive: true });

  carousel.addEventListener('touchmove', (event) => {
    const currentX = event.changedTouches[0]?.clientX || 0;
    touchDeltaX = currentX - touchStartX;
  }, { passive: true });

  carousel.addEventListener('touchend', () => {
    if (Math.abs(touchDeltaX) > 35) {
      render(currentIndex + (touchDeltaX < 0 ? 1 : -1));
      startAutoplay();
    }
  }, { passive: true });

  carousel.addEventListener('mouseenter', stopAutoplay);
  carousel.addEventListener('mouseleave', startAutoplay);

  render(currentIndex);
  startAutoplay();
}


// ===== MOBILE MENU =====
function initMobileMenu() {
  const toggles = document.querySelectorAll('#navToggle');
  const menus = document.querySelectorAll('#navMenu');
  if (!toggles.length || !menus.length) return;

  toggles.forEach(function (toggle) {
    toggle.addEventListener('click', function () {
      const nav = toggle.parentElement.querySelector('#navMenu');
      if (!nav) return;
      const isOpen = nav.classList.toggle('is-open');
      toggle.setAttribute('aria-expanded', String(isOpen));
      trackEvent('mobile_menu_toggled', { is_open: isOpen, page_path: window.location.pathname });
    });
  });

  menus.forEach(function (nav) {
    nav.querySelectorAll('a').forEach(function (link) {
      link.addEventListener('click', function () {
        nav.classList.remove('is-open');
        const toggle = nav.parentElement.querySelector('#navToggle');
        if (toggle) toggle.setAttribute('aria-expanded', 'false');
      });
    });
  });

  window.addEventListener('resize', function () {
    if (window.innerWidth > 720) {
      menus.forEach(function (nav) { nav.classList.remove('is-open'); });
      toggles.forEach(function (toggle) { toggle.setAttribute('aria-expanded', 'false'); });
    }
  });
}

async function handleUnsubscribePage() {
  const root = $('#unsubscribePage');
  if (!root) return;
  const params = new URLSearchParams(window.location.search);
  const unsubscribeToken = params.get('token') || '';
  if (!unsubscribeToken) {
    root.innerHTML = '<section class="card page-card"><h1>Unsubscribe</h1><p>This unsubscribe link is missing a token.</p><p><a class="btn" href="/profile.html">Open profile preferences</a></p></section>';
    return;
  }

  root.innerHTML = '<section class="card page-card"><h1>Unsubscribe</h1><p>Updating your email preference...</p></section>';
  try {
    await api('/email/unsubscribe', {
      method: 'POST',
      body: JSON.stringify({ token: unsubscribeToken })
    });
    root.innerHTML = '<section class="card page-card"><h1>You are unsubscribed</h1><p>You will no longer receive twice-weekly prayer request emails.</p><p>You can turn them back on anytime from your Profile preferences.</p><p><a class="btn" href="/profile.html">Open profile</a> <a class="btn-outline" href="/explore-projects.html">Explore Requests</a></p></section>';
  } catch (error) {
    root.innerHTML = `<section class="card page-card"><h1>Unsubscribe</h1><p>${safeHtml(error.message || 'Unable to update your preference.')}</p><p><a class="btn" href="/profile.html">Open profile preferences</a></p></section>`;
  }
}


 document.addEventListener('change', event => {
  if (event.target.name !== 'prayer_anonymous') return;
  const input = event.target.closest('form')?.querySelector('[name="name"]');
  if (input) {
    input.disabled = event.target.checked;
    input.hidden = event.target.checked;
  }
});
