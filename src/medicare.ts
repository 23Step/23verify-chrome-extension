/**
 * Pure TypeScript Australian Medicare Card Number & IRN validation, formatting,
 * and APP 9–safe masking helpers (mirrored from @23verify/shared/au-medicare.ts).
 */

const MEDICARE_WEIGHTS = [1, 3, 7, 9, 1, 3, 7, 9] as const;

export type NormalizedMedicareResult =
  | {
      ok: true;
      digits10: string;
      formatted: string;
      masked: string;
      issueNumber: number;
    }
  | {
      ok: false;
      reason: string;
    };

export function computeAustralianMedicareCheckDigit(first8Digits: string): number | null {
  if (!/^[2-6]\d{7}$/.test(first8Digits)) return null;
  let sum = 0;
  for (let i = 0; i < 8; i++) {
    sum += Number(first8Digits[i]) * MEDICARE_WEIGHTS[i]!;
  }
  return sum % 10;
}

export function formatAustralianMedicareInput(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 10);
  if (digits.length > 9) {
    return `${digits.slice(0, 4)} ${digits.slice(4, 9)} ${digits.slice(9)}`;
  }
  if (digits.length > 4) {
    return `${digits.slice(0, 4)} ${digits.slice(4)}`;
  }
  return digits;
}

export function maskAustralianMedicareNumber(digits10: string, irn?: string | null): string {
  const clean = digits10.replace(/\D/g, '');
  if (clean.length !== 10) return '•••• ••••• •';
  const base = `•••• •••${clean.slice(7, 9)} ${clean.slice(9)}`;
  const cleanIrn = (irn ?? '').trim();
  return /^[1-9]$/.test(cleanIrn) ? `${base} / IRN ${cleanIrn}` : base;
}

export function normalizeAustralianMedicareNumber(raw: string): NormalizedMedicareResult {
  const digits = raw.replace(/[\s-]+/g, '').trim();
  if (!/^\d{10}$/.test(digits)) {
    return {
      ok: false,
      reason: 'Enter a valid 10-digit Australian Medicare card number (e.g. 2428 12344 1).',
    };
  }
  if (!/^[2-6]/.test(digits)) {
    return {
      ok: false,
      reason: 'Australian Medicare card numbers must start with a digit between 2 and 6.',
    };
  }
  const expectedCheck = computeAustralianMedicareCheckDigit(digits.slice(0, 8));
  const actualCheck = Number(digits[8]);
  if (expectedCheck === null || actualCheck !== expectedCheck) {
    return {
      ok: false,
      reason: 'Medicare card number failed the official Services Australia check-digit validation.',
    };
  }
  const issueNumber = Number(digits[9]);
  if (!Number.isInteger(issueNumber) || issueNumber < 1 || issueNumber > 9) {
    return {
      ok: false,
      reason: 'Medicare card issue number (10th digit) must be between 1 and 9.',
    };
  }
  return {
    ok: true,
    digits10: digits,
    formatted: `${digits.slice(0, 4)} ${digits.slice(4, 9)} ${digits.slice(9)}`,
    masked: maskAustralianMedicareNumber(digits),
    issueNumber,
  };
}
