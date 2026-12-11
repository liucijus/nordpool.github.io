// Vilnius-local time helpers, shared by the page and the Node scripts.
export const TZ = "Europe/Vilnius";

const partsFmt = new Intl.DateTimeFormat("en-GB", {
  timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23",
  timeZoneName: "shortOffset",
});

/** Local Vilnius breakdown of a unix timestamp (seconds). */
export function local(tSec) {
  const o = {};
  for (const p of partsFmt.formatToParts(new Date(tSec * 1000))) o[p.type] = p.value;
  return {
    dateKey: `${o.year}-${o.month}-${o.day}`,
    hour: +o.hour, minute: +o.minute,
    weekend: o.weekday === "Sat" || o.weekday === "Sun",
    summer: o.timeZoneName === "GMT+3",
    hhmm: `${o.hour}:${o.minute}`,
  };
}

/** Calendar arithmetic on YYYY-MM-DD keys. */
export function addDays(dateKey, n) {
  const [y, m, d] = dateKey.split("-").map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
}

/** Unix seconds of local midnight starting the given Vilnius date. */
export function dayStartUtc(dateKey) {
  const [y, m, d] = dateKey.split("-").map(Number);
  for (const off of [2, 3]) {
    const t = Date.UTC(y, m - 1, d, -off) / 1000;
    const l = local(t);
    if (l.dateKey === dateKey && l.hour === 0 && l.minute === 0) return t;
  }
  throw new Error(`Cannot find Vilnius midnight for ${dateKey}`);
}

/** Number of 15-min slots in a Vilnius day (92/96/100 around DST changes). */
export const slotsInDay = (dateKey) => (dayStartUtc(addDays(dateKey, 1)) - dayStartUtc(dateKey)) / 900;
