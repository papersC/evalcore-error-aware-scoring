// Tests for the text report of the manual comparison (no Chrome needed).
const { formatReport, toRows, parseArgs } = require('../src/modules/accessibilityReport');

const result = (code, extra = {}) => ({ criterionCode: code, details: { source: 'axe-core', measured: true, counts: { failed: 0, needsReview: 0, passed: 4 }, violations: [], incomplete: [] }, ...extra });

const results = [
  result('A1', {
    measuredValue: 50,
    note: '2 of 4 images have no alternative text.',
    details: {
      source: 'axe-core',
      measured: true,
      measurement: { unit: 'percent' },
      counts: { failed: 2, needsReview: 0, passed: 2 },
      violations: [{ id: 'image-alt', help: 'Images must have alternative text', nodeCount: 2, nodes: [{ target: ['img:nth-child(1)'], html: '<img src="a">', summary: 'x' }, { target: ['img:nth-child(2)'], html: '<img src="b">', summary: 'x' }] }],
      incomplete: [],
    },
  }),
  result('A2', { measuredValue: 100 }),
  {
    criterionCode: 'A3',
    note: 'The page has no interactive elements to test with the keyboard.',
    details: { source: 'keyboard-test', measured: true, measurement: { unit: 'percent', interactive: 0, reachable: 0, tested: 0, focusVisible: 0, trap: false, truncated: false, presses: 1 }, evidence: { trap: null, unreachable: [], noFocusIndicator: [] } },
  },
  { criterionCode: 'A4', note: 'We could not load this page.', details: { source: 'axe-core', measured: false, reason: 'We could not load this page.' } },
  result('A5', { measuredValue: 0 }),
];

describe('formatReport', () => {
  const text = formatReport({ url: 'https://example.com/', finalUrl: 'https://www.example.com/', results, seconds: 12.34 });

  test('shows the website, the final address and the time', () => {
    expect(text).toContain('Website:        https://example.com/');
    expect(text).toContain('Final address:  https://www.example.com/');
    expect(text).toContain('12.3 s');
  });

  test('shows one line for each criterion with the value and the note', () => {
    expect(text).toMatch(/A1\s+Alternative text for images\s+50%\s+2 of 4 images have no alternative text\./);
    expect(text).toMatch(/A2\s+Colour contrast\s+100%/);
    expect(text).toMatch(/A3\s+Keyboard navigation and focus\s+n\/a\s+The page has no interactive elements/);
    expect(text).toMatch(/A4\s+Language attributes\s+n\/a\s+We could not load this page\./);
  });

  test('shows the counts that the axe extension also shows', () => {
    expect(text).toContain('A1: failed 2, passed 2, needs review 0');
    expect(text).toContain('failed: image-alt = 2 elements');
  });

  test('shows the keyboard numbers for A3', () => {
    expect(text).toContain('interactive elements: 0, reached with Tab: 0');
    expect(text).toContain('keyboard trap: no');
  });

  test('shows the time of the keyboard test and how many elements were tested when the focus jumped', () => {
    const a3 = {
      criterionCode: 'A3',
      measuredValue: 90.9,
      details: { source: 'keyboard-test', measured: true, measurement: { unit: 'percent', interactive: 11, totalInteractive: 143, scattered: true, reachable: 11, tested: 11, focusVisible: 10, trap: false, truncated: true, presses: 12, setupMs: 1500, elapsedMs: 20100 } },
    };
    const out = formatReport({ url: 'u', results: [a3] });
    expect(out).toContain('time of the keyboard test: 20.1 s (finding the elements: 1.5 s), tested 11 of 143 elements');
  });

  test('shows the first elements as evidence', () => {
    expect(text).toContain('A1 - Images must have alternative text (2 elements)');
    expect(text).toContain('img:nth-child(1)  <img src="a">');
  });

  test('does not show the final address when it is the same', () => {
    expect(formatReport({ url: 'https://example.com/', finalUrl: 'https://example.com/', results: [] })).not.toContain('Final address');
  });

  test('says when there are no problems', () => {
    expect(formatReport({ url: 'u', results: [result('A2', { measuredValue: 100 })] })).toContain('(no problems found)');
  });

  test('limits the number of evidence elements and says how many more', () => {
    const many = result('A1', {
      measuredValue: 0,
      details: {
        source: 'axe-core',
        measured: true,
        counts: { failed: 30, needsReview: 0, passed: 0 },
        violations: [{ id: 'image-alt', help: 'h', nodeCount: 30, nodes: Array.from({ length: 10 }, (_, i) => ({ target: [`#i${i}`], html: '<img>', summary: '' })) }],
        incomplete: [],
      },
    });
    const limited = formatReport({ url: 'u', results: [many] }, { evidenceItems: 2 });
    expect(limited).toContain('... and 28 more');
  });
});

describe('the text scan numbers of A4', () => {
  test('are shown after the axe-core counts', () => {
    const a4 = result('A4', {
      measuredValue: 60,
      details: {
        source: 'axe-core',
        measured: true,
        counts: { failed: 0, needsReview: 0, passed: 2 },
        measurement: { unit: 'percent', text: { scanned: true, arabicBlocks: 4, latinBlocks: 2, arabicLanguage: { checked: 4, failed: 1 }, arabicDirection: { checked: 4, failed: 2 }, latinLanguage: { checked: 2, failed: 0 } } },
        violations: [],
        incomplete: [],
      },
    });
    expect(formatReport({ url: 'u', results: [a4] })).toContain('text scan: Arabic blocks 4 (wrong language 1, not right to left 2), Latin blocks 2 (marked Arabic 0)');
  });

  test('say when the scan was not done', () => {
    const a4 = result('A4', { details: { source: 'axe-core', measured: true, counts: { failed: 0, needsReview: 0, passed: 1 }, measurement: { text: { scanned: false } }, violations: [], incomplete: [] } });
    expect(formatReport({ url: 'u', results: [a4] })).toContain('text scan: not done');
  });
});

describe('toRows', () => {
  test('gives rows that look like the rows of the database', () => {
    const [row] = toRows([result('A1', { measuredValue: 50, note: 'n' })]);
    expect(row).toMatchObject({ code: 'A1', measured_value: 50, note: 'n' });
    expect(toRows([result('A2')])[0].measured_value).toBeNull();
  });
});

describe('parseArgs', () => {
  test('takes the address', () => {
    expect(parseArgs(['https://example.com'])).toEqual({ input: 'https://example.com', jsonFile: null });
  });

  test('takes the address and the json file, in any order', () => {
    expect(parseArgs(['https://example.com', '--json', 'out.json'])).toEqual({ input: 'https://example.com', jsonFile: 'out.json' });
    expect(parseArgs(['--json', 'out.json', 'https://example.com'])).toEqual({ input: 'https://example.com', jsonFile: 'out.json' });
  });

  test('refuses a missing address, a missing file name, unknown options and two addresses', () => {
    expect(parseArgs([]).error).toBe('The address is missing.');
    expect(parseArgs(['https://example.com', '--json']).error).toBe('The option --json needs a file name.');
    expect(parseArgs(['https://example.com', '--json', '--x']).error).toBe('The option --json needs a file name.');
    expect(parseArgs(['--verbose', 'https://example.com']).error).toBe('Unknown option: --verbose');
    expect(parseArgs(['https://a.com', 'https://b.com']).error).toBe('Only one address can be checked at a time.');
  });
});