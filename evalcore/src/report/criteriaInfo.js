// The facts about the 20 criteria that the report needs: the name, the standard and the method of each one.
// The names and standards are the same as in the database (see src/db/schema.sql).
const DIMENSIONS = [
  { name: 'Accessibility', standard: 'WCAG 2.2', intro: 'Accessibility measures whether people with disabilities can perceive, understand and operate the page. The five criteria below follow the WCAG 2.2 standard and were checked with automated tests in a real browser.' },
  { name: 'Usability', standard: "Nielsen's Heuristics", intro: "Usability measures how easily visitors can complete their tasks on the page. The five criteria below follow Nielsen's usability heuristics. An AI model assessed each criterion against a written scale from 0 to 5, using facts and text extracted from the page." },
  { name: 'Performance', standard: 'Core Web Vitals', intro: 'Performance measures how quickly the page loads, how promptly it responds and how stable it remains while loading. The five criteria below follow the Core Web Vitals and were measured with Google Lighthouse, an interaction test and a mobile layout test.' },
  { name: 'Security', standard: 'OWASP and ISO/IEC 27001', intro: 'Security measures how well the website protects its visitors and their data. The five criteria below follow OWASP guidance and ISO/IEC 27001, and were assessed through checks of the HTTPS connection, the HTTP headers and the cookies, a passive OWASP ZAP scan, and a review of the privacy policy.' },
];

// How dangerous a problem of the criterion can be in real life (used with the score to set the severity in the GAP analysis):
//   3  severe    can expose the data or the session of visitors, or can completely block some visitors
//   2  serious   weakens the protection of visitors or excludes some of them, but less directly
//   1  moderate  makes the website harder or slower to use, but does not expose data and does not lock people out
const DANGER_LEVELS = {
  3: { name: 'Severe', meaning: "can expose the data or the session of visitors to attackers, or can completely prevent some visitors from using the website" },
  2: { name: 'Serious', meaning: 'weakens the protection of visitors, or excludes some of them, without causing direct harm on its own' },
  1: { name: 'Moderate', meaning: 'reduces the convenience or speed of the website, but neither exposes data nor prevents anyone from using it' },
};

const CRITERIA = [
  { code: 'A1', dimension: 'Accessibility', name: 'Alternative text for all images', standard: 'WCAG 2.2 - 1.1.1 (Level A)', method: 'Automated (axe-core)', danger: 2 },
  { code: 'A2', dimension: 'Accessibility', name: 'Sufficient color contrast ratio (min 4.5:1)', standard: 'WCAG 2.2 - 1.4.3 (Level AA)', method: 'Automated (axe-core)', danger: 2 },
  { code: 'A3', dimension: 'Accessibility', name: 'Keyboard navigation and focus visibility', standard: 'WCAG 2.2 - 2.1.1 (Level A)', method: 'Automated (keyboard test)', danger: 3 },
  { code: 'A4', dimension: 'Accessibility', name: 'Arabic language support for assistive technologies', standard: 'WCAG 2.2 - 3.1.1 (Level A)', method: 'Automated (language and direction scan)', danger: 2 },
  { code: 'A5', dimension: 'Accessibility', name: 'Proper labeling of all interactive elements', standard: 'WCAG 2.2 - 1.3.1 (Level A)', method: 'Automated (axe-core)', danger: 2 },
  { code: 'A6', dimension: 'Usability', name: 'Visibility of system status and feedback', standard: "Nielsen's Heuristic 1", method: 'AI review (rubric)', danger: 1 },
  { code: 'A7', dimension: 'Usability', name: 'Consistency of navigation and interface elements', standard: "Nielsen's Heuristic 4", method: 'AI review (rubric)', danger: 1 },
  { code: 'A8', dimension: 'Usability', name: 'Error prevention in forms and booking actions', standard: "Nielsen's Heuristic 5", method: 'AI review (rubric)', danger: 1 },
  { code: 'A9', dimension: 'Usability', name: 'User control over auto-advancing sliders', standard: "Nielsen's Heuristic 3", method: 'AI review (rubric)', danger: 1 },
  { code: 'A10', dimension: 'Usability', name: 'Clarity of calls to action and service pages', standard: "Nielsen's Heuristic 6", method: 'AI review (rubric)', danger: 1 },
  { code: 'A11', dimension: 'Performance', name: 'Largest Contentful Paint (LCP)', standard: 'Core Web Vitals', method: 'Automated (Lighthouse)', danger: 1 },
  { code: 'A12', dimension: 'Performance', name: 'Cumulative Layout Shift (CLS)', standard: 'Core Web Vitals', method: 'Automated (Lighthouse)', danger: 1 },
  { code: 'A13', dimension: 'Performance', name: 'Interaction to Next Paint (INP)', standard: 'Core Web Vitals', method: 'Lab test (middle of 3 runs); real visitors (Google CrUX) shown for comparison', danger: 1 },
  { code: 'A14', dimension: 'Performance', name: 'Mobile responsiveness across devices', standard: 'Core Web Vitals', method: 'Automated (mobile layout test)', danger: 1 },
  { code: 'A15', dimension: 'Performance', name: 'Image optimization and page load size', standard: 'Core Web Vitals', method: 'Automated (Lighthouse)', danger: 1 },
  { code: 'A16', dimension: 'Security', name: 'HTTPS enforcement and SSL certificate validity', standard: 'OWASP A02 / ISO 27001', method: 'Automated (TLS and certificate check)', danger: 3 },
  { code: 'A17', dimension: 'Security', name: 'HTTP security headers (CSP, X-Frame-Options)', standard: 'OWASP A05', method: 'Automated (HTTP header check)', danger: 2 },
  { code: 'A18', dimension: 'Security', name: 'Protection against XSS and SQL injection', standard: 'OWASP A03', method: 'Automated (OWASP ZAP)', danger: 3 },
  { code: 'A19', dimension: 'Security', name: 'Cookie security attributes', standard: 'OWASP A02', method: 'Automated (cookie check)', danger: 3 },
  { code: 'A20', dimension: 'Security', name: 'Presence and completeness of privacy policy', standard: 'ISO 27001 / UAE Data Law', method: 'Automated (policy reader and AI)', danger: 2 },
];

module.exports = { DIMENSIONS, CRITERIA, DANGER_LEVELS };