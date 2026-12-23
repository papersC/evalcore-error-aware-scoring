const { createUserRepository } = require('../src/db/userRepository');

// A fake database connection. It remembers every query and answers with the rows we give it.
function fakePool(result = { rows: [], rowCount: 0 }) {
  return { query: jest.fn().mockResolvedValue(result) };
}

// The text that an attacker could type in a form.
const ATTACK = "x'; DROP TABLE users; --";

describe('createUser', () => {
  test('saves the email and the hash with placeholders and returns the new user', async () => {
    const created = { id: 7, email: 'ali@example.com', created_at: new Date() };
    const pool = fakePool({ rows: [created], rowCount: 1 });
    const result = await createUserRepository(pool).createUser({ email: 'ali@example.com', passwordHash: 'scrypt$hash' });

    expect(result).toBe(created);
    const [sql, values] = pool.query.mock.calls[0];
    expect(sql).toContain('INSERT INTO users');
    expect(sql).toContain('$1');
    expect(sql).toContain('$2');
    expect(values).toEqual(['ali@example.com', 'scrypt$hash']);
  });

  test('lets the database refuse a second user with the same email (ON CONFLICT DO NOTHING) and returns null', async () => {
    const pool = fakePool({ rows: [], rowCount: 0 });
    const result = await createUserRepository(pool).createUser({ email: 'ali@example.com', passwordHash: 'h' });
    expect(result).toBeNull();
    expect(pool.query.mock.calls[0][0]).toContain('ON CONFLICT (email) DO NOTHING');
  });

  test('never returns the password hash', async () => {
    const pool = fakePool({ rows: [{ id: 1, email: 'a@b.co', created_at: 1 }], rowCount: 1 });
    await createUserRepository(pool).createUser({ email: 'a@b.co', passwordHash: 'h' });
    const sql = pool.query.mock.calls[0][0];
    expect(sql).toMatch(/RETURNING id, email, created_at/);
    expect(sql).not.toMatch(/RETURNING[^;]*password_hash/);
  });

  test('a database error is passed on (the route shows a short message)', async () => {
    const pool = { query: jest.fn().mockRejectedValue(new Error('connection lost')) };
    await expect(createUserRepository(pool).createUser({ email: 'a@b.co', passwordHash: 'h' })).rejects.toThrow('connection lost');
  });
});

describe('findByEmail', () => {
  test('searches with a placeholder and returns the user', async () => {
    const user = { id: 3, email: 'ali@example.com', password_hash: 'h', created_at: 1 };
    const pool = fakePool({ rows: [user], rowCount: 1 });
    expect(await createUserRepository(pool).findByEmail('ali@example.com')).toBe(user);
    const [sql, values] = pool.query.mock.calls[0];
    expect(sql).toContain('WHERE email = $1');
    expect(values).toEqual(['ali@example.com']);
  });

  test('returns null when there is no such user', async () => {
    expect(await createUserRepository(fakePool()).findByEmail('nobody@example.com')).toBeNull();
  });
});

describe('updatePasswordHash', () => {
  test('changes one user by id, with placeholders, and says true', async () => {
    const pool = fakePool({ rows: [], rowCount: 1 });
    expect(await createUserRepository(pool).updatePasswordHash(5, 'new-hash')).toBe(true);
    const [sql, values] = pool.query.mock.calls[0];
    expect(sql).toContain('WHERE id = $1');
    expect(values).toEqual([5, 'new-hash']);
  });

  test('says false when no user was changed', async () => {
    expect(await createUserRepository(fakePool({ rows: [], rowCount: 0 })).updatePasswordHash(99, 'h')).toBe(false);
  });
});

describe('protection against SQL injection', () => {
  test('text typed by a person is never part of the SQL text, only of the values', async () => {
    const pool = fakePool();
    const repository = createUserRepository(pool);
    await repository.createUser({ email: ATTACK, passwordHash: ATTACK });
    await repository.findByEmail(ATTACK);
    await repository.updatePasswordHash(1, ATTACK);

    expect(pool.query).toHaveBeenCalledTimes(3);
    for (const [sql, values] of pool.query.mock.calls) {
      expect(sql).not.toContain('DROP');
      expect(sql).not.toContain(ATTACK);
      expect(values).toContain(ATTACK);
    }
  });

  test('every query in the file uses placeholders and no query is built with a template or a plus sign', () => {
    const source = require('fs').readFileSync(require.resolve('../src/db/userRepository'), 'utf8');
    expect(source).not.toMatch(/\$\{/); // no ${...} inside the queries
    expect(source).not.toMatch(/['"`]\s*\+\s*\w+/); // no 'text' + variable
  });
});