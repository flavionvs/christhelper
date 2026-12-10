require('dotenv').config();
const express = require('express');
const cors = require('cors');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');
const Stripe = require('stripe');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { DatabaseSync } = require('node:sqlite');

const app = express();
const PORT = Number(process.env.PORT || 3000);
const JWT_SECRET = process.env.JWT_SECRET || 'change-this-secret';
const FRONTEND_URL = (process.env.FRONTEND_URL || 'http://127.0.0.1:5500').replace(/\/+$/, '');
const CURRENCY = (process.env.STRIPE_CURRENCY || 'nzd').toLowerCase();
const DB_PATH = path.resolve(process.env.DB_PATH || path.join(__dirname, 'christhelper.db'));
const LEGACY_DATA_FILE = path.resolve(__dirname, process.env.DATA_FILE || './data.json');
const stripe = process.env.STRIPE_SECRET_KEY ? new Stripe(process.env.STRIPE_SECRET_KEY) : null;
const EMAIL_FROM = String(process.env.EMAIL_FROM || 'ChristHelper <noreply@example.com>').trim();
const ADMIN_NOTIFICATION_EMAIL = String(process.env.ADMIN_NOTIFICATION_EMAIL || '').trim();
const SENDGRID_API_KEY = String(process.env.SENDGRID_API_KEY || '').trim();
const ENGAGEMENT_EMAILS_ENABLED = String(process.env.ENGAGEMENT_EMAILS_ENABLED || 'true').toLowerCase() !== 'false';
const ENGAGEMENT_EMAIL_HOUR = Math.min(23, Math.max(0, Number(process.env.ENGAGEMENT_EMAIL_HOUR || 9)));
const ENGAGEMENT_EMAIL_LIMIT = Math.min(10, Math.max(1, Number(process.env.ENGAGEMENT_EMAIL_LIMIT || 5)));
const ENGAGEMENT_EMAIL_DAYS = new Set(String(process.env.ENGAGEMENT_EMAIL_DAYS || '1,4').split(',').map((value) => Number(value.trim())).filter((value) => Number.isInteger(value) && value >= 0 && value <= 6));

fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
const sqlite = new DatabaseSync(DB_PATH);
sqlite.exec(`
  CREATE TABLE IF NOT EXISTS app_state (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  )
`);

const allowedOrigins = Array.from(new Set(
  (process.env.CORS_ORIGINS || `${FRONTEND_URL},https://www.christhelper.com,https://christhelper.com` || '')
    .split(',')
    .map(origin => origin.trim().replace(/\/+$/, ''))
    .filter(Boolean)
));

app.use((req, res, next) => {
  req.url = req.url.replace(/^\/\/+/, '/').replace(/\/\/{2,}/g, '/');
  next();
});

app.use((req, res, next) => {
  console.log(`[${new Date().toISOString()}] ${req.method} ${req.originalUrl} origin=${req.headers.origin || '-'} host=${req.headers.host || '-'}`);
  next();
});

app.use(cors({
  origin(origin, callback) {
    const normalizedOrigin = String(origin || '').replace(/\/+$/, '');
    if (!origin) return callback(null, true);
    if (allowedOrigins.length === 0) return callback(null, true);
    if (allowedOrigins.includes(normalizedOrigin)) return callback(null, true);
    return callback(new Error(`CORS blocked for origin: ${normalizedOrigin}`));
  }
}));

app.use('/webhook', express.raw({ type: 'application/json' }));
app.use(express.json());

// Window in which an identical request from the same user is treated as a duplicate submission.
const DUPLICATE_PROJECT_WINDOW_MS = 10 * 60 * 1000;

function now() {
  return new Date().toISOString();
}

function createId() {
  return crypto.randomUUID();
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function createNumericCode(length = 6) {
  const size = Math.max(4, Number(length) || 6);
  return Array.from({ length: size }, () => Math.floor(Math.random() * 10)).join('');
}

function addMinutesIso(minutes) {
  return new Date(Date.now() + Number(minutes || 0) * 60 * 1000).toISOString();
}

function isExpired(isoValue) {
  if (!isoValue) return true;
  const date = new Date(isoValue);
  return Number.isNaN(date.getTime()) || date.getTime() < Date.now();
}

function parseEmailAddress(input) {
  const value = String(input || '').trim();
  if (!value) return null;

  const angleMatch = value.match(/^(.*)<([^>]+)>$/);
  if (angleMatch) {
    const name = angleMatch[1].trim().replace(/^"|"$/g, '');
    const email = angleMatch[2].trim();
    if (!email) return null;
    return name ? { email, name } : { email };
  }

  return { email: value };
}

async function sendEmailMessage({ to, subject, html, text }) {
  const recipient = parseEmailAddress(to);
  if (!recipient?.email) return { skipped: true, reason: 'missing_recipient' };

  if (!SENDGRID_API_KEY) {
    console.log('Email skipped: SendGrid API key not configured', { to: recipient.email, subject });
    return { skipped: true, reason: 'sendgrid_not_configured' };
  }

  const sender = parseEmailAddress(EMAIL_FROM);
  if (!sender?.email) {
    console.error('Email skipped: EMAIL_FROM is invalid');
    return { ok: false, error: 'EMAIL_FROM is invalid' };
  }

  const safeSubject = String(subject || '').trim();
  const safeText = String(text || '').trim();
  const safeHtml = String(html || '').trim() || `<p>${safeText.replace(/</g, '&lt;')}</p>`;

  try {
    const response = await fetch('https://api.sendgrid.com/v3/mail/send', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${SENDGRID_API_KEY}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        personalizations: [{ to: [recipient] }],
        from: sender,
        subject: safeSubject,
        content: [
          { type: 'text/plain', value: safeText || safeSubject || 'ChristHelper notification' },
          { type: 'text/html', value: safeHtml }
        ]
      })
    });

    if (!response.ok) {
      const errorBody = await response.text();
      console.error('Email send failed:', response.status, errorBody);
      return { ok: false, error: `SendGrid API error ${response.status}` };
    }

    return { ok: true, id: response.headers.get('x-message-id') || '' };
  } catch (error) {
    console.error('Email send failed:', error.message);
    return { ok: false, error: error.message || 'Email send failed' };
  }
}

function escapeHtml(value) {
  return String(value || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatProjectLink(projectId) {
  return `${FRONTEND_URL}/project.html?id=${encodeURIComponent(String(projectId || ''))}`;
}

function emailTemplate({ title, intro, details = [], ctaLabel = '', ctaUrl = '', footer = 'Thank you for using ChristHelper.' }) {
  const listHtml = details.length
    ? `<ul>${details.map((item) => `<li>${escapeHtml(item)}</li>`).join('')}</ul>`
    : '';
  const ctaHtml = ctaUrl && ctaLabel
    ? `<p><a href="${escapeHtml(ctaUrl)}" style="display:inline-block;padding:12px 18px;background:#2a7b5f;color:#ffffff;text-decoration:none;border-radius:10px;">${escapeHtml(ctaLabel)}</a></p>`
    : '';
  return `
    <div style="font-family:Arial,sans-serif;max-width:640px;margin:0 auto;padding:24px;color:#1f2937;">
      <div style="font-size:22px;font-weight:700;margin-bottom:12px;">${escapeHtml(title)}</div>
      <p style="line-height:1.6;">${escapeHtml(intro)}</p>
      ${listHtml}
      ${ctaHtml}
      <p style="line-height:1.6;color:#6b7280;margin-top:20px;">${escapeHtml(footer)}</p>
    </div>
  `;
}

function textTemplate(intro, details = [], footer = 'Thank you for using ChristHelper.') {
  return [intro, details.length ? '' : null, ...details, '', footer].filter((v) => v !== null).join('\n');
}

function isProjectExpiredForEngagement(project) {
  const expiry = String(project?.campaign_expiry_date || '').trim();
  if (!expiry) return false;
  const expiryDate = new Date(`${expiry}T23:59:59`);
  return !Number.isNaN(expiryDate.getTime()) && expiryDate.getTime() < Date.now();
}

function getLatestEngagementRequests(db, limit = ENGAGEMENT_EMAIL_LIMIT) {
  return db.projects
    .map((project) => normalizeProject(project))
    .filter((project) => isProjectPubliclyVisible(project))
    .filter((project) => String(project.status || 'active').toLowerCase() === 'active')
    .filter((project) => !isProjectExpiredForEngagement(project))
    .sort((a, b) => (Date.parse(b.created_at || '') || 0) - (Date.parse(a.created_at || '') || 0))
    .slice(0, limit);
}

function requestSummary(project) {
  const summary = String(project?.short_summary || project?.summary || project?.description || '').trim();
  return summary.length > 180 ? `${summary.slice(0, 177).trim()}...` : summary;
}

function engagementEmailTemplate({ user, requests }) {
  const exploreUrl = `${FRONTEND_URL}/explore-projects.html`;
  const homeUrl = `${FRONTEND_URL}/`;
  const unsubscribeUrl = `${FRONTEND_URL}/unsubscribe.html?token=${encodeURIComponent(user.unsubscribe_token || '')}`;
  const requestCards = requests.map((project) => {
    const projectUrl = formatProjectLink(project.id);
    return `
      <tr>
        <td style="padding:18px 0;border-bottom:1px solid #e5e7eb;">
          <div style="font-size:18px;font-weight:700;color:#102a43;margin-bottom:6px;">${escapeHtml(project.title || 'Prayer request')}</div>
          <div style="font-size:14px;line-height:1.6;color:#4b5563;margin-bottom:12px;">${escapeHtml(requestSummary(project) || 'This request needs prayer and support from the community.')}</div>
          <a href="${escapeHtml(projectUrl)}" style="display:inline-block;padding:10px 14px;background:#2563eb;color:#ffffff;text-decoration:none;border-radius:999px;font-weight:700;font-size:13px;">🙏 Pray &amp; Support</a>
        </td>
      </tr>`;
  }).join('');

  return `
    <div style="margin:0;padding:0;background:#eef6ff;font-family:Arial,sans-serif;color:#1f2937;">
      <div style="max-width:680px;margin:0 auto;padding:28px 14px;">
        <div bgcolor="#07111f" style="background-color:#07111f;background-image:linear-gradient(135deg,#07111f 0%,#0b2f55 55%,#0f5d38 100%);border-radius:22px 22px 0 0;padding:30px 28px;color:#ffffff;text-align:center;border-bottom:4px solid #f4c05a;">
          <div style="font-size:13px;letter-spacing:.08em;text-transform:uppercase;color:#dbeafe;font-weight:700;">ChristHelper weekly support</div>
          <h1 style="margin:8px 0 10px;font-size:28px;line-height:1.2;color:#ffffff;text-shadow:0 2px 10px rgba(0,0,0,.35);">Pray for requests that need support</h1>
          <p style="margin:0;font-size:15px;line-height:1.6;color:#e8f1ff;">A few minutes of prayer or a short reply can encourage someone today.</p>
        </div>
        <div style="background:#ffffff;border-radius:0 0 22px 22px;padding:26px;box-shadow:0 16px 45px rgba(15,76,129,.16);">
          <p style="font-size:15px;line-height:1.7;margin:0 0 16px;">Hi ${escapeHtml(user.name || 'friend')}, here are the latest active requests from ChristHelper.</p>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;">${requestCards}</table>
          <div style="text-align:center;margin:26px 0 18px;">
            <a href="${escapeHtml(exploreUrl)}" style="display:inline-block;padding:13px 18px;background:#16a34a;color:#ffffff;text-decoration:none;border-radius:12px;font-weight:700;">Explore Requests</a>
          </div>
          <p style="font-size:13px;line-height:1.6;color:#6b7280;margin:18px 0 0;">Visit <a href="${escapeHtml(homeUrl)}" style="color:#2563eb;">ChristHelper.com</a> to submit a request or support others.</p>
          <p style="font-size:12px;line-height:1.6;color:#6b7280;margin:16px 0 0;">You are receiving this because your ChristHelper email preferences are enabled. <a href="${escapeHtml(unsubscribeUrl)}" style="color:#6b7280;">Unsubscribe</a> or update preferences in your profile.</p>
        </div>
      </div>
    </div>`;
}

function engagementEmailText({ user, requests }) {
  const lines = [
    `Hi ${user.name || 'friend'},`,
    '',
    'Here are the latest active prayer requests from ChristHelper:',
    ''
  ];
  for (const project of requests) {
    lines.push(project.title || 'Prayer request');
    lines.push(requestSummary(project) || 'This request needs prayer and support from the community.');
    lines.push(`Pray & Support: ${formatProjectLink(project.id)}`);
    lines.push('');
  }
  lines.push(`Explore requests: ${FRONTEND_URL}/explore-projects.html`);
  lines.push(`ChristHelper: ${FRONTEND_URL}/`);
  lines.push(`Unsubscribe: ${FRONTEND_URL}/unsubscribe.html?token=${encodeURIComponent(user.unsubscribe_token || '')}`);
  return lines.join('\n');
}

async function sendEngagementEmails({ force = false } = {}) {
  if (!ENGAGEMENT_EMAILS_ENABLED && !force) return { skipped: true, reason: 'engagement_emails_disabled' };

  const db = readDb();
  const requests = getLatestEngagementRequests(db, ENGAGEMENT_EMAIL_LIMIT);
  if (!requests.length) return { skipped: true, reason: 'no_active_requests' };

  const recipients = db.users
    .map((user) => normalizeUser(user))
    .filter((user) => user.is_active !== false)
    .filter((user) => user.email_verified !== false)
    .filter((user) => user.receive_engagement_emails !== false)
    .filter((user) => String(user.email || '').trim());

  // Dated subject so inboxes (e.g. Gmail) don't thread every send together and hide the new content.
  const sendDate = new Date().toLocaleDateString('en-NZ', { day: 'numeric', month: 'short', year: 'numeric', timeZone: process.env.ENGAGEMENT_EMAIL_TIMEZONE || 'Pacific/Auckland' });
  const subject = `Prayer requests that need support – ${sendDate}`;

  let sent = 0;
  let skipped = 0;
  const failures = [];
  for (const user of recipients) {
    const result = await sendEmailMessage({
      to: user.email,
      subject,
      html: engagementEmailTemplate({ user, requests }),
      text: engagementEmailText({ user, requests })
    });
    if (result?.ok) sent += 1;
    else if (result?.skipped) skipped += 1;
    else failures.push({ email: user.email, error: result?.error || 'unknown_error' });
  }

  // Sending can take a while. Re-read the database before saving the send stats so we never
  // overwrite requests, approvals, prayers or users that changed while emails were going out.
  const sentAt = now();
  withDb((latest) => {
    latest.meta = latest.meta || {};
    latest.meta.last_engagement_email_sent_at = sentAt;
    latest.meta.last_engagement_email_recipient_count = recipients.length;
    latest.meta.last_engagement_email_sent_count = sent;
    latest.meta.last_engagement_email_request_ids = requests.map((project) => project.id);
  });

  return {
    ok: true,
    recipients: recipients.length,
    sent,
    skipped,
    failed: failures.length,
    failures,
    requests: requests.map((project) => ({ id: project.id, title: project.title, created_at: project.created_at }))
  };
}

async function runEngagementEmailScheduler() {
  if (!ENGAGEMENT_EMAILS_ENABLED) return;
  const date = new Date();
  if (!ENGAGEMENT_EMAIL_DAYS.has(date.getDay())) return;
  if (date.getHours() < ENGAGEMENT_EMAIL_HOUR) return;

  const todayKey = date.toISOString().slice(0, 10);
  const db = readDb();
  if (db.meta?.last_engagement_email_date_key === todayKey) return;
  db.meta = db.meta || {};
  db.meta.last_engagement_email_date_key = todayKey;
  writeDb(db);

  try {
    const result = await sendEngagementEmails();
    console.log('Engagement email scheduler finished', result);
  } catch (error) {
    console.error('Engagement email scheduler failed', error.message);
  }
}


async function sendProjectCreatorEmail(project, subject, intro, details = []) {
  const db = readDb();
  const owner = db.users.find((item) => item.id === project?.created_by);
  const to = owner?.email || project?.contact_email || '';
  return sendEmailMessage({
    to,
    subject,
    html: emailTemplate({ title: subject, intro, details, ctaLabel: project?.id ? 'View request' : '', ctaUrl: project?.id ? formatProjectLink(project.id) : '' }),
    text: textTemplate(intro, [...details, project?.id ? `View request: ${formatProjectLink(project.id)}` : ''].filter(Boolean))
  });
}

async function sendAdminDonationNotification(donation, project = null) {
  if (!ADMIN_NOTIFICATION_EMAIL) return { skipped: true, reason: 'admin_notification_email_missing' };
  const subject = project ? 'New donation received on ChristHelper project' : 'New ChristHelper donation received';
  const details = [
    `Type: ${project ? 'Request donation' : 'Platform support'}`,
    `Donor: ${donation?.donor_name || 'Anonymous'}`,
    donation?.donor_email ? `Donor email: ${donation.donor_email}` : '',
    `Request amount: ${Number(donation?.amount_project || 0).toFixed(2)} ${String(donation?.currency || CURRENCY).toUpperCase()}`,
    `Platform amount: ${Number(donation?.amount_platform || 0).toFixed(2)} ${String(donation?.currency || CURRENCY).toUpperCase()}`,
    project?.title ? `Project: ${project.title}` : '',
    donation?.donor_message ? `Message: ${donation.donor_message}` : ''
  ].filter(Boolean);
  return sendEmailMessage({
    to: ADMIN_NOTIFICATION_EMAIL,
    subject,
    html: emailTemplate({ title: subject, intro: 'A new donation has been recorded in ChristHelper.', details }),
    text: textTemplate('A new donation has been recorded in ChristHelper.', details)
  });
}


async function sendAdminFeedbackNotification(feedback) {
  const recipient = ADMIN_NOTIFICATION_EMAIL || 'flavionevesdasilva@thecodehelper.com';
  const isVolunteer = feedback?.type === 'Volunteer Application';
  const subject = isVolunteer ? 'New ChristHelper volunteer application' : 'New ChristHelper feedback received';
  const details = [
    `Date/Time: ${feedback?.created_at || ''}`,
    `Name: ${feedback?.name || ''}`,
    `Email: ${feedback?.email || ''}`,
    `Feedback Type: ${feedback?.type || ''}`,
    feedback?.request_id ? `Request ID: ${feedback.request_id}` : '',
    `Message: ${feedback?.message || ''}`
  ].filter(Boolean);

  return sendEmailMessage({
    to: recipient,
    subject,
    html: emailTemplate({ title: subject, intro: isVolunteer ? 'Someone applied to volunteer with ChristHelper.' : 'A user submitted feedback on ChristHelper.', details }),
    text: textTemplate(isVolunteer ? 'Someone applied to volunteer with ChristHelper.' : 'A user submitted feedback on ChristHelper.', details)
  });
}

function extractBearerUser(req) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  if (!token) return null;
  try {
    return jwt.verify(token, JWT_SECRET);
  } catch (error) {
    return null;
  }
}

async function handleProjectResponseNotifications({ kind, project, item, actorUser }) {
  if (!project || !item) return;
  // Country is shared only when the person did not choose to stay anonymous.
  const isAnonymous = Boolean(item.is_anonymous);
  const fromName = isAnonymous ? 'Anonymous' : (item.name || 'Anonymous');
  const countryLabel = isAnonymous ? '' : formatCountryLabel(item.country, item.continent);

  if (kind === 'prayer') {
    await sendProjectCreatorEmail(
      project,
      countryLabel ? `New prayer from ${item.country} for your request` : 'New prayer received for your request',
      countryLabel
        ? `Someone in ${item.country} has just prayed for your request on ChristHelper.`
        : 'Someone has just sent a prayer for your request on ChristHelper.',
      [
        `Project: ${project.title || ''}`,
        `From: ${fromName}`,
        countryLabel ? `Praying from: ${countryLabel}` : '',
        item.message ? `Words of encouragement: ${item.message}` : ''
      ].filter(Boolean)
    );

    // Thank the person who prayed: use the email they typed, or their account email when logged in.
    const prayerEmail = item.email || actorUser?.email;
    if (prayerEmail) {
      await sendEmailMessage({
        to: prayerEmail,
        subject: 'Thank you for submitting a prayer',
        html: emailTemplate({
          title: 'Thank you for praying',
          intro: 'Your prayer was shared successfully on ChristHelper.',
          details: [
            project.title ? `Project: ${project.title}` : '',
            countryLabel ? `Shared as praying from: ${countryLabel}` : ''
          ].filter(Boolean),
          ctaLabel: 'View request',
          ctaUrl: formatProjectLink(project.id)
        }),
        text: textTemplate('Your prayer was shared successfully on ChristHelper.', [project.title ? `Project: ${project.title}` : '', `View request: ${formatProjectLink(project.id)}`].filter(Boolean))
      });
    }
    return;
  }

  await sendProjectCreatorEmail(
    project,
    'New reply received for your request',
    'Someone has submitted a new reply for your request on ChristHelper.',
    [
      `Project: ${project.title || ''}`,
      `From: ${fromName}`,
      countryLabel ? `Country: ${countryLabel}` : '',
      item.type ? `Reply type: ${item.type}` : '',
      item.message ? `Reply: ${item.message}` : ''
    ].filter(Boolean)
  );

  if (item.email || actorUser?.email) {
    const helperEmail = item.email || actorUser?.email;
    await sendEmailMessage({
      to: helperEmail,
      subject: 'Thank you for your reply',
      html: emailTemplate({
        title: 'Thank you for responding',
        intro: 'Your reply was shared successfully on ChristHelper.',
        details: [project.title ? `Project: ${project.title}` : '', item.type ? `Reply type: ${item.type}` : ''].filter(Boolean),
        ctaLabel: 'View request',
        ctaUrl: formatProjectLink(project.id)
      }),
      text: textTemplate('Your reply was shared successfully on ChristHelper.', [project.title ? `Project: ${project.title}` : '', `View request: ${formatProjectLink(project.id)}`].filter(Boolean))
    });
  }
}

async function handleDonationNotifications(donation) {
  if (!donation || donation.payment_status !== 'paid') return;
  const db = readDb();
  const project = donation.project_id ? db.projects.find((item) => item.id === donation.project_id) : null;

  if (project) {
    await sendProjectCreatorEmail(
      project,
      'New donation received for your request',
      'A new donation has been completed for your request on ChristHelper.',
      [
        `Project: ${project.title || ''}`,
        `Donor: ${donation.donor_name || 'Anonymous'}`,
        donation.donor_email ? `Donor email: ${donation.donor_email}` : '',
        `Request amount: ${Number(donation.amount_project || 0).toFixed(2)} ${String(donation.currency || CURRENCY).toUpperCase()}`,
        Number(donation.amount_platform || 0) > 0 ? `Support for ChristHelper: ${Number(donation.amount_platform || 0).toFixed(2)} ${String(donation.currency || CURRENCY).toUpperCase()}` : '',
        donation.donor_message ? `Message: ${donation.donor_message}` : ''
      ].filter(Boolean)
    );
  }

  if (donation.donor_email) {
    await sendEmailMessage({
      to: donation.donor_email,
      subject: 'Thank you for your donation',
      html: emailTemplate({
        title: 'Thank you for your donation',
        intro: project
          ? 'Your donation was completed successfully and recorded on ChristHelper.'
          : 'Your support for ChristHelper was completed successfully.',
        details: [
          project?.title ? `Project: ${project.title}` : '',
          `Request amount: ${Number(donation.amount_project || 0).toFixed(2)} ${String(donation.currency || CURRENCY).toUpperCase()}`,
          `Platform amount: ${Number(donation.amount_platform || 0).toFixed(2)} ${String(donation.currency || CURRENCY).toUpperCase()}`
        ].filter(Boolean),
        ctaLabel: project ? 'View request' : '',
        ctaUrl: project ? formatProjectLink(project.id) : ''
      }),
      text: textTemplate(
        project ? 'Your donation was completed successfully and recorded on ChristHelper.' : 'Your support for ChristHelper was completed successfully.',
        [
          project?.title ? `Project: ${project.title}` : '',
          `Request amount: ${Number(donation.amount_project || 0).toFixed(2)} ${String(donation.currency || CURRENCY).toUpperCase()}`,
          `Platform amount: ${Number(donation.amount_platform || 0).toFixed(2)} ${String(donation.currency || CURRENCY).toUpperCase()}`,
          project ? `View request: ${formatProjectLink(project.id)}` : ''
        ].filter(Boolean)
      )
    });
  }

  await sendAdminDonationNotification(donation, project);
}

function sumStripeBalanceAmounts(entries = [], currency = CURRENCY) {
  const target = String(currency || '').toLowerCase();
  return entries
    .filter((item) => String(item.currency || '').toLowerCase() === target)
    .reduce((sum, item) => sum + Number(item.amount || 0), 0);
}

function mapStripeBalanceTransaction(item) {
  return {
    id: item.id,
    type: item.type || item.reporting_category || 'transaction',
    amount: Number(item.amount || 0) / 100,
    fee: Number(item.fee || 0) / 100,
    net: Number(item.net || 0) / 100,
    currency: String(item.currency || CURRENCY).toUpperCase(),
    description: item.description || '',
    created: item.created ? new Date(item.created * 1000).toISOString() : null,
    available_on: item.available_on ? new Date(item.available_on * 1000).toISOString() : null,
    source: typeof item.source === 'string'
      ? item.source
      : (item.source && typeof item.source === 'object' ? item.source.id || '' : ''),
    status: item.status || ''
  };
}


const COUNTRY_TO_CONTINENT = {
  'Afghanistan': 'Asia',
  'Albania': 'Europe',
  'Algeria': 'Africa',
  'Argentina': 'South America',
  'Australia': 'Oceania',
  'Austria': 'Europe',
  'Bangladesh': 'Asia',
  'Belgium': 'Europe',
  'Bolivia': 'South America',
  'Botswana': 'Africa',
  'Brazil': 'South America',
  'Bulgaria': 'Europe',
  'Cambodia': 'Asia',
  'Cameroon': 'Africa',
  'Canada': 'North America',
  'Chile': 'South America',
  'China': 'Asia',
  'Colombia': 'South America',
  'Costa Rica': 'North America',
  'Croatia': 'Europe',
  'Czech Republic': 'Europe',
  'Denmark': 'Europe',
  'Dominican Republic': 'North America',
  'Ecuador': 'South America',
  'Egypt': 'Africa',
  'El Salvador': 'North America',
  'Estonia': 'Europe',
  'Ethiopia': 'Africa',
  'Finland': 'Europe',
  'France': 'Europe',
  'Germany': 'Europe',
  'Ghana': 'Africa',
  'Greece': 'Europe',
  'Guatemala': 'North America',
  'Haiti': 'North America',
  'Honduras': 'North America',
  'Hungary': 'Europe',
  'India': 'Asia',
  'Indonesia': 'Asia',
  'Ireland': 'Europe',
  'Israel': 'Asia',
  'Italy': 'Europe',
  'Jamaica': 'North America',
  'Japan': 'Asia',
  'Kenya': 'Africa',
  'Malaysia': 'Asia',
  'Mexico': 'North America',
  'Morocco': 'Africa',
  'Mozambique': 'Africa',
  'Myanmar': 'Asia',
  'Namibia': 'Africa',
  'Nepal': 'Asia',
  'Netherlands': 'Europe',
  'New Zealand': 'Oceania',
  'Nicaragua': 'North America',
  'Nigeria': 'Africa',
  'Norway': 'Europe',
  'Pakistan': 'Asia',
  'Panama': 'North America',
  'Paraguay': 'South America',
  'Peru': 'South America',
  'Philippines': 'Asia',
  'Poland': 'Europe',
  'Portugal': 'Europe',
  'Romania': 'Europe',
  'Russia': 'Europe',
  'Rwanda': 'Africa',
  'Saudi Arabia': 'Asia',
  'Singapore': 'Asia',
  'South Africa': 'Africa',
  'South Korea': 'Asia',
  'Spain': 'Europe',
  'Sri Lanka': 'Asia',
  'Sweden': 'Europe',
  'Switzerland': 'Europe',
  'Tanzania': 'Africa',
  'Thailand': 'Asia',
  'Uganda': 'Africa',
  'Ukraine': 'Europe',
  'United Kingdom': 'Europe',
  'UK': 'Europe',
  'United States': 'North America',
  'USA': 'North America',
  'Uruguay': 'South America',
  'Venezuela': 'South America',
  'Vietnam': 'Asia',
  'Zambia': 'Africa',
  'Zimbabwe': 'Africa'
};

// Full ISO 3166 list grouped by continent (same groups as the frontend country picker).
// Country names come from Intl.DisplayNames so they match what browsers show.
const CONTINENT_CODE_GROUPS = {
  'Africa': 'DZ AO BJ BW BF BI CM CV CF TD KM CG CD CI DJ EG GQ ER SZ ET GA GM GH GN GW KE LS LR LY MG MW ML MR MU YT MA MZ NA NE NG RE RW SH ST SN SC SL SO ZA SS SD TZ TG TN UG EH ZM ZW',
  'Antarctica': 'AQ BV TF HM GS',
  'Asia': 'AF AM AZ BH BD BT IO BN KH CN CX CC CY GE HK IN ID IR IQ IL JP JO KZ KP KR KW KG LA LB MO MY MV MN MM NP OM PK PS PH QA SA SG LK SY TW TJ TH TL TR TM AE UZ VN YE',
  'Europe': 'AX AL AD AT BY BE BA BG HR CZ DK EE FO FI FR DE GI GR GG HU IS IE IM IT JE LV LI LT LU MT MD MC ME NL MK NO PL PT RO RU SM RS SK SI ES SJ SE CH UA GB VA',
  'North America': 'AI AG AW BS BB BZ BM BQ KY CR CU CW DM DO SV GL GD GP GT HT HN JM MQ MX MS NI PA PR BL KN LC MF PM VC SX TC TT US UM VG VI CA',
  'Oceania': 'AS AU CK FJ PF GU KI MH FM NR NC NZ NU NF MP PW PG PN WS SB TK TO TV VU WF',
  'South America': 'AR BO BR CL CO EC FK GF GY PY PE SR UY VE'
};
const VALID_CONTINENTS = new Set(Object.keys(CONTINENT_CODE_GROUPS));

(function addIsoCountriesToContinentMap() {
  let displayNames = null;
  try {
    displayNames = new Intl.DisplayNames(['en'], { type: 'region' });
  } catch (error) {
    displayNames = null;
  }
  if (!displayNames) return;
  for (const [continent, codes] of Object.entries(CONTINENT_CODE_GROUPS)) {
    for (const code of codes.split(' ')) {
      try {
        const name = displayNames.of(code);
        if (name && name !== code && !COUNTRY_TO_CONTINENT[name]) COUNTRY_TO_CONTINENT[name] = continent;
      } catch (error) { /* unknown code in this ICU build */ }
    }
  }
})();

const COUNTRY_LOOKUP = Object.keys(COUNTRY_TO_CONTINENT).reduce((acc, name) => {
  acc[name.toLowerCase()] = name;
  return acc;
}, {});

function detectContinentFromCountry(country) {
  const normalized = String(country || '').trim();
  if (!normalized) return '';
  const canonical = COUNTRY_TO_CONTINENT[normalized] ? normalized : COUNTRY_LOOKUP[normalized.toLowerCase()];
  return canonical ? COUNTRY_TO_CONTINENT[canonical] : '';
}

// Returns the canonical country name when it is a known country, otherwise ''.
function canonicalCountry(value) {
  const normalized = String(value || '').trim().slice(0, 80);
  if (!normalized) return '';
  if (COUNTRY_TO_CONTINENT[normalized]) return normalized;
  return COUNTRY_LOOKUP[normalized.toLowerCase()] || '';
}

// Country + continent for a user. A continent sent by the browser is used only when the
// server cannot work it out itself (browser and server country names can differ slightly).
function resolveCountryAndContinent(countryInput, continentInput) {
  const raw = String(countryInput || '').trim().slice(0, 80);
  const country = canonicalCountry(raw) || raw;
  const clientContinent = String(continentInput || '').trim();
  const continent = detectContinentFromCountry(country) || (VALID_CONTINENTS.has(clientContinent) ? clientContinent : '');
  return { country, continent: country ? continent : '' };
}

// "Brazil" / "Brazil (South America)" style label for emails.
function formatCountryLabel(country, continent) {
  if (!country) return '';
  return continent ? `${country} (${continent})` : country;
}

function normalizeUser(user) {
  if (!user || typeof user !== 'object') return user;

  if (!Object.prototype.hasOwnProperty.call(user, 'stripe_account_id')) user.stripe_account_id = '';
  if (!Object.prototype.hasOwnProperty.call(user, 'stripe_onboarding_complete')) user.stripe_onboarding_complete = false;
  if (!Object.prototype.hasOwnProperty.call(user, 'stripe_charges_enabled')) user.stripe_charges_enabled = false;
  if (!Object.prototype.hasOwnProperty.call(user, 'stripe_payouts_enabled')) user.stripe_payouts_enabled = false;
  if (!Object.prototype.hasOwnProperty.call(user, 'stripe_details_submitted')) user.stripe_details_submitted = false;

  if (!Object.prototype.hasOwnProperty.call(user, 'country')) user.country = '';
  if (!user.continent && user.country) user.continent = detectContinentFromCountry(user.country) || '';
  if (!Object.prototype.hasOwnProperty.call(user, 'continent')) user.continent = '';
  if (!Object.prototype.hasOwnProperty.call(user, 'organization_name')) user.organization_name = '';
  if (!Object.prototype.hasOwnProperty.call(user, 'show_email_publicly')) user.show_email_publicly = false;
  if (!Object.prototype.hasOwnProperty.call(user, 'allow_financial_support')) user.allow_financial_support = true;
  if (!Object.prototype.hasOwnProperty.call(user, 'allow_prayer_requests')) user.allow_prayer_requests = true;
  if (!Object.prototype.hasOwnProperty.call(user, 'allow_replies')) user.allow_replies = true;
  if (!Object.prototype.hasOwnProperty.call(user, 'hide_archived_projects')) user.hide_archived_projects = false;
  if (!Object.prototype.hasOwnProperty.call(user, 'exclude_closed_projects')) user.exclude_closed_projects = false;
  if (!Object.prototype.hasOwnProperty.call(user, 'is_active')) user.is_active = true;
  if (!Object.prototype.hasOwnProperty.call(user, 'deactivated_at')) user.deactivated_at = null;
  if (!Object.prototype.hasOwnProperty.call(user, 'email_verified')) user.email_verified = true;
  if (!Object.prototype.hasOwnProperty.call(user, 'email_verification_code')) user.email_verification_code = '';
  if (!Object.prototype.hasOwnProperty.call(user, 'email_verification_expires_at')) user.email_verification_expires_at = null;
  if (!Object.prototype.hasOwnProperty.call(user, 'email_verified_at')) user.email_verified_at = null;
  if (!Object.prototype.hasOwnProperty.call(user, 'reset_password_code')) user.reset_password_code = '';
  if (!Object.prototype.hasOwnProperty.call(user, 'reset_password_expires_at')) user.reset_password_expires_at = null;
  if (!Object.prototype.hasOwnProperty.call(user, 'terms_accepted')) user.terms_accepted = true;
  if (!Object.prototype.hasOwnProperty.call(user, 'terms_accepted_at')) user.terms_accepted_at = null;
  if (!Object.prototype.hasOwnProperty.call(user, 'receive_engagement_emails')) user.receive_engagement_emails = true;
  if (!Object.prototype.hasOwnProperty.call(user, 'unsubscribe_token')) user.unsubscribe_token = createId();
  if (!user.unsubscribe_token) user.unsubscribe_token = createId();
  if (!Object.prototype.hasOwnProperty.call(user, 'unsubscribed_at')) user.unsubscribed_at = null;

  return user;
}

function normalizeProject(project) {
  if (!project || typeof project !== 'object') return project;

  if (!Object.prototype.hasOwnProperty.call(project, 'owner_can_receive_payments')) project.owner_can_receive_payments = false;
  if (!Object.prototype.hasOwnProperty.call(project, 'archived')) project.archived = false;
  if (!Object.prototype.hasOwnProperty.call(project, 'excluded')) project.excluded = false;

  if (!Object.prototype.hasOwnProperty.call(project, 'funding_goal_currency')) {
    project.funding_goal_currency = project.needs_financial_support ? 'USD' : '';
  }

  if (!Object.prototype.hasOwnProperty.call(project, 'campaign_expiry_date')) {
    project.campaign_expiry_date = '';
  }

  if (!Object.prototype.hasOwnProperty.call(project, 'alternative_payment_info')) {
    project.alternative_payment_info = '';
  }

  if (!Object.prototype.hasOwnProperty.call(project, 'is_anonymous')) {
    project.is_anonymous = false;
  }

  if (!Object.prototype.hasOwnProperty.call(project, 'responses_public')) {
    project.responses_public = true;
  }

  if (!Object.prototype.hasOwnProperty.call(project, 'project_links')) {
    project.project_links = [];
  }

  if (!Array.isArray(project.project_links)) {
    project.project_links = [];
  }

  if (!Object.prototype.hasOwnProperty.call(project, 'last_donation_at')) {
    project.last_donation_at = null;
  }

  if (!Object.prototype.hasOwnProperty.call(project, 'financial_denied')) {
    project.financial_denied = false;
  }

  if (!Object.prototype.hasOwnProperty.call(project, 'denied_reason')) {
    project.denied_reason = '';
  }

  if (!Object.prototype.hasOwnProperty.call(project, 'cancellation_reason')) {
    project.cancellation_reason = '';
  }

  if (!Object.prototype.hasOwnProperty.call(project, 'cancelled_at')) {
    project.cancelled_at = null;
  }

  if (!project.continent && project.country) {
    project.continent = detectContinentFromCountry(project.country) || '';
  }

  return project;
}


function isProjectPubliclyVisible(project) {
  if (!project || typeof project !== 'object') return false;

  const status = String(project.status || 'active').toLowerCase();
  const visibility = String(project.visibility || '').toLowerCase();
  const fullyViewable = project.fully_viewable !== false && project.is_fully_viewable !== false;

  if (project.excluded || project.is_excluded) return false;
  if (project.archived || project.is_archived) return false;
  if (!fullyViewable) return false;
  if (['draft', 'inactive', 'cancelled', 'restricted', 'hidden'].includes(status)) return false;
  if (visibility && ['private', 'restricted', 'hidden', 'draft'].includes(visibility)) return false;
  if (project.display_approved === false) return false;
  if (project.approved_for_display === false) return false;
  if (project.publicly_visible === false) return false;
  if (project.is_public === false) return false;
  if (project.needs_financial_support) {
    if (project.admin_reviewed === false) return false;
    if (!project.funding_approved) return false;
  }

  return true;
}

function normalizeDonation(donation) {
  if (!donation || typeof donation !== 'object') return donation;

  if (!Object.prototype.hasOwnProperty.call(donation, 'stripe_payment_intent_id')) donation.stripe_payment_intent_id = '';
  if (!Object.prototype.hasOwnProperty.call(donation, 'processed_at')) donation.processed_at = null;
  if (!Object.prototype.hasOwnProperty.call(donation, 'checkout_session_status')) donation.checkout_session_status = '';
  if (!Object.prototype.hasOwnProperty.call(donation, 'donor_message')) donation.donor_message = '';

  return donation;
}

function normalizeFeedback(feedback) {
  if (!feedback || typeof feedback !== 'object') return feedback;
  if (!Object.prototype.hasOwnProperty.call(feedback, 'id')) feedback.id = createId();
  if (!Object.prototype.hasOwnProperty.call(feedback, 'name')) feedback.name = '';
  if (!Object.prototype.hasOwnProperty.call(feedback, 'email')) feedback.email = '';
  if (!Object.prototype.hasOwnProperty.call(feedback, 'type')) feedback.type = 'Other';
  if (!Object.prototype.hasOwnProperty.call(feedback, 'message')) feedback.message = '';
  if (!Object.prototype.hasOwnProperty.call(feedback, 'request_id')) feedback.request_id = '';
  if (!Object.prototype.hasOwnProperty.call(feedback, 'status')) feedback.status = 'New';
  if (!Object.prototype.hasOwnProperty.call(feedback, 'created_at')) feedback.created_at = now();
  if (!Object.prototype.hasOwnProperty.call(feedback, 'reviewed_at')) feedback.reviewed_at = null;
  return feedback;
}


function syncProjectFundingEligibility(db) {
  const userMap = new Map(db.users.map((user) => [user.id, user]));
  for (const project of db.projects) {
    const owner = userMap.get(project.created_by);
    project.owner_can_receive_payments = Boolean(owner?.stripe_charges_enabled && owner?.allow_financial_support !== false);
  }
}

function createSeedData() {
  const adminId = createId();
  const project1 = createId();
  const project2 = createId();
  const project3 = createId();

  const seeded = {
    meta: {
      version: 5,
      created_at: now()
    },
    users: [
      normalizeUser({
        id: adminId,
        name: 'ChristHelper Admin',
        email: 'admin@christhelper.local',
        password_hash: bcrypt.hashSync('admin123', 10),
        role: 'admin',
        created_at: now()
      })
    ],
    projects: [
      normalizeProject({
        id: project1,
        title: 'Youth Outreach Weekend in Auckland',
        summary: 'Local church seeking prayer, volunteers, and small funding support for a youth outreach weekend.',
        description: 'We are organizing a youth outreach weekend with worship, games, testimonies, and evangelism activities. We need volunteers, prayer covering, and support for transport and food.',
        country: 'New Zealand',
        continent: 'Oceania',
        city: 'Auckland',
        category: 'Youth ministry',
        help_types: ['Prayer', 'Volunteer', 'Financial support'],
        requester_name: 'Pastor Daniel',
        organization_name: 'Hope Community Church',
        church_ministry_linked: 'Hope Community Church',
        contact_email: 'pastor@example.com',
        urgency: 'high',
        is_online: false,
        needs_financial_support: true,
        funding_goal: 1200,
        funding_goal_currency: 'USD',
        campaign_expiry_date: '2026-06-30',
        project_links: ['https://example.com/youth-outreach'],
        funding_approved: true,
        amount_raised: 350,
        admin_reviewed: true,
        verified_ministry: true,
        status: 'active',
        timeline: 'May 2026',
        who_benefits: 'Teenagers and young adults in the community',
        why_it_matters: 'Many youth are disconnected from church and need hope, mentoring, and community.',
        created_by: adminId,
        created_at: now(),
        owner_can_receive_payments: false,
        archived: false,
        excluded: false
      }),
      normalizeProject({
        id: project2,
        title: 'Bible Distribution for Rural Families',
        summary: 'Mission project requesting prayer and financial support to distribute Bibles in remote communities.',
        description: 'A mission team is preparing a Bible distribution trip for remote communities with limited access to Christian resources. Support is needed for travel, printing, and prayer.',
        country: 'Brazil',
        continent: 'South America',
        city: 'Manaus',
        category: 'Bible distribution',
        help_types: ['Prayer', 'Financial support', 'Guidance'],
        requester_name: 'Missionary Ana',
        organization_name: 'Grace Missions',
        church_ministry_linked: 'Grace Missions',
        contact_email: 'ana@example.com',
        urgency: 'normal',
        is_online: false,
        needs_financial_support: true,
        funding_goal: 2500,
        funding_goal_currency: 'USD',
        campaign_expiry_date: '2026-07-15',
        project_links: ['https://example.com/bible-distribution', 'https://instagram.com/exampleministry'],
        funding_approved: true,
        amount_raised: 900,
        admin_reviewed: true,
        verified_ministry: false,
        status: 'active',
        timeline: 'June 2026',
        who_benefits: 'Families in remote river communities',
        why_it_matters: 'Access to Scripture is limited and many families have requested Bibles and study material.',
        created_by: adminId,
        created_at: now(),
        owner_can_receive_payments: false,
        archived: false,
        excluded: false
      }),
      normalizeProject({
        id: project3,
        title: 'Christian Media Website Launch',
        summary: 'A Christian media team needs mentorship, technical guidance, and prayer to launch a discipleship website.',
        description: 'We are building a Christian media website with articles, devotionals, and teaching resources. We need advice on launch strategy, content planning, and volunteers for editing.',
        country: 'United States',
        continent: 'North America',
        city: 'Online',
        category: 'Christian media',
        help_types: ['Prayer', 'Mentorship', 'Services'],
        requester_name: 'Sarah Lee',
        organization_name: 'Light Online',
        church_ministry_linked: '',
        contact_email: 'sarah@example.com',
        urgency: 'low',
        is_online: true,
        needs_financial_support: false,
        funding_goal: 0,
        funding_goal_currency: '',
        campaign_expiry_date: '',
        project_links: ['https://example.com/light-online'],
        funding_approved: false,
        amount_raised: 0,
        admin_reviewed: true,
        verified_ministry: false,
        status: 'active',
        timeline: 'Ongoing',
        who_benefits: 'Online readers and small groups',
        why_it_matters: 'Many people need accessible digital discipleship resources.',
        created_by: adminId,
        created_at: now(),
        owner_can_receive_payments: false,
        archived: false,
        excluded: false
      })
    ],
    prayers: [],
    replies: [],
    donations: [],
    updates: [
      { id: createId(), project_id: project1, title: 'Project created', content: 'Thank you for standing with this need. We will post updates as support comes in.', created_at: now() },
      { id: createId(), project_id: project2, title: 'Project created', content: 'Thank you for standing with this need. We will post updates as support comes in.', created_at: now() },
      { id: createId(), project_id: project3, title: 'Project created', content: 'Thank you for standing with this need. We will post updates as support comes in.', created_at: now() }
    ],
    reports: [],
    feedback: []
  };

  syncProjectFundingEligibility(seeded);
  return seeded;
}

function hasSQLiteState() {
  const row = sqlite.prepare('SELECT value FROM app_state WHERE key = ?').get('main');
  return Boolean(row && row.value);
}

function importLegacyJsonIfPresent() {
  if (!fs.existsSync(LEGACY_DATA_FILE)) return null;
  const raw = fs.readFileSync(LEGACY_DATA_FILE, 'utf8').trim();
  if (!raw) return null;
  return JSON.parse(raw);
}

function persistDb(db) {
  sqlite.prepare(`
    INSERT INTO app_state (key, value, updated_at)
    VALUES (?, ?, ?)
    ON CONFLICT(key) DO UPDATE SET
      value = excluded.value,
      updated_at = excluded.updated_at
  `).run('main', JSON.stringify(db), now());
}

function readDb() {
  if (!hasSQLiteState()) {
    const imported = importLegacyJsonIfPresent();
    const seeded = imported || createSeedData();
    persistDb(seeded);
    return seeded;
  }

  const row = sqlite.prepare('SELECT value FROM app_state WHERE key = ?').get('main');
  const raw = String(row?.value || '').trim();
  if (!raw) {
    const seeded = createSeedData();
    persistDb(seeded);
    return seeded;
  }

  const db = JSON.parse(raw);
  let changed = false;

  for (const key of ['users', 'projects', 'prayers', 'replies', 'donations', 'updates', 'reports', 'feedback']) {
    if (!Array.isArray(db[key])) {
      db[key] = [];
      changed = true;
    }
  }

  if (!db.meta || typeof db.meta !== 'object') {
    db.meta = { version: 5, created_at: now() };
    changed = true;
  } else if (!db.meta.version || db.meta.version < 5) {
    db.meta.version = 5;
    changed = true;
  }

  for (const user of db.users) {
    const before = JSON.stringify(user);
    normalizeUser(user);
    if (before !== JSON.stringify(user)) changed = true;
  }

  for (const project of db.projects) {
    const before = JSON.stringify(project);
    normalizeProject(project);
    if (before !== JSON.stringify(project)) changed = true;
  }

  for (const donation of db.donations) {
    const before = JSON.stringify(donation);
    normalizeDonation(donation);
    if (before !== JSON.stringify(donation)) changed = true;
  }

  for (const feedback of db.feedback) {
    const before = JSON.stringify(feedback);
    normalizeFeedback(feedback);
    if (before !== JSON.stringify(feedback)) changed = true;
  }

  if (!db.users.find((u) => u.email === 'admin@christhelper.local')) {
    db.users.push(normalizeUser({
      id: createId(),
      name: 'ChristHelper Admin',
      email: 'admin@christhelper.local',
      password_hash: bcrypt.hashSync('admin123', 10),
      role: 'admin',
      created_at: now()
    }));
    changed = true;
  }

  syncProjectFundingEligibility(db);
  if (changed) writeDb(db);
  return db;
}

function writeDb(db) {
  syncProjectFundingEligibility(db);
  persistDb(db);
}

function withDb(action) {
  const db = readDb();
  const result = action(db);
  writeDb(db);
  return result;
}

function getAdminUserView(db, user) {
  if (!user) return null;
  const projectCount = db.projects.filter((item) => item.created_by === user.id).length;
  const activeProjectCount = db.projects.filter((item) => item.created_by === user.id && String(item.status || 'active') === 'active' && !item.archived && !item.excluded).length;
  const donationCount = db.donations.filter((item) => item.project_id && db.projects.some((project) => project.id === item.project_id && project.created_by === user.id)).length;

  return {
    ...publicUser(user),
    created_at: user.created_at || null,
    last_login_at: user.last_login_at || null,
    project_count: projectCount,
    active_project_count: activeProjectCount,
    donation_count: donationCount
  };
}

// Biblical avatars a person can pick on their profile ('' = no avatar, initials are shown).
// Keep in sync with CH_AVATARS in frontend/js/app.js.
const AVATAR_KEYS = new Set(['lamb', 'dove', 'fish', 'cross', 'olive', 'lamp', 'bread', 'vine', 'staff', 'ark', 'star', 'crown']);

function normalizeAvatarKey(value) {
  const key = String(value || '').trim().toLowerCase();
  return AVATAR_KEYS.has(key) ? key : '';
}

// Avatar of the account behind a prayer/reply. Looked up live so a profile change shows
// everywhere; never shown for anonymous responses or deactivated accounts.
function responderAvatar(db, item) {
  if (!item || !item.user_id || item.is_anonymous) return '';
  if (String(item.name || '').trim().toLowerCase() === 'anonymous') return '';
  const account = (db.users || []).find((user) => String(user.id) === String(item.user_id));
  if (!account || account.is_active === false) return '';
  return normalizeAvatarKey(account.avatar);
}

function withAvatar(db, rawItem, publicItem) {
  const avatar = responderAvatar(db, rawItem);
  return avatar ? { ...publicItem, avatar } : publicItem;
}

function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    email: user.email,
    role: user.role,
    stripe_account_id: user.stripe_account_id || '',
    stripe_onboarding_complete: Boolean(user.stripe_onboarding_complete),
    stripe_charges_enabled: Boolean(user.stripe_charges_enabled),
    stripe_payouts_enabled: Boolean(user.stripe_payouts_enabled),
    stripe_details_submitted: Boolean(user.stripe_details_submitted),
    country: user.country || '',
    continent: user.continent || detectContinentFromCountry(user.country) || '',
    organization_name: user.organization_name || '',
    avatar: normalizeAvatarKey(user.avatar),
    created_at: user.created_at || null,
    show_email_publicly: Boolean(user.show_email_publicly),
    allow_financial_support: user.allow_financial_support !== false,
    allow_prayer_requests: user.allow_prayer_requests !== false,
    allow_replies: user.allow_replies !== false,
    hide_archived_projects: Boolean(user.hide_archived_projects),
    exclude_closed_projects: Boolean(user.exclude_closed_projects),
    is_active: user.is_active !== false,
    deactivated_at: user.deactivated_at || null,
    email_verified: Boolean(user.email_verified),
    email_verified_at: user.email_verified_at || null,
    terms_accepted: Boolean(user.terms_accepted),
    terms_accepted_at: user.terms_accepted_at || null,
    receive_engagement_emails: user.receive_engagement_emails !== false
  };
}

function authRequired(req, res, next) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : null;
  if (!token) return res.status(401).json({ error: 'Missing token' });

  try {
    req.user = jwt.verify(token, JWT_SECRET);
    next();
  } catch (error) {
    return res.status(401).json({ error: 'Invalid token' });
  }
}

function adminRequired(req, res, next) {
  if (!req.user || req.user.role !== 'admin') {
    return res.status(403).json({ error: 'Admin access required' });
  }
  next();
}

async function refreshStripeAccountState(userId) {
  if (!stripe) return null;
  const db = readDb();
  const user = db.users.find((item) => item.id === userId);
  if (!user || !user.stripe_account_id) return null;

  const account = await stripe.accounts.retrieve(user.stripe_account_id);
  user.stripe_details_submitted = Boolean(account.details_submitted);
  user.stripe_charges_enabled = Boolean(account.charges_enabled);
  user.stripe_payouts_enabled = Boolean(account.payouts_enabled);
  user.stripe_onboarding_complete = Boolean(account.details_submitted && account.charges_enabled);

  writeDb(db);
  return { user: clone(publicUser(user)), account };
}

function getCountsForProject(db, projectId) {
  return {
    prayer_count: db.prayers.filter((item) => item.project_id === projectId).length,
    reply_count: db.replies.filter((item) => item.project_id === projectId).length
  };
}

function getOwnedProjectOr403(db, projectId, userId) {
  const project = db.projects.find((item) => item.id === projectId);
  if (!project) return { error: 'Request not found', status: 404 };
  if (project.created_by !== userId) return { error: 'You do not have permission to modify this request', status: 403 };
  return { project };
}


function canManageProjectResponses(db, projectId, user) {
  const project = db.projects.find((item) => item.id === projectId);
  if (!project) return { error: 'Request not found', status: 404 };
  const isOwner = Boolean(user && project.created_by === user.id);
  const isAdmin = Boolean(user && user.role === 'admin');
  if (!isOwner && !isAdmin) {
    return { error: 'You do not have permission to delete responses for this request', status: 403 };
  }
  return { project };
}

function deleteProjectResponse(db, projectId, responseId, kind, user) {
  const lookup = canManageProjectResponses(db, projectId, user);
  if (lookup.error) return lookup;

  const collectionName = kind === 'prayer' ? 'prayers' : 'replies';
  const list = db[collectionName] || [];
  const index = list.findIndex((item) => item.id === responseId && item.project_id === projectId);
  if (index === -1) return { error: 'Response not found', status: 404 };

  const [deleted] = list.splice(index, 1);
  return { item: clone(deleted) };
}

function normalizeResponseKind(value) {
  const normalized = String(value || '').trim().toLowerCase();
  if (normalized === 'prayer' || normalized === 'pray') return 'prayer';
  if (normalized === 'reply' || normalized === 'respond' || normalized === 'response') return 'reply';
  return '';
}

// True when this prayer belongs to the given logged-in user. Prayers record the
// account id (user_id); older prayers are matched on the account email instead.
function prayerBelongsToUser(prayer, user) {
  if (!prayer || !user) return false;
  if (prayer.user_id && user.id) return String(prayer.user_id) === String(user.id);
  const prayerEmail = String(prayer.email || '').trim().toLowerCase();
  const userEmail = String(user.email || '').trim().toLowerCase();
  return Boolean(prayerEmail && userEmail && prayerEmail === userEmail);
}

function userHasPrayedForProject(db, projectId, user) {
  if (!user) return false;
  return (db.prayers || []).some((item) => String(item.project_id) === String(projectId) && prayerBelongsToUser(item, user));
}

// Public copy of a prayer: never expose the internal account id or the email
// address. Anonymous prayers also hide the name and the country.
function publicPrayer(prayer) {
  const { user_id, email, ...rest } = prayer || {};
  if (rest.is_anonymous) {
    rest.name = 'Anonymous';
    rest.country = '';
    rest.continent = '';
  }
  return rest;
}

// Public copy of a reply: the email is only visible to the request owner / admins.
function publicReply(reply, { includeEmail = false } = {}) {
  const { user_id, ...result } = reply || {};
  if (!includeEmail) delete result.email;
  return result;
}

// Where a prayer/reply comes from. Logged-in people use the country on their account
// (looked up fresh, the token can be older than a profile change); visitors may send a
// country, which is accepted only when it is a known country name.
function resolveResponderLocation(db, actorUser, payload = {}) {
  if (actorUser?.id) {
    const account = (db.users || []).find((item) => String(item.id) === String(actorUser.id));
    if (account?.country) {
      return {
        country: account.country,
        continent: account.continent || detectContinentFromCountry(account.country) || ''
      };
    }
  }
  const country = canonicalCountry(payload.country);
  if (!country) return { country: '', continent: '' };
  return { country, continent: detectContinentFromCountry(country) };
}

function publicProject(project) {
  const result = clone(project);
  if (result.is_anonymous) {
    result.requester_name = 'Anonymous';
    result.organization_name = '';
    result.contact_email = '';
  }
  return result;
}

function createProjectResponse(db, projectId, payload = {}, actorUser = null) {
  const project = db.projects.find((item) => item.id === projectId);
  if (!project) return { error: 'Request not found', status: 404 };

  const kind = normalizeResponseKind(payload.kind || payload.response_kind || payload.category || payload.mode || payload.action || payload.type);
  const name = payload.is_anonymous ? 'Anonymous' : (String(payload.name || 'Anonymous').trim() || 'Anonymous');
  const email = payload.is_anonymous ? '' : String(payload.email || '').trim();
  const message = String(payload.message || '').trim();
  const replyType = String(payload.type || payload.reply_type || '').trim();
  const userId = actorUser?.id ? String(actorUser.id) : '';
  const location = resolveResponderLocation(db, actorUser, payload);

  if (!kind) {
    return { error: 'Response kind must be prayer or reply', status: 400 };
  }

  // Prayers can be recorded without a message (one-tap "I prayed").
  // Words of encouragement are optional. Replies still need a message.
  if (!message && kind !== 'prayer') {
    return { error: 'Message is required', status: 400 };
  }

  const duplicateWindowMs = 30000;
  const isRecentDuplicate = (item, expectedKind) => {
    // Silent prayers from different anonymous visitors look identical, so only
    // de-duplicate them when the person is identifiable by name or email.
    if (expectedKind === 'prayer' && !message && name === 'Anonymous' && !email && !userId) return false;
    if (userId && String(item.user_id || '') !== userId) return false;
    const createdAt = Date.parse(item.created_at || '');
    return String(item.project_id) === String(projectId)
      && String(item.name || '').trim() === name
      && String(item.email || '').trim() === email
      && String(item.message || '').trim() === message
      && (Date.now() - createdAt) >= 0
      && (Date.now() - createdAt) < duplicateWindowMs
      && (expectedKind !== 'reply' || String(item.type || '').trim() === replyType);
  };

  if (kind === 'prayer') {
    const existingPrayer = db.prayers.find((item) => isRecentDuplicate(item, 'prayer'));
    if (existingPrayer) {
      return {
        kind,
        item: clone(withAvatar(db, existingPrayer, publicPrayer(existingPrayer))),
        internalItem: clone(existingPrayer),
        message: 'Prayer support recorded. Thank you.',
        duplicate: true
      };
    }

    const prayer = {
      id: createId(),
      project_id: projectId,
      name,
      email,
      is_anonymous: Boolean(payload.is_anonymous),
      message,
      country: location.country,
      continent: location.continent,
      ...(userId ? { user_id: userId } : {}),
      created_at: now()
    };
    db.prayers.push(prayer);
    return {
      kind,
      item: clone(withAvatar(db, prayer, publicPrayer(prayer))),
      internalItem: clone(prayer),
      message: 'Prayer support recorded. Thank you.'
    };
  }

  if (!replyType) {
    return { error: 'Reply type is required', status: 400 };
  }

  const existingReply = db.replies.find((item) => isRecentDuplicate(item, 'reply'));
  if (existingReply) {
    return {
      kind,
      item: clone(withAvatar(db, existingReply, publicReply(existingReply))),
      internalItem: clone(existingReply),
      message: 'Your response has been sent.',
      duplicate: true
    };
  }

  const reply = {
    id: createId(),
    project_id: projectId,
    type: replyType,
    name,
    email,
    message,
    country: location.country,
    continent: location.continent,
    ...(userId ? { user_id: userId } : {}),
    created_at: now()
  };
  db.replies.push(reply);

  return {
    kind,
    item: clone(withAvatar(db, reply, publicReply(reply))),
    internalItem: clone(reply),
    message: 'Your response has been sent.'
  };
}

function applyPaidDonation(db, donation, sessionLike = null) {
  if (!donation) return { changed: false, reason: 'Donation not found' };

  normalizeDonation(donation);

  if (sessionLike?.id) donation.stripe_session_id = sessionLike.id;
  if (sessionLike?.payment_intent) donation.stripe_payment_intent_id = String(sessionLike.payment_intent);
  if (sessionLike?.payment_status) donation.checkout_session_status = String(sessionLike.payment_status);

  if (donation.payment_status === 'paid' && donation.processed_at) {
    return { changed: false, reason: 'Donation already processed', donation };
  }

  donation.payment_status = 'paid';
  donation.processed_at = now();

  let project = null;
  if (donation.project_id) {
    project = db.projects.find((item) => item.id === donation.project_id);
    if (project) {
      normalizeProject(project);
      project.amount_raised = Number(project.amount_raised || 0) + Number(donation.amount_project || 0);
      project.last_donation_at = donation.processed_at;
    }
  }

  return { changed: true, donation, project };
}

app.get(['/health','/api/health'], (req, res) => {
  res.json({
    ok: true,
    app: 'christhelper-backend-node24-safe',
    time: now(),
    db_path: DB_PATH,
    legacy_data_file: LEGACY_DATA_FILE,
    frontend_url: FRONTEND_URL,
    stripe_configured: Boolean(stripe),
    webhook_secret_configured: Boolean(process.env.STRIPE_WEBHOOK_SECRET),
    sendgrid_configured: Boolean(SENDGRID_API_KEY),
    admin_notification_email_configured: Boolean(ADMIN_NOTIFICATION_EMAIL)
  });
});

app.post('/auth/register', async (req, res) => {
  const { name, email, password, terms_accepted, country, continent } = req.body || {};
  if (!name || !email || !password) {
    return res.status(400).json({ error: 'Name, email and password are required' });
  }
  if (!terms_accepted) {
    return res.status(400).json({ error: 'You must agree to the Terms & Conditions before creating an account' });
  }

  const normalizedEmail = String(email).trim().toLowerCase();
  const verificationCode = createNumericCode(6);
  const location = resolveCountryAndContinent(canonicalCountry(country), continent);

  const createdUser = withDb((db) => {
    if (db.users.find((user) => user.email === normalizedEmail)) {
      return null;
    }

    const user = normalizeUser({
      id: createId(),
      name: String(name).trim(),
      email: normalizedEmail,
      password_hash: bcrypt.hashSync(String(password), 10),
      role: 'supporter',
      country: location.country,
      continent: location.continent,
      email_verified: false,
      email_verification_code: verificationCode,
      email_verification_expires_at: addMinutesIso(30),
      terms_accepted: true,
      terms_accepted_at: now(),
      created_at: now()
    });

    db.users.push(user);
    return publicUser(user);
  });

  if (!createdUser) {
    return res.status(409).json({ error: 'Email already registered' });
  }

  await sendEmailMessage({
    to: normalizedEmail,
    subject: 'Verify your ChristHelper email',
    html: emailTemplate({
      title: 'Verify your email',
      intro: 'Use the verification code below to activate your ChristHelper account.',
      details: [`Verification code: ${verificationCode}`, 'This code expires in 30 minutes.'],
      ctaLabel: 'Open verification page',
      ctaUrl: `${FRONTEND_URL}/verify-email.html?email=${encodeURIComponent(normalizedEmail)}`
    }),
    text: textTemplate('Use the verification code below to activate your ChristHelper account.', [
      `Verification code: ${verificationCode}`,
      'This code expires in 30 minutes.',
      `Open verification page: ${FRONTEND_URL}/verify-email.html?email=${encodeURIComponent(normalizedEmail)}`
    ])
  });

  res.json({
    requires_verification: true,
    email: normalizedEmail,
    message: 'Verification code sent. Please check your email inbox to continue.'
  });
});

app.post('/auth/resend-verification', async (req, res) => {
  const normalizedEmail = String(req.body?.email || '').trim().toLowerCase();
  if (!normalizedEmail) return res.status(400).json({ error: 'Email is required' });

  let payload = null;
  withDb((db) => {
    const user = db.users.find((item) => item.email === normalizedEmail);
    if (!user) return;
    if (user.email_verified) {
      payload = { already_verified: true };
      return;
    }
    user.email_verification_code = createNumericCode(6);
    user.email_verification_expires_at = addMinutesIso(30);
    payload = {
      code: user.email_verification_code,
      expires_at: user.email_verification_expires_at
    };
  });

  if (!payload) return res.json({ message: 'If the account exists, a verification code has been sent.' });
  if (payload.already_verified) return res.json({ message: 'This account is already verified.' });

  await sendEmailMessage({
    to: normalizedEmail,
    subject: 'Your ChristHelper verification code',
    html: emailTemplate({
      title: 'Verification code',
      intro: 'Use the code below to verify your ChristHelper account.',
      details: [`Verification code: ${payload.code}`, 'This code expires in 30 minutes.'],
      ctaLabel: 'Open verification page',
      ctaUrl: `${FRONTEND_URL}/verify-email.html?email=${encodeURIComponent(normalizedEmail)}`
    }),
    text: textTemplate('Use the code below to verify your ChristHelper account.', [
      `Verification code: ${payload.code}`,
      'This code expires in 30 minutes.',
      `Open verification page: ${FRONTEND_URL}/verify-email.html?email=${encodeURIComponent(normalizedEmail)}`
    ])
  });

  res.json({ message: 'Verification code sent.' });
});

app.post('/auth/verify-email', (req, res) => {
  const normalizedEmail = String(req.body?.email || '').trim().toLowerCase();
  const code = String(req.body?.code || '').trim();
  if (!normalizedEmail || !code) return res.status(400).json({ error: 'Email and verification code are required' });

  const verifiedUser = withDb((db) => {
    const user = db.users.find((item) => item.email === normalizedEmail);
    if (!user) return { error: 'Account not found', status: 404 };
    if (user.email_verified) return publicUser(user);
    if (!user.email_verification_code || user.email_verification_code !== code) {
      return { error: 'Invalid verification code', status: 400 };
    }
    if (isExpired(user.email_verification_expires_at)) {
      return { error: 'Verification code expired. Please request a new code.', status: 400 };
    }

    user.email_verified = true;
    user.email_verified_at = now();
    user.email_verification_code = '';
    user.email_verification_expires_at = null;
    return publicUser(user);
  });

  if (verifiedUser?.error) return res.status(verifiedUser.status || 400).json({ error: verifiedUser.error });

  const token = jwt.sign(verifiedUser, JWT_SECRET, { expiresIn: '7d' });
  res.json({ token, user: verifiedUser, message: 'Email verified successfully.' });
});

app.post('/auth/forgot-password', async (req, res) => {
  const normalizedEmail = String(req.body?.email || '').trim().toLowerCase();
  if (!normalizedEmail) return res.status(400).json({ error: 'Email is required' });

  let payload = null;
  withDb((db) => {
    const user = db.users.find((item) => item.email === normalizedEmail);
    if (!user) return;
    user.reset_password_code = createNumericCode(6);
    user.reset_password_expires_at = addMinutesIso(30);
    payload = {
      code: user.reset_password_code,
      name: user.name || '',
      verified: Boolean(user.email_verified)
    };
  });

  if (payload) {
    await sendEmailMessage({
      to: normalizedEmail,
      subject: 'Reset your ChristHelper password',
      html: emailTemplate({
        title: 'Password reset',
        intro: 'Use the code below to reset your ChristHelper password.',
        details: [`Reset code: ${payload.code}`, 'This code expires in 30 minutes.'],
        ctaLabel: 'Open reset page',
        ctaUrl: `${FRONTEND_URL}/reset-password.html?email=${encodeURIComponent(normalizedEmail)}`
      }),
      text: textTemplate('Use the code below to reset your ChristHelper password.', [
        `Reset code: ${payload.code}`,
        'This code expires in 30 minutes.',
        `Open reset page: ${FRONTEND_URL}/reset-password.html?email=${encodeURIComponent(normalizedEmail)}`
      ])
    });
  }

  res.json({ message: 'If the account exists, a password reset code has been sent.' });
});

app.post('/auth/reset-password', (req, res) => {
  const normalizedEmail = String(req.body?.email || '').trim().toLowerCase();
  const code = String(req.body?.code || '').trim();
  const newPassword = String(req.body?.password || '');
  if (!normalizedEmail || !code || !newPassword) return res.status(400).json({ error: 'Email, reset code and new password are required' });
  if (newPassword.length < 6) return res.status(400).json({ error: 'Password must have at least 6 characters' });

  const result = withDb((db) => {
    const user = db.users.find((item) => item.email === normalizedEmail);
    if (!user) return { error: 'Account not found', status: 404 };
    if (!user.reset_password_code || user.reset_password_code !== code) {
      return { error: 'Invalid reset code', status: 400 };
    }
    if (isExpired(user.reset_password_expires_at)) {
      return { error: 'Reset code expired. Please request a new one.', status: 400 };
    }
    user.password_hash = bcrypt.hashSync(newPassword, 10);
    user.reset_password_code = '';
    user.reset_password_expires_at = null;
    return publicUser(user);
  });

  if (result?.error) return res.status(result.status || 400).json({ error: result.error });

  const token = jwt.sign(result, JWT_SECRET, { expiresIn: '7d' });
  res.json({ token, user: result, message: 'Password updated successfully.' });
});

app.post('/auth/login', (req, res) => {
  const { email, password } = req.body || {};
  const db = readDb();
  const normalizedEmail = String(email || '').trim().toLowerCase();
  const user = db.users.find((item) => item.email === normalizedEmail);

  if (!user || user.is_active === false || !bcrypt.compareSync(String(password || ''), user.password_hash)) {
    return res.status(401).json({ error: 'Invalid email or password' });
  }

  if (!user.email_verified) {
    return res.status(403).json({
      error: 'Please verify your email before signing in.',
      requires_verification: true,
      email: normalizedEmail
    });
  }

  user.last_login_at = now();
  writeDb(db);

  const payload = publicUser(user);
  const token = jwt.sign(payload, JWT_SECRET, { expiresIn: '7d' });
  res.json({ token, user: payload });
});

app.get('/auth/me', authRequired, (req, res) => {
  const db = readDb();
  const user = db.users.find((item) => item.id === req.user.id);
  if (!user) return res.status(404).json({ error: 'User not found' });
  if (user.is_active === false) return res.status(403).json({ error: 'Account is deactivated' });
  res.json({ user: publicUser(user) });
});

app.get('/profile', authRequired, async (req, res) => {
  if (stripe) {
    try {
      await refreshStripeAccountState(req.user.id);
    } catch (error) {
      console.error('Stripe status refresh failed', error.message);
    }
  }

  const db = readDb();
  const user = db.users.find((item) => item.id === req.user.id);
  if (!user) return res.status(404).json({ error: 'User not found' });
  if (user.is_active === false) return res.status(403).json({ error: 'Account is deactivated' });

  const projects = db.projects
    .filter((project) => project.created_by === req.user.id)
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    .map((project) => ({
      ...clone(project),
      ...getCountsForProject(db, project.id)
    }));

  res.json({ user: publicUser(user), projects });
});

app.post('/profile/update', authRequired, (req, res) => {
  const { name, email, country, continent, organization_name, avatar } = req.body || {};

  const updated = withDb((db) => {
    const user = db.users.find((item) => item.id === req.user.id);
    if (!user) return { error: 'User not found', status: 404 };

    if (email) {
      const normalizedEmail = String(email).trim().toLowerCase();
      const existing = db.users.find((item) => item.email === normalizedEmail && item.id !== req.user.id);
      if (existing) return { error: 'Email already in use', status: 409 };
      user.email = normalizedEmail;
    }

    if (name !== undefined) user.name = String(name).trim();
    if (country !== undefined) {
      const location = resolveCountryAndContinent(country, continent);
      user.country = location.country;
      user.continent = location.continent;
    }
    if (organization_name !== undefined) user.organization_name = String(organization_name).trim();
    if (avatar !== undefined) user.avatar = normalizeAvatarKey(avatar);

    for (const project of db.projects) {
      if (project.created_by === req.user.id) {
        if (!project.is_anonymous && user.organization_name && !project.organization_name) {
          project.organization_name = user.organization_name;
        }
      }
    }

    return { user: publicUser(user) };
  });

  if (updated?.error) return res.status(updated.status || 400).json({ error: updated.error });
  res.json({ message: 'Profile updated', user: updated.user });
});

app.post('/profile/avatar', authRequired, (req, res) => {
  const requested = String(req.body?.avatar ?? '').trim().toLowerCase();
  if (requested && !AVATAR_KEYS.has(requested)) {
    return res.status(400).json({ error: 'Unknown avatar' });
  }

  const updated = withDb((db) => {
    const user = db.users.find((item) => item.id === req.user.id);
    if (!user) return null;
    user.avatar = requested;
    return publicUser(user);
  });

  if (!updated) return res.status(404).json({ error: 'User not found' });
  res.json({ message: requested ? 'Avatar updated' : 'Avatar removed', user: updated });
});

app.post('/profile/preferences', authRequired, (req, res) => {
  const {
    show_email_publicly,
    allow_financial_support,
    allow_prayer_requests,
    allow_replies,
    hide_archived_projects,
    exclude_closed_projects,
    receive_engagement_emails
  } = req.body || {};

  const updated = withDb((db) => {
    const user = db.users.find((item) => item.id === req.user.id);
    if (!user) return null;

    if (show_email_publicly !== undefined) user.show_email_publicly = Boolean(show_email_publicly);
    if (allow_financial_support !== undefined) user.allow_financial_support = Boolean(allow_financial_support);
    if (allow_prayer_requests !== undefined) user.allow_prayer_requests = Boolean(allow_prayer_requests);
    if (allow_replies !== undefined) user.allow_replies = Boolean(allow_replies);
    if (hide_archived_projects !== undefined) user.hide_archived_projects = Boolean(hide_archived_projects);
    if (exclude_closed_projects !== undefined) user.exclude_closed_projects = Boolean(exclude_closed_projects);
    if (receive_engagement_emails !== undefined) {
      user.receive_engagement_emails = Boolean(receive_engagement_emails);
      user.unsubscribed_at = user.receive_engagement_emails ? null : now();
    }

    return publicUser(user);
  });

  if (!updated) return res.status(404).json({ error: 'User not found' });
  res.json({ message: 'Preferences updated', user: updated });
});

app.get('/profile/export', authRequired, (req, res) => {
  const db = readDb();
  const user = db.users.find((item) => item.id === req.user.id);
  if (!user) return res.status(404).json({ error: 'User not found' });

  const projects = db.projects.filter((item) => item.created_by === req.user.id);
  const projectIds = new Set(projects.map((p) => p.id));

  const payload = {
    exported_at: now(),
    user: publicUser(user),
    projects: clone(projects),
    prayers: clone(db.prayers.filter((item) => projectIds.has(item.project_id)).map(publicPrayer)),
    replies: clone(db.replies.filter((item) => projectIds.has(item.project_id))),
    donations: clone(db.donations.filter((item) => projectIds.has(item.project_id))),
    updates: clone(db.updates.filter((item) => projectIds.has(item.project_id))),
    reports: clone(db.reports.filter((item) => projectIds.has(item.project_id)))
  };

  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Content-Disposition', `attachment; filename="christhelper-profile-export-${req.user.id}.json"`);
  res.send(JSON.stringify(payload, null, 2));
});

app.post('/profile/deactivate', authRequired, (req, res) => {
  const updated = withDb((db) => {
    const user = db.users.find((item) => item.id === req.user.id);
    if (!user) return null;

    user.is_active = false;
    user.deactivated_at = now();

    for (const project of db.projects) {
      if (project.created_by === req.user.id) {
        project.status = 'inactive';
        project.archived = true;
      }
    }

    return publicUser(user);
  });

  if (!updated) return res.status(404).json({ error: 'User not found' });
  res.json({ message: 'Account deactivated', user: updated });
});

app.post('/stripe/connect/onboard', authRequired, async (req, res) => {
  try {
    if (!stripe) {
      return res.status(400).json({ error: 'Stripe is not configured yet on the backend' });
    }

    const { refresh_url, return_url } = req.body || {};
    const urls = {
      refresh_url: refresh_url || `${FRONTEND_URL}/profile.html?stripe=refresh`,
      return_url: return_url || `${FRONTEND_URL}/profile.html?stripe=return`
    };

    let accountId = '';
    const db = readDb();
    const user = db.users.find((item) => item.id === req.user.id);
    if (!user) throw new Error('User not found');

    // If the saved account doesn't exist under the current Stripe key
    // (e.g. a test-mode acct_ id while running live keys), forget it and create a new one.
    if (user.stripe_account_id) {
      try {
        await stripe.accounts.retrieve(user.stripe_account_id);
      } catch (err) {
        if (err && (err.code === 'resource_missing' || err.code === 'account_invalid' || err.statusCode === 404 || err.type === 'StripePermissionError')) {
          console.warn(`Stale Stripe account ${user.stripe_account_id} for user ${user.id}: ${err.message}. Creating a new one.`);
          user.stripe_account_id = '';
        } else {
          throw err;
        }
      }
    }

    if (!user.stripe_account_id) {
      const account = await stripe.accounts.create({
        type: 'express',
        country: 'NZ',
        email: user.email,
        business_type: 'individual',
        metadata: {
          user_id: user.id,
          user_email: user.email
        }
      });
      user.stripe_account_id = account.id;
      accountId = account.id;
      writeDb(db);
    } else {
      accountId = user.stripe_account_id;
    }

    const link = await stripe.accountLinks.create({
      account: accountId,
      refresh_url: urls.refresh_url,
      return_url: urls.return_url,
      type: 'account_onboarding'
    });

    res.json({ url: link.url, account_id: accountId });
  } catch (error) {
    console.error('Stripe onboarding failed:', error?.type, error?.code, error?.message);
    res.status(500).json({
      error: `Unable to start Stripe onboarding${error?.message ? `: ${error.message}` : ''}`
    });
  }
});

app.get('/stripe/connect/status', authRequired, async (req, res) => {
  try {
    const db = readDb();
    const user = db.users.find((item) => item.id === req.user.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (!user.stripe_account_id) return res.json({ configured: false, user: publicUser(user) });
    if (!stripe) return res.json({ configured: true, stripe_available: false, user: publicUser(user) });

    const refreshed = await refreshStripeAccountState(req.user.id);
    res.json({ configured: true, stripe_available: true, user: refreshed?.user || publicUser(user) });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Unable to load Stripe account status' });
  }
});


app.get('/stripe/connect/dashboard-link', authRequired, async (req, res) => {
  try {
    if (!stripe) {
      return res.status(400).json({ error: 'Stripe is not configured yet on the backend' });
    }

    const db = readDb();
    const user = db.users.find((item) => item.id === req.user.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (!user.stripe_account_id) {
      return res.status(400).json({ error: 'Stripe is not connected for this profile yet' });
    }

    const link = await stripe.accounts.createLoginLink(user.stripe_account_id);
    res.json({ url: link.url });
  } catch (error) {
    console.error('Unable to create Stripe dashboard link', error);
    res.status(500).json({ error: 'Unable to create Stripe dashboard access link' });
  }
});

app.get('/stripe/connect/summary', authRequired, async (req, res) => {
  try {
    if (!stripe) {
      return res.status(400).json({ error: 'Stripe is not configured yet on the backend' });
    }

    const db = readDb();
    const user = db.users.find((item) => item.id === req.user.id);
    if (!user) return res.status(404).json({ error: 'User not found' });
    if (!user.stripe_account_id) {
      return res.status(400).json({ error: 'Stripe is not connected for this profile yet' });
    }

    await refreshStripeAccountState(req.user.id);

    const [account, balance, payouts, balanceTransactions] = await Promise.all([
      stripe.accounts.retrieve(user.stripe_account_id),
      stripe.balance.retrieve({}, { stripeAccount: user.stripe_account_id }),
      stripe.payouts.list({ limit: 5 }, { stripeAccount: user.stripe_account_id }),
      stripe.balanceTransactions.list({ limit: 10 }, { stripeAccount: user.stripe_account_id })
    ]);

    const ownedProjectIds = new Set(
      db.projects.filter((project) => project.created_by === req.user.id).map((project) => project.id)
    );

    const localDonations = db.donations
      .filter((donation) => donation.payment_status === 'paid' && donation.project_id && ownedProjectIds.has(donation.project_id))
      .sort((a, b) => String(b.processed_at || b.created_at).localeCompare(String(a.processed_at || a.created_at)))
      .slice(0, 10)
      .map((donation) => ({
        id: donation.id,
        donor_name: donation.donor_name || 'Anonymous',
        donor_email: donation.donor_email || '',
        donor_message: donation.donor_message || '',
        amount_project: Number(donation.amount_project || 0),
        amount_platform: Number(donation.amount_platform || 0),
        currency: String(donation.currency || CURRENCY).toUpperCase(),
        project_id: donation.project_id || '',
        processed_at: donation.processed_at || null,
        created_at: donation.created_at || null,
        stripe_payment_intent_id: donation.stripe_payment_intent_id || '',
        stripe_session_id: donation.stripe_session_id || ''
      }));

    const totalReceivedLocal = db.donations
      .filter((donation) => donation.payment_status === 'paid' && donation.project_id && ownedProjectIds.has(donation.project_id))
      .reduce((sum, donation) => sum + Number(donation.amount_project || 0), 0);

    res.json({
      account: {
        id: user.stripe_account_id,
        charges_enabled: Boolean(account.charges_enabled),
        payouts_enabled: Boolean(account.payouts_enabled),
        details_submitted: Boolean(account.details_submitted),
        default_currency: String(account.default_currency || CURRENCY).toUpperCase()
      },
      balance: {
        currency: String(CURRENCY || 'nzd').toUpperCase(),
        available: sumStripeBalanceAmounts(balance.available, CURRENCY) / 100,
        pending: sumStripeBalanceAmounts(balance.pending, CURRENCY) / 100,
        instant_available: sumStripeBalanceAmounts(balance.instant_available || [], CURRENCY) / 100
      },
      payouts: (payouts.data || []).map((item) => ({
        id: item.id,
        amount: Number(item.amount || 0) / 100,
        currency: String(item.currency || CURRENCY).toUpperCase(),
        arrival_date: item.arrival_date ? new Date(item.arrival_date * 1000).toISOString() : null,
        created: item.created ? new Date(item.created * 1000).toISOString() : null,
        description: item.description || '',
        method: item.method || '',
        status: item.status || '',
        type: item.type || ''
      })),
      recent_transactions: (balanceTransactions.data || []).map(mapStripeBalanceTransaction),
      local_summary: {
        total_received: totalReceivedLocal,
        currency: String(CURRENCY || 'nzd').toUpperCase(),
        paid_donations_count: db.donations.filter((donation) => donation.payment_status === 'paid' && donation.project_id && ownedProjectIds.has(donation.project_id)).length,
        recent_donations: localDonations
      }
    });
  } catch (error) {
    console.error('Unable to load Stripe summary', error);
    res.status(500).json({ error: 'Unable to load Stripe summary' });
  }
});

app.post('/stripe/connect/disconnect', authRequired, (req, res) => {
  const result = withDb((db) => {
    const user = db.users.find((item) => item.id === req.user.id);
    if (!user) return null;

    user.stripe_account_id = '';
    user.stripe_onboarding_complete = false;
    user.stripe_charges_enabled = false;
    user.stripe_payouts_enabled = false;
    user.stripe_details_submitted = false;

    for (const project of db.projects) {
      if (project.created_by === req.user.id) {
        project.owner_can_receive_payments = false;
      }
    }

    return publicUser(user);
  });

  if (!result) return res.status(404).json({ error: 'User not found' });
  res.json({ message: 'Stripe disconnected', user: result });
});

app.get(['/projects','/api/projects'], (req, res) => {
  const { country, continent, helpType, category, q, financialOnly, reviewedOnly, verifiedOnly } = req.query;
  const db = readDb();

  let items = db.projects.filter((project) => isProjectPubliclyVisible(project));

  if (country) items = items.filter((project) => project.country === country);
  if (continent) items = items.filter((project) => project.continent === continent);
  if (category) items = items.filter((project) => project.category === category);
  if (financialOnly === '1') items = items.filter((project) => project.needs_financial_support && project.funding_approved);
  if (reviewedOnly === '1') items = items.filter((project) => project.admin_reviewed);
  if (verifiedOnly === '1') items = items.filter((project) => project.verified_ministry);
  if (helpType) items = items.filter((project) => Array.isArray(project.help_types) && project.help_types.includes(helpType));

  if (q) {
    const term = String(q).trim().toLowerCase();
    items = items.filter((project) => [
      project.title,
      project.summary,
      project.description,
      project.requester_name,
      project.organization_name,
      project.country,
      project.continent,
      project.category,
      ...(Array.isArray(project.project_links) ? project.project_links : [])
    ].some((value) => String(value || '').toLowerCase().includes(term)));
  }

  const viewer = extractBearerUser(req);

  items = items.map((project) => {
    const prayer_count = db.prayers.filter((item) => item.project_id === project.id).length;
    const reply_count = db.replies.filter((item) => item.project_id === project.id).length;

    return {
      ...publicProject(project),
      prayer_count,
      reply_count,
      has_prayed: userHasPrayedForProject(db, project.id, viewer)
    };
  });

  items.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  res.json({ items: clone(items) });
});

app.get(['/projects/:id','/api/projects/:id'], (req, res) => {
  const db = readDb();
  const project = db.projects.find((item) => item.id === req.params.id);
  if (!project) return res.status(404).json({ error: 'Request not found' });

  const actorUser = extractBearerUser(req);
  const canViewPrivateResponses = Boolean(actorUser && (actorUser.id === project.created_by || actorUser.role === 'admin'));
  const showResponses = project.responses_public !== false || canViewPrivateResponses;

  const prayers = showResponses
    ? db.prayers
        .filter((item) => item.project_id === req.params.id)
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
        .slice(0, 20)
    : [];

  const replies = showResponses
    ? db.replies
        .filter((item) => item.project_id === req.params.id)
        .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
        .slice(0, 20)
    : [];

  const updates = db.updates
    .filter((item) => item.project_id === req.params.id)
    .sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)))
    .slice(0, 20);

  res.json({
    project: (() => {
      const result = publicProject(project);
      if (!project.is_anonymous) {
        const owner = (db.users || []).find((user) => String(user.id) === String(project.created_by));
        const avatar = owner && owner.is_active !== false ? normalizeAvatarKey(owner.avatar) : '';
        if (avatar) result.requester_avatar = avatar;
      }
      return result;
    })(),
    prayers: clone(prayers.map((item) => withAvatar(db, item, publicPrayer(item)))),
    replies: clone(replies.map((item) => withAvatar(db, item, publicReply(item, { includeEmail: canViewPrivateResponses })))),
    updates: clone(updates),
    viewer: {
      logged_in: Boolean(actorUser),
      has_prayed: userHasPrayedForProject(db, req.params.id, actorUser)
    },
    response_visibility: {
      responses_public: project.responses_public !== false,
      can_view_private_responses: canViewPrivateResponses,
      showing_responses: showResponses
    },
    stats: {
      prayer_count: db.prayers.filter((item) => item.project_id === req.params.id).length,
      reply_count: db.replies.filter((item) => item.project_id === req.params.id).length
    }
  });
});

app.post('/projects', authRequired, (req, res) => {
  const body = req.body || {};
  const required = ['title', 'description', 'country'];

  for (const field of required) {
    if (!body[field]) return res.status(400).json({ error: `${field} is required` });
  }

  const helpTypes = Array.isArray(body.help_types) ? body.help_types.map((item) => String(item || '').trim()).filter(Boolean) : [];
  const needsFinancialSupport = helpTypes.some((item) => item.toLowerCase() === 'financial support');
  const isAnonymous = !needsFinancialSupport && Boolean(body.is_anonymous);
  const responsesPublic = body.responses_public !== false;
  const db = readDb();
  const owner = db.users.find((item) => item.id === req.user.id);

  if (!owner || owner.is_active === false) {
    return res.status(403).json({ error: 'Account is not active' });
  }

  const continent = String(body.continent || detectContinentFromCountry(body.country) || '').trim();
  if (!continent) {
    return res.status(400).json({ error: 'continent is required' });
  }

  const projectLinks = Array.isArray(body.project_links)
    ? body.project_links.map((item) => String(item || '').trim()).filter(Boolean)
    : [];

  let fundingGoal = Number(body.funding_goal || 0);
  let fundingGoalCurrency = String(body.funding_goal_currency || '').trim();
  let campaignExpiryDate = String(body.campaign_expiry_date || '').trim();

  if (campaignExpiryDate) {
    const expiry = new Date(campaignExpiryDate + 'T00:00:00');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(campaignExpiryDate) || Number.isNaN(expiry.getTime()) || [expiry.getFullYear(), String(expiry.getMonth() + 1).padStart(2, '0'), String(expiry.getDate()).padStart(2, '0')].join('-') !== campaignExpiryDate) {
      return res.status(400).json({ error: 'Campaign expiry date is invalid' });
    }
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    if (expiry < today) return res.status(400).json({ error: 'Campaign expiry date cannot be in the past' });
  }

  if (needsFinancialSupport) {
    if (body.is_anonymous) {
      return res.status(400).json({ error: 'Anonymous is not allowed for requests with financial support' });
    }

    if (owner.allow_financial_support === false) {
      return res.status(400).json({ error: 'Your profile does not currently allow financial support' });
    }

    if (!owner.stripe_account_id || !owner.stripe_charges_enabled) {
      return res.status(400).json({ error: 'A connected Stripe account is required for Financial Support. Please connect Stripe or choose another support type before continuing.' });
    }

    if (!(fundingGoal > 0)) {
      return res.status(400).json({ error: 'Funding goal must be greater than 0 for financial requests' });
    }

    fundingGoalCurrency = 'USD';

  } else {
    fundingGoal = 0;
    fundingGoalCurrency = '';
  }

  let isDuplicate = false;
  const projectId = withDb((state) => {
    // Duplicate-submission guard: if the same user already created an identical
    // request in the last few minutes (double click, slow network retry, two tabs),
    // return that request instead of creating a second copy.
    const duplicateWindowMs = DUPLICATE_PROJECT_WINDOW_MS;
    const normalizeText = (value) => String(value || '').trim().replace(/\s+/g, ' ').toLowerCase();
    const incomingTitle = normalizeText(body.title);
    const incomingDescription = normalizeText(body.description);
    const incomingCountry = normalizeText(body.country);
    const nowMs = Date.now();
    const existing = (state.projects || []).find((item) => {
      if (!item || item.created_by !== req.user.id) return false;
      const createdMs = new Date(item.created_at).getTime();
      if (!Number.isFinite(createdMs) || nowMs - createdMs > duplicateWindowMs) return false;
      return normalizeText(item.title) === incomingTitle
        && normalizeText(item.description) === incomingDescription
        && normalizeText(item.country) === incomingCountry;
    });
    if (existing) {
      isDuplicate = true;
      return existing.id;
    }

    const project = normalizeProject({
      id: createId(),
      title: String(body.title),
      summary: String(body.summary || body.description),
      description: String(body.description),
      country: String(body.country),
      continent,
      city: String(body.city || ''),
      category: String(body.category || 'Other'),
      help_types: helpTypes,
      requester_name: String(isAnonymous ? 'Anonymous' : (owner.name || owner.organization_name || 'Request owner')),
      organization_name: String(isAnonymous ? '' : (owner.organization_name || owner.name || '')),
      church_ministry_linked: '',
      contact_email: String(owner.email || ''),
      is_anonymous: isAnonymous,
      responses_public: responsesPublic,
      urgency: 'normal',
      is_online: Boolean(body.is_online),
      needs_financial_support: needsFinancialSupport,
      funding_goal: fundingGoal,
      funding_goal_currency: fundingGoalCurrency,
      campaign_expiry_date: campaignExpiryDate,
      project_links: projectLinks,
      alternative_payment_info: needsFinancialSupport ? String(body.alternative_payment_info || '').trim() : '',
      funding_approved: needsFinancialSupport ? false : true,
      amount_raised: 0,
      admin_reviewed: needsFinancialSupport ? false : true,
      verified_ministry: false,
      status: 'active',
      timeline: '',
      who_benefits: '',
      why_it_matters: String(body.why_it_matters || ''),
      created_by: req.user.id,
      created_at: now(),
      owner_can_receive_payments: Boolean(owner?.stripe_charges_enabled && owner?.allow_financial_support !== false),
      archived: false,
      excluded: false
    });

    state.projects.push(project);
    state.updates.push({
      id: createId(),
      project_id: project.id,
      title: 'Request submitted',
      content: needsFinancialSupport
        ? 'This request has been submitted and is waiting for admin review for financial support.'
        : 'This request has been submitted successfully and is already visible publicly.',
      created_at: now()
    });

    return project.id;
  });

  if (isDuplicate) {
    return res.status(200).json({ id: projectId, duplicate: true, message: 'This request was already submitted' });
  }

  res.status(201).json({ id: projectId, message: 'Request created successfully' });
});

app.post('/projects/:id/archive', authRequired, (req, res) => {
  const result = withDb((db) => {
    const lookup = getOwnedProjectOr403(db, req.params.id, req.user.id);
    if (lookup.error) return lookup;

    lookup.project.archived = true;
    lookup.project.status = 'archived';
    return { project: clone(lookup.project) };
  });

  if (result?.error) return res.status(result.status || 400).json({ error: result.error });
  res.json({ message: 'Request archived', project: result.project });
});

app.post('/projects/:id/restore', authRequired, (req, res) => {
  const result = withDb((db) => {
    const lookup = getOwnedProjectOr403(db, req.params.id, req.user.id);
    if (lookup.error) return lookup;

    lookup.project.archived = false;
    if (lookup.project.status === 'archived' || lookup.project.status === 'inactive') {
      lookup.project.status = 'active';
    }
    return { project: clone(lookup.project) };
  });

  if (result?.error) return res.status(result.status || 400).json({ error: result.error });
  res.json({ message: 'Request restored', project: result.project });
});

app.post('/projects/:id/exclude', authRequired, (req, res) => {
  const result = withDb((db) => {
    const lookup = getOwnedProjectOr403(db, req.params.id, req.user.id);
    if (lookup.error) return lookup;

    lookup.project.excluded = true;
    return { project: clone(lookup.project) };
  });

  if (result?.error) return res.status(result.status || 400).json({ error: result.error });
  res.json({ message: 'Request excluded', project: result.project });
});

app.post('/projects/:id/include', authRequired, (req, res) => {
  const result = withDb((db) => {
    const lookup = getOwnedProjectOr403(db, req.params.id, req.user.id);
    if (lookup.error) return lookup;

    lookup.project.excluded = false;
    return { project: clone(lookup.project) };
  });

  if (result?.error) return res.status(result.status || 400).json({ error: result.error });
  res.json({ message: 'Request included', project: result.project });
});


app.delete('/projects/:id/prayers/:responseId', authRequired, (req, res) => {
  const result = withDb((db) => deleteProjectResponse(db, req.params.id, req.params.responseId, 'prayer', req.user));
  if (result?.error) return res.status(result.status || 400).json({ error: result.error });
  res.json({ message: 'Prayer deleted', item: result.item });
});

app.delete('/projects/:id/replies/:responseId', authRequired, (req, res) => {
  const result = withDb((db) => deleteProjectResponse(db, req.params.id, req.params.responseId, 'reply', req.user));
  if (result?.error) return res.status(result.status || 400).json({ error: result.error });
  res.json({ message: 'Reply deleted', item: result.item });
});

app.post('/projects/:id/respond', async (req, res) => {
  const actorUser = extractBearerUser(req);
  const result = withDb((db) => createProjectResponse(db, req.params.id, req.body || {}, actorUser));

  if (result?.error) return res.status(result.status || 400).json({ error: result.error });

  const db = readDb();
  const project = db.projects.find((item) => item.id === req.params.id);
  if (!result.duplicate) {
    await handleProjectResponseNotifications({ kind: result.kind, project, item: result.internalItem || result.item, actorUser });
  }

  res.json({
    message: result.message,
    kind: result.kind,
    item: result.item
  });
});

app.post('/projects/:id/pray', async (req, res) => {
  const body = { ...(req.body || {}), kind: 'prayer' };
  const actorUser = extractBearerUser(req);
  const result = withDb((db) => createProjectResponse(db, req.params.id, body, actorUser));

  if (result?.error) return res.status(result.status || 400).json({ error: result.error });
  const db = readDb();
  const project = db.projects.find((item) => item.id === req.params.id);
  if (!result.duplicate) {
    await handleProjectResponseNotifications({ kind: result.kind, project, item: result.internalItem || result.item, actorUser });
  }
  res.json({ message: result.message, kind: result.kind, item: result.item });
});

app.post('/projects/:id/reply', async (req, res) => {
  const body = { ...(req.body || {}), kind: 'reply' };
  const actorUser = extractBearerUser(req);
  const result = withDb((db) => createProjectResponse(db, req.params.id, body, actorUser));

  if (result?.error) return res.status(result.status || 400).json({ error: result.error });
  const db = readDb();
  const project = db.projects.find((item) => item.id === req.params.id);
  if (!result.duplicate) {
    await handleProjectResponseNotifications({ kind: result.kind, project, item: result.internalItem || result.item, actorUser });
  }
  res.json({ message: result.message, kind: result.kind, item: result.item });
});

app.post('/projects/:id/report', (req, res) => {
  const { reason, details } = req.body || {};
  if (!reason) return res.status(400).json({ error: 'Reason is required' });

  withDb((db) => {
    db.reports.push({
      id: createId(),
      project_id: req.params.id,
      reason,
      details: details || '',
      created_at: now()
    });
  });

  res.json({ message: 'Report submitted successfully' });
});


app.post('/email/unsubscribe', (req, res) => {
  const tokenValue = String(req.body?.token || req.query?.token || '').trim();
  if (!tokenValue) return res.status(400).json({ error: 'Unsubscribe token is required' });

  const updated = withDb((db) => {
    const user = db.users.find((item) => String(item.unsubscribe_token || '') === tokenValue);
    if (!user) return null;
    user.receive_engagement_emails = false;
    user.unsubscribed_at = now();
    return publicUser(user);
  });

  if (!updated) return res.status(404).json({ error: 'Unsubscribe link is invalid or expired' });
  res.json({ message: 'You have been unsubscribed from weekly prayer request emails.', user: updated });
});

app.get('/email/unsubscribe', (req, res) => {
  const tokenValue = String(req.query?.token || '').trim();
  if (!tokenValue) {
    return res.status(400).send('<h1>ChristHelper</h1><p>Unsubscribe token is required.</p>');
  }

  const updated = withDb((db) => {
    const user = db.users.find((item) => String(item.unsubscribe_token || '') === tokenValue);
    if (!user) return null;
    user.receive_engagement_emails = false;
    user.unsubscribed_at = now();
    return publicUser(user);
  });

  if (!updated) return res.status(404).send('<h1>ChristHelper</h1><p>This unsubscribe link is invalid or expired.</p>');
  res.send('<h1>ChristHelper</h1><p>You have been unsubscribed from weekly prayer request emails.</p><p>You can enable them again from your Profile preferences.</p>');
});


app.post('/feedback', async (req, res) => {
  const allowedTypes = new Set(['Suggestion', 'Feature Request', 'Bug Report', 'Question', 'Prayer Request Issue', 'Support Enquiry', 'Volunteer Application', 'Other']);
  const body = req.body || {};
  const name = String(body.name || '').trim();
  const email = String(body.email || '').trim();
  const type = allowedTypes.has(String(body.type || '').trim()) ? String(body.type || '').trim() : 'Other';
  const message = String(body.message || '').trim();
  const request_id = String(body.request_id || '').trim();

  if (!name) return res.status(400).json({ error: 'Name is required' });
  if (!email || !/^\S+@\S+\.\S+$/.test(email)) return res.status(400).json({ error: 'A valid email is required' });
  if (!message) return res.status(400).json({ error: 'Message is required' });

  const feedback = normalizeFeedback({
    id: createId(),
    name,
    email,
    type,
    message,
    request_id,
    status: 'New',
    created_at: now(),
    reviewed_at: null
  });

  withDb((db) => {
    db.feedback.push(feedback);
    return feedback;
  });

  await sendAdminFeedbackNotification(feedback);
  res.status(201).json({ message: 'Thanks! Your feedback has been sent.', item: feedback });
});

app.get('/admin/feedback', authRequired, adminRequired, (req, res) => {
  const db = readDb();
  const items = (db.feedback || [])
    .map((item) => clone(normalizeFeedback(item)))
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')));
  res.json({ items });
});

app.post('/admin/feedback/:id/review', authRequired, adminRequired, (req, res) => {
  const result = withDb((db) => {
    const item = (db.feedback || []).find((feedback) => feedback.id === req.params.id);
    if (!item) return { error: 'Feedback not found', status: 404 };
    item.status = 'Reviewed';
    item.reviewed_at = now();
    return { item: clone(normalizeFeedback(item)) };
  });
  if (result.error) return res.status(result.status || 400).json({ error: result.error });
  res.json({ message: 'Feedback marked as reviewed', item: result.item });
});

app.delete('/admin/feedback/:id', authRequired, adminRequired, (req, res) => {
  const result = withDb((db) => {
    const list = db.feedback || [];
    const index = list.findIndex((feedback) => feedback.id === req.params.id);
    if (index === -1) return { error: 'Feedback not found', status: 404 };
    const [deleted] = list.splice(index, 1);
    return { item: clone(deleted) };
  });
  if (result.error) return res.status(result.status || 400).json({ error: result.error });
  res.json({ message: 'Feedback deleted', item: result.item });
});

app.post('/admin/engagement-email/send-now', authRequired, adminRequired, async (req, res) => {
  try {
    const result = await sendEngagementEmails({ force: true });
    res.json(result);
  } catch (error) {
    console.error('Manual engagement email failed', error.message);
    res.status(500).json({ error: error.message || 'Unable to send engagement email' });
  }
});

app.get('/admin/projects', authRequired, adminRequired, (req, res) => {
  const db = readDb();
  const items = [...db.projects].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  res.json({ items: clone(items) });
});

app.post('/admin/projects/:id/review', authRequired, adminRequired, (req, res) => {
  const { funding_approved, admin_reviewed, verified_ministry, status, financial_denied, denied_reason, cancellation_reason } = req.body || {};

  const updated = withDb((db) => {
    const project = db.projects.find((item) => item.id === req.params.id);
    if (!project) return null;

    if (funding_approved !== undefined) {
      project.funding_approved = Boolean(funding_approved);
      if (project.funding_approved) {
        project.financial_denied = false;
        project.denied_reason = '';
      }
    }

    if (financial_denied !== undefined) {
      project.financial_denied = Boolean(financial_denied);
      if (project.financial_denied) {
        project.funding_approved = false;
        project.denied_reason = String(denied_reason || '').trim();
      } else if (denied_reason !== undefined) {
        project.denied_reason = String(denied_reason || '').trim();
      }
    } else if (denied_reason !== undefined) {
      project.denied_reason = String(denied_reason || '').trim();
    }

    if (admin_reviewed !== undefined) project.admin_reviewed = Boolean(admin_reviewed);
    if (verified_ministry !== undefined) project.verified_ministry = Boolean(verified_ministry);

    if (status !== undefined) {
      project.status = String(status);
      if (project.status === 'cancelled') {
        project.funding_approved = false;
        project.financial_denied = false;
        project.cancellation_reason = String(cancellation_reason || '').trim();
        project.cancelled_at = now();
      } else if (project.status === 'active') {
        project.cancellation_reason = '';
        project.cancelled_at = null;
      }
    } else if (cancellation_reason !== undefined) {
      project.cancellation_reason = String(cancellation_reason || '').trim();
    }

    return clone(project);
  });

  if (!updated) return res.status(404).json({ error: 'Request not found' });
  res.json({ message: 'Request updated', project: updated });
});

app.post('/payments/project-checkout', async (req, res) => {
  try {
    const { project_id, donor_name, donor_email, donor_message, amount_project, amount_platform } = req.body || {};
    const db = readDb();
    const project = db.projects.find((item) => item.id === project_id);
    if (!project) return res.status(404).json({ error: 'Request not found' });
    if (project.status !== 'active' || project.archived || project.excluded) {
      return res.status(400).json({ error: 'This request is not available for donations' });
    }
    if (!project.funding_approved) return res.status(400).json({ error: 'Financial support is not enabled for this request yet' });

    if (project.campaign_expiry_date) {
      const expiry = new Date(`${project.campaign_expiry_date}T23:59:59`);
      if (!Number.isNaN(expiry.getTime()) && expiry < new Date()) {
        return res.status(400).json({ error: 'This fundraising campaign has expired' });
      }
    }

    const owner = db.users.find((item) => item.id === project.created_by);
    if (!owner?.stripe_account_id || !owner?.stripe_charges_enabled) {
      return res.status(400).json({ error: 'The request owner has not finished Stripe onboarding yet' });
    }

    const projectAmount = Number(amount_project || 0);
    const platformAmount = Number(amount_platform || 0);
    if (projectAmount <= 0 && platformAmount <= 0) {
      return res.status(400).json({ error: 'Enter a valid donation amount' });
    }

    const donation = withDb((state) => {
      const record = normalizeDonation({
        id: createId(),
        project_id,
        donor_name: donor_name || 'Anonymous',
        donor_email: donor_email || '',
        donor_message: String(donor_message || '').trim(),
        amount_project: projectAmount,
        amount_platform: platformAmount,
        currency: CURRENCY,
        stripe_session_id: '',
        stripe_account_id: owner.stripe_account_id,
        payment_status: 'pending',
        donation_type: 'project',
        created_at: now()
      });
      state.donations.push(record);
      return clone(record);
    });

    if (!stripe) {
      return res.json({
        demo_mode: true,
        message: 'Stripe is not configured yet. Donation recorded in demo mode.',
        donation_id: donation.id
      });
    }

    const totalAmount = Math.round((projectAmount + platformAmount) * 100);
    const applicationFee = Math.max(0, Math.round(platformAmount * 100));

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [{
        price_data: {
          currency: CURRENCY,
          product_data: { name: `Support: ${project.title}` },
          unit_amount: totalAmount
        },
        quantity: 1
      }],
      success_url: `${FRONTEND_URL}/success.html?type=project&session_id={CHECKOUT_SESSION_ID}&project_id=${encodeURIComponent(project_id)}`,
      cancel_url: `${FRONTEND_URL}/project.html?id=${project_id}`,
      customer_email: donor_email || undefined,
      payment_intent_data: {
        application_fee_amount: applicationFee || undefined,
        transfer_data: {
          destination: owner.stripe_account_id
        },
        description: donor_message
          ? `Support for ${project.title} - ${String(donor_message).trim().slice(0, 180)}`
          : `Support for ${project.title}`
      },
      metadata: {
        donation_id: donation.id,
        project_id: project_id,
        owner_user_id: owner.id,
        donation_type: 'project',
        donor_message: String(donor_message || '').trim().slice(0, 300)
      }
    });

    withDb((state) => {
      const target = state.donations.find((item) => item.id === donation.id);
      if (target) target.stripe_session_id = session.id;
    });

    res.json({ url: session.url, session_id: session.id });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Unable to create checkout session' });
  }
});

app.post('/payments/platform-checkout', async (req, res) => {
  try {
    const { donor_name, donor_email, amount_platform } = req.body || {};
    const platformAmount = Number(amount_platform || 0);
    if (platformAmount <= 0) return res.status(400).json({ error: 'Enter a valid amount' });

    const donation = withDb((state) => {
      const record = normalizeDonation({
        id: createId(),
        project_id: null,
        donor_name: donor_name || 'Anonymous',
        donor_email: donor_email || '',
        amount_project: 0,
        amount_platform: platformAmount,
        currency: CURRENCY,
        stripe_session_id: '',
        stripe_account_id: '',
        payment_status: 'pending',
        donation_type: 'platform',
        created_at: now()
      });
      state.donations.push(record);
      return clone(record);
    });

    if (!stripe) {
      return res.json({
        demo_mode: true,
        message: 'Stripe is not configured yet. Platform support recorded in demo mode.',
        donation_id: donation.id
      });
    }

    const session = await stripe.checkout.sessions.create({
      mode: 'payment',
      line_items: [{
        price_data: {
          currency: CURRENCY,
          product_data: { name: 'Support ChristHelper' },
          unit_amount: Math.round(platformAmount * 100)
        },
        quantity: 1
      }],
      success_url: `${FRONTEND_URL}/success.html?type=platform&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${FRONTEND_URL}/help-christhelper.html`,
      customer_email: donor_email || undefined,
      metadata: { donation_id: donation.id, donation_type: 'platform' }
    });

    withDb((state) => {
      const target = state.donations.find((item) => item.id === donation.id);
      if (target) target.stripe_session_id = session.id;
    });

    res.json({ url: session.url, session_id: session.id });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Unable to create checkout session' });
  }
});

app.get('/payments/confirm-session', async (req, res) => {
  try {
    if (!stripe) {
      return res.status(400).json({ error: 'Stripe is not configured yet on the backend' });
    }

    const sessionId = String(req.query.session_id || '').trim();
    if (!sessionId) {
      return res.status(400).json({ error: 'session_id is required' });
    }

    const session = await stripe.checkout.sessions.retrieve(sessionId);
    const donationId = session.metadata?.donation_id || '';
    if (!donationId) {
      return res.status(404).json({ error: 'Donation metadata not found for this session' });
    }

    let result = null;

    withDb((db) => {
      const donation = db.donations.find((item) => item.id === donationId);
      if (!donation) {
        result = { error: 'Donation not found', status: 404 };
        return;
      }

      donation.stripe_session_id = session.id;
      donation.checkout_session_status = String(session.payment_status || '');

      if (session.payment_status === 'paid') {
        const applied = applyPaidDonation(db, donation, session);
        result = {
          ok: true,
          payment_status: 'paid',
          already_processed: !applied.changed,
          donation: clone(donation),
          project_id: donation.project_id || null
        };
        if (applied.changed) {
          setTimeout(() => { handleDonationNotifications(clone(donation)); }, 0);
        }
        return;
      }

      result = {
        ok: true,
        payment_status: session.payment_status || 'unpaid',
        donation: clone(donation),
        project_id: donation.project_id || null
      };
    });

    if (result?.error) {
      return res.status(result.status || 400).json({ error: result.error });
    }

    res.json(result);
  } catch (error) {
    console.error('Confirm session failed:', error);
    res.status(500).json({ error: 'Unable to confirm Stripe session' });
  }
});

app.post('/webhook', (req, res) => {
  if (!stripe || !process.env.STRIPE_WEBHOOK_SECRET) {
    console.log('Webhook skipped: Stripe or STRIPE_WEBHOOK_SECRET not configured');
    return res.status(200).send('Webhook skipped');
  }

  const sig = req.headers['stripe-signature'];
  let event;

  try {
    event = stripe.webhooks.constructEvent(req.body, sig, process.env.STRIPE_WEBHOOK_SECRET);
  } catch (err) {
    console.error('Webhook signature error:', err.message);
    return res.status(400).send(`Webhook Error: ${err.message}`);
  }

  console.log('Stripe webhook received:', event.type);

  if (event.type === 'checkout.session.completed') {
    const session = event.data.object;
    const donationId = session.metadata?.donation_id;

    withDb((db) => {
      const donation = db.donations.find((item) => item.id === donationId);
      if (!donation) {
        console.log('Webhook donation not found for donation_id:', donationId);
        return;
      }

      const applied = applyPaidDonation(db, donation, session);
      if (applied.changed) {
        setTimeout(() => { handleDonationNotifications(clone(donation)); }, 0);
      }
      console.log('Donation processing result:', {
        donation_id: donation.id,
        changed: applied.changed,
        project_id: donation.project_id || null,
        reason: applied.reason || ''
      });
    });
  }

  if (event.type === 'account.updated') {
    const account = event.data.object;
    withDb((db) => {
      const user = db.users.find((item) => item.stripe_account_id === account.id);
      if (!user) return;

      user.stripe_details_submitted = Boolean(account.details_submitted);
      user.stripe_charges_enabled = Boolean(account.charges_enabled);
      user.stripe_payouts_enabled = Boolean(account.payouts_enabled);
      user.stripe_onboarding_complete = Boolean(account.details_submitted && account.charges_enabled);
    });
  }

  res.json({ received: true });
});

app.get('/admin/users', authRequired, adminRequired, (req, res) => {
  const db = readDb();
  const items = [...db.users]
    .sort((a, b) => String(b.created_at || '').localeCompare(String(a.created_at || '')))
    .map((user) => getAdminUserView(db, user));
  res.json({ items: clone(items) });
});

app.post('/admin/users/:id/inactivate', authRequired, adminRequired, (req, res) => {
  const updated = withDb((db) => {
    const user = db.users.find((item) => item.id === req.params.id);
    if (!user) return { error: 'User not found', status: 404 };
    if (user.id === req.user.id) return { error: 'You cannot inactivate your own admin account', status: 400 };

    user.is_active = false;
    user.deactivated_at = now();

    for (const project of db.projects) {
      if (project.created_by === user.id && String(project.status || 'active') === 'active') {
        project.status = 'inactive';
        project.archived = true;
      }
    }

    return { user: getAdminUserView(db, user) };
  });

  if (updated?.error) return res.status(updated.status || 400).json({ error: updated.error });
  res.json({ message: 'User inactivated', user: updated.user });
});

app.post('/admin/users/:id/activate', authRequired, adminRequired, (req, res) => {
  const updated = withDb((db) => {
    const user = db.users.find((item) => item.id === req.params.id);
    if (!user) return { error: 'User not found', status: 404 };

    user.is_active = true;
    user.deactivated_at = null;
    return { user: getAdminUserView(db, user) };
  });

  if (updated?.error) return res.status(updated.status || 400).json({ error: updated.error });
  res.json({ message: 'User activated', user: updated.user });
});

app.post('/admin/users/:id/promote', authRequired, adminRequired, (req, res) => {
  const updated = withDb((db) => {
    const user = db.users.find((item) => item.id === req.params.id);
    if (!user) return { error: 'User not found', status: 404 };

    user.role = 'admin';
    return { user: getAdminUserView(db, user) };
  });

  if (updated?.error) return res.status(updated.status || 400).json({ error: updated.error });
  res.json({ message: 'User promoted to admin', user: updated.user });
});

app.delete('/admin/users/:id', authRequired, adminRequired, (req, res) => {
  const updated = withDb((db) => {
    const userIndex = db.users.findIndex((item) => item.id === req.params.id);
    if (userIndex === -1) return { error: 'User not found', status: 404 };

    const user = db.users[userIndex];
    if (user.id === req.user.id) return { error: 'You cannot delete your own admin account', status: 400 };
    if (String(user.role || '') === 'admin') return { error: 'Delete is blocked for admin users. Inactivate the account instead.', status: 400 };

    const ownsProjects = db.projects.some((project) => project.created_by === user.id);
    if (ownsProjects) {
      return { error: 'This user already owns projects. Inactivate the account instead of deleting it.', status: 400 };
    }

    db.users.splice(userIndex, 1);
    return { ok: true };
  });

  if (updated?.error) return res.status(updated.status || 400).json({ error: updated.error });
  res.json({ message: 'User deleted' });
});

app.get('/admin/donations', authRequired, adminRequired, (req, res) => {
  const db = readDb();
  const items = [...db.donations].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  res.json({ items: clone(items) });
});

readDb();
runEngagementEmailScheduler();
setInterval(runEngagementEmailScheduler, 60 * 60 * 1000);

app.listen(PORT, () => {
  console.log(`ChristHelper backend running on http://localhost:${PORT}`);
  console.log(`Frontend URL: ${FRONTEND_URL}`);
  console.log(`SQLite DB path: ${DB_PATH}`);
  console.log(`Legacy data file path: ${LEGACY_DATA_FILE}`);
  console.log(`Stripe configured: ${Boolean(stripe)}`);
  console.log(`Webhook secret configured: ${Boolean(process.env.STRIPE_WEBHOOK_SECRET)}`);
  console.log('Demo admin: admin@christhelper.local / admin123');
});