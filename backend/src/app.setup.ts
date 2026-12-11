import { Type, ValidationPipe, VersioningType } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, NestFastifyApplication } from '@nestjs/platform-fastify';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';
import type { OpenAPIObject } from '@nestjs/swagger';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import cookie from '@fastify/cookie';
import type { RawRequestDefaultExpression } from 'fastify';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module';
import { AppConfig } from './config/config.schema';
import { AllExceptionsFilter } from './common/all-exceptions.filter';
import { ApiErrorCode } from './common/error-codes';
import { resolveRequestId } from './common/request-id';
import { validationExceptionFactory } from './common/validation';

const HEALTH_PATHS = new Set(['/api/v1/health/live', '/api/v1/health/ready']);
const AUTH_PATH_PREFIX = '/api/v1/auth/';
const AI_PATH_PREFIX = '/api/v1/ai/';

export function createFastifyAdapter(config: AppConfig): FastifyAdapter {
  return new FastifyAdapter({
    logger: false,
    trustProxy: config.trustProxy,
    bodyLimit: config.bodyLimitBytes,
    genReqId: (request: RawRequestDefaultExpression) =>
      resolveRequestId(request.headers['x-request-id']),
  });
}

function setupSwagger(app: NestFastifyApplication): void {
  const documentConfig = new DocumentBuilder()
    .setTitle('Career Agent API')
    .setDescription('REST API for the Career Agent platform.')
    .setVersion('1.0')
    .addTag('health', 'Liveness and readiness probes')
    .addCookieAuth(
      'ca_session',
      {
        type: 'apiKey',
        in: 'cookie',
        description:
          'Opaque session cookie (`__Host-ca_session` when COOKIE_SECURE is true, otherwise `ca_session`). HttpOnly and SameSite=Lax.',
      },
      'sessionCookie',
    )
    .addServer('/')
    .build();

  const documentFactory = (): OpenAPIObject => {
    const document = SwaggerModule.createDocument(app, documentConfig, { deepScanRoutes: true });
    const logoutPath = Object.keys(document.paths ?? {}).find((path) =>
      path.endsWith('/auth/logout'),
    );
    const logoutOperation =
      logoutPath === undefined ? undefined : document.paths?.[logoutPath]?.post;

    if (logoutOperation !== undefined) {
      logoutOperation.parameters = [
        ...(logoutOperation.parameters ?? []),
        {
          name: 'X-CSRF-Token',
          in: 'header',
          required: true,
          description: 'CSRF token returned by /auth/google or /auth/me.',
          schema: { type: 'string' },
        },
      ];
      logoutOperation.security = [...(logoutOperation.security ?? []), { sessionCookie: [] }];
    }

    return document;
  };

  SwaggerModule.setup('api/docs', app, documentFactory, {
    jsonDocumentUrl: 'api/docs-json',
    customSiteTitle: 'Career Agent API docs',
  });
}

export async function configureApp(app: NestFastifyApplication, config: AppConfig): Promise<void> {
  app.setGlobalPrefix('api');
  app.enableVersioning({
    type: VersioningType.URI,
    defaultVersion: '1',
  });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks(['SIGTERM', 'SIGINT']);

  const instance = app.getHttpAdapter().getInstance();

  instance.addHook('onRequest', (request, reply, done) => {
    reply.header('X-Request-Id', request.id);
    done();
  });

  instance.addHook('onSend', async (request, reply, payload) => {
    const [requestPath = ''] = request.url.split('?');
    if (requestPath.startsWith(AUTH_PATH_PREFIX) || requestPath.startsWith(AI_PATH_PREFIX)) {
      reply.header('cache-control', 'no-store');
    }

    if (reply.statusCode === 429) {
      reply.header('content-type', 'application/json; charset=utf-8');
      return JSON.stringify({
        error: {
          code: ApiErrorCode.RATE_LIMITED,
          message: 'Too many requests',
          requestId: request.id,
        },
      });
    }
    return payload;
  });

  app.enableCors({
    origin: (origin, callback) => {
      callback(null, origin === config.webOrigin ? config.webOrigin : false);
    },
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'X-CSRF-Token', 'X-Request-Id'],
    exposedHeaders: ['X-Request-Id'],
    maxAge: 86_400,
  });

  await app.register(helmet, {
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        baseUri: ["'self'"],
        fontSrc: ["'self'", 'data:'],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
        imgSrc: ["'self'", 'data:', 'validator.swagger.io'],
        objectSrc: ["'none'"],
        scriptSrc: ["'self'", "'unsafe-inline'", 'https:'],
        styleSrc: ["'self'", "'unsafe-inline'"],
        upgradeInsecureRequests: config.nodeEnv === 'production' ? [] : null,
      },
    },
  });

  await app.register(cookie);

  await app.register(rateLimit, {
    global: true,
    max: config.rateLimitMax,
    timeWindow: config.rateLimitWindowMs,
    keyGenerator: (request) => request.ip,
    allowList: (request) => {
      const [path = ''] = request.url.split('?');
      return HEALTH_PATHS.has(path);
    },
  });

  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
      exceptionFactory: validationExceptionFactory,
    }),
  );
  app.useGlobalFilters(new AllExceptionsFilter());

  if (config.enableDocs) {
    setupSwagger(app);
  }
}

export async function createApplication(
  config: AppConfig,
  module: Type<unknown> = AppModule,
): Promise<NestFastifyApplication> {
  const app = await NestFactory.create<NestFastifyApplication>(
    module,
    createFastifyAdapter(config),
    {
      bufferLogs: true,
    },
  );

  await configureApp(app, config);
  return app;
}
