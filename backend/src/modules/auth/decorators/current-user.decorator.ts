import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import { ApiErrorCode } from '../../../common/error-codes';
import { ApiErrorException } from '../../../common/api-error.exception';
import type { AuthContext, AuthUser } from '../auth.types';

export const CurrentUser = createParamDecorator(
  (_data: unknown, context: ExecutionContext): AuthUser => {
    const request = context.switchToHttp().getRequest<{ auth?: AuthContext }>();
    const auth = request.auth;

    if (auth === undefined) {
      throw new ApiErrorException(401, ApiErrorCode.UNAUTHORIZED, 'Unauthorized');
    }

    return auth.user;
  },
);
