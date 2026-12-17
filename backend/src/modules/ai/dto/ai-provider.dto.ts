import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  ArrayMaxSize,
  Allow,
  IsArray,
  IsBoolean,
  IsDefined,
  IsEnum,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';
import { AiProviderKind } from '../../../generated/prisma/client';
import { normalizeAiModel } from '../ai-model';

const trimName = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;
const normalizeModel = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? normalizeAiModel(value) : value;
const API_KEY_PATTERN = /^[^\s\p{Cc}]{8,500}$/u;

export class CreateAiProviderDto {
  @ApiProperty({ enum: AiProviderKind })
  @IsDefined()
  @IsEnum(AiProviderKind)
  kind!: AiProviderKind;

  @ApiPropertyOptional({ maxLength: 80 })
  @IsOptional()
  @Transform(trimName)
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  displayName?: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  baseUrl?: string;

  @ApiPropertyOptional({ maxLength: 120 })
  @IsOptional()
  @Transform(normalizeModel)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  model?: string;

  @ApiProperty({ writeOnly: true, minLength: 8, maxLength: 500 })
  @IsDefined()
  @IsString()
  @Matches(API_KEY_PATTERN)
  apiKey!: string;

  @ApiPropertyOptional({ default: true })
  @IsOptional()
  @IsBoolean()
  enabled?: boolean;
}

export class UpdateAiProviderDto {
  @ApiProperty({ minimum: 1 })
  @IsDefined()
  @IsInt()
  @Min(1)
  version!: number;

  @ApiProperty({ maxLength: 80 })
  @IsDefined()
  @Transform(trimName)
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  displayName!: string;

  @ApiPropertyOptional({ maxLength: 500 })
  @IsOptional()
  @IsString()
  @MinLength(1)
  @MaxLength(500)
  baseUrl?: string;

  @ApiProperty({ maxLength: 120 })
  @IsDefined()
  @Transform(normalizeModel)
  @IsString()
  @MinLength(1)
  @MaxLength(120)
  model!: string;

  @ApiProperty()
  @IsDefined()
  @IsBoolean()
  enabled!: boolean;

  @ApiPropertyOptional({ writeOnly: true, minLength: 8, maxLength: 500 })
  @IsOptional()
  @IsString()
  @Matches(API_KEY_PATTERN)
  apiKey?: string;
}

export class OrderAiProvidersDto {
  @ApiProperty({ type: [String], maxItems: 20 })
  @IsDefined()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID('all', { each: true })
  ids!: string[];
}

export class EmptyAiProviderTestDto {}

export class AiUserSettingsDto {
  @ApiProperty({ oneOf: [{ type: 'integer', minimum: 1000 }, { type: 'null' }] })
  @Allow()
  dailyTokenLimit?: unknown;
}

export class AiProviderIdParamDto {
  @ApiProperty()
  @IsUUID('all')
  id!: string;
}
