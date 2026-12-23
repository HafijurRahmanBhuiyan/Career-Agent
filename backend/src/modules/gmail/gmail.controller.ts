import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Logger,
  Post,
  Req,
  Res,
} from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthRequest, AuthUser, RequestMetadata } from '../auth/auth.types';
import { GmailConnectDto, GmailDisconnectDto } from './dto/gmail.dto';
import { parseGmailCallbackQuery } from './gmail.helpers';
import { GmailService } from './gmail.service';

@ApiTags('integrations')
@ApiCookieAuth('sessionCookie')
@Controller('integrations/gmail')
export class GmailIntegrationController {
  private readonly logger = new Logger(GmailIntegrationController.name);
  constructor(private readonly gmail: GmailService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  status(@CurrentUser() user: AuthUser) {
    return this.gmail.status(user.id);
  }

  @Post('connect')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  connect(@CurrentUser() user: AuthUser, @Body() body: GmailConnectDto) {
    return this.gmail.connect(user.id, body.acknowledgeAiProcessing === true);
  }

  @Get('callback')
  @Header('Cache-Control', 'no-store')
  @ApiResponse({ status: 302, description: 'Fixed redirect to Inbox page' })
  async callback(
    @CurrentUser() user: AuthUser,
    @Req() request: AuthRequest,
    @Res({ passthrough: true }) reply: FastifyReply,
  ): Promise<void> {
    const metadata: RequestMetadata = {
      requestId: typeof request.id === 'string' ? request.id.slice(0, 64) : 'unknown',
      userAgent:
        typeof request.headers['user-agent'] === 'string'
          ? request.headers['user-agent'].slice(0, 255)
          : '',
    };
    const idx = request.url.indexOf('?');
    const query = parseGmailCallbackQuery(idx < 0 ? '' : request.url.slice(idx + 1));
    if (query) {
      await this.gmail.callback(user.id, query, metadata).catch(async () => {
        await this.gmail.setFlash(user.id, 'error', 'exchange_failed');
      });
    } else {
      await this.gmail.setFlash(user.id, 'error', 'invalid_state');
    }
    this.logger.log(JSON.stringify({ requestId: metadata.requestId, callback: 'complete' }));
    reply.header('Cache-Control', 'no-store');
    reply.redirect(`${this.gmail.webOrigin}/#inbox`, 302);
  }

  @Delete()
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  async disconnect(
    @CurrentUser() user: AuthUser,
    @Req() request: AuthRequest,
    @Body() body: GmailDisconnectDto,
  ): Promise<void> {
    const metadata: RequestMetadata = {
      requestId: typeof request.id === 'string' ? request.id.slice(0, 64) : 'unknown',
      userAgent:
        typeof request.headers['user-agent'] === 'string'
          ? request.headers['user-agent'].slice(0, 255)
          : '',
    };
    await this.gmail.disconnect(user.id, body.deleteImportedEmails !== false, metadata);
  }

  @Post('sync')
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  sync(@CurrentUser() user: AuthUser) {
    return this.gmail.startSync(user.id);
  }
}
