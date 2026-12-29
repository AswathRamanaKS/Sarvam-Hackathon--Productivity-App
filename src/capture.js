// Turns a ramble into separate tasks and ideas, and checks the model's JSON before using it.
import { addDays, isISODate } from './dates.js';

export function buildMessages(text, today, openTitles) {
  const name = (iso) => new Date(`${iso}T12:00:00`).toLocaleDateString('en-GB', { weekday: 'long' });
  // Models are unreliable at calendar arithmetic, so give them the calendar.
  const calendar = Array.from({ length: 21 }, (_, i) => addDays(today, i)).map((d) => `${d} ${name(d)}`).join('\n');
  return [
    {
      role: 'system',
      content: `You sort a person's spoken ramble into separate tasks and ideas. The ramble may mix Tamil and English.

Rules:
- One item per separate piece of work. Keep steps of the same job together in one item.
- "task": something they intend to do. "idea": a thought to keep, with nothing to do yet.
- title: plain English, starts with a verb for tasks, at most 10 words. Keep names, places and product names.
- details: any specifics they gave (who, where, amounts, phone numbers). Empty string if none. Add nothing they did not say.
- quote: their own words for this item, copied from the ramble.
- details also keeps limits and urgency they mention, such as "not urgent". Don't put the due date in the title.
- "Friday" or "this Friday" is the first one coming up. "Next Friday" is the Friday of next week (weeks start on Monday).
- due_date: YYYY-MM-DD only if they said when it is due. Otherwise null. Never guess one.
- effort_minutes: realistic total working time for one person, between 5 and 2400.
- Leave out filler, and leave out anything already on their list.
- Return an empty list only if there is truly no task or idea in what they said.

Reply with JSON only, no other text, in this shape:
{"items":[{"kind":"task","title":"...","details":"...","quote":"...","due_date":"YYYY-MM-DD or null","effort_minutes":30}]}

Today is ${today}. Calendar:
${calendar}

Already on their list:
${openTitles.length ? openTitles.map((t) => `- ${t}`).join('\n') : '(empty)'}`,
    },
    { role: 'user', content: text },
  ];
}

/** Throws with a readable reason when the reply can't be used. Fixes small things itself. */
export function parseItems(raw, today) {
  let data;
  try {
    data = typeof raw === 'string' ? JSON.parse(raw.trim().replace(/^```(?:json)?\s*|\s*```$/g, '')) : raw;
  } catch {
    throw new Error('The reply was not valid JSON.');
  }
  if (!data || !Array.isArray(data.items)) throw new Error('The reply has no "items" list.');
  const seen = new Set();
  const items = [];
  data.items.forEach((it, i) => {
    const at = `items[${i}]`;
    if (!it || typeof it !== 'object') throw new Error(`${at} is not an object.`);
    if (!['task', 'idea'].includes(it.kind)) throw new Error(`${at}.kind must be "task" or "idea".`);
    if (typeof it.title !== 'string' || !it.title.trim()) throw new Error(`${at}.title is empty.`);
    if (it.due_date != null && !isISODate(it.due_date)) throw new Error(`${at}.due_date is not a real YYYY-MM-DD date.`);
    let title = it.title.trim().slice(0, 140);
    // The date has its own field, and would go stale in the name.
    if (it.due_date) title = title.replace(/\s+(?:by|before|on)\s+(?:next\s+|this\s+)?(?:(?:mon|tues|wednes|thurs|fri|satur|sun)day|tomorrow|today)\.?$|\s+(?:tomorrow|today)\.?$/i, '') || title;
    if (seen.has(title.toLowerCase())) return;
    seen.add(title.toLowerCase());
    const effort = Number(it.effort_minutes);
    items.push({
      kind: it.kind,
      title,
      details: String(it.details ?? '').trim().slice(0, 1000),
      quote: String(it.quote ?? '').trim().slice(0, 1000),
      // A past date is a misheard date. Drop it and let the planner propose one.
      stated_due: it.kind === 'task' && it.due_date && it.due_date >= today ? it.due_date : null,
      effort_min: Number.isFinite(effort) ? Math.min(2400, Math.max(5, Math.round(effort))) : 30,
    });
  });
  return items;
}

export async function extractItems({ text, today, openTitles, chat }) {
  const messages = buildMessages(text, today, openTitles);
  let lastError;
  for (let attempt = 0; attempt < 2; attempt++) {
    // No strict schema here: with one, Sarvam 105B skips reasoning and often returns an empty list.
    // parseItems checks the reply instead. Reasoning can use several thousand tokens, hence the higher cap.
    const reply = await chat({ messages, max_tokens: 12000 });
    try {
      return parseItems(reply.content, today);
    } catch (e) {
      lastError = e;
      messages.push({ role: 'assistant', content: reply.content || '' }, { role: 'user', content: `That can't be used: ${e.message} Send the corrected JSON only.` });
    }
  }
  throw new Error(`Sarvam's reply could not be read. ${lastError.message}`);
}
