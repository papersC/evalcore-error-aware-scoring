const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const read = (name) => fs.readFileSync(path.join(ROOT, name), 'utf8');
const lines = (text) => text.split(/\r?\n/).map((line) => line.trim());

describe('the .gitignore file', () => {
  test('keeps the .env file (the real secrets) out of Git', () => {
    expect(lines(read('.gitignore'))).toContain('.env');
  });

  test('keeps node_modules out of Git', () => {
    expect(lines(read('.gitignore')).some((line) => /^\/?node_modules\/?$/.test(line))).toBe(true);
  });
});

describe('the .env.example file (it is committed, so it must hold no real secret)', () => {
  const values = {};
  for (const line of lines(read('.env.example'))) {
    const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
    if (match) values[match[1]] = match[2];
  }

  test('SESSION_SECRET and the API keys are empty', () => {
    expect(values.SESSION_SECRET).toBe('');
    expect(values.ZAP_API_KEY).toBe('');
    expect(values.CRUX_API_KEY).toBe('');
  });

  test('the database password is only a clear example text', () => {
    expect(values.DB_PASSWORD).toMatch(/^put-your-/);
  });

  test('every setting whose name looks secret is empty or an example text', () => {
    for (const [name, value] of Object.entries(values)) {
      if (/SECRET|PASSWORD|KEY|TOKEN/.test(name)) expect(value === '' || /^put-your-/.test(value)).toBe(true);
    }
  });
});

// The values of the real .env file must never be written in the code. (If there is no
// .env file, for example on another computer, this test has nothing to look for.)
describe('the secret values of the real .env file', () => {
  function secretValues() {
    const file = path.join(ROOT, '.env');
    if (!fs.existsSync(file)) return [];
    const found = [];
    for (const line of lines(fs.readFileSync(file, 'utf8'))) {
      const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
      if (match && /SECRET|PASSWORD|KEY|TOKEN/.test(match[1])) {
        const value = match[2].replace(/^["']|["']$/g, '');
        if (value.length >= 12) found.push(value);
      }
    }
    return found;
  }

  function sourceFiles(dir, found = []) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      if (['node_modules', '.git', 'coverage'].includes(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) sourceFiles(full, found);
      else if (!/^\.env($|\.)/.test(entry.name) && !/\.(png|jpg|ico|zip)$/i.test(entry.name)) found.push(full);
    }
    return found;
  }

  test('do not appear in any file of the project (except .env itself)', () => {
    const secrets = secretValues();
    if (secrets.length === 0) return;
    const files = sourceFiles(ROOT);
    expect(files.length).toBeGreaterThan(10); // the search really looked at the project
    const leaks = files.filter((file) => {
      const text = fs.readFileSync(file, 'utf8');
      return secrets.some((value) => text.includes(value));
    });
    expect(leaks.map((file) => path.relative(ROOT, file))).toEqual([]);
  });
});
