const { sanitizeText, sanitizeDeep } = require('../src/services/sanitize');

describe('sanitizeText', () => {
  test('removes the null character and other control characters', () => {
    expect(sanitizeText('a\u0000b\u0007c\u007Fd')).toBe('abcd');
  });

  test('removes characters that change the text direction', () => {
    expect(sanitizeText('abc\u202Edef\u2066ghi')).toBe('abcdefghi');
  });

  test('removes zero width characters', () => {
    expect(sanitizeText('he\u200Bllo\uFEFF')).toBe('hello');
  });

  test('makes spaces and new lines single spaces and trims the text', () => {
    expect(sanitizeText('  one \n\n  two\t three  ')).toBe('one two three');
  });

  test('cuts a long text and adds three dots', () => {
    expect(sanitizeText('abcdefghij', 5)).toBe('abcde...');
  });

  test('does not break an emoji when it cuts', () => {
    const cutText = sanitizeText('😀😀😀😀', 2);
    expect(cutText).toBe('😀😀...');
  });

  test('gives an empty text for a value that is not a text', () => {
    expect(sanitizeText(undefined)).toBe('');
    expect(sanitizeText(42)).toBe('');
    expect(sanitizeText({})).toBe('');
  });

  test('keeps the text of a script tag as plain text (the page escapes it)', () => {
    expect(sanitizeText('<script>alert(1)</script>')).toBe('<script>alert(1)</script>');
  });
});

describe('sanitizeDeep', () => {
  test('cleans the texts inside objects and lists', () => {
    const result = sanitizeDeep({ a: 'x\u0000y', list: ['1\u202E2', { b: 'q\u200Bq' }] });
    expect(result).toEqual({ a: 'xy', list: ['12', { b: 'qq' }] });
  });

  test('keeps numbers, true, false and null', () => {
    expect(sanitizeDeep({ n: 1.5, t: true, f: false, z: null })).toEqual({ n: 1.5, t: true, f: false, z: null });
  });

  test('changes numbers that are not finite into null', () => {
    expect(sanitizeDeep({ n: NaN, i: Infinity })).toEqual({ n: null, i: null });
  });

  test('removes the names that can change how objects work', () => {
    const evil = JSON.parse('{"__proto__": {"x": 1}, "constructor": 1, "ok": 2}');
    const result = sanitizeDeep(evil);
    expect(Object.keys(result)).toEqual(['ok']);
    expect({}.x).toBeUndefined();
  });

  test('limits the depth, the number of items and the length of texts', () => {
    const deep = { a: { b: { c: { d: { e: { f: { g: 1 } } } } } } };
    expect(JSON.stringify(sanitizeDeep(deep))).toContain('null');
    expect(sanitizeDeep(new Array(500).fill(1))).toHaveLength(200);
    expect(sanitizeDeep('x'.repeat(5000)).length).toBe(2003);
  });

  test('the result can always be saved as JSON', () => {
    const result = sanitizeDeep({ f: () => 1, s: Symbol('x'), t: 'ok' });
    expect(() => JSON.stringify(result)).not.toThrow();
    expect(JSON.parse(JSON.stringify(result))).toEqual({ t: 'ok' });
  });
});