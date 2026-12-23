// The recommendation for each criterion. The report shows the recommendation of every criterion that did not get a
// score of 5. "why" explains why the problem matters, "steps" says what to do, and "references" names the sources (see REFERENCES).
const RECOMMENDATIONS = {
  A1: {
    title: 'Provide Text Alternatives for All Images',
    why: 'A text alternative describes the content or purpose of an image, so that screen readers can read it aloud to visitors who are blind or have low vision. Without it, those visitors receive no information from the image at all. WCAG 2.2 Success Criterion 1.1.1 requires a text equivalent for all non-text content.',
    steps: [
      'Add a concise alternative text (the alt attribute) to every meaningful image, including logos and icons that work as links, describing what the image shows or where the link leads.',
      'Give purely decorative images an empty alt attribute (alt=""), so that screen readers skip them instead of announcing meaningless file names.',
    ],
    references: ['wcag'],
  },
  A2: {
    title: 'Correct the Insufficient Color Contrast',
    why: 'When text does not stand out sufficiently from its background, it becomes difficult to read for people with low vision or colour-vision deficiencies, and for anyone reading in bright light. WCAG 2.2 Success Criterion 1.4.3 requires a contrast ratio of at least 4.5:1 for normal text.',
    steps: [
      'Darken the text colour, or change the background colour, of the elements listed in the evidence until the contrast ratio reaches at least 4.5:1.',
      'Verify every new colour combination with a contrast checker before it is published.',
    ],
    references: ['wcag'],
  },
  A3: {
    title: 'Make the Page Fully Operable with the Keyboard',
    why: 'Visitors who cannot use a mouse, including many people with motor disabilities and users of screen readers, depend on the Tab key to move through a page. Every control must therefore be reachable with the keyboard, and the page must show clearly which element currently has the focus (WCAG 2.2 Success Criteria 2.1.1 and 2.4.7).',
    steps: [
      'Use genuine buttons and links (the button and a elements) instead of clickable div elements, so that the keyboard can reach and activate them.',
      'Never remove the focus outline without providing a clear replacement, and ensure that a visible focus indicator appears on every interactive element.',
      'Add a "skip to main content" link at the top of the page, so that keyboard users do not have to move through the entire menu on every page.',
    ],
    references: ['wcag'],
  },
  A4: {
    title: 'Declare the Language and Text Direction Correctly',
    why: 'Screen readers rely on the lang attribute to select the correct voice and pronunciation, and browsers rely on the dir attribute to display text in the correct direction. Incorrect values make Arabic and English content difficult or impossible to follow. WCAG 2.2 Success Criterion 3.1.1 requires the language of the page to be identified.',
    steps: [
      'Set lang="ar" and dir="rtl" on Arabic pages, and lang="en" and dir="ltr" on English pages.',
      'Mark Arabic passages inside an English page with lang="ar", and do not label English text as Arabic.',
    ],
    references: ['wcag'],
  },
  A5: {
    title: 'Label Every Interactive Element',
    why: 'A button, link or form field without a label cannot be identified by a screen reader, so visitors who rely on one cannot tell what the element does. WCAG 2.2 Success Criterion 1.3.1 requires that the information and structure of a page can be determined by assistive technology.',
    steps: [
      'Add an accessible name (for example aria-label="Facebook") to every button or link that contains only an icon.',
      'Associate every form field with a visible label by using the label element and its for attribute.',
    ],
    references: ['wcag'],
  },
  A6: {
    title: 'Give Visitors Feedback After Their Actions',
    why: 'Visitors should always know what the website is doing in response to their actions. When feedback is missing, they cannot tell whether an action succeeded, and they may repeat it or abandon the task (Nielsen heuristic 1, visibility of system status).',
    steps: [
      'Display a clear confirmation message after every important action, such as submitting a form or making a booking.',
      'Show a loading indicator whenever a page or an action takes time, and highlight the current page in the navigation menu.',
    ],
    references: ['nielsen'],
  },
  A7: {
    title: 'Keep Navigation and Interface Elements Consistent',
    why: 'When the menu, the buttons and the terminology change from one page to another, visitors must relearn the website on every page, which slows them down and leads to mistakes (Nielsen heuristic 4, consistency and standards).',
    steps: [
      'Use the same menu, header, footer, button styles and terminology on all pages and in all language versions.',
      'Repair links that lead to error pages or to a page in the wrong language, and ensure that the same buttons exist in every language version.',
    ],
    references: ['nielsen'],
  },
  A8: {
    title: 'Strengthen Error Prevention in Forms',
    why: 'Forms that accept invalid input, or that report errors one at a time, force visitors to repeat their work and increase the likelihood that they will give up (Nielsen heuristic 5, error prevention).',
    steps: [
      'Mark the required fields clearly before the form is submitted.',
      'Validate all fields before submission and present every error together, with a clear message beside each affected field.',
      'Use appropriate input types and limits (for example, a valid date range), and ask for confirmation before actions that cannot be undone.',
    ],
    references: ['nielsen'],
  },
  A9: {
    title: 'Give Visitors Control Over Auto-Advancing Sliders',
    why: 'Content that moves by itself is difficult to read for many people, and it can be unusable for visitors with motor or attention disabilities. Visitors must be able to pause or stop it (Nielsen heuristic 3, user control and freedom, and WCAG 2.2 Success Criterion 2.2.2).',
    steps: [
      'Add a visible, working pause or stop control to every slider that advances automatically.',
      'If a slider does not need to advance by itself, switch the automatic movement off.',
    ],
    references: ['nielsen', 'wcag'],
  },
  A10: {
    title: 'Make Calls to Action Clear and Functional',
    why: 'A page without a clear next step leaves visitors uncertain about what to do, and a call to action that leads to the wrong place is worse than none (Nielsen heuristic 6, recognition rather than recall).',
    steps: [
      'Give the homepage and every service page one clear primary action, such as "Apply" or "Contact us".',
      'Verify that every button works and leads to the correct page, in both the English and the Arabic versions.',
    ],
    references: ['nielsen'],
  },
  A11: {
    title: 'Reduce the Time Until the Main Content Appears (LCP)',
    why: 'Largest Contentful Paint (LCP) is the time it takes for the main content of the page to become visible. A good result is 2.5 seconds or less. Slow pages lose visitors, particularly on mobile connections.',
    steps: [
      'Compress and resize the images, and use modern formats such as WebP or AVIF.',
      'Remove or defer the JavaScript and CSS that block the first display of the page.',
      'Use browser caching and a content delivery network (CDN), and load the main image of the page first.',
    ],
    references: ['cwv'],
  },
  A12: {
    title: 'Eliminate Unexpected Layout Shifts (CLS)',
    why: 'Cumulative Layout Shift (CLS) measures how much the page moves while it loads. A good result is 0.1 or less. A page that shifts unexpectedly causes visitors to click the wrong element and makes reading difficult.',
    steps: [
      'Specify the width and height of every image, video and embedded frame, so that space is reserved before it loads.',
      'Reserve space for banners and other content that loads late, and never insert new content above content that is already displayed.',
      'Animate with CSS transform instead of properties that change the layout.',
    ],
    references: ['cwv'],
  },
  A13: {
    title: 'Improve the Responsiveness of the Page (INP)',
    why: 'Interaction to Next Paint (INP) measures how quickly the page reacts when a visitor clicks, taps or types. A good result is 200 milliseconds or less. A slow reaction makes the page feel unresponsive and discourages interaction.',
    steps: [
      'Break up long JavaScript tasks, and remove or defer scripts that are not needed immediately, especially third-party scripts.',
      'Keep the code that runs after a click or a key press as short as possible.',
    ],
    references: ['cwv'],
  },
  A14: {
    title: 'Make the Website Fully Usable on Mobile Phones',
    why: 'Most visitors use a phone. If the page requires sideways scrolling, or if its buttons and text are too small, it becomes frustrating or impossible to use on a small screen.',
    steps: [
      'Add the viewport meta tag and do not block zooming.',
      'Use flexible widths so that no element is wider than the screen, and correct the elements that cause sideways scrolling.',
      'Make buttons and links at least 24 pixels wide and high, and use a readable text size.',
    ],
    references: ['cwv', 'wcag'],
  },
  A15: {
    title: 'Reduce the Page Size and Optimize the Images',
    why: 'Large pages load slowly, consume the data allowance of the visitor and delay the appearance of the main content, which affects the LCP result as well.',
    steps: [
      'Compress the images, use modern formats, and load images below the first screen only when they are needed (lazy loading).',
      'Remove unused JavaScript and CSS, and enable text compression (gzip or Brotli) on the server.',
    ],
    references: ['cwv'],
  },
  A16: {
    title: 'Correct the HTTPS Connection and the SSL Certificate',
    why: 'HTTPS protects the data that travels between the visitor and the website. A missing, invalid or soon-to-expire certificate causes browsers to display security warnings and exposes visitors to interception of their data (OWASP A02, cryptographic failures).',
    steps: [
      'Use a valid certificate from a trusted authority, and renew it before it expires.',
      'Redirect all plain HTTP requests to HTTPS.',
      'Allow only TLS 1.2 and TLS 1.3, and use strong encryption keys.',
    ],
    references: ['owasp'],
  },
  A17: {
    title: 'Add the Missing HTTP Security Headers',
    why: 'Security headers instruct the browser how to protect the visitor. OWASP identifies missing security headers as a common weakness that is easy to avoid (OWASP A05, security misconfiguration). The six headers evaluated are:',
    steps: [
      'Content-Security-Policy (CSP): controls which content the browser may load, and helps to prevent cross-site scripting.',
      'Strict-Transport-Security (HSTS): requires browsers to use HTTPS for every connection.',
      'X-Frame-Options: prevents other websites from displaying the page inside a frame (clickjacking).',
      'X-Content-Type-Options: stops the browser from guessing the type of a file (use the value nosniff).',
      'Referrer-Policy: controls how much address information is passed on to other websites.',
      'Permissions-Policy: controls which browser features the page is allowed to use.',
    ],
    references: ['owasp'],
  },
  A18: {
    title: 'Protect the Website Against XSS and SQL Injection',
    why: 'Cross-site scripting (XSS) and SQL injection allow attackers to run their own code in the visitor\'s browser or to read and modify the database through the website. Both can lead to stolen accounts and leaked personal data (OWASP A03, injection).',
    steps: [
      'Update or remove libraries and plugins that have known vulnerabilities.',
      'Validate all input on the server, encode all output, and use parameterized queries for database access.',
      'Add CSRF tokens to forms, and deploy a Content-Security-Policy header.',
    ],
    references: ['owasp'],
  },
  A19: {
    title: 'Secure the Cookie Attributes',
    why: 'Cookies that lack the correct attributes can be stolen or misused, for example to take over a visitor\'s session (OWASP A02).',
    steps: [
      'Add the Secure attribute, so that the cookie is sent only over HTTPS.',
      'Add the HttpOnly attribute, so that scripts running on the page cannot read the cookie.',
      'Add SameSite=Strict (or SameSite=Lax), so that other websites cannot use the cookie in their own requests.',
    ],
    references: ['owasp'],
  },
  A20: {
    title: 'Publish a Complete Privacy Policy',
    why: 'Visitors have a right to know what personal data is collected, for what purpose, where it is stored, and how they can request its deletion. The UAE Federal Decree-Law No. 45 of 2021 on the Protection of Personal Data requires organizations to provide this information.',
    steps: [
      'Publish a privacy policy in both English and Arabic, with a clearly visible link in the footer of every page.',
      'Cover what data is collected, how it is used, with whom it is shared, how long it is kept, how it is protected, the use of cookies, the rights of visitors (including the right to have their data deleted), a contact for privacy questions, and how changes to the policy are announced.',
    ],
    references: ['iapp'],
  },
};

const REFERENCES = {
  cwv: 'Google. (2023). Core Web Vitals. web.dev. https://web.dev/explore/learn-core-web-vitals',
  iapp: 'International Association of Privacy Professionals. (2020). Privacy policy best practices. https://iapp.org/resources/article/privacy-policy-best-practices/',
  nielsen: 'Nielsen, J. (2020). 10 usability heuristics for user interface design. Nielsen Norman Group. https://www.nngroup.com/articles/ten-usability-heuristics/',
  owasp: 'OWASP. (2021). OWASP Top Ten. https://owasp.org/www-project-top-ten/',
  wcag: 'World Wide Web Consortium (W3C). (2023). Web Content Accessibility Guidelines (WCAG) 2.2. https://www.w3.org/TR/WCAG22/',
};

module.exports = { RECOMMENDATIONS, REFERENCES };