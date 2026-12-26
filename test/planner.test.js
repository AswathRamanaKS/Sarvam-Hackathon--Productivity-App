import test from 'node:test';
import assert from 'node:assert/strict';
import { checkDate, earliestFit, proposeDate, rankNow } from '../src/planner.js';
import { addDays, daysBetween, isISODate } from '../src/dates.js';

const today = '2026-12-26';
const capacity = 120;
const t = (id, due, effort_min, extra = {}) => ({ id, title: `T${id}`, due, effort_min, ...extra });

test('dates cross month and year ends', () => {
  assert.equal(addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(daysBetween('2026-12-26', '2027-01-02'), 7);
  assert.equal(isISODate('2026-02-30'), false);
  assert.equal(isISODate('soon'), false);
});

test('a small task with an empty list is due today', () => {
  const p = proposeDate({ task: { effort_min: 60 }, existing: [], today, capacity });
  assert.equal(p.due, today);
  assert.equal(p.conflict, null);
});

test('a task bigger than a day gets enough days', () => {
  assert.equal(earliestFit([], 300, today, capacity), '2026-12-28');
});

test('a proposal never breaks an existing deadline', () => {
  const existing = [t(1, '2026-12-28', 330)]; // 30 minutes spare before the 28th
  assert.equal(earliestFit(existing, 30, today, capacity), today);
  assert.equal(earliestFit(existing, 60, today, capacity), '2026-12-29');
});

test('a stated date is kept, with push back when it does not fit', () => {
  const task = { effort_min: 200, stated_due: '2026-12-27' };
  const p = proposeDate({ task, existing: [t(1, '2026-12-27', 100)], today, capacity });
  assert.equal(p.due, '2026-12-27');
  assert.equal(p.conflict.need, 300);
  assert.equal(p.conflict.have, 240);
  assert.match(p.conflict.message, /What should move\?/);
});

test('push back offers a move that really clears the overload', () => {
  const existing = [t(1, '2026-12-27', 100), t(2, '2026-12-27', 100, { stated_due: '2026-12-27' })];
  const task = { effort_min: 120 };
  const c = checkDate({ task, date: '2026-12-27', existing, today, capacity });
  assert.equal(c.movable[0].id, 1, 'flexible task is offered before one with a stated date');
  assert.equal(c.movable[0].clears, true);
  const after = existing.map((e) => (e.id === 1 ? { ...e, due: c.movable[0].to } : e));
  assert.equal(checkDate({ task, date: '2026-12-27', existing: after, today, capacity }), null);
  assert.equal(checkDate({ task, date: c.free_date, existing, today, capacity }), null);
});

test('postponing into full days is caught, into free days is not', () => {
  const existing = [t(1, '2026-12-29', 480)];
  assert.ok(checkDate({ task: t(9, today, 60), date: '2026-12-29', existing, today, capacity }));
  assert.equal(checkDate({ task: t(9, today, 60), date: '2026-12-30', existing, today, capacity }), null);
});

test('overdue work counts against today', () => {
  const c = checkDate({ task: { effort_min: 60 }, date: today, existing: [t(1, '2026-12-20', 90)], today, capacity });
  assert.equal(c.need, 150);
});

test('overload that already exists later does not block an unrelated early finish check', () => {
  const p = proposeDate({ task: { effort_min: 30 }, existing: [t(1, '2026-12-26', 500)], today, capacity });
  assert.ok(p.due > today);
});

test('what now: overdue, then tight, then prepared work', () => {
  const ids = rankNow([
    t(1, '2027-01-05', 60), t(2, '2026-12-28', 60), t(3, '2026-12-28', 60, { step_status: 'ready' }), t(4, '2026-12-24', 60), t(5, '2026-12-29', 480),
  ], today, capacity).map((x) => x.id);
  assert.deepEqual(ids, [4, 5, 3, 2, 1]);
});
