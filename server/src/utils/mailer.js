import nodemailer from 'nodemailer';
import { env } from '../config/env.js';
import { isEmail } from './validate.js';

// Email delivery. Unconfigured SMTP -> logged and skipped; never throws.
let transport = null;
let transportOverridden = false;
let warnedUnconfigured = false;

function buildTransport() {
  if (!env.smtp.host) return null;
  return nodemailer.createTransport({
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
    console.error(`[mail] send failed (${subject}):`, err.message);
    return false;
  }
}

/**
 * Sends one message PER recipient (recipients never see each other's addresses).
 * Addresses that fail validation are skipped.
 * @returns {Promise<boolean>} true when at least one message was handed to the transport.
 */
export async function sendMail({ to, subject, text, html }) {
  const all = [].concat(to || []).filter(Boolean);
  const recipients = [...new Set(all.filter((addr) => isEmail(addr)).map((addr) => addr.trim()))];
  if (recipients.length !== all.length) console.warn(`[mail] skipped ${all.length - recipients.length} invalid recipient address(es).`);
  if (!recipients.length) return false;
  const t = getTransport();
  if (!t) {
    if (!warnedUnconfigured) console.warn('[mail] SMTP not configured (SMTP_HOST unset); skipping emails.');
    warnedUnconfigured = true;
    return false;
  }
  const results = await Promise.all(recipients.map((addr) => sendOne(t, addr, { subject, text, html })));
  return results.some(Boolean);
}

export const escapeHtml = (s) => String(s ?? '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
