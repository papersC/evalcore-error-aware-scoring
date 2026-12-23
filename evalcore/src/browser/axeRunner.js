// runs axe-core on a page that is already loaded and returns a small, safe result.
//
// axe-core returns a very large object (every element, with its full HTML). We keep only
// what EvalCore needs, and we cut long texts, so a hostile page cannot fill the database.
// Use it inside withSafePage():
//   await withSafePage(url, async ({ page }) => runAxe(page));
const { AxePuppeteer } = require('@axe-core/puppeteer');
const { UserError } = require('../services/errors');

const LIMITS = {
  maxNodesPerRule: 10, // elements kept as evidence for each rule
  maxHtmlLength: 200, // characters of HTML kept for each element
  maxTextLength: 300, // characters kept for other texts (messages, targets)
  maxTargetParts: 5, // selector parts kept (an element inside frames has several)
  timeoutMs: 30 * 1000, // longest time axe-core may run
};

// Removes control characters and cuts a text to a maximum length.
function cut(value, max) {
  const text = typeof value === 'string' ? value : '';
  // eslint-disable-next-line no-control-regex
  const clean = text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
  return clean.length > max ? `${clean.slice(0, max)}...` : clean;
}

function summarizeNode(node, limits) {
  const target = Array.isArray(node.target) ? node.target : [];
  return {
    target: target.slice(0, limits.maxTargetParts).map((part) => cut(Array.isArray(part) ? part.join(' ') : String(part), limits.maxTextLength)),
    html: cut(node.html, limits.maxHtmlLength),
    summary: cut(node.failureSummary, limits.maxTextLength),
  };
}

function summarizeRule(rule, limits, withNodes) {
  const nodes = Array.isArray(rule.nodes) ? rule.nodes : [];
  const summary = {
    id: cut(rule.id, 100),
    impact: typeof rule.impact === 'string' ? rule.impact : null,
    help: cut(rule.help, limits.maxTextLength),
    helpUrl: cut(rule.helpUrl, limits.maxTextLength),
    tags: Array.isArray(rule.tags) ? rule.tags.slice(0, 20).map((tag) => cut(tag, 50)) : [],
    nodeCount: nodes.length,
  };
  if (withNodes) summary.nodes = nodes.slice(0, limits.maxNodesPerRule).map((node) => summarizeNode(node, limits));
  return summary;
}

// Turns the raw axe-core result into the small result EvalCore keeps.
// Violations and incomplete rules keep example elements; passes keep only the counts.
function summarizeAxeResults(raw, limits = LIMITS) {
  const list = (value) => (Array.isArray(value) ? value : []);
  return {
    axeVersion: cut(raw && raw.testEngine && raw.testEngine.version, 30),
    violations: list(raw && raw.violations).map((rule) => summarizeRule(rule, limits, true)),
    incomplete: list(raw && raw.incomplete).map((rule) => summarizeRule(rule, limits, true)),
    passes: list(raw && raw.passes).map((rule) => summarizeRule(rule, limits, false)),
    inapplicable: list(raw && raw.inapplicable).map((rule) => cut(rule.id, 100)),
  };
}

// Runs axe-core on the page and returns the summary.
async function runAxe(page, options = {}) {
  const limits = { ...LIMITS, ...options.limits };
  let timer;
  const analysis = new AxePuppeteer(page).analyze();
  analysis.catch(() => {}); // avoids an unhandled error if the time limit wins first
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new UserError('The accessibility test took too long and was stopped.')), limits.timeoutMs);
  });
  try {
    return summarizeAxeResults(await Promise.race([analysis, timeout]), limits);
  } catch (err) {
    if (err instanceof UserError) throw err;
    throw new UserError('The accessibility test could not run on this page.');
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { runAxe, summarizeAxeResults, LIMITS };