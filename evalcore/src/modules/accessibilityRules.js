// Which axe-core rules belong to which Accessibility criterion.
// A rule belongs to exactly one criterion, so no problem is counted twice.
//
// A3 (keyboard navigation and focus visibility) has no axe-core rules here on purpose.
// axe-core cannot press the Tab key, so A3 gets its own test.
const RULES_BY_CRITERION = Object.freeze({
  // A1: alternative text for all images
  A1: Object.freeze(['image-alt', 'input-image-alt', 'area-alt', 'role-img-alt', 'svg-img-alt', 'object-alt']),
  // A2: sufficient colour contrast (min 4.5:1)
  A2: Object.freeze(['color-contrast']),
  // A4: language attributes (it also has the Arabic checks)
  A4: Object.freeze(['html-has-lang', 'html-lang-valid', 'html-xml-lang-mismatch', 'valid-lang']),
  // A5: proper labelling of interactive elements
  A5: Object.freeze([
    'label',
    'select-name',
    'button-name',
    'link-name',
    'input-button-name',
    'form-field-multiple-labels',
    'aria-input-field-name',
    'aria-toggle-field-name',
    'aria-command-name',
  ]),
});

// Some rules pass for EVERY element they look at, even when another rule already counts
// that element (for example "form-field-multiple-labels" passes for each form field, and the
// field is also counted by "label"). If these passes were counted, the same element would be
// counted twice and the percentage would be too high. For these rules, only a failure counts.
const FAILURE_ONLY_RULES = Object.freeze(['form-field-multiple-labels']);

module.exports = { RULES_BY_CRITERION, FAILURE_ONLY_RULES };