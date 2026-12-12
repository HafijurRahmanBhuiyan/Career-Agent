import { ArgumentsHost, Catch, ExceptionFilter, HttpException, Logger } from '@nestjs/common';
import { FastifyReply, FastifyRequest } from 'fastify';
import { ApiErrorException } from './api-error.exception';
import { ApiValidationException } from './validation';
import { publicMessageForStatus, statusToErrorCode } from './error-codes';
import { isValidRequestId, resolveRequestId } from './request-id';

function getStatusCode(exception: unknown): number {
  if (exception instanceof HttpException) {
    return exception.getStatus();
  }

  if (typeof exception === 'object' && exception !== null) {
    const candidate = exception as { statusCode?: unknown; status?: unknown };

    if (typeof candidate.statusCode === 'number') {
      return candidate.statusCode;
    }
    if (typeof candidate.status === 'number') {
      return candidate.status;
    }
  }

  return 500;
}

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const request = ctx.getRequest<FastifyRequest>();
    const reply = ctx.getResponse<FastifyReply>();

    if (reply.sent) {
      return;
    }

    const requestId =
      typeof request.id === 'string' && isValidRequestId(request.id)
        ? request.id
        : resolveRequestId(request.headers['x-request-id']);

    const status = getStatusCode(exception);
    const apiError = exception instanceof ApiErrorException ? exception : undefined;
    const details =
      exception instanceof ApiValidationException ? exception.details : apiError?.details;
    const code = apiError?.code ?? statusToErrorCode(status, details !== undefined);

    const logContext = {
      requestId,
      statusCode: status,
      method: request.method,
      path: request.url.split('?')[0],
    };

    if (status >= 500) {
      this.logger.error({ ...logContext, err: exception }, 'Unhandled exception');
    } else {
      this.logger.warn(logContext, 'Request failed');
    }

    reply.header('X-Request-Id', requestId);
    if (request.url.split('?')[0]?.startsWith('/api/v1/integrations/github')) {
      reply.header('Cache-Control', 'no-store');
    }
    reply.status(status).send({
      error: {
        code,
        message:
          apiError?.publicMessage ??
          (details !== undefined ? 'Request validation failed' : publicMessageForStatus(status)),
        ...(details !== undefined ? { details } : {}),
        requestId,
      },
    });
  }
}
