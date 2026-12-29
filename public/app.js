import { startRecording } from './recorder.js';

const $ = (s, el = document) => el.querySelector(s);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const main = $('#main');

let S = null;           // server state
const skipped = new Set(); // "Not now" for this visit
let shown = null;        // the task on screen stays put until it is done or skipped
let draftText = '';
let addMsg = '';
let addError = '';
let busy = false;
let rec = null;
let editing = null;     // item id whose prepared message is being edited
let rejecting = null;
let editingItem = null; // item id whose name and details are being edited in place
let muted = false;      // a re-render is waiting because the person is typing
let language = localStorage.getItem('language') || 'unknown';

async function api(path, body, init) {
  const res = await fetch(path, init || (body === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
    .catch(() => { throw new Error('The app is not responding. Is it still running in the terminal?'); });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new Error(out.error || 'Something went wrong.'), out);
  return out;
}

let toastTimer;
function toast(text) {
  const t = $('#toast');
  t.textContent = text; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; }, 6000);
}

// ---------- words ----------
const hrs = (m) => (m < 60 ? `${m} min` : `${Math.round(m / 6) / 10} h`);
const days = (iso) => Math.round((Date.parse(iso) - Date.parse(S.today)) / 86400000);
const dateText = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
function dueText(iso) {
  const n = days(iso);
  if (n < 0) return `Was due ${dateText(iso)}`;
  return n === 0 ? 'Due today' : n === 1 ? 'Due tomorrow' : `Due ${dateText(iso)}, in ${n} days`;
}
const item = (id) => S.items.find((i) => i.id === Number(id));

// ---------- prepared work ----------
function sendLink(d) {
  const text = encodeURIComponent(d.body);
  if (d.channel === 'email') return { href: `mailto:${encodeURIComponent(d.to_address).replace('%40', '@')}?subject=${encodeURIComponent(d.subject)}&body=${text}`, label: 'Open in email' };
  let n = d.to_address.replace(/\D/g, '').replace(/^0+/, '');
  if (n.length === 10) n = `91${n}`; // Indian mobile without the country code
  return { href: `https://wa.me/${n}?text=${text}`, label: 'Open in WhatsApp' };
}
const safeUrl = (u) => (/^https?:\/\//i.test(u) ? esc(u) : '#');

function workPanel(t) {
  const s = t.step;
  const st = t.step_status;
  if (st === 'working') return `<section class="work wait" aria-live="polite"><h2>Doing the first step for you…</h2><p>${esc(t.progress || 'Working out the smallest useful start.')}</p></section>`;
  if (st === 'failed' || st === 'none' || !s) return `<section class="work wait"><h2>${st === 'failed' ? 'The first step didn’t work out' : 'Nothing prepared yet'}</h2>${t.step_error ? `<p>${esc(t.step_error)}</p>` : ''}<div class="row"><button class="main" data-do="retry" data-id="${t.id}">${st === 'failed' ? 'Try again' : 'Prepare a first step'}</button></div></section>`;
  if (st === 'rejected') return `<section class="work wait"><h2>You turned that one down</h2><div class="row"><button class="main" data-do="retry" data-id="${t.id}">Prepare another</button><button data-do="unreject" data-id="${t.id}">Bring it back</button></div></section>`;

  const d = s.draft;
  const link = d && sendLink(d);
  const gaps = d && /\[[^\]]+\]/.test(d.body);
  const edit = editing === t.id;
  // A message comes first with its buttons; the research behind it follows.
  const actions = `    ${rejecting === t.id ? `<form class="stack" style="gap:12px" data-form="reject" data-id="${t.id}"><label>What was wrong with it? Leave empty to just drop it.<input name="feedback" id="r-why" placeholder="Make it shorter, and ask about the T. Nagar area"></label><div class="row"><button class="main">Reject</button><button type="button" data-do="cancel-reject">Cancel</button></div></form>` : ''}
    ${!edit && rejecting !== t.id ? `<div class="row">
      ${st === 'approved'
        ? `${d ? `<a class="btn main" href="${esc(link.href)}" target="_blank" rel="noopener noreferrer">${link.label}</a>` : '<b>Approved</b>'}`
        : `<button class="main" data-do="approve" data-id="${t.id}">Approve</button>`}
      <button data-do="edit" data-id="${t.id}">Edit</button><button data-do="reject" data-id="${t.id}">Reject</button></div>` : ''}`;
  return `<section class="work">
    <div class="stack" style="gap:6px"><h2>${esc(s.headline)}</h2>${s.summary ? `<p>${esc(s.summary)}</p>` : ''}</div>
    ${s.search_error ? `<p role="status"><b>${esc(s.search_error)}</b> This was prepared without live results.</p>` : ''}
    ${d && !edit ? `<div class="stack" style="gap:6px"><p class="small soft">${d.channel === 'email' ? 'Email' : 'WhatsApp message'}${d.to_name ? ` to ${esc(d.to_name)}` : ''}${d.to_address ? ` (${esc(d.to_address)})` : ''}${d.subject ? `: ${esc(d.subject)}` : ''}</p><div class="bubble">${esc(d.body)}</div>${gaps ? '<p class="small">Fill in the parts in [brackets] before sending.</p>' : ''}</div>` : ''}
    ${d ? actions : ''}
    ${s.findings.length ? `<ul class="find">${s.findings.map((f) => `<li>${esc(f.text)}<br><a href="${safeUrl(f.url)}" target="_blank" rel="noopener noreferrer">${esc(f.source || f.url)}</a></li>`).join('')}</ul>` : ''}
    ${edit ? `<form class="stack" style="gap:12px" data-form="step" data-id="${t.id}">
      ${d ? `<div class="row"><label>Send with<select name="channel" id="e-ch"><option value="whatsapp"${d.channel === 'whatsapp' ? ' selected' : ''}>WhatsApp</option><option value="email"${d.channel === 'email' ? ' selected' : ''}>Email</option></select></label><label style="flex:1">Phone or email<input name="to_address" id="e-to" value="${esc(d.to_address)}"></label></div>
      <label>Subject (email only)<input name="subject" id="e-sub" value="${esc(d.subject)}"></label><label>Message<textarea name="body" id="e-body" rows="7">${esc(d.body)}</textarea></label>` : ''}
      ${s.steps.length ? `<label>Steps, one per line<textarea name="steps" id="e-steps" rows="5">${esc(s.steps.map((x) => x.text).join('\n'))}</textarea></label>` : ''}
      <div class="row"><button class="main">Save</button><button type="button" data-do="cancel-edit">Cancel</button></div></form>` : ''}
    ${s.steps.length && !edit ? `<ol class="steps">${s.steps.map((x, i) => `<li><label><input type="checkbox" id="s-${t.id}-${i}" data-tick="${i}" data-id="${t.id}"${x.done ? ' checked' : ''}><span>${esc(x.text)}</span><span class="t">${x.minutes} min</span></label></li>`).join('')}</ol>` : ''}
    ${d ? '' : actions}
    ${s.mock ? '<p class="small">Sample from mock mode</p>' : s.searches?.length && !s.search_error ? `<p class="small">Searched ${s.search_provider === 'wikipedia' ? 'Wikipedia' : 'the web'} for: ${esc(s.searches.join('; '))}</p>` : ''}
  </section>`;
}

// ---------- name and details, edited in place ----------
function itemHead(t, tag = 'h3', detailsClass = 'soft') {
  if (editingItem === t.id) {
    return `<form class="stack inline-edit" style="gap:8px" data-form="item" data-id="${t.id}">
      <label class="sr">Name<input name="title" id="i-title" value="${esc(t.title)}" maxlength="140" required></label>
      <label class="sr">Details<textarea name="details" id="i-details" rows="3" maxlength="1000" placeholder="Details: who, where, amounts (optional)">${esc(t.details)}</textarea></label>
      <div class="row"><button class="main">Save</button><button type="button" data-do="cancel-item">Cancel</button><span class="small soft">Enter saves, Esc cancels</span></div></form>`;
  }
  return `<div class="head"><${tag} class="editable" data-do="edit-item" data-id="${t.id}" title="Click to edit">${esc(t.title)}</${tag}>
    <button class="icon" data-do="edit-item" data-id="${t.id}" aria-label="Edit name and details of ${esc(t.title)}"><svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></svg></button></div>
    ${t.details ? `<p class="${detailsClass}">${esc(t.details)}</p>` : ''}`;
}

// ---------- screens ----------
const screens = {
  now() {
    const waiting = S.items.filter((i) => i.status === 'proposed').length;
    const note = waiting ? `<p><a href="#list">${waiting} new ${waiting === 1 ? 'task needs' : 'tasks need'} a date from you</a></p>` : '';
    let queue = S.now.filter((id) => !skipped.has(id));
    if (!queue.length && S.now.length) { skipped.clear(); queue = S.now; }
    shown = queue.includes(shown) ? shown : queue[0];
    const t = item(shown);
    if (!t) return `<div class="stack"><h1>${waiting ? 'Pick your dates first' : 'Nothing on your plate'}</h1><p class="empty">${waiting ? 'Say yes to a date, and the first step gets done for you.' : 'Say what is on your mind. Each task comes back with a date and its first step already done.'}</p><div><a class="btn main" href="${waiting ? '#list' : '#add'}">${waiting ? 'See the dates' : 'Add something'}</a></div></div>`;
    return `<div class="stack">${note}<div class="now">
      <section class="task">
        ${itemHead(t, 'h1', '')}
        <p class="due${days(t.due) < 0 ? ' late' : ''}">${dueText(t.due)}<span class="soft" style="font-weight:400"> · about ${hrs(t.effort_min)}</span></p>
        ${S.habits?.peak ? `<p class="small soft">You usually get things done in the ${esc(S.habits.peak.name)}, ${esc(S.habits.peak.range)}.</p>` : ''}
        ${t.postponed > 1 ? `<p class="soft">You have moved this ${t.postponed} times.</p>` : ''}
        ${S.settings.about ? '' : '<p class="small soft"><a href="#settings">Tell the agent your city and work</a> to get local options.</p>'}
        <div class="row foot"><button data-do="done" data-id="${t.id}">Done</button><button data-do="skip" data-id="${t.id}"${S.now.length < 2 ? ' hidden' : ''}>Not now</button></div>
      </section>${workPanel(t)}</div></div>`;
  },

  add() {
    return `<div class="add"><h1>What’s on your mind?</h1>
      <button class="mic${rec ? ' on' : ''}" data-do="mic"${busy ? ' disabled' : ''} aria-pressed="${!!rec}">
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true">${rec ? '<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/>' : '<rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/>'}</svg>
        ${rec ? 'Stop' : 'Talk, in Tamil or English'}</button>
      ${rec ? '<div class="level" aria-hidden="true"><i id="level"></i></div>' : ''}
      <label>Or type it<textarea id="ramble" rows="5" placeholder="Tomorrow I need to contact ad agencies about hoarding rates…">${esc(draftText)}</textarea></label>
      ${addError ? `<p class="error" role="alert">${esc(addError)}</p>` : ''}
      <div class="row"><button class="main" data-do="capture"${busy || rec ? ' disabled' : ''}>${busy ? 'Working…' : 'Sort into tasks'}</button>
      <label class="row" style="display:flex;margin-inline-start:auto">Spoken language<select id="language">${[['unknown', 'Detect'], ['ta-IN', 'Tamil'], ['en-IN', 'English'], ['hi-IN', 'Hindi']].map(([v, l]) => `<option value="${v}"${v === language ? ' selected' : ''}>${l}</option>`).join('')}</select></label></div>
      ${addMsg ? `<p class="soft" role="status">${esc(addMsg)}</p>` : ''}</div>`;
  },

  list() {
    const by = (s) => S.items.filter((i) => i.status === s);
    const [prop, open, ideas, done] = ['proposed', 'open', 'idea', 'done'].map(by);
    const stepTag = { working: 'Preparing…', ready: 'First step ready', approved: 'First step approved', failed: 'First step failed' };
    const section = (title, rows, html) => (rows.length ? `<section><h2 style="margin-bottom:12px">${title}</h2><div class="items">${rows.map(html).join('')}</div></section>` : '');
    if (!S.items.length) return '<div class="stack"><h1>All tasks</h1><p class="empty">Nothing here yet.</p><div><a class="btn main" href="#add">Add something</a></div></div>';
    return `<div class="stack" style="gap:44px"><h1>All tasks</h1>
      ${section('Do these dates work?', prop, (t) => `<div class="item"><div class="stack" style="gap:4px">${itemHead(t, 'h3', 'soft small')}<p>${dueText(t.due)}. <span class="soft">${esc(t.reason)}</span></p></div>
        <div class="row acts"><button class="main" data-do="accept" data-id="${t.id}">Accept</button><button class="quiet" data-do="drop" data-id="${t.id}">Remove</button></div>
        <div class="row wide"><label>Date<input type="date" id="d-${t.id}" min="${S.today}" value="${t.due}"></label><label>Effort in minutes<input type="number" id="f-${t.id}" data-effort="${t.id}" min="5" max="2400" step="5" value="${t.effort_min}" style="width:130px"></label></div></div>`)}
      ${section('To do', open, (t) => `<div class="item"><div class="stack" style="gap:4px">${itemHead(t, 'h3', 'soft small')}<p class="${days(t.due) < 0 ? 'late' : 'soft'}">${dueText(t.due)} · about ${hrs(t.effort_min)}${t.postponed ? ` · moved ${t.postponed === 1 ? 'once' : `${t.postponed} times`}` : ''}</p>${stepTag[t.step_status] ? `<div><span class="tag${['ready', 'approved'].includes(t.step_status) ? ' y' : ''}">${stepTag[t.step_status]}</span></div>` : ''}</div>
        <div class="row acts"><button data-do="open" data-id="${t.id}">Open</button><button data-do="done" data-id="${t.id}">Done</button></div>
        <details class="wide"${openDetails.has(t.id) ? ' open' : ''} data-det="${t.id}"><summary>Change date or remove</summary><div class="row"><label>Date<input type="date" id="d-${t.id}" min="${S.today}" value="${t.due < S.today ? S.today : t.due}"></label><button data-do="move" data-id="${t.id}" style="align-self:end">Move</button><button class="quiet" data-do="drop" data-id="${t.id}" style="align-self:end">Remove</button></div></details></div>`)}
      ${section('Ideas', ideas, (t) => `<div class="item"><div class="stack" style="gap:4px">${itemHead(t)}</div><div class="row acts"><button data-do="promote" data-id="${t.id}">Make it a task</button><button class="quiet" data-do="drop" data-id="${t.id}">Remove</button></div></div>`)}
      ${done.length ? `<details><summary>Done (${done.length})</summary><div class="items">${done.map((t) => `<div class="item"><h3 class="soft">${esc(t.title)}</h3><button class="quiet" data-do="reopen" data-id="${t.id}">Put back</button></div>`).join('')}</div></details>` : ''}</div>`;
  },

  settings() {
    const g = S.settings;
    const tr = S.tracker;
    const status = !g.tracking ? '' : tr.state === 'missing'
      ? '<p class="error">ActivityWatch isn’t running. Install it from <a href="https://activitywatch.net" target="_blank" rel="noopener noreferrer">activitywatch.net</a>, start it, and leave this on.</p>'
      : `<p>In front now: <b>${esc(tr.app || 'nothing')}</b>${tr.junk ? ', which looks like drifting' : ''}.</p>`;
    return `<div class="stack" style="max-width:640px;gap:36px"><h1>Settings</h1>
      <section class="stack"><h2>About you</h2><label>Your city, your work, and what you're building. The agent uses this to search nearby and write for you.<textarea id="about" rows="3" maxlength="500" placeholder="I live in … I make … My name for messages is …">${esc(g.about)}</textarea></label></section>
      <section class="stack"><h2>Your day</h2><label>Minutes a day you can really give to this list<input type="number" id="capacity" min="15" max="960" step="15" value="${g.capacity_min}" style="width:140px"></label></section>
      ${S.hosted ? `<section class="stack"><h2>Speak up when I drift</h2>
        <p class="soft">On your own laptop, the app notices when you drift to junk videos and speaks up. This online demo can’t see your laptop, so here you can only hear what it sounds like.</p>
        <div class="row"><button data-do="test-nudge">Hear a nudge</button></div></section>` : `<section class="stack"><h2>Speak up when I drift</h2>
        <p class="soft">Reads the window in front from ActivityWatch on this laptop. Music in the background doesn’t count. To judge a YouTube video, its title and your current task are sent to Sarvam, and so is the nudge it reads out. Other window titles stay on the laptop.</p>
        <div class="row"><button class="${g.tracking ? '' : 'main'}" data-do="tracking" aria-pressed="${g.tracking}">${g.tracking ? 'Turn off' : 'Turn on'}</button><button data-do="test-nudge">Hear a nudge</button></div>${status}
        <label>Speak up after this many minutes of drifting<input type="number" id="drift" min="1" max="60" value="${g.drift_minutes}" style="width:140px"></label></section>`}
      ${learnedSection(g, S.habits)}
      <section class="stack" style="gap:8px"><h2>Connections</h2><p>Sarvam: ${S.mock ? 'no key, using samples' : 'key found'}</p><p>Agent search: ${S.search === 'tavily' ? 'live web (Tavily)' : 'Wikipedia only.' + (S.hosted ? '' : ' Add TAVILY_API_KEY to .env for live web search.')}</p></section></div>`;
  },
};

function learnedSection(g, h) {
  const body = !g.learning
    ? '<p class="soft">Off. Every proposal uses the same plain rules.</p>'
    : h.notes.length
      ? `<ul class="learned">${h.notes.map((n) => `<li>${esc(n)}</li>`).join('')}</ul>`
      : `<p class="soft">Nothing yet. Change a proposed date, correct an effort estimate, or finish a few tasks, and the patterns show up here.${h.samples ? ` (${h.samples} thing${h.samples > 1 ? 's' : ''} noticed so far.)` : ''}</p>`;
  return `<section class="stack"><h2>What I’ve learned about you</h2>
    <p class="soft">From the dates you change, the estimates you correct and when you finish things. ${S.hosted ? 'On this shared demo, that means everyone’s changes together.' : 'It stays on this laptop.'} A date you say out loud is always kept.</p>
    ${body}
    <div class="row"><button class="${g.learning ? '' : 'main'}" data-do="learning" aria-pressed="${g.learning}">${g.learning ? 'Stop learning' : 'Learn from my habits'}</button>${h.samples ? '<button class="quiet" data-do="forget">Forget what you learned</button>' : ''}</div></section>`;
}

const openDetails = new Set();
const screen = () => (screens[location.hash.slice(1)] ? location.hash.slice(1) : 'now');

function render(force) {
  if (!S) return;
  // Don't wipe what someone is typing when an update arrives.
  const a = document.activeElement;
  if (!force && main.contains(a) && a.matches('input:not([type=checkbox]), textarea, select')) { muted = true; return; }
  muted = false;
  const focusId = main.contains(a) ? a.id : '';
  $('#mock').hidden = !S.mock;
  $('#shared').hidden = !S.hosted;
  for (const l of document.querySelectorAll('nav a')) l.toggleAttribute('aria-current', l.hash.slice(1) === screen());
  main.innerHTML = screens[screen()]();
  if (focusId) document.getElementById(focusId)?.focus();
}

// ---------- actions ----------
async function schedule(id, due, extra = {}) {
  try {
    S = await api(`/api/items/${id}/schedule`, { due, ...extra });
    $('#conflict').close();
    render(true);
    return true;
  } catch (e) {
    if (e.conflict) { showConflict(id, due, e.conflict); return false; }
    throw e;
  }
}

function showConflict(id, due, c) {
  const d = $('#conflict');
  const t = item(id);
  const btn = (label, extra, date) => `<button data-extra="${esc(JSON.stringify(extra))}" data-date="${date}">${label}</button>`;
  d.innerHTML = `<div class="stack" style="gap:14px"><h2>Those days are full</h2><p>${esc(c.message)}</p>
    ${c.free_date !== due ? btn(`Put “${esc(t.title)}” on ${dateText(c.free_date)} instead`, {}, c.free_date) : ''}
    ${c.movable.map((m) => btn(`Move “${esc(m.title)}” from ${dateText(m.due)} to ${dateText(m.to)}${m.fixed ? ' (you gave that date yourself)' : ''}${m.clears ? '' : '. Still tight after this'}`, { moves: [{ id: m.id, to: m.to }] }, due)).join('')}
    ${btn(`Keep ${dateText(due)} anyway`, { force: true }, due)}
    <button class="quiet" data-close>Cancel</button></div>`;
  d.onclick = (ev) => {
    const b = ev.target.closest('button');
    if (!b) return;
    if ('close' in b.dataset) return d.close();
    schedule(id, b.dataset.date, JSON.parse(b.dataset.extra)).catch((e) => { d.close(); toast(e.message); });
  };
  if (!d.open) d.showModal();
}

const stepCall = async (id, body) => { S = await api(`/api/items/${id}/step`, body); render(true); };

const actions = {
  accept: (id) => schedule(id, $(`#d-${id}`).value),
  move: (id) => schedule(id, $(`#d-${id}`).value).then((ok) => ok && toast('Moved.')),
  async done(id) { S = await api(`/api/items/${id}/done`, {}); render(true); toast('Done. One less.'); },
  async drop(id) { if (!confirm(`Remove “${item(id).title}”?`)) return; S = await api(`/api/items/${id}/drop`, {}); render(true); },
  async promote(id) { S = await api(`/api/items/${id}/promote`, {}); render(true); },
  async reopen(id) { S = await api(`/api/items/${id}/reopen`, {}); render(true); },
  skip(id) { skipped.add(Number(id)); shown = null; render(true); },
  open(id) { shown = Number(id); skipped.delete(shown); location.hash = '#now'; render(true); },
  retry: (id) => stepCall(id, { action: 'retry' }),
  approve: async (id) => { await stepCall(id, { action: 'approve' }); await api(`/api/items/${id}/focus`, {}); },
  unreject: (id) => stepCall(id, { action: 'restore' }),
  edit(id) { editing = Number(id); render(true); $('#e-body, #e-steps')?.focus(); },
  'cancel-edit'() { editing = null; render(true); },
  'edit-item'(id) { editingItem = Number(id); render(true); const i = $('#i-title'); i?.focus(); i?.select(); },
  'cancel-item'() { editingItem = null; render(true); },
  async learning() { S = await api('/api/settings', { learning: !S.settings.learning }); render(true); },
  async forget() { if (!confirm('Forget everything learned about your habits?')) return; S = await api('/api/habits/forget', {}); render(true); toast('Forgotten.'); },
  reject(id) { rejecting = Number(id); render(true); $('#r-why').focus(); },
  'cancel-reject'() { rejecting = null; render(true); },
  async tracking() {
    const on = !S.settings.tracking;
    if (on && 'Notification' in window && Notification.permission === 'default') Notification.requestPermission();
    S = await api('/api/settings', { tracking: on }); render(true);
  },
  async 'test-nudge'() { const { nudge } = await api('/api/nudge/test', {}); if (nudge) onNudge(nudge); },

  async mic() {
    addError = '';
    if (rec) { const r = rec; rec = null; busy = true; render(true); try { await r.stop(); } finally { busy = false; render(true); } return; }
    addMsg = '';
    rec = await startRecording({
      onLevel: (v) => { const l = $('#level'); if (l) l.style.width = `${Math.min(100, v * 100)}%`; },
      async onClip(blob) {
        const out = await api(`/api/transcribe?language=${language}`, 0, { method: 'POST', headers: { 'content-type': blob.type }, body: blob });
        if (out.mock) { draftText = out.text; addMsg = 'Mock mode: your recording was not transcribed. This is a sample.'; } else if (out.text) draftText = `${draftText} ${out.text}`.trim();
        render(true);
      },
      onError(e) { addError = e.message; render(true); },
    });
    render(true);
  },

  async capture() {
    if (!draftText.trim()) { addError = 'Say or type something first.'; return render(true); }
    busy = true; addError = ''; addMsg = ''; render(true);
    try {
      const { added } = await api('/api/capture', { text: draftText });
      if (!added.length) { addMsg = 'I didn’t find any new tasks or ideas in that.'; return; }
      draftText = '';
      S = await api('/api/state');
      location.hash = '#list';
    } catch (e) { addError = e.message; } finally { busy = false; render(true); }
  },
};

const run = (fn) => Promise.resolve().then(fn).catch((e) => toast(e.message));

main.addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-do]');
  if (b) run(() => actions[b.dataset.do](b.dataset.id));
});
main.addEventListener('input', (ev) => { if (ev.target.id === 'ramble') draftText = ev.target.value; });
main.addEventListener('focusout', () => setTimeout(() => { if (muted) render(); }));
main.addEventListener('toggle', (ev) => { const id = Number(ev.target.dataset?.det); if (id) ev.target.open ? openDetails.add(id) : openDetails.delete(id); }, true);
main.addEventListener('change', (ev) => {
  const el = ev.target;
  if (el.id === 'language') { language = el.value; localStorage.setItem('language', language); }
  if (el.id === 'capacity') run(async () => { S = await api('/api/settings', { capacity_min: el.value }); toast('Saved.'); });
  if (el.id === 'about') run(async () => { S = await api('/api/settings', { about: el.value }); toast('Saved.'); });
  if (el.id === 'drift') run(async () => { S = await api('/api/settings', { drift_minutes: el.value }); toast('Saved.'); });
  if (el.dataset.effort) run(async () => { S = await api(`/api/items/${el.dataset.effort}/edit`, { effort_min: el.value }); render(true); });
  if (el.dataset.tick !== undefined) {
    const steps = item(el.dataset.id).step.steps.map((s, i) => (i === Number(el.dataset.tick) ? { ...s, done: el.checked } : s));
    run(() => stepCall(el.dataset.id, { action: 'edit', step: { steps } }));
  }
});
main.addEventListener('submit', (ev) => {
  ev.preventDefault();
  const f = ev.target;
  const v = Object.fromEntries(new FormData(f));
  const id = f.dataset.id;
  if (f.dataset.form === 'item') run(async () => {
    S = await api(`/api/items/${id}/edit`, { title: v.title, details: v.details });
    editingItem = null; render(true);
  });
  if (f.dataset.form === 'reject') run(async () => { rejecting = null; await stepCall(id, { action: 'reject', feedback: v.feedback }); });
  if (f.dataset.form === 'step') run(async () => {
    const old = item(id).step;
    const step = {};
    if (old.draft) step.draft = { channel: v.channel, to_address: v.to_address, subject: v.subject, body: v.body };
    if (v.steps !== undefined) step.steps = v.steps.split('\n').filter((x) => x.trim()).map((text) => old.steps.find((s) => s.text === text.trim()) || { text, minutes: 10 });
    editing = null;
    await stepCall(id, { action: 'edit', step });
  });
});
main.addEventListener('keydown', (ev) => {
  const f = ev.target.closest?.('form[data-form="item"]');
  if (!f) return;
  if (ev.key === 'Escape') { ev.preventDefault(); actions['cancel-item'](); }
  if (ev.key === 'Enter' && ev.target.tagName === 'TEXTAREA' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); f.requestSubmit(); }
});
addEventListener('hashchange', () => { render(true); main.focus({ preventScroll: true }); scrollTo(0, 0); });

// ---------- nudges ----------
let audio;
async function onNudge(n) {
  const el = $('#nudge');
  el.innerHTML = `<b>${esc(n.text)}</b><div class="row"><button class="main" data-n="go">Show me</button><button data-n="no">Not now</button></div>`;
  el.hidden = false;
  const go = () => { el.hidden = true; actions.open(n.item_id); };
  el.onclick = (ev) => { const a = ev.target.closest('[data-n]')?.dataset.n; if (a) { audio?.pause(); speechSynthesis?.cancel(); } if (a === 'go') go(); if (a === 'no') el.hidden = true; };
  if ('Notification' in window && Notification.permission === 'granted' && document.hidden) {
    const note = new Notification('Half Done', { body: n.text });
    note.onclick = () => { window.focus(); go(); };
  }
  if (n.mock) { // The laptop's own voice stands in for Bulbul.
    window.speechSynthesis?.speak(new SpeechSynthesisUtterance(n.text));
    return;
  }
  audio?.pause();
  audio = new Audio(`/api/nudge/audio?id=${n.id}`);
  audio.play().catch(() => toast('The nudge couldn’t be spoken. Check the Sarvam key, or click anywhere on this page once to allow sound.'));
}

const events = new EventSource('/api/events');
events.addEventListener('state', (e) => { S = JSON.parse(e.data); render(); });
events.addEventListener('nudge', (e) => onNudge(JSON.parse(e.data)));
