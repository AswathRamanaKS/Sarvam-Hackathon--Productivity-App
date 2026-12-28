// Runs the real server and the real Sarvam client against a stand-in for api.sarvam.ai and ActivityWatch.
// It proves our side of the contract in the docs. It does not prove Sarvam's answers are good.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createApp } from '../src/server.js';
import { loadConfig } from '../src/config.js';
import { addDays, todayISO } from '../src/dates.js';

const listen = (server) => new Promise((r) => server.listen(0, '127.0.0.1', () => r(`http://127.0.0.1:${server.address().port}`)));
const reply = (message, finish_reason = 'stop') => ({ choices: [{ index: 0, finish_reason, message: { role: 'assistant', ...message } }] });

async function setup(t, { fail } = {}) {
  const calls = [];
  const sarvam = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const raw = Buffer.concat(chunks).toString('latin1');
    const json = req.headers['content-type']?.includes('json') ? JSON.parse(Buffer.concat(chunks).toString()) : null;
    calls.push({ path: req.url, key: req.headers['api-subscription-key'], raw, json });
    const send = (s, b) => res.writeHead(s, { 'content-type': 'application/json' }).end(JSON.stringify(b));
    if (fail) return send(fail, { error: { message: 'secret detail', code: 'x' } });
    if (req.url === '/speech-to-text') return send(200, { transcript: 'நாளைக்கு agencies contact பண்ணணும்', language_code: 'ta-IN' });
    if (req.url === '/text-to-speech') return send(200, { audios: [Buffer.from('RIFFfake').toString('base64')] });
    if (json.response_format?.json_schema.schema.properties.useful) return send(200, reply({ content: '{"useful":false}' }));
    if (!json.tools) {
      return send(200, reply({ content: JSON.stringify({ items: [
        { kind: 'task', title: 'Contact ad agencies', details: '', quote: 'agencies contact', due_date: addDays(todayISO(), 1), effort_minutes: 90 },
        { kind: 'task', title: 'Finish thief level', details: '', quote: '', due_date: null, effort_minutes: 200 },
        { kind: 'idea', title: 'Podcast', details: '', quote: '', due_date: null, effort_minutes: 30 }] }) }));
    }
    const searched = json.messages.some((m) => m.role === 'tool');
    const [name, args] = searched
      ? ['save_first_step', { kind: 'draft', headline: 'Your message is ready.', summary: '', findings: [{ text: 'Acme rents hoardings.', url: 'https://acme.example' }], draft: { channel: 'whatsapp', to_name: 'Acme', to_address: '', subject: '', body: 'Hi, what are your rates?' }, steps: [] }]
      : ['web_search', { query: 'agencies' }];
    send(200, reply({ content: null, tool_calls: [{ id: 'c', type: 'function', function: { name, arguments: JSON.stringify(args) } }] }, 'tool_calls'));
  });
  const aw = http.createServer((req, res) => {
    const body = req.url.includes('/events')
      ? [{ id: 1, timestamp: new Date(Date.now() - 6 * 60000).toISOString(), duration: 360, data: { app: 'chrome.exe', title: 'Funny cats - YouTube - Google Chrome' } }]
      : { 'aw-watcher-afk_pc': { type: 'afkstatus' }, 'aw-watcher-window_pc': { type: 'currentwindow' } };
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  });
  const config = loadConfig({ DB_PATH: ':memory:', SARVAM_API_KEY: 'test-key', SARVAM_BASE_URL: await listen(sarvam), ACTIVITYWATCH_URL: await listen(aw) });
  const app = createApp(config, { search: { name: 'fake', describe: 'fake', search: async () => [{ title: 'Acme', url: 'https://acme.example', text: 'Acme rents hoardings.' }] } });
  const base = await listen(app.server);
  t.after(async () => { await app.close(); for (const s of [sarvam, aw]) { s.closeAllConnections(); s.close(); } });
  const post = async (path, body, headers = { 'content-type': 'application/json' }) => {
    const r = await fetch(base + path, { method: 'POST', headers, body: body instanceof Buffer ? body : JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  };
  const get = async (path) => { const r = await fetch(base + path); return { status: r.status, type: r.headers.get('content-type'), body: r.headers.get('content-type').includes('json') ? await r.json() : Buffer.from(await r.arrayBuffer()) }; };
  const until = async (fn) => { for (let i = 0; i < 100; i++) { const s = (await get('/api/state')).body; if (fn(s)) return s; await new Promise((r) => setTimeout(r, 20)); } throw new Error('timed out'); };
  return { app, calls, post, get, until, base };
}

test('voice to a prepared first step', async (t) => {
  const { calls, post, get, until } = await setup(t);

  const heard = await post('/api/transcribe?language=ta-IN', Buffer.alloc(2000), { 'content-type': 'audio/webm' });
  assert.match(heard.body.text, /agencies/);
  assert.equal(calls[0].key, 'test-key');
  for (const [k, v] of [['model', 'saaras:v4'], ['mode', 'codemix'], ['language_code', 'ta-IN']]) assert.match(calls[0].raw, new RegExp(`name="${k}"\\r\\n\\r\\n${v}`));

  const cap = await post('/api/capture', { text: heard.body.text });
  assert.equal(cap.body.added.length, 3);
  const chat = calls.find((c) => c.path === '/v2/chat/completions').json;
  assert.equal(chat.model, 'sarvam-105b');
  assert.equal(chat.response_format, undefined, 'sorting reasons freely; a strict schema made Sarvam return empty lists');

  let s = (await get('/api/state')).body;
  const [agencies, level] = ['Contact ad agencies', 'Finish thief level'].map((n) => s.items.find((i) => i.title === n));
  assert.equal(agencies.due, addDays(todayISO(), 1));
  assert.equal(agencies.status, 'proposed');
  assert.ok(level.due > agencies.due, 'the second proposal leaves room for the first');
  assert.equal(s.now.length, 0, 'nothing is scheduled until it is accepted');

  await post(`/api/items/${agencies.id}/schedule`, {});
  s = await until((x) => x.items.find((i) => i.id === agencies.id).step_status === 'ready');
  const step = s.items.find((i) => i.id === agencies.id).step;
  assert.equal(step.draft.body, 'Hi, what are your rates?');
  assert.equal(step.findings[0].source, 'Acme');
  assert.equal(s.now[0], agencies.id);

  const ok = await post(`/api/items/${agencies.id}/step`, { action: 'approve', step: { draft: { body: 'Edited' }, findings: [{ text: 'fake', url: 'x' }] } });
  const saved = ok.body.items.find((i) => i.id === agencies.id);
  assert.equal(saved.step_status, 'approved');
  assert.equal(saved.step.draft.body, 'Edited');
  assert.equal(saved.step.findings[0].text, 'Acme rents hoardings.', 'sources can\'t be edited');
});

test('full days push back, and moving another task settles it', async (t) => {
  const { post, get } = await setup(t);
  await post('/api/capture', { text: 'x' });
  const items = (await get('/api/state')).body.items.filter((i) => i.kind === 'task');
  const [a, b] = items;
  await post(`/api/items/${a.id}/schedule`, {});
  const day = addDays(todayISO(), 1);
  const no = await post(`/api/items/${b.id}/schedule`, { due: day });
  assert.equal(no.status, 409);
  assert.equal(no.body.conflict.movable[0].id, a.id);
  const yes = await post(`/api/items/${b.id}/schedule`, { due: day, moves: [{ id: a.id, to: no.body.conflict.movable[0].to }] });
  assert.equal(yes.status, 200);
  assert.equal(yes.body.items.find((i) => i.id === a.id).postponed, 1);
  assert.equal((await post(`/api/items/${b.id}/schedule`, { due: addDays(todayISO(), -1) })).status, 400);
});

test('drifting triggers one spoken nudge from ActivityWatch data', async (t) => {
  const { app, calls, post, get, base } = await setup(t);
  await post('/api/capture', { text: 'x' });
  const task = (await get('/api/state')).body.items[0];
  await post(`/api/items/${task.id}/schedule`, { force: true });
  const events = await fetch(`${base}/api/events`);
  const reader = events.body.getReader();
  await post('/api/settings', { tracking: true });
  await app.watcher.tick();
  let text = ''; let m;
  while (!(m = text.match(/event: nudge\ndata: (.*)\n/))) text += new TextDecoder().decode((await reader.read()).value);
  await reader.cancel();
  const audio = await get(`/api/nudge/audio?id=${JSON.parse(m[1]).id}`);
  assert.equal(audio.type, 'audio/wav');
  assert.equal(audio.body.toString(), 'RIFFfake');
  assert.equal(calls.at(-1).json.model, 'bulbul:v4-flash');
  assert.equal(calls.filter((c) => c.json?.response_format?.json_schema.schema.properties.useful).length, 1, 'a video is judged once');
});

test('Sarvam errors become plain messages and lose nothing', async (t) => {
  const { post, get } = await setup(t, { fail: 403 });
  const r = await post('/api/capture', { text: 'x' });
  assert.equal(r.status, 502);
  assert.match(r.body.error, /SARVAM_API_KEY/);
  assert.equal((await get('/api/state')).body.items.length, 0);
});

test('other websites cannot call the app', async (t) => {
  const { post } = await setup(t);
  assert.equal((await post('/api/capture', { text: 'x' }, { 'content-type': 'application/json', origin: 'https://evil.example' })).status, 403);
});

test('names and details are edited in place, and effort corrections are learned', async (t) => {
  const { post, get } = await setup(t);
  await post('/api/capture', { text: 'x' });
  let s = (await get('/api/state')).body;
  const [a, b] = s.items.filter((i) => i.kind === 'task');
  assert.equal(a.est_min, a.effort_min, 'the model\'s first guess is kept');

  const edited = await post(`/api/items/${a.id}/edit`, { title: '  Call three hoarding agencies ', details: 'Ask about Anna Nagar' });
  const e = edited.body.items.find((i) => i.id === a.id);
  assert.equal(e.title, 'Call three hoarding agencies');
  assert.equal(e.details, 'Ask about Anna Nagar');
  assert.equal((await post(`/api/items/${a.id}/edit`, { title: '  ' })).status, 400);
  assert.deepEqual(edited.body.habits.notes, [], 'a name change is not a habit');

  // Two corrections that double the estimate make a habit.
  await post(`/api/items/${a.id}/edit`, { effort_min: a.effort_min * 2 });
  s = (await post(`/api/items/${b.id}/edit`, { effort_min: b.effort_min * 2 })).body;
  assert.equal(s.habits.effortFactor, 2);

  await post('/api/capture', { text: 'x' });
  s = (await get('/api/state')).body;
  const fresh = s.items.filter((i) => i.title === 'Contact ad agencies').at(-1);
  assert.equal(fresh.effort_min, fresh.est_min * 2);
  assert.match(fresh.reason, /usual ×2/);

  s = (await post('/api/settings', { learning: false })).body;
  assert.equal(s.habits.effortFactor, 1, 'learning can be turned off');
  await post('/api/settings', { learning: true });
  s = (await post('/api/habits/forget', {})).body;
  assert.equal(s.habits.samples, 0);
});

test('accepting, postponing and finishing are remembered', async (t) => {
  const { post, get } = await setup(t);
  await post('/api/capture', { text: 'x' });
  const [a] = (await get('/api/state')).body.items.filter((i) => i.kind === 'task');
  const later = addDays(a.due, 3);
  await post(`/api/items/${a.id}/schedule`, { due: later, force: true });
  await post(`/api/items/${a.id}/schedule`, { due: addDays(later, 2), force: true });
  await post(`/api/items/${a.id}/done`, {});
  let s = (await get('/api/state')).body;
  assert.equal(s.habits.samples, 3);
  s = (await post(`/api/items/${a.id}/reopen`, {})).body;
  assert.equal(s.habits.samples, 2, 'putting a task back takes back its "done"');
});
