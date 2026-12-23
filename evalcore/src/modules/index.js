const { createPlaceholderModule } = require('./placeholderModule');
const { createAccessibilityModule } = require('./accessibilityModule');
const { createPerformanceModule } = require('./performanceModule');
const { createSecurityModule } = require('./securityModule');
const { createUsabilityModule } = require('./usabilityModule');

// Four modules that measure nothing yet. They follow all the rules of a module.
// The tests of the orchestrator use them, so those tests never start a browser.
// (The real Accessibility and Performance modules are in getModules() below.)
function getPlaceholderModules() {
  return [
    createPlaceholderModule({
      name: 'Accessibility',
      dimension: 'Accessibility',
      criteria: ['A1', 'A2', 'A3', 'A4', 'A5'],
    }),
    createPlaceholderModule({
      name: 'Usability',
      dimension: 'Usability',
      criteria: ['A6', 'A7', 'A8', 'A9', 'A10'],
    }),
    createPlaceholderModule({
      name: 'Performance',
      dimension: 'Performance',
      criteria: ['A11', 'A12', 'A13', 'A14', 'A15'],
    }),
    createPlaceholderModule({
      name: 'Security',
      dimension: 'Security',
      criteria: ['A16', 'A17', 'A18', 'A19', 'A20'],
    }),
  ];
}

// The list of modules that the orchestrator runs, in this order.
// Accessibility is real since Sprint 2, Performance and Security since Sprint 3 and 4, and Usability (A6 to A10, with an AI)
// since Sprint 4.
// "accessibility", "usability", "performance" and "security" can be replaced, so the tests can use a module without a browser or a network.
function getModules({ accessibility = createAccessibilityModule(), usability = createUsabilityModule(), performance = createPerformanceModule(), security = createSecurityModule() } = {}) {
  return [accessibility, usability, performance, security];
}

module.exports = { getModules, getPlaceholderModules };
