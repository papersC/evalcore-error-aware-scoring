const { parseArgs, formatFound, formatResult } = require('../src/browser/checkPrivacy');
const { analyzePrivacy, KEYS, MINORS } = require('../src/modules/privacyMeasures');

describe('parseArgs', () => {
  test('address only', () => expect(parseArgs(['https://a.test'])).toEqual({ input: 'https://a.test', noAi: false, jsonFile: null }));
  test('options', () => expect(parseArgs(['https://a.test', '--no-ai', '--json', 'r.json'])).toMatchObject({ noAi: true, jsonFile: 'r.json' }));
  test.each([[[], /missing/], [['a', 'b'], /one address/], [['a', '--x'], /Unknown/], [['a', '--json'], /needs a file/], [['a', '--json', '--no-ai'], /needs a file/]])('%j', (args, message) => expect(parseArgs(args).error).toMatch(message));
});

const sections = (mk = []) => Object.fromEntries([...KEYS, ...MINORS].map((n) => [n, { present: !mk.includes(n), quote: 'q' }]));
const result = analyzePrivacy({ ok: true, linkOnPage: true, inFooter: true, opened: 2, failures: [], ai: { provider: 'gemini', model: 'm' }, analyses: [{ url: 'https://a.test/en', language: 'en', chars: 100, truncated: false, isPolicy: true, sections: sections(['rights']) }, { url: 'https://a.test/ar', language: 'ar', chars: 100, truncated: false, isPolicy: true, sections: sections() }] });

test('formatFound shows the link, the counts and each policy', () => {
  const text = formatFound({ ok: true, linkOnPage: true, inFooter: true, candidates: 2, opened: 2, skipped: 0, policies: [{ language: 'en', url: 'https://a.test/en', chars: 100, truncated: true }] });
  expect(text).toContain('a link was found (in the footer)');
  expect(text).toContain('English: https://a.test/en (100 characters, cut)');
  expect(formatFound({ ok: true, linkOnPage: false, inFooter: false, candidates: 0, opened: 0, skipped: 0, policies: [] })).toContain('no link to a privacy policy');
  expect(formatFound({ ok: false, message: 'Nope.' })).toBe('Policy search: failed (Nope.)');
});

test('formatResult shows the level, the missing sections and the provider', () => {
  const text = formatResult(result);
  expect(text).toContain('A20: 3 of 5 (privacy policy level)');
  expect(text).toMatch(/MISSING rights:/);
  expect(text).toMatch(/yes\s+collection:/);
  expect(text).toContain('Provider: gemini, model: m');
  expect(formatResult(analyzePrivacy({ ok: false, message: 'Not allowed.' }))).toBe('A20: not measured (Not allowed.)');
});
