# Half Done

Ramble your tasks in Tamil, English or both. Each one comes back with a date, and with its first step already done, so you start from something half finished.

Built for the Sarvam Year-End Hackathon, "Stop Procrastinating" track. "Half Done" is a working title.

## Run it

You need [Node.js](https://nodejs.org) 22.13 or newer. There is nothing to install.

```powershell
npm start
```

Then open http://localhost:4100. With no key, it runs in a mock mode that says so on every page.

### Add your keys

```powershell
Copy-Item .env.example .env
```

Open `.env`, fill in the keys, and restart. Git ignores `.env`.

| Key | Needed for | Cost |
| --- | --- | --- |
| `SARVAM_API_KEY` | Speech, task sorting, the agent, the spoken nudge | ₹100 of free credits on signup |
| `TAVILY_API_KEY` | Live web search for the agent (optional) | Free plan, 1,000 searches a month |

Without a Tavily key the agent can only search Wikipedia. It can still write messages and break work into steps, but it can't find local businesses or prices.

Tell the app your city and work under Settings, "About you". Without a city the agent can't find local shops.

### Tests

```powershell
npm test
```

The tests use a stand-in for Sarvam, so they need no key and cost nothing.

## How it works

1. **Capture.** The browser records in clips under 30 seconds, cut at pauses. Saaras v4 (codemix mode) transcribes them. Sarvam 105B sorts the text into tasks and ideas as JSON, which is checked before use.
2. **Dates.** Plain code, not the model, finds the first day the work fits, given your minutes per day. If a date lands on full days, it asks what should move. It also learns from the dates you change, the estimates you correct and when you finish things, and says so when that shapes a proposal. You can turn this off or clear it in Settings.
3. **First step.** Sarvam 105B picks the smallest useful start: research, a drafted message, or small steps. You approve, edit or reject it.
4. **What now?** One task, its deadline and the prepared work. Click a task's name to edit its name and details in place.
5. **Drift.** With [ActivityWatch](https://activitywatch.net) running and the setting on, the app reads the window in front. After 5 minutes of junk, Bulbul v4 Flash speaks up and offers the prepared step.

### What the agent can't do

- It can't send anything. "Open in WhatsApp" or "Open in email" fills in the text, and you press send.
- It can't cite a page it didn't find. Findings without a real search result are thrown out, and so are prices, phone numbers and emails that aren't in the source.
- That check covers numbers, contacts and links. It does not check every claim, so open the source before relying on it.

## Your data

Tasks are stored in `data/half-done.db` on this laptop. Your recordings, task text and what you write under "About you" go to Sarvam, search queries go to Tavily or Wikipedia, and YouTube titles go to Sarvam only while drift tracking is on. The app accepts connections from this laptop only.

## Code

| File | What it does |
| --- | --- |
| `src/planner.js` | Deadline proposals, push back, "What now?" order |
| `src/habits.js` | Learns from edits and habits: effort corrections, extra days, weekdays kept clear, best time of day |
| `src/capture.js` | Prompt and checks for sorting a ramble |
| `src/agent.js` | First step agent and its fact checks |
| `src/activity.js` | Drift detection and nudge wording |
| `src/sarvam.js` | Sarvam API calls |
| `src/search.js` | Search providers. Add another one here |
| `src/brain.js` | Chooses live or mock |
| `public/` | The web page |
