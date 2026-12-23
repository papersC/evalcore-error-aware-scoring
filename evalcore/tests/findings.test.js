const { findingFor, meaningOf } = require('../src/report/findings');
const { RECOMMENDATIONS } = require('../src/report/recommendations');
const { CRITERIA, DIMENSIONS } = require('../src/report/criteriaInfo');

const find = (code, score, value, details = {}, note = null) => findingFor({ code, score, value, details, note });

describe('findingFor: the criteria with a measured percentage', () => {
  test('A1 says how many images lack a text alternative, in words', () => {
    expect(find('A1', 4, 95)).toBe('Only 95% of the images have a valid text alternative, so visitors who use a screen reader receive no description of the other 5%.');
    expect(find('A1', 3, 66.66)).toContain('Only 66.7% of the images');
    expect(find('A1', 3, 66.66)).toContain('the other 33.3%');
    expect(find('A1', 5, 100)).toBe('Every image has a valid text alternative.');
  });

  test('A2 to A5 explain the consequence for the visitor', () => {
    expect(find('A2', 3, 80)).toContain('hard to read, particularly for people with low vision');
    expect(find('A3', 2, 55)).toContain('cannot be reached with the Tab key');
    expect(find('A4', 4, 92)).toContain('wrong language or direction');
    expect(find('A5', 1, 20)).toContain('screen readers cannot tell visitors what the remaining elements do');
  });
});

describe('findingFor: the criteria judged on a written scale (A6 to A10)', () => {
  test('the description of the level that was reached is the finding, never "AI rubric level"', () => {
    const sentence = find('A6', 3, 3, {});
    expect(sentence).toBe('Some actions have feedback, but the key important actions are still missing it.');
    expect(sentence).not.toMatch(/rubric|level/i);
  });

  test('the specific reason of the assessment is added after it', () => {
    expect(find('A7', 2, 2, { reason: 'The English menu has a link that the Arabic menu lacks' })).toBe(
      'Major inconsistencies exist, including broken links or missing elements in one language version. In detail: The English menu has a link that the Arabic menu lacks.'
    );
  });

  test('a fully met criterion shows only the description of the best level', () => {
    expect(find('A9', 5, 5, { reason: 'Some reason' })).toBe('No auto-advancing sliders exist, or all sliders have clear pause and stop controls.');
  });

  test('every level of every scale criterion has a description', () => {
    for (const code of ['A6', 'A7', 'A8', 'A9', 'A10', 'A20']) for (let score = 0; score <= 5; score += 1) expect(meaningOf(code, score).length).toBeGreaterThan(10);
  });
});

describe('findingFor: the speed criteria', () => {
  test('A11 gives the time and the good range, without naming any company', () => {
    expect(find('A11', 2, 5.1)).toBe('The main content took 5.1 seconds to appear. A good result is 2.5 seconds or less; with a longer wait, many visitors leave before the page is ready.');
    expect(find('A11', 5, 1.9)).toContain('within the good range of 2.5 seconds');
  });

  test('A12 and A13 explain what the number means', () => {
    expect(find('A12', 1, 0.2346)).toContain('layout shift score 0.235, where 0.1 or less is good');
    expect(find('A13', 2, 350, { measurement: {} })).toContain('The page took 350 ms to react to a tap or a click.');
    expect(find('A13', 1, 5000, { measurement: { lowerBound: true } })).toContain('5000 ms or more');
    expect(find('A13', 2, 350, { measurement: { source: 'field' } })).toContain('as experienced by real visitors');
  });

  test('A14 names the mobile checks that did not pass', () => {
    expect(find('A14', 3, 3, {}, 'Not passed: Text size, Tap targets.')).toBe('Only 3 of the 5 mobile checks passed (not passed: Text size, Tap targets), so the page is harder to use on a phone.');
    expect(find('A14', 4, 4)).toBe('Only 4 of the 5 mobile checks passed, so the page is harder to use on a phone.');
  });

  test('A15 gives the size and the target', () => {
    expect(find('A15', 1, 3.549)).toBe('The page weighs 3.55 MB. Heavy pages load slowly, particularly on mobile connections; a light page weighs less than 0.5 MB.');
  });

  test('nothing is said when the number is missing', () => {
    for (const code of ['A1', 'A11', 'A12', 'A13', 'A15']) expect(find(code, 2, null)).toBe('');
  });
});

describe('findingFor: the security criteria', () => {
  test('A16 names the failing checks', () => {
    expect(find('A16', 0, null)).toContain('does not offer a secure HTTPS connection');
    expect(find('A16', 1, null)).toContain('certificate is not valid');
    const checks = { expiry: { passed: false, title: 'The certificate does not expire soon' }, redirect: { passed: false, title: 'HTTP is redirected to HTTPS' }, https: { passed: true, title: 'HTTPS works' } };
    expect(find('A16', 2, null, { measurement: { checks } })).toBe('The HTTPS connection is valid, but the following checks failed: The certificate does not expire soon and HTTP is redirected to HTTPS.');
  });

  test('A17 lists the missing headers and counts the six', () => {
    const measurement = { checks: { csp: { passed: false, title: 'Content-Security-Policy' }, xfo: { passed: true, title: 'X-Frame-Options' } }, extras: { referrer: { passed: false, title: 'Referrer-Policy' }, permissions: { passed: true, title: 'Permissions-Policy' } } };
    expect(find('A17', 3, 2, { measurement })).toBe('Only 4 of the 6 recommended security headers are present or correctly configured. The following are missing or incorrect: Content-Security-Policy and Referrer-Policy.');
    expect(find('A17', 5, 6)).toBe('All six recommended security headers are present.');
  });

  test('A18 and A19 explain the danger', () => {
    expect(find('A18', 0, 2)).toContain('2 cross-site scripting or SQL injection problems were found');
    expect(find('A18', 0, 1)).toContain('1 cross-site scripting or SQL injection problem was found');
    expect(find('A19', 3, 1, { measurement: { total: 3 } })).toBe('Only 1 of 3 cookies carry all three protections (Secure, HttpOnly and SameSite), so the others can be intercepted or misused.');
  });

  test('A20 says what is missing in each language', () => {
    const languages = { en: { keyMissing: ['rights', 'retention'], minorMissing: ['changes'] } };
    expect(find('A20', 2, 2, { measurement: { languages } })).toBe(
      'There is a privacy policy, but it lacks important sections such as data collection, use, or the right to delete. A privacy policy was found only in English. The English policy does not cover the right to delete data, how long the data is kept and how changes to the policy are announced.'
    );
  });
});

describe('findingFor: careless input', () => {
  test('returns an empty text for a missing score, an unknown code or damaged details', () => {
    expect(find('A1', null, 50)).toBe('');
    expect(find('A99', 2, 50)).toBe('');
    expect(find('A17', 3, 2, { measurement: 'broken' })).toContain('Not all of the 6');
    expect(findingFor({ code: 'A1', score: 2, value: 50, details: null })).toContain('Only 50%');
    expect(findingFor({ code: 'A16', score: 2, value: null, details: { measurement: { checks: [1, 2] } } })).toContain('shows weaknesses');
  });
});

describe('the wording of the report data', () => {
  test('no text names a company as the authority for a threshold', () => {
    const all = JSON.stringify([RECOMMENDATIONS, CRITERIA, DIMENSIONS]);
    expect(all).not.toMatch(/Google recommends/i);
  });

  test('every recommendation has a title, a reason, steps and references', () => {
    for (const code of Object.keys(RECOMMENDATIONS)) {
      const item = RECOMMENDATIONS[code];
      expect(item.title.length).toBeGreaterThan(10);
      expect(item.why.length).toBeGreaterThan(40);
      expect(item.steps.length).toBeGreaterThan(0);
      expect(item.references.length).toBeGreaterThan(0);
    }
  });
});
