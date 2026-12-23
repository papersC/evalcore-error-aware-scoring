// The Usability module. It measures A6 to A10 with pictures of the page and an AI that scores them against the
// rubric (see usabilityRubric.js). Flow: check that an AI is set up, take the pictures and facts (usabilityCapture.js), ask the
// AI (aiClient.js) once or several times, combine the answers (usabilityMeasures.js).
//
// PRIVACY: the pictures of the page are sent to the AI service that is set in the .env file. Only the pasted page is photographed.
// A criterion that cannot be measured says why, and the other modules are not affected.
const { assertValidModule } = require('./moduleContract');
const { analyzeUsability, unmeasured } = require('./usabilityMeasures');
const { applicableCodes, buildPrompt, CODES, RUBRIC_VERSION } = require('./usabilityRubric');

const defaultCapture = (...args) => require('../browser/usabilityCapture').captureUsability(...args);
const defaultAi = require('../services/aiClient');

const USABILITY = {
  defaultRuns: 1,
  maxRuns: 5,
  totalTimeoutMs: 10 * 60 * 1000,
};

const MESSAGES = {
  timeout: 'The usability check took too long and was stopped.',
  error: 'The usability check could not be completed.',
};

// The number of AI runs: from the setting AI_RUNS, between 1 and 5.
function runsFrom(value, env) {
  const raw = value !== undefined ? value : (env || process.env).AI_RUNS;
  const number = Number.parseInt(raw, 10);
  if (!Number.isInteger(number) || number < 1) return USABILITY.defaultRuns;
  return Math.min(number, USABILITY.maxRuns);
}

function allUnmeasured(reason) {
  return CODES.map((code) => unmeasured(code, reason));
}

// capture / ai can be replaced, so the tests need no browser and no network. aiOptions go to the AI client (the tests give a
// fake fetch; the real program sets nothing and uses the .env file).
function createUsabilityModule({ capture = defaultCapture, ai = defaultAi, runs, aiOptions = {}, captureOptions = {}, env, totalTimeoutMs = USABILITY.totalTimeoutMs } = {}) {
  const mod = {
    name: 'Usability',
    dimension: 'Usability',
    criteria: [...CODES],
    async run(context) {
      let timer;
      const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve('timeout'), totalTimeoutMs); });
      const work = (async () => {
        // 1. Is an AI set up? If not, nothing is photographed and nothing is sent.
        const settings = ai.settingsFrom({ ...aiOptions, env: aiOptions.env || env });
        if (settings.error) return allUnmeasured(ai.MESSAGES[settings.error]);

        // 2. The pictures and the facts.
        const captured = await capture(context.finalUrl, captureOptions);
        if (!captured || captured.ok !== true) return allUnmeasured((captured && captured.message) || MESSAGES.error);

        // 3. The AI, one run after the other (so the limits of the service are respected).
        const codes = applicableCodes(captured.facts);
        const answers = [];
        let failure = null;
        const wanted = runsFrom(runs, env);
        // A page with nothing to judge (no applicable criterion) cannot happen: A6, A7 and A10 always apply.
        const prompt = buildPrompt({ codes, facts: captured.facts, images: captured.images });
        const images = captured.images.map(({ label, mimeType, data }) => ({ label, mimeType, data }));
        for (let i = 0; i < wanted; i += 1) {
          // eslint-disable-next-line no-await-in-loop
          const reply = await ai.askWithImages({ ...aiOptions, env: aiOptions.env || env, prompt, images });
                    if (reply && reply.ok && reply.json) {
            answers.push(reply.json);
          } else {
            // Says why this run could not be used. The reason is a short code, never the key.
            if (process.env.NODE_ENV !== 'test') console.warn(`AI run ${i + 1} not used: ${reply && reply.ok ? 'the answer was not valid JSON' : (reply && reply.reason) || 'unknown'}`);
            if (!failure) failure = (reply && reply.message) || MESSAGES.error;
          }
          if (reply && !reply.ok && ['no-key', 'key-refused', 'bad-config'].includes(reply.reason)) break;
        }
        return analyzeUsability({
          facts: captured.facts,
          runs: answers,
          ai: { provider: settings.provider, model: settings.model, requested: wanted },
          failure,
        });
      })();
      work.catch(() => {});
      try {
        const outcome = await Promise.race([work, timeout]);
        return outcome === 'timeout' ? allUnmeasured(MESSAGES.timeout) : outcome;
      } finally {
        clearTimeout(timer);
      }
    },
  };
  assertValidModule(mod);
  return mod;
}

module.exports = { createUsabilityModule, runsFrom, USABILITY, MESSAGES, RUBRIC_VERSION };
