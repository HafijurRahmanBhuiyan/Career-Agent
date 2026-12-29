import { createHash, randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { AiProviderKind, UserRole } from '../src/generated/prisma/client';
import type { AppConfig } from '../src/config/config.schema';
import { sessionCookieName } from '../src/modules/auth/cookies';
import { SessionService } from '../src/modules/auth/session.service';
import { PrismaService } from '../src/prisma/prisma.service';
import { RedisService } from '../src/redis/redis.service';
import { GmailWorker } from '../src/modules/gmail/gmail.worker';
import { EncryptionService } from '../src/modules/secrets/encryption.service';
import { captureStdout, createTestApp, resetAuthDatabase } from './test-utils';

export const GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
export const GOOGLE_ACCESS = 'marker-access-token-sensitive';
export const GOOGLE_REFRESH = 'marker-refresh-token-sensitive';
export const GOOGLE_CODE = 'marker-authorization-code-sensitive';
export const GOOGLE_SECRET = 'marker-client-secret-sensitive';

export interface MailFixture {
  id: string;
  threadId: string;
  subject: string;
  from: string;
  body: string;
  snippet?: string;
  date?: string;
  listId?: string;
  attachmentData?: string;
  unrelatedHeader?: string;
}

export function mailboxMessage(
  overrides: Partial<MailFixture> & Pick<MailFixture, 'id' | 'subject' | 'body'>,
): MailFixture {
  return {
    threadId: `thread-${overrides.id}`,
    from: 'Hiring <recruiter@acme.example>',
    date: 'Mon, 21 Dec 2026 10:00:00 +0000',
    snippet: overrides.subject,
    ...overrides,
  };
}

export interface TestSession {
  user: { id: string; email: string };
  cookie: string;
  csrfToken: string;
}

export interface FakeRequest {
  method: string;
  path: string;
  query?: string;
  authorization: string | null;
  body: string;
}

interface TokenMode {
  status: number;
  error?: string;
  accessToken: string;
  refreshToken: string | null;
  scope: string;
  expiresIn: number;
}

export class GmailFixtures {
  app!: NestFastifyApplication;
  config!: AppConfig;
  prisma!: PrismaService;
  sessions!: SessionService;
  redis!: RedisService;
  readonly capture = captureStdout();
  readonly logs: string[] = this.capture.logs;
  readonly googleRequests: FakeRequest[] = [];
  readonly gmailRequests: FakeRequest[] = [];
  readonly aiRequests: string[] = [];
  readonly aiFailures = new Map<string, Array<{ status: number; body?: unknown }>>();
  readonly aiReplies = new Map<string, unknown>();
  aiStreamChunkDelayMs = 0;
  readonly createdStates = new Set<string>();
  readonly userIds = new Set<string>();
  readonly prefix = `gmail-phase11-${process.pid}-${randomUUID()}`;
  readonly mailbox = new Map<string, MailFixture>();
  readonly historyIds: string[] = [];
  historyResponseId = 'history-next';
  readonly gmailFailures = new Map<string, Array<{ status: number; body?: unknown }>>();
  readonly tokenMode: TokenMode = {
    status: 200,
    accessToken: GOOGLE_ACCESS,
    refreshToken: GOOGLE_REFRESH,
    scope: `openid email ${GMAIL_SCOPE}`,
    expiresIn: 3600,
  };
  userinfo = { sub: 'gmail-user-sub', email: 'gmail.user@example.test' };
  private readonly servers: Server[] = [];
  private googleBase = '';
  private gmailBase = '';
  private aiBase = '';

  async start(cleanDatabase = true): Promise<void> {
    const google = createServer((req, res) => void this.handleGoogle(req, res));
    const gmail = createServer((req, res) => void this.handleGmail(req, res));
    const ai = createServer((req, res) => void this.handleAi(req, res));
    this.servers.push(google, gmail, ai);
    await Promise.all(this.servers.map(listen));
    this.googleBase = `http://127.0.0.1:${port(google)}`;
    this.gmailBase = `http://127.0.0.1:${port(gmail)}`;
    this.aiBase = `http://127.0.0.1:${port(ai)}/v1`;
    const created = await createTestApp({
      GMAIL_CLIENT_ID: 'gmail-client-fixture',
      GMAIL_CLIENT_SECRET: GOOGLE_SECRET,
      GOOGLE_TOKEN_BASE_URL: `${this.googleBase}/token`,
      GOOGLE_USERINFO_BASE_URL: this.googleBase,
      GOOGLE_OAUTH_BASE_URL: this.googleBase,
      GMAIL_API_BASE_URL: this.gmailBase,
      OPENAI_BASE_URL: this.aiBase,
      OPENAI_API_KEY: 'fixture-ai-key',
      AI_ALLOW_PRIVATE_BASE_URLS: 'true',
      RUN_WORKER_IN_API: 'true',
      TASK_QUEUE_PREFIX: this.prefix,
      WORKER_CONCURRENCY: '3',
      GMAIL_SYNCS_PER_MINUTE: '3',
      LOG_LEVEL: 'info',
      RATE_LIMIT_MAX: '1000',
    });
    this.app = created.app;
    this.config = created.config;
    this.prisma = this.app.get(PrismaService);
    this.sessions = this.app.get(SessionService);
    this.redis = this.app.get(RedisService);
    await this.app.get(GmailWorker).start();
    await this.reset(cleanDatabase);
  }

  async reset(cleanDatabase = true): Promise<void> {
    const ownedUserIds = [...this.userIds];
    const connections =
      this.userIds.size > 0
        ? await this.prisma.oAuthConnection.findMany({
            where: { userId: { in: [...this.userIds] } },
            select: { id: true },
          })
        : [];
    for (const connection of connections) {
      await this.redis.delete(`gmail:seen:${connection.id}`);
      await this.redis.delete(`gmail:sync:lock:${connection.id}`);
      await this.redis.delete(`gmail:refresh:lock:${connection.id}`);
    }
    for (const userId of this.userIds) {
      await this.redis.delete(`oauth:flash:${userId}:gmail`);
      await this.redis.delete(`assistant:rpm:${userId}`);
      await this.redis.delete(`assistant:lock:${userId}`);
    }
    this.userIds.clear();
    for (const state of this.createdStates) {
      await this.redis.delete(`oauth:state:${createHash('sha256').update(state).digest('hex')}`);
    }
    this.createdStates.clear();
    if (cleanDatabase) await resetAuthDatabase(this.prisma);
    else if (ownedUserIds.length > 0)
      await this.prisma.user.deleteMany({ where: { id: { in: ownedUserIds } } });
    this.mailbox.clear();
    this.historyIds.length = 0;
    this.historyResponseId = 'history-next';
    this.gmailFailures.clear();
    this.googleRequests.length = 0;
    this.gmailRequests.length = 0;
    this.aiRequests.length = 0;
    this.aiFailures.clear();
    this.aiReplies.clear();
    this.aiStreamChunkDelayMs = 0;
    this.logs.length = 0;
    this.tokenMode.status = 200;
    this.tokenMode.accessToken = GOOGLE_ACCESS;
    this.tokenMode.refreshToken = GOOGLE_REFRESH;
    this.tokenMode.scope = `openid email ${GMAIL_SCOPE}`;
    this.tokenMode.expiresIn = 3600;
    this.tokenMode.error = undefined;
    this.userinfo = { sub: 'gmail-user-sub', email: 'gmail.user@example.test' };
    await this.clearOwnedQueueKeys();
  }

  async close(): Promise<void> {
    try {
      await this.app.close();
      await Promise.all(this.servers.map(closeServer));
    } finally {
      this.capture.restore();
    }
  }

  async session(email = `gmail-${randomUUID()}@example.test`): Promise<TestSession> {
    const user = await this.prisma.user.create({
      data: {
        googleSub: `sub-${email}`,
        email,
        emailVerified: true,
        name: 'E2E User',
        role: UserRole.USER,
      },
      select: { id: true, email: true },
    });
    this.userIds.add(user.id);
    const session = await this.sessions.createForUser(user.id, {
      requestId: 'gmail-fixture',
      userAgent: 'jest',
    });
    return {
      user,
      cookie: `${sessionCookieName(this.config.cookieSecure)}=${session.token}`,
      csrfToken: session.csrfToken,
    };
  }

  request(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    session?: TestSession,
    payload?: unknown,
    includeCsrf = true,
    origin = this.config.webOrigin,
  ) {
    return this.app.inject({
      method,
      url,
      headers: {
        ...(session ? { cookie: session.cookie } : {}),
        ...(session && includeCsrf ? { 'x-csrf-token': session.csrfToken } : {}),
        ...(method !== 'GET' ? { origin } : {}),
      },
      ...(payload === undefined ? {} : { payload: payload as Record<string, unknown> }),
    });
  }

  async connect(session: TestSession, callbackParams = `code=${GOOGLE_CODE}`) {
    const response = await this.request('POST', '/api/v1/integrations/gmail/connect', session, {
      acknowledgeAiProcessing: true,
    });
    const authorize = new URL((JSON.parse(response.body) as { authorizeUrl: string }).authorizeUrl);
    const state = authorize.searchParams.get('state');
    if (!state) throw new Error('Gmail connect response omitted OAuth state');
    this.createdStates.add(state);
    const callback = await this.request(
      'GET',
      `/api/v1/integrations/gmail/callback?state=${encodeURIComponent(state)}&${callbackParams}`,
      session,
    );
    return { authorize, state, callback };
  }

  async createAiProvider(userId: string): Promise<void> {
    const encryption = this.app.get(EncryptionService);
    const id = randomUUID();
    const apiKey = 'fixture-ai-provider-secret';
    await this.prisma.aiProviderConfig.create({
      data: {
        id,
        userId,
        kind: AiProviderKind.CUSTOM_OPENAI_COMPATIBLE,
        displayName: 'Gmail e2e provider',
        baseUrl: this.aiBase,
        model: 'fixture-model',
        apiKeyEnc: encryption.encrypt(apiKey, `ai-provider-key:${userId}:${id}`),
        keyLast4: apiKey.slice(-4),
        enabled: true,
        priority: 0,
        status: 'OK',
      },
    });
  }

  failGmail(path: string, ...failures: Array<{ status: number; body?: unknown }>): void {
    this.gmailFailures.set(path, failures);
  }

  failAi(marker: string, ...failures: Array<{ status: number; body?: unknown }>): void {
    this.aiFailures.set(marker, failures);
  }

  private async handleGoogle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readBody(req);
    this.googleRequests.push({
      method: req.method ?? '',
      path: req.url ?? '',
      authorization: header(req, 'authorization'),
      body,
    });
    if (req.method === 'POST' && (req.url ?? '').startsWith('/revoke')) {
      res.writeHead(200).end();
      return;
    }
    if (req.method === 'POST' && req.url === '/token') {
      const params = new URLSearchParams(body);
      if (params.get('grant_type') === 'refresh_token' && this.tokenMode.error) {
        json(res, this.tokenMode.status, { error: this.tokenMode.error });
        return;
      }
      json(
        res,
        this.tokenMode.status,
        this.tokenMode.status === 200
          ? {
              access_token: this.tokenMode.accessToken,
              ...(this.tokenMode.refreshToken
                ? { refresh_token: this.tokenMode.refreshToken }
                : {}),
              expires_in: this.tokenMode.expiresIn,
              scope: this.tokenMode.scope,
            }
          : { error: this.tokenMode.error ?? 'token_exchange_failed' },
      );
      return;
    }
    if (req.method === 'GET' && req.url === '/v1/userinfo') {
      json(res, 200, this.userinfo);
      return;
    }
    json(res, 404, { error: 'not_found' });
  }

  private async handleGmail(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readBody(req);
    const path = new URL(req.url ?? '/', 'http://gmail.test').pathname;
    const query = new URL(req.url ?? '/', 'http://gmail.test').search;
    this.gmailRequests.push({
      method: req.method ?? '',
      path,
      query,
      authorization: header(req, 'authorization'),
      body,
    });
    const failure = this.gmailFailures.get(path)?.shift();
    if (failure) {
      json(res, failure.status, failure.body ?? { error: { message: 'upstream error' } });
      return;
    }
    if (path === '/gmail/v1/users/me/profile') {
      json(res, 200, { emailAddress: this.userinfo.email, historyId: 'history-current' });
      return;
    }
    if (path === '/gmail/v1/users/me/messages') {
      const messages = [...this.mailbox.values()].map(({ id, threadId }) => ({ id, threadId }));
      json(res, 200, { messages, resultSizeEstimate: messages.length });
      return;
    }
    if (path === '/gmail/v1/users/me/history') {
      json(res, 200, {
        history: this.historyIds.map((id) => ({ messagesAdded: [{ message: { id } }] })),
        historyId: this.historyResponseId,
      });
      return;
    }
    const messageMatch = path.match(/^\/gmail\/v1\/users\/me\/messages\/([^/]+)$/);
    if (messageMatch) {
      const message = this.mailbox.get(decodeURIComponent(messageMatch[1] ?? ''));
      if (!message) {
        json(res, 404, { error: { message: 'not found' } });
        return;
      }
      const headers = [
        { name: 'From', value: message.from },
        { name: 'Subject', value: message.subject },
        { name: 'Date', value: message.date ?? '' },
        ...(message.listId ? [{ name: 'List-Id', value: message.listId }] : []),
        ...(message.unrelatedHeader
          ? [{ name: 'X-Unrelated-Secret', value: message.unrelatedHeader }]
          : []),
      ];
      const full =
        new URL(req.url ?? '/', 'http://gmail.test').searchParams.get('format') === 'full';
      json(res, 200, {
        id: message.id,
        threadId: message.threadId,
        snippet: message.snippet ?? message.subject,
        internalDate: String(Date.parse(message.date ?? '') || Date.now()),
        payload: full
          ? {
              mimeType: 'multipart/mixed',
              headers,
              body: {},
              parts: [
                {
                  mimeType: 'text/plain',
                  body: { data: Buffer.from(message.body).toString('base64url') },
                },
                ...(message.attachmentData
                  ? [
                      {
                        mimeType: 'application/octet-stream',
                        filename: 'attachment.bin',
                        body: { data: message.attachmentData },
                      },
                    ]
                  : []),
              ],
            }
          : { headers },
      });
      return;
    }
    if (req.method !== 'GET') {
      json(res, 405, { error: 'read_only' });
      return;
    }
    json(res, 404, { error: 'not_found' });
  }

  private async handleAi(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readBody(req);
    this.aiRequests.push(body);
    const marker = body.match(/CASE:[A-Za-z0-9_-]+/)?.[0] ?? 'default';
    const failures = this.aiFailures.get(marker);
    const failure = failures?.shift();
    if (failure) {
      json(res, failure.status, failure.body ?? { error: { message: 'fixture upstream failure' } });
      return;
    }
    const replyQueue = this.aiReplies.get(marker);
    const configured = Array.isArray(replyQueue)
      ? (replyQueue as unknown[]).shift()
      : (replyQueue ?? {
          isCareerRelated: true,
          category: 'INTERVIEW',
          company: 'Acme',
          summary: 'Interview invitation received.',
          actionRequired: true,
          actionText: 'Prepare for the interview.',
          importantDates: [],
        });
    const content = typeof configured === 'string' ? configured : JSON.stringify(configured);
    let parsedBody: { stream?: boolean } = {};
    try {
      parsedBody = JSON.parse(body) as { stream?: boolean };
    } catch {
      parsedBody = {};
    }
    if (parsedBody.stream === true) {
      res.writeHead(200, {
        'content-type': 'text/event-stream',
        'cache-control': 'no-cache',
        connection: 'keep-alive',
      });
      for (let i = 0; i < content.length; i += 6) {
        res.write(
          `data: ${JSON.stringify({
            choices: [{ index: 0, delta: { content: content.slice(i, i + 6) } }],
          })}\n\n`,
        );
        if (this.aiStreamChunkDelayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, this.aiStreamChunkDelayMs));
        }
      }
      res.write(
        `data: ${JSON.stringify({
          choices: [],
          usage: { prompt_tokens: 12, completion_tokens: 7, total_tokens: 19 },
        })}\n\n`,
      );
      res.write('data: [DONE]\n\n');
      res.end();
      return;
    }
    json(res, 200, {
      id: 'fixture-completion',
      object: 'chat.completion',
      created: 1,
      model: 'fixture-model',
      choices: [
        {
          index: 0,
          message: {
            role: 'assistant',
            content,
          },
          finish_reason: 'stop',
        },
      ],
    });
  }

  private async clearOwnedQueueKeys(): Promise<void> {
    let cursor = '0';
    do {
      const [next, keys] = await this.redis.client.scan(
        cursor,
        'MATCH',
        `${this.prefix}:*`,
        'COUNT',
        '200',
      );
      cursor = next;
      if (keys.length > 0) await this.redis.client.del(...keys);
    } while (cursor !== '0');
  }
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Uint8Array[] = [];
  const stream = req as unknown as AsyncIterable<string | Uint8Array>;
  for await (const chunk of stream)
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  return Buffer.concat(chunks).toString('utf8');
}
function header(req: IncomingMessage, name: string): string | null {
  const value = req.headers[name];
  return Array.isArray(value) ? value.join(',') : (value ?? null);
}
function json(res: ServerResponse, status: number, value: unknown): void {
  res.writeHead(status, { 'content-type': 'application/json' });
  res.end(JSON.stringify(value));
}
async function listen(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
}
function port(server: Server): number {
  const address = server.address();
  if (!address || typeof address === 'string')
    throw new Error('Test server did not bind a TCP port');
  return address.port;
}
async function closeServer(server: Server): Promise<void> {
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
}
