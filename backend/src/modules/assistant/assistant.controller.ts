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
} from '@nestjs/common';
import { ApiCookieAuth, ApiHeader, ApiTags } from '@nestjs/swagger';
import { IsOptional, IsString, MaxLength, MinLength, Matches, ValidateBy } from 'class-validator';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { AssistantService } from './assistant.service';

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
  constructor(private readonly assistant: AssistantService) {}
  @Post('chat')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  chat(@CurrentUser() user: AuthUser, @Body() body: ChatBody) {
    return this.assistant.chat(user.id, body.conversationId, body.message.trim());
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
