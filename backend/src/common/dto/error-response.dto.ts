import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { ApiErrorCode } from '../error-codes';

export class ErrorDetailDto {
  @ApiProperty({ example: 'name' })
  field!: string;

  @ApiProperty({ example: 'must not be empty' })
  message!: string;
}

export class ErrorBodyDto {
  @ApiProperty({ enum: ApiErrorCode, example: ApiErrorCode.VALIDATION_ERROR })
  code!: ApiErrorCode;

  @ApiProperty({ example: 'Request validation failed' })
  message!: string;

  @ApiPropertyOptional({
    type: [ErrorDetailDto],
    description: 'Present only for validation errors.',
  })
  details?: ErrorDetailDto[];

  @ApiProperty({ example: 'd5a0f0f6-7b8e-4a2f-9f1f-2c1f8a7b9c01' })
  requestId!: string;
}

export class ErrorResponseDto {
  @ApiProperty({ type: ErrorBodyDto })
  error!: ErrorBodyDto;
}
