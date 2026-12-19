import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AiProviderKind, UserRole } from '../src/generated/prisma/client';
import { uuidv7 } from '../src/common/uuidv7';
import type { AppConfig } from '../src/config/config.schema';
import { sessionCookieName } from '../src/modules/auth/cookies';
import { SessionService } from '../src/modules/auth/session.service';
import { OAuthConnectionService } from '../src/modules/integrations/oauth-connection.service';
import { RepoAnalysisWorker } from '../src/modules/repo-analysis/repo-analysis.worker';
import { EncryptionService } from '../src/modules/secrets/encryption.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { RedisService } from '../src/redis/redis.service';
import { captureStdout, createTestApp, resetAuthDatabase } from './test-utils';

describe('LinkedIn AI post writing API (e2e)', () => {
  let app: NestFastifyApplication;
  let config: AppConfig;
  let prisma: PrismaService;
  let sessions: SessionService;
  let encryption: EncryptionService;
  let fakeAi: Server;
  let fakeLinkedin: Server;
  let fakeGithub: Server;
  let aiUrl = '';
  let linkedinUrl = '';
  let githubUrl = '';
  let queuePrefix = '';
  let worker: RepoAnalysisWorker;
  let replies: Array<{ content: string; finishReason?: string }> = [];
  let aiBodies: Array<Record<string, unknown>> = [];
  let fakeAiStatus = 200;
  let linkedinPosts = 0;
  let githubRequests = 0;
  let holdAi: ((release: () => void) => void) | null = null;
  const apiKey = 'linkedin-ai-test-key-do-not-log';
  const postText = 'PRIVATE_POST_TEXT_MARKER';
  const notesText = 'PRIVATE_NOTES_MARKER about building a TypeScript learning project';
  const githubToken = 'linkedin-ai-github-token-do-not-log';
  const logs = captureStdout();

  beforeAll(async () => {
    fakeAi = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        void (async () => {
          aiBodies.push(
            JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>,
          );
          const waitForRelease = holdAi;
          if (waitForRelease) await new Promise<void>((resolve) => waitForRelease(resolve));
          if (fakeAiStatus !== 200) {
            response.writeHead(fakeAiStatus, { 'content-type': 'application/json' });
            response.end(
              JSON.stringify({ error: { message: 'provider private text must not escape' } }),
            );
            return;
          }
          const reply = replies.shift() ?? {
            content: JSON.stringify({
              post: 'I learned TypeScript while building a small project.',
            }),
          };
          response.writeHead(200, { 'content-type': 'application/json' });
          response.end(
            JSON.stringify({
              id: 'chatcmpl-linkedin-test',
              object: 'chat.completion',
              model: 'linkedin-test-model',
              choices: [
                {
                  index: 0,
                  message: { role: 'assistant', content: reply.content },
                  finish_reason: reply.finishReason ?? 'stop',
                },
              ],
              usage: { prompt_tokens: 70, completion_tokens: 50, total_tokens: 120 },
            }),
          );
        })();
      });
    });
    fakeLinkedin = createServer((request, response) => {
      if (request.url === '/rest/posts' && request.method === 'POST') {
        linkedinPosts += 1;
        response.writeHead(201, { 'x-restli-id': `urn:li:share:${linkedinPosts}` });
        response.end();
      } else {
        response.writeHead(404);
        response.end('{}');
      }
    });
    fakeGithub = createServer((request, response) => {
      githubRequests += 1;
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      response.setHeader('content-type', 'application/json');
      if (request.headers.authorization !== `Bearer ${githubToken}`) {
        response.writeHead(401);
        response.end('{}');
      } else if (url.pathname.endsWith('/commits')) {
        response.end(JSON.stringify([{ sha: 'b'.repeat(40) }]));
      } else if (url.pathname.endsWith('/languages')) {
        response.end(JSON.stringify({ TypeScript: 400 }));
      } else if (url.pathname.endsWith('/readme')) {
        response.end(
          JSON.stringify({
            size: 74,
            encoding: 'base64',
            content: Buffer.from('README_MARKER never forward this private file text').toString(
              'base64',
            ),
          }),
        );
      } else if (url.pathname.includes('/git/trees/')) {
        response.end(
          JSON.stringify({
            truncated: false,
            tree: [{ path: 'src/index.ts', type: 'blob', mode: '100644', size: 28 }],
          }),
        );
      } else if (url.pathname.includes('/contents/')) {
        const content = 'FILE_TEXT_MARKER private source file';
        response.end(
          JSON.stringify({
            size: content.length,
            encoding: 'base64',
            content: Buffer.from(content).toString('base64'),
          }),
        );
      } else {
        response.writeHead(404);
        response.end('{}');
      }
    });
    await Promise.all([
      new Promise<void>((resolve) => fakeAi.listen(0, '127.0.0.1', resolve)),
      new Promise<void>((resolve) => fakeLinkedin.listen(0, '127.0.0.1', resolve)),
      new Promise<void>((resolve) => fakeGithub.listen(0, '127.0.0.1', resolve)),
    ]);
    aiUrl = `http://127.0.0.1:${(fakeAi.address() as AddressInfo).port}/v1`;
    linkedinUrl = `http://127.0.0.1:${(fakeLinkedin.address() as AddressInfo).port}`;
    githubUrl = `http://127.0.0.1:${(fakeGithub.address() as AddressInfo).port}`;
    queuePrefix = `linkedin-ai-e2e-${process.pid}-${Date.now()}`;
    ({ app, config } = await createTestApp({
      AI_ALLOW_PRIVATE_BASE_URLS: 'true',
      AI_REQUEST_TIMEOUT_MS: '5000',
      AI_TOTAL_TIMEOUT_MS: '10000',
      LINKEDIN_CLIENT_ID: 'linkedin-ai-test-client',
      LINKEDIN_CLIENT_SECRET: 'linkedin-ai-test-secret',
      LINKEDIN_API_BASE_URL: linkedinUrl,
      // The assertions below rely on six generations per minute. Local .env
      // values must not change what this suite tests.
      LINKEDIN_GENERATIONS_PER_MINUTE: '6',
      GITHUB_API_BASE_URL: githubUrl,
      TASK_QUEUE_PREFIX: queuePrefix,
      ENCRYPTION_KEYS: JSON.stringify({ test: Buffer.alloc(32, 11).toString('base64') }),
      ENCRYPTION_KEY_ID: 'test',
      LOG_LEVEL: 'info',
    }));
    prisma = app.get(PrismaService);
    sessions = app.get(SessionService);
    encryption = app.get(EncryptionService);
    worker = app.get(RepoAnalysisWorker);
    await worker.start();
  });

  beforeEach(async () => {
    await clearLinkedinKeys();
    await resetAuthDatabase(prisma);
    replies = [];
    aiBodies = [];
    fakeAiStatus = 200;
    linkedinPosts = 0;
    githubRequests = 0;
    holdAi = null;
    logs.logs.length = 0;
  });

  afterAll(async () => {
    try {
      await clearLinkedinKeys();
      await worker.stop();
      await clearQueuePrefix();
      await app.close();
      await Promise.all([
        new Promise<void>((resolve, reject) =>
          fakeAi.close((error) => (error ? reject(error) : resolve())),
        ),
        new Promise<void>((resolve, reject) =>
          fakeLinkedin.close((error) => (error ? reject(error) : resolve())),
        ),
        new Promise<void>((resolve, reject) =>
          fakeGithub.close((error) => (error ? reject(error) : resolve())),
        ),
      ]);
    } finally {
      logs.restore();
    }
  });

  async function clearLinkedinKeys() {
    const redis = app.get(RedisService).client;
    for (const pattern of ['linkedin:generate:*']) {
      let cursor = '0';
      do {
        const [next, keys] = await redis.scan(cursor, 'MATCH', pattern, 'COUNT', 100);
        cursor = next;
        for (let offset = 0; offset < keys.length; offset += 100)
          await redis.del(...keys.slice(offset, offset + 100));
      } while (cursor !== '0');
    }
  }

  async function clearQueuePrefix() {
    const redis = app.get(RedisService).client;
    let cursor = '0';
    do {
      const [next, keys] = await redis.scan(cursor, 'MATCH', `${queuePrefix}:*`, 'COUNT', 100);
      cursor = next;
      for (let offset = 0; offset < keys.length; offset += 100)
        await redis.del(...keys.slice(offset, offset + 100));
    } while (cursor !== '0');
  }

  async function setupUser(
    email: string,
    options: { withAi?: boolean; repo?: boolean; analysis?: boolean; repoId?: number } = {},
  ) {
    const user = await prisma.user.create({
      data: {
        googleSub: `linkedin-ai-${email}`,
        email,
        emailVerified: true,
        name: email,
        role: UserRole.USER,
      },
    });
    const session = await sessions.createForUser(user.id, {
      requestId: 'linkedin-ai-e2e',
      userAgent: 'jest',
    });
    const auth = {
      cookie: `${sessionCookieName(config.cookieSecure)}=${session.token}`,
      csrf: session.csrfToken,
    };
    let repo: Awaited<ReturnType<typeof prisma.githubRepo.create>> | null = null;
    if (options.repo !== false) {
      const connection = await app
        .get(OAuthConnectionService)
        .saveGithub(
          user.id,
          { providerAccountId: `github-${email}`, login: 'test-member', avatarUrl: null },
          [],
          { accessToken: githubToken, refreshToken: null, expiresIn: null },
        );
      const githubRepoId = options.repoId ?? 41001;
      repo = await prisma.githubRepo.create({
        data: {
          userId: user.id,
          connectionId: connection.id,
          githubRepoId: BigInt(githubRepoId),
          fullName: 'member/sample-project',
          name: 'sample-project',
          htmlUrl: 'https://github.com/member/sample-project',
          description: 'A TypeScript learning project',
          language: 'TypeScript',
          stars: 12,
          forks: 2,
          isFork: false,
          isArchived: false,
          selected: false,
          syncedAt: new Date(),
          pushedAt: new Date(Date.now() - 1000),
        },
      });
      if (options.analysis)
        await prisma.repoAnalysis.create({
          data: {
            userId: user.id,
            repoId: repo.id,
            headSha: 'a'.repeat(40),
            result: {
              summary: 'A TypeScript learning project.',
              technologies: ['TypeScript'],
              features: ['A small feature.'],
              architecture: 'A simple web application.',
              highlights: ['A learning project.'],
            },
            languages: { TypeScript: 100 },
            providerKind: AiProviderKind.CUSTOM_OPENAI_COMPATIBLE,
            model: 'linkedin-test-model',
            filesRead: 2,
            analyzedAt: new Date(),
          },
        });
    }
    if (options.withAi !== false) {
      const providerId = uuidv7();
      await prisma.aiProviderConfig.create({
        data: {
          id: providerId,
          userId: user.id,
          kind: AiProviderKind.CUSTOM_OPENAI_COMPATIBLE,
          displayName: 'Local e2e provider',
          baseUrl: aiUrl,
          model: 'linkedin-test-model',
          apiKeyEnc: encryption.encrypt(apiKey, `ai-provider-key:${user.id}:${providerId}`),
          keyLast4: apiKey.slice(-4),
          priority: 0,
        },
      });
    }
    return { user, auth, repo };
  }

  function request(
    method: 'GET' | 'POST' | 'PUT',
    url: string,
    auth?: { cookie: string; csrf: string },
    body?: unknown,
  ) {
    return app.inject({
      method,
      url,
      headers: {
        ...(auth ? { cookie: auth.cookie } : {}),
        ...(method === 'GET'
          ? {}
          : { origin: config.webOrigin, ...(auth ? { 'x-csrf-token': auth.csrf } : {}) }),
      },
      ...(body === undefined ? {} : { payload: body as Record<string, unknown> }),
    });
  }

  async function addLinkedinConnection(userId: string) {
    await app
      .get(OAuthConnectionService)
      .saveLinkedin(
        userId,
        { sub: `member-${userId}`, name: 'LinkedIn Test', picture: null },
        ['openid', 'profile', 'w_member_social'],
        'test-linkedin-token-do-not-log',
        3600,
      );
  }

  it('requires a session and CSRF, creates a grounded repository draft, and exposes only analysis summary fields', async () => {
    expect(
      (
        await request('POST', '/api/v1/linkedin/posts/generate', undefined, {
          mode: 'NOTES',
          notes: notesText,
        })
      ).statusCode,
    ).toBe(401);
    expect((await request('GET', '/api/v1/linkedin/sources')).statusCode).toBe(401);
    const auth = await setupUser('repo-generation@example.test', { analysis: true });
    expect(
      (
        await request(
          'POST',
          '/api/v1/linkedin/posts/generate',
          { cookie: auth.auth.cookie, csrf: '' },
          { mode: 'NOTES', notes: notesText },
        )
      ).statusCode,
    ).toBe(403);
    const badOrigin = await app.inject({
      method: 'POST',
      url: '/api/v1/linkedin/posts/generate',
      headers: {
        cookie: auth.auth.cookie,
        origin: 'https://attacker.example',
        'x-csrf-token': auth.auth.csrf,
      },
      payload: { mode: 'NOTES', notes: notesText },
    });
    expect(badOrigin.statusCode).toBe(403);
    replies = [
      { content: JSON.stringify({ post: 'I learned TypeScript while building this project.' }) },
    ];
    const response = await request('POST', '/api/v1/linkedin/posts/generate', auth.auth, {
      mode: 'REPO',
      repoId: '41001',
    });
    expect(response.statusCode).toBe(200);
    const result = JSON.parse(response.body) as {
      post: { status: string; aiGenerated: boolean; sourceRepo: { fullName: string } };
      droppedClaims: number;
    };
    expect(result).toMatchObject({
      post: {
        status: 'DRAFT',
        aiGenerated: true,
        sourceRepo: { fullName: 'member/sample-project' },
      },
      droppedClaims: 0,
    });
    expect(aiBodies).toHaveLength(1);
    const sent = JSON.stringify(aiBodies[0]);
    expect(sent).toContain('A TypeScript learning project.');
    expect(sent).not.toContain('README_MARKER');
    expect(sent).not.toContain('FILE_TEXT_MARKER');
    expect(sent).not.toContain(apiKey);
    expect(sent).not.toContain('@example.test');
    expect(sent).not.toContain('555-');
    expect(linkedinPosts).toBe(0);
  });

  it('analyzes an unselected synced repository through the Phase 9 endpoint, then generates its draft', async () => {
    const auth = await setupUser('unselected-analysis-generation@example.test');
    replies = [
      {
        content: JSON.stringify({
          summary: 'A TypeScript learning project.',
          technologies: ['TypeScript'],
          features: ['A small learning feature.'],
          architecture: 'A simple TypeScript application.',
          highlights: ['A project built to learn TypeScript.'],
        }),
      },
      {
        content: JSON.stringify({
          post: 'I built a small TypeScript project and learned from it.',
        }),
      },
    ];
    const started = await request('POST', '/api/v1/integrations/github/analysis', auth.auth, {
      repoIds: ['41001'],
    });
    expect(started.statusCode).toBe(202);
    const taskId = (JSON.parse(started.body) as { tasks: Array<{ id: string }> }).tasks[0]!.id;
    let task: { status: string } | null = null;
    for (let attempt = 0; attempt < 100; attempt += 1) {
      const response = await request('GET', `/api/v1/tasks/${taskId}`, auth.auth);
      task = JSON.parse(response.body) as { status: string };
      if (task.status === 'SUCCEEDED' || task.status === 'FAILED') break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    expect(task?.status).toBe('SUCCEEDED');
    expect(
      (await prisma.githubRepo.findFirstOrThrow({ where: { userId: auth.user.id } })).selected,
    ).toBe(false);
    const generated = await request('POST', '/api/v1/linkedin/posts/generate', auth.auth, {
      mode: 'REPO',
      repoId: '41001',
    });
    expect(generated.statusCode).toBe(200);
    expect(JSON.parse(generated.body)).toMatchObject({
      post: {
        status: 'DRAFT',
        aiGenerated: true,
        sourceRepo: { fullName: 'member/sample-project' },
      },
    });
    expect(aiBodies).toHaveLength(2);
    const linkedinPrompt = JSON.stringify(aiBodies[1]);
    expect(linkedinPrompt).toContain('A TypeScript learning project.');
    expect(linkedinPrompt).not.toContain('README_MARKER');
    expect(linkedinPrompt).not.toContain('FILE_TEXT_MARKER');
    expect(linkedinPrompt).not.toContain(githubToken);
    expect(linkedinPosts).toBe(0);
    expect(githubRequests).toBeGreaterThan(0);
  });

  it('returns 404 for foreign repositories and ANALYSIS_REQUIRED for owned repositories without an analysis', async () => {
    const owner = await setupUser('repo-owner@example.test', { withAi: false });
    const other = await setupUser('repo-other@example.test', { analysis: true, repoId: 42002 });
    expect(
      (
        await request('POST', '/api/v1/linkedin/posts/generate', other.auth, {
          mode: 'REPO',
          repoId: '41001',
        })
      ).statusCode,
    ).toBe(404);
    const missing = await request('POST', '/api/v1/linkedin/posts/generate', owner.auth, {
      mode: 'REPO',
      repoId: '41001',
    });
    expect(missing.statusCode).toBe(409);
    expect(missing.body).toContain('ANALYSIS_REQUIRED');
    expect(await prisma.linkedInPost.count({ where: { userId: owner.user.id } })).toBe(0);
  });

  it('filters unsupported statements, retries invalid JSON and truncation, and supports notes and polish', async () => {
    const auth = await setupUser('validation@example.test');
    replies = [
      {
        content: JSON.stringify({
          post: 'We reached 500 users. Visit https://invented.example. I learned TypeScript.',
        }),
      },
    ];
    const generated = await request('POST', '/api/v1/linkedin/posts/generate', auth.auth, {
      mode: 'NOTES',
      notes: notesText,
    });
    expect(JSON.parse(generated.body)).toMatchObject({
      post: { content: 'I learned TypeScript.' },
      droppedClaims: 2,
    });
    replies = [
      { content: 'bad json' },
      { content: JSON.stringify({ post: 'A grounded TypeScript post.' }) },
    ];
    const retried = await request('POST', '/api/v1/linkedin/posts/generate', auth.auth, {
      mode: 'NOTES',
      notes: notesText,
    });
    expect(retried.statusCode).toBe(200);
    replies = [
      { content: '{"post":"truncated', finishReason: 'length' },
      { content: JSON.stringify({ post: 'A shorter TypeScript post.' }) },
    ];
    const shortened = await request('POST', '/api/v1/linkedin/posts/generate', auth.auth, {
      mode: 'NOTES',
      notes: notesText,
    });
    expect(shortened.statusCode).toBe(200);
    replies = [{ content: 'bad json' }, { content: 'still bad' }];
    expect(
      (
        await request('POST', '/api/v1/linkedin/posts/generate', auth.auth, {
          mode: 'NOTES',
          notes: notesText,
        })
      ).statusCode,
    ).toBe(502);
    const beforePolish = await prisma.linkedInPost.count({ where: { userId: auth.user.id } });
    const polish = await request('POST', '/api/v1/linkedin/posts/generate', auth.auth, {
      mode: 'POLISH',
      content: 'I built a TypeScript project and learned from the process.',
    });
    expect(polish.statusCode).toBe(200);
    expect(JSON.parse(polish.body)).toHaveProperty('text');
    expect(await prisma.linkedInPost.count({ where: { userId: auth.user.id } })).toBe(beforePolish);
    expect(aiBodies.some((body) => JSON.stringify(body).includes(notesText))).toBe(true);
    expect(aiBodies.some((body) => JSON.stringify(body).includes(postText))).toBe(false);
    fakeAiStatus = 500;
    const unavailable = await request('POST', '/api/v1/linkedin/posts/generate', auth.auth, {
      mode: 'NOTES',
      notes: notesText,
    });
    expect(unavailable.statusCode).toBe(503);
    expect(unavailable.body).not.toContain('provider private text');
    expect(unavailable.body).not.toContain(notesText);
  });

  it('reports source analysis freshness and keeps other users and drafts isolated', async () => {
    const first = await setupUser('source-owner@example.test', { analysis: true });
    const second = await setupUser('source-viewer@example.test', { repoId: 42002 });
    const sources = JSON.parse(
      (await request('GET', '/api/v1/linkedin/sources', first.auth)).body,
    ) as {
      githubConnected: boolean;
      repos: Array<{ id: string; analysis: { stale: boolean } | null }>;
    };
    expect(sources.githubConnected).toBe(true);
    expect(sources.repos).toHaveLength(1);
    expect(sources.repos[0]).toMatchObject({ id: '41001', analysis: { stale: false } });
    const secondPosts = JSON.parse(
      (await request('GET', '/api/v1/linkedin/posts', second.auth)).body,
    ) as { items: unknown[] };
    expect(secondPosts.items).toEqual([]);
    expect(
      (
        await request('POST', '/api/v1/linkedin/posts/generate', second.auth, {
          mode: 'REPO',
          repoId: '41001',
        })
      ).statusCode,
    ).toBe(404);
  });

  it('enforces generation limits and the one-in-flight lock, and maps missing AI config', async () => {
    const noAi = await setupUser('no-ai@example.test', { withAi: false, repo: false });
    const noProvider = await request('POST', '/api/v1/linkedin/posts/generate', noAi.auth, {
      mode: 'NOTES',
      notes: notesText,
    });
    expect(noProvider.statusCode).toBe(422);
    expect(noProvider.body).toContain('AI_NOT_CONFIGURED');
    const auth = await setupUser('rate-limit@example.test', { repo: false });
    for (let index = 0; index < 6; index += 1)
      expect(
        (
          await request('POST', '/api/v1/linkedin/posts/generate', auth.auth, {
            mode: 'NOTES',
            notes: notesText,
          })
        ).statusCode,
      ).toBe(200);
    expect(
      (
        await request('POST', '/api/v1/linkedin/posts/generate', auth.auth, {
          mode: 'NOTES',
          notes: notesText,
        })
      ).statusCode,
    ).toBe(429);
    const concurrent = await setupUser('concurrent@example.test', { repo: false });
    let release!: () => void;
    let aiRequestStarted!: () => void;
    const firstAiRequest = new Promise<void>((resolve) => {
      aiRequestStarted = resolve;
    });
    holdAi = (resolve) => {
      release = resolve;
      aiRequestStarted();
    };
    const first = request('POST', '/api/v1/linkedin/posts/generate', concurrent.auth, {
      mode: 'NOTES',
      notes: notesText,
    });
    // Wait for the provider to actually receive the first request instead of
    // guessing with a fixed sleep; the lock must already be held here.
    await firstAiRequest;
    const second = await request('POST', '/api/v1/linkedin/posts/generate', concurrent.auth, {
      mode: 'NOTES',
      notes: notesText,
    });
    expect(second.statusCode).toBe(429);
    holdAi = null;
    release();
    expect((await first).statusCode).toBe(200);
  });

  it('marks polished saves as AI-assisted, keeps repo links nullable, and publishes generated drafts only after approval', async () => {
    const auth = await setupUser('approval-after-ai@example.test', { analysis: true });
    const generated = JSON.parse(
      (
        await request('POST', '/api/v1/linkedin/posts/generate', auth.auth, {
          mode: 'REPO',
          repoId: '41001',
        })
      ).body,
    ) as { post: { id: string; version: number; content: string; aiGenerated: boolean } };
    expect(linkedinPosts).toBe(0);
    const polished = await request(
      'PUT',
      `/api/v1/linkedin/posts/${generated.post.id}`,
      auth.auth,
      { version: generated.post.version, content: generated.post.content, aiAssisted: true },
    );
    expect(JSON.parse(polished.body)).toMatchObject({ aiGenerated: true });
    const post = JSON.parse(polished.body) as { id: string; version: number };
    expect(
      (
        await request('PUT', `/api/v1/linkedin/posts/${post.id}`, auth.auth, {
          version: post.version,
          content: generated.post.content,
          aiAssisted: false,
        })
      ).statusCode,
    ).toBe(400);
    await addLinkedinConnection(auth.user.id);
    const withoutApproval = await request(
      'POST',
      `/api/v1/linkedin/posts/${post.id}/publish`,
      auth.auth,
      { version: post.version },
    );
    expect(withoutApproval.statusCode).toBe(409);
    expect(linkedinPosts).toBe(0);
    const approved = JSON.parse(
      (
        await request('POST', `/api/v1/linkedin/posts/${post.id}/approve`, auth.auth, {
          version: post.version,
        })
      ).body,
    ) as { version: number };
    expect(
      (
        await request('POST', `/api/v1/linkedin/posts/${post.id}/publish`, auth.auth, {
          version: approved.version,
        })
      ).statusCode,
    ).toBe(200);
    expect(linkedinPosts).toBe(1);
    await prisma.githubRepo.delete({ where: { id: auth.repo!.id } });
    expect(
      (await prisma.linkedInPost.findUniqueOrThrow({ where: { id: post.id } })).sourceRepoId,
    ).toBeNull();
    expect(
      await prisma.aiUsageRecord.findMany({
        where: { userId: auth.user.id },
        select: { feature: true, success: true },
      }),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ feature: 'linkedin-post-repo', success: true }),
      ]),
    );
  });

  it('keeps note and draft text out of application logs', async () => {
    const auth = await setupUser('privacy@example.test', { repo: false });
    await request('POST', '/api/v1/linkedin/posts/generate', auth.auth, {
      mode: 'NOTES',
      notes: notesText,
    });
    expect(logs.logs.join('\n')).not.toContain(notesText);
    expect(logs.logs.join('\n')).not.toContain(apiKey);
    expect(logs.logs.join('\n')).not.toContain(postText);
  });
});
