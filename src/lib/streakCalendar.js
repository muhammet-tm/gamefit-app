// The streak calendar's month, drawn in Dubai days (app audit of 10 December
// 2026, finding 7).
//
// The server counts a streak in Asia/Dubai calendar days (log_workout, and
// dubaiDay() and liveStreak() in activityDay.js). The calendar used the
// device's time zone, so for anyone outside UTC+4 a workout late in the
// evening or early in the morning could light a different day from the one
// the streak counted, and "today" could be a day off. Now every date on the
// calendar is a Dubai date: the month window, the days with a workout, today,
// and which month is the current one.
//
// Asia/Dubai is UTC+4 all year (no daylight saving time), so a Dubai date is
// a UTC date shifted by four hours.
//
// Only activityDay.js is imported, which imports nothing, so the unit tests
// can load this in plain Node.
import { dubaiDay } from './activityDay.js';

const DUBAI_OFFSET_MS = 4 * 3_600_000;

/** Today in Dubai: { year, month (0-11), day }. */
export function dubaiToday(now = new Date()) {
  const [y, m, d] = dubaiDay(now).split('-').map(Number);
  return { year: y, month: m - 1, day: d };
}

/** The instants [start, end) of a Dubai calendar month (month is 0-11). */
export function dubaiMonthWindow(year, month) {
  return [
    new Date(Date.UTC(year, month, 1) - DUBAI_OFFSET_MS),
    new Date(Date.UTC(year, month + 1, 1) - DUBAI_OFFSET_MS),
  ];
}

/** The days of that month (1-31) with at least one workout, as Dubai dates. */
export function activeDubaiDays(createdAts, year, month) {
  const prefix = `${year}-${String(month + 1).padStart(2, '0')}-`;
  const days = new Set();
  for (const at of createdAts ?? []) {
    const t = new Date(at);
    if (Number.isNaN(t.getTime())) continue;
    const day = dubaiDay(t);
    if (day.startsWith(prefix)) days.add(Number(day.slice(8)));
  }
  return days;
}

/** The shape of a month's grid. Calendar arithmetic only, no time zone. */
export function monthGrid(year, month) {
  const first = new Date(Date.UTC(year, month, 1));
  return {
    daysInMonth: new Date(Date.UTC(year, month + 1, 0)).getUTCDate(),
    firstWeekday: (first.getUTCDay() + 6) % 7, // Monday first
    label: first.toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' }),
  };
}

/** The month `dir` months from `view`, never past the current Dubai month. */
export function shiftMonth(view, dir, now = new Date()) {
  const t = new Date(Date.UTC(view.year, view.month + dir, 1));
  const next = { year: t.getUTCFullYear(), month: t.getUTCMonth() };
  const today = dubaiToday(now);
  if (next.year > today.year || (next.year === today.year && next.month > today.month)) return view;
  return next;
}
