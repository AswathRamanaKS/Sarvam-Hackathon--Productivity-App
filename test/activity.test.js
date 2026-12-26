import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyWindow, createWatcher, measureDrift, nudgeText } from '../src/activity.js';

test('only the front window decides', () => {
  assert.equal(classifyWindow({ app: 'Unity.exe', title: 'ThiefGame - Level1 - Unity 6' }).kind, 'other');
  assert.deepEqual(classifyWindow({ app: 'chrome.exe', title: '(3) Unity lighting tutorial - YouTube - Google Chrome' }), { kind: 'youtube', video: 'Unity lighting tutorial' });
  assert.equal(classifyWindow({ app: 'chrome.exe', title: 'YouTube - Google Chrome' }).kind, 'junk');
  assert.equal(classifyWindow({ app: 'msedge.exe', title: 'Instagram - Microsoft Edge' }).kind, 'junk');
  assert.equal(classifyWindow({ app: 'Code.exe', title: 'youtube-notes.md - Visual Studio Code' }).kind, 'other');
});

const now = Date.parse('2026-12-26T12:00:00Z');
const ev = (minAgo, dur, junk, data = {}) => ({ timestamp: new Date(now - minAgo * 60000).toISOString(), duration: dur * 60, junk, data });

test('counts only time inside the window', () => {
  const d = measureDrift([ev(12, 12, true)], now, now - 10 * 60000);
  assert.equal(d.junkSeconds, 600);
  assert.equal(d.junkNow, true);
  assert.equal(measureDrift([ev(8, 5, true), ev(3, 3, false)], now, now - 10 * 60000).junkNow, false);
});

function watch({ title, useful, tracking = true }) {
  const nudges = [];
  let clock = now;
  const w = createWatcher({
    activity: { windowEvents: async (from, to) => [{ timestamp: new Date(to - 6 * 60000).toISOString(), duration: 360, data: { app: 'chrome.exe', title } }] },
    judge: async () => useful, getTask: () => ({ id: 1, title: 'Finish level' }),
    getSettings: () => ({ tracking, drift_minutes: 5 }), onNudge: (t, text) => nudges.push(text), onStatus: () => {}, clock: () => clock,
  });
  return { w, nudges, forward: (m) => { clock += m * 60000; } };
}

test('nudges once for junk, then waits out the cooldown', async () => {
  const { w, nudges, forward } = watch({ title: 'Funny cats - YouTube - Google Chrome', useful: false });
  await w.tick(); await w.tick();
  assert.equal(nudges.length, 1);
  forward(16); await w.tick();
  assert.equal(nudges.length, 2);
});

test('stays quiet for a useful video, and when tracking is off', async () => {
  const a = watch({ title: 'Unity course - YouTube - Google Chrome', useful: true });
  await a.w.tick();
  const b = watch({ title: 'Funny cats - YouTube - Google Chrome', useful: false, tracking: false });
  await b.w.tick();
  assert.equal(a.nudges.length + b.nudges.length, 0);
});

test('the nudge offers the prepared work', () => {
  assert.match(nudgeText({ title: 'X', step_status: 'ready', step: { kind: 'draft' } }), /send it/);
  assert.match(nudgeText({ title: 'X', step_status: 'ready', step: { kind: 'steps', steps: [{ text: 'Old', minutes: 5, done: true }, { text: 'Open Unity', minutes: 10 }] } }), /10 minutes: Open Unity/);
});
