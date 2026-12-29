import test from 'node:test';
import assert from 'node:assert/strict';
import { createSearch } from '../src/search.js';
import { loadConfig } from '../src/config.js';
import { prepareFirstStep } from '../src/agent.js';

test('keys pasted with quotes, spaces or line breaks still work', () => {
  const c = loadConfig({ TAVILY_API_KEY: ' "tvly-abc" \n', SARVAM_API_KEY: "'sk_abc'" });
  assert.equal(c.tavilyKey, 'tvly-abc');
  assert.equal(c.sarvamKey, 'sk_abc');
});

test('a failed search says why in the log and to the caller, never with the key', async (t) => {
  const log = t.mock.method(console, 'error', () => {});
  const key = 'tvly-secret';
  const fails = (f) => createSearch({ tavilyKey: key }, f).search('x').then(() => assert.fail('should fail'), (e) => e.message);
  assert.match(await fails(async () => new Response('{}', { status: 401 })), /key was rejected \(401\)/);
  assert.match(await fails(async () => { throw new TypeError(`"Bearer ${key}" is an invalid header value`); }), /TypeError/);
  const lines = log.mock.calls.map((c) => c.arguments.join(' '));
  assert.deepEqual(lines, ['Tavily call failed: 401', 'Tavily call failed: TypeError']);
});

test('a first step made without results carries the search failure', async () => {
  const call = (name, args) => ({ content: null, tool_calls: [{ id: 'c', type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
  const script = [call('web_search', { query: 'printers' }), call('save_first_step', { kind: 'steps', headline: 'Ready', summary: '', findings: [], draft: null, steps: [{ text: 'Measure the wall', minutes: 5 }] })];
  const step = await prepareFirstStep({
    task: { id: 1, title: 'Print banners', details: '', quote: '', due: '2026-12-30', effort_min: 30 }, today: '2026-12-29',
    chat: async () => script.shift(), search: { name: 'f', describe: 'x', search: async () => { throw new Error('Web search failed: x (401).'); } },
  });
  assert.equal(step.search_error, 'Web search failed: x (401).');
});
