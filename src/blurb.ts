export interface BuildBlurbInput {
  orgName: string;
  shortCode: string;
  confirmUrl: string;
  codeDomain: string;
  actionSummary: string;
  externalRef?: string | null;
  expiresAtIso?: string | null;
  mode: 'zero_link' | 'standard';
}

function stripProtocol(rawDomain: string): string {
  return rawDomain.trim().replace(/^https?:\/\//i, '').replace(/\/+$/, '') || '23verify.com.au';
}

/**
 * Formats caller-facing ticket / chat blurbs with strict zero-link anti-phishing mode
 * (never emits clickable `http://` or `https://` URLs in `zero_link` mode).
 */
export function buildCopyBlurb(input: BuildBlurbInput): string {
  const domainLabel = stripProtocol(input.codeDomain);
  const refLine = input.externalRef ? `Reference: ${input.externalRef}\n` : '';
  const expiryHint = input.expiresAtIso
    ? `Code expires at ${new Date(input.expiresAtIso).toLocaleTimeString('en-AU', {
        hour: '2-digit',
        minute: '2-digit',
      })}.`
    : 'Code expires in 30 minutes.';

  if (input.mode === 'zero_link') {
    return [
      `${input.orgName} — Identity Verification`,
      `Action: ${input.actionSummary}`,
      `${refLine}1. Open a browser and type ${domainLabel} directly (no clickable link).`,
      `2. Enter spoken code: ${input.shortCode}`,
      `3. Complete verification with 23Pass. ${expiryHint}`,
    ].join('\n');
  }

  return [
    `${input.orgName} — Identity Verification`,
    `Action: ${input.actionSummary}`,
    `${refLine}Verification code: ${input.shortCode}`,
    `Verify here: ${input.confirmUrl}`,
    expiryHint,
  ].join('\n');
}

const NATO_PHONETIC_MAP: Readonly<Record<string, string>> = {
  A: 'Alpha',
  B: 'Bravo',
  C: 'Charlie',
  D: 'Delta',
  E: 'Echo',
  F: 'Foxtrot',
  G: 'Golf',
  H: 'Hotel',
  I: 'India',
  J: 'Juliet',
  K: 'Kilo',
  L: 'Lima',
  M: 'Mike',
  N: 'November',
  O: 'Oscar',
  P: 'Papa',
  Q: 'Quebec',
  R: 'Romeo',
  S: 'Sierra',
  T: 'Tango',
  U: 'Uniform',
  V: 'Victor',
  W: 'Whiskey',
  X: 'X-ray',
  Y: 'Yankee',
  Z: 'Zulu',
};

/**
 * Formats a 6-character spoken code (e.g. `K7M-9P2`) into NATO phonetic groups
 * (`Kilo · 7 · Mike — 9 · Papa · 2`) to eliminate misheard phone characters.
 */
export function formatSpokenCodePhonetic(shortCode: string): string {
  const clean = shortCode.trim().toUpperCase();
  if (!clean) return '';
  return clean
    .split('-')
    .map((group) =>
      group
        .split('')
        .map((ch) => NATO_PHONETIC_MAP[ch] ?? ch)
        .join(' · '),
    )
    .join(' — ');
}

