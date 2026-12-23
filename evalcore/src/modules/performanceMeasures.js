// Turns the Lighthouse audits into the measured values of A11 and A12.
//
// A module only MEASURES. The score from 0 to 5 is given later by the Scoring Engine (Sprint 5),
// using the rubric of the project. So the values here are the plain numbers of the test:
//   A11  Largest Contentful Paint (LCP), in seconds.
//   A12  Cumulative Layout Shift (CLS), a number without a unit (0 means that nothing moved).
//   A15  Images and page size: the total size of the page in megabytes (1 MB = 1,000,000 bytes), as it is sent over the network.
//        The facts about the images (their size, the savings that are possible, images without a size, images with a
//        low resolution) are kept next to it in the measurement, as plain numbers, for the Scoring Engine.
//   A14  Mobile use: how many of five mobile checks passed (0 to 5), from our own test on a simulated phone
//        (src/browser/mobileLayout.js). The counts behind every check are kept in "details".
//   A13  Interaction to Next Paint (INP), in milliseconds. It is not measured by Lighthouse. Two sources:
//        our own lab test (src/browser/inpLab.js, the middle value of up to three runs) and the value of REAL visitors from
//        Google (Chrome UX Report, src/services/cruxClient.js, the last 28 days). Both numbers are kept. The lab value is the
//        measured value, because it shows the page as it is now (a fix is visible at the next scan). The real value is kept
//        next to it for comparison, and it is the measured value only when there is no lab value.
//
// These are LAB values: Lighthouse loads the page once, on a simulated phone with a slow 4G network (the setting
// of PageSpeed Insights). They are not the values of real visitors, and they change a little from one test to the
// next, most on heavy pages. The measurement keeps the setting, so a value is never shown without its context.

const { CHECKS, CHECK_NAMES, MOBILE_LAYOUT } = require('../browser/mobileLayout');

const LCP_AUDIT = 'largest-contentful-paint';
const CLS_AUDIT = 'cumulative-layout-shift';

// Lighthouse adds this warning when the page never became quiet before its time limit.
const SLOW_WARNING = /loaded too slowly/i;
const SLOW_NOTE = 'Lighthouse reported that the page loaded very slowly, so this value may be incomplete.';

// The number of an audit, or null if the audit has no usable number (it failed, or does not apply to the page).
function numberOf(audit) {
  if (!audit || audit.errorMessage || audit.scoreDisplayMode === 'error') return null;
  if (typeof audit.numericValue !== 'number' || !Number.isFinite(audit.numericValue) || audit.numericValue < 0) return null;
  return audit.numericValue;
}

function describeRun(run) {
  return { formFactor: (run && run.formFactor) || '', throttling: (run && run.throttling) || '', lab: true };
}

const slowPage = (run) => Boolean(run) && Array.isArray(run.warnings) && run.warnings.some((warning) => SLOW_WARNING.test(String(warning)));

// A11: the time until the largest text or image is shown. Lighthouse gives milliseconds. We keep whole
// milliseconds, written in seconds, so the value is exact (for example 2.345) and never rounded across a limit.
function measureLcp(audits, run) {
  const ms = numberOf(audits[LCP_AUDIT]);
  if (ms === null) return null;
  const wholeMs = Math.round(ms);
  const result = {
    measuredValue: wholeMs / 1000,
    measurement: { unit: 'seconds', metric: LCP_AUDIT, applicable: true, valueMs: wholeMs, ...describeRun(run) },
  };
  if (slowPage(run)) result.note = SLOW_NOTE;
  return result;
}

// A12: how much the visible page moves while it loads. Four decimals are kept (Lighthouse gives more), which is
// much finer than the limits of the rubric (0.1 and 0.25).
function measureCls(audits, run) {
  const value = numberOf(audits[CLS_AUDIT]);
  if (value === null) return null;
  const result = {
    measuredValue: Math.round(value * 10000) / 10000,
    measurement: { unit: 'score', metric: CLS_AUDIT, applicable: true, ...describeRun(run) },
  };
  if (slowPage(run)) result.note = SLOW_NOTE;
  return result;
}

// A13: the INP in milliseconds, from the result of the INP test (see inpLab.js). It is a LAB value: it measures the
// interactions that our test chose, on a simulated phone, and it is usually higher than the value of real visitors.
// "reliable" is false when fewer than MIN_INTERACTIONS interactions were measured: the value is kept, but a person
// or the Scoring Engine can see that it rests on very little.
const INP_METRIC = 'inp';
const MIN_INTERACTIONS = 3;

function measureInpLab(inp) {
  if (!inp || typeof inp.inpMs !== 'number' || !Number.isFinite(inp.inpMs) || inp.inpMs < 0) return null;
  const valueMs = Math.round(inp.inpMs);
  // When every interaction was too fast for Chrome to write an entry (16 ms), the evidence is the number of events delivered.
  const evidence = inp.belowFloor ? inp.delivered || 0 : inp.interactionCount || 0;
  const reliable = evidence >= MIN_INTERACTIONS;
  const runs = Array.isArray(inp.runs) ? inp.runs : [];
  const result = {
    measuredValue: valueMs,
    measurement: {
      unit: 'milliseconds',
      metric: INP_METRIC,
      source: 'lab',
      applicable: true,
      lab: true,
      formFactor: inp.formFactor || '',
      cpuSlowdown: inp.cpuSlowdown || 1,
      valueMs,
      lowerBound: Boolean(inp.lowerBound),
      upperBound: Boolean(inp.belowFloor),
      runCount: runs.length || 1,
      runsMs: runs.map((run) => run.inpMs).filter((ms) => typeof ms === 'number'),
      interactionCount: inp.interactionCount || 0,
      reliable,
      minInteractions: MIN_INTERACTIONS,
    },
  };
  if (inp.lowerBound) result.note = `The page did not show the next picture within ${valueMs} ms after a tap, so the INP is ${valueMs} ms or more.`;
  else if (inp.belowFloor) result.note = 'All interactions were answered in less than 16 ms.';
  else if (!reliable) result.note = `Only ${evidence} interaction${evidence === 1 ? '' : 's'} could be measured, so this value rests on very little.`;
  return result;
}

// A13, real visitors: the 75th percentile of the INP of the last 28 days, from Google (see cruxClient.js). "level" says
// if it is the value of this page or of the whole site (Google has no data for pages with few visitors).
function measureInpField(field) {
  if (!field || field.available !== true || typeof field.p75Ms !== 'number' || !Number.isFinite(field.p75Ms) || field.p75Ms < 0) return null;
  const valueMs = Math.round(field.p75Ms);
  const level = field.level === 'site' ? 'site' : 'page';
  const result = {
    measuredValue: valueMs,
    measurement: {
      unit: 'milliseconds',
      metric: INP_METRIC,
      source: 'field',
      applicable: true,
      lab: false,
      formFactor: field.formFactor === 'DESKTOP' ? 'desktop' : 'mobile',
      valueMs,
      percentile: 75,
      level,
      good: field.good === undefined ? null : field.good,
      needsImprovement: field.needsImprovement === undefined ? null : field.needsImprovement,
      poor: field.poor === undefined ? null : field.poor,
      periodFirst: field.periodFirst || null,
      periodLast: field.periodLast || null,
      reliable: true,
    },
  };
  if (level === 'site') result.note = 'This is the INP of real visitors of the whole site, because Google has no data for this exact page.';
  return result;
}

// A14: the number of mobile checks that passed (from 0 to 5), from the mobile layout test (see mobileLayout.js).
// The note names the checks that did not pass.
function measureMobileLayout(layout) {
  if (!layout || layout.measured !== true || !layout.checks || typeof layout.checks !== 'object') return null;
  const total = CHECKS.length;
  const passedNames = CHECKS.filter((name) => layout.checks[name] && layout.checks[name].passed === true);
  const failedNames = CHECKS.filter((name) => !passedNames.includes(name));
  const passed = passedNames.length;
  const result = {
    measuredValue: passed,
    measurement: {
      unit: 'checks',
      metric: 'mobile-layout',
      source: 'lab',
      applicable: true,
      lab: true,
      formFactor: 'mobile',
      passed,
      total,
      widths: Array.isArray(layout.widths) ? layout.widths.map((item) => item.width) : [...MOBILE_LAYOUT.widths],
      checks: Object.fromEntries(CHECKS.map((name) => [name, passedNames.includes(name)])),
    },
  };
  if (failedNames.length > 0) result.note = `Not passed: ${failedNames.map((name) => CHECK_NAMES[name]).join(', ')}.`;
  return result;
}

// A15: the size of the page and the facts about its images. All numbers come from Lighthouse audits; no text of the
// website is copied. A fact that its audit could not give is null ("unknown"), and never 0.
const BYTE_WEIGHT_AUDIT = 'total-byte-weight';
const SUMMARY_AUDIT = 'resource-summary';
const IMAGE_DELIVERY_AUDIT = 'image-delivery-insight';
const IMAGE_SIZE_AUDIT = 'image-size-responsive';
const UNSIZED_AUDIT = 'unsized-images';
const RESOURCE_TYPES = ['document', 'stylesheet', 'script', 'font', 'image', 'media', 'other'];
// The lists of Lighthouse are cut to this number of items (see PRUNE in lighthouseRunner.js). A count at the limit is "at least".
const LIST_LIMIT = 10;

const bytesOf = (value) => (typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.round(value) : null);
const shareOf = (part, whole) => (part === null || whole === null || whole <= 0 ? null : Math.min(Math.round((part / whole) * 1000) / 1000, 1));
const usable = (audit) => Boolean(audit) && !audit.errorMessage && audit.scoreDisplayMode !== 'error';
const itemsOf = (audit) => (audit && audit.details && Array.isArray(audit.details.items) ? audit.details.items.filter((item) => item && typeof item === 'object') : []);

// The number of items of an audit list. null if the audit gave no usable answer.
function countOf(audit) {
  if (!usable(audit)) return null;
  const count = itemsOf(audit).length;
  return { count, atLeast: count >= LIST_LIMIT };
}

function resourceSummary(audit) {
  const byType = {};
  let total = null;
  let requests = null;
  if (usable(audit)) {
    for (const item of itemsOf(audit)) {
      const bytes = bytesOf(item.transferSize);
      const count = typeof item.requestCount === 'number' && Number.isFinite(item.requestCount) && item.requestCount >= 0 ? Math.round(item.requestCount) : null;
      if (item.resourceType === 'total') {
        total = bytes;
        requests = count;
      } else if (RESOURCE_TYPES.includes(item.resourceType) && bytes !== null) {
        byType[item.resourceType] = { requests: count, bytes };
      }
    }
  }
  return { byType, total, requests };
}

function measureImages(audits, run) {
  const weightAudit = audits[BYTE_WEIGHT_AUDIT];
  const totalBytes = usable(weightAudit) ? bytesOf(weightAudit.numericValue) : null;
  if (totalBytes === null) return null;
  const summary = resourceSummary(audits[SUMMARY_AUDIT]);
  const image = summary.byType.image || null;
  const imageBytes = image ? image.bytes : null;

  // The savings that are possible with better images (formats, compression, size). When the audit does not apply
  // (no image to improve), there is nothing to save.
  const deliveryAudit = audits[IMAGE_DELIVERY_AUDIT];
  let savingBytes = null;
  if (usable(deliveryAudit)) {
    const debug = deliveryAudit.details && deliveryAudit.details.debugData;
    const fromDebug = bytesOf(debug && debug.wastedBytes);
    savingBytes = fromDebug !== null ? fromDebug : itemsOf(deliveryAudit).reduce((sum, item) => sum + (bytesOf(item.wastedBytes) || 0), 0);
  }
  const imagesToImprove = countOf(deliveryAudit);
  const lowResolution = countOf(audits[IMAGE_SIZE_AUDIT]);
  const withoutSize = countOf(audits[UNSIZED_AUDIT]);

  const result = {
    measuredValue: Math.round(totalBytes / 1000) / 1000,
    measurement: {
      unit: 'megabytes',
      metric: BYTE_WEIGHT_AUDIT,
      applicable: true,
      valueBytes: totalBytes,
      requests: summary.requests,
      byType: summary.byType,
      images: {
        bytes: imageBytes,
        requests: image ? image.requests : null,
        shareOfPage: shareOf(imageBytes, summary.total),
        possibleSavingBytes: savingBytes,
        possibleSavingShareOfImages: shareOf(savingBytes, imageBytes),
        toImprove: imagesToImprove,
        lowResolution,
        withoutSize,
      },
      ...describeRun(run),
    },
  };
  if (slowPage(run)) result.note = SLOW_NOTE;
  return result;
}

// What to write when the main audit of a criterion has no usable number.
const UNMEASURED_NOTES = {
  A11: 'The Largest Contentful Paint could not be measured on this page.',
  A12: 'The Cumulative Layout Shift could not be measured on this page.',
  A13: 'The Interaction to Next Paint could not be measured on this page.',
  A14: 'The mobile layout could not be measured on this page.',
  A15: 'The size of the page and its images could not be measured.',
};

const MEASURES = { A11: measureLcp, A12: measureCls, A15: measureImages };

module.exports = { measureLcp, measureCls, measureInpLab, measureInpField, measureMobileLayout, measureImages, LIST_LIMIT, MEASURES, UNMEASURED_NOTES, LCP_AUDIT, CLS_AUDIT, SLOW_NOTE, INP_METRIC, MIN_INTERACTIONS };
