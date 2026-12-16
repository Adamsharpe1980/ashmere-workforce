import { config } from '../config.ts';

let override: Date | null = config.fixedNow ? new Date(config.fixedNow) : null;

/** Current time. Tests can pin it with AW_FIXED_NOW so dates are repeatable. */
export function now(): Date {
  return override ? new Date(override) : new Date();
}
export function setNowForTests(d: Date | null) {
  override = d;
}
