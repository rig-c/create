/** Strict ISO-8601 timestamp parsers that reject calendar rollover and out-of-range clock fields. */

function validCalendarDate(year: number, month: number, day: number): boolean {
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const check = new Date(Date.UTC(year, month - 1, day));
  return check.getUTCFullYear() === year && check.getUTCMonth() === month - 1 && check.getUTCDate() === day;
}

function validClockFields(hour: number, minute: number, second: number): boolean {
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 && second >= 0 && second <= 59;
}

function validOffset(offset: string): boolean {
  if (offset === 'Z') return true;
  const sign = offset[0];
  if (sign !== '+' && sign !== '-') return false;
  const hours = Number(offset.slice(1, 3));
  const minutes = Number(offset.slice(4, 6));
  return hours >= 0 && hours <= 23 && minutes >= 0 && minutes <= 59;
}

const ISO_CLOCK = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d):(\d\d)(?:\.\d+)?(Z|[+-]\d\d:\d\d)$/;

/** Parse an ISO-8601 timestamp with `Z` or `±HH:MM`, returning epoch ms or `NaN`. */
export function parseStrictIsoClock(value: unknown): number {
  if (typeof value !== 'string') return NaN;
  const match = ISO_CLOCK.exec(value);
  if (!match) return NaN;
  const [year, month, day, hour, minute, second] = match.slice(1, 7).map(Number);
  const offset = match[7]!;
  if (!validCalendarDate(year!, month!, day!) || !validClockFields(hour!, minute!, second!) || !validOffset(offset)) return NaN;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : NaN;
}

/** Return true iff `value` is a calendar-valid UTC ISO-8601 timestamp ending in `Z`. */
export function isStrictUtcInstant(value: unknown): value is string {
  return typeof value === 'string' && value.endsWith('Z') && Number.isFinite(parseStrictIsoClock(value));
}
