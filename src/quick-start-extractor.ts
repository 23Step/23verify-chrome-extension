import type {
  QuickStartConfidence,
  QuickStartLabeledField,
  QuickStartPsaHintId,
  QuickStartRawPageInput,
  QuickStartSnapshot,
} from './types.js';

const MAX_SELECTION_CHARS = 2000;
const MAX_VISIBLE_TEXT_CHARS = 8000;
const MAX_ALTERNATE_ITEMS = 3;

const TFN_WEIGHTS = [1, 4, 3, 7, 5, 8, 6, 9, 10] as const;
const MEDICARE_WEIGHTS = [1, 3, 7, 9, 1, 3, 7, 9] as const;
const ABN_WEIGHTS = [10, 1, 3, 5, 7, 9, 11, 13, 15, 17, 19] as const;

const SENSITIVE_FIELD_RE =
  /\b(?:password|passwd|passphrase|secret|api[\s_-]?key|token|tfn|tax[\s_-]?file|medicare|passport|driver[\s_-]?licen[cs]e|licen[cs]e[\s_-]?no|card[\s_-]?number|credit[\s_-]?card|cvv|cvc|security[\s_-]?code|pin|dob|date[\s_-]?of[\s_-]?birth|birth[\s_-]?date|bsb|bank[\s_-]?account)\b/i;

const GENERIC_NON_CALLER_EMAIL_PREFIXES = new Set([
  'noreply',
  'no-reply',
  'donotreply',
  'do-not-reply',
  'mailer-daemon',
  'postmaster',
  'notifications',
  'notification',
  'alerts',
  'alert',
  'system',
  'support',
  'helpdesk',
  'servicedesk',
  'tickets',
  'ticket',
  'billing',
  'admin',
  'info',
  'hello',
  'contact',
  'security',
  'privacy',
]);

const EMAIL_RE = /\b[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9.-]{1,190}\.[A-Za-z]{2,24}\b/g;

// Matches Australian mobile (+61 4xx / 04xx) and Australian landline (+61 2/3/7/8 / 02/03/07/08)
const AU_PHONE_RE =
  /(?:\+?61[\s.-]?(?:\(0\))?[\s.-]?[23478]|(?:\(0[2378]\)|04))[\s.-]?\d(?:[\s.-]?\d){7}\b/g;

// Matches digit runs (possibly separated by spaces or hyphens) for APP 9 / PAN checksum checks
const DIGIT_RUN_RE = /\b(?:\d[\s-]?){9,19}\b/g;

const TICKET_REF_PATTERNS: readonly RegExp[] = [
  /\b([A-Z]{2,6}-\d{2,8})\b/,
  /\b(T\d{8}\.\d{3,5})\b/i,
  /\b(INC\d{5,10}|REQ\d{5,10}|RITM\d{5,10}|SR\d{4,10}|CASE\d{4,10})\b/i,
  /(?:ticket|case|incident|request)\s*#?\s*([A-Z0-9][A-Z0-9.-]{2,18})\b/i,
  /#(\d{3,10})\b/,
];

function cleanSingleLine(raw: string | null | undefined, maxLen: number): string {
  return (raw ?? '')
    .replace(/[\r\n\t\x00-\x1f\x7f]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, maxLen);
}

/**
 * ATO 9-digit Tax File Number modulo-11 checksum check (APP 9 redaction firewall).
 */
export function isValidAustralianTfnDigits(digits: string): boolean {
  if (!/^\d{9}$/.test(digits)) return false;
  if (/^(\d)\1{8}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < 9; i += 1) {
    sum += Number(digits[i]) * TFN_WEIGHTS[i]!;
  }
  return sum % 11 === 0;
}

/**
 * Services Australia 10-digit Medicare card number checksum check (APP 9 redaction firewall).
 */
export function isValidAustralianMedicareDigits(digits: string): boolean {
  if (!/^[2-6]\d{9}$/.test(digits)) return false;
  let sum = 0;
  for (let i = 0; i < 8; i += 1) {
    sum += Number(digits[i]) * MEDICARE_WEIGHTS[i]!;
  }
  return sum % 10 === Number(digits[8]);
}

/**
 * Luhn checksum for 13-19 digit payment card PANs (PCI / APP 11 redaction firewall).
 */
export function isValidLuhnPanDigits(digits: string): boolean {
  if (!/^\d{13,19}$/.test(digits)) return false;
  if (/^(\d)\1+$/.test(digits)) return false;
  let sum = 0;
  let doubleNext = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = Number(digits[i]);
    if (doubleNext) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    doubleNext = !doubleNext;
  }
  return sum % 10 === 0;
}

/**
 * Australian Business Number (ABN) 11-digit weighted checksum (excluded from phone extraction).
 */
export function isValidAustralianAbnDigits(digits: string): boolean {
  if (!/^\d{11}$/.test(digits)) return false;
  let sum = (Number(digits[0]) - 1) * ABN_WEIGHTS[0];
  for (let i = 1; i < 11; i += 1) {
    sum += Number(digits[i]) * ABN_WEIGHTS[i]!;
  }
  return sum % 89 === 0;
}

/**
 * Strips Australian government identifiers (TFN, Medicare) and payment card PANs from a string
 * and reports how many sensitive tokens were removed locally inside the browser.
 */
export function redactSensitiveApp9Tokens(raw: string): { text: string; redactedCount: number } {
  let redactedCount = 0;
  const text = raw.replace(DIGIT_RUN_RE, (match) => {
    const digits = match.replace(/\D/g, '');
    // Preserve valid Australian phone numbers starting with 04 / 02 / 03 / 07 / 08 / 61
    if (
      (digits.length === 10 && /^0[23478]\d{8}$/.test(digits)) ||
      (digits.length === 11 && /^61[23478]\d{8}$/.test(digits))
    ) {
      return match;
    }
    if (
      isValidLuhnPanDigits(digits) ||
      isValidAustralianMedicareDigits(digits) ||
      isValidAustralianTfnDigits(digits)
    ) {
      redactedCount += 1;
      return ' ';
    }
    return match;
  });
  return { text, redactedCount };
}

export function isSensitiveFieldHint(labelOrName: string): boolean {
  return SENSITIVE_FIELD_RE.test(labelOrName);
}

export interface QuickStartUrlHint {
  psaId: QuickStartPsaHintId;
  psaLabel: string;
  host: string;
  ticketRef: string | null;
}

/**
 * Clean-room public URL route recognizer for common MSP PSAs & ITSMs so Quick Start
 * automatically displays the PSA name and ticket reference before native API connectors exist.
 */
export function detectQuickStartUrlHint(rawUrl: string | null | undefined): QuickStartUrlHint {
  const fallback: QuickStartUrlHint = {
    psaId: 'generic',
    psaLabel: 'Web App',
    host: '',
    ticketRef: null,
  };
  if (!rawUrl) return fallback;

  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return fallback;
  }

  const host = parsed.hostname.toLowerCase();
  const pathname = parsed.pathname;

  const queryParam = (...names: string[]): string | null => {
    for (const [k, v] of parsed.searchParams.entries()) {
      if (names.some((n) => n.toLowerCase() === k.toLowerCase()) && v.trim()) {
        return v.trim();
      }
    }
    return null;
  };

  if (host.endsWith('.syncromsp.com')) {
    const m = pathname.match(/\/tickets\/(\d+)/i);
    return { psaId: 'syncro', psaLabel: 'Syncro MSP', host, ticketRef: m?.[1] ? `#${m[1]}` : null };
  }
  if (host === 'app.atera.com' || host.endsWith('.atera.com')) {
    const m = pathname.match(/\/tickets?\/(\d+)/i);
    return { psaId: 'atera', psaLabel: 'Atera', host, ticketRef: m?.[1] ? `#${m[1]}` : null };
  }
  if (host.endsWith('.halopsa.com') || host.endsWith('.haloitsm.com')) {
    const id = queryParam('id', 'ticketid') ?? pathname.match(/\/tickets?\/(\d+)/i)?.[1] ?? null;
    return { psaId: 'halopsa', psaLabel: 'HaloPSA', host, ticketRef: id ? `#${id}` : null };
  }
  if (host.endsWith('.autotask.net')) {
    const id = queryParam('ticketId', 'id');
    return { psaId: 'autotask', psaLabel: 'Datto Autotask', host, ticketRef: id ? `#${id}` : null };
  }
  if (host.endsWith('.myconnectwise.net') || host.endsWith('.connectwisedev.com')) {
    const id = queryParam('srRecID', 'recid', 'recordId');
    return { psaId: 'connectwise', psaLabel: 'ConnectWise PSA', host, ticketRef: id ? `#${id}` : null };
  }
  if (host.endsWith('.kaseya.com') && host.includes('bms')) {
    const id = queryParam('ID', 'ticketId');
    return { psaId: 'kaseya_bms', psaLabel: 'Kaseya BMS', host, ticketRef: id ? `BMS-${id}` : null };
  }
  if (host.endsWith('.superops.ai') || host.endsWith('.superops.com') || pathname.includes('/mock-psa/superops/')) {
    const m = pathname.match(/\/tickets?\/([A-Z0-9-]{2,20})/i);
    return {
      psaId: 'superops',
      psaLabel: 'SuperOps',
      host,
      ticketRef: m?.[1] ? m[1].toUpperCase() : null,
    };
  }
  if (host.endsWith('.gorelo.io') || host.endsWith('.gorelo.com')) {
    const m = pathname.match(/\/tickets?\/([A-Z0-9-]{2,20})/i);
    return { psaId: 'gorelo', psaLabel: 'Gorelo', host, ticketRef: m?.[1] ? m[1].toUpperCase() : null };
  }
  if (host.endsWith('.ninjarmm.com') || host.endsWith('.ninjaone.com')) {
    const m = pathname.match(/\/tickets?\/(\d+)/i);
    return { psaId: 'ninjaone', psaLabel: 'NinjaOne', host, ticketRef: m?.[1] ? `#${m[1]}` : null };
  }
  if (host.endsWith('.zendesk.com')) {
    const m = pathname.match(/\/tickets\/(\d+)/i);
    return { psaId: 'zendesk', psaLabel: 'Zendesk', host, ticketRef: m?.[1] ? `ZD-${m[1]}` : null };
  }
  if (host.endsWith('.freshservice.com') || host.endsWith('.freshdesk.com')) {
    const m = pathname.match(/\/tickets\/(\d+)/i);
    const isService = host.endsWith('.freshservice.com');
    return {
      psaId: 'freshservice',
      psaLabel: isService ? 'Freshservice' : 'Freshdesk',
      host,
      ticketRef: m?.[1] ? `#${m[1]}` : null,
    };
  }
  if (host.endsWith('.atlassian.net')) {
    const m = pathname.match(/\/browse\/([A-Z][A-Z0-9]{1,9}-\d{1,8})/i);
    return {
      psaId: 'jira_sm',
      psaLabel: 'Jira Service Management',
      host,
      ticketRef: m?.[1] ? m[1].toUpperCase() : null,
    };
  }
  if (host.endsWith('.service-now.com')) {
    const ref = queryParam('sysparm_query')?.match(/(INC\d{5,10}|REQ\d{5,10}|RITM\d{5,10})/i)?.[1] ?? null;
    return { psaId: 'servicenow', psaLabel: 'ServiceNow', host, ticketRef: ref ? ref.toUpperCase() : null };
  }

  return {
    psaId: 'generic',
    psaLabel: host || 'Web App',
    host,
    ticketRef: null,
  };
}

function normalizeEmailCandidate(raw: string): string | null {
  const clean = raw.trim().replace(/^mailto:/i, '').split('?')[0]?.trim().toLowerCase() ?? '';
  if (!clean || !/^[a-z0-9._%+-]{1,64}@[a-z0-9.-]{1,190}\.[a-z]{2,24}$/.test(clean)) {
    return null;
  }
  return clean;
}

function normalizeAuPhoneCandidate(raw: string): string | null {
  const trimmed = raw.trim().replace(/^tel:/i, '').trim();
  const digits = trimmed.replace(/\D/g, '');
  if (isValidAustralianAbnDigits(digits)) return null;
  if (digits.length === 10 && digits.startsWith('04')) {
    return `${digits.slice(0, 4)} ${digits.slice(4, 7)} ${digits.slice(7)}`;
  }
  if (digits.length === 11 && digits.startsWith('614')) {
    const local = `0${digits.slice(2)}`;
    return `${local.slice(0, 4)} ${local.slice(4, 7)} ${local.slice(7)}`;
  }
  if (digits.length === 10 && /^0[2378]\d{8}$/.test(digits)) {
    return `${digits.slice(0, 2)} ${digits.slice(2, 6)} ${digits.slice(6)}`;
  }
  if (digits.length === 11 && /^61[2378]\d{8}$/.test(digits)) {
    const local = `0${digits.slice(2)}`;
    return `${local.slice(0, 2)} ${local.slice(2, 6)} ${local.slice(6)}`;
  }
  return null;
}

function isPlausiblePersonName(raw: string): boolean {
  const clean = cleanSingleLine(raw, 80);
  if (clean.length < 3 || clean.length > 70) return false;
  if (clean.includes('@') || /\d/.test(clean)) return false;
  if (SENSITIVE_FIELD_RE.test(clean)) return false;
  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length < 2 || words.length > 4) return false;
  return words.every((w) => /^[A-Z][A-Za-z'’-]{1,24}$/.test(w));
}

function extractTicketRefFromText(text: string): string | null {
  for (const re of TICKET_REF_PATTERNS) {
    const m = text.match(re);
    if (m?.[1]) {
      const val = m[1].trim();
      return /^\d+$/.test(val) ? `#${val}` : val.toUpperCase();
    }
  }
  return null;
}

function extractEmailsFromText(text: string): string[] {
  const out: string[] = [];
  const matches = text.match(EMAIL_RE) ?? [];
  for (const m of matches) {
    const normalized = normalizeEmailCandidate(m);
    if (normalized) out.push(normalized);
  }
  return out;
}

function extractPhonesFromText(text: string): string[] {
  const out: string[] = [];
  const matches = text.match(AU_PHONE_RE) ?? [];
  for (const m of matches) {
    const normalized = normalizeAuPhoneCandidate(m);
    if (normalized) out.push(normalized);
  }
  return out;
}

function scoreEmail(email: string, agentEmail: string, agentDomain: string): number {
  if (agentEmail && email === agentEmail) return -1000;
  const [localPart = '', domain = ''] = email.split('@');
  if (GENERIC_NON_CALLER_EMAIL_PREFIXES.has(localPart)) return -100;
  if (agentDomain && domain === agentDomain) return 10; // Prefer external customer email over MSP's own domain
  return 100;
}

function scorePhone(phone: string): number {
  const digits = phone.replace(/\D/g, '');
  if (digits.startsWith('04')) return 100; // Prefer mobile numbers for SMS / caller identity
  return 50;
}

function deriveNameFromEmail(email: string): string | null {
  const local = email.split('@')[0] ?? '';
  const parts = local.split(/[._-]+/).filter((p) => /^[a-z]{2,20}$/i.test(p));
  if (parts.length < 2 || parts.length > 3) return null;
  return parts
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1).toLowerCase())
    .join(' ');
}

export interface ExtractQuickStartOptions {
  excludeEmail?: string | null;
  source?: 'selection' | 'active_tab' | 'clipboard';
}

/**
 * Clean-room universal extractor: runs the APP 3 / APP 9 / APP 11 redaction firewall and scores
 * semantic hints into a strictly bounded `QuickStartSnapshot` DTO (zero raw page text/HTML).
 */
export function extractQuickStartFromPayload(
  rawInput: QuickStartRawPageInput,
  opts?: ExtractQuickStartOptions,
): QuickStartSnapshot {
  const agentEmail = normalizeEmailCandidate(opts?.excludeEmail ?? '') ?? '';
  const agentDomain = agentEmail.includes('@') ? (agentEmail.split('@')[1] ?? '') : '';

  const urlHint = detectQuickStartUrlHint(rawInput.url);
  let totalRedacted = rawInput.inTabRedactedCount ?? 0;

  const selectionRaw = (rawInput.selectionText ?? '').slice(0, MAX_SELECTION_CHARS);
  const titleRaw = cleanSingleLine(rawInput.title, 180);
  const visibleRaw = (rawInput.visibleText ?? '').slice(0, MAX_VISIBLE_TEXT_CHARS);

  const selectionClean = redactSensitiveApp9Tokens(selectionRaw);
  const titleClean = redactSensitiveApp9Tokens(titleRaw);
  const visibleClean = redactSensitiveApp9Tokens(visibleRaw);
  totalRedacted +=
    selectionClean.redactedCount + titleClean.redactedCount + visibleClean.redactedCount;

  const hasSelection = selectionClean.text.trim().length > 0;
  const source: QuickStartSnapshot['source'] =
    opts?.source ?? (hasSelection ? 'selection' : 'active_tab');

  const emailScores = new Map<string, number>();
  const phoneScores = new Map<string, number>();
  let callerName: string | null = null;
  let companyName: string | null = null;
  let ticketSubject: string | null = null;
  let ticketRef: string | null = urlHint.ticketRef;

  const recordEmail = (raw: string, bonus: number) => {
    const email = normalizeEmailCandidate(raw);
    if (!email) return;
    const base = scoreEmail(email, agentEmail, agentDomain);
    if (base < 0) return;
    const next = base + bonus;
    emailScores.set(email, Math.max(emailScores.get(email) ?? -Infinity, next));
  };

  const recordPhone = (raw: string, bonus: number) => {
    const phone = normalizeAuPhoneCandidate(raw);
    if (!phone) return;
    const next = scorePhone(phone) + bonus;
    phoneScores.set(phone, Math.max(phoneScores.get(phone) ?? -Infinity, next));
  };

  // 1. Highlighted text or clipboard snippet (highest precision)
  if (hasSelection) {
    for (const email of extractEmailsFromText(selectionClean.text)) {
      recordEmail(email, 80);
    }
    for (const phone of extractPhonesFromText(selectionClean.text)) {
      recordPhone(phone, 80);
    }
    ticketRef = ticketRef ?? extractTicketRefFromText(selectionClean.text);

    for (const line of selectionClean.text.split(/[\r\n]+/)) {
      const cleaned = cleanSingleLine(line, 120);
      if (!cleaned) continue;
      const labelled = cleaned.match(/^(?:name|caller|requester|contact|from)\s*[:\-]\s*(.+)$/i);
      if (labelled?.[1] && !callerName && isPlausiblePersonName(labelled[1])) {
        callerName = cleanSingleLine(labelled[1], 80);
        continue;
      }
      const companyMatch = cleaned.match(/^(?:company|org|organisation|organization|client|customer)\s*[:\-]\s*(.+)$/i);
      if (companyMatch?.[1] && !companyName && !isSensitiveFieldHint(companyMatch[1])) {
        companyName = cleanSingleLine(companyMatch[1], 80);
        continue;
      }
      if (!callerName && isPlausiblePersonName(cleaned)) {
        callerName = cleaned;
      }
    }
  }

  // 2. Semantic links (mailto: / tel:) & semantic form/ARIA fields (when reading a tab)
  if (!hasSelection) {
    for (const mailto of rawInput.mailtoLinks ?? []) {
      recordEmail(mailto, 60);
    }
    for (const tel of rawInput.telLinks ?? []) {
      recordPhone(tel, 60);
    }

    for (const field of rawInput.labeledFields ?? []) {
      const label = cleanSingleLine(field.label, 80);
      if (!label || isSensitiveFieldHint(label)) continue;
      const cleanVal = redactSensitiveApp9Tokens(cleanSingleLine(field.value, 140));
      totalRedacted += cleanVal.redactedCount;
      const val = cleanSingleLine(cleanVal.text, 120);
      if (!val) continue;

      if (/email|e-mail/i.test(label)) {
        for (const e of extractEmailsFromText(val)) recordEmail(e, 75);
      } else if (/phone|mobile|tel|cell/i.test(label)) {
        for (const p of extractPhonesFromText(val)) recordPhone(p, 75);
      } else if (/requester|caller|contact|customer\s*name|full\s*name|^name$/i.test(label)) {
        if (!callerName && isPlausiblePersonName(val)) callerName = val;
      } else if (/company|client|account|organisation|organization|site/i.test(label)) {
        if (!companyName && val.length >= 2) companyName = val.slice(0, 80);
      } else if (/subject|summary|title/i.test(label)) {
        if (!ticketSubject && val.length >= 4) ticketSubject = val.slice(0, 120);
      } else if (/ticket|ref|case|incident/i.test(label)) {
        ticketRef = ticketRef ?? extractTicketRefFromText(val);
      }
    }

    // 3. Bounded visible page text fallback
    for (const email of extractEmailsFromText(visibleClean.text)) {
      recordEmail(email, 20);
    }
    for (const phone of extractPhonesFromText(visibleClean.text)) {
      recordPhone(phone, 20);
    }
  }

  // 4. Page title -> Ticket ref & subject
  if (titleClean.text) {
    ticketRef = ticketRef ?? extractTicketRefFromText(titleClean.text);
    if (!ticketSubject) {
      const strippedTitle = cleanSingleLine(
        titleClean.text
          .replace(/\s*[|\-–—]\s*(?:SuperOps|Syncro|HaloPSA|Autotask|ConnectWise|Kaseya|Zendesk|Freshservice|Freshdesk|Jira|ServiceNow|Gorelo|NinjaOne).*$/i, '')
          .replace(/^#?[A-Z0-9-]{2,18}\s*[:\-–—]\s*/i, ''),
        120,
      );
      if (strippedTitle.length >= 4) {
        ticketSubject = strippedTitle;
      }
    }
  }

  if (!ticketRef && !hasSelection) {
    ticketRef = extractTicketRefFromText(visibleClean.text);
  }

  const rankedEmails = [...emailScores.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([email]) => email);
  const rankedPhones = [...phoneScores.entries()]
    .sort((a, b) => b[1] - a[1])
    .map(([phone]) => phone);

  const callerEmail = rankedEmails[0] ?? null;
  const callerMobile = rankedPhones[0] ?? null;
  const alternateEmails = rankedEmails.slice(1, 1 + MAX_ALTERNATE_ITEMS);
  const alternatePhones = rankedPhones.slice(1, 1 + MAX_ALTERNATE_ITEMS);

  if (!callerName && callerEmail) {
    callerName = deriveNameFromEmail(callerEmail);
  }

  const hitCount = [callerName, callerEmail, callerMobile, ticketRef].filter(Boolean).length;
  const confidence: QuickStartConfidence =
    hitCount >= 3 ? 'high' : hitCount >= 1 ? 'medium' : 'low';

  return {
    source,
    host: urlHint.host || (source === 'clipboard' ? 'clipboard' : ''),
    psaId: urlHint.psaId,
    psaLabel: source === 'clipboard' ? 'Smart Paste' : urlHint.psaLabel,
    ticketRef,
    ticketSubject,
    callerName,
    callerEmail,
    callerMobile,
    companyName,
    alternateEmails,
    alternatePhones,
    redactedCount: totalRedacted,
    confidence,
    capturedAt: new Date().toISOString(),
  };
}

/**
 * Tier 0 zero-permission Smart Paste parser for copied ticket headers, email signatures, or CRM rows.
 */
export function parseQuickStartFromClipboardText(
  rawText: string,
  opts?: { excludeEmail?: string | null },
): QuickStartSnapshot {
  return extractQuickStartFromPayload(
    {
      url: '',
      title: '',
      selectionText: rawText.slice(0, MAX_SELECTION_CHARS),
      mailtoLinks: [],
      telLinks: [],
      labeledFields: [],
      visibleText: '',
      inTabRedactedCount: 0,
    },
    {
      excludeEmail: opts?.excludeEmail,
      source: 'clipboard',
    },
  );
}

/**
 * Self-contained, read-only, single-shot page collector injected ONLY on explicit user gesture
 * (`contextMenus`, `Alt+Shift+V` command, or per-host opt-in button click).
 *
 * IMPORTANT: Executed inside the target tab via `chrome.scripting.executeScript({ func })`.
 * Must not reference any outer module symbols; performs in-tab APP 9 redaction before returning.
 */
export function collectQuickStartPageInput(): QuickStartRawPageInput {
  const MAX_SEL = 2000;
  const MAX_TXT = 8000;
  const MAX_LINKS = 20;
  const MAX_FIELDS = 30;
  const SENSITIVE_RE =
    /\b(?:password|passwd|passphrase|secret|api[\s_-]?key|token|tfn|tax[\s_-]?file|medicare|passport|driver[\s_-]?licen[cs]e|card[\s_-]?number|credit[\s_-]?card|cvv|cvc|pin|dob|date[\s_-]?of[\s_-]?birth|bsb|bank[\s_-]?account)\b/i;

  const tfnWeights = [1, 4, 3, 7, 5, 8, 6, 9, 10];
  const medWeights = [1, 3, 7, 9, 1, 3, 7, 9];

  const isTfn = (d: string): boolean => {
    if (!/^\d{9}$/.test(d) || /^(\d)\1{8}$/.test(d)) return false;
    let s = 0;
    for (let i = 0; i < 9; i += 1) s += Number(d[i]) * tfnWeights[i]!;
    return s % 11 === 0;
  };
  const isMed = (d: string): boolean => {
    if (!/^[2-6]\d{9}$/.test(d)) return false;
    let s = 0;
    for (let i = 0; i < 8; i += 1) s += Number(d[i]) * medWeights[i]!;
    return s % 10 === Number(d[8]);
  };
  const isLuhn = (d: string): boolean => {
    if (!/^\d{13,19}$/.test(d) || /^(\d)\1+$/.test(d)) return false;
    let sum = 0;
    let dbl = false;
    for (let i = d.length - 1; i >= 0; i -= 1) {
      let n = Number(d[i]);
      if (dbl) {
        n *= 2;
        if (n > 9) n -= 9;
      }
      sum += n;
      dbl = !dbl;
    }
    return sum % 10 === 0;
  };

  let inTabRedactedCount = 0;
  const scrub = (raw: string): string =>
    raw.replace(/\b(?:\d[\s-]?){9,19}\b/g, (m) => {
      const d = m.replace(/\D/g, '');
      if (
        (d.length === 10 && /^0[23478]\d{8}$/.test(d)) ||
        (d.length === 11 && /^61[23478]\d{8}$/.test(d))
      ) {
        return m;
      }
      if (isLuhn(d) || isMed(d) || isTfn(d)) {
        inTabRedactedCount += 1;
        return ' ';
      }
      return m;
    });

  const selectionText = scrub(String(window.getSelection?.()?.toString() ?? '').slice(0, MAX_SEL));

  const mailtoLinks: string[] = [];
  for (const a of Array.from(document.querySelectorAll('a[href^="mailto:"]')).slice(0, MAX_LINKS)) {
    const href = a.getAttribute('href') ?? '';
    if (href) mailtoLinks.push(href.slice(0, 180));
  }

  const telLinks: string[] = [];
  for (const a of Array.from(document.querySelectorAll('a[href^="tel:"]')).slice(0, MAX_LINKS)) {
    const href = a.getAttribute('href') ?? '';
    if (href) telLinks.push(href.slice(0, 60));
  }

  const labeledFields: QuickStartLabeledField[] = [];
  const pushField = (label: string, value: string) => {
    if (labeledFields.length >= MAX_FIELDS) return;
    const cleanLabel = label.replace(/\s+/g, ' ').trim().slice(0, 80);
    const cleanValue = scrub(value.replace(/\s+/g, ' ').trim().slice(0, 140));
    if (!cleanLabel || !cleanValue || SENSITIVE_RE.test(cleanLabel)) return;
    labeledFields.push({ label: cleanLabel, value: cleanValue });
  };

  // Semantic form inputs (strictly skipping password, hidden, and payment autocomplete fields)
  const inputs = Array.from(document.querySelectorAll('input, select, textarea'));
  for (const node of inputs) {
    if (labeledFields.length >= MAX_FIELDS) break;
    const el = node as HTMLInputElement;
    const type = (el.type ?? '').toLowerCase();
    const ac = (el.getAttribute('autocomplete') ?? '').toLowerCase();
    if (
      type === 'password' ||
      type === 'hidden' ||
      type === 'file' ||
      ac.startsWith('cc-') ||
      ac.includes('password')
    ) {
      continue;
    }
    const val = typeof el.value === 'string' ? el.value.trim() : '';
    if (!val) continue;
    const labelText =
      el.getAttribute('aria-label') ||
      (el.id ? document.querySelector(`label[for="${CSS.escape(el.id)}"]`)?.textContent : '') ||
      el.getAttribute('name') ||
      el.getAttribute('placeholder') ||
      '';
    if (labelText) pushField(labelText, val);
  }

  // Semantic definition lists (<dt>/<dd>) and data-label/aria-label metadata nodes
  for (const dt of Array.from(document.querySelectorAll('dt')).slice(0, MAX_FIELDS)) {
    const dd = dt.nextElementSibling;
    if (dd && dd.tagName === 'DD') {
      pushField(dt.textContent ?? '', dd.textContent ?? '');
    }
  }
  for (const el of Array.from(document.querySelectorAll('[data-field-label], [aria-label]')).slice(
    0,
    MAX_FIELDS,
  )) {
    if (el.tagName === 'INPUT' || el.tagName === 'BUTTON' || el.tagName === 'A') continue;
    const label = el.getAttribute('data-field-label') || el.getAttribute('aria-label') || '';
    if (label && el.textContent) {
      pushField(label, el.textContent);
    }
  }

  // Bounded visible text from <main> or document.body (skipping script/style/nav)
  const root = document.querySelector('main, [role="main"]') ?? document.body;
  let visibleText = '';
  if (root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    const parts: string[] = [];
    let len = 0;
    let current = walker.nextNode();
    while (current && len < MAX_TXT) {
      const parent = current.parentElement;
      if (parent) {
        const tag = parent.tagName;
        if (
          tag !== 'SCRIPT' &&
          tag !== 'STYLE' &&
          tag !== 'NOSCRIPT' &&
          tag !== 'TEMPLATE' &&
          !parent.closest('[aria-hidden="true"], nav')
        ) {
          const chunk = (current.textContent ?? '').trim();
          if (chunk) {
            parts.push(chunk);
            len += chunk.length + 1;
          }
        }
      }
      current = walker.nextNode();
    }
    visibleText = scrub(parts.join('\n').slice(0, MAX_TXT));
  }

  return {
    url: window.location.href,
    title: scrub((document.title ?? '').slice(0, 180)),
    selectionText,
    mailtoLinks,
    telLinks,
    labeledFields,
    visibleText,
    inTabRedactedCount,
  };
}
