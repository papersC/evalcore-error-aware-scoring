// Tests for the axe-core result summary and the runner (no Chrome needed).
jest.mock('@axe-core/puppeteer', () => ({ AxePuppeteer: jest.fn() }));
const { AxePuppeteer } = require('@axe-core/puppeteer');
const { runAxe, summarizeAxeResults, LIMITS } = require('../src/browser/axeRunner');
const { UserError } = require('../src/services/errors');

const node = (n = 1, extra = {}) => ({ target: [`#el${n}`], html: `<img id="el${n}">`, failureSummary: 'Fix this', ...extra });
const raw = (overrides = {}) => ({
  testEngine: { version: '4.13.0' },
  violations: [{ id: 'image-alt', impact: 'critical', help: 'Images must have alternative text', helpUrl: 'https://example.test/rule', tags: ['wcag2a'], nodes: [node(1), node(2)] }],
  incomplete: [{ id: 'color-contrast', impact: 'serious', help: 'Contrast', helpUrl: 'u', tags: [], nodes: [node(3)] }],
  passes: [{ id: 'label', impact: null, help: 'Labels', helpUrl: 'u', tags: ['wcag2a'], nodes: [node(4), node(5), node(6)] }],
  inapplicable: [{ id: 'video-caption', nodes: [] }],
  ...overrides,
});

describe('summarizeAxeResults', () => {
  test('keeps violations and incomplete rules with their elements', () => {
    const result = summarizeAxeResults(raw());
    expect(result.axeVersion).toBe('4.13.0');
    expect(result.violations).toHaveLength(1);
    expect(result.violations[0]).toMatchObject({ id: 'image-alt', impact: 'critical', nodeCount: 2 });
    expect(result.violations[0].nodes).toHaveLength(2);
    expect(result.violations[0].nodes[0]).toEqual({ target: ['#el1'], html: '<img id="el1">', summary: 'Fix this' });
    expect(result.incomplete[0].nodes).toHaveLength(1);
  });

  test('keeps only the counts for passed rules', () => {
    const [passed] = summarizeAxeResults(raw()).passes;
    expect(passed.nodeCount).toBe(3);
    expect(passed.nodes).toBeUndefined();
    expect(passed.impact).toBeNull();
  });

  test('lists inapplicable rules by id', () => {
    expect(summarizeAxeResults(raw()).inapplicable).toEqual(['video-caption']);
  });

  test('limits the number of elements but keeps the real count', () => {
    const many = Array.from({ length: 50 }, (_, i) => node(i));
    const [rule] = summarizeAxeResults(raw({ violations: [{ id: 'x', nodes: many }] })).violations;
    expect(rule.nodeCount).toBe(50);
    expect(rule.nodes).toHaveLength(LIMITS.maxNodesPerRule);
  });

  test('cuts long html, texts and selectors', () => {
    const long = 'a'.repeat(5000);
    const [rule] = summarizeAxeResults(raw({ violations: [{ id: 'x', help: long, nodes: [node(1, { html: long, failureSummary: long, target: [long, 'b', 'c', 'd', 'e', 'f', 'g'] })] }] })).violations;
    expect(rule.help.length).toBeLessThanOrEqual(LIMITS.maxTextLength + 3);
    expect(rule.nodes[0].html.length).toBeLessThanOrEqual(LIMITS.maxHtmlLength + 3);
    expect(rule.nodes[0].summary.length).toBeLessThanOrEqual(LIMITS.maxTextLength + 3);
    expect(rule.nodes[0].target).toHaveLength(LIMITS.maxTargetParts);
  });

  test('removes control characters', () => {
    const [rule] = summarizeAxeResults(raw({ violations: [{ id: 'x', nodes: [node(1, { html: '<a>\u0000\u0007x\u001b[31m</a>' })] }] })).violations;
    expect(rule.nodes[0].html).toBe('<a>x[31m</a>');
  });

  test('joins selector parts that are lists (elements inside shadow trees)', () => {
    const [rule] = summarizeAxeResults(raw({ violations: [{ id: 'x', nodes: [node(1, { target: [['#host', '#inner']] })] }] })).violations;
    expect(rule.nodes[0].target).toEqual(['#host #inner']);
  });

  test('handles missing or wrong data without crashing', () => {
    expect(summarizeAxeResults({})).toEqual({ axeVersion: '', violations: [], incomplete: [], passes: [], inapplicable: [] });
    expect(summarizeAxeResults(null).violations).toEqual([]);
    const odd = summarizeAxeResults({ violations: [{ id: 5, impact: 7, nodes: 'no', tags: 'no' }] });
    expect(odd.violations[0]).toMatchObject({ id: '', impact: null, nodeCount: 0, tags: [] });
  });

  test('the result can be saved as JSON', () => {
    const result = summarizeAxeResults(raw());
    expect(JSON.parse(JSON.stringify(result))).toEqual(result);
  });
});

describe('runAxe', () => {
  afterEach(() => AxePuppeteer.mockReset());

  test('returns the summary of the axe-core result', async () => {
    AxePuppeteer.mockImplementation(() => ({ analyze: () => Promise.resolve(raw()) }));
    const result = await runAxe({});
    expect(result.violations[0].id).toBe('image-alt');
  });

  test('turns an axe-core failure into a safe message that hides the details', async () => {
    AxePuppeteer.mockImplementation(() => ({ analyze: () => Promise.reject(new Error('secret internal detail')) }));
    const error = await runAxe({}).catch((err) => err);
    expect(error).toBeInstanceOf(UserError);
    expect(error.message).toBe('The accessibility test could not run on this page.');
  });

  test('stops after the time limit', async () => {
    AxePuppeteer.mockImplementation(() => ({ analyze: () => new Promise(() => {}) }));
    const error = await runAxe({}, { limits: { timeoutMs: 20 } }).catch((err) => err);
    expect(error).toBeInstanceOf(UserError);
    expect(error.message).toBe('The accessibility test took too long and was stopped.');
  });
});