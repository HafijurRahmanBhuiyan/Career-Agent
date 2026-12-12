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
import {
  ApiBody,
  ApiCookieAuth,
  ApiExtraModels,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import type { FastifyRequest } from 'fastify';
import { PinoLogger } from 'nestjs-pino';
import { ErrorResponseDto } from '../../common/dto/error-response.dto';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { CreateCvDto, CvAiSuggestionsDto, CvReplaceDto, CvVersionDto } from './dto/cv.dto';
import { CvService } from './cv.service';
import { CvAiService } from './cv-ai.service';
import { safePdfFilename } from './pdf/filename';
import { createCvPdf } from './pdf/renderer';
import { RenderConcurrencyLimiter } from './pdf/render-concurrency-limiter';
import { handlePdfStreamError } from './pdf/stream-error';

@ApiTags('cvs')
@ApiCookieAuth('sessionCookie')
@Controller('cvs')
@ApiExtraModels(ErrorResponseDto)
export class CvController {
  constructor(
    private readonly cvs: CvService,
    private readonly cvAi: CvAiService,
    private readonly renders: RenderConcurrencyLimiter,
    private readonly logger: PinoLogger,
  ) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: "List the caller's CVs, newest first" })
  @ApiOkResponse({
    description: '{ items: [{ id, title, background, updatedAt, version }], limit: 20 }',
  })
  @ApiResponse({ status: 401, description: 'No valid session' })
  list(@CurrentUser() user: AuthUser) {
    return this.cvs.list(user.id);
  }

  @Post()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: "Create a CV from the caller's current profile" })
  @ApiHeader({ name: 'Origin', required: true, description: 'Must exactly equal WEB_ORIGIN.' })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiResponse({ status: 201, description: 'Created CV snapshot' })
  @ApiResponse({ status: 422, description: 'Profile required or CV limit reached' })
  create(@CurrentUser() user: AuthUser, @Body() body: CreateCvDto) {
    return this.cvs.create(user.id, body);
  }

  @Post(':id/duplicate')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Duplicate one of the caller’s CVs' })
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiResponse({ status: 201, description: 'Created duplicate' })
  @ApiResponse({ status: 404, description: 'CV not found' })
  @ApiResponse({ status: 422, description: 'CV limit reached' })
  duplicate(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.cvs.duplicate(user.id, id);
  }

  @Post(':id/refresh-from-profile')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: "Replace a CV's content with a fresh profile snapshot" })
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOkResponse({ description: 'Updated CV snapshot' })
  @ApiResponse({ status: 409, description: 'CV version conflict' })
  @ApiResponse({ status: 422, description: 'Profile required' })
  refresh(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CvVersionDto,
  ) {
    return this.cvs.refreshFromProfile(user.id, id, body);
  }

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Return a CV owned by the caller' })
  @ApiOkResponse({ description: 'CV record and version' })
  @ApiResponse({ status: 404, description: 'CV not found' })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.cvs.get(user.id, id);
  }

  @Post(':id/ai-suggestions')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Return AI rewrite suggestions for a CV; does not modify the CV' })
  @ApiBody({ type: CvAiSuggestionsDto })
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOkResponse({
    description: 'Suggestion list with server-sourced current values and CV version',
  })
  @ApiResponse({ status: 400, description: 'Invalid mode, target job or CV payload size' })
  @ApiResponse({ status: 404, description: 'CV not found' })
  @ApiResponse({
    status: 429,
    description: 'Suggestion request limit reached or request already running',
  })
  @ApiResponse({ status: 502, description: 'AI response could not be parsed' })
  @ApiResponse({ status: 422, description: 'AI provider is not configured' })
  suggest(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CvAiSuggestionsDto,
    @Req() request: FastifyRequest,
  ) {
    return this.cvAi.suggest(
      user.id,
      id,
      body.mode,
      typeof request.id === 'string' ? request.id : null,
    );
  }

  @Put(':id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Replace CV settings and content with optimistic concurrency' })
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOkResponse({ description: 'Updated CV record and version' })
  @ApiResponse({ status: 400, description: 'Validation failed' })
  @ApiResponse({ status: 404, description: 'CV not found' })
  @ApiResponse({ status: 409, description: 'CV version conflict' })
  replace(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: CvReplaceDto,
  ) {
    return this.cvs.replace(user.id, id, body);
  }

  @Delete(':id')
  @Header('Cache-Control', 'no-store')
  @HttpCode(204)
  @ApiOperation({ summary: 'Delete a CV owned by the caller' })
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiResponse({ status: 204, description: 'Deleted' })
  @ApiResponse({ status: 404, description: 'CV not found' })
  async remove(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.cvs.remove(user.id, id);
  }

  @Get(':id/pdf')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Download an ATS-friendly PDF of the CV' })
  @ApiResponse({
    status: 200,
    description: 'PDF document',
    content: { 'application/pdf': { schema: { type: 'string', format: 'binary' } } },
  })
  @ApiResponse({ status: 404, description: 'CV not found' })
  @ApiResponse({ status: 429, description: 'PDF request limit reached' })
  @ApiResponse({ status: 503, description: 'PDF renderer busy' })
  async pdf(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Res() reply: FastifyReply,
    @Req() request: FastifyRequest,
  ): Promise<FastifyReply> {
    const cv = await this.cvs.forPdf(user.id, id);
    const filename = safePdfFilename(cv.title);
    return this.renders.run(
      () =>
        new Promise<FastifyReply>((resolve, reject) => {
          const document = createCvPdf(cv);
          document.once('end', () => resolve(reply));
          document.once('error', (error: Error) => {
            const requestId = typeof request.id === 'string' ? request.id : 'unknown';
            if (handlePdfStreamError(error, reply.raw, requestId, this.logger)) {
              resolve(reply);
              return;
            }
            reject(error);
          });
          reply
            .status(200)
            .header('Content-Type', 'application/pdf')
            .header(
              'Content-Disposition',
              `attachment; filename="${filename.filename}"; filename*=UTF-8''${filename.filenameStar}`,
            )
            .header('Cache-Control', 'no-store')
            .header('X-Content-Type-Options', 'nosniff');
          reply.send(document);
        }),
    );
  }
}
