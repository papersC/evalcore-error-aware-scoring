const { classifyLanguage, POLICY } = require('../src/browser/policyReader');

const EN = 'We collect your name and email address and we use them to answer your questions. '.repeat(3);
const AR = 'نقوم بجمع اسمك وبريدك الإلكتروني ونستخدمها للرد على أسئلتك وطلباتك. '.repeat(3);

test.each([
  ['English text', EN, 'en'],
  ['Arabic text', AR, 'ar'],
  ['Arabic with a few English words', `${AR} Privacy Policy cookies email`, 'ar'],
  ['English with a few Arabic words', `${EN} ${EN} ${EN} ${EN} خصوصية`, 'en'],
  ['a text that is too short', 'Privacy', 'other'],
  ['an empty text', '', 'other'],
  ['numbers and symbols only', '1234567890 !@#$%^&*() '.repeat(10), 'other'],
  ['French text is not English but has Latin letters: counted as English by letters', 'Nous collectons votre nom et votre adresse. '.repeat(5), 'en'],
])('%s', (name, text, expected) => expect(classifyLanguage(text)).toBe(expected));

test('a mixed text with half Arabic is Arabic from the share, and a text between the two shares is "other"', () => {
  const half = `${'a'.repeat(100)}${'ب'.repeat(80)}`; // 80 / 180 = 0.44 Arabic, 0.56 Latin
  expect(classifyLanguage(half)).toBe('ar');
  const between = `${'a'.repeat(100)}${'ب'.repeat(60)}`; // 0.375 Arabic, 0.625 Latin
  expect(classifyLanguage(between)).toBe('en');
  const mid = `${'a'.repeat(100)}${'ب'.repeat(70)}`; // 0.41 Arabic
  expect(classifyLanguage(mid)).toBe('ar');
  expect(classifyLanguage(`${'a'.repeat(58)}${'ب'.repeat(38)}`, { ...POLICY, arabicShare: 0.5, englishShare: 0.7 })).toBe('other');
});
