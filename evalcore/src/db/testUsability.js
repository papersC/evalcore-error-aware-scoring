// A full check that the Usability module (A6 to A10) runs on every scan, that its results are saved in the database
// with the exact value, and that the status page shows them. It uses the real orchestrator, the real database and the real
// Usability module. Only the screenshots and the AI are made up (no browser, no internet, no key): a fake capture and a fake AI
// take their place. It takes a few seconds.
const path = require('path');
const ejs = require('ejs');
const { pool } = require('./pool');
const repo = require('./scanRepository');
const { createOrchestrator } = require('../services/orchestrator');
const { getPlaceholderModules } = require('../modules');
const { createUsabilityModule } = require('../modules/usabilityModule');
const { presentResults } = require('../services/resultPresenter');
const aiClient = require('../services/aiClient');

const EMAIL = 'usability-test@example.com';
const KEY = 'SECRET-KEY-FOR-THE-CHECK-1234';
let failures = 0;

function check(label, condition) {
  console.log(`${condition ? 'OK     ' : 'PROBLEM'} ${label}`);
  if (!condition) failures += 1;
}

const facts = (forms, sliders) => ({
  forms: { count: forms, fields: forms ? 3 : 0, labelled: forms ? 3 : 0, required: 1, typed: 1, withAutocomplete: 0, withPattern: 0, submitButtons: forms ? 1 : 0, hasDateField: false },
  sliders: { count: sliders, withPauseControl: 0, withAutoplayHint: sliders, withArrows: sliders, withDots: 0 },
  navigation: { navElements: 1, links: 4, currentMarked: 1, buttons: 2, buttonsInFirstScreen: 1, genericButtons: 0, h1: 1, h2: 2, images: 2, loadingIndicators: 0, liveRegions: 0 },
  page: { width: 1366, height: 900, textLength: 400, elements: 120 },
  truncated: false,
});
const image = (label) => ({ label, description: `Picture ${label}.`, mimeType: 'image/jpeg', data: 'AAAA', bytes: 3, quality: 70 });
const reply = (scores) => ({ ok: true, text: '{}', json: { criteria: Object.fromEntries(Object.entries(scores).map(([c, s]) => [c, { score: s, evidence: [`seen for ${c}`], reason: `reason for ${c}` }])) } });

async function main() {
  let captured = { ok: true, images: [image('a'), image('b'), image('c')], facts: facts(0, 0) };
  let settings = { provider: 'gemini', model: 'test-model', apiKey: KEY };
  let answer = reply({ A6: 4, A7: 3, A10: 5 });
  const asked = [];
  const ai = { settingsFrom: () => settings, askWithImages: async (options) => { asked.push(options); return answer; }, MESSAGES: aiClient.MESSAGES };
  const usability = createUsabilityModule({ capture: async () => captured, ai });
  const [accessibility, , performance, security] = getPlaceholderModules();
  const orchestrator = createOrchestrator({
    repository: repo,
    getModulesFn: () => [accessibility, usability, performance, security],
    logger: { error: () => {} },
  });

  let userId;
  async function scan() {
    const url = new URL('https://site.test/');
    const created = await repo.createScan({ userId, url: url.href });
    const outcome = await orchestrator.runScan({ scanId: created.id, startUrl: url, finalUrl: url });
    return { outcome, saved: await repo.getScanForUser(created.id, userId), results: await repo.getResults(created.id) };
  }
  const usabilityRows = (run) => run.results.filter((row) => row.dimension === 'Usability');

  try {
    await pool.query('DELETE FROM users WHERE email = $1', [EMAIL]);
    userId = (await pool.query('INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id', [EMAIL, 'x'])).rows[0].id;

    // 1. A plain page (no form, no slider).
    const plain = await scan();
    const rows = usabilityRows(plain);
    const byCode = Object.fromEntries(rows.map((row) => [row.code, row]));
    check('1. The scan finishes as done, with no error note', plain.saved.status === 'done' && plain.saved.error_message === null);
    check('2. A6 to A10 are all saved by the Usability module', rows.map((row) => row.code).sort().join(',') === 'A10,A6,A7,A8,A9');
    check('3. A6, A7 and A10 are saved with the exact rubric level and no score', Number(byCode.A6.measured_value) === 4 && Number(byCode.A7.measured_value) === 3 && Number(byCode.A10.measured_value) === 5 && rows.every((row) => row.score === null));
    check('4. A8 and A9 are saved as not applicable: no value, a note, applicable false', [byCode.A8, byCode.A9].every((row) => row.measured_value === null && /does not apply/.test(row.note) && row.details.applicable === false));
    const m = byCode.A6.details.measurement;
    check('5. The measurement keeps the unit, the maximum, the rubric version, the provider and the model', m.unit === 'rubric' && m.max === 5 && m.rubricVersion === 'draft-1' && m.draftRubric === true && m.provider === 'gemini' && m.model === 'test-model');
    check('6. The evidence, the reason and the facts are saved', byCode.A6.details.evidence[0] === 'seen for A6' && byCode.A6.details.reason === 'reason for A6' && byCode.A6.details.facts.navElements === 1);
    check('7. The AI got three pictures and a prompt with only the criteria that apply', asked.length === 1 && asked[0].images.length === 3 && asked[0].prompt.includes('A10:') && !asked[0].prompt.includes('A8:') && !asked[0].prompt.includes('A9:'));
    check('8. The key is not saved anywhere', !JSON.stringify(plain.results).includes(KEY));

    const html = await ejs.renderFile(path.join(__dirname, '..', 'views', 'scan-status.ejs'), {
      scan: { ...plain.saved, status: 'done' }, results: presentResults(plain.results), currentUser: { email: EMAIL }, csrfToken: 'test',
    });
    check('9. The status page shows "4 of 5 (AI rubric level)" and the reason of the AI', html.includes('4 of 5 (AI rubric level)') && html.includes('reason for A6'));
    check('10. The status page shows that A8 does not apply', html.includes('does not apply'));

    // 2. A page with a form and a slider.
    captured = { ok: true, images: [image('a'), image('b'), image('c')], facts: facts(1, 1) };
    answer = reply({ A6: 3, A7: 3, A8: 2, A9: 1, A10: 4 });
    const full = await scan();
    const fullRows = Object.fromEntries(usabilityRows(full).map((row) => [row.code, row]));
    check('11. With a form and a slider, all five are measured', ['A6', 'A7', 'A8', 'A9', 'A10'].every((code, i) => Number(fullRows[code].measured_value) === [3, 3, 2, 1, 4][i]));
    check('12. The slider with no pause control but a score of 1 is not flagged, and the score is kept', fullRows.A9.details.flags.length === 0 && Number(fullRows.A9.measured_value) === 1);

    // 3. The AI says something the facts do not support: flagged, not changed.
    answer = reply({ A6: 3, A7: 3, A8: 2, A9: 5, A10: 4 });
    const odd = await scan();
    const oddA9 = usabilityRows(odd).find((row) => row.code === 'A9');
    check('13. A high A9 score with no pause control is flagged for a person to look at, and the score is not changed', Number(oddA9.measured_value) === 5 && oddA9.details.flags.length === 1);

    // 4. The AI service does not work.
    answer = { ok: false, reason: 'limit', message: aiClient.MESSAGES.limit };
    const down = await scan();
    const downRows = usabilityRows(down);
    check('14. When the AI fails, the scan is still done and the criteria say why they were not measured', down.saved.status === 'done' && downRows.filter((row) => row.details.measured === false).length === 5 && downRows.every((row) => row.measured_value === null));
    check('15. The reason is the safe message', downRows.find((row) => row.code === 'A6').details.reason === aiClient.MESSAGES.limit);

    // 5. No key: nothing is photographed.
    settings = { error: 'no-key' };
    asked.length = 0;
    const noKey = await scan();
    check('16. Without a key all five say so, and the AI is not asked', asked.length === 0 && usabilityRows(noKey).length === 5 && usabilityRows(noKey).every((row) => row.note === aiClient.MESSAGES['no-key']));

    // 6. The screenshots fail.
    settings = { provider: 'gemini', model: 'test-model', apiKey: KEY };
    captured = { ok: false, reason: 'empty', message: 'The page did not show any content, so it could not be judged.' };
    const empty = await scan();
    check('17. A page without content: all five say why, and the scan is still done', empty.saved.status === 'done' && usabilityRows(empty).every((row) => /did not show any content/.test(row.note)));

    // 7. A module that crashes does not stop the scan.
    const crashing = createUsabilityModule({ capture: async () => { throw new Error('boom'); }, ai });
    const crashOrchestrator = createOrchestrator({ repository: repo, getModulesFn: () => [accessibility, crashing, performance, security], logger: { error: () => {} } });
    const url = new URL('https://site.test/');
    const created = await repo.createScan({ userId, url: url.href });
    await crashOrchestrator.runScan({ scanId: created.id, startUrl: url, finalUrl: url });
    const crashed = await repo.getScanForUser(created.id, userId);
    check('18. A crash in the module is caught: the scan ends, and the user sees no technical details', ['done', 'failed'].includes(crashed.status) && !JSON.stringify(crashed).includes('boom'));
  } finally {
    await pool.query('DELETE FROM users WHERE email = $1', [EMAIL]);
    await pool.end();
  }
  console.log(failures === 0 ? '\nAll usability checks passed.' : `\n${failures} usability checks FAILED.`);
  process.exitCode = failures === 0 ? 0 : 1;
}

main().catch((err) => {
  console.log(`The check stopped with an error: ${err.message}`);
  process.exitCode = 1;
});
