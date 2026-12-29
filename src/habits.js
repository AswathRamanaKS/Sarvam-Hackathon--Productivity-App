// Learns scheduling habits from what the person actually does. Plain code, no model calls,
// so every suggestion can be explained in one sentence.
import { daysBetween, isISODate } from './dates.js';

const DAY_NAMES = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const weekday = (iso) => new Date(`${iso}T12:00:00`).getDay();

// How many signals before a habit counts. Low enough to show up in a short demo, high enough not to jump at one click.
export const MIN_EFFORT = 2;
export const MIN_DATES = 3;
export const MIN_AVOID = 2;
export const MIN_DONE = 3;

const BUCKETS = [
  [5, 12, 'mornings', 'before noon'],
  [12, 17, 'afternoons', 'between noon and 5 pm'],
  [17, 21, 'evenings', 'between 5 and 9 pm'],
  [21, 29, 'late nights', 'after 9 pm'],
];
const bucketOf = (h) => BUCKETS.find(([a, b]) => (h < 5 ? h + 24 : h) >= a && (h < 5 ? h + 24 : h) < b);

export const NEUTRAL = Object.freeze({
  samples: 0,
  effortFactor: 1,
  shiftDays: 0,
  avoid: [],
  dayWeight: [1, 1, 1, 1, 1, 1, 1],
  peak: null,
  notes: [],
});

/**
 * events: [{ type, data }] oldest first.
 *   effort   { model, to }        the person corrected the model's estimate
 *   accept   { proposed, chosen } a proposed date was accepted, maybe changed first
 *   postpone { from, to }         an accepted date was pushed later
 *   done     { date, hour }       a task was finished, in local time
 */
export function learn(events) {
  if (!events?.length) return NEUTRAL;
  const of = (type) => events.filter((e) => e.type === type).map((e) => e.data || {});
  const notes = [];

  // 1. Effort: how the person's own numbers compare with the model's guess. Geometric mean, so x2 and x0.5 cancel out.
  const ratios = of('effort').filter((d) => d.model > 0 && d.to > 0).slice(-10).map((d) => d.to / d.model);
  let effortFactor = 1;
  if (ratios.length >= MIN_EFFORT) {
    const g = Math.exp(ratios.reduce((s, r) => s + Math.log(r), 0) / ratios.length);
    effortFactor = Math.round(Math.min(3, Math.max(0.5, g)) * 10) / 10;
    if (Math.abs(effortFactor - 1) >= 0.2) {
      notes.push(effortFactor > 1
        ? `Tasks take you longer than first guessed, so new estimates are ×${effortFactor}.`
        : `You finish things faster than first guessed, so new estimates are ×${effortFactor}.`);
    } else effortFactor = 1;
  }

  // 2. Breathing room: how far the person moves dates past what was proposed. Unchanged accepts count as 0.
  const accepts = of('accept').filter((d) => isISODate(d.proposed) && isISODate(d.chosen));
  const postpones = of('postpone').filter((d) => isISODate(d.from) && isISODate(d.to));
  const deltas = [
    ...accepts.map((d) => daysBetween(d.proposed, d.chosen)),
    ...postpones.map((d) => daysBetween(d.from, d.to)),
  ].slice(-10);
  let shiftDays = 0;
  if (deltas.length >= MIN_DATES) {
    shiftDays = Math.min(7, Math.max(0, Math.round(deltas.reduce((s, x) => s + x, 0) / deltas.length)));
    if (shiftDays) notes.push(`You usually give yourself about ${shiftDays} more day${shiftDays > 1 ? 's' : ''} than first proposed, so proposals start later.`);
  }

  // 3. Days to keep clear: weekdays the person keeps moving work off, and doesn't pick or finish on.
  const away = Array(7).fill(0);
  const toward = Array(7).fill(0);
  for (const d of accepts) if (d.chosen !== d.proposed) { away[weekday(d.proposed)]++; toward[weekday(d.chosen)]++; }
  for (const d of postpones) { away[weekday(d.from)]++; toward[weekday(d.to)]++; }
  const done = of('done').filter((d) => isISODate(d.date));
  for (const d of done) toward[weekday(d.date)]++;
  const avoid = [];
  for (let i = 0; i < 7; i++) if (away[i] >= MIN_AVOID && away[i] > toward[i]) avoid.push(i);
  if (avoid.length === 7) avoid.length = 0; // moving everything everywhere is not a weekday habit
  const dayWeight = Array.from({ length: 7 }, (_, i) => (avoid.includes(i) ? 0.25 : 1));
  if (avoid.length) notes.push(`You keep moving work off ${list(avoid.map((i) => `${DAY_NAMES[i]}s`))}, so those days get less and new tasks aren't put there.`);

  // 4. When things actually get done.
  let peak = null;
  const hours = done.filter((d) => Number.isInteger(d.hour)).map((d) => d.hour);
  if (hours.length >= MIN_DONE) {
    const counts = new Map();
    for (const h of hours) { const b = bucketOf(h); counts.set(b, (counts.get(b) || 0) + 1); }
    const [best, n] = [...counts].sort((a, b) => b[1] - a[1])[0];
    if (n / hours.length >= 0.5) {
      peak = { name: best[2], range: best[3], share: Math.round((n / hours.length) * 100) };
      notes.push(`You finish most things in the ${best[2].replace(/s$/, '')} (${n} of ${hours.length}), so that's when the first step is offered.`);
    }
  }

  return { samples: events.length, effortFactor, shiftDays, avoid, dayWeight, peak, notes };
}

/** Minutes available on a date, for the planner. */
export const capacityFor = (base, habits = NEUTRAL) => (iso) => Math.round(base * habits.dayWeight[weekday(iso)]);

export const isAvoided = (habits, iso) => habits.avoid.includes(weekday(iso));
export const dayName = (iso) => DAY_NAMES[weekday(iso)];

function list(xs) {
  return xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`;
}
