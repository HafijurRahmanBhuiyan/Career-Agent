import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiErrorException } from '../../../common/api-error.exception';
import { ApiErrorCode } from '../../../common/error-codes';
import { AppConfigService } from '../../../config/app-config.service';
import { AuthContext, AuthRequest } from '../auth.types';
import { isOriginAllowed, requiresOriginCheck } from '../origin';
import { hashToken, safeEqualHashes } from '../tokens';
import { sessionCookieName } from '../cookies';
import { ROLES_KEY } from '../decorators/roles.decorator';
import { PUBLIC_KEY } from '../decorators/public.decorator';
import { SessionService } from '../session.service';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

@Injectable()
export class AuthGuard implements CanActivate {
  constructor(
    private readonly config: AppConfigService,
    private readonly reflector: Reflector,
    private readonly sessions: SessionService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const request = http.getRequest<AuthRequest>();
    const method = (request.method ?? 'GET').toUpperCase();

    if (requiresOriginCheck(method)) {
      const allowed =
        typeof request.headers.origin === 'string' &&
        isOriginAllowed(request.headers.origin, this.config.webOrigin);
      if (!allowed) {
        throw new ApiErrorException(403, ApiErrorCode.FORBIDDEN, 'Forbidden');
      }
    }

    const isPublicRoute = this.reflector.getAllAndOverride<boolean>(PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublicRoute) {
      return true;
    }

    const auth = await this.resolveSession(request);
    if (auth === null) {
      throw new ApiErrorException(401, ApiErrorCode.UNAUTHORIZED, 'Unauthorized');
    }

    request.auth = auth;

    if (!SAFE_METHODS.has(method)) {
      const headerValue = request.headers['x-csrf-token'];
      const provided = Array.isArray(headerValue) ? headerValue[0] : headerValue;
      const valid =
        typeof provided === 'string' && safeEqualHashes(hashToken(provided), auth.csrfTokenHash);
      if (!valid) {
        throw new ApiErrorException(403, ApiErrorCode.FORBIDDEN, 'Forbidden');
      }
    }

    const roles = this.reflector.getAllAndOverride<readonly string[] | undefined>(ROLES_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (roles !== undefined && roles.length > 0 && !roles.includes(auth.user.role)) {
      throw new ApiErrorException(403, ApiErrorCode.FORBIDDEN, 'Forbidden');
    }

    return true;
  }

  private async resolveSession(request: AuthRequest): Promise<AuthContext | null> {
    const token = request.cookies[sessionCookieName(this.config.cookieSecure)];

    if (typeof token !== 'string' || token.length === 0) {
      return null;
    }

    return this.sessions.getContext(token);
  }
}
