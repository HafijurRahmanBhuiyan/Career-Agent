import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { ApiExtraModels, ApiOkResponse, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ApiErrorCode } from '../../common/error-codes';
import { ApiErrorException } from '../../common/api-error.exception';
import { ErrorResponseDto } from '../../common/dto/error-response.dto';
import { AppConfigService } from '../../config/app-config.service';
import { AuthService } from './auth.service';
import { AuthRateLimiter } from './auth-rate-limiter';
import {
  buildClearSessionCookieOptions,
  buildSessionCookieOptions,
  sessionCookieName,
} from './cookies';
import type {
  AuthRequest,
  AuthSessionResponse,
  NonceResponse,
  RequestMetadata,
} from './auth.types';
import { NonceService } from './nonce.service';
import { GoogleSignInDto } from './dto/auth.dto';
import { Public } from './decorators/public.decorator';

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly nonceService: NonceService,
    private readonly authService: AuthService,
    private readonly rateLimiter: AuthRateLimiter,
    private readonly config: AppConfigService,
  ) {}

  @Get('nonce')
  @Public()
  @ApiOperation({ summary: 'Issue a single-use Google sign-in nonce' })
  @ApiOkResponse({ description: 'The nonce to bind to the upcoming Google ID token.' })
  @ApiExtraModels(ErrorResponseDto)
  @ApiResponse({ status: 503, description: 'Nonce store unavailable' })
  async getNonce(@Res() reply: FastifyReply, @Req() request: AuthRequest): Promise<NonceResponse> {
    reply.header('cache-control', 'no-store');
    this.rateLimiter.consume(`${request.ip ?? 'unknown'}:auth:openid`);

    const nonce = await this.nonceService.issue(
      typeof request.id === 'string' ? request.id : undefined,
    );
    await reply.send({ nonce });

    return { nonce };
  }

  @Post('google')
  @Public()
  @HttpCode(200)
  @ApiOperation({ summary: 'Verify a Google ID token and create a session' })
  @ApiOkResponse({ description: 'Session created; the session cookie is set on the reply.' })
  @ApiExtraModels(ErrorResponseDto)
  @ApiResponse({ status: 401, description: 'Sign-in failed' })
  @ApiResponse({ status: 403, description: 'Origin or request rejected' })
  @ApiResponse({ status: 429, description: 'Too many auth requests' })
  @ApiResponse({ status: 503, description: 'Nonce store unavailable' })
  async google(
    @Body() body: GoogleSignInDto,
    @Res() reply: FastifyReply,
    @Req() request: AuthRequest,
  ): Promise<AuthSessionResponse> {
    this.rateLimiter.consume(`${request.ip ?? 'unknown'}:auth:google`);

    const result = await this.authService.signIn(body.credential, this.toMetadata(request));

    reply.setCookie(
      sessionCookieName(this.config.cookieSecure),
      result.sessionToken,
      buildSessionCookieOptions(this.config),
    );

    const response: AuthSessionResponse = { user: result.user, csrfToken: result.csrfToken };
    await reply.send(response);

    return response;
  }

  @Get('me')
  @ApiOperation({ summary: 'Return the current session user' })
  @ApiOkResponse({ description: 'The current session user and its CSRF token.' })
  @ApiExtraModels(ErrorResponseDto)
  @ApiResponse({ status: 401, description: 'No valid session' })
  me(@Req() request: AuthRequest): AuthSessionResponse {
    const auth = request.auth;

    if (auth === undefined) {
      throw new ApiErrorException(401, ApiErrorCode.UNAUTHORIZED, 'Unauthorized');
    }

    const response: AuthSessionResponse = { user: auth.user, csrfToken: auth.csrfToken };
    return response;
  }

  @Post('logout')
  @HttpCode(204)
  @ApiOperation({ summary: 'Revoke the current session' })
  @ApiResponse({ status: 204, description: 'Session revoked and cookie cleared' })
  @ApiExtraModels(ErrorResponseDto)
  @ApiResponse({ status: 401, description: 'No valid session' })
  @ApiResponse({ status: 403, description: 'Origin or CSRF check failed' })
  async logout(@Req() request: AuthRequest, @Res() reply: FastifyReply): Promise<void> {
    const auth = request.auth;

    if (auth === undefined) {
      throw new ApiErrorException(401, ApiErrorCode.UNAUTHORIZED, 'Unauthorized');
    }

    await this.authService.logout(auth, this.toMetadata(request));

    reply.clearCookie(
      sessionCookieName(this.config.cookieSecure),
      buildClearSessionCookieOptions(this.config),
    );
    await reply.status(204).send();
  }

  private toMetadata(request: AuthRequest): RequestMetadata {
    const userAgentHeader = request.headers['user-agent'] as string | string[] | undefined;
    const userAgent = Array.isArray(userAgentHeader)
      ? (userAgentHeader[0] ?? '')
      : (userAgentHeader ?? '');
    const requestId = typeof request.id === 'string' ? request.id : 'unknown';

    return {
      requestId,
      userAgent: userAgent.slice(0, 255),
    };
  }
}
