// Turns the saved scan and the report model into the simple data that the pages show.
// The text that comes from scanned websites is only cut here. The pages (EJS) escape it when they print it.
const { ratingFor } = require('../scoring');
const { ratingClass, siteName } = require('../viewHelpers');

const AREA_ICONS = { Accessibility: 'check', Usability: 'globe', Performance: 'clock', Security: 'shield' };
const CATEGORIES = ['Accessibility', 'Usability', 'Performance', 'Security'];

const HEADLINES = {
  Poor: ['Your website needs attention', 'Important issues may be making your website harder to use and less secure.'],
  'Needs Improvement': ['Your website needs attention', 'Several issues are worth fixing to make your website easier to use and safer.'],
  Acceptable: ['Your website is acceptable, with room to improve', 'Your website works, but a few improvements would raise its quality.'],
  Good: ['Your website is in good shape', 'Your website meets most of our criteria. A few fixes would make it even better.'],
  Excellent: ['Your website is in excellent shape', 'Your website meets nearly all of our criteria.'],
};


const DUBAI = 'Asia/Dubai';
const dayKey = (date) => new Intl.DateTimeFormat('en-CA', { timeZone: DUBAI }).format(date); // 2026-11-09
const timeText = (date) => new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', hour12: true, timeZone: DUBAI }).format(date);
const longDate = (date) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: DUBAI }).format(date);

// The date of a scan for the lists: "Today, 10:42 AM" or "9 June 2025" (table), "today at 10:42 AM" or "6 days ago" (recent scans).
function dateTexts(date, now = new Date()) {
  if (!date || Number.isNaN(date.getTime())) return { date: '', recentDate: '' };
  const days = Math.round((new Date(dayKey(now)) - new Date(dayKey(date))) / 86400000);
  if (days === 0) return { date: `Today, ${timeText(date)}`, recentDate: `today at ${timeText(date)}` };
  if (days === 1) return { date: `Yesterday, ${timeText(date)}`, recentDate: 'yesterday' };
  if (days > 1 && days < 7) return { date: longDate(date), recentDate: `${days} days ago` };
  return { date: longDate(date), recentDate: `on ${longDate(date)}` };
}

// "https://www.example.com/about?x=1" -> "/about"
function pathOf(address) {
  try {
    return new URL(address).pathname || '/';
  } catch (err) {
    return String(address || '');
  }
}

function plural(count, one, many) {
  return `${count} ${count === 1 ? one : many}`;
}

// One scan in a list (My scans, Recent scans).
function scanCard(scan) {
  const score = scan.overall_score === null || scan.overall_score === undefined ? null : Number(scan.overall_score);
  const hasScore = score !== null && Number.isFinite(score);
  const rating = hasScore ? ratingFor(score) : '';
  const when = scan.finished_at || scan.created_at;
  const date = when ? new Date(when) : null;
  return {
    id: scan.id,
    site: siteName(scan.final_url || scan.url),
    url: scan.url,
    status: scan.status,
    statusText: { queued: 'Waiting', running: 'In progress', done: 'Complete', failed: 'Failed' }[scan.status] || scan.status,
    hasScore,
    scoreText: hasScore ? score.toFixed(2) : '',
    rating,
    ratingClass: ratingClass(rating),
    ...dateTexts(date),
  };
}

// The page "Your scan results".
function resultsView(model) {
  const summary = model.summary;
  const [headline, sentence] = HEADLINES[summary.rating] || ['No score for this website yet', 'No criterion could be scored, so there is no overall score.'];
  const issuesBy = (name) => model.issues.filter((issue) => issue.dimension === name).length;
  const areas = model.summary.areas.map((area) => ({
    name: area.dimension,
    icon: AREA_ICONS[area.dimension] || 'check',
    score: area.score,
    ratingClass: area.score === null ? '' : ratingClass(ratingFor(area.score)),
    scoreText: area.score === null ? '-' : area.score.toFixed(1),
    hasScore: area.score !== null,
    detail: area.score === null ? 'Could not be scored' : issuesBy(area.dimension) === 0 ? 'No issues found' : `${plural(issuesBy(area.dimension), 'issue', 'issues')} found`,
  }));
  const numbers = model.pages.evaluated.map((page) => Number(page.overallText)).filter((value) => Number.isFinite(value));
  const lowest = model.pages.multi && numbers.length > 0 ? Math.min(...numbers) : null;
  const pages = model.pages.evaluated.map((page) => {
    const value = page.overallText === null ? NaN : Number(page.overallText);
    const hasScore = Number.isFinite(value);
    const rating = hasScore ? ratingFor(value) : '';
    return {
      url: page.url,
      path: pathOf(page.url),
      isMain: page.isMain,
      hasScore,
      scoreText: hasScore ? value.toFixed(1) : '-',
      rating,
      ratingClass: ratingClass(rating),
      isLowest: lowest !== null && hasScore && value === lowest,
    };
  });
  return {
    headline,
    sentence,
    overallText: summary.hasScore ? summary.overall.toFixed(2) : '-',
    hasScore: summary.hasScore,
    rating: summary.hasScore ? summary.rating : '',
    ratingClass: ratingClass(summary.rating),
    areas,
    pages,
    pagesCount: model.pages.count,
    skipped: model.pages.skipped,
    pagesNote: model.pages.note,
    multi: model.pages.multi,
  };
}

const iconOfSeverity = (severity) => (severity === 'Low' ? 'info' : 'warning');

// The page "Findings": the issues, grouped by severity. "category" filters by area. "evidenceByCode" has the evidence of each criterion.
function findingsView(model, category, evidenceByCode = new Map()) {
  const selected = CATEGORIES.includes(category) ? category : 'All';
  const visible = model.issues.filter((issue) => selected === 'All' || issue.dimension === selected);
  const groups = ['High', 'Medium', 'Low']
    .map((severity) => ({
      severity,
      key: severity.toLowerCase(),
      icon: iconOfSeverity(severity),
      items: visible
        .filter((issue) => issue.severity === severity)
        .map((issue) => ({ code: issue.code, category: issue.dimension, title: issue.criterion, description: issue.issue, severity, key: severity.toLowerCase(), icon: iconOfSeverity(severity), evidence: evidenceByCode.get(issue.code) || null })),
    }))
    .filter((group) => group.items.length > 0);
  return { selected, filters: ['All', ...CATEGORIES], groups, total: model.issues.length, shown: visible.length };
}

// The page "Recommendations", in the same order as the findings (the most serious first).
function recommendationsView(model) {
  const dimensionOf = new Map(model.issues.map((issue) => [issue.code, issue.dimension]));
  return model.recommendations.map((item, index) => ({
    number: String(index + 1).padStart(2, '0'),
    severity: item.severity,
    key: item.severity.toLowerCase(),
    icon: iconOfSeverity(item.severity),
    category: dimensionOf.get(item.code) || '',
    title: item.title,
    found: item.found,
    why: item.why,
    steps: item.steps,
  }));
}

module.exports = { dateTexts, scanCard, resultsView, findingsView, recommendationsView, CATEGORIES };