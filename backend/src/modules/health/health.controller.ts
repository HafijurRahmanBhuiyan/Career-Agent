import { Controller, Get } from '@nestjs/common';
import { ApiExtraModels, ApiOkResponse, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { ErrorResponseDto } from '../../common/dto/error-response.dto';

export interface LiveHealthResponse {
  status: 'ok';
  uptimeSeconds: number;
}

export interface ReadyHealthResponse {
  status: 'ok';
  checks: Record<string, never>;
}

@ApiTags('health')
@ApiExtraModels(ErrorResponseDto)
@Controller('health')
export class HealthController {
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
    description: 'The application is ready to serve traffic.',
    schema: {
      type: 'object',
      required: ['status', 'checks'],
      properties: {
        status: { type: 'string', example: 'ok' },
        checks: { type: 'object', example: {} },
      },
    },
  })
  @ApiResponse({ status: 500, type: ErrorResponseDto })
  ready(): ReadyHealthResponse {
    return {
      status: 'ok',
      checks: {},
    };
  }
}
