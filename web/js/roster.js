// Client-side CSV + roster parsing for the setup wizard and the People page.
// Columns: email,name,role,grade,classroom,guardianEmails (guardianEmails separated by ";").

export const ROSTER_COLUMNS = ['email', 'name', 'role', 'grade', 'classroom', 'guardianEmails'];
export const ROLES = ['student', 'parent', 'teacher', 'admin'];
const EMAIL_RX = /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/;
const MAX_ROWS = 5000;

/** RFC-4180-ish CSV parser: quoted fields, escaped quotes (""), commas/newlines inside quotes, CRLF, BOM. */
export function parseCsv(text) {
  const src = String(text || '').replace(/^﻿/, '');
  const rows = [];
  let row = [];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
      continue;
    }
    if (ch === '"' && cell === '') quoted = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(cell); rows.push(row); row = []; cell = '';
    } else cell += ch;
  }
  if (cell !== '' || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

const normKey = (h) => h.trim().toLowerCase().replace(/[^a-z]/g, '');
const HEADER_ALIASES = { email: 'email', name: 'name', fullname: 'name', displayname: 'name', role: 'role', grade: 'grade', gradelevel: 'grade', classroom: 'classroom', class: 'classroom', guardianemails: 'guardianEmails', guardians: 'guardianEmails', parentemails: 'guardianEmails' };

function columnMap(firstRow) {
  const mapped = firstRow.map((h) => HEADER_ALIASES[normKey(h)]);
  const isHeader = mapped.includes('email');
  return { isHeader, columns: isHeader ? mapped : ROSTER_COLUMNS };
}

function toPerson(cells, columns) {
  const raw = {};
  columns.forEach((key, i) => { if (key) raw[key] = (cells[i] || '').trim(); });
  return {
    email: (raw.email || '').toLowerCase(),
    name: raw.name || '',
    role: (raw.role || '').toLowerCase(),
    grade: raw.grade || '',
    classroom: raw.classroom || '',
    guardianEmails: (raw.guardianEmails || '').split(/[;|]/).map((e) => e.trim().toLowerCase()).filter(Boolean),
  };
}

function checkPerson(p, ctx) {
  const errors = [];
  const warnings = [];
  if (!EMAIL_RX.test(p.email)) errors.push(p.email ? 'Email is not valid' : 'Email is missing');
  if (!p.name) errors.push('Name is missing');
  if (!ROLES.includes(p.role)) errors.push(p.role ? `Unknown role "${p.role}"` : 'Role is missing');
  if (ctx.seen.has(p.email)) errors.push('Duplicate email in this file');
  p.guardianEmails.filter((g) => !EMAIL_RX.test(g)).forEach((g) => errors.push(`Guardian email "${g}" is not valid`));
  if (p.role === 'student' && !p.grade) warnings.push('No grade');
  if (p.role !== 'student' && p.guardianEmails.length) warnings.push('Guardian emails only apply to students');
  if (ctx.domain && p.role !== 'parent' && p.email && !p.email.endsWith('@' + ctx.domain)) warnings.push(`Not an @${ctx.domain} address`);
  if (p.classroom && ctx.classrooms.length && !ctx.classrooms.includes(p.classroom.toLowerCase())) warnings.push(`Classroom "${p.classroom}" is not in your classroom list`);
  return { errors, warnings };
}

/**
 * @param {string} text CSV text
 * @param {{ emailDomain?: string, classroomNames?: string[] }} [opts]
 * @returns {{ rows: Array<{ line: number, person: object, errors: string[], warnings: string[] }>, people: object[], error: string|null }}
 */
export function parseRoster(text, opts = {}) {
  const table = parseCsv(text);
  if (!table.length) return { rows: [], people: [], error: 'The file is empty.' };
  if (table.length > MAX_ROWS + 1) return { rows: [], people: [], error: `Please import at most ${MAX_ROWS} people at a time.` };
  const { isHeader, columns } = columnMap(table[0]);
  const ctx = { domain: (opts.emailDomain || '').replace(/^@/, '').toLowerCase(), classrooms: (opts.classroomNames || []).map((c) => c.toLowerCase()), seen: new Set() };
  const rows = table.slice(isHeader ? 1 : 0).map((cells, i) => {
    const person = toPerson(cells, columns);
    const { errors, warnings } = checkPerson(person, ctx);
    ctx.seen.add(person.email);
    return { line: i + (isHeader ? 2 : 1), person, errors, warnings };
  });
  const people = rows.filter((r) => !r.errors.length).map((r) => r.person);
  return { rows, people, error: null };
}

/** Converts a parsed person into the API shape (grade/classroom only when present). */
export function toApiPerson(p) {
  const out = { email: p.email, name: p.name, role: p.role };
  if (p.grade) out.grade = p.grade;
  if (p.classroom) out.classroom = p.classroom;
  if (p.guardianEmails.length) out.guardianEmails = p.guardianEmails;
  return out;
}

export const SAMPLE_CSV = 'email,name,role,grade,classroom,guardianEmails\n'
  + 'ms.lee@school.org,Jordan Lee,teacher,,Room 3B,\n'
  + 'ava@school.org,Ava Patel,student,3,Room 3B,priya.patel@gmail.com\n'
  + 'priya.patel@gmail.com,Priya Patel,parent,,,\n';
