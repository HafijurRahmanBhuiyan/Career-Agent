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
} from '@nestjs/common';
import {
  ApiBody,
  ApiCookieAuth,
  ApiExtraModels,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { FastifyRequest } from 'fastify';
import { ErrorResponseDto } from '../../common/dto/error-response.dto';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { AiProviderConfigService } from './ai-provider-config.service';
import { AiService } from './ai.service';
import {
  CreateAiProviderDto,
  EmptyAiProviderTestDto,
  AiUserSettingsDto,
  OrderAiProvidersDto,
  UpdateAiProviderDto,
} from './dto/ai-provider.dto';

@ApiTags('ai providers')
@ApiCookieAuth('sessionCookie')
@ApiExtraModels(ErrorResponseDto)
@Controller('ai')
export class AiController {
  constructor(
    private readonly providers: AiProviderConfigService,
    private readonly ai: AiService,
  ) {}

  @Get('providers')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'List the caller’s AI provider configurations; API keys are write-only',
  })
  @ApiResponse({
    status: 200,
    description: 'Provider list and built-in catalog; never includes keys or ciphertext',
  })
  @ApiResponse({ status: 401, description: 'No valid session' })
  list(@CurrentUser() user: AuthUser) {
    return this.providers.list(user.id);
  }

  @Post('providers')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Create a provider configuration with a write-only API key' })
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiResponse({ status: 201, description: 'Created provider; API key is never returned' })
  @ApiResponse({ status: 409, description: 'Duplicate provider kind or display name' })
  @ApiResponse({ status: 422, description: 'Provider limit reached' })
  create(@CurrentUser() user: AuthUser, @Body() body: CreateAiProviderDto) {
    return this.providers.create(user.id, body);
  }

  @Put('providers/order')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  @ApiOperation({ summary: 'Atomically set fallback priority order' })
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiResponse({ status: 200, description: 'Priorities updated' })
  reorder(@CurrentUser() user: AuthUser, @Body() body: OrderAiProvidersDto): Promise<void> {
    return this.providers.reorder(user.id, body);
  }

  @Put('providers/:id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Update provider settings; API key is optional and write-only' })
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiResponse({ status: 200, description: 'Updated provider without key material' })
  @ApiResponse({ status: 404, description: 'Provider not found' })
  @ApiResponse({ status: 409, description: 'Version conflict' })
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: UpdateAiProviderDto,
  ) {
    return this.providers.update(user.id, id, body);
  }

  @Delete('providers/:id')
  @Header('Cache-Control', 'no-store')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a provider and its encrypted key' })
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiResponse({ status: 204, description: 'Deleted' })
  @ApiResponse({ status: 404, description: 'Provider not found' })
  async remove(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.providers.remove(user.id, id);
  }

  @Post('providers/:id/test')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  @ApiOperation({ summary: 'Test one provider with a fixed, non-user-supplied request' })
  @ApiBody({
    type: EmptyAiProviderTestDto,
    description: 'No prompt is accepted; the server sends a fixed test request.',
  })
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiResponse({ status: 200, description: 'Connection result; provider failures use ok: false' })
  @ApiResponse({ status: 429, description: 'Provider test rate limit reached' })
  test(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Req() request: FastifyRequest,
    @Body() _body: EmptyAiProviderTestDto = new EmptyAiProviderTestDto(),
  ) {
    return this.ai.testProvider(user.id, id, typeof request.id === 'string' ? request.id : null);
  }

  @Get('usage')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Return usage aggregates without prompts or responses' })
  @ApiResponse({ status: 200, description: 'Usage totals and daily summaries' })
  usage(@CurrentUser() user: AuthUser) {
    return this.providers.usage(user.id);
  }

  @Get('limits')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({
    summary: 'Return the account budget, request counter, provider usage, and reported limits',
  })
  limits(@CurrentUser() user: AuthUser) {
    return this.providers.limits(user.id);
  }

  @Put('settings')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  @ApiOperation({ summary: 'Set or reset the account rolling daily token budget' })
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  updateSettings(@CurrentUser() user: AuthUser, @Body() body: AiUserSettingsDto) {
    return this.providers.updateDailyLimit(user.id, body.dailyTokenLimit);
  }

  @Post('providers/:id/limits/refresh')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  @ApiOperation({ summary: 'Refresh provider-reported limits where supported' })
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  refreshLimits(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.providers.refreshProviderLimits(user.id, id);
  }
}
