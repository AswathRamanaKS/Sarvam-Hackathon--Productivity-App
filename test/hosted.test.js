import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.js';
import { loadConfig } from '../src/config.js';

const HOST = 'half-done.up.railway.app';
const listen = (s) => new Promise((r) => s.listen(0, '127.0.0.1', () => r(s.address().port)));

async function start(t, env = {}) {
  let calls = 0;
  const sarvam = http.createServer((req, res) => {
    req.resume(); calls++;
    res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(req.url === '/text-to-speech'
      ? { audios: [Buffer.from('RIFF').toString('base64')] }
      : { choices: [{ finish_reason: 'stop', message: { content: '{"items":[{"kind":"task","title":"Call shop","details":"","quote":"","due_date":null,"effort_minutes":30}]}' } }] }));
  });
  const config = loadConfig({ RAILWAY_ENVIRONMENT_ID: 'x', DB_PATH: ':memory:', SARVAM_API_KEY: 'k', SARVAM_BASE_URL: `http://127.0.0.1:${await listen(sarvam)}`, ...env });
  let looked = 0;
  const app = createApp(config, { activity: { windowEvents: async () => { looked++; return []; } } });
  const port = await listen(app.server);
  let open = true;
  const close = async () => { if (open) { open = false; await app.close(); } };
  t.after(async () => { await close(); sarvam.closeAllConnections(); sarvam.close(); });
  const call = (method, url, body, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request({ port, host: '127.0.0.1', method, path: url, headers: { host: HOST, 'content-type': 'application/json', ...headers } }, (res) => {
      let s = ''; res.on('data', (c) => { s += c; }); res.on('end', () => resolve({ status: res.statusCode, body: res.headers['content-type']?.includes('json') ? JSON.parse(s) : s }));
    });
    req.on('error', reject);
    req.end(body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body));
  });
  return { config, app, call, close, calls: () => calls, looked: () => looked };
}

test('hosted mode follows Railway variables, and HOSTED overrides them', () => {
  assert.equal(loadConfig({}).hosted, false);
  assert.equal(loadConfig({ RAILWAY_PUBLIC_DOMAIN: HOST }).hosted, true);
  assert.equal(loadConfig({ HOSTED: '1' }).hosted, true);
  assert.equal(loadConfig({ HOSTED: '0', RAILWAY_ENVIRONMENT_ID: 'x' }).hosted, false);
  assert.equal(loadConfig({ RAILWAY_ENVIRONMENT_ID: 'x', RAILWAY_VOLUME_MOUNT_PATH: '/data' }).dbPath, path.join('/data', 'half-done.db'));
  assert.equal(loadConfig({ SARVAM_DAILY_LIMIT: '0' }).sarvamDaily, 0);
  assert.equal(loadConfig({ SARVAM_DAILY_LIMIT: 'lots' }).sarvamDaily, 150);
});

test('its own page works on the public address, other sites do not', async (t) => {
  const { call } = await start(t);
  assert.equal((await call('GET', '/')).status, 200);
  assert.equal((await call('GET', '/healthz', undefined, { host: 'healthcheck.railway.app' })).status, 200);
  assert.equal((await call('POST', '/api/capture', { text: 'x' }, { origin: `https://${HOST}` })).status, 200);
  for (const h of [{ origin: 'https://evil.example' }, { origin: 'null' }, { 'sec-fetch-site': 'cross-site' }]) {
    assert.equal((await call('POST', '/api/capture', { text: 'x' }, h)).status, 403);
  }
});

test('local mode still refuses a public address', async (t) => {
  const { call } = await start(t, { HOSTED: '0' });
  const r = await call('GET', '/api/state');
  assert.equal(r.status, 403);
  assert.equal(r.body.error, 'Local use only.');
});

test('the daily limit stops paid calls, says why, and survives a restart', async (t) => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'half-done-'));
  const env = { DB_PATH: '', RAILWAY_VOLUME_MOUNT_PATH: path.join(dir, 'new', 'volume'), SARVAM_DAILY_LIMIT: '2' };
  const a = await start(t, env);
  for (let i = 0; i < 2; i++) assert.equal((await a.call('POST', '/api/capture', { text: 'x' })).status, 200);
  await a.close();
  const b = await start(t, env);
  assert.equal((await b.call('GET', '/api/state')).body.items.length, 2, 'tasks are still there');
  const r = await b.call('POST', '/api/capture', { text: 'x' });
  assert.equal(r.status, 429);
  assert.match(r.body.error, /used up its Sarvam calls for today/);
  assert.equal(b.calls(), 0, 'nothing reached Sarvam');
  await b.close();
  rmSync(dir, { recursive: true });
});

test('no ActivityWatch lookups, and a nudge goes only to the visitor who asked', async (t) => {
  const { call, app, looked } = await start(t);
  await call('POST', '/api/capture', { text: 'x' });
  const id = (await call('GET', '/api/state')).body.items[0].id;
  await call('POST', `/api/items/${id}/schedule`, {});
  assert.equal((await call('POST', '/api/settings', { tracking: true })).status, 409);
  await app.watcher.tick();
  assert.equal(looked(), 0);
  const { nudge } = (await call('POST', '/api/nudge/test', {})).body;
  assert.match(nudge.text, /Call shop/);
  assert.equal((await call('GET', `/api/nudge/audio?id=${nudge.id}`)).status, 200);
});

test('oversized input is refused and internal errors stay internal', async (t) => {
  const { call, app, calls } = await start(t);
  assert.equal((await call('POST', '/api/capture', { text: 'x'.repeat(4001) })).status, 400);
  assert.equal((await call('POST', '/api/transcribe', 'x'.repeat(3_000_001), { 'content-type': 'audio/webm' })).status, 413);
  assert.equal(calls(), 0);
  app.brain.extract = async () => { throw new TypeError('secret /data/path'); };
  const r = await call('POST', '/api/capture', { text: 'x' });
  assert.equal(r.status, 502);
  assert.doesNotMatch(r.body.error, /secret/);
});
