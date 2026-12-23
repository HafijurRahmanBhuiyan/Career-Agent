import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Patch,
  Query,
  Post,
} from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { GmailHandledDto, GmailListQueryDto } from './dto/gmail.dto';
import { GmailInboxService } from './inbox.service';

@ApiTags('inbox')
@ApiCookieAuth('sessionCookie')
@Controller('inbox')
export class GmailInboxController {
  constructor(private readonly inbox: GmailInboxService) {}

  @Get('summary')
  @Header('Cache-Control', 'no-store')
  summary(@CurrentUser() user: AuthUser) {
    return this.inbox.summary(user.id);
  }

  @Post('cleanup-alerts')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  cleanupAlerts(@CurrentUser() user: AuthUser) {
    return this.inbox.cleanupAlerts(user.id);
  }

  @Get('emails')
  @Header('Cache-Control', 'no-store')
  list(@CurrentUser() user: AuthUser, @Query() query: GmailListQueryDto) {
    return this.inbox.list(user.id, query);
  }

  @Patch('emails/:id')
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: GmailHandledDto,
  ) {
    return this.inbox.updateHandled(user.id, id, body.handled);
  }

  @Delete('emails/:id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  async remove(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.inbox.remove(user.id, id);
  }
}
