import { cookiePair, createTestApp, registerUser, setCookies, type TestApp } from '../helpers/app';

describe('auth (e2e)', () => {
  let t: TestApp;
  beforeAll(async () => {
    t = await createTestApp();
  });
  afterAll(() => t.close());

  it('registers, sets an httpOnly refresh cookie and never returns the password hash', async () => {
    const res = await t.http
      .post('/api/v1/auth/register')
      .send({
        email: '  Owner@Example.LK ',
        password: 'correct-horse-battery',
        fullName: 'Nimal Perera',
      })
      .expect(201);

    expect(res.body.user.email).toBe('owner@example.lk');
    expect(res.body.accessToken).toEqual(expect.any(String));
    expect(res.body.tokenType).toBe('Bearer');
    expect(JSON.stringify(res.body)).not.toMatch(/passwordHash|argon2/);

    const cookie = setCookies(res.headers).find((c) => c.startsWith('fs_rt='));
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Strict/i);
    expect(cookie).toMatch(/Path=\/api\/v1\/auth/);
  });

  it('stores passwords as argon2id hashes', async () => {
    const user = await t.prisma.user.findUniqueOrThrow({ where: { email: 'owner@example.lk' } });
    expect(user.passwordHash.startsWith('$argon2id$')).toBe(true);
  });

  it('rejects a duplicate email with 409 EMAIL_TAKEN', async () => {
    const res = await t.http
      .post('/api/v1/auth/register')
      .send({ email: 'owner@example.lk', password: 'another-long-password', fullName: 'Someone' })
      .expect(409);
    expect(res.body.error.code).toBe('EMAIL_TAKEN');
  });

  it('validates input with field-level details', async () => {
    const res = await t.http
      .post('/api/v1/auth/register')
      .send({ email: 'not-an-email', password: 'short', fullName: 'X' })
      .expect(400);
    expect(res.body.error.code).toBe('VALIDATION_FAILED');
    const paths = (res.body.error.details as Array<{ path: string }>).map((d) => d.path);
    expect(paths).toEqual(expect.arrayContaining(['email', 'password', 'fullName']));
  });

  it('logs in and rejects a wrong password with the same error as an unknown email', async () => {
    await t.http
      .post('/api/v1/auth/login')
      .send({ email: 'owner@example.lk', password: 'correct-horse-battery' })
      .expect(200);

    const wrong = await t.http
      .post('/api/v1/auth/login')
      .send({ email: 'owner@example.lk', password: 'wrong-password' })
      .expect(401);
    const unknown = await t.http
      .post('/api/v1/auth/login')
      .send({ email: 'nobody@example.lk', password: 'wrong-password' })
      .expect(401);
    expect(wrong.body).toEqual(unknown.body);
    expect(wrong.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('requires a valid bearer token for protected routes', async () => {
    expect((await t.http.get('/api/v1/auth/me').expect(401)).body.error.code).toBe('UNAUTHORIZED');
    const bad = await t.http
      .get('/api/v1/auth/me')
      .set('Authorization', 'Bearer not.a.jwt')
      .expect(401);
    expect(bad.body.error.code).toBe('INVALID_TOKEN');

    const user = await registerUser(t.http, 'Kamala');
    const me = await t.http.get('/api/v1/auth/me').set(user.auth).expect(200);
    expect(me.body).toMatchObject({ id: user.id, email: user.email, businesses: [] });
  });

  describe('refresh token rotation', () => {
    it('rotates the refresh token on every use', async () => {
      const user = await registerUser(t.http);
      const first = cookiePair(user.cookies);

      const res = await t.http.post('/api/v1/auth/refresh').set('Cookie', first).expect(200);
      const second = cookiePair(setCookies(res.headers));
      expect(second).not.toBe(first);
      expect(res.body.accessToken).toEqual(expect.any(String));

      await t.http.post('/api/v1/auth/refresh').set('Cookie', second).expect(200);
    });

    it('revokes every session when a used refresh token is replayed', async () => {
      const user = await registerUser(t.http);
      const stolen = cookiePair(user.cookies);

      const legit = await t.http.post('/api/v1/auth/refresh').set('Cookie', stolen).expect(200);
      const current = cookiePair(setCookies(legit.headers));

      const replay = await t.http.post('/api/v1/auth/refresh').set('Cookie', stolen).expect(401);
      expect(replay.body.error.code).toBe('REFRESH_TOKEN_REUSED');

      // The legitimate, newer token is now revoked too.
      const after = await t.http.post('/api/v1/auth/refresh').set('Cookie', current).expect(401);
      expect(after.body.error.code).toBe('REFRESH_TOKEN_REUSED');

      const active = await t.prisma.session.count({ where: { userId: user.id, revokedAt: null } });
      expect(active).toBe(0);
    });

    it('rejects a missing or unknown refresh token', async () => {
      expect((await t.http.post('/api/v1/auth/refresh').expect(401)).body.error.code).toBe(
        'NO_REFRESH_TOKEN',
      );
      const res = await t.http
        .post('/api/v1/auth/refresh')
        .set('Cookie', 'fs_rt=forged')
        .expect(401);
      expect(res.body.error.code).toBe('INVALID_REFRESH_TOKEN');
    });

    it('logout revokes the session', async () => {
      const user = await registerUser(t.http);
      const cookie = cookiePair(user.cookies);
      await t.http.post('/api/v1/auth/logout').set('Cookie', cookie).expect(204);
      await t.http.post('/api/v1/auth/refresh').set('Cookie', cookie).expect(401);
    });
  });
});
