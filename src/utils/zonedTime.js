/**
 * Wall-clock time in a time zone <-> UTC (2026-12-23), using Node's own zone data
 * (daylight saving included). No library in this project does it.
 */
const formatters = new Map();
const formatter = (timeZone) => {
    if (!formatters.has(timeZone)) {
        formatters.set(timeZone, new Intl.DateTimeFormat('en-US', {
            timeZone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric',
        }));
    }
    return formatters.get(timeZone);
};

const isTimeZone = (tz) => {
    try { return Boolean(tz && typeof tz === 'string' && formatter(tz)); } catch { return false; }
};

/** { year, month, day, hour, minute, second } of a moment, as a clock in that zone shows it. */
const zonedParts = (date, timeZone) => Object.fromEntries(
    formatter(timeZone).formatToParts(date).filter((p) => p.type !== 'literal').map((p) => [p.type, Number(p.value)]),
);

const offsetMs = (ms, timeZone) => {
    const p = zonedParts(new Date(ms), timeZone);
    return Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) - Math.floor(ms / 1000) * 1000;
};

/** ("2026-01-29", "10:00", "Asia/Kolkata") -> Date in UTC, or null when it is not a real date / time. */
const zonedToUtc = (day, time, timeZone) => {
    const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
    const t = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(time || ''));
    if (!d || !t || !isTimeZone(timeZone)) return null;
    const wall = Date.UTC(+d[1], +d[2] - 1, +d[3], +t[1], +t[2]);
    if (new Date(wall).toISOString().slice(0, 10) !== day) return null; // 31 February
    // Second pass: the offset at the answer, not at the guess (matters around a clock change).
    const guess = wall - offsetMs(wall, timeZone);
    return new Date(wall - offsetMs(guess, timeZone));
};

/** "2026-01-29" of a moment in that zone. */
const zonedDay = (date, timeZone) => {
    const p = zonedParts(date, timeZone);
    return `${p.year}-${String(p.month).padStart(2, '0')}-${String(p.day).padStart(2, '0')}`;
};

const addDays = (day, n) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);

/** Whole calendar days from one moment to another, in that zone. */
const daysBetween = (from, to, timeZone) =>
    Math.round((Date.parse(zonedDay(to, timeZone)) - Date.parse(zonedDay(from, timeZone))) / 86400000);

module.exports = { isTimeZone, zonedToUtc, zonedDay, addDays, daysBetween };
