import { Controller, Delete, Get, Header, HttpCode, Logger, Post, Req, Res } from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthRequest, AuthUser, RequestMetadata } from '../auth/auth.types';
import { parseLinkedinCallbackQuery } from './linkedin.helpers';
import { LinkedInIntegrationService } from './linkedin-integration.service';

@ApiTags('integrations')
@ApiCookieAuth('sessionCookie')
@Controller('integrations/linkedin')
export class LinkedInIntegrationController {
  private readonly logger = new Logger(LinkedInIntegrationController.name);
  constructor(private readonly linkedin: LinkedInIntegrationService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Get LinkedIn status and consume a one-time flash' })
  status(@CurrentUser() user: AuthUser) {
    return this.linkedin.status(user.id);
  }

  @Post('connect')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  connect(@CurrentUser() user: AuthUser) {
    return this.linkedin.connect(user.id);
  }

  @Get('callback')
  @Header('Cache-Control', 'no-store')
  @ApiResponse({ status: 302, description: 'Fixed redirect to LinkedIn page' })
  async callback(
    @CurrentUser() user: AuthUser,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    const requestId = typeof request.id === 'string' ? request.id.slice(0, 64) : 'unknown';
    const ua = request.headers['user-agent'];
    const metadata: RequestMetadata = {
      requestId,
      userAgent: (typeof ua === 'string' ? ua : '').slice(0, 255),
    };
    const idx = request.url.indexOf('?');
    const query = parseLinkedinCallbackQuery(idx < 0 ? '' : request.url.slice(idx + 1));
    if (query)
      await this.linkedin
        .callback(user.id, query, metadata)
        .catch(() => this.linkedin.setFlash(user.id, 'error', 'exchange_failed'));
    else await this.linkedin.setFlash(user.id, 'error', 'invalid_state');
    try {
      this.logger.log(JSON.stringify({ requestId, callback: 'complete' }));
    } catch {
      /* redirect is authoritative */
    }
    reply.header('Cache-Control', 'no-store');
    reply.redirect(`${this.linkedin.webOrigin}/#linkedin`, 302);
  }

  @Delete()
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  async disconnect(@CurrentUser() user: AuthUser, @Req() request: AuthRequest): Promise<void> {
    const ua = request.headers['user-agent'];
    await this.linkedin.disconnect(user.id, {
      requestId: typeof request.id === 'string' ? request.id.slice(0, 64) : 'unknown',
      userAgent: (typeof ua === 'string' ? ua : '').slice(0, 255),
    });
  }
}
