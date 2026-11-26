import nodemailer from 'nodemailer';
import { env } from '../config/env.js';
import { isEmail } from './validate.js';
import { mapLimit } from './concurrency.js';

// Email delivery, in order of preference:
//  1. RESEND_API_KEY -> HTTPS API (works on Render free, which blocks outbound SMTP ports)
//  2. SMTP_HOST      -> pooled nodemailer SMTP transport
//  3. neither        -> logged once and skipped; never throws
// Logs never contain subjects, bodies or addresses (safety subjects carry student names).
export const MAIL_CONCURRENCY = 5;
export const RESEND_ENDPOINT = 'https://api.resend.com/emails';
const SMTP_MAX_CONNECTIONS = 3;
const RESEND_TIMEOUT_MS = 10_000;

let transport = null;
let transportOverridden = false;
let warnedUnconfigured = false;

/** Resend HTTPS transport with the nodemailer-like sendMail() shape. Retries once on 5xx/network errors. */
export function createResendTransport({ apiKey, fetchImpl = fetch, retryDelayMs = 500 }) {
  const post = (msg) => fetchImpl(RESEND_ENDPOINT, {
    method: 'POST',
    headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ from: msg.from, to: [msg.to], subject: msg.subject, text: msg.text, html: msg.html }),
    signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
  });
  return {
    kind: 'resend',
    async sendMail(msg) {
      let res;
      try {
        res = await post(msg);
      } catch {
        res = null;
      }
      if (!res || res.status >= 500) {
        await new Promise((r) => { setTimeout(r, retryDelayMs); });
        res = await post(msg);
      }
      if (!res.ok) throw Object.assign(new Error(`Resend responded ${res.status}`), { code: res.status });
      return { messageId: 'resend' };
    },
  };
}

function buildTransport() {
  if (env.resendApiKey) return createResendTransport({ apiKey: env.resendApiKey });
  if (!env.smtp.host) return null;
  return nodemailer.createTransport({
    pool: true,
    maxConnections: SMTP_MAX_CONNECTIONS,
    host: env.smtp.host,
    port: env.smtp.port,
    secure: env.smtp.port === 465,
    auth: env.smtp.user ? { user: env.smtp.user, pass: env.smtp.pass } : undefined,
  });
}

/** Tests (or alternative providers) can inject any object with sendMail(). */
export function setMailTransport(custom) {
  transport = custom;
  transportOverridden = custom !== null;
}

function getTransport() {
  if (!transport && !transportOverridden) transport = buildTransport();
  return transport;
}

export const isMailConfigured = () => Boolean(getTransport());

async function sendOne(t, to, { subject, text, html }) {
  try {
    await t.sendMail({ from: env.mailFrom, to, subject, text, html });
    return true;
  } catch (err) {
    console.error(`[mail] send failed: ${err.name}${err.code ? ` (${err.code})` : ''}`);
    return false;
  }
}

/**
 * Sends one message PER recipient (recipients never see each other's addresses), at most
 * MAIL_CONCURRENCY at a time. Addresses that fail validation are skipped.
 * @returns {Promise<boolean>} true when at least one message was handed to the transport.
 */
export async function sendMail({ to, subject, text, html }) {
  const all = [].concat(to || []).filter(Boolean);
  const recipients = [...new Set(all.filter((addr) => isEmail(addr)).map((addr) => addr.trim()))];
  if (recipients.length !== all.length) console.warn(`[mail] skipped ${all.length - recipients.length} invalid recipient address(es).`);
  if (!recipients.length) return false;
  const t = getTransport();
  if (!t) {
    if (!warnedUnconfigured) console.warn('[mail] no email transport (RESEND_API_KEY / SMTP_HOST unset); skipping emails.');
    warnedUnconfigured = true;
    return false;
  }
  const results = await mapLimit(recipients, MAIL_CONCURRENCY, (addr) => sendOne(t, addr, { subject, text, html }));
  return results.some(Boolean);
}

export const escapeHtml = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
