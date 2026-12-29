import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  Req,
  Res,
} from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { IsOptional, IsString, MaxLength, MinLength, Matches, ValidateBy } from 'class-validator';
import { ApiErrorException } from '../../common/api-error.exception';
import { publicMessageForStatus, statusToErrorCode } from '../../common/error-codes';
import { AppConfigService } from '../../config/app-config.service';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { AssistantService } from './assistant.service';
import { AssistantSseWriter } from './assistant-sse';

class ChatBody {
  @IsOptional()
  @IsString()
  @Matches(/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i)
  conversationId?: string;
  @IsString()
  @MinLength(1)
  @MaxLength(2000)
  @ValidateBy({
    name: 'noControlCharacters',
    validator: {
      validate: (value: unknown) =>
        typeof value === 'string' &&
        value.trim().length > 0 &&
        [...value].every((character) => {
          const code = character.codePointAt(0) ?? 0;
          return code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 127);
        }),
    },
  })
  message!: string;
}
class SettingsBody {
  @IsOptional()
  @MaxLength(1000)
  @ValidateBy({
    name: 'careerGoalStringOrNull',
    validator: {
      validate: (value: unknown) =>
        value === null ||
        value === undefined ||
        (typeof value === 'string' &&
          [...value].every((character) => {
            const code = character.codePointAt(0) ?? 0;
            return code >= 32 && code !== 127;
          })),
    },
  })
  careerGoal?: string | null;
}

@ApiTags('assistant')
@ApiCookieAuth('sessionCookie')
@Controller('assistant')
export class AssistantController {
  constructor(
    private readonly assistant: AssistantService,
    private readonly config: AppConfigService,
  ) {}
  @Post('chat')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  chat(@CurrentUser() user: AuthUser, @Body() body: ChatBody) {
    return this.assistant.chat(user.id, body.conversationId, body.message.trim());
  }
  @Post('chat/stream')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  async chatStream(
    @CurrentUser() user: AuthUser,
    @Body() body: ChatBody,
    @Req() request: FastifyRequest,
    @Res() reply: FastifyReply,
  ): Promise<void> {
    // All validation, limits, lock, ownership and AI-config checks finish before hijack,
    // so failures stay ordinary JSON envelopes.
    const turn = await this.assistant.acquireChatTurn(
      user.id,
      body.conversationId,
      body.message.trim(),
    );
    reply.hijack();
    const requestId = request.id;
    const writer = new AssistantSseWriter(reply, this.config.assistantStreamHeartbeatMs);
    try {
      const saved = await this.assistant.chatStream(
        user.id,
        body.conversationId,
        turn.message,
        {
          onStatus: (status, tools) =>
            writer.write('status', { status, ...(tools ? { tools } : {}) }),
          onDelta: (text) => writer.write('delta', { text }),
          onReset: () => writer.write('reset', {}),
        },
        requestId,
        () => ({ deltas: writer.deltas, clientClosed: writer.clientClosed }),
      );
      writer.write('done', saved);
    } catch (error) {
      const status =
        error instanceof ApiErrorException
          ? error.getStatus()
          : typeof error === 'object' &&
              error !== null &&
              'statusCode' in error &&
              typeof (error as { statusCode?: unknown }).statusCode === 'number'
            ? (error as { statusCode: number }).statusCode
            : 500;
      writer.write('error', {
        status,
        code: error instanceof ApiErrorException ? error.code : statusToErrorCode(status),
        message:
          error instanceof ApiErrorException ? error.publicMessage : publicMessageForStatus(status),
        requestId,
      });
    } finally {
      writer.close();
      await turn.release();
    }
  }
  @Get('conversations') @Header('Cache-Control', 'no-store') conversations(
    @CurrentUser() user: AuthUser,
  ) {
    return this.assistant.conversations(user.id);
  }
  @Get('conversations/:id') @Header('Cache-Control', 'no-store') conversation(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.assistant.conversation(user.id, id);
  }
  @Delete('conversations/:id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  async remove(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.assistant.remove(user.id, id);
  }
  @Get('settings') @Header('Cache-Control', 'no-store') settings(@CurrentUser() user: AuthUser) {
    return this.assistant.settings(user.id);
  }
  @Put('settings')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  updateSettings(@CurrentUser() user: AuthUser, @Body() body: SettingsBody) {
    return this.assistant.updateSettings(user.id, body.careerGoal?.trim() || null);
  }
}
