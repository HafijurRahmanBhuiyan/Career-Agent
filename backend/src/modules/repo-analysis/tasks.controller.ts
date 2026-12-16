import { Controller, Get, Header, Param, ParseUUIDPipe } from '@nestjs/common';
import { ApiCookieAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { RepoAnalysisService } from './repo-analysis.service';

@ApiTags('tasks')
@ApiCookieAuth('sessionCookie')
@Controller('tasks')
export class TasksController {
  constructor(private readonly analysis: RepoAnalysisService) {}

  @Get(':id')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Get the caller’s task status without job data or content' })
  @ApiResponse({
    status: 200,
    description:
      'Task status, monotonic progress, attempts and queue availability. Failure codes include REPO_EMPTY and INSUFFICIENT_CONTENT.',
  })
  @ApiResponse({ status: 404, description: 'Task not found' })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.analysis.getTask(user.id, id);
  }
}
