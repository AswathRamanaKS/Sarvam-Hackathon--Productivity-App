import test from 'node:test';
import assert from 'node:assert/strict';
import { NEUTRAL, capacityFor, learn } from '../src/habits.js';
import { checkDate, proposeDate } from '../src/planner.js';

const today = '2026-12-26'; // a Saturday
const ev = (type, data) => ({ type, data });

test('no history means the plain rules', () => {
  assert.equal(learn([]), NEUTRAL);
  const h = learn([ev('accept', { proposed: today, chosen: today })]);
  assert.equal(h.shiftDays, 0);
  assert.equal(h.effortFactor, 1);
  assert.deepEqual(h.notes, []);
});

test('effort corrections scale new estimates, but one edit is not a habit', () => {
  assert.equal(learn([ev('effort', { model: 60, to: 120 })]).effortFactor, 1);
  const h = learn([ev('effort', { model: 60, to: 120 }), ev('effort', { model: 30, to: 60 })]);
  assert.equal(h.effortFactor, 2);
  assert.match(h.notes[0], /longer/);
  // Small wobbles are ignored.
  assert.equal(learn([ev('effort', { model: 60, to: 65 }), ev('effort', { model: 60, to: 60 })]).effortFactor, 1);
});

test('dates pushed later become breathing room', () => {
  const h = learn([
    ev('accept', { proposed: '2026-12-26', chosen: '2026-12-28' }),
    ev('accept', { proposed: '2026-12-27', chosen: '2026-12-29' }),
    ev('postpone', { from: '2026-12-29', to: '2026-12-31' }),
  ]);
  assert.equal(h.shiftDays, 2);
  // Pulling dates earlier never makes proposals earlier than the first fit.
  assert.equal(learn([0, 1, 2].map(() => ev('accept', { proposed: '2026-12-30', chosen: '2026-12-27' }))).shiftDays, 0);
});

test('a weekday the person keeps moving work off is kept clear', () => {
  const h = learn([
    ev('accept', { proposed: '2026-12-27', chosen: '2026-12-28' }), // Sun -> Mon
    ev('postpone', { from: '2027-01-03', to: '2027-01-04' }), // Sun -> Mon
  ]);
  assert.deepEqual(h.avoid, [0]);
  assert.equal(capacityFor(120, h)('2026-12-27'), 30);
  assert.equal(capacityFor(120, h)('2026-12-28'), 120);
  assert.match(h.notes.join(' '), /Sundays/);
});

test('when things get done is noticed', () => {
  const h = learn([20, 19, 21, 9].map((hour) => ev('done', { date: today, hour })));
  assert.equal(h.peak.name, 'evenings');
  assert.equal(learn([9, 14, 20].map((hour) => ev('done', { date: today, hour }))).peak, null, 'no clear pattern, no claim');
});

test('proposals use the habits and say why', () => {
  const avoidSunday = learn([
    ev('accept', { proposed: '2026-12-27', chosen: '2026-12-28' }),
    ev('postpone', { from: '2027-01-03', to: '2027-01-04' }),
  ]);
  // Today is full, so the plain rule picks Sunday.
  const existing = [{ id: 1, title: 'Big', due: today, effort_min: 120 }];
  assert.equal(proposeDate({ task: { effort_min: 60 }, existing, today, capacity: 120 }).due, '2026-12-27');
  const p = proposeDate({ task: { effort_min: 60 }, existing, today, capacity: 120, habits: avoidSunday });
  assert.equal(p.due, '2026-12-28');
  assert.match(p.reason, /keep Sundays clear/);
  assert.equal(p.learned, true);

  const roomy = { ...NEUTRAL, shiftDays: 2 };
  const q = proposeDate({ task: { effort_min: 30 }, existing: [], today, capacity: 120, habits: roomy });
  assert.equal(q.due, '2026-12-28');
  assert.match(q.reason, /2 more days/);

  // A date the person said out loud wins over any habit.
  const said = proposeDate({ task: { effort_min: 30, stated_due: '2026-12-27' }, existing: [], today, capacity: 120, habits: { ...avoidSunday, shiftDays: 3 } });
  assert.equal(said.due, '2026-12-27');
});

test('per-day capacity is used when checking for full days', () => {
  const h = { ...NEUTRAL, avoid: [0], dayWeight: [0.25, 1, 1, 1, 1, 1, 1] };
  // Sat 120 + Sun 30 = 150 minutes by Sunday.
  const c = checkDate({ task: { effort_min: 160 }, date: '2026-12-27', existing: [], today, capacity: capacityFor(120, h) });
  assert.equal(c.have, 150);
});
