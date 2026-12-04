import { Controller, Get, Res } from '@nestjs/common';
import { ApiExtraModels, ApiOkResponse, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { FastifyReply } from 'fastify';
import { ErrorResponseDto } from '../../common/dto/error-response.dto';
import { Public } from '../auth/decorators/public.decorator';
import { ReadinessReport, ReadinessService } from './checks/readiness.service';

export interface LiveHealthResponse {
  status: 'ok';
  uptimeSeconds: number;
}

export type ReadyHealthResponse = ReadinessReport;

const READINESS_SCHEMA = {
  type: 'object',
  required: ['status', 'checks'],
  properties: {
    status: { type: 'string', enum: ['ok', 'error'], example: 'ok' },
    checks: {
      type: 'object',
      required: ['database', 'redis'],
      properties: {
        database: { type: 'string', enum: ['up', 'down'], example: 'up' },
        redis: { type: 'string', enum: ['up', 'down'], example: 'up' },
      },
    },
  },
};

@ApiTags('health')
@ApiExtraModels(ErrorResponseDto)
@Controller('health')
@Public()
export class HealthController {
  constructor(private readonly readiness: ReadinessService) {}

  @Get('live')
  @ApiOperation({ summary: 'Liveness probe' })
  @ApiOkResponse({
    description: 'The process is running.',
    schema: {
      type: 'object',
      required: ['status', 'uptimeSeconds'],
      properties: {
        status: { type: 'string', example: 'ok' },
        uptimeSeconds: { type: 'number', example: 12.345 },
      },
    },
  })
  @ApiResponse({ status: 500, type: ErrorResponseDto })
  live(): LiveHealthResponse {
    return {
      status: 'ok',
      uptimeSeconds: Math.round(process.uptime() * 1000) / 1000,
    };
  }

  @Get('ready')
  @ApiOperation({ summary: 'Readiness probe' })
  @ApiOkResponse({
    description: 'All dependencies are available.',
    schema: READINESS_SCHEMA,
  })
  @ApiResponse({
    status: 503,
    description: 'One or more dependencies are unavailable.',
    schema: READINESS_SCHEMA,
  })
  async ready(@Res() reply: FastifyReply): Promise<void> {
    const report = await this.readiness.check();
    await reply.code(report.status === 'ok' ? 200 : 503).send(report);
  }
}
