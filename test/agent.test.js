import test from 'node:test';
import assert from 'node:assert/strict';
import { checkStep, prepareFirstStep, unsupportedFacts } from '../src/agent.js';

const source = { id: 'S1', title: 'Acme Outdoor', url: 'https://acme.example/contact', text: 'Hoardings in Chennai from ₹45,000 a month. Call 98400 12345 or sales@acme.example.' };
const base = { kind: 'draft', headline: 'Ready', summary: '', findings: [], draft: null, steps: [] };
const task = { id: 1, title: 'Contact ad agencies about hoarding rates', details: '', quote: '', due: '2026-12-30', effort_min: 60 };

test('spots prices, phones and emails that no source gave', () => {
  assert.deepEqual(unsupportedFacts('From ₹45,000. Call +91 9840012345 or sales@acme.example', source.text), []);
  assert.equal(unsupportedFacts('₹30,000 a month', source.text).length, 1);
  assert.equal(unsupportedFacts('Call 90000 11111', source.text).length, 1);
  assert.equal(unsupportedFacts('info@other.example', source.text).length, 1);
  assert.deepEqual(unsupportedFacts('Spend 20 minutes on 3 agencies by 30 December 2026', ''), []);
});

test('findings need a source that was really returned', () => {
  const { step, problems } = checkStep({ ...base, kind: 'research', findings: [{ text: 'From ₹45,000 a month', source: 'S1' }, { text: 'Best in town', source: 'S9' }] }, { results: [source], taskText: task.title });
  assert.deepEqual(step.findings.map((f) => f.source), ['Acme Outdoor']);
  assert.equal(problems.length, 1);
});

test('an invented recipient is removed but the message stays', () => {
  const { step } = checkStep({ ...base, draft: { channel: 'whatsapp', to_name: 'Acme', to_address: '9000011111', subject: '', body: 'Hi, what are your rates?' } }, { results: [source], taskText: task.title });
  assert.equal(step.draft.to_address, '');
  assert.equal(step.draft.body, 'Hi, what are your rates?');
});

const call = (name, args) => ({ content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name, arguments: JSON.stringify(args) } }] });

test('searches, is sent back for an invented price, then saves', async () => {
  const good = { ...base, findings: [{ text: 'Acme starts at ₹45,000 a month', source: 'S1' }], draft: { channel: 'whatsapp', to_name: 'Acme', to_address: '98400 12345', subject: '', body: 'Hi, could you share hoarding rates?' } };
  const bad = { ...good, findings: [{ text: 'Acme starts at ₹10,000 a month', source: 'S1' }] };
  const script = [call('web_search', { query: 'hoarding agencies Chennai' }), call('save_first_step', bad), call('save_first_step', good)];
  const calls = [];
  const chat = async (o) => { calls.push(structuredClone(o)); return script.shift(); };
  const step = await prepareFirstStep({ task, today: '2026-12-26', chat, search: { name: 'fake', describe: 'x', search: async () => [source] } });
  assert.equal(step.kind, 'draft');
  assert.equal(step.findings.length, 1);
  assert.deepEqual(step.searches, ['hoarding agencies Chennai']);
  const last = calls[2].messages.at(-1);
  assert.equal(last.role, 'tool');
  assert.match(last.content, /10,000/);
});

test('gives up honestly when nothing usable comes back', async () => {
  await assert.rejects(prepareFirstStep({ task, today: '2026-12-26', chat: async () => ({ content: 'hello' }), search: { name: 'f', describe: 'x', search: async () => [] } }), /could not prepare/);
});

test('no tool can send anything', async () => {
  let names;
  await prepareFirstStep({ task, today: '2026-12-26', search: { name: 'f', describe: 'x', search: async () => [] }, chat: async (o) => { names = o.tools.map((x) => x.function.name); return call('save_first_step', { ...base, kind: 'steps', steps: [{ text: 'Open the doc', minutes: 5 }] }); } });
  assert.deepEqual(names, ['web_search', 'save_first_step']);
});

test('keeps every excerpt of a page, refuses a repeated search, and recovers from a cut off reply', async () => {
  const pages = [{ ...source, text: 'Rates from ₹45,000.' }, { ...source, text: 'Digital from ₹60,000.' }];
  const cut = Object.assign(new Error('cut'), { code: 'length' });
  const script = [call('web_search', { query: 'a' }), call('web_search', { query: 'A' }), call('web_search', { query: 'b' }), cut,
    call('save_first_step', { ...base, kind: 'research', findings: [{ text: 'From ₹45,000, digital ₹60,000', source: 'S1' }] })];
  let searches = 0; let repeat = '';
  const chat = async (o) => { if (/already ran/.test(o.messages.at(-1).content)) repeat = 'refused'; const n = script.shift(); if (n instanceof Error) throw n; return n; };
  const step = await prepareFirstStep({ task, today: '2026-12-26', chat, search: { name: 'f', describe: 'x', search: async () => [pages[searches++]] } });
  assert.equal(searches, 2);
  assert.equal(repeat, 'refused');
  assert.equal(step.findings.length, 1);
});

test('never echoes broken arguments, and an error does not lose checked work', async () => {
  const broken = { content: null, tool_calls: [{ id: 'c', type: 'function', function: { name: 'save_first_step', arguments: '{"kind": "dra' } }] };
  const partly = call('save_first_step', { ...base, summary: 'From ₹9,999', steps: [{ text: 'Open the doc', minutes: 5 }] });
  const script = [broken, partly, new Error('Sarvam is down')];
  const chat = async (o) => {
    for (const m of o.messages) for (const c of m.tool_calls || []) JSON.parse(c.function.arguments);
    const n = script.shift(); if (n instanceof Error) throw n; return n;
  };
  const step = await prepareFirstStep({ task, today: '2026-12-26', chat, search: { name: 'f', describe: 'x', search: async () => [] } });
  assert.equal(step.steps[0].text, 'Open the doc');
  assert.equal(step.summary, '');
});
