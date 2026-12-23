const { assertValidModule } = require('./moduleContract');

// A placeholder follows all the rules of a module but measures nothing yet.
// It lets us build and test the orchestrator before the real scanners exist.
// Each placeholder is replaced by a real module in a later sprint.
function createPlaceholderModule({ name, dimension, criteria }) {
  const mod = {
    name,
    dimension,
    criteria,
    placeholder: true,
    async run() {
      return [];
    },
  };
  assertValidModule(mod);
  return mod;
}

module.exports = { createPlaceholderModule };