const { checkPrivacy } = require('../src/services/privacyChecker');
const { KEYS, MINORS } = require('../src/modules/privacyMeasures');
const aiClient = require('../src/services/aiClient');

const url = new URL('https://a.test/');
const policy = (language, text = `policy text ${language}`) => ({ url: `https://a.test/${language}`, language, chars: text.length, truncated: false, text });
const read = (policies, extra = {}) => jest.fn(async () => ({ ok: true, finalUrl: 'https://a.test/', linkOnPage: policies.length > 0, inFooter: true, candidates: policies.length, opened: policies.length, skipped: 0, policies, ...extra }));
const good = { ok: true, text: '{}', json: { isPrivacyPolicy: true, sections: Object.fromEntries([...KEYS, ...MINORS].map((n) => [n, { present: true, quote: 'q' }])) } };
const fakeAi = (askText, settings = { provider: 'gemini', model: 'm', apiKey: 'k' }) => ({ settingsFrom: jest.fn(() => settings), askText, MESSAGES: aiClient.MESSAGES });

test('no policy: the AI is not used and no key is needed', async () => {
  const ask = jest.fn();
  const ai = fakeAi(ask, { error: 'no-key' });
  const out = await checkPrivacy(url, { reader: read([], { linkOnPage: false }), ai });
  expect(out).toMatchObject({ ok: true, linkOnPage: false, analyses: [], failures: [] });
  expect(ask).not.toHaveBeenCalled();
  expect(ai.settingsFrom).not.toHaveBeenCalled();
});

test('each policy text is sent as a question, and the answers are collected', async () => {
  const ask = jest.fn(async () => good);
  const out = await checkPrivacy(url, { reader: read([policy('en', 'ENGLISH TEXT'), policy('ar', 'ARABIC TEXT')]), ai: fakeAi(ask) });
  expect(ask).toHaveBeenCalledTimes(2);
  expect(ask.mock.calls[0][0].prompt).toContain('ENGLISH TEXT');
  expect(ask.mock.calls[1][0].prompt).toContain('ARABIC TEXT');
  expect(ask.mock.calls[0][0].limits.maxPromptChars).toBe(70000);
  expect(out.analyses.map((a) => a.language)).toEqual(['en', 'ar']);
  expect(out.analyses[0]).toMatchObject({ isPolicy: true, url: 'https://a.test/en' });
  expect(out.ai).toEqual({ provider: 'gemini', model: 'm' });
});

test('no key: the policy is found but not read, with the no-key message', async () => {
  const ask = jest.fn();
  const out = await checkPrivacy(url, { reader: read([policy('en')]), ai: fakeAi(ask, { error: 'no-key' }) });
  expect(ask).not.toHaveBeenCalled();
  expect(out.analyses).toEqual([]);
  expect(out.failures).toEqual([aiClient.MESSAGES['no-key']]);
});

test('an AI failure is recorded and the next policy is still tried', async () => {
  const answers = [{ ok: false, reason: 'timeout', message: aiClient.MESSAGES.timeout }, good];
  const ask = jest.fn(async () => answers.shift());
  const out = await checkPrivacy(url, { reader: read([policy('en'), policy('ar')]), ai: fakeAi(ask) });
  expect(out.failures).toEqual([aiClient.MESSAGES.timeout]);
  expect(out.analyses.map((a) => a.language)).toEqual(['ar']);
});

test('a refused key stops the other questions', async () => {
  const ask = jest.fn(async () => ({ ok: false, reason: 'key-refused', message: aiClient.MESSAGES['key-refused'] }));
  const out = await checkPrivacy(url, { reader: read([policy('en'), policy('ar')]), ai: fakeAi(ask) });
  expect(ask).toHaveBeenCalledTimes(1);
  expect(out.failures).toHaveLength(1);
});

test('an answer with the wrong shape is a failure', async () => {
  const ask = jest.fn(async () => ({ ok: true, text: 'x', json: { nothing: true } }));
  const out = await checkPrivacy(url, { reader: read([policy('en')]), ai: fakeAi(ask) });
  expect(out.analyses).toEqual([]);
  expect(out.failures).toEqual([aiClient.MESSAGES['bad-answer']]);
});

test('at most four policies are sent', async () => {
  const ask = jest.fn(async () => good);
  await checkPrivacy(url, { reader: read(['en', 'ar', 'en', 'ar', 'en'].map((l) => policy(l))), ai: fakeAi(ask) });
  expect(ask).toHaveBeenCalledTimes(4);
});

test('a failed read gives its message; a throwing reader gives the safe message', async () => {
  expect(await checkPrivacy(url, { reader: async () => ({ ok: false, message: 'This address is not allowed.' }), ai: fakeAi(jest.fn()) })).toEqual({ ok: false, reason: 'error', message: 'This address is not allowed.' });
  expect(await checkPrivacy(url, { reader: async () => { throw new Error('secret'); }, ai: fakeAi(jest.fn()) })).toEqual({ ok: false, reason: 'error', message: 'The privacy policy check could not be completed.' });
});

test('the key never appears in the outcome', async () => {
  const ask = jest.fn(async () => good);
  const out = await checkPrivacy(url, { reader: read([policy('en')]), ai: fakeAi(ask, { provider: 'gemini', model: 'm', apiKey: 'SECRET-KEY-9' }) });
  expect(JSON.stringify(out)).not.toContain('SECRET-KEY-9');
});

test('the code checks the AI: a yes whose quote is not in the text becomes no', async () => {
  const answer = { ok: true, text: '{}', json: { isPrivacyPolicy: true, sections: Object.fromEntries([...KEYS, ...MINORS].map((n) => [n, { present: true, quote: n === 'collection' ? 'we collect your email address' : 'invented words that are not there' }])) } };
  const ask = jest.fn(async () => answer);
  const out = await checkPrivacy(url, { reader: read([policy('en', 'Intro. We collect your email address and your name.')]), ai: fakeAi(ask) });
  const sections = out.analyses[0].sections;
  expect(sections.collection.present).toBe(true);
  expect(sections.use).toEqual({ present: false, quote: '', rejected: 'quote-not-found' });
});