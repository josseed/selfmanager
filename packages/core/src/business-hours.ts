// Business-hours arithmetic for follow-up deadlines: Monday–Friday, 09:00–18:00 in the machine's
// local time. Pure (no clock reads) so it can be tested.

export const BUSINESS_START = 9;
export const BUSINESS_END = 18;

const MIN = 60_000;

/** Moves `t` forward to the nearest instant inside business hours (or leaves it if already inside). */
function intoBusinessHours(t: Date): Date {
  let d = new Date(t);
  for (let i = 0; i < 10; i++) {
    const day = d.getDay();
    const open = new Date(d.getFullYear(), d.getMonth(), d.getDate(), BUSINESS_START);
    const close = new Date(d.getFullYear(), d.getMonth(), d.getDate(), BUSINESS_END);
    if (day === 0 || day === 6 || d >= close) {
      d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, BUSINESS_START);
    } else if (d < open) {
      d = open;
    } else {
      return d;
    }
  }
  return d;
}

/** `from` plus `hours` of business time. Time outside business hours does not count. */
export function addBusinessHours(from: Date, hours: number): Date {
  let left = Math.max(0, hours) * 60 * MIN;
  let t = intoBusinessHours(from);
  for (let i = 0; i < 2000; i++) {
    const close = new Date(t.getFullYear(), t.getMonth(), t.getDate(), BUSINESS_END);
    const avail = close.getTime() - t.getTime();
    if (left <= avail) return new Date(t.getTime() + left);
    left -= avail;
    t = intoBusinessHours(close);
  }
  return t;
}
