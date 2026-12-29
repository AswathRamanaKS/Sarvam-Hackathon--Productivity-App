// Thin client for the Sarvam APIs. Request shapes follow docs.sarvam.ai (checked 26 Dec 2026).

export class SarvamError extends Error {
  constructor(message, status, code) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

const FRIENDLY = {
  402: 'The Sarvam account has no credits left.',
  403: 'Sarvam rejected the API key. Check SARVAM_API_KEY in .env.',
  429: 'Sarvam is rate limiting requests. Wait a minute and try again.',
};

export function createSarvam({ sarvamKey, sarvamUrl, ttsSpeaker, ttsLanguage }, fetchFn = fetch) {
  async function call(path, init, retries = 2) {
    let res;
    try {
      res = await fetchFn(sarvamUrl + path, {
        ...init,
        headers: { 'api-subscription-key': sarvamKey, ...init.headers },
        signal: AbortSignal.timeout(90_000),
      });
    } catch (e) {
      if (e.code === 'daily_limit') throw e;
      console.error(`Sarvam call failed: ${path} ${e.cause?.code || e.name}`); // never the message, it can quote the key
      throw new SarvamError(e.name === 'TimeoutError' ? 'Sarvam took too long to answer.' : 'Could not reach Sarvam. Check the internet connection.', 0);
    }
    if (res.ok) return res.json();
    console.error(`Sarvam call failed: ${path} ${res.status}`);
    if ([429, 502, 503].includes(res.status) && retries > 0) {
      await new Promise((r) => setTimeout(r, 1500 * (3 - retries)));
      return call(path, init, retries - 1);
    }
    const body = await res.json().catch(() => ({}));
    throw new SarvamError(FRIENDLY[res.status] || body?.error?.message || `Sarvam returned an error (${res.status}).`, res.status);
  }

  return {
    /** One clip of up to 30 seconds. Longer rambles are cut into clips in the browser. */
    async transcribe(audio, contentType, language = 'unknown') {
      const type = contentType.split(';')[0];
      const ext = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/wav': 'wav', 'audio/mpeg': 'mp3' }[type] || 'webm';
      const form = new FormData();
      form.append('file', new Blob([audio], { type }), `clip.${ext}`);
      form.append('model', 'saaras:v4');
      form.append('mode', 'codemix');
      form.append('language_code', language);
      return (await call('/speech-to-text', { method: 'POST', body: form })).transcript || '';
    },

    async chat({ messages, tools, tool_choice, schema, effort = 'low', max_tokens = 6000, temperature = 0.2 }) {
      const body = { model: 'sarvam-105b', messages, max_tokens, temperature, reasoning_effort: effort };
      if (tools) Object.assign(body, { tools, tool_choice: tool_choice || 'auto', parallel_tool_calls: false });
      if (schema) body.response_format = { type: 'json_schema', json_schema: { name: 'result', strict: true, schema } };
      const out = await call('/v2/chat/completions', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const choice = out.choices?.[0];
      if (!choice) throw new SarvamError('Sarvam returned an empty answer.', 200);
      if (choice.finish_reason === 'length') throw new SarvamError('The answer was cut off. Try again, or use a shorter input.', 200, 'length');
      return choice.message;
    },

    /** Returns WAV bytes. */
    async speak(text) {
      const out = await call('/text-to-speech', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ text: text.slice(0, 2500), language_code: ttsLanguage, model: 'bulbul:v4-flash', speaker: ttsSpeaker }),
      });
      if (!out.audios?.length) throw new SarvamError('Sarvam returned no audio.', 200);
      return Buffer.from(out.audios[0], 'base64');
    },
  };
}
