// The rules that every scanning module must follow.
//
// A module is an object with four parts:
//   name        a short name, for example "Accessibility"
//   dimension   one of: Accessibility, Usability, Performance, Security
//   criteria    the criteria codes it measures, for example ['A1', 'A2']
//   run(context) an async function that returns a list of results
//
// The context given to run() is: { scanId, startUrl, finalUrl }
// (both URLs are URL objects that already passed the safety checks).
//
// Each result in the list looks like this:
//   { criterionCode: 'A1', measuredValue: 92.5, details: {...}, note: '...' }
// Only criterionCode is required. The score is added later by the Scoring Engine.

const DIMENSIONS = ['Accessibility', 'Usability', 'Performance', 'Security'];
const CODE_PATTERN = /^A([1-9]|1[0-9]|20)$/;

// Stops with an error if the module does not follow the rules.
function assertValidModule(mod) {
  if (!mod || typeof mod !== 'object') {
    throw new Error('A module must be an object.');
  }
  if (typeof mod.name !== 'string' || mod.name === '') {
    throw new Error('A module needs a name.');
  }
  if (!DIMENSIONS.includes(mod.dimension)) {
    throw new Error(`Module "${mod.name}" has an unknown dimension.`);
  }
  if (
    !Array.isArray(mod.criteria) ||
    mod.criteria.length === 0 ||
    !mod.criteria.every((code) => CODE_PATTERN.test(code))
  ) {
    throw new Error(`Module "${mod.name}" needs a list of criteria codes (A1 to A20).`);
  }
  if (new Set(mod.criteria).size !== mod.criteria.length) {
    throw new Error(`Module "${mod.name}" lists the same criterion twice.`);
  }
  if (typeof mod.run !== 'function') {
    throw new Error(`Module "${mod.name}" needs a run function.`);
  }
}

// Stops with an error if the results of a module are not acceptable.
// A module may return results for only some of its criteria.
function assertValidResults(mod, results) {
  if (!Array.isArray(results)) {
    throw new Error(`Module "${mod.name}" must return a list of results.`);
  }

  const seen = new Set();
  for (const item of results) {
    if (!item || typeof item !== 'object') {
      throw new Error(`Module "${mod.name}" returned a result that is not an object.`);
    }
    if (!mod.criteria.includes(item.criterionCode)) {
      throw new Error(
        `Module "${mod.name}" returned a result for ${item.criterionCode}, which is not one of its criteria.`
      );
    }
    if (seen.has(item.criterionCode)) {
      throw new Error(`Module "${mod.name}" returned ${item.criterionCode} twice.`);
    }
    seen.add(item.criterionCode);

    if (item.measuredValue != null && !Number.isFinite(item.measuredValue)) {
      throw new Error(`Module "${mod.name}" returned a measured value for ${item.criterionCode} that is not a number.`);
    }
    if (item.score != null && !(Number.isInteger(item.score) && item.score >= 0 && item.score <= 5)) {
      throw new Error(`Module "${mod.name}" returned a score for ${item.criterionCode} that is not a whole number from 0 to 5.`);
    }
    if (item.note != null && typeof item.note !== 'string') {
      throw new Error(`Module "${mod.name}" returned a note for ${item.criterionCode} that is not text.`);
    }
  }
}

module.exports = { DIMENSIONS, assertValidModule, assertValidResults };