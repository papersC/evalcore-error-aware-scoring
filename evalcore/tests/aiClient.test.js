// The client of the AI service, with a fake fetch (no internet and no key are needed).
const http = require('http');
const { askWithImages, askText, settingsFrom, parseJson, cleanImages, AI, MESSAGES } = require('../src/services/aiClient');

const KEY = 'test-key-0123456789abcdef';
const IMAGE = { label: 'desktop', mimeType: 'image/jpeg', data: Buffer.from('fake picture').toString('base64') };
const JSON_TEXT = JSON.stringify({ criteria: { A6: { score: 4 } } });

// A fake fetch that remembers the requests and answers with the given [status, body] one after the other.
function fakeFetch(...answers) {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) });
    const [status, body] = answers[Math.min(calls.length - 1, answers.length - 1)];
    return { status, ok: status >= 200 && status < 300, text: async () => (typeof body === 'string' ? body : JSON.stringify(body)) };
  };
  fetchFn.calls = calls;
  return fetchFn;
}
const geminiOk = (text = JSON_TEXT) => [200, { candidates: [{ finishReason: 'STOP', content: { parts: [{ text }] } }], usageMetadata: { promptTokenCount: 1500, candidatesTokenCount: 80 } }];
const openaiOk = (text = JSON_TEXT) => [200, { choices: [{ message: { content: text } }], usage: { prompt_tokens: 1200, completion_tokens: 70 } }];
const ask = (extra = {}) => askWithImages({ prompt: 'Look at this.', images: [IMAGE], apiKey: KEY, sleep: async () => {}, env: {}, ...extra });

describe('settingsFrom', () => {
  test('uses gemini and a default model when only a key is given', () => {
    expect(settingsFrom({ apiKey: KEY, env: {} })).toEqual({ provider: 'gemini', model: AI.geminiDefaultModel, apiKey: KEY, baseUrl: null });
  });

  test('reads the settings of the .env file, and GEMINI_API_KEY as a second name for the key', () => {
    expect(settingsFrom({ env: { AI_PROVIDER: 'Gemini', AI_MODEL: 'my-model', GEMINI_API_KEY: ' k1 ' } })).toMatchObject({ provider: 'gemini', model: 'my-model', apiKey: 'k1' });
    expect(settingsFrom({ env: { AI_API_KEY: 'a', GEMINI_API_KEY: 'b' } }).apiKey).toBe('a');
    expect(settingsFrom({ env: { AI_PROVIDER: 'openai', AI_MODEL: 'm', AI_API_KEY: 'a', GEMINI_API_KEY: 'b' } }).apiKey).toBe('a');
    expect(settingsFrom({ env: { AI_PROVIDER: 'openai', AI_MODEL: 'm', GEMINI_API_KEY: 'b' } })).toEqual({ error: 'no-key' });
  });

  test('options win over the .env file', () => {
    expect(settingsFrom({ provider: 'gemini', model: 'x', apiKey: 'o', env: { AI_PROVIDER: 'openai', AI_MODEL: 'y', AI_API_KEY: 'e' } })).toMatchObject({ provider: 'gemini', model: 'x', apiKey: 'o' });
  });

  test('a missing key is reported', () => {
    expect(settingsFrom({ env: {} })).toEqual({ error: 'no-key' });
    expect(settingsFrom({ apiKey: '   ', env: {} })).toEqual({ error: 'no-key' });
  });

  test.each([['other'], ['']])('an unknown provider %p is refused', (provider) => {
    expect(settingsFrom({ provider, apiKey: KEY, env: {} })).toEqual({ error: 'bad-config' });
  });

  test.each([['bad model!'], ['a b'], ['x'.repeat(101)], ['../x?y']])('the model name %p is refused', (model) => {
    expect(settingsFrom({ model, apiKey: KEY, env: {} })).toEqual({ error: 'bad-config' });
  });

  test('the openai kind needs a model, and has a default address', () => {
    expect(settingsFrom({ provider: 'openai', apiKey: KEY, env: {} })).toEqual({ error: 'bad-config' });
    expect(settingsFrom({ provider: 'openai', model: 'm', apiKey: KEY, env: {} })).toMatchObject({ baseUrl: 'https://api.openai.com/v1' });
  });

  test.each([
    ['http://example.com/v1'], ['ftp://x.test'], ['https://user:pass@x.test/v1'], ['https://x.test/v1?key=1'], ['https://x.test/v1#a'], ['not a url'],
  ])('the address %p is refused, so the key is never sent in the open or in the address', (baseUrl) => {
    expect(settingsFrom({ provider: 'openai', model: 'm', apiKey: KEY, baseUrl, env: {} })).toEqual({ error: 'bad-config' });
  });

  test('a service on this computer may use plain http and needs no key', () => {
    expect(settingsFrom({ provider: 'openai', model: 'qwen3-vl:8b', baseUrl: 'http://localhost:11434/v1/', env: {} })).toEqual({ provider: 'openai', model: 'qwen3-vl:8b', apiKey: '', baseUrl: 'http://localhost:11434/v1' });
  });

  test('a service that is not on this computer needs a key', () => {
    expect(settingsFrom({ provider: 'openai', model: 'm', baseUrl: 'https://api.groq.com/openai/v1', env: {} })).toEqual({ error: 'no-key' });
  });
});

describe('cleanImages', () => {
  test('accepts pictures and keeps only the type and the data', () => {
    expect(cleanImages([{ ...IMAGE, extra: 'x' }], 4, 1000)).toEqual([{ mimeType: 'image/jpeg', data: IMAGE.data }]);
  });

  test.each([
    [undefined], [[]], ['text'], [[null]], [[{ mimeType: 'image/svg+xml', data: 'AAAA' }]], [[{ mimeType: 'image/png', data: '' }]],
    [[{ mimeType: 'image/png', data: 'not base64 !!' }]], [[{ mimeType: 'image/png', data: 5 }]],
  ])('refuses %j', (value) => {
    expect(cleanImages(value, 4, 1000)).toBeNull();
  });

  test('refuses too many pictures and too big pictures', () => {
    expect(cleanImages([IMAGE, IMAGE, IMAGE], 2, 1000)).toBeNull();
    expect(cleanImages([{ mimeType: 'image/png', data: 'A'.repeat(2000) }], 4, 100)).toBeNull();
  });
});

describe('parseJson', () => {
  test.each([
    ['{"a":1}', { a: 1 }], ['  {"a":1}  ', { a: 1 }], ['```json\n{"a":1}\n```', { a: 1 }], ['```\n{"a":1}\n```', { a: 1 }],
  ])('reads %p', (text, expected) => {
    expect(parseJson(text)).toEqual(expected);
  });

  test.each([['not json'], ['[1,2]'], ['"text"'], ['null'], [''], [undefined], [5], ['{"a":']])('gives null for %p', (text) => {
    expect(parseJson(text)).toBeNull();
  });
});

describe('askWithImages with gemini', () => {
  test('sends the key in a header, the pictures inline, and a temperature of 0, and reads the answer', async () => {
    const fetchFn = fakeFetch(geminiOk());
    const answer = await ask({ fetchFn, model: 'gemini-test' });
    expect(answer).toEqual({ ok: true, text: JSON_TEXT, json: { criteria: { A6: { score: 4 } } }, provider: 'gemini', model: 'gemini-test', usage: { inputTokens: 1500, outputTokens: 80 } });
    const call = fetchFn.calls[0];
    expect(call.url).toBe('https://generativelanguage.googleapis.com/v1beta/models/gemini-test:generateContent');
    expect(call.init.headers['x-goog-api-key']).toBe(KEY);
    expect(call.url).not.toContain(KEY);
    expect(call.init.body).not.toContain(KEY);
    expect(call.body.generationConfig).toMatchObject({ temperature: 0, responseMimeType: 'application/json', maxOutputTokens: AI.maxOutputTokens });
    expect(call.body.contents[0].parts).toEqual([{ text: 'Look at this.' }, { inline_data: { mime_type: 'image/jpeg', data: IMAGE.data } }]);
  });

  test('leaves out the thinking parts of the answer', async () => {
    const body = [200, { candidates: [{ content: { parts: [{ text: 'thinking...', thought: true }, { text: JSON_TEXT }] } }] }];
    expect((await ask({ fetchFn: fakeFetch(body) })).text).toBe(JSON_TEXT);
  });

  test('an answer that is not JSON still gives the text, with json null', async () => {
    const answer = await ask({ fetchFn: fakeFetch(geminiOk('just words')) });
    expect(answer).toMatchObject({ ok: true, text: 'just words', json: null });
  });

  test.each([
    ['no candidates', [200, { candidates: [] }], 'bad-answer'],
    ['an empty text', [200, { candidates: [{ content: { parts: [{ text: '  ' }] } }] }], 'bad-answer'],
    ['a body that is not JSON', [200, 'oops'], 'bad-answer'],
    ['a blocked request', [200, { promptFeedback: { blockReason: 'SAFETY' } }], 'blocked'],
    ['a blocked answer', [200, { candidates: [{ finishReason: 'SAFETY' }] }], 'blocked'],
    ['status 401', [401, {}], 'key-refused'],
    ['status 403', [403, { error: { message: 'no' } }], 'key-refused'],
    ['status 400 with a bad key', [400, { error: { message: 'API key not valid. Please pass a valid API key.' } }], 'key-refused'],
    ['status 400 for another reason', [400, { error: { message: 'bad request' } }], 'error'],
    ['status 429', [429, {}], 'limit'],
    ['status 404', [404, {}], 'error'],
    ['status 500', [500, {}], 'error'],
  ])('%s gives "%s"', async (label, answer, reason) => {
    expect(await ask({ fetchFn: fakeFetch(answer) })).toEqual({ ok: false, reason, message: MESSAGES[reason] });
  });

  test('a busy service is tried once more, and the second answer is used', async () => {
    const sleeps = [];
    const fetchFn = fakeFetch([429, {}], geminiOk());
    const answer = await ask({ fetchFn, sleep: async (ms) => sleeps.push(ms) });
    expect(answer.ok).toBe(true);
    expect(fetchFn.calls).toHaveLength(2);
    expect(sleeps).toEqual([AI.retryWaitMs]);
  });

  test('a service that stays busy gives "limit" after two tries, and never more', async () => {
    const fetchFn = fakeFetch([429, {}]);
    expect(await ask({ fetchFn })).toMatchObject({ ok: false, reason: 'limit' });
    expect(fetchFn.calls).toHaveLength(2);
  });

  test('a temporary problem (503) is tried once more, but a refused key is not', async () => {
    const fetchFn = fakeFetch([503, {}], geminiOk());
    expect((await ask({ fetchFn })).ok).toBe(true);
    const refused = fakeFetch([401, {}], geminiOk());
    expect(await ask({ fetchFn: refused })).toMatchObject({ reason: 'key-refused' });
    expect(refused.calls).toHaveLength(1);
  });

  test('an answer that is too big is not read', async () => {
    const fetchFn = fakeFetch(geminiOk('x'.repeat(500)));
    expect(await ask({ fetchFn, limits: { maxBodyChars: 100 } })).toMatchObject({ ok: false, reason: 'bad-answer' });
  });

  test('a network error gives "error" and a time limit gives "timeout"', async () => {
    expect(await ask({ fetchFn: async () => { throw new Error('boom'); } })).toMatchObject({ ok: false, reason: 'error' });
    const timeoutError = Object.assign(new Error('t'), { name: 'TimeoutError' });
    expect(await ask({ fetchFn: async () => { throw timeoutError; } })).toMatchObject({ ok: false, reason: 'timeout' });
  });

  test('a service that never answers gives "timeout" quickly', async () => {
    const server = http.createServer(() => {});
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const started = Date.now();
      const answer = await ask({ provider: 'openai', model: 'm', baseUrl: `http://127.0.0.1:${server.address().port}/v1`, timeoutMs: 200 });
      expect(answer).toMatchObject({ ok: false, reason: 'timeout' });
      expect(Date.now() - started).toBeLessThan(2000);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });

  test('stops before any request when the settings or the input are not good', async () => {
    const fetchFn = fakeFetch(geminiOk());
    expect(await askWithImages({ prompt: 'x', images: [IMAGE], env: {}, fetchFn })).toMatchObject({ reason: 'no-key' });
    expect(await ask({ provider: 'other', fetchFn })).toMatchObject({ reason: 'bad-config' });
    expect(await ask({ prompt: '', fetchFn })).toMatchObject({ reason: 'bad-input' });
    expect(await ask({ prompt: 'x'.repeat(AI.maxPromptChars + 1), fetchFn })).toMatchObject({ reason: 'bad-input' });
    expect(await ask({ images: [], fetchFn })).toMatchObject({ reason: 'bad-input' });
    expect(fetchFn.calls).toHaveLength(0);
  });

  test('the messages never contain the key or text of the service', async () => {
    const answer = await ask({ fetchFn: fakeFetch([400, { error: { message: `API key not valid ${KEY}` } }]) });
    expect(JSON.stringify(answer)).not.toContain(KEY);
    const noKey = await askWithImages({ prompt: 'x', images: [IMAGE], env: {} });
    expect(noKey.message).toBe(MESSAGES['no-key']);
  });

  test('never throws, even for strange input', async () => {
    for (const value of [undefined, null, {}, { prompt: 5 }, { images: 'x' }]) {
      // eslint-disable-next-line no-await-in-loop
      const answer = await askWithImages(value || undefined);
      expect(answer.ok).toBe(false);
    }
    expect(await ask({ fetchFn: () => { throw new Error('sync'); } })).toMatchObject({ ok: false, reason: 'error' });
  });
});

describe('askWithImages with the openai kind (OpenAI, Groq, Ollama)', () => {
  const options = (fetchFn, extra = {}) => ({ fetchFn, provider: 'openai', model: 'vision-model', baseUrl: 'https://api.groq.com/openai/v1', ...extra });

  test('sends the key as a bearer header, the pictures as data addresses, and reads the answer', async () => {
    const fetchFn = fakeFetch(openaiOk());
    const answer = await ask(options(fetchFn));
    expect(answer).toMatchObject({ ok: true, json: { criteria: { A6: { score: 4 } } }, provider: 'openai', model: 'vision-model', usage: { inputTokens: 1200, outputTokens: 70 } });
    const call = fetchFn.calls[0];
    expect(call.url).toBe('https://api.groq.com/openai/v1/chat/completions');
    expect(call.init.headers.Authorization).toBe(`Bearer ${KEY}`);
    expect(call.url).not.toContain(KEY);
    expect(call.body).toMatchObject({ model: 'vision-model', temperature: 0, response_format: { type: 'json_object' } });
    expect(call.body.messages[0].content).toEqual([{ type: 'text', text: 'Look at this.' }, { type: 'image_url', image_url: { url: `data:image/jpeg;base64,${IMAGE.data}` } }]);
  });

  test('a service on this computer is called without a key', async () => {
    const fetchFn = fakeFetch(openaiOk());
    const answer = await askWithImages({ prompt: 'x', images: [IMAGE], fetchFn, provider: 'openai', model: 'qwen3-vl:8b', baseUrl: 'http://localhost:11434/v1', env: {} });
    expect(answer.ok).toBe(true);
    expect(fetchFn.calls[0].init.headers.Authorization).toBeUndefined();
  });

  test.each([
    ['no choices', [200, { choices: [] }], 'bad-answer'],
    ['an empty answer', [200, { choices: [{ message: { content: '' } }] }], 'bad-answer'],
    ['an answer that is not text', [200, { choices: [{ message: { content: [1] } }] }], 'bad-answer'],
    ['status 401', [401, {}], 'key-refused'],
    ['status 429', [429, {}], 'limit'],
  ])('%s gives "%s"', async (label, answer, reason) => {
    expect(await ask(options(fakeFetch(answer)))).toMatchObject({ ok: false, reason });
  });
});

describe('askText (no pictures)', () => {
  test('sends only the text, for gemini and for openai', async () => {
    const g = fakeFetch(geminiOk());
    const gr = await askText({ prompt: 'Read this policy.', apiKey: KEY, env: {}, fetchFn: g });
    expect(gr.ok).toBe(true);
    expect(g.calls[0].body.contents[0].parts).toEqual([{ text: 'Read this policy.' }]);
    const o = fakeFetch(openaiOk());
    const or = await askText({ prompt: 'Read this policy.', provider: 'openai', model: 'm', baseUrl: 'https://api.example.test/v1', apiKey: KEY, env: {}, fetchFn: o });
    expect(or.ok).toBe(true);
    expect(o.calls[0].body.messages[0].content).toEqual([{ type: 'text', text: 'Read this policy.' }]);
  });
  test('an empty prompt or a prompt that is too long is refused without a request', async () => {
    const f = fakeFetch(geminiOk());
    expect(await askText({ prompt: '', apiKey: KEY, env: {}, fetchFn: f })).toMatchObject({ ok: false, reason: 'bad-input' });
    expect(await askText({ prompt: 'x'.repeat(AI.maxPromptChars + 1), apiKey: KEY, env: {}, fetchFn: f })).toMatchObject({ reason: 'bad-input' });
    expect(f.calls).toHaveLength(0);
  });
  test('a longer limit can be given, and no key gives the no-key message', async () => {
    const f = fakeFetch(geminiOk());
    expect((await askText({ prompt: 'x'.repeat(AI.maxPromptChars + 5), limits: { maxPromptChars: AI.maxPromptChars + 10 }, apiKey: KEY, env: {}, fetchFn: f })).ok).toBe(true);
    expect(await askText({ prompt: 'hi', env: {}, fetchFn: f })).toMatchObject({ reason: 'no-key', message: MESSAGES['no-key'] });
  });
  test('askWithImages still needs pictures', async () => {
    expect(await askWithImages({ prompt: 'hi', apiKey: KEY, env: {}, fetchFn: fakeFetch(geminiOk()), images: [] })).toMatchObject({ reason: 'bad-input' });
  });
});
