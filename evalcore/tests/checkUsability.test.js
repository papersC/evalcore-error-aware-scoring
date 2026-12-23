const fs = require('fs');
const os = require('os');
const path = require('path');
const { parseArgs, formatCapture, formatResults, saveShots } = require('../src/browser/checkUsability');
const { analyzeUsability } = require('../src/modules/usabilityMeasures');

describe('parseArgs', () => {
  test('address only', () => expect(parseArgs(['https://a.test'])).toMatchObject({ input: 'https://a.test', noAi: false, runs: undefined, saveShots: null, jsonFile: null }));
  test('all options', () => expect(parseArgs(['https://a.test', '--no-ai', '--runs', '3', '--save-shots', 'd', '--json', 'r.json'])).toMatchObject({ noAi: true, runs: 3, saveShots: 'd', jsonFile: 'r.json' }));
  test.each([[[], /missing/], [['a', 'b'], /one address/], [['a', '--x'], /Unknown/], [['a', '--runs'], /needs a value/], [['a', '--runs', '9'], /1 to 5/], [['a', '--runs', 'x'], /1 to 5/], [['a', '--json'], /needs a value/], [['a', '--save-shots', '--no-ai'], /needs a value/]])('%j', (args, message) => {
    expect(parseArgs(args).error).toMatch(message);
  });
});

const facts = { forms: { count: 0, fields: 0, labelled: 0, required: 0, typed: 0, submitButtons: 0 }, sliders: { count: 0, withPauseControl: 0, withArrows: 0, withDots: 0 }, navigation: { navElements: 1, links: 2, currentMarked: 0, buttons: 0, buttonsInFirstScreen: 0, genericButtons: 0, h1: 1 }, page: { width: 1366, height: 700 }, truncated: false };
const captured = { ok: true, images: [{ label: 'desktop-first-screen', bytes: 12000, quality: 70, data: Buffer.from('abc').toString('base64') }], facts };

test('formatCapture lists pictures and facts, or the failure', () => {
  const text = formatCapture(captured);
  expect(text).toContain('desktop-first-screen');
  expect(text).toContain('12 KB');
  expect(text).toContain('Forms: 0');
  expect(formatCapture({ ok: false, message: 'Empty.' })).toBe('Pictures: not taken (Empty.)');
});

test('formatResults shows levels, reasons, flags, not applicable and not measured', () => {
  const ok = { json: { criteria: { A6: { score: 4, evidence: ['menu marked'], reason: 'clear' }, A7: { score: 3, evidence: [], reason: '' } } } };
  const results = analyzeUsability({ facts, runs: [ok.json], ai: { provider: 'gemini', model: 'm', requested: 1 } });
  const text = formatResults(results);
  expect(text).toContain('A6: 4 of 5 (AI rubric level, 1 of 1 runs, spread 0)');
  expect(text).toContain('Seen: menu marked');
  expect(text).toContain('A8: not applicable');
  expect(text).toContain('A10: not measured');
  expect(text).toContain('Provider: gemini, model: m, rubric: v1');
  expect(text).not.toContain('DRAFT');
});

test('saveShots writes real files', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shots-'));
  const [file] = saveShots(captured, path.join(dir, 'x'));
  expect(fs.readFileSync(file).toString()).toBe('abc');
  fs.rmSync(dir, { recursive: true, force: true });
});