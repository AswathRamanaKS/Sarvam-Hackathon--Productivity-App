import http from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { loadConfig } from './config.js';
import { openDb } from './db.js';
import { createBrain } from './brain.js';
import { createSearch } from './search.js';
import { SarvamError } from './sarvam.js';
import { createActivity, createWatcher, nudgeText } from './activity.js';
import { checkDate, proposeDate, rankNow } from './planner.js';
import { isISODate, todayISO } from './dates.js';
import { NEUTRAL, capacityFor, learn } from './habits.js';

const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml' };

class HttpError extends Error {
  constructor(status, message, extra) { super(message); this.status = status; this.extra = extra; }
}

// Limits for a public link with no login. Local use keeps the roomier ones.
const LOCAL = { audio: 10_000_000, text: 12_000, items: Infinity, clients: Infinity };
const HOSTED = { audio: 3_000_000, text: 4_000, items: 200, clients: 200 };

export function createApp(config, overrides = {}) {
  const hosted = !!config.hosted;
  const max = hosted ? HOSTED : LOCAL;
  const db = openDb(config.dbPath);

  // Every paid request goes through here in hosted mode, retries included, so the day's cost has a ceiling.
  const capped = (service, name, perDay) => (!hosted ? fetch : async (...args) => {
    if (!db.spend(todayISO(), service, perDay)) {
      throw Object.assign(new Error(`This demo has used up its ${name} for today. It opens again at midnight, India time.`), { code: 'daily_limit' });
    }
    return fetch(...args);
  });
  const search = overrides.search || createSearch(config, config.tavilyKey ? capped('tavily', 'web searches', config.tavilyDaily) : fetch);
  const brain = overrides.brain || createBrain(config, search, capped('sarvam', 'Sarvam calls', config.sarvamDaily));

  // Visitors get messages written for people, never internal errors.
  const explain = (e) => {
    const ours = e.constructor === Error || e instanceof HttpError || e instanceof SarvamError;
    return !hosted || (ours && !/^E[A-Z_]+$/.test(e.code || '')) ? e.message : 'Something went wrong. Try again in a minute.';
  };
  const clients = new Set();
  const progress = new Map();
  const runs = new Map();
  const nudges = new Map(); // the last few, so visitors to a shared link don't replace each other's
  const spoken = new Map(); // text -> audio
  let closed = false;

  const broadcast = (event, data) => { for (const res of clients) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`); };
  const ranked = () => rankNow(db.openTasks(), todayISO(), db.settings().capacity_min);
  const habits = () => (db.settings().learning ? learn(db.events()) : NEUTRAL);
  const capacity = (h = habits()) => capacityFor(db.settings().capacity_min, h);
  const nudgeTask = () => { const id = db.settings().focus_id; const f = id && db.get(id); return f?.status === 'open' ? f : ranked()[0]; };

  const sendNudge = (task, text) => {
    const nudge = { id: randomUUID(), item_id: task.id, text, mock: brain.mock };
    nudges.set(nudge.id, text);
    if (nudges.size > 50) nudges.delete(nudges.keys().next().value);
    if (!hosted) broadcast('nudge', nudge); // on a shared link only the visitor who asked should hear it
    return nudge;
  };
  const watcher = createWatcher({
    activity: overrides.activity || createActivity(config),
    getSettings: db.settings,
    getTask: nudgeTask,
    onNudge: sendNudge,
    onStatus: () => broadcast('state', state()),
    async judge(video, task) {
      const seen = db.verdict(video, task);
      if (seen !== undefined) return !!seen;
      const useful = await brain.judge(video, task);
      db.saveVerdict(video, task, useful);
      return useful;
    },
  });

  function state() {
    return {
      today: todayISO(),
      mock: brain.mock,
      search: search.name,
      hosted,
      settings: hosted ? { ...db.settings(), tracking: false } : db.settings(),
      habits: habits(),
      tracker: watcher.status(),
      items: db.list().map((i) => ({ ...i, progress: progress.get(i.id) || null })),
      now: ranked().map((t) => t.id),
    };
  }
  const changed = () => { const s = state(); broadcast('state', s); return s; };

  function runStep(id, feedback) {
    const token = Symbol();
    runs.set(id, token);
    const current = () => !closed && runs.get(id) === token && db.get(id)?.step_status === 'working';
    db.update(id, { step_status: 'working', step_error: null });
    const task = db.get(id);
    Promise.resolve()
      .then(() => brain.prepare({ task, today: todayISO(), feedback, about: db.settings().about, onProgress: (p) => { if (current()) { progress.set(id, p); changed(); } } }))
      .then((step) => { if (current()) db.update(id, { step_status: 'ready', step }); })
      .catch((e) => { if (current()) db.update(id, { step_status: 'failed', step_error: explain(e) }); })
      .finally(() => { if (closed) return; if (runs.get(id) === token) { runs.delete(id); progress.delete(id); } changed(); });
  }

  function mustGet(id, statuses) {
    const item = db.get(Number(id));
    if (!item) throw new HttpError(404, 'That item no longer exists.');
    if (statuses && !statuses.includes(item.status)) throw new HttpError(409, 'That can\'t be done to this item any more. Refresh the page.');
    return item;
  }

  function propose(id) {
    const task = db.get(id);
    const today = todayISO();
    // Count tasks proposed earlier in the same ramble too, so they don't all land on one day.
    const pending = db.list().filter((t) => t.status === 'proposed' && t.id !== id && t.due && t.id < id);
    const h = habits();
    const p = proposeDate({ task, existing: [...db.openTasks(id), ...pending], today, capacity: db.settings().capacity_min, habits: h });
    db.update(id, { due: p.due, reason: p.conflict ? `${p.reason} ${p.conflict.message}` : p.reason });
  }

  const routes = {
    'GET /api/state': () => state(),

    async 'POST /api/transcribe'(ctx) {
      const type = ctx.req.headers['content-type'] || '';
      if (!type.startsWith('audio/')) throw new HttpError(415, 'Send an audio clip.');
      const lang = ctx.url.searchParams.get('language') || 'unknown';
      if (!['unknown', 'ta-IN', 'en-IN', 'hi-IN'].includes(lang)) throw new HttpError(400, 'Unknown language.');
      const audio = await ctx.body(max.audio);
      if (audio.length < 500) return { text: '', mock: brain.mock };
      return { text: await brain.transcribe(audio, type, lang), mock: brain.mock };
    },

    async 'POST /api/capture'(ctx) {
      const { text } = await ctx.json();
      if (typeof text !== 'string' || !text.trim()) throw new HttpError(400, 'Say or type something first.');
      if (db.list().length >= max.items) throw new HttpError(409, 'The shared list is full. Remove a few tasks first.');
      if (text.length > max.text) throw new HttpError(400, 'That is too long for one go. Split it in two.');
      const known = db.list().filter((i) => i.status !== 'done').map((i) => i.title);
      const items = await brain.extract({ text, today: todayISO(), openTitles: known });
      const { effortFactor } = habits();
      const added = [];
      for (const it of items) {
        // Keep the model's guess, and use the person's usual correction of it.
        const effort_min = Math.min(2400, Math.max(5, Math.round(it.effort_min * effortFactor)));
        const row = db.add({ ...it, est_min: it.effort_min, effort_min, status: it.kind === 'idea' ? 'idea' : 'proposed' });
        if (it.kind === 'task') propose(row.id);
        added.push(row.id);
      }
      changed();
      return { added };
    },

    // Accept a proposed task, or change the date of an accepted one. Pushes back when the days are full.
    async 'POST /api/items/:id/schedule'(ctx) {
      const { due, force, moves = [] } = await ctx.json();
      const item = mustGet(ctx.id, ['proposed', 'open']);
      const today = todayISO();
      const date = due || item.due;
      if (!isISODate(date)) throw new HttpError(400, 'Pick a valid date.');
      if (date < today) throw new HttpError(400, 'That date has already passed.');
      if (!Array.isArray(moves) || moves.some((m) => !isISODate(m?.to) || m.to < today)) throw new HttpError(400, 'Pick a valid date for the task you are moving.');
      const moved = new Map(moves.map((m) => [mustGet(m.id, ['open']).id, m.to]));
      const existing = db.openTasks(item.id).map((t) => ({ ...t, due: moved.get(t.id) || t.due }));
      const conflict = force ? null : checkDate({ task: item, date, existing, today, capacity: capacity() });
      if (conflict) throw new HttpError(409, conflict.message, { conflict });
      for (const [id, to] of moved) {
        const t = db.get(id);
        db.update(id, { due: to, postponed: t.postponed + (to > t.due ? 1 : 0), reason: `Moved to make room for "${item.title}".` });
      }
      const accepting = item.status === 'proposed';
      if (accepting) db.log(item.id, 'accept', { proposed: item.due, chosen: date });
      else if (date > item.due) db.log(item.id, 'postpone', { from: item.due, to: date });
      const patch = { due: date, status: 'open' };
      if (date !== item.due) patch.reason = 'You picked this date.';
      if (!accepting && date > item.due) patch.postponed = item.postponed + 1;
      db.update(item.id, patch);
      if (accepting) runStep(item.id);
      return changed();
    },

    async 'POST /api/items/:id/edit'(ctx) {
      const item = mustGet(ctx.id, ['proposed', 'open', 'idea']);
      const b = await ctx.json();
      const patch = {};
      if (b.title !== undefined) {
        if (typeof b.title !== 'string' || !b.title.trim()) throw new HttpError(400, 'A task needs a name.');
        patch.title = b.title.trim().slice(0, 140);
      }
      if (b.details !== undefined) patch.details = String(b.details).trim().slice(0, 1000);
      if (b.effort_min !== undefined) {
        const n = Math.round(Number(b.effort_min));
        if (!(n >= 5 && n <= 2400)) throw new HttpError(400, 'Effort must be between 5 minutes and 40 hours.');
        patch.effort_min = n;
        if (n !== item.effort_min) db.log(item.id, 'effort', { model: item.est_min || item.effort_min, to: n });
      }
      db.update(item.id, patch);
      if (item.status === 'proposed' && patch.effort_min) propose(item.id);
      return changed();
    },

    'POST /api/items/:id/promote'(ctx) {
      const item = mustGet(ctx.id, ['idea']);
      db.update(item.id, { kind: 'task', status: 'proposed' });
      propose(item.id);
      return changed();
    },
    'POST /api/items/:id/done'(ctx) {
      const item = mustGet(ctx.id, ['open']);
      const now = new Date();
      db.update(item.id, { status: 'done', done_at: now.toISOString() });
      db.log(item.id, 'done', { date: todayISO(), hour: now.getHours(), due: item.due });
      if (db.settings().focus_id === item.id) db.set('focus_id', null);
      return changed();
    },
    'POST /api/items/:id/reopen'(ctx) {
      const item = mustGet(ctx.id, ['done']);
      db.update(item.id, { status: 'open', done_at: null });
      db.unlog(item.id, 'done');
      return changed();
    },
    'POST /api/items/:id/drop'(ctx) {
      const item = mustGet(ctx.id);
      db.update(item.id, { status: 'dropped' });
      if (db.settings().focus_id === item.id) db.set('focus_id', null);
      return changed();
    },
    'POST /api/items/:id/focus'(ctx) {
      db.set('focus_id', mustGet(ctx.id, ['open']).id);
      return changed();
    },

    async 'POST /api/items/:id/step'(ctx) {
      const item = mustGet(ctx.id, ['open']);
      const { action, step, feedback } = await ctx.json();
      if (action === 'retry') {
        if (item.step_status === 'working') throw new HttpError(409, 'Already working on it.');
        runStep(item.id);
      } else if (action === 'reject') {
        if (!item.step) throw new HttpError(409, 'There is nothing to reject yet.');
        const why = String(feedback || '').trim().slice(0, 1000);
        if (why) runStep(item.id, why); else db.update(item.id, { step_status: 'rejected' });
      } else if (action === 'restore') {
        if (item.step_status !== 'rejected') throw new HttpError(409, 'There is nothing to bring back.');
        db.update(item.id, { step_status: 'ready' });
      } else if (action === 'approve' || action === 'edit') {
        if (!item.step || !['ready', 'approved', 'rejected'].includes(item.step_status)) throw new HttpError(409, 'There is nothing to save yet.');
        db.update(item.id, { step: mergeStep(item.step, step), step_status: action === 'approve' ? 'approved' : item.step_status });
      } else throw new HttpError(400, 'Unknown action.');
      return changed();
    },

    async 'POST /api/settings'(ctx) {
      const b = await ctx.json();
      const int = (v, lo, hi, what) => { const n = Math.round(Number(v)); if (!(n >= lo && n <= hi)) throw new HttpError(400, `${what} must be between ${lo} and ${hi}.`); return n; };
      if (b.capacity_min !== undefined) db.set('capacity_min', int(b.capacity_min, 15, 960, 'Minutes a day'));
      if (b.drift_minutes !== undefined) db.set('drift_minutes', int(b.drift_minutes, 1, 60, 'Drift minutes'));
      if (b.tracking && hosted) throw new HttpError(409, 'Drift tracking only works when the app runs on your own laptop.');
      if (b.tracking !== undefined) { db.set('tracking', !!b.tracking); await watcher.tick(); }
      if (b.about !== undefined) db.set('about', String(b.about).trim().slice(0, 500));
      if (b.learning !== undefined) db.set('learning', !!b.learning);
      return changed();
    },
    'POST /api/habits/forget'() {
      db.forgetEvents();
      return changed();
    },

    'POST /api/nudge/test'() {
      const task = nudgeTask();
      if (!task) throw new HttpError(409, 'Add a task first, so there is something to nudge you about.');
      return { ok: true, nudge: hosted ? sendNudge(task, nudgeText(task)) : void sendNudge(task, nudgeText(task)) };
    },
    async 'GET /api/nudge/audio'(ctx) {
      const text = nudges.get(ctx.url.searchParams.get('id'));
      if (!text) throw new HttpError(404, 'That nudge has gone.');
      const audio = spoken.get(text) || await brain.speak(text);
      if (!audio) throw new HttpError(404, 'No audio in mock mode.');
      spoken.set(text, audio);
      if (spoken.size > 20) spoken.delete(spoken.keys().next().value);
      ctx.res.writeHead(200, { 'content-type': 'audio/wav', 'cache-control': 'no-store' }).end(audio);
    },
  };

  function match(method, pathname) {
    const direct = routes[`${method} ${pathname}`];
    if (direct) return { handler: direct };
    const m = pathname.match(/^\/api\/items\/(\d+)\/(\w+)$/);
    const handler = m && routes[`${method} /api/items/:id/${m[2]}`];
    return handler ? { handler, id: m[1] } : null;
  }

  const server = http.createServer(async (req, res) => {
    const send = (status, body) => res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }).end(JSON.stringify(body));
    try {
      const url = new URL(req.url, 'http://localhost');
      // Local only: other sites open in the browser must not be able to read or change tasks.
      // Hosted, any address of ours will do, but the page making the request must be our own.
      const local = /^(localhost|127\.0\.0\.1)(:\d+)?$/;
      const host = req.headers.host || '';
      const from = req.headers.origin?.replace(/^https?:\/\//, '');
      if (hosted) {
        if (url.pathname === '/healthz') { send(200, { ok: true }); return; }
        const foreign = (from && from !== host) || (url.pathname.startsWith('/api/') && req.headers['sec-fetch-site'] === 'cross-site');
        if (foreign) throw new HttpError(403, 'Open the app itself to use it.');
      } else {
        if (!local.test(host)) throw new HttpError(403, 'Local use only.');
        if (from !== undefined && from !== '' && !local.test(from)) throw new HttpError(403, 'Local use only.');
      }

      if (url.pathname === '/api/events' && req.method === 'GET') {
        if (clients.size >= max.clients) throw new HttpError(503, 'Too many visitors right now. Try again in a minute.');
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        res.write(`event: state\ndata: ${JSON.stringify(state())}\n\n`);
        clients.add(res);
        req.on('close', () => clients.delete(res));
        return;
      }
      if (url.pathname.startsWith('/api/')) {
        const hit = match(req.method, url.pathname);
        if (!hit) throw new HttpError(404, 'Not found.');
        const body = async (limit) => {
          const chunks = []; let size = 0;
          for await (const c of req) { size += c.length; if (size > limit) throw new HttpError(413, 'That is too large.'); chunks.push(c); }
          return Buffer.concat(chunks);
        };
        const json = async () => {
          try { const v = JSON.parse((await body(200_000)).toString() || '{}'); if (v && typeof v === 'object') return v; } catch (e) { if (e instanceof HttpError) throw e; }
          throw new HttpError(400, 'Invalid request.');
        };
        const out = await hit.handler({ req, res, url, id: hit.id, body, json });
        if (!res.headersSent) send(200, out);
        return;
      }
      const file = path.join(config.publicDir, url.pathname === '/' ? 'index.html' : path.normalize(url.pathname));
      if (!file.startsWith(config.publicDir + path.sep) || !TYPES[path.extname(file)]) throw new HttpError(404, 'Not found.');
      const data = await readFile(file).catch(() => { throw new HttpError(404, 'Not found.'); });
      res.writeHead(200, { 'content-type': TYPES[path.extname(file)], 'cache-control': 'no-cache' }).end(data);
    } catch (e) {
      if (res.headersSent) return res.end();
      const known = e instanceof HttpError;
      if (!known) console.error(e.message);
      send(known ? e.status : e.code === 'daily_limit' ? 429 : 502, { error: explain(e), ...e.extra });
    }
  });

  // ActivityWatch runs on the person's laptop, so a hosted copy never looks for it. It only keeps open pages connected.
  const timer = hosted
    ? setInterval(() => { for (const c of clients) c.write(': still here\n\n'); }, 25_000)
    : setInterval(() => watcher.tick().catch((e) => console.error('Tracker:', e.message)), config.tickMs || 30_000);
  timer.unref();
  return {
    server, db, watcher, brain,
    close: () => new Promise((r) => { closed = true; clearInterval(timer); for (const c of clients) c.end(); server.close(() => { db.close(); r(); }); server.closeAllConnections(); }),
  };
}

/** Keeps the agent's sources fixed, and takes only the fields a person can edit. */
export function mergeStep(old, edit) {
  if (!edit || typeof edit !== 'object') return old;
  const next = { ...old };
  if (old.draft && edit.draft) {
    next.draft = { ...old.draft };
    for (const k of ['to_name', 'to_address', 'subject', 'body']) if (typeof edit.draft[k] === 'string') next.draft[k] = edit.draft[k].slice(0, 4000);
    if (['whatsapp', 'email'].includes(edit.draft.channel)) next.draft.channel = edit.draft.channel;
  }
  if (Array.isArray(edit.steps)) {
    next.steps = edit.steps.filter((s) => s && typeof s.text === 'string' && s.text.trim()).slice(0, 20)
      .map((s) => ({ text: s.text.trim().slice(0, 300), minutes: Math.min(480, Math.max(1, Math.round(Number(s.minutes) || 10))), done: !!s.done }));
  }
  return next;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const config = loadConfig();
  // Servers run on UTC. "Today" and "tomorrow" should be the visitor's.
  if (config.hosted) process.env.TZ ||= 'Asia/Kolkata';
  const app = createApp(config);
  app.server.on('error', (e) => { console.error(e.code === 'EADDRINUSE' ? `Port ${config.port} is in use. Set PORT in .env to another number.` : e.message); process.exit(1); });
  if (config.hosted) for (const s of ['SIGTERM', 'SIGINT']) process.once(s, () => app.close().then(() => process.exit(0)));
  app.server.listen(config.port, config.hosted ? '0.0.0.0' : '127.0.0.1', () => {
    console.log(config.hosted
      ? `Half Done is running in hosted mode on port ${config.port}. Daily limits: ${config.sarvamDaily} Sarvam calls, ${config.tavilyDaily} web searches.`
      : `Half Done is running at http://localhost:${config.port}`);
    if (config.hosted && !config.volume && !process.env.DB_PATH) console.log('No volume attached: tasks will be lost on the next deploy.');
    if (app.brain.mock) console.log('MOCK MODE: no SARVAM_API_KEY in .env, so speech, sorting and agent work are samples.');
    if (!config.tavilyKey) console.log('No TAVILY_API_KEY: the agent can only search Wikipedia.');
  });
}
