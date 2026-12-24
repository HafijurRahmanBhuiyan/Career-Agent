import { GmailFixtures, mailboxMessage } from './gmail-fixtures';

interface InboxListBody {
  items: Array<{
    id: string;
    gmailMessageId: string;
    subject: string;
    category: string;
    actionRequired: boolean;
    handled: boolean;
    importantDates: Array<{ iso: string | null }>;
  }>;
  nextCursor: string | null;
}

describe('Gmail inbox API (e2e)', () => {
  const fx = new GmailFixtures();

  beforeAll(async () => fx.start());
  beforeEach(async () => fx.reset());
  afterAll(async () => fx.close());

  async function connected() {
    const session = await fx.session();
    await fx.createAiProvider(session.user.id);
    await fx.connect(session);
    const connection = await fx.prisma.oAuthConnection.findFirstOrThrow({
      where: { userId: session.user.id, provider: 'GMAIL' },
    });
    return { session, connection };
  }

  async function seedEmail(
    connectionId: string,
    userId: string,
    values: {
      gmailMessageId: string;
      subject: string;
      category?:
        'INTERVIEW' | 'ASSESSMENT' | 'OFFER' | 'APPLICATION_UPDATE' | 'REJECTION' | 'OTHER_CAREER';
      actionRequired?: boolean;
      handled?: boolean;
      receivedAt?: Date;
      importantDates?: Array<{ label: string; dateText: string; iso: string | null }>;
      summary?: string;
    },
  ) {
    return fx.prisma.emailMessage.create({
      data: {
        userId,
        connectionId,
        gmailMessageId: values.gmailMessageId,
        threadId: `thread-${values.gmailMessageId}`,
        fromName: 'Recruiter',
        fromAddress: 'recruiter@third-party.example',
        subject: values.subject,
        receivedAt: values.receivedAt ?? new Date(),
        category: values.category ?? 'INTERVIEW',
        company: 'Acme',
        summary: values.summary ?? 'Interview invitation.',
        importantDates: values.importantDates ?? [],
        actionRequired: values.actionRequired ?? false,
        actionText: null,
        handled: values.handled ?? false,
        providerKind: 'CUSTOM_OPENAI_COMPATIBLE',
        model: 'fixture-model',
        classifiedAt: new Date(),
      },
    });
  }

  async function syncAndWait(session: Awaited<ReturnType<typeof fx.session>>) {
    const response = await fx.request('POST', '/api/v1/integrations/gmail/sync', session);
    expect(response.statusCode).toBe(202);
    const body = JSON.parse(response.body) as { task: { id: string } };
    const deadline = Date.now() + 10_000;
    let task = await fx.prisma.taskRun.findUniqueOrThrow({ where: { id: body.task.id } });
    while (['QUEUED', 'RUNNING'].includes(task.status) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
      task = await fx.prisma.taskRun.findUniqueOrThrow({ where: { id: task.id } });
    }
    expect(task.status).toMatch(/^(SUCCEEDED|FAILED)$/);
    return { response, task };
  }

  it('lists populated inbox filters and escapes literal percent and underscore searches', async () => {
    const { session, connection } = await connected();
    const percent = await seedEmail(connection.id, session.user.id, {
      gmailMessageId: 'literal-percent',
      subject: '100% role at Acme',
      category: 'INTERVIEW',
      actionRequired: true,
    });
    await seedEmail(connection.id, session.user.id, {
      gmailMessageId: 'literal-underscore',
      subject: 'Platform_engineer opening',
      category: 'OFFER',
      handled: true,
    });
    await seedEmail(connection.id, session.user.id, {
      gmailMessageId: 'plain-subject',
      subject: 'Platform engineer opening',
      category: 'ASSESSMENT',
    });

    const category = await fx.request('GET', '/api/v1/inbox/emails?category=INTERVIEW', session);
    expect(
      (JSON.parse(category.body) as InboxListBody).items.map((item) => item.gmailMessageId),
    ).toEqual(['literal-percent']);
    const action = await fx.request(
      'GET',
      '/api/v1/inbox/emails?needsAction=true&handled=false',
      session,
    );
    expect((JSON.parse(action.body) as InboxListBody).items.map((item) => item.id)).toEqual([
      percent.id,
    ]);
    const handled = await fx.request('GET', '/api/v1/inbox/emails?handled=true', session);
    expect(
      (JSON.parse(handled.body) as InboxListBody).items.map((item) => item.gmailMessageId),
    ).toEqual(['literal-underscore']);
    const percentSearch = await fx.request(
      'GET',
      `/api/v1/inbox/emails?q=${encodeURIComponent('%')}`,
      session,
    );
    expect(
      (JSON.parse(percentSearch.body) as InboxListBody).items.map((item) => item.gmailMessageId),
    ).toEqual(['literal-percent']);
    const underscoreSearch = await fx.request(
      'GET',
      `/api/v1/inbox/emails?q=${encodeURIComponent('_')}`,
      session,
    );
    expect(
      (JSON.parse(underscoreSearch.body) as InboxListBody).items.map((item) => item.gmailMessageId),
    ).toEqual(['literal-underscore']);
  });

  it('returns empty authenticated inbox results and zero summary counts', async () => {
    const session = await fx.session();
    const summary = await fx.request('GET', '/api/v1/inbox/summary', session);
    const list = await fx.request('GET', '/api/v1/inbox/emails', session);
    expect(summary.statusCode).toBe(200);
    expect(JSON.parse(summary.body)).toMatchObject({ total: 0, unhandledActions: 0 });
    expect(list.statusCode).toBe(200);
    expect(JSON.parse(list.body)).toEqual({ items: [], nextCursor: null, jobAlertCount: 0 });
  });

  it('cleans only this user’s local job-alert copies and marks their Gmail ids seen', async () => {
    const { session, connection } = await connected();
    const alert = await seedEmail(connection.id, session.user.id, {
      gmailMessageId: 'cleanup-job-alert',
      subject: 'New jobs for you',
    });
    await fx.prisma.emailMessage.update({
      where: { id: alert.id },
      data: { fromAddress: 'jobalerts-noreply@linkedin.com' },
    });
    const personal = await seedEmail(connection.id, session.user.id, {
      gmailMessageId: 'cleanup-personal-event',
      subject: 'Your application to Acme at Example',
    });
    await fx.prisma.emailMessage.update({
      where: { id: personal.id },
      data: { fromAddress: 'jobalerts-noreply@linkedin.com' },
    });
    const other = await fx.session();
    await fx.createAiProvider(other.user.id);
    fx.userinfo = { sub: 'gmail-other-user-sub', email: 'gmail.other@example.test' };
    await fx.connect(other);
    const otherConnection = await fx.prisma.oAuthConnection.findFirstOrThrow({
      where: { userId: other.user.id, provider: 'GMAIL' },
    });
    const otherAlert = await seedEmail(otherConnection.id, other.user.id, {
      gmailMessageId: 'other-job-alert',
      subject: 'Recommended jobs',
    });
    await fx.prisma.emailMessage.update({
      where: { id: otherAlert.id },
      data: { fromAddress: 'jobs-listings@linkedin.com' },
    });

    const response = await fx.request('POST', '/api/v1/inbox/cleanup-alerts', session, {});
    expect(response.statusCode).toBe(200);
    expect(JSON.parse(response.body)).toEqual({ removed: 1 });
    expect(await fx.prisma.emailMessage.findUnique({ where: { id: alert.id } })).toBeNull();
    expect(await fx.prisma.emailMessage.findUnique({ where: { id: personal.id } })).not.toBeNull();
    expect(
      await fx.prisma.emailMessage.findUnique({ where: { id: otherAlert.id } }),
    ).not.toBeNull();
    expect(
      await fx.redis.client.sismember(`gmail:seen:${connection.id}`, 'cleanup-job-alert'),
    ).toBe(1);
    expect(fx.gmailRequests.every((request) => request.method === 'GET')).toBe(true);
  });

  it('paginates 60 inbox rows without duplicates or gaps and summarizes upcoming dates', async () => {
    const { session, connection } = await connected();
    const now = Date.now();
    for (let index = 0; index < 60; index += 1) {
      await seedEmail(connection.id, session.user.id, {
        gmailMessageId: `page-${String(index).padStart(2, '0')}`,
        subject: `Role ${index}`,
        category: index % 2 === 0 ? 'INTERVIEW' : 'OFFER',
        actionRequired: index % 3 === 0,
        handled: index % 5 === 0,
        receivedAt: new Date(now - index * 1000),
        importantDates:
          index === 0
            ? [
                {
                  label: 'Today',
                  dateText: 'today',
                  iso: new Date(now).toISOString().slice(0, 10),
                },
                {
                  label: 'Later',
                  dateText: 'in two days',
                  iso: new Date(now + 2 * 86_400_000).toISOString(),
                },
                {
                  label: 'Soon',
                  dateText: 'tomorrow',
                  iso: new Date(now + 86_400_000).toISOString(),
                },
                {
                  label: 'Past',
                  dateText: 'yesterday',
                  iso: new Date(now - 86_400_000).toISOString(),
                },
              ]
            : [],
      });
    }
    const first = JSON.parse(
      (await fx.request('GET', '/api/v1/inbox/emails?limit=50', session)).body,
    ) as InboxListBody;
    expect(first.items).toHaveLength(50);
    expect(first.nextCursor).toBeTruthy();
    const second = JSON.parse(
      (
        await fx.request(
          'GET',
          `/api/v1/inbox/emails?limit=50&cursor=${encodeURIComponent(first.nextCursor!)}`,
          session,
        )
      ).body,
    ) as InboxListBody;
    expect(second.items).toHaveLength(10);
    expect(second.nextCursor).toBeNull();
    const ids = [...first.items, ...second.items].map((item) => item.gmailMessageId);
    expect(new Set(ids).size).toBe(60);
    expect(ids).toEqual(
      (
        await fx.prisma.emailMessage.findMany({
          where: { userId: session.user.id },
          orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
          select: { gmailMessageId: true },
        })
      ).map((row) => row.gmailMessageId),
    );

    const summary = JSON.parse(
      (await fx.request('GET', '/api/v1/inbox/summary', session)).body,
    ) as {
      total: number;
      unhandledActions: number;
      byCategory: Record<string, number>;
      upcoming: Array<{ label: string; iso: string | null }>;
    };
    expect(summary.total).toBe(60);
    expect(summary.unhandledActions).toBe(16);
    expect(summary.byCategory).toMatchObject({ INTERVIEW: 30, OFFER: 30 });
    expect(summary.upcoming.map((item) => item.label)).toEqual(['Today', 'Soon', 'Later']);
    const today = new Date(now).toISOString().slice(0, 10);
    expect(
      summary.upcoming.every((item) =>
        item.iso?.length === 10 ? item.iso >= today : Date.parse(item.iso ?? '') > now,
      ),
    ).toBe(true);
  });

  it('PATCH marks an email handled and DELETE removes only the local copy without Gmail writes or reimport', async () => {
    const { session, connection } = await connected();
    fx.mailbox.set(
      'delete-local-only',
      mailboxMessage({
        id: 'delete-local-only',
        subject: 'Interview CASE:DELETE',
        body: 'Interview details are private.',
      }),
    );
    await syncAndWait(session);
    const row = await fx.prisma.emailMessage.findFirstOrThrow({
      where: { connectionId: connection.id, gmailMessageId: 'delete-local-only' },
    });
    const patched = await fx.request('PATCH', `/api/v1/inbox/emails/${row.id}`, session, {
      handled: true,
    });
    expect(patched.statusCode).toBe(200);
    expect((JSON.parse(patched.body) as { handled: boolean }).handled).toBe(true);
    const removed = await fx.request('DELETE', `/api/v1/inbox/emails/${row.id}`, session);
    expect(removed.statusCode).toBe(204);
    fx.historyIds.push('delete-local-only');
    await syncAndWait(session);
    expect(
      await fx.prisma.emailMessage.count({
        where: { connectionId: connection.id, gmailMessageId: 'delete-local-only' },
      }),
    ).toBe(0);
    expect(fx.gmailRequests.every((request) => request.method === 'GET')).toBe(true);
    expect(
      fx.gmailRequests.some((request) => /\/messages\/delete-local-only/.test(request.path)),
    ).toBe(true);
  });

  it('isolates user B from user A emails, tasks, and Gmail connection', async () => {
    const { session: owner, connection } = await connected();
    await fx.prisma.emailSyncState.update({
      where: { connectionId: connection.id },
      data: { lastAdded: 2, lastFailed: 1, lastSkipped: 4 },
    });
    const foreign = await seedEmail(connection.id, owner.user.id, {
      gmailMessageId: 'owner-only',
      subject: 'Owner only subject',
    });
    const task = await fx.prisma.taskRun.create({
      data: {
        userId: owner.user.id,
        type: 'GMAIL_SYNC',
        status: 'SUCCEEDED',
        progress: 100,
        refId: connection.id,
        attempts: 1,
        finishedAt: new Date(),
      },
    });
    const other = await fx.session();
    const list = await fx.request('GET', '/api/v1/inbox/emails', other);
    const summary = await fx.request('GET', '/api/v1/inbox/summary', other);
    const taskResponse = await fx.request('GET', `/api/v1/tasks/${task.id}`, other);
    const status = await fx.request('GET', '/api/v1/integrations/gmail', other);
    const ownerStatus = await fx.request('GET', '/api/v1/integrations/gmail', owner);
    const otherSync = await fx.request('POST', '/api/v1/integrations/gmail/sync', other);
    const otherDisconnect = await fx.request('DELETE', '/api/v1/integrations/gmail', other, {});
    const update = await fx.request('PATCH', `/api/v1/inbox/emails/${foreign.id}`, other, {
      handled: true,
    });
    const remove = await fx.request('DELETE', `/api/v1/inbox/emails/${foreign.id}`, other);
    const otherStatusBody = JSON.parse(status.body) as { lastSync: unknown };
    expect(JSON.parse(list.body)).toEqual({ items: [], nextCursor: null, jobAlertCount: 0 });
    expect(JSON.parse(summary.body)).toMatchObject({ total: 0, unhandledActions: 0 });
    expect(taskResponse.statusCode).toBe(404);
    expect(JSON.parse(status.body)).toMatchObject({ connected: false, account: null });
    expect(JSON.parse(ownerStatus.body)).toMatchObject({
      lastSync: { added: 2, failed: 1, skipped: 4 },
    });
    expect(otherStatusBody.lastSync).toBeNull();
    expect(otherSync.statusCode).toBe(409);
    expect(otherDisconnect.statusCode).toBe(204);
    expect(await fx.prisma.oAuthConnection.count({ where: { id: connection.id } })).toBe(1);
    expect(update.statusCode).toBe(404);
    expect(remove.statusCode).toBe(404);
  });

  it('cascades email state, messages, and Gmail connection when the owner is deleted', async () => {
    const { session, connection } = await connected();
    await seedEmail(connection.id, session.user.id, {
      gmailMessageId: 'cascade-message',
      subject: 'Cascade subject',
    });
    expect(await fx.prisma.emailSyncState.count({ where: { userId: session.user.id } })).toBe(1);
    await fx.prisma.user.delete({ where: { id: session.user.id } });
    expect(await fx.prisma.emailMessage.count({ where: { connectionId: connection.id } })).toBe(0);
    expect(await fx.prisma.emailSyncState.count({ where: { connectionId: connection.id } })).toBe(
      0,
    );
    expect(await fx.prisma.oAuthConnection.count({ where: { id: connection.id } })).toBe(0);
  });

  it('rejects invalid message rows through database CHECK constraints', async () => {
    const { session, connection } = await connected();
    const base = {
      userId: session.user.id,
      connectionId: connection.id,
      gmailMessageId: 'constraint-row',
      threadId: 'constraint-thread',
      fromAddress: 'recruiter@example.test',
      subject: 'Constraint test',
      receivedAt: new Date(),
      category: 'INTERVIEW' as const,
      importantDates: [],
      actionRequired: false,
      providerKind: 'CUSTOM_OPENAI_COMPATIBLE' as const,
      model: 'fixture-model',
      classifiedAt: new Date(),
    };
    await expect(
      fx.prisma.emailMessage.create({ data: { ...base, summary: '   ' } }),
    ).rejects.toThrow();
    await expect(
      fx.prisma.emailMessage.create({
        data: {
          ...base,
          gmailMessageId: 'constraint-json',
          summary: 'valid',
          importantDates: { invalid: true },
        },
      }),
    ).rejects.toThrow();
    await expect(
      fx.prisma.emailSyncState.update({
        where: { connectionId: connection.id },
        data: { lastFailed: -1 },
      }),
    ).rejects.toThrow();
    expect(await fx.prisma.emailMessage.count({ where: { userId: session.user.id } })).toBe(0);
  });

  it('keeps mailbox content out of logs and API responses during sync, token refresh, and disconnect', async () => {
    const session = await fx.session();
    await fx.createAiProvider(session.user.id);
    const oauth = await fx.connect(session);
    fx.logs.length = 0;
    const markers = [
      'marker-access-token-sensitive',
      'marker-refresh-token-sensitive',
      'marker-authorization-code-sensitive',
      'marker-client-secret-sensitive',
      'mailbox-sensitive@example.test',
      'third-party-private@example.test',
      'SUBJECT_PRIVATE_MARKER',
      'BODY_PRIVATE_MARKER',
      'SUMMARY_PRIVATE_MARKER',
      'PROMPT_PRIVATE_MARKER',
      'MODEL_OUTPUT_PRIVATE_MARKER',
      oauth.state,
    ];
    fx.mailbox.set(
      'privacy-full-mailbox',
      mailboxMessage({
        id: 'privacy-full-mailbox',
        from: 'Sender <third-party-private@example.test>',
        subject: 'SUBJECT_PRIVATE_MARKER CASE:PRIVACY',
        body: 'BODY_PRIVATE_MARKER; PROMPT_PRIVATE_MARKER',
      }),
    );
    fx.userinfo.email = 'mailbox-sensitive@example.test';
    fx.aiReplies.set('CASE:PRIVACY', {
      isCareerRelated: true,
      category: 'INTERVIEW',
      company: 'Acme',
      summary: 'SUMMARY_PRIVATE_MARKER MODEL_OUTPUT_PRIVATE_MARKER',
      actionRequired: false,
      actionText: null,
      importantDates: [],
    });
    await fx.prisma.oAuthConnection.updateMany({
      where: { userId: session.user.id, provider: 'GMAIL' },
      data: { accessExpiresAt: new Date(Date.now() - 1000) },
    });
    const sync = await syncAndWait(session);
    const statusResponse = await fx.request('GET', `/api/v1/tasks/${sync.task.id}`, session);
    const disconnect = await fx.request('DELETE', '/api/v1/integrations/gmail', session, {});
    expect(disconnect.statusCode).toBe(204);
    expect(fx.logs.length).toBeGreaterThan(0);
    const output = `${fx.logs.join('\n')}\n${sync.response.body}\n${statusResponse.body}\n${disconnect.body}`;
    for (const marker of markers) expect(output).not.toContain(marker);
  });
});
