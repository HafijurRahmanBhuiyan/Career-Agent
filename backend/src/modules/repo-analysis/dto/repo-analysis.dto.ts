import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsOptional,
  IsString,
  Matches,
  MaxLength,
} from 'class-validator';

export class StartRepoAnalysisDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(100)
  @ArrayUnique()
  @IsString({ each: true })
  @MaxLength(20, { each: true })
  @Matches(/^\d{1,20}$/, { each: true })
  repoIds?: string[];

  @IsOptional()
  @IsBoolean()
  force?: boolean;
}
