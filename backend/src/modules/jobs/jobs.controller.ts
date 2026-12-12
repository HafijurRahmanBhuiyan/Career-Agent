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
  Post,
  Query,
  Res,
} from '@nestjs/common';
import {
  ApiBody,
  ApiCookieAuth,
  ApiHeader,
  ApiOkResponse,
  ApiOperation,
  ApiQuery,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { JobsService } from './jobs.service';
import { PatchSavedJobDto, SaveJobDto, SavedJobsQueryDto, SearchJobsDto } from './dto/jobs.dto';

@ApiTags('jobs')
@ApiCookieAuth('sessionCookie')
@Controller('jobs')
export class JobsController {
  constructor(private readonly jobs: JobsService) {}

  @Get('search')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Search external job boards and calculate profile matches' })
  @ApiQuery({
    name: 'q',
    required: false,
    description: 'Keyword; blank searches from the profile',
    maxLength: 100,
  })
  @ApiQuery({ name: 'location', required: false, maxLength: 100 })
  @ApiQuery({ name: 'remoteOnly', required: false, type: Boolean })
  @ApiQuery({
    name: 'sources',
    required: false,
    description: 'Comma-separated ADZUNA, ARBEITNOW, REMOTEOK',
  })
  @ApiQuery({ name: 'country', required: false, description: 'Adzuna country code; default gb' })
  @ApiQuery({ name: 'salaryMin', required: false, type: Number })
  @ApiQuery({ name: 'sort', required: false, enum: ['match', 'date'] })
  @ApiOkResponse({ description: '{ jobs, sources, queryFromProfile, total }' })
  @ApiResponse({ status: 429, description: 'Search rate limit reached' })
  search(@CurrentUser() user: AuthUser, @Query() query: SearchJobsDto) {
    return this.jobs.search(user.id, query);
  }

  @Post('saved')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Save a job returned by a recent search' })
  @ApiBody({ type: SaveJobDto })
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiResponse({ status: 201, description: 'Saved job created' })
  @ApiResponse({ status: 200, description: 'Existing saved job returned' })
  async save(
    @CurrentUser() user: AuthUser,
    @Body() body: SaveJobDto,
    @Res({ passthrough: true }) reply: FastifyReply,
  ) {
    const result = await this.jobs.save(user.id, body);
    reply.status(result.created ? 201 : 200);
    return result.item;
  }

  @Get('saved')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'List the caller’s saved and tracked jobs' })
  @ApiOkResponse({
    description: '{ items: [{ id, status, notes, snapshot, createdAt, updatedAt }] }',
  })
  list(@CurrentUser() user: AuthUser, @Query() query: SavedJobsQueryDto) {
    return this.jobs.listSaved(user.id, query.status);
  }

  @Patch('saved/:id')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  @ApiOperation({ summary: 'Update status or notes on an owned saved job' })
  @ApiBody({ type: PatchSavedJobDto })
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiOkResponse({ description: 'Updated saved job' })
  @ApiResponse({ status: 404, description: 'Saved job not found' })
  patch(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: PatchSavedJobDto,
  ) {
    return this.jobs.patchSaved(user.id, id, body);
  }

  @Delete('saved/:id')
  @HttpCode(204)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Delete an owned saved job' })
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiResponse({ status: 204, description: 'Deleted' })
  @ApiResponse({ status: 404, description: 'Saved job not found' })
  async remove(
    @CurrentUser() user: AuthUser,
    @Param('id', ParseUUIDPipe) id: string,
  ): Promise<void> {
    await this.jobs.deleteSaved(user.id, id);
  }
}
