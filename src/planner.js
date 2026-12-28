// Deadline logic. No model calls here: the numbers must be right every time.
import { addDays, daysBetween, hours, isISODate, pretty } from './dates.js';
import { NEUTRAL, capacityFor, dayName, isAvoided } from './habits.js';

const HORIZON = 120;

const dueOrToday = (t, today) => (t.due < today ? today : t.due);

/** Minutes available from today to `date`. `capacity` is minutes a day, or a function of the date for learned habits. */
export function minutesUntil(date, today, capacity) {
  const n = daysBetween(today, date) + 1;
  if (typeof capacity !== 'function') return capacity * n;
  let have = 0;
  for (let i = 0; i < n; i++) have += capacity(addDays(today, i));
  return have;
}

/** Minutes of work due on or before `date`, against the minutes available until then. */
export function loadUntil(tasks, date, today, capacity) {
  const need = tasks.reduce((s, t) => s + (dueOrToday(t, today) <= date ? t.effort_min : 0), 0);
  return { need, have: minutesUntil(date, today, capacity) };
}

/** The first date by which the work due no longer fits, ignoring overload that was already there. */
export function findOverload(existing, candidate, today, capacity) {
  const all = [...existing, candidate];
  const dates = [...new Set(all.map((t) => dueOrToday(t, today)))].filter((d) => d >= candidate.due).sort();
  for (const date of dates) {
    const { need, have } = loadUntil(all, date, today, capacity);
    if (need > have) return { date, need, have };
  }
  return null;
}

/** Earliest date that fits without pushing any existing task past its own deadline. */
export function earliestFit(existing, effort, today, capacity, from = today, skip = () => false) {
  for (let i = 0; i < HORIZON; i++) {
    const due = addDays(from, i);
    if (skip(due)) continue;
    if (!findOverload(existing, { due, effort_min: effort }, today, capacity)) return due;
  }
  return addDays(from, HORIZON);
}

/**
 * Check a date for a task. Returns null if it fits, otherwise what is full and what could move.
 * `existing` must not include the task itself.
 */
export function checkDate({ task, date, existing, today, capacity }) {
  const over = findOverload(existing, { due: date, effort_min: task.effort_min }, today, capacity);
  if (!over) return null;
  const movable = existing
    .filter((t) => dueOrToday(t, today) <= over.date)
    .map((t) => {
      const candidate = { due: date, effort_min: task.effort_min };
      const others = existing.filter((o) => o.id !== t.id);
      // `clears` means moving this one task is enough on its own.
      const clears = !findOverload(others, candidate, today, capacity);
      const to = earliestFit([...others, candidate], t.effort_min, today, capacity, addDays(over.date, 1));
      return { id: t.id, title: t.title, due: t.due, to, effort_min: t.effort_min, fixed: !!t.stated_due, clears };
    })
    // Offer flexible dates before ones the user said out loud, then the biggest win.
    .sort((a, b) => Number(b.clears) - Number(a.clears) || Number(a.fixed) - Number(b.fixed) || b.effort_min - a.effort_min)
    .slice(0, 3);
  const free = earliestFit(existing, task.effort_min, today, capacity, date);
  return {
    date,
    full_by: over.date,
    need: over.need,
    have: over.have,
    message: `That is ${hours(over.need)} of work due by ${pretty(over.date, today)}, and you have about ${hours(over.have)}. What should move?`,
    movable,
    free_date: free,
  };
}

/**
 * Propose a date and say why, in one or two sentences.
 * `habits` (from habits.js) adds the person's usual breathing room and keeps days they avoid clear.
 * A date they said out loud is always kept. `capacity` here is plain minutes a day; the habits are applied inside,
 * so the reason can say what changed compared with the plain rule.
 */
export function proposeDate({ task, existing, today, capacity: base, habits = NEUTRAL }) {
  const capacity = capacityFor(base, habits);
  const eff = hours(task.effort_min);
  const scaled = task.est_min && task.est_min !== task.effort_min && habits.effortFactor !== 1
    ? ` That's your usual ×${habits.effortFactor} on the first guess of ${hours(task.est_min)}.` : '';
  if (task.stated_due && isISODate(task.stated_due) && task.stated_due >= today) {
    const conflict = checkDate({ task, date: task.stated_due, existing, today, capacity });
    return { due: task.stated_due, reason: `You said ${pretty(task.stated_due, today)}. It looks like about ${eff} of work.${scaled}`, conflict };
  }
  const skip = (d) => isAvoided(habits, d);
  const first = earliestFit(existing, task.effort_min, today, base);
  const fits = earliestFit(existing, task.effort_min, today, capacity, today, skip);
  const due = habits.shiftDays ? earliestFit(existing, task.effort_min, today, capacity, addDays(fits, habits.shiftDays), skip) : fits;
  const before = existing.filter((t) => dueOrToday(t, today) <= first);
  const beforeMin = before.reduce((s, t) => s + t.effort_min, 0);
  let reason = `About ${eff} of work, and `;
  reason += before.length
    ? `${before.length} other task${before.length > 1 ? 's' : ''} (${hours(beforeMin)}) due by then.`
    : 'nothing else is due before it.';
  if (due === first) reason += before.length ? ' This is the first day it fits.' : '';
  else {
    const why = [];
    if (fits !== first) why.push(`you usually keep ${dayName(first)}s clear`);
    if (habits.shiftDays && due !== fits) why.push(`you usually give yourself ${habits.shiftDays} more day${habits.shiftDays > 1 ? 's' : ''}`);
    reason += ` It would fit ${pretty(first, today)}, but ${why.join(' and ')}.`;
  }
  return { due, reason: reason + scaled, conflict: null, learned: due !== first || !!scaled };
}

/** Order for "What now?": overdue first, then least slack, then a prepared step, then smaller work. */
export function rankNow(tasks, today, capacity) {
  const slack = (t) => daysBetween(today, t.due) - Math.ceil(t.effort_min / capacity) + 1;
  const ready = (t) => (['ready', 'approved'].includes(t.step_status) ? 0 : 1);
  return [...tasks].sort((a, b) => slack(a) - slack(b) || ready(a) - ready(b) || a.effort_min - b.effort_min || a.id - b.id);
}
