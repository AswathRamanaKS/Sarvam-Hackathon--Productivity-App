// Web search behind one small interface: search(query) -> [{ title, url, text }].

const UA = 'HalfDone/0.1 (local prototype)';
const stripTags = (s) => s.replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&');

function tavily(key, fetchFn) {
  return {
    name: 'tavily',
    describe: 'Searches the live web. Good for businesses, prices, contacts and how-to guides.',
    async search(query) {
      const res = await fetchFn('https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify({ query, max_results: 6, search_depth: 'basic' }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) throw new Error(`Web search failed (${res.status}).`);
      return ((await res.json()).results || []).map((r) => ({ title: r.title, url: r.url, text: r.content || '' }));
    },
  };
}

function wikipedia(fetchFn) {
  return {
    name: 'wikipedia',
    describe: 'Searches Wikipedia only. Good for general background. It has no local businesses, prices or contacts.',
    async search(query) {
      const q = new URLSearchParams({
        action: 'query', format: 'json', generator: 'search', gsrsearch: query, gsrlimit: '4',
        prop: 'extracts|info', inprop: 'url', exintro: '1', explaintext: '1', exlimit: 'max',
      });
      const res = await fetchFn(`https://en.wikipedia.org/w/api.php?${q}`, { headers: { 'user-agent': UA }, signal: AbortSignal.timeout(20_000) });
      if (!res.ok) throw new Error(`Wikipedia search failed (${res.status}).`);
      const pages = Object.values((await res.json()).query?.pages || {}).sort((a, b) => a.index - b.index);
      return pages.map((p) => ({ title: p.title, url: p.fullurl, text: stripTags(p.extract || '').slice(0, 1200) }));
    },
  };
}

export function createSearch({ tavilyKey }, fetchFn = fetch) {
  return tavilyKey ? tavily(tavilyKey, fetchFn) : wikipedia(fetchFn);
}
