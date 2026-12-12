import { ApiProperty } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsDefined,
  IsEnum,
  IsIn,
  IsInt,
  IsObject,
  IsString,
  MaxLength,
  Min,
  MinLength,
  Validate,
  ValidateNested,
} from 'class-validator';
import { ProfileBackground } from '../../../generated/prisma/client';
import { HIDDEN_SECTIONS, PROFILE_ARRAY_LIMITS } from '../../profile/profile.constants';
import { ProfileContentDto } from '../../profile/dto/profile.dto';
import { IsText } from '../../profile/dto/validators';
import { CvContentSizeConstraint } from './cv.validators';

function trimTitle(value: unknown): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

export class CreateCvDto {
  @ApiProperty({ minLength: 1, maxLength: 120 })
  @Transform(({ value }) => trimTitle(value))
  @IsDefined()
  @IsString()
  @IsText()
  @MinLength(1)
  @MaxLength(120)
  title!: string;
}

export class CvContentDto extends ProfileContentDto {}

export class CvReplaceDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  version!: number;

  @ApiProperty({ minLength: 1, maxLength: 120 })
  @Transform(({ value }) => trimTitle(value))
  @IsDefined()
  @IsString()
  @IsText()
  @MinLength(1)
  @MaxLength(120)
  title!: string;

  @ApiProperty({ enum: ProfileBackground })
  @IsDefined()
  @IsEnum(ProfileBackground)
  background!: ProfileBackground;

  @ApiProperty({ type: [String], enum: HIDDEN_SECTIONS })
  @IsDefined()
  @IsArray()
  @ArrayMaxSize(PROFILE_ARRAY_LIMITS.hiddenSections)
  @IsIn(HIDDEN_SECTIONS, { each: true })
  hiddenSections!: string[];

  @ApiProperty({ maxLength: 10000 })
  @IsDefined()
  @IsString()
  @IsText()
  @MaxLength(10000)
  targetJob!: string;

  @ApiProperty({ type: CvContentDto })
  @IsDefined()
  @IsObject()
  @ValidateNested()
  @Validate(CvContentSizeConstraint)
  @Type(() => CvContentDto)
  content!: CvContentDto;
}

export class CvVersionDto {
  @ApiProperty({ minimum: 1 })
  @IsInt()
  @Min(1)
  version!: number;
}

export class CvAiSuggestionsDto {
  @ApiProperty({ enum: ['IMPROVE', 'TAILOR'] })
  @IsDefined()
  @IsIn(['IMPROVE', 'TAILOR'])
  mode!: 'IMPROVE' | 'TAILOR';
}
