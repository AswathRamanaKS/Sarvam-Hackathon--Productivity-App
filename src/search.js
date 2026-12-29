// Web search behind one small interface: search(query) -> [{ title, url, text }].

const UA = 'HalfDone/0.1 (local prototype)';
/** Runs one search request. Logs and reports the status or error type only: some error texts quote the key. */
async function request(name, fetchFn, url, init) {
  let res; let why;
  try {
    res = await fetchFn(url, { ...init, signal: AbortSignal.timeout(20_000) });
    if (res.ok) return await res.json();
    why = String(res.status);
  } catch (e) {
    if (e.code === 'daily_limit') throw e;
    why = e.cause?.code || e.name;
  }
  console.error(`${name} call failed: ${why}`);
  const hint = why === '401' ? 'the search key was rejected' : ['429', '432', '433'].includes(why) ? 'the search limit was reached' : 'the search service had a problem';
  throw new Error(`Web search failed: ${hint} (${why}).`);
}

const stripTags = (s) => s.replace(/<[^>]+>/g, '').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&');

function tavily(key, fetchFn) {
  return {
    name: 'tavily',
    describe: 'Searches the live web. Good for businesses, prices, contacts and how-to guides.',
    async search(query) {
      const out = await request('Tavily', fetchFn, 'https://api.tavily.com/search', {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
        body: JSON.stringify({ query, max_results: 6, search_depth: 'basic' }),
      });
      return (out.results || []).map((r) => ({ title: r.title, url: r.url, text: r.content || '' }));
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
      const out = await request('Wikipedia', fetchFn, `https://en.wikipedia.org/w/api.php?${q}`, { headers: { 'user-agent': UA } });
      const pages = Object.values(out.query?.pages || {}).sort((a, b) => a.index - b.index);
      return pages.map((p) => ({ title: p.title, url: p.fullurl, text: stripTags(p.extract || '').slice(0, 1200) }));
    },
  };
}

export function createSearch({ tavilyKey }, fetchFn = fetch) {
  return tavilyKey ? tavily(tavilyKey, fetchFn) : wikipedia(fetchFn);
}
