/**
 * Prototype safeguard: this test environment must hold fictional people only. Contact details are accepted only
 * from ranges reserved for examples and drama, so real contact details cannot be entered by mistake.
 * Remove this guard only as part of an approved production build (docs/PRODUCTION-READINESS.md).
 *
 * - Email: the reserved example domains (RFC 2606 / RFC 6761): example.test, example.com, example.org, example.net
 * - Phone: Ofcom drama numbers: 07700 900000 to 07700 900999, 0115 496 0000 to 0115 496 0999, 01632 960000 to 01632 960999
 * - Postcode: the ZZ99 pseudo-postcode area
 */
import { HttpError } from '../auth/permissions.ts';

const EMAIL = /^[a-z0-9._%+-]+@(example\.(test|com|org|net))$/i;
const PHONES = [/^07700900\d{3}$/, /^01154960\d{3}$/, /^01632960\d{3}$/];
const POSTCODE = /^ZZ99 ?\d[A-Z]{2}$/i;

export const FICTIONAL_RULES = 'This is a test environment for fictional people only. Use an @example.test email, an Ofcom drama phone number (07700 900xxx) and a ZZ99 postcode.';

export function assertFictionalEmail(v: string | null | undefined, label: string) {
  if (v && !EMAIL.test(v.trim())) throw new HttpError(400, `${label}: only fictional addresses ending @example.test (or example.com, .org, .net) can be used in this test environment.`);
}
export function assertFictionalPhone(v: string | null | undefined, label: string) {
  if (!v) return;
  const digits = v.replace(/[\s()-]/g, '');
  if (!PHONES.some((p) => p.test(digits))) throw new HttpError(400, `${label}: only fictional phone numbers (07700 900000 to 07700 900999) can be used in this test environment.`);
}
export function assertFictionalPostcode(v: string | null | undefined) {
  if (v && !POSTCODE.test(v.trim())) throw new HttpError(400, 'Postcode: only fictional ZZ99 postcodes (for example ZZ99 1AA) can be used in this test environment.');
}
