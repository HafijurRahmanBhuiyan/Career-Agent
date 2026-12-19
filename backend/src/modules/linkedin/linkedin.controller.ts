import {
  Body,
  Controller,
  Delete,
  Get,
  Header,
  HttpCode,
  Param,
  Post,
  Put,
  Req,
} from '@nestjs/common';
import {
  ApiBody,
  ApiCookieAuth,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthRequest, AuthUser, RequestMetadata } from '../auth/auth.types';
import {
  LinkedInContentDto,
  LinkedInGenerateDto,
  LinkedInUpdateDto,
  LinkedInVersionDto,
} from './dto/linkedin.dto';
import { LinkedInService } from './linkedin.service';

@ApiTags('linkedin')
@ApiCookieAuth('sessionCookie')
@Controller('linkedin/posts')
export class LinkedInController {
  constructor(private readonly linkedin: LinkedInService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'List this user’s LinkedIn post drafts and history' })
  list(@CurrentUser() user: AuthUser) {
    return this.linkedin.list(user.id);
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  @ApiBody({ type: LinkedInContentDto })
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiResponse({ status: 201, description: 'Draft created' })
  create(@CurrentUser() user: AuthUser, @Body() body: LinkedInContentDto) {
    return this.linkedin.create(user.id, body.content);
  }

  @Put(':id')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiBody({ type: LinkedInUpdateDto })
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  update(@CurrentUser() user: AuthUser, @Param('id') id: string, @Body() body: LinkedInUpdateDto) {
    return this.linkedin.update(user.id, id, body.version, body.content, body.aiAssisted === true);
  }

  @Delete(':id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  async delete(@CurrentUser() user: AuthUser, @Param('id') id: string): Promise<void> {
    await this.linkedin.delete(user.id, id);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiBody({ type: LinkedInVersionDto })
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  approve(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: LinkedInVersionDto,
    @Req() request: AuthRequest,
  ) {
    return this.linkedin.approve(user.id, id, body.version, this.metadata(request));
  }

  @Post(':id/publish')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiBody({ type: LinkedInVersionDto })
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  publish(
    @CurrentUser() user: AuthUser,
    @Param('id') id: string,
    @Body() body: LinkedInVersionDto,
    @Req() request: AuthRequest,
  ) {
    return this.linkedin.publish(user.id, id, body.version, this.metadata(request));
  }

  private metadata(request: AuthRequest): RequestMetadata {
    const ua = request.headers['user-agent'];
    return {
      requestId: typeof request.id === 'string' ? request.id.slice(0, 64) : 'unknown',
      userAgent: (typeof ua === 'string' ? ua : '').slice(0, 255),
    };
  }
}

@ApiTags('linkedin')
@ApiCookieAuth('sessionCookie')
@Controller('linkedin')
export class LinkedInSourcesController {
  constructor(private readonly linkedin: LinkedInService) {}

  @Get('sources')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'List this user’s synced GitHub repositories for post writing' })
  sources(@CurrentUser() user: AuthUser) {
    return this.linkedin.sources(user.id);
  }

  @Post('posts/generate')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Generate or polish an unapproved LinkedIn post draft' })
  @ApiBody({ type: LinkedInGenerateDto })
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiResponse({ status: 200, description: 'Polished text or newly created draft' })
  @ApiResponse({ status: 409, description: 'Repository analysis is required' })
  @ApiResponse({ status: 422, description: 'AI provider is not configured or draft limit reached' })
  generate(
    @CurrentUser() user: AuthUser,
    @Body() body: LinkedInGenerateDto,
    @Req() request: AuthRequest,
  ) {
    return this.linkedin.generatePost(
      user.id,
      body,
      typeof request.id === 'string' ? request.id.slice(0, 64) : null,
    );
  }
}
