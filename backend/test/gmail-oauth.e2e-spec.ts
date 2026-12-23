import {
  GmailFixtures,
  GOOGLE_ACCESS,
  GOOGLE_CODE,
  GOOGLE_REFRESH,
  GMAIL_SCOPE,
} from './gmail-fixtures';

describe('Gmail OAuth (e2e)', () => {
  const fx = new GmailFixtures();

  beforeAll(async () => fx.start());
  beforeEach(async () => fx.reset());
  afterAll(async () => fx.close());

  it('requires authentication for every Gmail and inbox route', async () => {
    for (const [method, path] of [
      ['GET', '/api/v1/integrations/gmail'],
      ['POST', '/api/v1/integrations/gmail/connect'],
      ['GET', '/api/v1/integrations/gmail/callback?state=x&code=x'],
      ['POST', '/api/v1/integrations/gmail/sync'],
      ['DELETE', '/api/v1/integrations/gmail'],
      ['GET', '/api/v1/inbox/summary'],
      ['GET', '/api/v1/inbox/emails'],
      ['PATCH', '/api/v1/inbox/emails/00000000-0000-7000-8000-000000000001'],
      ['DELETE', '/api/v1/inbox/emails/00000000-0000-7000-8000-000000000001'],
    ] as const) {
      expect((await fx.request(method, path)).statusCode).toBe(401);
    }
  });

  it('rejects every Gmail and inbox write without CSRF or with a foreign Origin', async () => {
    const session = await fx.session();
    for (const [method, path, payload] of [
      ['POST', '/api/v1/integrations/gmail/connect', { acknowledgeAiProcessing: true }],
      ['POST', '/api/v1/integrations/gmail/sync', undefined],
      ['DELETE', '/api/v1/integrations/gmail', undefined],
      ['PATCH', '/api/v1/inbox/emails/00000000-0000-7000-8000-000000000001', { handled: true }],
      ['DELETE', '/api/v1/inbox/emails/00000000-0000-7000-8000-000000000001', undefined],
    ] as const) {
      expect((await fx.request(method, path, session, payload, false)).statusCode).toBe(403);
      expect(
        (await fx.request(method, path, session, payload, true, 'https://attacker.example'))
          .statusCode,
      ).toBe(403);
    }
  });

  it('requires AI processing acknowledgment and returns a read-only offline PKCE authorization URL', async () => {
    const session = await fx.session();
    expect(
      (await fx.request('POST', '/api/v1/integrations/gmail/connect', session, {})).statusCode,
    ).toBe(400);
    const response = await fx.request('POST', '/api/v1/integrations/gmail/connect', session, {
      acknowledgeAiProcessing: true,
    });
    const authorize = new URL((JSON.parse(response.body) as { authorizeUrl: string }).authorizeUrl);
    const state = authorize.searchParams.get('state');
    expect(response.statusCode).toBe(200);
    expect(authorize.searchParams.get('access_type')).toBe('offline');
    expect(authorize.searchParams.get('prompt')).toBe('consent');
    expect(authorize.searchParams.get('scope')).toContain(GMAIL_SCOPE);
    expect(state).toBeTruthy();
    expect(authorize.searchParams.get('redirect_uri')).toContain(
      '/api/v1/integrations/gmail/callback',
    );
    expect(authorize.searchParams.get('code_challenge')).toBeTruthy();
    expect(authorize.searchParams.get('code_challenge_method')).toBe('S256');
    if (state) fx.createdStates.add(state);
  });

  it('stores callback tokens encrypted, sets consent, audits, flashes once and redirects to the fixed URL', async () => {
    const session = await fx.session();
    const { callback } = await fx.connect(
      session,
      `code=${GOOGLE_CODE}&iss=https%3A%2F%2Faccounts.google.com`,
    );
    expect(callback.statusCode).toBe(302);
    expect(callback.headers.location).toBe(`${fx.config.webOrigin}/#inbox`);
    expect(callback.body).not.toContain('{');
    const connection = await fx.prisma.oAuthConnection.findFirstOrThrow({
      where: { userId: session.user.id, provider: 'GMAIL' },
    });
    expect(connection.providerLogin).toBe(fx.userinfo.email);
    expect(connection.accessTokenEnc).toMatch(/^v1\./);
    expect(connection.accessTokenEnc).not.toContain(GOOGLE_ACCESS);
    expect(connection.refreshTokenEnc).toMatch(/^v1\./);
    expect(connection.refreshTokenEnc).not.toContain(GOOGLE_REFRESH);
    const syncState = await fx.prisma.emailSyncState.findFirstOrThrow({
      where: { userId: session.user.id },
    });
    expect(syncState.aiConsentAt).toBeInstanceOf(Date);
    expect(
      await fx.prisma.auditLog.count({ where: { userId: session.user.id, reason: 'gmail_oauth' } }),
    ).toBe(1);
    const first = await fx.request('GET', '/api/v1/integrations/gmail', session);
    const second = await fx.request('GET', '/api/v1/integrations/gmail', session);
    expect(JSON.parse(first.body)).toMatchObject({ flash: { type: 'success', code: 'connected' } });
    expect(JSON.parse(second.body)).toMatchObject({ flash: null });
  });

  it('redirects a callback with missing state and never returns JSON', async () => {
    const session = await fx.session();
    const response = await fx.request(
      'GET',
      `/api/v1/integrations/gmail/callback?code=${GOOGLE_CODE}`,
      session,
    );
    expect(response.statusCode).toBe(302);
    expect(response.headers.location).toBe(`${fx.config.webOrigin}/#inbox`);
    expect(response.headers['content-type'] ?? '').not.toContain('application/json');
  });

  it('redirects a callback with an unknown state without exchanging a token', async () => {
    const session = await fx.session();
    const response = await fx.request(
      'GET',
      `/api/v1/integrations/gmail/callback?state=unknown-state&code=${GOOGLE_CODE}`,
      session,
    );
    expect(response.statusCode).toBe(302);
    expect(fx.googleRequests.filter((item) => item.path === '/token')).toHaveLength(0);
    expect(await fx.prisma.oAuthConnection.count()).toBe(0);
  });

  it('rejects replayed OAuth state with a redirect and no second token exchange', async () => {
    const session = await fx.session();
    const result = await fx.connect(session);
    expect(result.callback.statusCode).toBe(302);
    const replay = await fx.request(
      'GET',
      `/api/v1/integrations/gmail/callback?state=${result.state}&code=${GOOGLE_CODE}`,
      session,
    );
    expect(replay.statusCode).toBe(302);
    expect(fx.googleRequests.filter((item) => item.path === '/token')).toHaveLength(1);
  });

  it('rejects expired OAuth state with a redirect', async () => {
    const session = await fx.session();
    const response = await fx.request('POST', '/api/v1/integrations/gmail/connect', session, {
      acknowledgeAiProcessing: true,
    });
    const state = new URL(
      (JSON.parse(response.body) as { authorizeUrl: string }).authorizeUrl,
    ).searchParams.get('state');
    expect(state).toBeTruthy();
    if (!state) throw new Error('OAuth state missing');
    fx.createdStates.add(state);
    await fx.redis.setWithTtl(
      `oauth:state:${(await import('node:crypto')).createHash('sha256').update(state).digest('hex')}`,
      JSON.stringify({ userId: session.user.id, provider: 'GMAIL', acknowledgeAiProcessing: true }),
      1,
    );
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const callback = await fx.request(
      'GET',
      `/api/v1/integrations/gmail/callback?state=${state}&code=${GOOGLE_CODE}`,
      session,
    );
    expect(callback.statusCode).toBe(302);
    expect(fx.googleRequests.filter((item) => item.path === '/token')).toHaveLength(0);
  });

  it("rejects another user's OAuth state with a redirect", async () => {
    const owner = await fx.session();
    const other = await fx.session();
    const connect = await fx.request('POST', '/api/v1/integrations/gmail/connect', other, {
      acknowledgeAiProcessing: true,
    });
    const state = new URL(
      (JSON.parse(connect.body) as { authorizeUrl: string }).authorizeUrl,
    ).searchParams.get('state');
    expect(state).toBeTruthy();
    if (!state) throw new Error('OAuth state missing');
    fx.createdStates.add(state);
    const callback = await fx.request(
      'GET',
      `/api/v1/integrations/gmail/callback?state=${state}&code=${GOOGLE_CODE}`,
      owner,
    );
    expect(callback.statusCode).toBe(302);
    expect(fx.googleRequests.filter((item) => item.path === '/token')).toHaveLength(0);
  });

  it('redirects denied authorization without exchanging a token', async () => {
    const session = await fx.session();
    const { callback } = await fx.connect(session, 'error=access_denied');
    expect(callback.statusCode).toBe(302);
    expect(fx.googleRequests.filter((item) => item.path === '/token')).toHaveLength(0);
  });

  it('redirects token exchange failure without storing a connection', async () => {
    const session = await fx.session();
    fx.tokenMode.status = 500;
    fx.tokenMode.error = 'server_error';
    const { callback } = await fx.connect(session);
    expect(callback.statusCode).toBe(302);
    expect(await fx.prisma.oAuthConnection.count()).toBe(0);
  });

  it('revokes an access token and stores nothing when the granted scope is missing', async () => {
    const session = await fx.session();
    fx.tokenMode.scope = 'openid email';
    const { callback } = await fx.connect(session);
    expect(callback.statusCode).toBe(302);
    expect(fx.googleRequests.filter((item) => item.path.startsWith('/revoke'))).toHaveLength(1);
    expect(
      new URL(
        fx.googleRequests.find((item) => item.path.startsWith('/revoke'))!.path,
        'http://fixture',
      ).searchParams.get('token'),
    ).toBe(GOOGLE_ACCESS);
    expect(await fx.prisma.oAuthConnection.count()).toBe(0);
  });

  it('revokes an access token and stores nothing when no refresh token is returned', async () => {
    const session = await fx.session();
    fx.tokenMode.refreshToken = null;
    const { callback } = await fx.connect(session);
    expect(callback.statusCode).toBe(302);
    expect(fx.googleRequests.filter((item) => item.path.startsWith('/revoke'))).toHaveLength(1);
    expect(await fx.prisma.oAuthConnection.count()).toBe(0);
  });

  it('accepts a matching iss value and ignores unknown callback parameters', async () => {
    const session = await fx.session();
    const { callback } = await fx.connect(
      session,
      `code=${GOOGLE_CODE}&iss=accounts.google.com&ignored=marker`,
    );
    expect(callback.statusCode).toBe(302);
    expect(fx.googleRequests.filter((item) => item.path === '/token')).toHaveLength(1);
  });

  it('rejects a mismatched iss before token exchange', async () => {
    const session = await fx.session();
    const { callback } = await fx.connect(
      session,
      `code=${GOOGLE_CODE}&iss=https%3A%2F%2Fevil.example`,
    );
    expect(callback.statusCode).toBe(302);
    expect(fx.googleRequests.filter((item) => item.path === '/token')).toHaveLength(0);
  });

  it('accepts an absent iss value', async () => {
    const session = await fx.session();
    const { callback } = await fx.connect(session);
    expect(callback.statusCode).toBe(302);
    expect(fx.googleRequests.filter((item) => item.path === '/token')).toHaveLength(1);
  });

  it('rejects an account already connected to another user and revokes the new access token', async () => {
    const first = await fx.session();
    const second = await fx.session();
    expect((await fx.connect(first)).callback.statusCode).toBe(302);
    const secondCallback = await fx.connect(second);
    expect(secondCallback.callback.statusCode).toBe(302);
    expect(await fx.prisma.oAuthConnection.count()).toBe(1);
    expect(fx.googleRequests.filter((item) => item.path.startsWith('/revoke'))).toHaveLength(1);
  });

  it('disconnects with imported email deletion and prefers refresh-token revocation idempotently', async () => {
    const session = await fx.session();
    await fx.connect(session);
    const connection = await fx.prisma.oAuthConnection.findFirstOrThrow({
      where: { userId: session.user.id, provider: 'GMAIL' },
    });
    await fx.prisma.emailMessage.create({
      data: {
        userId: session.user.id,
        connectionId: connection.id,
        gmailMessageId: 'disconnect-message',
        threadId: 'thread-disconnect',
        fromAddress: 'recruiter@example.test',
        subject: 'Subject marker',
        receivedAt: new Date(),
        category: 'INTERVIEW',
        summary: 'safe summary',
        importantDates: [],
        actionRequired: false,
        providerKind: 'CUSTOM_OPENAI_COMPATIBLE',
        model: 'fixture-model',
        classifiedAt: new Date(),
      },
    });
    const first = await fx.request('DELETE', '/api/v1/integrations/gmail', session, {});
    const second = await fx.request('DELETE', '/api/v1/integrations/gmail', session, {});
    expect(first.statusCode).toBe(204);
    expect(second.statusCode).toBe(204);
    const revoke = fx.googleRequests.find((item) => item.path.startsWith('/revoke'));
    expect(new URL(revoke!.path, 'http://fixture').searchParams.get('token')).toBe(GOOGLE_REFRESH);
    expect(await fx.prisma.emailMessage.count({ where: { userId: session.user.id } })).toBe(0);
    expect(fx.googleRequests.filter((item) => item.path.startsWith('/revoke'))).toHaveLength(1);
  });

  it('disconnects while retaining imported local emails when deletion is disabled', async () => {
    const session = await fx.session();
    await fx.connect(session);
    const connection = await fx.prisma.oAuthConnection.findFirstOrThrow({
      where: { userId: session.user.id, provider: 'GMAIL' },
    });
    await fx.prisma.emailMessage.create({
      data: {
        userId: session.user.id,
        connectionId: connection.id,
        gmailMessageId: 'retained-message',
        threadId: 'thread-retained',
        fromAddress: 'recruiter@example.test',
        subject: 'Retained subject',
        receivedAt: new Date(),
        category: 'INTERVIEW',
        summary: 'safe summary',
        importantDates: [],
        actionRequired: false,
        providerKind: 'CUSTOM_OPENAI_COMPATIBLE',
        model: 'fixture-model',
        classifiedAt: new Date(),
      },
    });
    const response = await fx.request('DELETE', '/api/v1/integrations/gmail', session, {
      deleteImportedEmails: false,
    });
    const repeated = await fx.request('DELETE', '/api/v1/integrations/gmail', session, {
      deleteImportedEmails: false,
    });
    expect(response.statusCode).toBe(204);
    expect(repeated.statusCode).toBe(204);
    expect(await fx.prisma.oAuthConnection.count({ where: { userId: session.user.id } })).toBe(1);
    expect((await fx.request('GET', '/api/v1/integrations/gmail', session)).body).toContain(
      '"connected":false',
    );
    expect(
      await fx.prisma.emailMessage.count({
        where: { userId: session.user.id, gmailMessageId: 'retained-message' },
      }),
    ).toBe(1);
    expect(fx.googleRequests.filter((item) => item.path.startsWith('/revoke'))).toHaveLength(1);
  });
});
