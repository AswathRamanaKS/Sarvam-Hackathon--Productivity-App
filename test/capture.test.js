import test from 'node:test';
import assert from 'node:assert/strict';
import { buildMessages, extractItems, parseItems } from '../src/capture.js';
import { mockExtract, MOCK_RAMBLE } from '../src/brain.js';

const today = '2026-12-26';
const item = (o) => ({ kind: 'task', title: 'Do it', details: '', quote: '', due_date: null, effort_minutes: 30, ...o });

test('keeps tasks and ideas apart and carries the stated date', () => {
  const [a, b] = parseItems({ items: [item({ title: 'Contact agencies', due_date: '2026-12-30' }), item({ kind: 'idea', title: 'Podcast', due_date: '2026-12-30' })] }, today);
  assert.equal(a.stated_due, '2026-12-30');
  assert.equal(b.kind, 'idea');
  assert.equal(b.stated_due, null);
});

test('drops past dates, clamps effort, removes repeats', () => {
  const out = parseItems({ items: [item({ due_date: '2026-12-01', effort_minutes: 99999 }), item({ title: 'do it' })] }, today);
  assert.equal(out.length, 1);
  assert.equal(out[0].stated_due, null);
  assert.equal(out[0].effort_min, 2400);
});

test('takes the date out of the name, but only when it has its own field', () => {
  const name = (o) => parseItems({ items: [item(o)] }, today)[0].title;
  assert.equal(name({ title: 'Finish level by Thursday', due_date: '2026-12-31' }), 'Finish level');
  assert.equal(name({ title: 'Plan for Friday' }), 'Plan for Friday');
});

test('accepts JSON in a code fence and an empty list', () => {
  assert.deepEqual(parseItems('```json\n{"items":[]}\n```', today), []);
});

test('rejects unusable replies with a reason', () => {
  assert.throws(() => parseItems('sure!', today), /not valid JSON/);
  assert.throws(() => parseItems({ tasks: [] }, today), /items/);
  assert.throws(() => parseItems({ items: [item({ kind: 'todo' })] }, today), /kind/);
  assert.throws(() => parseItems({ items: [item({ title: ' ' })] }, today), /title/);
  assert.throws(() => parseItems({ items: [item({ due_date: '2026-02-31' })] }, today), /due_date/);
});

test('asks once more after a bad reply, then gives up', async () => {
  const replies = ['nope', JSON.stringify({ items: [item()] })];
  const seen = [];
  const chat = async ({ messages }) => { seen.push(messages.length); return { content: replies.shift() }; };
  const out = await extractItems({ text: 'x', today, openTitles: [], chat });
  assert.equal(out.length, 1);
  assert.deepEqual(seen, [2, 4]);
  await assert.rejects(extractItems({ text: 'x', today, openTitles: [], chat: async () => ({ content: 'nope' }) }), /could not be read/);
});

test('the prompt gives the model the calendar and the current list', () => {
  const sys = buildMessages('x', today, ['Finish level'])[0].content;
  assert.match(sys, /2026-12-26 Saturday/);
  assert.match(sys, /2027-01-01 Friday/);
  assert.match(sys, /- Finish level/);
});

test('mock mode splits the sample ramble', () => {
  const out = mockExtract(MOCK_RAMBLE, today);
  assert.deepEqual(out.map((i) => [i.kind, i.stated_due]), [['task', '2026-12-27'], ['task', '2026-12-31'], ['idea', null]]);
  assert.equal(out[0].title, 'Contact ad agencies about hoarding rates');
});
