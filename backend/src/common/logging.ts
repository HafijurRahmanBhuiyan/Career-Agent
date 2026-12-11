import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Options } from 'pino-http';
import type { SerializedRequest, SerializedResponse } from 'pino-std-serializers';
import { AppConfig } from '../config/config.schema';

export const REDACTED_LOG_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-csrf-token"]',
  'req.body.apiKey',
  'body.apiKey',
  'res.headers["set-cookie"]',
  'res.headers["content-disposition"]',
] as const;

const REQUEST_LOG_HEADERS = [
  'x-request-id',
  'user-agent',
  'origin',
  'content-type',
  'content-length',
] as const;

const RESPONSE_LOG_HEADERS = [
  'x-request-id',
  'content-type',
  'content-length',
  'cache-control',
] as const;

function selectHeaders<T extends string>(
  headers: Record<string, T | undefined>,
  allowed: readonly string[],
): Record<string, T> {
  return Object.fromEntries(
    allowed.flatMap((name) => (headers[name] === undefined ? [] : [[name, headers[name]]])),
  );
}

export function serializeRequest(
  request: Pick<SerializedRequest, 'id' | 'method' | 'url' | 'remoteAddress' | 'headers'>,
) {
  return {
    id: request.id,
    method: request.method,
    url: request.url.split('?')[0],
    remoteAddress: request.remoteAddress,
    headers: selectHeaders(request.headers, REQUEST_LOG_HEADERS),
  };
}

export function serializeResponse(response: Pick<SerializedResponse, 'statusCode' | 'headers'>) {
  return {
    statusCode: response.statusCode,
    headers: selectHeaders(response.headers, RESPONSE_LOG_HEADERS),
  };
}

function isHealthCheck(request: IncomingMessage): boolean {
  return request.url?.includes('/health/') ?? false;
}

export function createPinoHttpOptions(config: AppConfig): Options {
  return {
    level: config.logLevel,
    ...(config.nodeEnv === 'development'
      ? {
          transport: {
            target: 'pino-pretty',
            options: {
              singleLine: true,
              colorize: true,
              translateTime: 'SYS:standard',
            },
          },
        }
      : {}),
    redact: {
      paths: [...REDACTED_LOG_PATHS],
      censor: '[Redacted]',
    },
    serializers: {
      req: serializeRequest,
      res: serializeResponse,
    },
    customLogLevel: (request: IncomingMessage, response: ServerResponse, error?: Error) => {
      if (error !== undefined || response.statusCode >= 500) {
        return 'error';
      }
      if (response.statusCode >= 400) {
        return 'warn';
      }
      if (isHealthCheck(request)) {
        return 'debug';
      }
      return 'info';
    },
  };
}
