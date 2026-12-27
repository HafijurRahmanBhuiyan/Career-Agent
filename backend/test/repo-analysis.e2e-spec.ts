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
import { TaskQueueService } from '../src/modules/repo-analysis/task-queue';
import { RedisService } from '../src/redis/redis.service';
import { EncryptionService } from '../src/modules/secrets/encryption.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { captureStdout, createTestApp, resetAuthDatabase } from './test-utils';

describe('repository analysis API and worker (e2e)', () => {
  let app: NestFastifyApplication;
  let config: AppConfig;
  let prisma: PrismaService;
  let sessions: SessionService;
  let encryption: EncryptionService;
  let worker: RepoAnalysisWorker;
  let queue: TaskQueueService;
  let fakeGithub: Server;
  let fakeAi: Server;
  let githubUrl = '';
  let aiUrl = '';
  let aiBody = '';
  let aiCalls = 0;
  let aiRequestBodies: Array<Record<string, unknown>> = [];
  let fakeAiReplies: Array<{ content: string; finishReason: string }> = [];
  let githubStatus = 200;
  let transientGithubFailures = 0;
  let headStatus = 200;
  let languagesStatus = 200;
  let readmeStatus = 200;
  let treeStatus = 200;
  let treeTruncated = false;
  let headSha = 'a'.repeat(40);
  let treeEntries: Array<Record<string, unknown>> = [];
  let languageBytes: Record<string, number> = { TypeScript: 400 };
  let fileContents: Record<string, string> = {};
  let fileStatuses: Record<string, number> = {};
  const githubToken = 'e2e-github-token-do-not-log';
  const sourceMarker = 'README_SECRET_MARKER_DO_NOT_SEND';
  const modelOutput = {
    summary: 'A TypeScript service using Express.',
    technologies: ['TypeScript', 'Express', 'Kubernetes'],
    features: ['Provides an Express HTTP service', 'Serves 1,000 users'],
    architecture: 'A TypeScript application with a package manifest.',
    highlights: ['Built an Express service', 'Served 1,000 users'],
  };
  const logs = captureStdout();
  let queuePrefix = '';

  beforeAll(async () => {
    fakeGithub = createServer((request, response) => {
      const url = new URL(request.url ?? '/', 'http://127.0.0.1');
      response.setHeader('content-type', 'application/json');
      if (request.headers.authorization !== `Bearer ${githubToken}`) {
        response.writeHead(401);
        response.end('{}');
        return;
      }
      if (transientGithubFailures > 0) {
        transientGithubFailures -= 1;
        response.writeHead(500);
        response.end('{}');
        return;
      }
      if (githubStatus !== 200) {
        response.writeHead(githubStatus);
        response.end('{}');
        return;
      }
      if (url.pathname.endsWith('/commits')) {
        if (headStatus !== 200) {
          response.writeHead(
            headStatus,
            [301, 302, 307, 308].includes(headStatus) ? { location: `${githubUrl}/renamed` } : {},
          );
          response.end('{}');
        } else response.end(JSON.stringify([{ sha: headSha }]));
      } else if (url.pathname.endsWith('/languages')) {
        if (languagesStatus !== 200) {
          response.writeHead(languagesStatus);
          response.end('{}');
        } else response.end(JSON.stringify(languageBytes));
      } else if (url.pathname.endsWith('/readme')) {
        if (readmeStatus !== 200) {
          response.writeHead(readmeStatus);
          response.end('{}');
        } else
          response.end(
            JSON.stringify({
              size: sourceMarker.length,
              encoding: 'base64',
              content: Buffer.from(
                `# Example\nAPI_TOKEN=${sourceMarker}\nA TypeScript Express service.`,
              ).toString('base64'),
            }),
          );
      } else if (url.pathname.endsWith(`/git/trees/${headSha}`)) {
        if (treeStatus !== 200) {
          response.writeHead(treeStatus);
          response.end('{}');
        } else response.end(JSON.stringify({ truncated: treeTruncated, tree: treeEntries }));
      } else if (url.pathname.includes('/contents/')) {
        const path = decodeURIComponent(url.pathname.split('/contents/')[1] ?? '');
        const status = fileStatuses[path];
        if (status) {
          response.writeHead(status);
          response.end('{}');
          return;
        }
        const content = fileContents[path];
        if (!content) {
          response.writeHead(404);
          response.end('{}');
          return;
        }
        response.end(
          JSON.stringify({
            size: Buffer.byteLength(content),
            encoding: 'base64',
            content: Buffer.from(content).toString('base64'),
          }),
        );
      } else {
        response.writeHead(404);
        response.end('{}');
      }
    });
    fakeAi = createServer((request, response) => {
      const chunks: Buffer[] = [];
      request.on('data', (chunk: Buffer) => chunks.push(chunk));
      request.on('end', () => {
        aiCalls += 1;
        const rawBody = Buffer.concat(chunks).toString('utf8');
        aiBody = rawBody;
        const parsedBody = JSON.parse(rawBody) as Record<string, unknown>;
        aiRequestBodies.push(parsedBody);
        const reply = fakeAiReplies.shift() ?? {
          content: JSON.stringify(modelOutput),
          finishReason: 'stop',
        };
        response.writeHead(200, { 'content-type': 'application/json' });
        response.end(
          JSON.stringify({
            id: 'chatcmpl-test',
            object: 'chat.completion',
            model: 'e2e-model',
            choices: [
              {
                index: 0,
                message: {
                  role: 'assistant',
                  content: reply.content,
                },
                finish_reason: reply.finishReason,
              },
            ],
            usage: { prompt_tokens: 50, completion_tokens: 30, total_tokens: 80 },
          }),
        );
      });
    });
    await Promise.all([
      new Promise<void>((resolve) => fakeGithub.listen(0, '127.0.0.1', resolve)),
      new Promise<void>((resolve) => fakeAi.listen(0, '127.0.0.1', resolve)),
    ]);
    githubUrl = `http://127.0.0.1:${(fakeGithub.address() as AddressInfo).port}`;
    aiUrl = `http://127.0.0.1:${(fakeAi.address() as AddressInfo).port}/v1`;
    queuePrefix = `repo-analysis-e2e-${process.pid}-${Date.now()}`;
    ({ app, config } = await createTestApp({
      GITHUB_API_BASE_URL: githubUrl,
      AI_ALLOW_PRIVATE_BASE_URLS: 'true',
      TASK_QUEUE_PREFIX: queuePrefix,
      ENCRYPTION_KEYS: JSON.stringify({ test: Buffer.alloc(32, 9).toString('base64') }),
      ENCRYPTION_KEY_ID: 'test',
      LOG_LEVEL: 'info',
    }));
    prisma = app.get(PrismaService);
    sessions = app.get(SessionService);
    encryption = app.get(EncryptionService);
    worker = app.get(RepoAnalysisWorker);
    queue = app.get(TaskQueueService);
    await worker.start();
  });

  beforeEach(async () => {
    // Stop the worker before draining BullMQ keys so delayed/stalled jobs from the
    // previous test cannot be picked up mid-clear and race with the next test.
    await worker.stop();
    await clearQueuePrefix();
    await worker.start();
    await resetAuthDatabase(prisma);
    aiBody = '';
    aiCalls = 0;
    aiRequestBodies = [];
    fakeAiReplies = [];
    githubStatus = 200;
    transientGithubFailures = 0;
    headStatus = 200;
    languagesStatus = 200;
    readmeStatus = 200;
    treeStatus = 200;
    treeTruncated = false;
    headSha = 'a'.repeat(40);
    treeEntries = [
      { path: 'package.json', type: 'blob', mode: '100644', size: 45 },
      { path: 'src/main.ts', type: 'blob', mode: '100644', size: 12 },
      { path: 'src/index.ts', type: 'blob', mode: '100644', size: 40 },
      { path: '.env', type: 'blob', mode: '100644', size: 30 },
    ];
    languageBytes = { TypeScript: 400 };
    fileContents = {
      'package.json': '{"dependencies":{"express":"^5"}}',
      'src/main.ts': 'export {}',
      'src/index.ts': 'export const service = "express";',
    };
    fileStatuses = {};
    logs.logs.length = 0;
  });

  afterAll(async () => {
    try {
      await worker.stop();
      await clearQueuePrefix();
      await app.close();
      await Promise.all([
        new Promise<void>((resolve, reject) =>
          fakeGithub.close((error) => (error ? reject(error) : resolve())),
        ),
        new Promise<void>((resolve, reject) =>
          fakeAi.close((error) => (error ? reject(error) : resolve())),
        ),
      ]);
    } finally {
      logs.restore();
    }
  });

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
    withAi = true,
    githubRepoId = 9001,
    repoName = 'example',
  ) {
    const user = await prisma.user.create({
      data: {
        googleSub: `analysis-${email}`,
        email,
        emailVerified: true,
        name: email,
        role: UserRole.USER,
      },
    });
    const session = await sessions.createForUser(user.id, {
      requestId: 'analysis-e2e',
      userAgent: 'jest',
    });
    const connectionService = app.get(OAuthConnectionService);
    const connection = await connectionService.saveGithub(
      user.id,
      {
        providerAccountId: `github-${email}`,
        login: `login-${email}`,
        avatarUrl: null,
      },
      [],
      { accessToken: githubToken, refreshToken: null, expiresIn: null },
    );
    const repo = await prisma.githubRepo.create({
      data: {
        userId: user.id,
        connectionId: connection.id,
        githubRepoId: BigInt(githubRepoId),
        fullName: `career-agent/${repoName}`,
        name: repoName,
        htmlUrl: `https://github.com/career-agent/${repoName}`,
        description: null,
        language: 'TypeScript',
        stars: 0,
        forks: 0,
        isFork: false,
        isArchived: false,
        selected: true,
        selectedAt: new Date(),
        syncedAt: new Date(),
      },
    });
    if (withAi) {
      const providerId = uuidv7();
      const apiKey = 'e2e-ai-key-do-not-log';
      await prisma.aiProviderConfig.create({
        data: {
          id: providerId,
          userId: user.id,
          kind: AiProviderKind.CUSTOM_OPENAI_COMPATIBLE,
          displayName: 'Local analysis server',
          baseUrl: aiUrl,
          model: 'e2e-model',
          apiKeyEnc: encryption.encrypt(apiKey, `ai-provider-key:${user.id}:${providerId}`),
          keyLast4: apiKey.slice(-4),
          priority: 0,
        },
      });
    }
    return {
      user,
      repo,
      connectionId: connection.id,
      auth: {
        cookie: `${sessionCookieName(config.cookieSecure)}=${session.token}`,
        csrf: session.csrfToken,
      },
    };
  }

  async function addSelectedRepo(userId: string, connectionId: string, githubRepoId: number) {
    return prisma.githubRepo.create({
      data: {
        userId,
        connectionId,
        githubRepoId: BigInt(githubRepoId),
        fullName: `career-agent/repo-${githubRepoId}`,
        name: `repo-${githubRepoId}`,
        htmlUrl: `https://github.com/career-agent/repo-${githubRepoId}`,
        description: null,
        language: 'TypeScript',
        stars: 0,
        forks: 0,
        isFork: false,
        isArchived: false,
        selected: true,
        selectedAt: new Date(),
        syncedAt: new Date(),
      },
    });
  }

  function request(
    method: 'GET' | 'POST',
    path: string,
    auth?: { cookie: string; csrf: string },
    body?: unknown,
  ) {
    return app.inject({
      method,
      url: path,
      headers: {
        ...(auth ? { cookie: auth.cookie } : {}),
        ...(method === 'POST'
          ? { origin: config.webOrigin, ...(auth ? { 'x-csrf-token': auth.csrf } : {}) }
          : {}),
      },
      ...(body === undefined ? {} : { payload: body as Record<string, unknown> }),
    });
  }

  async function waitForTask(
    auth: { cookie: string; csrf: string },
    id: string,
    options: { timeoutMs?: number } = {},
  ) {
    // The worker can be paused/resumed by tests and the full e2e suite can contend on
    // the shared DB/Redis, so a fixed 100x100ms window was too tight and flaky.
    // Poll the real task row status with a generous deadline instead of a short loop.
    const deadline = Date.now() + (options.timeoutMs ?? 30_000);
    while (Date.now() < deadline) {
      const response = await request('GET', `/api/v1/tasks/${id}`, auth);
      const task = JSON.parse(response.body) as { status: string; errorCode?: string };
      if (task.status === 'SUCCEEDED' || task.status === 'FAILED') return task;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    const final = JSON.parse((await request('GET', `/api/v1/tasks/${id}`, auth)).body) as {
      status: string;
      errorCode?: string;
    };
    throw new Error(
      `Analysis task did not finish within the test window (status=${final.status}, errorCode=${String(final.errorCode ?? '')})`,
    );
  }

  async function withWorkerPaused<T>(run: () => Promise<T>): Promise<T> {
    await worker.stop();
    try {
      return await run();
    } finally {
      await clearQueuePrefix();
      await worker.start();
    }
  }

  it('requires session and Origin/CSRF', async () => {
    const owner = await setupUser('owner@example.test');
    expect(
      (await request('POST', '/api/v1/integrations/github/analysis', undefined, {})).statusCode,
    ).toBe(401);
    expect(
      (
        await request(
          'POST',
          '/api/v1/integrations/github/analysis',
          { cookie: owner.auth.cookie, csrf: '' },
          {},
        )
      ).statusCode,
    ).toBe(403);
  });

  it('returns 404 for a foreign repository id when user B has no repository rows', async () => {
    const owner = await setupUser('foreign-owner-empty@example.test');
    const other = await setupUser('foreign-user-empty@example.test');
    await prisma.githubRepo.deleteMany({ where: { userId: other.user.id } });
    const before = await prisma.taskRun.count();
    const response = await request('POST', '/api/v1/integrations/github/analysis', other.auth, {
      repoIds: [owner.repo.githubRepoId.toString()],
    });
    expect(response.statusCode).toBe(404);
    expect(await prisma.taskRun.count()).toBe(before);
  });

  it('returns 404 for a foreign repository id when user B selected a different GitHub id', async () => {
    const owner = await setupUser('foreign-owner-different@example.test', true, 9011);
    const other = await setupUser('foreign-user-different@example.test', true, 9012);
    const before = await prisma.taskRun.count();
    const response = await request('POST', '/api/v1/integrations/github/analysis', other.auth, {
      repoIds: [owner.repo.githubRepoId.toString()],
    });
    expect(response.statusCode).toBe(404);
    expect(await prisma.taskRun.count()).toBe(before);
  });

  it('analyzes an owned synced repository even when it is not selected', async () => {
    const { auth, user, connectionId, repo } = await setupUser('unselected-repo@example.test');
    await prisma.githubRepo.update({
      where: { id: repo.id },
      data: { selected: false, selectedAt: null },
    });
    const response = await request('POST', '/api/v1/integrations/github/analysis', auth, {
      repoIds: [repo.githubRepoId.toString()],
    });
    expect(response.statusCode).toBe(202);
    const taskId = (JSON.parse(response.body) as { tasks: Array<{ id: string }> }).tasks[0]!.id;
    expect((await waitForTask(auth, taskId)).status).toBe('SUCCEEDED');
    expect(await prisma.repoAnalysis.findUnique({ where: { repoId: repo.id } })).not.toBeNull();
    expect(await prisma.githubRepo.findUniqueOrThrow({ where: { id: repo.id } })).toMatchObject({
      userId: user.id,
      connectionId,
      selected: false,
    });
  });

  it('isolates tasks and analyses when both users have the same GitHub repository id', async () => {
    const owner = await setupUser('same-id-owner@example.test', true, 9001);
    const other = await setupUser('same-id-other@example.test', true, 9001);
    const enqueue = async (auth: typeof owner.auth, repoId: string) => {
      const response = await request('POST', '/api/v1/integrations/github/analysis', auth, {
        repoIds: [repoId],
      });
      expect(response.statusCode).toBe(202);
      return (JSON.parse(response.body) as { tasks: Array<{ id: string }> }).tasks[0]!.id;
    };
    const ownerTaskId = await enqueue(owner.auth, owner.repo.githubRepoId.toString());
    const otherTaskId = await enqueue(other.auth, other.repo.githubRepoId.toString());
    expect((await waitForTask(owner.auth, ownerTaskId)).status).toBe('SUCCEEDED');
    expect((await waitForTask(other.auth, otherTaskId)).status).toBe('SUCCEEDED');

    const ownerTasks = await prisma.taskRun.findMany({ where: { userId: owner.user.id } });
    const otherTasks = await prisma.taskRun.findMany({ where: { userId: other.user.id } });
    expect(ownerTasks).toHaveLength(1);
    expect(otherTasks).toHaveLength(1);
    expect(ownerTasks[0]?.refId).toBe(owner.repo.id);
    expect(otherTasks[0]?.refId).toBe(other.repo.id);
    expect(owner.repo.id).not.toBe(other.repo.id);

    const ownerAnalyses = await prisma.repoAnalysis.findMany({ where: { userId: owner.user.id } });
    const otherAnalyses = await prisma.repoAnalysis.findMany({ where: { userId: other.user.id } });
    expect(ownerAnalyses.map((row) => row.repoId)).toEqual([owner.repo.id]);
    expect(otherAnalyses.map((row) => row.repoId)).toEqual([other.repo.id]);

    const ownerList = JSON.parse(
      (await request('GET', '/api/v1/integrations/github/analysis', owner.auth)).body,
    ) as { items: Array<{ fullName: string; task: { id: string } }> };
    const otherList = JSON.parse(
      (await request('GET', '/api/v1/integrations/github/analysis', other.auth)).body,
    ) as { items: Array<{ fullName: string; task: { id: string } }> };
    expect(ownerList.items.map((item) => item.fullName)).toEqual(['career-agent/example']);
    expect(otherList.items.map((item) => item.fullName)).toEqual(['career-agent/example']);
    expect(ownerList.items[0]?.task.id).toBe(ownerTaskId);
    expect(otherList.items[0]?.task.id).toBe(otherTaskId);
    expect((await request('GET', `/api/v1/tasks/${ownerTaskId}`, other.auth)).statusCode).toBe(404);
  });

  it('queues, runs, stores and returns grounded output without sending private files or secrets', async () => {
    const { auth, repo } = await setupUser('success@example.test');
    const response = await request('POST', '/api/v1/integrations/github/analysis', auth, {
      repoIds: [repo.githubRepoId.toString()],
    });
    expect(response.statusCode).toBe(202);
    const task = (JSON.parse(response.body) as { tasks: Array<{ id: string; repoId: string }> })
      .tasks[0]!;
    const completed = await waitForTask(auth, task.id);
    expect(completed.status).toBe('SUCCEEDED');
    const stored = await prisma.repoAnalysis.findUnique({ where: { repoId: repo.id } });
    expect(stored).not.toBeNull();
    expect(stored?.result).toMatchObject({
      summary: 'A TypeScript service using Express.',
      technologies: ['TypeScript', 'Express'],
    });
    expect(stored?.result).not.toHaveProperty(
      'technologies',
      expect.arrayContaining(['Kubernetes']),
    );
    expect(stored?.result).not.toHaveProperty(
      'features',
      expect.arrayContaining(['Serves 1,000 users']),
    );
    expect(aiBody).not.toContain(githubToken);
    expect(aiBody).not.toContain(sourceMarker);
    expect(aiBody).not.toContain('.env');
    expect(aiBody).not.toContain('1,000');
    expect(logs.logs.join('')).not.toContain(githubToken);
    expect(logs.logs.join('')).not.toContain(sourceMarker);
    const list = await request('GET', '/api/v1/integrations/github/analysis', auth);
    const listBody = JSON.parse(list.body) as {
      items: Array<{ analysis: { summary: string } | null }>;
    };
    expect(listBody.items[0]?.analysis?.summary).toBe('A TypeScript service using Express.');
    const job = await queue.queue.getJob(task.id);
    expect(job?.data).toEqual({ taskRunId: task.id });
  });

  it('skips a too-large and a missing file while counting only content actually read', async () => {
    fileStatuses = { 'package.json': 403, 'src/main.ts': 404 };
    const { auth, repo } = await setupUser('unreadable-files@example.test');
    const response = await request('POST', '/api/v1/integrations/github/analysis', auth, {
      repoIds: [repo.githubRepoId.toString()],
    });
    const id = (JSON.parse(response.body) as { tasks: Array<{ id: string }> }).tasks[0]!.id;
    expect((await waitForTask(auth, id)).status).toBe('SUCCEEDED');
    const analysis = await prisma.repoAnalysis.findUnique({ where: { repoId: repo.id } });
    expect(analysis?.filesRead).toBe(2);
    expect(analysis?.result).toHaveProperty('filesSkipped', 2);
  });

  it('continues without a README or language data when those optional endpoints return 4xx', async () => {
    readmeStatus = 404;
    languagesStatus = 403;
    const { auth, repo } = await setupUser('missing-readme@example.test');
    const response = await request('POST', '/api/v1/integrations/github/analysis', auth, {
      repoIds: [repo.githubRepoId.toString()],
    });
    const id = (JSON.parse(response.body) as { tasks: Array<{ id: string }> }).tasks[0]!.id;
    expect((await waitForTask(auth, id)).status).toBe('SUCCEEDED');
    expect((await prisma.repoAnalysis.findUnique({ where: { repoId: repo.id } }))?.filesRead).toBe(
      3,
    );
  });

  it('continues with a partial tree and stores the truncated flag', async () => {
    treeTruncated = true;
    const { auth, repo } = await setupUser('truncated-tree@example.test');
    const response = await request('POST', '/api/v1/integrations/github/analysis', auth, {
      repoIds: [repo.githubRepoId.toString()],
    });
    const id = (JSON.parse(response.body) as { tasks: Array<{ id: string }> }).tasks[0]!.id;
    expect((await waitForTask(auth, id)).status).toBe('SUCCEEDED');
    expect((await prisma.repoAnalysis.findUnique({ where: { repoId: repo.id } }))?.truncated).toBe(
      true,
    );
  });

  it('permanently fails an empty repository without a retry', async () => {
    headStatus = 409;
    const { auth, repo } = await setupUser('empty-repo@example.test');
    const response = await request('POST', '/api/v1/integrations/github/analysis', auth, {
      repoIds: [repo.githubRepoId.toString()],
    });
    const id = (JSON.parse(response.body) as { tasks: Array<{ id: string }> }).tasks[0]!.id;
    expect(await waitForTask(auth, id)).toMatchObject({
      status: 'FAILED',
      errorCode: 'REPO_EMPTY',
    });
    expect((await prisma.taskRun.findUnique({ where: { id } }))?.attempts).toBe(1);
  });

  it('permanently rejects a renamed repository redirect without following it', async () => {
    headStatus = 301;
    const { auth, repo } = await setupUser('renamed-repo@example.test');
    const response = await request('POST', '/api/v1/integrations/github/analysis', auth, {
      repoIds: [repo.githubRepoId.toString()],
    });
    const id = (JSON.parse(response.body) as { tasks: Array<{ id: string }> }).tasks[0]!.id;
    expect(await waitForTask(auth, id)).toMatchObject({
      status: 'FAILED',
      errorCode: 'REPO_UNAVAILABLE',
    });
    expect((await prisma.taskRun.findUnique({ where: { id } }))?.attempts).toBe(1);
  });

  it('fails permanently without calling AI when no README, manifest, or entry file can be read', async () => {
    readmeStatus = 404;
    fileStatuses = { 'package.json': 404, 'src/main.ts': 404, 'src/index.ts': 404 };
    const { auth, repo } = await setupUser('insufficient-content@example.test');
    const response = await request('POST', '/api/v1/integrations/github/analysis', auth, {
      repoIds: [repo.githubRepoId.toString()],
    });
    const id = (JSON.parse(response.body) as { tasks: Array<{ id: string }> }).tasks[0]!.id;
    expect(await waitForTask(auth, id)).toMatchObject({
      status: 'FAILED',
      errorCode: 'INSUFFICIENT_CONTENT',
    });
    expect(aiCalls).toBe(0);
    expect((await prisma.taskRun.findUnique({ where: { id } }))?.attempts).toBe(1);
  });

  it('analyzes a bounded Python source sample when README and manifests are absent', async () => {
    readmeStatus = 404;
    languageBytes = { Python: 100 };
    treeEntries = [
      { path: 'main.py', type: 'blob', mode: '100644', size: 77 },
      { path: 'util.py', type: 'blob', mode: '100644', size: 57 },
    ];
    fileContents = {
      'main.py':
        'from flask import Flask\nAPI_TOKEN=source-sample-secret-marker\nprint("source-file-log-marker")',
      'util.py': 'def greet(name):\n    return f"hello {name}"',
    };
    const { auth, repo } = await setupUser('python-source-sample@example.test');
    const response = await request('POST', '/api/v1/integrations/github/analysis', auth, {
      repoIds: [repo.githubRepoId.toString()],
    });
    const id = (JSON.parse(response.body) as { tasks: Array<{ id: string }> }).tasks[0]!.id;
    expect((await waitForTask(auth, id)).status).toBe('SUCCEEDED');
    const analysis = await prisma.repoAnalysis.findUnique({ where: { repoId: repo.id } });
    expect(analysis?.result).toHaveProperty('sourceSampleOnly', true);
    expect(analysis?.truncated).toBe(true);
    const list = JSON.parse(
      (await request('GET', '/api/v1/integrations/github/analysis', auth)).body,
    ) as { items: Array<{ analysis: { sourceSampleOnly: boolean } }> };
    expect(list.items[0]?.analysis.sourceSampleOnly).toBe(true);
    expect(aiBody).toContain('partial source sample, no README or manifest');
    expect(aiBody).toContain('main.py');
    expect(aiBody).toContain('util.py');
    expect(aiBody).not.toContain('source-sample-secret-marker');
    expect(logs.logs.join('')).not.toContain('source-file-log-marker');
    expect(logs.logs.join('')).not.toContain('source-sample-secret-marker');
  });

  it('returns INSUFFICIENT_CONTENT for an image-only repository without calling AI', async () => {
    readmeStatus = 404;
    treeEntries = [{ path: 'assets/cover.png', type: 'blob', mode: '100644', size: 800 }];
    const { auth, repo } = await setupUser('image-only-repo@example.test');
    const response = await request('POST', '/api/v1/integrations/github/analysis', auth, {
      repoIds: [repo.githubRepoId.toString()],
    });
    const id = (JSON.parse(response.body) as { tasks: Array<{ id: string }> }).tasks[0]!.id;
    expect(await waitForTask(auth, id)).toMatchObject({
      status: 'FAILED',
      errorCode: 'INSUFFICIENT_CONTENT',
    });
    expect(aiCalls).toBe(0);
  });

  it('rejects missing AI configuration before creating tasks', async () => {
    const { auth, repo } = await setupUser('no-ai@example.test', false);
    const response = await request('POST', '/api/v1/integrations/github/analysis', auth, {
      repoIds: [repo.githubRepoId.toString()],
    });
    expect(response.statusCode).toBe(422);
    expect((JSON.parse(response.body) as { error: { code: string } }).error.code).toBe(
      'AI_NOT_CONFIGURED',
    );
    expect(await prisma.taskRun.count()).toBe(0);
  });

  it('returns 409 when the GitHub connection is missing', async () => {
    const { auth, user, repo } = await setupUser('disconnected@example.test');
    await prisma.oAuthConnection.deleteMany({ where: { userId: user.id } });
    const response = await request('POST', '/api/v1/integrations/github/analysis', auth, {
      repoIds: [repo.githubRepoId.toString()],
    });
    expect(response.statusCode).toBe(409);
    expect((JSON.parse(response.body) as { error: { code: string } }).error.code).toBe(
      'INTEGRATION_NOT_CONNECTED',
    );
  });

  it('marks GitHub 401 as reauthentication required without retry', async () => {
    githubStatus = 401;
    const { auth, repo, user } = await setupUser('revoked@example.test');
    const response = await request('POST', '/api/v1/integrations/github/analysis', auth, {
      repoIds: [repo.githubRepoId.toString()],
    });
    const id = (JSON.parse(response.body) as { tasks: Array<{ id: string }> }).tasks[0]!.id;
    const task = await waitForTask(auth, id);
    expect(task).toMatchObject({ status: 'FAILED', errorCode: 'INTEGRATION_REAUTH_REQUIRED' });
    expect((await prisma.oAuthConnection.findFirst({ where: { userId: user.id } }))?.status).toBe(
      'NEEDS_REAUTH',
    );
    expect((await prisma.taskRun.findUnique({ where: { id } }))?.attempts).toBe(1);
  });

  it('retries a transient GitHub 500 and records the successful attempt count', async () => {
    transientGithubFailures = 1;
    const { auth, repo } = await setupUser('retry-github@example.test');
    const response = await request('POST', '/api/v1/integrations/github/analysis', auth, {
      repoIds: [repo.githubRepoId.toString()],
    });
    const id = (JSON.parse(response.body) as { tasks: Array<{ id: string }> }).tasks[0]!.id;
    expect((await waitForTask(auth, id)).status).toBe('SUCCEEDED');
    expect((await prisma.taskRun.findUnique({ where: { id } }))?.attempts).toBe(2);
  });

  it('retries truncated output once with only a corrective instruction and succeeds in one task attempt', async () => {
    fakeAiReplies = [
      { content: '{"summary":"cut off', finishReason: 'length' },
      { content: JSON.stringify(modelOutput), finishReason: 'stop' },
    ];
    const { auth, repo } = await setupUser('truncated-ai-output@example.test');
    const response = await request('POST', '/api/v1/integrations/github/analysis', auth, {
      repoIds: [repo.githubRepoId.toString()],
    });
    const id = (JSON.parse(response.body) as { tasks: Array<{ id: string }> }).tasks[0]!.id;
    expect((await waitForTask(auth, id)).status).toBe('SUCCEEDED');
    expect((await prisma.taskRun.findUnique({ where: { id } }))?.attempts).toBe(1);
    expect(aiCalls).toBe(2);
    expect(aiRequestBodies[0]).toMatchObject({ max_tokens: 6000 });
    const messageContent = (body: Record<string, unknown>) => {
      const messages = body.messages as Array<{ role: string; content: string }>;
      return messages.find((message) => message.role === 'user')?.content;
    };
    const originalContent = messageContent(aiRequestBodies[0]!);
    expect(messageContent(aiRequestBodies[1]!)).toBe(
      `${originalContent}\n\nYour previous reply was cut off. Reply again with the complete JSON object only. Keep every field short.`,
    );
    expect(aiBody).not.toContain(githubToken);
    expect(aiBody).not.toContain(sourceMarker);
    expect(JSON.stringify(aiRequestBodies)).not.toContain('e2e-ai-key-do-not-log');
  });

  it('retries two invalid AI replies once and records a permanent fixed failure', async () => {
    fakeAiReplies = [
      { content: '{not json', finishReason: 'stop' },
      { content: '{still not json', finishReason: 'stop' },
    ];
    const { auth, repo } = await setupUser('invalid-output@example.test');
    const response = await request('POST', '/api/v1/integrations/github/analysis', auth, {
      repoIds: [repo.githubRepoId.toString()],
    });
    const id = (JSON.parse(response.body) as { tasks: Array<{ id: string }> }).tasks[0]!.id;
    const task = await waitForTask(auth, id);
    expect(task).toMatchObject({ status: 'FAILED', errorCode: 'AI_INVALID_RESPONSE' });
    expect(aiCalls).toBe(2);
    expect(aiBody).not.toContain(githubToken);
    expect(aiBody).not.toContain(sourceMarker);
  });

  it('keeps the grounded summary sentence and removes an unsupported numeric sentence', async () => {
    fakeAiReplies = [
      {
        content: JSON.stringify({
          ...modelOutput,
          summary: 'This service supports 9000 customers. A TypeScript service using Express.',
        }),
        finishReason: 'stop',
      },
    ];
    const { auth, repo } = await setupUser('summary-grounding@example.test');
    const response = await request('POST', '/api/v1/integrations/github/analysis', auth, {
      repoIds: [repo.githubRepoId.toString()],
    });
    const id = (JSON.parse(response.body) as { tasks: Array<{ id: string }> }).tasks[0]!.id;
    expect((await waitForTask(auth, id)).status).toBe('SUCCEEDED');
    const analysis = await prisma.repoAnalysis.findUnique({ where: { repoId: repo.id } });
    expect(analysis?.result).toHaveProperty('summary', 'A TypeScript service using Express.');
  });

  it('skips the AI call at an unchanged head unless the request is forced', async () => {
    const { auth, repo } = await setupUser('unchanged-head@example.test');
    const start = async (force = false) =>
      request('POST', '/api/v1/integrations/github/analysis', auth, {
        repoIds: [repo.githubRepoId.toString()],
        ...(force ? { force: true } : {}),
      });
    const first = await start();
    const firstId = (JSON.parse(first.body) as { tasks: Array<{ id: string }> }).tasks[0]!.id;
    expect((await waitForTask(auth, firstId)).status).toBe('SUCCEEDED');
    expect(aiCalls).toBe(1);
    const second = await start();
    const secondId = (JSON.parse(second.body) as { tasks: Array<{ id: string }> }).tasks[0]!.id;
    expect((await waitForTask(auth, secondId)).status).toBe('SUCCEEDED');
    expect(aiCalls).toBe(1);
    const forced = await start(true);
    const forcedId = (JSON.parse(forced.body) as { tasks: Array<{ id: string }> }).tasks[0]!.id;
    expect((await waitForTask(auth, forcedId)).status).toBe('SUCCEEDED');
    expect(aiCalls).toBe(2);
  });

  it('reuses the queued task for a duplicate enqueue of the same repository', async () => {
    await withWorkerPaused(async () => {
      const { auth, repo } = await setupUser('duplicate-task@example.test');
      const enqueue = () =>
        request('POST', '/api/v1/integrations/github/analysis', auth, {
          repoIds: [repo.githubRepoId.toString()],
        });
      const first = await enqueue();
      const firstId = (JSON.parse(first.body) as { tasks: Array<{ id: string }> }).tasks[0]!.id;
      const second = await enqueue();
      const secondId = (JSON.parse(second.body) as { tasks: Array<{ id: string }> }).tasks[0]!.id;
      expect(secondId).toBe(firstId);
      expect(
        await prisma.taskRun.count({
          where: { userId: (await prisma.user.findFirstOrThrow()).id },
        }),
      ).toBe(1);
    });
  });

  it('returns 422 at the active task cap', async () => {
    await withWorkerPaused(async () => {
      const { auth, user, connectionId, repo } = await setupUser('active-cap@example.test');
      const extra = [];
      for (let id = 9020; id < 9025; id += 1)
        extra.push(await addSelectedRepo(user.id, connectionId, id));
      const allowedIds = [
        repo.githubRepoId.toString(),
        ...extra.slice(0, 4).map((item) => item.githubRepoId.toString()),
      ];
      const accepted = await request('POST', '/api/v1/integrations/github/analysis', auth, {
        repoIds: allowedIds,
      });
      expect(accepted.statusCode).toBe(202);
      const limited = await request('POST', '/api/v1/integrations/github/analysis', auth, {
        repoIds: [extra[4]!.githubRepoId.toString()],
      });
      expect(limited.statusCode).toBe(422);
      expect((JSON.parse(limited.body) as { error: { code: string } }).error.code).toBe(
        'LIMIT_REACHED',
      );
      expect(await prisma.taskRun.count({ where: { userId: user.id, status: 'QUEUED' } })).toBe(5);
    });
  });

  it('limits the sixth per-user enqueue in a minute with 429', async () => {
    await withWorkerPaused(async () => {
      const { auth, repo } = await setupUser('request-limit@example.test');
      const enqueue = () =>
        request('POST', '/api/v1/integrations/github/analysis', auth, {
          repoIds: [repo.githubRepoId.toString()],
        });
      let firstId = '';
      for (let attempt = 0; attempt < 5; attempt += 1) {
        const response = await enqueue();
        expect(response.statusCode).toBe(202);
        const id = (JSON.parse(response.body) as { tasks: Array<{ id: string }> }).tasks[0]!.id;
        if (attempt === 0) firstId = id;
        else expect(id).toBe(firstId);
      }
      const limited = await enqueue();
      expect(limited.statusCode).toBe(429);
      expect((JSON.parse(limited.body) as { error: { code: string } }).error.code).toBe(
        'RATE_LIMITED',
      );
    });
  });

  it('marks an enqueue failure as 503 and leaves no queued task row', async () => {
    const { auth, user, repo } = await setupUser('queue-unavailable@example.test');
    const enqueue = jest
      .spyOn(queue, 'enqueue')
      .mockRejectedValue(new Error('redis unavailable marker'));
    try {
      const response = await request('POST', '/api/v1/integrations/github/analysis', auth, {
        repoIds: [repo.githubRepoId.toString()],
      });
      expect(response.statusCode).toBe(503);
      expect((JSON.parse(response.body) as { error: { code: string } }).error.code).toBe(
        'UPSTREAM_UNAVAILABLE',
      );
      expect(await prisma.taskRun.count({ where: { userId: user.id, status: 'QUEUED' } })).toBe(0);
      expect(await prisma.taskRun.count({ where: { userId: user.id, status: 'FAILED' } })).toBe(1);
    } finally {
      enqueue.mockRestore();
    }
  });

  it('cascades user deletion and documents repo deletion for tasks without a repo foreign key', async () => {
    const { auth, user, repo } = await setupUser('cascade-analysis@example.test');
    const response = await request('POST', '/api/v1/integrations/github/analysis', auth, {
      repoIds: [repo.githubRepoId.toString()],
    });
    const completedId = (JSON.parse(response.body) as { tasks: Array<{ id: string }> }).tasks[0]!
      .id;
    expect((await waitForTask(auth, completedId)).status).toBe('SUCCEEDED');
    await prisma.user.delete({ where: { id: user.id } });
    expect(await prisma.repoAnalysis.count({ where: { repoId: repo.id } })).toBe(0);
    expect(await prisma.taskRun.count({ where: { id: completedId } })).toBe(0);

    const nextUser = await setupUser('repo-delete-analysis@example.test');
    const completedResponse = await request(
      'POST',
      '/api/v1/integrations/github/analysis',
      nextUser.auth,
      { repoIds: [nextUser.repo.githubRepoId.toString()] },
    );
    const completedRepoTask = (
      JSON.parse(completedResponse.body) as {
        tasks: Array<{ id: string }>;
      }
    ).tasks[0]!.id;
    expect((await waitForTask(nextUser.auth, completedRepoTask)).status).toBe('SUCCEEDED');
    await prisma.githubRepo.delete({ where: { id: nextUser.repo.id } });
    expect(await prisma.repoAnalysis.count({ where: { repoId: nextUser.repo.id } })).toBe(0);
    expect(await prisma.taskRun.findUnique({ where: { id: completedRepoTask } })).toMatchObject({
      status: 'SUCCEEDED',
      refId: nextUser.repo.id,
    });

    const pendingRepo = await addSelectedRepo(nextUser.user.id, nextUser.connectionId, 9030);
    await withWorkerPaused(async () => {
      const pendingResponse = await request(
        'POST',
        '/api/v1/integrations/github/analysis',
        nextUser.auth,
        { repoIds: [pendingRepo.githubRepoId.toString()] },
      );
      const pendingId = (JSON.parse(pendingResponse.body) as { tasks: Array<{ id: string }> })
        .tasks[0]!.id;
      await prisma.githubRepo.delete({ where: { id: pendingRepo.id } });
      expect(await prisma.taskRun.findUnique({ where: { id: pendingId } })).not.toBeNull();
      await worker.start();
      expect(await waitForTask(nextUser.auth, pendingId)).toMatchObject({
        status: 'FAILED',
        errorCode: 'REPO_UNAVAILABLE',
      });
      await worker.stop();
      expect(await prisma.repoAnalysis.count({ where: { repoId: pendingRepo.id } })).toBe(0);
    });
  });

  it('enforces task progress and object-valued analysis CHECK constraints', async () => {
    const { user, repo } = await setupUser('database-checks@example.test', false);
    await expect(
      prisma.taskRun.create({
        data: { userId: user.id, type: 'REPO_ANALYSIS', progress: 101 },
      }),
    ).rejects.toThrow();
    await expect(
      prisma.repoAnalysis.create({
        data: {
          userId: user.id,
          repoId: repo.id,
          headSha: 'a'.repeat(40),
          result: 'not an object' as never,
          languages: [],
          providerKind: 'OPENAI',
          model: 'check-model',
          filesRead: 0,
          truncated: false,
          analyzedAt: new Date(),
        },
      }),
    ).rejects.toThrow();
  });
});
