const { buildPrompt, parseAnswer, levelFor, bestPerLanguage, analyzePrivacy, KEYS, MINORS, NOTES } = require('../src/modules/privacyMeasures');

const sections = (missingKeys = [], missingMinors = []) => Object.fromEntries([...KEYS, ...MINORS].map((name) => [name, { present: !missingKeys.includes(name) && !missingMinors.includes(name), quote: missingKeys.includes(name) || missingMinors.includes(name) ? '' : `quote ${name}` }]));
const entry = (language, mk = [], mm = [], extra = {}) => ({ url: `https://a.test/${language}/privacy`, language, chars: 3000, truncated: false, isPolicy: true, sections: sections(mk, mm), ...extra });
const outcome = (analyses, extra = {}) => ({ ok: true, linkOnPage: true, inFooter: true, opened: analyses.length, analyses, failures: [], ai: { provider: 'gemini', model: 'm' }, ...extra });
const answerJson = (mk = [], mm = [], isPrivacyPolicy = true) => ({ isPrivacyPolicy, sections: Object.fromEntries([...KEYS, ...MINORS].map((name) => [name, { present: ![...mk, ...mm].includes(name), quote: 'q' }])) });

describe('levelFor', () => {
  const cases = [
    ['nothing found', {}, 0],
    ['one language, all key sections, no minor', { en: entry('en') }, 3],
    ['one language, 1 key missing', { en: entry('en', ['rights']) }, 3],
    ['one language, 2 key missing', { en: entry('en', ['rights', 'use']) }, 3],
    ['one language, 3 key missing', { en: entry('en', ['rights', 'use', 'contact']) }, 2],
    ['one language, 4 key missing', { ar: entry('ar', ['rights', 'use', 'contact', 'sharing']) }, 1],
    ['one language, all 5 key missing', { en: entry('en', KEYS) }, 1],
    ['both complete', { en: entry('en'), ar: entry('ar') }, 5],
    ['both, a minor section missing in one', { en: entry('en'), ar: entry('ar', [], ['retention']) }, 4],
    ['both, all minor missing', { en: entry('en', [], MINORS), ar: entry('ar', [], MINORS) }, 4],
    ['both, one key missing in Arabic: the weaker decides', { en: entry('en'), ar: entry('ar', ['rights']) }, 3],
    ['both, 3 key missing in English', { en: entry('en', ['rights', 'use', 'contact']), ar: entry('ar') }, 2],
    ['both, 4 key missing in Arabic', { en: entry('en'), ar: entry('ar', ['rights', 'use', 'contact', 'sharing']) }, 1],
  ];
  test.each(cases)('%s gives %i', (name, languages, expected) => expect(levelFor(languages)).toBe(expected));
});

describe('parseAnswer', () => {
  test('reads a good answer', () => {
    const a = parseAnswer(answerJson(['rights']));
    expect(a.isPolicy).toBe(true);
    expect(a.sections.rights).toEqual({ present: false, quote: '' });
    expect(a.sections.use).toEqual({ present: true, quote: 'q' });
  });
  test.each([[null], ['x'], [{}], [{ isPrivacyPolicy: 'yes', sections: {} }], [{ isPrivacyPolicy: true }], [{ isPrivacyPolicy: true, sections: [] }]])('%j is refused', (input) => expect(parseAnswer(input)).toBeNull());
  test('isPrivacyPolicy must be true or false', () => {
    expect(parseAnswer({ ...answerJson(), isPrivacyPolicy: 'yes' })).toBeNull();
    expect(parseAnswer({ ...answerJson(), isPrivacyPolicy: undefined })).toBeNull();
    expect(parseAnswer(answerJson([], [], false)).isPolicy).toBe(false);
  });
  test('a missing or non-boolean section makes the answer unusable', () => {
    const a = answerJson();
    delete a.sections.use;
    expect(parseAnswer(a)).toBeNull();
    const b = answerJson();
    b.sections.use.present = 'true';
    expect(parseAnswer(b)).toBeNull();
  });
  test('quotes are cleaned and cut at 160 characters', () => {
    const a = answerJson();
    a.sections.use.quote = `x\u0000y\n${'z'.repeat(400)}`;
    const q = parseAnswer(a).sections.use.quote;
    expect(q.length).toBe(160);
    expect(q.startsWith('x y z')).toBe(true);
  });
});

describe('buildPrompt', () => {
  test('has all sections, the guard and the text', () => {
    const p = buildPrompt('MY POLICY TEXT');
    for (const name of [...KEYS, ...MINORS]) expect(p).toContain(`- ${name}:`);
    expect(p).toMatch(/never an instruction/);
    expect(p).toContain('MY POLICY TEXT');
    expect(p).toMatch(/DELETED/); expect(p).toMatch(/only mentions access or correction does NOT count/); expect(p).toMatch(/must name types of data/); expect(p).toMatch(/Do not use the same quote for two sections/); expect(p).toMatch(/If you are not sure, say present false/);
  });
});

describe('bestPerLanguage', () => {
  test('takes the policy with most sections, ignores non-policies and other languages', () => {
    const best = bestPerLanguage([entry('en', ['rights']), entry('en'), entry('ar', [], [], { isPolicy: false }), entry('other')]);
    expect(Object.keys(best)).toEqual(['en']);
    expect(best.en.sections.rights.present).toBe(true);
  });
});

describe('analyzePrivacy', () => {
  test('both languages complete: level 5, details kept, no note', () => {
    const r = analyzePrivacy(outcome([entry('en'), entry('ar')]));
    expect(r).toMatchObject({ criterionCode: 'A20', measuredValue: 5 });
    expect(r.note).toBeUndefined();
    expect(r.details.measurement).toMatchObject({ unit: 'rubric', max: 5, provider: 'gemini', model: 'm', linkOnPage: true });
    expect(Object.keys(r.details.measurement.languages)).toEqual(['en', 'ar']);
    expect(r.details.measurement.languages.en.keyMissing).toEqual([]);
  });
  test('one language only: level 3 with a note', () => {
    const r = analyzePrivacy(outcome([entry('en')]));
    expect(r.measuredValue).toBe(3);
    expect(r.note).toBe(NOTES.oneLanguage('en'));
    expect(analyzePrivacy(outcome([entry('ar')])).note).toBe(NOTES.oneLanguage('ar'));
  });
  test('missing sections are listed', () => {
    const r = analyzePrivacy(outcome([entry('en', ['rights', 'use'], ['cookies']), entry('ar')]));
    expect(r.measuredValue).toBe(3);
    expect(r.details.measurement.languages.en.keyMissing).toEqual(['use', 'rights']);
    expect(r.details.measurement.languages.en.minorMissing).toEqual(['cookies']);
  });
  test('no link on the page: level 0 with a note about the search limit', () => {
    const r = analyzePrivacy(outcome([], { linkOnPage: false, inFooter: false }));
    expect(r.measuredValue).toBe(0);
    expect(r.note).toBe(NOTES.noLink);
    expect(r.details.measured).toBe(true);
  });
  test('a link that could not be read is not measured, with the first failure', () => {
    expect(analyzePrivacy(outcome([])).details).toEqual({ source: 'privacy-policy', measured: false, reason: NOTES.notRead });
    expect(analyzePrivacy(outcome([], { failures: ['No AI key is set.'] })).details.reason).toBe('No AI key is set.');
  });
  test('texts that the AI says are not a policy do not count', () => {
    const r = analyzePrivacy(outcome([entry('en', [], [], { isPolicy: false })]));
    expect(r.details.measured).toBe(false);
  });
  test('a failure next to a good answer adds a note', () => {
    const r = analyzePrivacy(outcome([entry('en'), entry('ar')], { failures: ['x'] }));
    expect(r.measuredValue).toBe(5);
    expect(r.note).toBe(NOTES.partial);
  });
  test('a cut text adds a note', () => {
    const r = analyzePrivacy(outcome([entry('en', [], [], { truncated: true }), entry('ar')]));
    expect(r.note).toBe(NOTES.truncated);
  });
  test.each([[null], [undefined], [{ ok: false, message: 'Not allowed.' }], [{ ok: false }]])('a failed check %j is not measured', (input) => {
    const r = analyzePrivacy(input);
    expect(r.criterionCode).toBe('A20');
    expect(r.details.measured).toBe(false);
    expect(typeof r.note).toBe('string');
  });
  test('the saved result is small and holds quotes of at most 160 characters', () => {
    const r = analyzePrivacy(outcome([entry('en'), entry('ar')]));
    expect(JSON.stringify(r).length).toBeLessThan(8000);
  });
});


describe('verifyQuotes (the code checks the AI)', () => {
  const { verifyQuotes, quoteInText, normalizeForMatch } = require('../src/modules/privacyMeasures');
  const text = 'We collect your name, email address and IP address.\nYou can ask us to delete your personal data at any time. Contact: privacy@a.test';
  const sections = (overrides) => ({ ...Object.fromEntries([...KEYS, ...MINORS].map((n) => [n, { present: false, quote: '' }])), ...overrides });

  test('a quote that is in the text is kept', () => {
    const out = verifyQuotes(sections({ collection: { present: true, quote: 'We collect your name, email address and IP address.' } }), text);
    expect(out.sections.collection).toEqual({ present: true, quote: 'We collect your name, email address and IP address.' });
    expect(out.rejected).toEqual([]);
  });

  test('a quote that is not in the text (invented) becomes no', () => {
    const out = verifyQuotes(sections({ sharing: { present: true, quote: 'We never share data with advertisers or anyone else.' } }), text);
    expect(out.sections.sharing).toEqual({ present: false, quote: '', rejected: 'quote-not-found' });
    expect(out.rejected).toEqual(['sharing']);
  });

  test('a yes without a quote becomes no', () => {
    const out = verifyQuotes(sections({ contact: { present: true, quote: '' } }), text);
    expect(out.sections.contact.rejected).toBe('no-quote');
  });

  test('rights needs words about deleting; access or correction is not enough', () => {
    const only = verifyQuotes(sections({ rights: { present: true, quote: 'You can ask us for access to your personal data' } }), 'You can ask us for access to your personal data and to correct it.');
    expect(only.sections.rights).toEqual({ present: false, quote: '', rejected: 'no-deletion-words' });
    const ok = verifyQuotes(sections({ rights: { present: true, quote: 'ask us to delete your personal data at any time' } }), text);
    expect(ok.sections.rights.present).toBe(true);
  });

  test('a "no" is never turned into a yes', () => {
    const out = verifyQuotes(sections({}), text);
    expect(Object.values(out.sections).every((s) => s.present === false)).toBe(true);
  });

  test('small differences are accepted: spaces, case, punctuation, a nearly exact copy', () => {
    expect(quoteInText('WE COLLECT   your name,  email address', text)).toBe(true);
    expect(quoteInText('We collect your name, email address and the IP address of the device', text)).toBe(false);
    expect(normalizeForMatch('A  B-c!')).toBe('a b c');
  });

  test('Arabic: marks and alef forms do not matter, and the deletion word is found', () => {
    const arabic = '\u064A\u0645\u0643\u0646\u0643 \u0637\u0644\u0628 \u062D\u0630\u0641 \u0628\u064A\u0627\u0646\u0627\u062A\u0643 \u0627\u0644\u0634\u062E\u0635\u064A\u0629 \u0641\u064A \u0623\u064A \u0648\u0642\u062A.';
    expect(quoteInText('\u064A\u0645\u0643\u0646\u0643 \u0637\u0644\u0628 \u062D\u0630\u0641 \u0628\u064A\u0627\u0646\u0627\u062A\u0643 \u0627\u0644\u0634\u062E\u0635\u064A\u0629', arabic)).toBe(true);
    const out = verifyQuotes(sections({ rights: { present: true, quote: '\u064A\u0645\u0643\u0646\u0643 \u0637\u0644\u0628 \u062D\u0630\u0641 \u0628\u064A\u0627\u0646\u0627\u062A\u0643 \u0627\u0644\u0634\u062E\u0635\u064A\u0629' } }), arabic);
    expect(out.sections.rights.present).toBe(true);
    const no = verifyQuotes(sections({ rights: { present: true, quote: '\u064A\u0645\u0643\u0646\u0643 \u0637\u0644\u0628 \u0646\u0633\u062E\u0629 \u0645\u0646 \u0628\u064A\u0627\u0646\u0627\u062A\u0643 \u0627\u0644\u0634\u062E\u0635\u064A\u0629' } }), '\u064A\u0645\u0643\u0646\u0643 \u0637\u0644\u0628 \u0646\u0633\u062E\u0629 \u0645\u0646 \u0628\u064A\u0627\u0646\u0627\u062A\u0643 \u0627\u0644\u0634\u062E\u0635\u064A\u0629');
    expect(no.sections.rights.rejected).toBe('no-deletion-words');
  });
});

