// The scoring rubric. ALL the numbers that turn a measured value into a score from 0 to 5 are in this file,
// so the group or the doctor can change a limit here without touching the code of the engine.
// The text version of this rubric is the document "EvalCore Scoring Rubric (A1 to A20)" (a rebuilt version of Appendix A).
const RUBRIC_VERSION = 'appendix-a-percent-1';

// Higher is better (percentages). The first line that fits gives the score: { atLeast: 90, score: 4 } means "90 or more".
// { moreThan: 0, score: 1 } means "more than 0". If no line fits, the score is 0.
const PERCENT_BANDS = [
  { atLeast: 100, score: 5 },
  { atLeast: 90, score: 4 },
  { atLeast: 70, score: 3 },
  { atLeast: 40, score: 2 },
  { atLeast: 10, score: 1 },
];

const COOKIE_BANDS = [
  { atLeast: 100, score: 5 },
  { atLeast: 70, score: 4 },
  { atLeast: 40, score: 3 },
  { atLeast: 10, score: 2 },
  { moreThan: 0, score: 1 },
];

// Lower is better. { below: 2500, score: 5 } means "less than 2500". If no line fits, the score is 0.
// The value is first changed to the unit named in the comment and rounded to a whole number (see scoreCriterion.js).
const LOWER_BANDS = {
  // A11: milliseconds (the module measures seconds). 10 seconds exactly is still 1.
  A11: [
    { below: 2500, score: 5 },
    { below: 3000, score: 4 },
    { below: 4000, score: 3 },
    { below: 7000, score: 2 },
    { below: 10001, score: 1 },
  ],
  // A12: hundredths (0.10 = 10). Exactly 0.10 gives 4, like Appendix A.
  A12: [
    { below: 10, score: 5 },
    { below: 11, score: 4 },
    { below: 16, score: 3 },
    { below: 21, score: 2 },
    { below: 26, score: 1 },
  ],
  // A13: milliseconds. Exactly 200 ms gives 4, like Appendix A.
  A13: [
    { below: 200, score: 5 },
    { below: 201, score: 4 },
    { below: 301, score: 3 },
    { below: 401, score: 2 },
    { below: 601, score: 1 },
  ],
  // A15: whole KiB (the module measures MB: 1 MB = 1,000,000 bytes = 976.5625 KiB). 5,000 KiB exactly is still 1.
  A15: [
    { below: 500, score: 5 },
    { below: 1000, score: 4 },
    { below: 1500, score: 3 },
    { below: 2000, score: 2 },
    { below: 5001, score: 1 },
  ],
};

const A16 = {
  // The checks of A16 that must pass for the top scores (see securityMeasures.js).
  lateChecks: ['expiry', 'redirect'], // when only these fail: 2 or 3
  extraChecks: ['protocol', 'strength'], // old TLS version or weak key: the best score is 4
};

const A17 = {
  // Decision for the doctor: count the 2 extra headers (Referrer-Policy and Permissions-Policy)? Appendix A says 6 headers.
  includeExtras: true,
  extras: ['referrer', 'permissions'],
  // The number of headers found to the score.
  scoreByCount: { 0: 0, 1: 1, 2: 2, 3: 3, 4: 4, 5: 4, 6: 5 },
};

// The scale of the report: the rating of a score (the 2-decimal score is used, so 2.00 is "Needs Improvement").
const RATINGS = [
  { atLeast: 4.5, label: 'Excellent' },
  { atLeast: 3.5, label: 'Good' },
  { atLeast: 3.0, label: 'Acceptable' },
  { atLeast: 2.0, label: 'Needs Improvement' },
  { atLeast: 0, label: 'Poor' },
];

const DIMENSIONS = ['Accessibility', 'Usability', 'Performance', 'Security'];
const DIMENSION_OF = (code) => {
  const number = Number(String(code).slice(1));
  return DIMENSIONS[Math.floor((number - 1) / 5)];
};

module.exports = { RUBRIC_VERSION, PERCENT_BANDS, COOKIE_BANDS, LOWER_BANDS, A16, A17, RATINGS, DIMENSIONS, DIMENSION_OF };