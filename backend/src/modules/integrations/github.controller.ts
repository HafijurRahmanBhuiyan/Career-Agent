import {
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Logger,
  Post,
  Put,
  Res,
  Body,
  Req,
} from '@nestjs/common';
import {
  ApiBody,
  ApiCookieAuth,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthRequest, AuthUser, RequestMetadata } from '../auth/auth.types';
import { GithubSelectionDto } from './dto/github.dto';
import { parseGithubCallbackQuery } from './github.helpers';
import { GithubService } from './github.service';

@ApiTags('integrations')
@ApiCookieAuth('sessionCookie')
@Controller('integrations/github')
export class GithubController {
  private readonly logger = new Logger(GithubController.name);

  constructor(private readonly github: GithubService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Get GitHub connection status and consume its one-time flash' })
  @ApiOkResponse({ description: '{ configured, connected, status, account, flash }' })
  status(@CurrentUser() user: AuthUser) {
    return this.github.status(user.id);
  }

  @Post('connect')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Begin a read-only GitHub OAuth connection using PKCE' })
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOkResponse({ description: '{ authorizeUrl }' })
  @ApiResponse({ status: 422, description: 'GitHub OAuth is not configured' })
  connect(@CurrentUser() user: AuthUser) {
    return this.github.connect(user.id);
  }

  @Get('callback')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Complete the GitHub OAuth callback' })
  @ApiResponse({ status: 302, description: 'Redirects to the fixed application GitHub page' })
  async callback(
    @CurrentUser() user: AuthUser,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    let metadata: RequestMetadata = { requestId: 'unknown', userAgent: '' };
    let flashCode = 'exchange_failed';
    try {
      const userAgentHeader = (request.headers as Record<string, string | string[] | undefined>)[
        'user-agent'
      ];
      const requestId: unknown = request.id;
      const userAgent =
        typeof userAgentHeader === 'string' ? userAgentHeader : (userAgentHeader?.[0] ?? '');
      metadata = {
        requestId: typeof requestId === 'string' ? requestId.slice(0, 64) : 'unknown',
        userAgent: userAgent.slice(0, 255),
      };
      const queryStart = request.url.indexOf('?');
      const query = parseGithubCallbackQuery(queryStart < 0 ? '' : request.url.slice(queryStart));
      flashCode = query ? await this.github.callback(user.id, query, metadata) : 'invalid_state';
      if (!query) await this.github.callbackFailure(user.id, 'invalid_state');
    } catch {
      try {
        await this.github.callbackFailure(user.id, 'exchange_failed');
      } catch {
        // The browser still receives the fixed redirect if flash storage is unavailable.
      }
      flashCode = 'exchange_failed';
    }
    try {
      this.logger.log(JSON.stringify({ requestId: metadata.requestId, flashCode }));
    } catch {
      // Logging must not prevent the browser redirect.
    }
    reply.header('Cache-Control', 'no-store');
    reply.redirect(`${this.github.webOrigin}/#github`, 302);
  }

  @Delete()
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Disconnect GitHub and remove synchronized repository snapshots' })
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiResponse({ status: 204, description: 'Connection removed; token revocation is best-effort' })
  async disconnect(@CurrentUser() user: AuthUser, @Req() request: AuthRequest): Promise<void> {
    await this.github.disconnect(user.id, this.metadata(request));
  }

  @Post('repos/sync')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Synchronize up to three pages of the user’s public repositories' })
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOkResponse({ description: '{ count, syncedAt }' })
  @ApiResponse({ status: 409, description: 'GitHub is not connected or requires reconnection' })
  @ApiResponse({ status: 503, description: 'GitHub is unavailable or rate limited' })
  sync(@CurrentUser() user: AuthUser) {
    return this.github.sync(user.id);
  }

  @Get('repos')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'List the caller’s synchronized repositories' })
  @ApiOkResponse({ description: '{ items, selectedCount, maxSelected }' })
  repos(@CurrentUser() user: AuthUser) {
    return this.github.listRepos(user.id);
  }

  @Put('repos/selection')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Replace the selected repository set, up to ten repositories' })
  @ApiBody({ type: GithubSelectionDto })
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOkResponse({ description: '{ items, selectedCount, maxSelected }' })
  @ApiResponse({ status: 404, description: 'A repository id is not owned by the caller' })
  selection(@CurrentUser() user: AuthUser, @Body() body: GithubSelectionDto) {
    return this.github.saveSelection(user.id, body.repoIds);
  }

  private metadata(request: AuthRequest): RequestMetadata {
    const value = (request.headers as Record<string, string | string[] | undefined>)['user-agent'];
    const requestId: unknown = request.id;
    const userAgent = typeof value === 'string' ? value : (value?.[0] ?? '');
    return {
      requestId: typeof requestId === 'string' ? requestId.slice(0, 64) : 'unknown',
      userAgent: userAgent.slice(0, 255),
    };
  }
}
