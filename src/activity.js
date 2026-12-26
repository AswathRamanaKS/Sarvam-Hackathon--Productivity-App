// Reads the active window from ActivityWatch and decides whether the person has drifted.
// Only the window in front counts, so Unity in front with music playing behind it is Unity.

const BROWSERS = /chrome|firefox|msedge|edge|brave|opera|vivaldi|arc|safari|zen/i;
const JUNK_SITES = /\b(instagram|facebook|reddit|netflix|hotstar|prime video|twitch|9gag|pinterest|snapchat|tiktok)\b|(?:^|\s)\/ X(?:\s|$)/i;
const JUNK_APPS = /^(netflix|instagram|tiktok|primevideo)/i;

/** -> { kind: 'other' | 'junk' | 'youtube', video? } */
export function classifyWindow({ app = '', title = '' }) {
  if (JUNK_APPS.test(app)) return { kind: 'junk' };
  if (!BROWSERS.test(app)) return { kind: 'other' };
  const yt = title.match(/^(?:\(\d+\)\s*)?(.*?)\s*-?\s*YouTube(?: Music)?(?:\s+[-–—].*)?$/i);
  if (yt && /youtube/i.test(title)) return yt[1] ? { kind: 'youtube', video: yt[1] } : { kind: 'junk' };
  return JUNK_SITES.test(title) ? { kind: 'junk' } : { kind: 'other' };
}

/** Seconds of junk within [from, now], and whether junk is in front right now. */
export function measureDrift(events, now, from) {
  let junk = 0;
  let current = null;
  for (const e of events) {
    const start = Date.parse(e.timestamp);
    const end = start + e.duration * 1000;
    if (e.junk) junk += Math.max(0, Math.min(end, now) - Math.max(start, from)) / 1000;
    if (end >= now - 90_000 && (!current || start > Date.parse(current.timestamp))) current = e;
  }
  return { junkSeconds: Math.round(junk), current, junkNow: !!current?.junk };
}

export function createActivity({ awUrl, awKey }, fetchFn = fetch) {
  const get = async (path) => {
    const res = await fetchFn(`${awUrl}/api/0${path}`, {
      headers: awKey ? { authorization: `Bearer ${awKey}` } : {},
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) throw new Error(`ActivityWatch returned ${res.status}.`);
    return res.json();
  };
  return {
    async windowEvents(from, now) {
      const buckets = await get('/buckets/');
      const ids = Object.entries(buckets).filter(([, b]) => b.type === 'currentwindow').map(([id, b]) => ({ id, updated: b.last_updated || '' }));
      if (!ids.length) throw new Error('ActivityWatch has no window watcher.');
      ids.sort((a, b) => (a.updated < b.updated ? 1 : -1));
      const q = new URLSearchParams({ start: new Date(from).toISOString(), end: new Date(now).toISOString(), limit: '500' });
      return get(`/buckets/${encodeURIComponent(ids[0].id)}/events?${q}`);
    },
  };
}

export function nudgeText(task) {
  const s = task.step;
  const ready = s && ['ready', 'approved'].includes(task.step_status);
  if (ready && s.kind === 'draft') return `Quick one. The message for "${task.title}" is written. Want to check it and send it?`;
  if (ready && s.kind === 'research') return `Quick one. I found some options for "${task.title}". Want to look at them now?`;
  const next = ready && s.steps?.find((x) => !x.done);
  if (next) return `Quick one. For "${task.title}", the next step is ${next.minutes} minutes: ${next.text}`;
  return `Quick one. "${task.title}" is still waiting. Want to give it ten minutes?`;
}

const COOLDOWN = 15 * 60_000;

export function createWatcher({ activity, judge, getTask, getSettings, onNudge, onStatus, clock = Date.now }) {
  let lastNudge = 0;
  let status = { state: 'off' };
  const setStatus = (s) => { if (JSON.stringify(s) !== JSON.stringify(status)) { status = s; onStatus(s); } };

  async function tick() {
    const settings = getSettings();
    if (!settings.tracking) return setStatus({ state: 'off' });
    const now = clock();
    const from = now - settings.drift_minutes * 2 * 60_000;
    const task = getTask();
    let events;
    try { events = await activity.windowEvents(from, now); } catch {
      return setStatus({ state: 'missing' });
    }
    for (const e of events) {
      const c = classifyWindow(e.data || {});
      e.junk = c.kind === 'junk';
      if (c.kind === 'youtube') {
        try { e.junk = !(await judge(c.video, task?.title || '')); } catch { e.junk = false; } // unsure: say nothing
      }
    }
    const d = measureDrift(events, now, from);
    setStatus({ state: 'on', app: d.current?.data?.app || null, junk: d.junkNow, junk_minutes: Math.floor(d.junkSeconds / 60) });
    if (task && d.junkNow && d.junkSeconds >= settings.drift_minutes * 60 && now - lastNudge > COOLDOWN) {
      lastNudge = now;
      onNudge(task, nudgeText(task));
    }
  }
  return { tick, status: () => status };
}
