// The check of the privacy policy (criterion A20): finds the policy (policyReader.js), asks the AI which sections each
// text has (aiClient.js, privacyMeasures.js), and gives the outcome to analyzePrivacy().
//
// PRIVACY: the TEXT of the public privacy policy pages is sent to the AI service set in the .env file. No picture and no other page
// text is sent. If the page has no policy link, nothing is sent and no key is needed.
const { buildPrompt, parseAnswer, verifyQuotes } = require('../modules/privacyMeasures');

const defaultReader = (...args) => require('../browser/policyReader').readPolicies(...args);
const defaultAi = require('./aiClient');

const PRIVACY_CHECK = {
  maxPolicies: 4, // the most policy texts that are sent to the AI
  promptChars: 70000, // the limit of the question (the policy text is cut at 60000 characters before)
  messageError: 'The privacy policy check could not be completed.',
};

// reader / ai can be replaced, so the tests need no browser and no network. aiOptions go to the AI client.
// Returns { ok: true, linkOnPage, inFooter, candidates, opened, skipped, analyses, failures, ai } or { ok: false, reason, message }.
// It never throws.
async function checkPrivacy(address, { reader = defaultReader, ai = defaultAi, aiOptions = {}, readerOptions = {}, env, settings = PRIVACY_CHECK } = {}) {
  try {
    const found = await reader(address, readerOptions);
    if (!found || found.ok !== true) return { ok: false, reason: 'error', message: (found && found.message) || settings.messageError };
    const outcome = { ok: true, linkOnPage: found.linkOnPage, inFooter: found.inFooter, candidates: found.candidates, opened: found.opened, skipped: found.skipped, analyses: [], failures: [], ai: null };
    const policies = (found.policies || []).slice(0, settings.maxPolicies);
    if (policies.length === 0) return outcome;

    const config = ai.settingsFrom({ ...aiOptions, env: aiOptions.env || env });
    if (config.error) {
      outcome.failures.push(ai.MESSAGES[config.error]);
      return outcome;
    }
    outcome.ai = { provider: config.provider, model: config.model };
    for (const policy of policies) {
      // eslint-disable-next-line no-await-in-loop
      const reply = await ai.askText({ ...aiOptions, env: aiOptions.env || env, prompt: buildPrompt(policy.text), limits: { ...(aiOptions.limits || {}), maxPromptChars: settings.promptChars } });
      if (!reply || reply.ok !== true) {
        outcome.failures.push((reply && reply.message) || settings.messageError);
        if (reply && ['no-key', 'key-refused', 'bad-config'].includes(reply.reason)) break;
        continue;
      }
      const answer = parseAnswer(reply.json);
      if (!answer) {
        outcome.failures.push(ai.MESSAGES['bad-answer']);
        continue;
      }
      // The code checks the AI: a "yes" needs a quote that is really in the text (see verifyQuotes).
      const checked = verifyQuotes(answer.sections, policy.text);
      outcome.analyses.push({ url: policy.url, language: policy.language, chars: policy.chars, truncated: policy.truncated, isPolicy: answer.isPolicy, sections: checked.sections });
    }
    return outcome;
  } catch (err) {
    return { ok: false, reason: 'error', message: settings.messageError };
  }
}

module.exports = { checkPrivacy, PRIVACY_CHECK };