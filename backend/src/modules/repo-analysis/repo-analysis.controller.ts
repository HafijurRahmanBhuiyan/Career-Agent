import { Body, Controller, Get, Header, HttpCode, Post } from '@nestjs/common';
import {
  ApiBody,
  ApiCookieAuth,
  ApiHeader,
  ApiOperation,
  ApiResponse,
  ApiTags,
} from '@nestjs/swagger';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { StartRepoAnalysisDto } from './dto/repo-analysis.dto';
import { RepoAnalysisService } from './repo-analysis.service';

@ApiTags('repository analysis')
@ApiCookieAuth('sessionCookie')
@Controller('integrations/github/analysis')
export class RepoAnalysisController {
  constructor(private readonly analysis: RepoAnalysisService) {}

  @Post()
  @HttpCode(202)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Queue AI analysis for selected public GitHub repositories' })
  @ApiHeader({ name: 'Origin', required: true })
  @ApiHeader({ name: 'X-CSRF-Token', required: true })
  @ApiBody({ type: StartRepoAnalysisDto })
  @ApiResponse({ status: 202, description: '{ tasks: [{ id, repoId, status }] }' })
  @ApiResponse({ status: 409, description: 'GitHub is not connected or requires reauthentication' })
  @ApiResponse({ status: 404, description: 'A requested repository is not selected by the caller' })
  @ApiResponse({ status: 422, description: 'AI is not configured or task capacity was reached' })
  @ApiResponse({ status: 503, description: 'Analysis queue is unavailable' })
  start(@CurrentUser() user: AuthUser, @Body() body: StartRepoAnalysisDto) {
    return this.analysis.start(user.id, body);
  }

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'List analyses and latest task for each selected repository' })
  list(@CurrentUser() user: AuthUser) {
    return this.analysis.list(user.id);
  }
}
