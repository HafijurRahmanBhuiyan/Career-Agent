import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  MaxLength,
  Min,
} from 'class-validator';
import { ADZUNA_COUNTRIES } from '../../../config/config.schema';
import type { JobSource, JobTrackingStatus } from '../job.types';

const SOURCES: JobSource[] = ['ADZUNA', 'ARBEITNOW', 'REMOTEOK'];
const STATUSES: JobTrackingStatus[] = ['SAVED', 'APPLIED', 'INTERVIEW', 'OFFER', 'REJECTED'];
export class SearchJobsDto {
  @IsOptional() @IsString() @MaxLength(100) q = '';
  @IsOptional() @IsString() @MaxLength(100) location = '';
  @IsOptional()
  @Transform((params: { value: unknown }) => {
    const value: unknown = params.value;
    return value === 'true' ? true : value === 'false' ? false : value;
  })
  @IsBoolean()
  remoteOnly = false;
  @IsOptional()
  @Transform((params: { value: unknown }) => {
    const value: unknown = params.value;
    return typeof value === 'string' ? [...new Set(value.split(',').filter(Boolean))] : value;
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(3)
  @IsEnum(SOURCES, { each: true })
  sources: JobSource[] = SOURCES;
  @IsOptional() @IsEnum(ADZUNA_COUNTRIES) country = 'gb';
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) salaryMin?: number;
  @IsOptional() @IsEnum(['match', 'date']) sort: 'match' | 'date' = 'match';
}
export class SaveJobDto {
  @IsEnum(SOURCES) source!: JobSource;
  @IsString() @IsNotEmpty() @MaxLength(200) externalId!: string;
}
export class PatchSavedJobDto {
  @IsOptional() @IsEnum(STATUSES) status?: JobTrackingStatus;
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  @Transform((params: { value: unknown }) => {
    const value: unknown = params.value;
    return typeof value === 'string' ? value.replace(/\r\n?/g, '\n') : value;
  })
  notes?: string;
}
export class SavedJobsQueryDto {
  @IsOptional() @IsEnum(STATUSES) status?: JobTrackingStatus;
}
