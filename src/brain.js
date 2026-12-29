// Everything that needs a model. With no Sarvam key, a labelled mock stands in.
import { addDays } from './dates.js';
import { extractItems, parseItems } from './capture.js';
import { prepareFirstStep } from './agent.js';
import { createSarvam } from './sarvam.js';

export function createBrain(config, search, fetchFn = fetch) {
  return config.sarvamKey ? live(config, search, fetchFn) : mock();
}

function live(config, search, fetchFn) {
  const sarvam = createSarvam(config, fetchFn);
  return {
    mock: false,
    transcribe: sarvam.transcribe,
    extract: (o) => extractItems({ ...o, chat: sarvam.chat }),
    prepare: (o) => prepareFirstStep({ ...o, chat: sarvam.chat, search }),
    speak: sarvam.speak,
    async judge(video, task) {
      const reply = await sarvam.chat({
        messages: [
          { role: 'system', content: 'Decide whether a YouTube video is useful for someone\'s work or study, judging by its title. Useful: tutorials, lectures, talks, documentation, research, or anything clearly related to their task. Not useful: entertainment, vlogs, gossip, music videos, songs and jukeboxes, trailers, shorts, gaming clips, reactions. A tutorial is useful even if it is not about the current task. Reply with JSON only: {"useful":true} or {"useful":false}' },
          { role: 'user', content: `Current task: ${task || 'unknown'}\nVideo title: ${video}` },
        ],
        // No strict schema: it makes the model skip its reasoning and guess.
        max_tokens: 2000,
      });
      const { useful } = JSON.parse(reply.content.match(/\{[^{}]*\}/)?.[0]);
      if (typeof useful !== 'boolean') throw new Error('No verdict.');
      return useful;
    },
  };
}

export const MOCK_RAMBLE = 'நாளைக்கு I need to contact ad agencies about hoarding rates. Also finish the thief game level by Thursday. And maybe an idea, a podcast about local shops.';

const DAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

export function mockExtract(text, today) {
  const parts = text.split(/[.\n!?]+|\b(?:and also|also|and then)\b/i).map((s) => s.trim().replace(/^(and|then|so|um+|,)\s+/i, '')).filter((s) => s.length > 5);
  return parseItems({
    items: parts.map((p) => {
      const low = p.toLowerCase();
      const wd = DAYS.findIndex((d) => low.includes(d));
      const now = new Date(`${today}T12:00:00`).getDay();
      const due = /tomorrow|நாளை/.test(low) ? addDays(today, 1) : /\btoday\b/.test(low) ? today : wd >= 0 ? addDays(today, (wd - now + 7) % 7 || 7) : null;
      const title = p.replace(/^\S*நாளை\S*\s*/, '').replace(/^(tomorrow|today),?\s+|\s+(tomorrow|today)$/gi, '').replace(/^(i need to|i have to|i should|need to|maybe|an idea,?)\s+/i, '').replace(/\s+(by|before|on)\s+\w+$/i, '');
      return { kind: /\bidea\b/.test(low) ? 'idea' : 'task', title: title[0].toUpperCase() + title.slice(1), details: '', quote: p, due_date: due, effort_minutes: 60 };
    }),
  }, today);
}

function mock() {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  return {
    mock: true,
    transcribe: async () => { await wait(400); return MOCK_RAMBLE; },
    extract: async ({ text, today }) => mockExtract(text, today),
    async prepare({ task }) {
      await wait(900);
      const outreach = /contact|email|message|call|ask|write to/i.test(task.title);
      return {
        mock: true,
        kind: outreach ? 'draft' : 'steps',
        headline: outreach ? 'Sample: a message is ready for you to check.' : 'Sample: the task is broken into small steps.',
        summary: 'This is placeholder text from mock mode. Nothing was researched.',
        findings: [],
        draft: outreach ? { channel: 'whatsapp', to_name: '', to_address: '', subject: '', body: `Hi, I'm getting in touch about this: ${task.title}. Could you share the details and your rates? Thanks, [your name]` } : null,
        steps: [
          { text: 'Open the file or app you need for this', minutes: 5 },
          { text: 'Do the smallest piece you can finish today', minutes: 25 },
          { text: 'Write down what comes next', minutes: 5 },
        ],
        searches: [], search_provider: 'mock',
      };
    },
    // Keyword guess only; the live version asks Sarvam 105B.
    judge: async (video) => /tutorial|lecture|course|how to|learn|explained|documentation/i.test(video),
    speak: async () => null,
  };
}
