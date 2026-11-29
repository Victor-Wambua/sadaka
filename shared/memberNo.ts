/**
 * Member numbers look like `M-0042-3`: the letter M, a four-digit serial and a Luhn check digit. The check
 * digit means a typing mistake (one wrong digit, or two neighbours swapped) is caught on the device, without
 * asking the server whether a number belongs to anyone. That matters because "this number is a member" is itself
 * sensitive: nobody should be able to find out by trying numbers.
 */

/** Luhn check digit for a string of digits. */
export function luhnDigit(digits: string): number {
  let sum = 0;
  // The check digit will sit to the right of these digits, so the rightmost digit here is doubled.
  for (let i = 0; i < digits.length; i += 1) {
    let d = digits.charCodeAt(digits.length - 1 - i) - 48;
    if (i % 2 === 0) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return (10 - (sum % 10)) % 10;
}

export const MAX_SERIAL = 9999;

/** `M-0042-3` for serial 42. */
export function formatMemberNo(serial: number): string {
  if (!Number.isInteger(serial) || serial < 1 || serial > MAX_SERIAL)
    throw new RangeError('A member serial is a whole number from 1 to 9999');
  const s = String(serial).padStart(4, '0');
  return `M-${s}-${luhnDigit(s)}`;
}

export type ParsedMemberNo =
  { ok: true; serial: number } | { ok: false; reason: 'format' | 'check' };

/** Accepts `M-0042-3`, `m00423`, `M 0042 3`. Returns the serial, or why not. */
export function parseMemberNo(input: string): ParsedMemberNo {
  const compact = input.trim().toUpperCase().replace(/[\s-]/g, '');
  const m = /^M(\d{4})(\d)$/.exec(compact);
  if (!m) return { ok: false, reason: 'format' };
  const [, serial = '', check = ''] = m;
  if (luhnDigit(serial) !== Number(check)) return { ok: false, reason: 'check' };
  const n = Number(serial);
  return n >= 1 ? { ok: true, serial: n } : { ok: false, reason: 'format' };
}

/** `M-••42-3`: enough for an auditor to tell two givers apart in a list, not enough to guess a number. */
export function maskMemberNo(serial: number): string {
  const s = String(serial).padStart(4, '0');
  return `M-••${s.slice(2)}-•`;
}
