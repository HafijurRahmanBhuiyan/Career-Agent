import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Options } from 'pino-http';
import { AppConfig } from '../config/config.schema';

export const REDACTED_LOG_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'res.headers["set-cookie"]',
] as const;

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
