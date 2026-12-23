-- EvalCore database structure .
-- It is safe to run this file more than once.

-- People who use EvalCore. The password is stored as a hash, never as text.
CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- The database itself refuses an email that is not clean, even if a
-- bug in the program forgot to check it. The program saves emails in lower case,
-- so "Ali@x.com" and "ali@x.com" can never be two accounts.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'users_email_clean') THEN
    ALTER TABLE users ADD CONSTRAINT users_email_clean
      CHECK (email = lower(email) AND char_length(email) <= 254 AND email !~ '\s');
  END IF;
END $$;

-- The temporary demo user is not needed any more, because every scan now
-- belongs to the person who is logged in. This removes it (and its scans) once.
-- The password text is checked too, so a real person with this email is never removed.
DELETE FROM users WHERE email = 'demo@evalcore.local' AND password_hash = 'login-disabled';

-- The sessions of logged-in users. The program (connect-pg-simple)
-- reads and writes this table. Old rows are deleted automatically when they expire.
CREATE TABLE IF NOT EXISTS session (
  sid    VARCHAR NOT NULL PRIMARY KEY,
  sess   JSON NOT NULL,
  expire TIMESTAMP(6) NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_session_expire ON session (expire);

-- The 20 evaluation criteria of the framework.
CREATE TABLE IF NOT EXISTS criteria (
  id        SERIAL PRIMARY KEY,
  code      TEXT NOT NULL UNIQUE,
  dimension TEXT NOT NULL
            CHECK (dimension IN ('Accessibility', 'Usability', 'Performance', 'Security')),
  name      TEXT NOT NULL,
  standard  TEXT NOT NULL
);

-- One row for every website a user submits.
-- The id is a random UUID, so a report address cannot be guessed.
CREATE TABLE IF NOT EXISTS scans (
  id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  url           TEXT NOT NULL,
  final_url     TEXT,
  status        TEXT NOT NULL DEFAULT 'queued'
                CHECK (status IN ('queued', 'running', 'done', 'failed')),
  error_message TEXT,
  overall_score NUMERIC(3, 2) CHECK (overall_score BETWEEN 0 AND 5),
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
  started_at    TIMESTAMPTZ,
  finished_at   TIMESTAMPTZ
);

-- The pages that a scan evaluated: { evaluated: [{ url, role, overall, scores }], skipped: [{ url, reason }], note }.
-- A scan evaluates the submitted page and up to four more pages of the same website. "skipped" lists the pages that could not be used,
-- with the reason. Scans from before this change have no value (NULL) and count as one page.
ALTER TABLE scans ADD COLUMN IF NOT EXISTS pages JSONB;

-- The result of one criterion in one scan.
-- measured_value is the number the tool measured (for example 62.5 percent).
CREATE TABLE IF NOT EXISTS scan_results (
  id             SERIAL PRIMARY KEY,
  scan_id        UUID NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  criterion_id   INTEGER NOT NULL REFERENCES criteria(id),
  measured_value NUMERIC,
  score          INTEGER CHECK (score BETWEEN 0 AND 5),
  details        JSONB,
  note           TEXT,
  UNIQUE (scan_id, criterion_id)
);

-- The problems found in a scan, with a recommendation for each.
CREATE TABLE IF NOT EXISTS issues (
  id             SERIAL PRIMARY KEY,
  scan_id        UUID NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  criterion_id   INTEGER NOT NULL REFERENCES criteria(id),
  severity       TEXT NOT NULL CHECK (severity IN ('High', 'Medium', 'Low')),
  title          TEXT NOT NULL,
  description    TEXT,
  recommendation TEXT
);

-- The generated report files (PDF or HTML) of a scan.
CREATE TABLE IF NOT EXISTS reports (
  id         UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scan_id    UUID NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
  format     TEXT NOT NULL CHECK (format IN ('pdf', 'html')),
  file_path  TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (scan_id, format)
);

-- Indexes make the common searches faster.
CREATE INDEX IF NOT EXISTS idx_scans_user ON scans (user_id);
CREATE INDEX IF NOT EXISTS idx_scan_results_scan ON scan_results (scan_id);
CREATE INDEX IF NOT EXISTS idx_issues_scan ON issues (scan_id);

-- Fill the criteria table (names and standards follow Table 2 of Assignment 2).
INSERT INTO criteria (code, dimension, name, standard) VALUES
  ('A1', 'Accessibility', 'Alternative text for all images', 'WCAG 2.2 - 1.1.1 (Level A)'),
  ('A2', 'Accessibility', 'Sufficient color contrast ratio (min 4.5:1)', 'WCAG 2.2 - 1.4.3 (Level AA)'),
  ('A3', 'Accessibility', 'Keyboard navigation and focus visibility', 'WCAG 2.2 - 2.1.1 (Level A)'),
  ('A4', 'Accessibility', 'Arabic language support for assistive technologies', 'WCAG 2.2 - 3.1.1 (Level A)'),
  ('A5', 'Accessibility', 'Proper labeling of all interactive elements', 'WCAG 2.2 - 1.3.1 (Level A)'),
  ('A6', 'Usability', 'Visibility of system status and feedback', 'Nielsen Heuristic 1'),
  ('A7', 'Usability', 'Consistency of navigation and interface elements', 'Nielsen Heuristic 4'),
  ('A8', 'Usability', 'Error prevention in forms and booking actions', 'Nielsen Heuristic 5'),
  ('A9', 'Usability', 'User control over auto-advancing sliders', 'Nielsen Heuristic 3'),
  ('A10', 'Usability', 'Clarity of calls to action and service pages', 'Nielsen Heuristic 6'),
  ('A11', 'Performance', 'Largest Contentful Paint (LCP)', 'Core Web Vitals'),
  ('A12', 'Performance', 'Cumulative Layout Shift (CLS)', 'Core Web Vitals'),
  ('A13', 'Performance', 'Interaction to Next Paint (INP)', 'Core Web Vitals'),
  ('A14', 'Performance', 'Mobile responsiveness across devices', 'Core Web Vitals'),
  ('A15', 'Performance', 'Image optimization and page load size', 'Core Web Vitals'),
  ('A16', 'Security', 'HTTPS enforcement and SSL certificate validity', 'OWASP A02 / ISO 27001'),
  ('A17', 'Security', 'HTTP security headers (CSP, X-Frame-Options)', 'OWASP A05'),
  ('A18', 'Security', 'Protection against XSS and SQL injection', 'OWASP A03'),
  ('A19', 'Security', 'Cookie security attributes', 'OWASP A02'),
  ('A20', 'Security', 'Presence and completeness of privacy policy', 'ISO 27001/UAE Data Law')
ON CONFLICT (code) DO NOTHING;
