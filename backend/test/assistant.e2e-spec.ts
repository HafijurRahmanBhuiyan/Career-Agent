import { GmailFixtures } from './gmail-fixtures';
import { JobsService } from '../src/modules/jobs/jobs.service';

describe('AI Career Assistant (e2e)', () => {
  const fx = new GmailFixtures();
  let originalJobsSearch: ((...args: never[]) => Promise<unknown>) | undefined;
  beforeAll(async () => {
    await fx.start(false);
    const jobsService = fx.app.get(JobsService);
    originalJobsSearch = jobsService.search.bind(jobsService);
    Object.assign(jobsService, {
      search: () => Promise.resolve({ jobs: [], sources: [], queryFromProfile: false, total: 0 }),
    });
  });
  beforeEach(async () => {
    await fx.reset(false);
    const jobsService = fx.app.get(JobsService);
    Object.assign(jobsService, {
      search: () => Promise.resolve({ jobs: [], sources: [], queryFromProfile: false, total: 0 }),
    });
  });
  afterAll(async () => {
    if (originalJobsSearch) Object.assign(fx.app.get(JobsService), { search: originalJobsSearch });
    await fx.close();
  });

  it('requires a session on every assistant route and Origin plus CSRF on writes', async () => {
    for (const [method, path] of [
      ['POST', '/api/v1/assistant/chat'],
      ['GET', '/api/v1/assistant/conversations'],
      ['GET', '/api/v1/assistant/conversations/00000000-0000-7000-8000-000000000001'],
      ['DELETE', '/api/v1/assistant/conversations/00000000-0000-7000-8000-000000000001'],
      ['GET', '/api/v1/assistant/settings'],
      ['PUT', '/api/v1/assistant/settings'],
    ] as const)
      expect(
        (
          await fx.request(
            method,
            path,
            undefined,
            method === 'POST' ? { message: 'hello' } : undefined,
          )
        ).statusCode,
      ).toBe(401);
    const session = await fx.session();
    for (const [method, path, body] of [
      ['POST', '/api/v1/assistant/chat', { message: 'hello' }],
      ['PUT', '/api/v1/assistant/settings', { careerGoal: 'Backend engineer' }],
      ['DELETE', '/api/v1/assistant/conversations/00000000-0000-7000-8000-000000000001', undefined],
    ] as const) {
      expect((await fx.request(method, path, session, body, false)).statusCode).toBe(403);
      expect(
        (await fx.request(method, path, session, body, true, 'https://attacker.invalid'))
          .statusCode,
      ).toBe(403);
    }
  });

  it('saves a successful chat and returns its conversation in list and detail', async () => {
    const session = await fx.session();
    await fx.createAiProvider(session.user.id);
    fx.aiReplies.set('CASE:direct', [
      '{"type":"final","answer":"Use your Python experience to target backend roles.","actions":[]}',
    ]);
    const result = await fx.request('POST', '/api/v1/assistant/chat', session, {
      message: 'CASE:direct Which roles fit me?',
    });
    expect(result.statusCode).toBe(200);
    const body = JSON.parse(result.body) as {
      conversation: { id: string; title: string };
      userMessage: { content: string };
      assistantMessage: { content: string; toolsUsed: string[] };
    };
    expect(body.conversation.title).toBe('CASE:direct Which roles fit me?');
    expect(body.userMessage.content).toContain('Which roles fit me?');
    expect(body.assistantMessage.content).toContain('Python experience');
    expect(body.assistantMessage.toolsUsed).toEqual([]);
    const list = await fx.request('GET', '/api/v1/assistant/conversations', session);
    expect(JSON.parse(list.body)).toMatchObject({ max: 50, items: [{ id: body.conversation.id }] });
    const detail = await fx.request(
      'GET',
      `/api/v1/assistant/conversations/${body.conversation.id}`,
      session,
    );
    expect((JSON.parse(detail.body) as { messages: unknown[] }).messages).toHaveLength(2);
  });

  it('rejects blank messages and messages containing control characters', async () => {
    const session = await fx.session();
    expect(
      (await fx.request('POST', '/api/v1/assistant/chat', session, { message: '   ' })).statusCode,
    ).toBe(400);
    expect(
      (await fx.request('POST', '/api/v1/assistant/chat', session, { message: 'hello\u0000world' }))
        .statusCode,
    ).toBe(400);
    expect(
      await fx.prisma.assistantConversation.count({ where: { userId: session.user.id } }),
    ).toBe(0);
  });

  it('keeps settings isolated by user and hides foreign conversations', async () => {
    const a = await fx.session();
    const b = await fx.session();
    await fx.createAiProvider(a.user.id);
    fx.aiReplies.set('CASE:owner', ['{"type":"final","answer":"Private response.","actions":[]}']);
    const created = await fx.request('POST', '/api/v1/assistant/chat', a, {
      message: 'CASE:owner private detail',
    });
    const id = (JSON.parse(created.body) as { conversation: { id: string } }).conversation.id;
    expect((await fx.request('GET', `/api/v1/assistant/conversations/${id}`, b)).statusCode).toBe(
      404,
    );
    await fx.request('PUT', '/api/v1/assistant/settings', a, { careerGoal: 'Personal goal' });
    expect(JSON.parse((await fx.request('GET', '/api/v1/assistant/settings', b)).body)).toEqual({
      careerGoal: null,
    });
    expect(JSON.parse((await fx.request('GET', '/api/v1/assistant/settings', a)).body)).toEqual({
      careerGoal: 'Personal goal',
    });
    expect(
      (await fx.request('DELETE', `/api/v1/assistant/conversations/${id}`, b)).statusCode,
    ).toBe(404);
  });

  it('uses profile, saved job and repo tools without sending contact or reference markers to the AI', async () => {
    const session = await fx.session();
    await fx.createAiProvider(session.user.id);
    await fx.prisma.profile.create({
      data: {
        userId: session.user.id,
        fullName: 'PRIVATE_NAME_MARKER',
        contactEmail: 'private-email-marker@example.test',
        phone: 'PHONE_MARKER_771199',
        location: 'ADDRESS_MARKER',
        linkedinUrl: 'https://private-link-marker.invalid',
        githubUrl: 'https://private-github-marker.invalid',
        referencesText: 'REFERENCE_MARKER',
        summary: 'Backend engineer seeking platform work.',
      },
    });
    const job = await fx.prisma.userJob.create({
      data: {
        userId: session.user.id,
        source: 'ADZUNA',
        externalId: 'job-1',
        status: 'SAVED',
        snapshot: {
          title: 'Backend Engineer',
          company: 'Acme',
          location: 'Remote',
          url: 'https://jobs.example/backend',
          description: 'TypeScript Node.js PostgreSQL role',
        },
      },
    });
    const connection = await fx.prisma.oAuthConnection.create({
      data: {
        userId: session.user.id,
        provider: 'GITHUB',
        providerAccountId: 'github-owner',
        providerLogin: 'owner',
        scopes: ['read:user'],
        accessTokenEnc: 'test-encrypted-token',
        status: 'ACTIVE',
      },
    });
    const repo = await fx.prisma.githubRepo.create({
      data: {
        userId: session.user.id,
        connectionId: connection.id,
        githubRepoId: BigInt(9001),
        name: 'project',
        fullName: 'owner/project',
        htmlUrl: 'https://github.com/owner/project',
        description: null,
        language: 'TypeScript',
        stars: 0,
        forks: 0,
        topics: [],
        isFork: false,
        isArchived: false,
        selected: true,
        pushedAt: new Date('2026-01-01T00:00:00.000Z'),
        syncedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    });
    await fx.prisma.repoAnalysis.create({
      data: {
        userId: session.user.id,
        repoId: repo.id,
        headSha: 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        result: {
          summary: 'Backend API project',
          technologies: ['TypeScript'],
          features: [],
          architecture: [],
          highlights: [],
        },
        languages: { TypeScript: 100 },
        providerKind: 'CUSTOM_OPENAI_COMPATIBLE',
        model: 'fixture-model',
        filesRead: 1,
        truncated: false,
        analyzedAt: new Date('2026-01-01T00:00:00.000Z'),
      },
    });
    fx.aiReplies.set('CASE:profile', [
      '{"type":"tools","calls":[{"tool":"get_profile","args":{}},{"tool":"list_saved_jobs","args":{}},{"tool":"get_repo_analysis","args":{"repoId":"' +
        repo.id +
        '"}}]}',
      '{"type":"final","answer":"Your backend experience fits the saved job and your analyzed repository.","actions":[{"type":"SAVE_JOB","source":"ADZUNA","externalId":"job-1","label":"ignore"},{"type":"ANALYZE_REPO","repoId":"' +
        repo.id +
        '"}]}',
    ]);
    const response = await fx.request('POST', '/api/v1/assistant/chat', session, {
      message: 'CASE:profile Find suitable roles',
    });
    expect(response.statusCode).toBe(200);
    const body = JSON.parse(response.body) as {
      assistantMessage: {
        toolsUsed: string[];
        actions: Array<{ type: string; label: string; params: Record<string, string> }>;
      };
    };
    expect(body.assistantMessage.toolsUsed).toEqual(
      expect.arrayContaining(['get_profile', 'list_saved_jobs', 'get_repo_analysis']),
    );
    expect(body.assistantMessage.actions).toContainEqual({
      type: 'ANALYZE_REPO',
      label: 'Analyze repository owner/project',
      params: { repoId: '9001' },
    });
    expect(
      body.assistantMessage.actions.find((action) => action.type === 'SAVE_JOB'),
    ).toBeUndefined();
    const requestLog = fx.aiRequests.join('');
    for (const marker of [
      'PRIVATE_NAME_MARKER',
      'private-email-marker',
      'PHONE_MARKER_771199',
      'ADDRESS_MARKER',
      'private-link-marker',
      'REFERENCE_MARKER',
    ])
      expect(requestLog).not.toContain(marker);
    expect(fx.logs.join('')).not.toContain('PRIVATE_NAME_MARKER');
    expect(job.id).toBeTruthy();
  });

  it('drops a proposed action for a repository owned by another user', async () => {
    const owner = await fx.session();
    const other = await fx.session();
    await fx.createAiProvider(other.user.id);
    fx.aiReplies.set('CASE:foreign', [
      '{"type":"final","answer":"I cannot analyze that repository.","actions":[{"type":"ANALYZE_REPO","repoId":"00000000-0000-7000-8000-000000000001","label":"Do this"}]}',
    ]);
    const response = await fx.request('POST', '/api/v1/assistant/chat', other, {
      message: 'CASE:foreign action please',
    });
    expect(response.statusCode).toBe(200);
    expect(
      (JSON.parse(response.body) as { assistantMessage: { actions: unknown[] } }).assistantMessage
        .actions,
    ).toEqual([]);
    expect(owner.user.id).not.toBe(other.user.id);
  });

  it('enforces conversation and message limits and shared per-user request limiting', async () => {
    const session = await fx.session();
    await fx.prisma.assistantConversation.createMany({
      data: Array.from({ length: 50 }, (_, index) => ({
        userId: session.user.id,
        title: `Seed chat ${index}`,
      })),
    });
    expect(
      (await fx.request('POST', '/api/v1/assistant/chat', session, { message: 'new chat' }))
        .statusCode,
    ).toBe(422);
    await fx.prisma.assistantConversation.deleteMany({ where: { userId: session.user.id } });
    const conversation = await fx.prisma.assistantConversation.create({
      data: { userId: session.user.id, title: 'Message limit' },
    });
    await fx.prisma.assistantMessage.createMany({
      data: Array.from({ length: 200 }, (_, index) => ({
        conversationId: conversation.id,
        userId: session.user.id,
        role: index % 2 ? 'ASSISTANT' : 'USER',
        content: 'existing message',
        toolsUsed: [],
        proposedActions: [],
      })),
    });
    expect(
      (
        await fx.request('POST', '/api/v1/assistant/chat', session, {
          conversationId: conversation.id,
          message: 'one more',
        })
      ).statusCode,
    ).toBe(422);
    await fx.redis.client.set(`assistant:rpm:${session.user.id}`, '6', 'EX', 60);
    expect(
      (await fx.request('POST', '/api/v1/assistant/chat', session, { message: 'rate limited' }))
        .statusCode,
    ).toBe(429);
  });

  it('rejects invalid rows through Prisma and cascades all assistant data on user deletion', async () => {
    const session = await fx.session();
    const conversation = await fx.prisma.assistantConversation.create({
      data: { userId: session.user.id, title: 'Cascade me' },
    });
    await fx.prisma.assistantMessage.create({
      data: {
        conversationId: conversation.id,
        userId: session.user.id,
        role: 'USER',
        content: 'stored user message',
        toolsUsed: [],
        proposedActions: [],
      },
    });
    await fx.prisma.assistantSettings.create({
      data: { userId: session.user.id, careerGoal: 'Goal' },
    });
    await expect(
      fx.prisma.assistantConversation.create({ data: { userId: session.user.id, title: '   ' } }),
    ).rejects.toThrow();
    await expect(
      fx.prisma.assistantMessage.create({
        data: {
          conversationId: conversation.id,
          userId: session.user.id,
          role: 'USER',
          content: 'x',
          toolsUsed: {},
          proposedActions: [],
        },
      }),
    ).rejects.toThrow();
    await fx.prisma.user.delete({ where: { id: session.user.id } });
    expect(
      await fx.prisma.assistantConversation.count({ where: { userId: session.user.id } }),
    ).toBe(0);
    expect(await fx.prisma.assistantMessage.count({ where: { userId: session.user.id } })).toBe(0);
    expect(await fx.prisma.assistantSettings.count({ where: { userId: session.user.id } })).toBe(0);
  });

  it('accepts raw-newline JSON and prose replies from the fake AI server', async () => {
    const session = await fx.session();
    await fx.createAiProvider(session.user.id);
    fx.aiReplies.set('CASE:rawjson', [
      `{"type":"final","answer":"Line one
- line two","actions":[]}`,
    ]);
    const raw = await fx.request('POST', '/api/v1/assistant/chat', session, {
      message: 'CASE:rawjson give bullets',
    });
    expect(raw.statusCode).toBe(200);
    const rawBody = JSON.parse(raw.body) as { assistantMessage: { content: string } };
    expect(rawBody.assistantMessage.content).toContain('Line one');
    expect(rawBody.assistantMessage.content).toContain('- line two');

    fx.aiReplies.set('CASE:prose', ['This is a plain text answer with no JSON wrapper at all.']);
    const prose = await fx.request('POST', '/api/v1/assistant/chat', session, {
      message: 'CASE:prose answer plainly',
    });
    expect(prose.statusCode).toBe(200);
    const proseBody = JSON.parse(prose.body) as {
      assistantMessage: { content: string; toolsUsed: string[]; actions: unknown[] };
    };
    expect(proseBody.assistantMessage.content).toContain('plain text answer');
    expect(proseBody.assistantMessage.toolsUsed).toEqual([]);
    expect(proseBody.assistantMessage.actions).toEqual([]);

    const messages = await fx.prisma.assistantMessage.findMany({
      where: { userId: session.user.id },
      orderBy: { createdAt: 'asc' },
      select: { role: true, content: true },
    });
    expect(messages.filter((m) => m.role === 'USER')).toHaveLength(2);
    expect(messages.filter((m) => m.role === 'ASSISTANT')).toHaveLength(2);
    expect(messages.some((m) => m.content.includes('Line one'))).toBe(true);
    expect(messages.some((m) => m.content.includes('plain text answer'))).toBe(true);
  });
  it('does not save messages when the model returns invalid JSON twice', async () => {
    const session = await fx.session();
    await fx.createAiProvider(session.user.id);
    fx.aiReplies.set('CASE:invalid', ['not-json', 'still-not-json']);
    const response = await fx.request('POST', '/api/v1/assistant/chat', session, {
      message: 'CASE:invalid answer',
    });
    expect(response.statusCode).toBe(502);
    expect(
      await fx.prisma.assistantConversation.count({ where: { userId: session.user.id } }),
    ).toBe(0);
    expect(await fx.prisma.assistantMessage.count({ where: { userId: session.user.id } })).toBe(0);
  });

  it('returns AI_NOT_CONFIGURED without saving when the user has no usable provider', async () => {
    const session = await fx.session();
    const response = await fx.request('POST', '/api/v1/assistant/chat', session, {
      message: 'Set up AI first',
    });
    expect(response.statusCode).toBe(422);
    expect(JSON.parse(response.body)).toMatchObject({ error: { code: 'AI_NOT_CONFIGURED' } });
    expect(
      await fx.prisma.assistantConversation.count({ where: { userId: session.user.id } }),
    ).toBe(0);
    expect(await fx.prisma.assistantMessage.count({ where: { userId: session.user.id } })).toBe(0);
  });

  it('deletes conversations with their messages and logs no submitted message text', async () => {
    const session = await fx.session();
    await fx.createAiProvider(session.user.id);
    fx.aiReplies.set('CASE:delete', ['{"type":"final","answer":"A safe answer.","actions":[]}']);
    const created = await fx.request('POST', '/api/v1/assistant/chat', session, {
      message: 'CASE:delete distinct-message-marker',
    });
    const id = (JSON.parse(created.body) as { conversation: { id: string } }).conversation.id;
    const deleted = await fx.request('DELETE', `/api/v1/assistant/conversations/${id}`, session);
    expect(deleted.statusCode).toBe(204);
    expect(await fx.prisma.assistantMessage.count({ where: { conversationId: id } })).toBe(0);
    expect(fx.logs.join('')).not.toContain('distinct-message-marker');
    expect(fx.logs.length).toBeGreaterThan(0);
  });

  it('streams incremental status/delta/done events and saves the answer once', async () => {
    const session = await fx.session();
    await fx.createAiProvider(session.user.id);
    fx.aiStreamChunkDelayMs = 30;
    fx.aiReplies.set('CASE:stream', [
      '{"type":"final","answer":"Streamed advice for your backend profile.","actions":[]}',
    ]);
    const response = await fx.request('POST', '/api/v1/assistant/chat/stream', session, {
      message: 'CASE:stream advice please',
    });
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/event-stream');
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['x-accel-buffering']).toBe('no');
    expect(response.headers['x-request-id']).toBeTruthy();
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    const events = parseSse(response.body);
    expect(events[0]?.event).toBe('start');
    expect(events.some((e) => e.event === 'status' && e.data.status === 'thinking')).toBe(true);
    expect(events.some((e) => e.event === 'status' && e.data.status === 'writing')).toBe(true);
    const deltas = events
      .filter((e) => e.event === 'delta')
      .map((e) => (e.data as { text: string }).text);
    expect(deltas.length).toBeGreaterThan(2);
    expect(deltas.join('')).toBe('Streamed advice for your backend profile.');
    const done = events.find((e) => e.event === 'done');
    expect(done).toBeDefined();
    expect((done?.data as { assistantMessage: { content: string } }).assistantMessage.content).toBe(
      'Streamed advice for your backend profile.',
    );
    expect(events[events.length - 1]?.event).toBe('done');
    expect(events.some((e) => e.event === 'error' || e.event === 'reset')).toBe(false);
    expect(await fx.prisma.assistantMessage.count({ where: { userId: session.user.id } })).toBe(2);
    const usage = await fx.prisma.aiUsageRecord.findMany({ where: { userId: session.user.id } });
    expect(usage).toHaveLength(1);
    expect(usage[0]).toMatchObject({
      success: true,
      inputTokens: 12,
      outputTokens: 7,
      feature: 'assistant',
    });
    expect(fx.logs.join('')).not.toContain('Streamed advice');
    expect(fx.logs.join('')).not.toContain('advice please');
  });

  it('returns normal JSON errors before hijack for validation, limits, config and ownership', async () => {
    expect(
      (await fx.request('POST', '/api/v1/assistant/chat/stream', undefined, { message: 'hello' }))
        .statusCode,
    ).toBe(401);
    const session = await fx.session();
    expect(
      (
        await fx.request(
          'POST',
          '/api/v1/assistant/chat/stream',
          session,
          { message: 'hello' },
          false,
        )
      ).statusCode,
    ).toBe(403);
    expect(
      (await fx.request('POST', '/api/v1/assistant/chat/stream', session, { message: '   ' }))
        .statusCode,
    ).toBe(400);
    const missing = await fx.request('POST', '/api/v1/assistant/chat/stream', session, {
      message: 'Set up AI first',
    });
    expect(missing.statusCode).toBe(422);
    expect(JSON.parse(missing.body)).toMatchObject({ error: { code: 'AI_NOT_CONFIGURED' } });
    await fx.createAiProvider(session.user.id);
    const other = await fx.session();
    const foreign = await fx.prisma.assistantConversation.create({
      data: { userId: other.user.id, title: 'Foreign chat' },
    });
    const denied = await fx.request('POST', '/api/v1/assistant/chat/stream', session, {
      conversationId: foreign.id,
      message: 'hello',
    });
    expect(denied.statusCode).toBe(404);
    expect(JSON.parse(denied.body)).toMatchObject({ error: { code: 'NOT_FOUND' } });
    await fx.redis.client.set(`assistant:rpm:${session.user.id}`, '6', 'EX', 60);
    const limited = await fx.request('POST', '/api/v1/assistant/chat/stream', session, {
      message: 'rate limited',
    });
    expect(limited.statusCode).toBe(429);
    expect(JSON.parse(limited.body)).toMatchObject({ error: { code: 'RATE_LIMITED' } });
    expect(await fx.redis.client.get(`assistant:lock:${session.user.id}`)).toBeNull();
  });

  it('emits tool status without leaking tool-request text', async () => {
    const session = await fx.session();
    await fx.createAiProvider(session.user.id);
    fx.aiReplies.set('CASE:streamtools', [
      '{"type":"tools","calls":[{"tool":"get_profile","args":{}}]}',
      '{"type":"final","answer":"Your profile is ready.","actions":[]}',
    ]);
    const response = await fx.request('POST', '/api/v1/assistant/chat/stream', session, {
      message: 'CASE:streamtools check profile',
    });
    expect(response.statusCode).toBe(200);
    const events = parseSse(response.body);
    expect(
      events.some(
        (e) =>
          e.event === 'status' &&
          e.data.status === 'tools' &&
          (e.data.tools as string[] | undefined)?.includes('get_profile'),
      ),
    ).toBe(true);
    const streamed = events
      .filter((e) => e.event === 'delta')
      .map((e) => (e.data as { text: string }).text)
      .join('');
    expect(streamed).toBe('Your profile is ready.');
    expect(streamed).not.toContain('"type":"tools"');
  });

  it('emits reset before corrective retry so only the final answer remains', async () => {
    const session = await fx.session();
    await fx.createAiProvider(session.user.id);
    fx.aiReplies.set('CASE:streamretry', [
      '{"type":"final","answer":"Partial preliminary text","actions":[',
      '{"type":"final","answer":"Final corrected text.","actions":[]}',
    ]);
    const response = await fx.request('POST', '/api/v1/assistant/chat/stream', session, {
      message: 'CASE:streamretry retry please',
    });
    expect(response.statusCode).toBe(200);
    const events = parseSse(response.body);
    expect(events.some((e) => e.event === 'reset')).toBe(true);
    let rendered = '';
    for (const event of events) {
      if (event.event === 'reset') rendered = '';
      if (event.event === 'delta') rendered += (event.data as { text: string }).text;
    }
    expect(rendered).toBe('Final corrected text.');
    const done = events.find((e) => e.event === 'done');
    expect((done?.data as { assistantMessage: { content: string } }).assistantMessage.content).toBe(
      'Final corrected text.',
    );
  });

  it('finishes generation and saves the answer after the client disconnects', async () => {
    const server = await fx.app.listen(0, '127.0.0.1');
    const socket = server.address();
    if (!socket || typeof socket === 'string') throw new Error('Failed to bind test server');
    const address = `http://127.0.0.1:${socket.port}`;
    const session = await fx.session();
    await fx.createAiProvider(session.user.id);
    fx.aiReplies.set('CASE:disconnect', [
      '{"type":"final","answer":"Saved despite disconnect.","actions":[]}',
    ]);
    fx.aiStreamChunkDelayMs = 60;
    const controller = new AbortController();
    const res = await fetch(`${address}/api/v1/assistant/chat/stream`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: session.cookie,
        'x-csrf-token': session.csrfToken,
        origin: fx.config.webOrigin,
      },
      body: JSON.stringify({ message: 'CASE:disconnect please save' }),
      signal: controller.signal,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/event-stream');
    const reader = res.body?.getReader();
    expect(reader).toBeDefined();
    const decoder = new TextDecoder();
    let received = '';
    while (!received.includes('event: delta')) {
      const { value, done } = await reader!.read();
      if (done) break;
      received += decoder.decode(value, { stream: true });
    }
    expect(received).toContain('event: delta');
    controller.abort();
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const rows = await fx.prisma.assistantMessage.findMany({
      where: { userId: session.user.id },
      select: { role: true, content: true },
    });
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.role === 'ASSISTANT')?.content).toBe('Saved despite disconnect.');
    expect(await fx.redis.client.get(`assistant:lock:${session.user.id}`)).toBeNull();
  });
});

interface SseEvent {
  event: string;
  data: Record<string, unknown>;
}

function parseSse(body: string): SseEvent[] {
  return body
    .replace(/\r\n/g, '\n')
    .split('\n\n')
    .flatMap((block) => {
      const lines = block.split('\n');
      const event = lines.find((line) => line.startsWith('event: '))?.slice(7);
      const raw = lines
        .filter((line) => line.startsWith('data: '))
        .map((line) => line.slice(6))
        .join('\n');
      if (!event && !raw) return [];
      let data: unknown = {};
      try {
        data = JSON.parse(raw);
      } catch {
        data = { raw };
      }
      return [{ event: event ?? 'message', data: data as Record<string, unknown> }];
    });
}
