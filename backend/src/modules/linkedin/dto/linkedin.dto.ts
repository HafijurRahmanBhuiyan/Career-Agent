import {
  IsBoolean,
  IsEnum,
  IsInt,
  IsIn,
  IsOptional,
  IsString,
  MaxLength,
  Min,
  MinLength,
  Validate,
  ValidateIf,
  ValidatorConstraint,
  type ValidationArguments,
  type ValidatorConstraintInterface,
} from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import type {
  LinkedInPostLanguage,
  LinkedInPostMode,
  LinkedInPostTone,
  LinkedInPostType,
} from '../linkedin-ai.helpers';

export class LinkedInContentDto {
  @ApiProperty({ type: String, maxLength: 3000 })
  @IsString()
  content!: string;
}
export class LinkedInVersionDto {
  @ApiProperty({ type: Number, minimum: 1 })
  @IsInt()
  @Min(1)
  version!: number;
}
export class LinkedInUpdateDto extends LinkedInVersionDto {
  @ApiProperty({ type: String, maxLength: 3000 })
  @IsString()
  content!: string;

  @ApiProperty({ required: false, enum: [true] })
  @IsOptional()
  @IsIn([true])
  aiAssisted?: true;
}

@ValidatorConstraint({ name: 'linkedinModeFields', async: false })
class LinkedInModeFieldsConstraint implements ValidatorConstraintInterface {
  validate(_value: unknown, args: ValidationArguments): boolean {
    const input = args.object as Record<string, unknown>;
    const fields: Record<LinkedInPostMode, string[]> = {
      REPO: ['repoId', 'angle', 'includeRepoLink'],
      NOTES: ['notes', 'postType'],
      POLISH: ['content'],
    };
    const mode = input.mode as LinkedInPostMode;
    const common = new Set(['mode', 'tone', 'language']);
    const allowed = new Set([...(fields[mode] ?? []), ...common]);
    return Object.keys(input)
      .filter((key) => input[key] !== undefined)
      .every((key) => allowed.has(key));
  }

  defaultMessage(): string {
    return 'Fields must match the selected generation mode';
  }
}

export class LinkedInGenerateDto {
  @ApiProperty({ enum: ['REPO', 'NOTES', 'POLISH'] })
  @IsEnum(['REPO', 'NOTES', 'POLISH'])
  @Validate(LinkedInModeFieldsConstraint)
  mode!: LinkedInPostMode;

  @ApiProperty({ enum: ['PROFESSIONAL', 'CONVERSATIONAL', 'TECHNICAL'], required: false })
  @IsOptional()
  @IsEnum(['PROFESSIONAL', 'CONVERSATIONAL', 'TECHNICAL'])
  tone: LinkedInPostTone = 'PROFESSIONAL';

  @ApiProperty({ enum: ['AUTO', 'EN', 'BN'], required: false })
  @IsOptional()
  @IsEnum(['AUTO', 'EN', 'BN'])
  language: LinkedInPostLanguage = 'AUTO';

  @ApiProperty({ required: false, description: 'Synced GitHub repository id as a decimal string' })
  @ValidateIf((input: LinkedInGenerateDto) => input.mode === 'REPO')
  @IsString()
  @MaxLength(20)
  repoId?: string;

  @ApiProperty({ required: false, maxLength: 300 })
  @IsOptional()
  @ValidateIf((input: LinkedInGenerateDto) => input.mode === 'REPO')
  @IsString()
  @MaxLength(300)
  angle?: string;

  @ApiProperty({ required: false, default: true })
  @IsOptional()
  @ValidateIf((input: LinkedInGenerateDto) => input.mode === 'REPO')
  @IsBoolean()
  includeRepoLink?: boolean;

  @ApiProperty({ required: false, minLength: 20, maxLength: 2000 })
  @ValidateIf((input: LinkedInGenerateDto) => input.mode === 'NOTES')
  @IsString()
  @MinLength(20)
  @MaxLength(2000)
  notes?: string;

  @ApiProperty({
    enum: ['GENERAL', 'LEARNING', 'ACHIEVEMENT', 'OPEN_TO_WORK', 'INSIGHT'],
    required: false,
  })
  @IsOptional()
  @ValidateIf((input: LinkedInGenerateDto) => input.mode === 'NOTES')
  @IsEnum(['GENERAL', 'LEARNING', 'ACHIEVEMENT', 'OPEN_TO_WORK', 'INSIGHT'])
  postType?: LinkedInPostType;

  @ApiProperty({ required: false, minLength: 1, maxLength: 3000 })
  @ValidateIf((input: LinkedInGenerateDto) => input.mode === 'POLISH')
  @IsString()
  @MinLength(1)
  @MaxLength(3000)
  content?: string;
}
