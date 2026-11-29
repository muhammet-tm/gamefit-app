// One-time codes typed by the user (the email code that confirms a sign-up).
//
// Supabase lets a project send email codes of 6 to 10 digits. The hosted
// project sends 8 (DevOps audit, 29 November 2026) while the sign-up screen
// held exactly 6, so nobody could type the code they were sent. The field now
// takes the configured length when VITE_AUTH_OTP_LENGTH says what it is, and
// any length from 6 to 10 otherwise; the server decides whether the code is
// right. Digits typed on an Arabic or Persian keyboard, or full-width digits,
// count as the same digits.
//
// Import-free on purpose: Register.jsx uses this without loading zod, and the
// Node tests import it directly. validation.js re-exports it and wraps the
// same rule in a zod schema for scripts/check-validation.mjs.
export const OTP_MIN_LENGTH = 6;
export const OTP_MAX_LENGTH = 10;
export const OTP_MESSAGE_ANY = 'Enter the code from the email';

/** A configured code length (6 to 10), or null when unset or out of range. */
export function otpLengthFrom(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= OTP_MIN_LENGTH && n <= OTP_MAX_LENGTH ? n : null;
}

// Digit sets that mean 0 to 9: Arabic-Indic, Extended Arabic-Indic (Persian,
// Urdu) and full-width. Written as code points so the source stays ASCII.
const DIGIT_ZEROS = [0x0660, 0x06f0, 0xff10];

/** What the code field keeps of what was typed or pasted: ASCII digits only, at most `max`. */
export function normalizeOtpInput(value, max = OTP_MAX_LENGTH) {
  let out = '';
  for (const ch of String(value ?? '')) {
    const code = ch.codePointAt(0);
    if (code >= 0x30 && code <= 0x39) out += ch;
    else {
      const zero = DIGIT_ZEROS.find((z) => code >= z && code <= z + 9);
      if (zero !== undefined) out += String(code - zero);
    }
    if (out.length >= max) break;
  }
  return out.slice(0, max);
}

/** The pattern a complete code matches: exactly `length` digits, or 6 to 10 when it is null. */
export function otpPattern(length = null) {
  const exact = otpLengthFrom(length);
  return exact ? new RegExp(`^[0-9]{${exact}}$`) : /^[0-9]{6,10}$/;
}

/** The sentence for a code that is not complete yet. */
export function otpMessage(length = null) {
  const exact = otpLengthFrom(length);
  return exact ? `Enter the ${exact}-digit code from the email` : OTP_MESSAGE_ANY;
}

/** True when `code` is a complete code for the configured length. */
export function isCompleteOtp(code, length = null) {
  return typeof code === 'string' && otpPattern(length).test(code);
}
