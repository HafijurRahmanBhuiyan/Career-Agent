import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsDefined,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  Validate,
  ValidateNested,
} from 'class-validator';
import {
  EducationLevel,
  EmploymentType,
  ProfileBackground,
  ResultScale,
} from '../../../generated/prisma/client';
import {
  EDUCATION_LEVELS,
  EMPLOYMENT_TYPES,
  HIDDEN_SECTIONS,
  PROFILE_ARRAY_LIMITS,
  PROFILE_BACKGROUNDS,
  PROFILE_LIMITS,
  RESULT_SCALES,
} from '../profile.constants';
import {
  EndMonthAfterStartConstraint,
  IsEmailOrEmpty,
  IsHttpUrlOrEmpty,
  IsMonth,
  IsText,
  IsTextArray,
  ResultValueConstraint,
} from './validators';

export class EducationDto {
  @ApiPropertyOptional({ enum: EDUCATION_LEVELS })
  @IsOptional()
  @IsEnum(EducationLevel)
  level?: EducationLevel;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.shortText)
  institute?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.shortText)
  degree?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.shortText)
  major?: string;

  @ApiPropertyOptional({ nullable: true, minimum: 1950, maximum: 2100 })
  @IsOptional()
  @IsInt()
  @Min(1950)
  @Max(2100)
  passingYear?: number | null;

  @ApiPropertyOptional({ enum: RESULT_SCALES, nullable: true })
  @IsOptional()
  @IsEnum(ResultScale)
  resultScale?: ResultScale | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.resultValue)
  @Validate(ResultValueConstraint)
  resultValue?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.thesis)
  thesis?: string;
}

export class ExperienceDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.shortText)
  company?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.shortText)
  role?: string;

  @ApiPropertyOptional({ enum: EMPLOYMENT_TYPES })
  @IsOptional()
  @IsEnum(EmploymentType)
  employmentType?: EmploymentType;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.shortText)
  location?: string;

  @ApiPropertyOptional({ nullable: true, example: '2024-01' })
  @IsOptional()
  @IsString()
  @IsMonth()
  startMonth?: string | null;

  @ApiPropertyOptional({ nullable: true, example: '2024-12' })
  @IsOptional()
  @IsString()
  @IsMonth()
  @Validate(EndMonthAfterStartConstraint)
  endMonth?: string | null;

  @ApiPropertyOptional()
  @IsOptional()
  @IsBoolean()
  isCurrent?: boolean;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.description)
  description?: string;
}

export class ProjectDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.shortText)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.techStack)
  techStack?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsHttpUrlOrEmpty()
  @MaxLength(PROFILE_LIMITS.url)
  url?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.description)
  description?: string;
}

export class CertificationDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.shortText)
  name?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.shortText)
  issuer?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.certYear)
  year?: string;
}

export class ActivityDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.shortText)
  organisation?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.shortText)
  role?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.activityPeriod)
  period?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.description)
  description?: string;
}

export class PublicationDto {
  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.shortText)
  title?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.publicationVenue)
  venue?: string;

  @ApiPropertyOptional()
  @IsOptional()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.certYear)
  year?: string;
}

export class ProfileContentDto {
  @ApiProperty()
  @IsDefined()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.shortText)
  fullName!: string;

  @ApiProperty()
  @IsDefined()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.shortText)
  headline!: string;

  @ApiProperty()
  @IsDefined()
  @IsEmailOrEmpty()
  @MaxLength(PROFILE_LIMITS.email)
  contactEmail!: string;

  @ApiProperty()
  @IsDefined()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.phone)
  phone!: string;

  @ApiProperty()
  @IsDefined()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.shortText)
  location!: string;

  @ApiProperty()
  @IsDefined()
  @IsString()
  @IsHttpUrlOrEmpty()
  @MaxLength(PROFILE_LIMITS.url)
  linkedinUrl!: string;

  @ApiProperty()
  @IsDefined()
  @IsString()
  @IsHttpUrlOrEmpty()
  @MaxLength(PROFILE_LIMITS.url)
  githubUrl!: string;

  @ApiProperty()
  @IsDefined()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.summary)
  summary!: string;

  @ApiProperty()
  @IsDefined()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.achievements)
  achievements!: string;

  @ApiProperty()
  @IsDefined()
  @IsString()
  @IsText()
  @MaxLength(PROFILE_LIMITS.referencesText)
  referencesText!: string;

  @ApiProperty({ type: [String] })
  @IsDefined()
  @IsArray()
  @ArrayMaxSize(PROFILE_ARRAY_LIMITS.skills)
  @IsTextArray()
  @IsString({ each: true })
  @MaxLength(PROFILE_LIMITS.skill, { each: true })
  skills!: string[];

  @ApiProperty({ type: [String] })
  @IsDefined()
  @IsArray()
  @ArrayMaxSize(PROFILE_ARRAY_LIMITS.languages)
  @IsTextArray()
  @IsString({ each: true })
  @MaxLength(PROFILE_LIMITS.language, { each: true })
  languages!: string[];

  @ApiProperty({ type: [EducationDto] })
  @IsDefined()
  @IsArray()
  @ArrayMaxSize(PROFILE_ARRAY_LIMITS.education)
  @ValidateNested({ each: true })
  @Type(() => EducationDto)
  education!: EducationDto[];

  @ApiProperty({ type: [ExperienceDto] })
  @IsDefined()
  @IsArray()
  @ArrayMaxSize(PROFILE_ARRAY_LIMITS.experience)
  @ValidateNested({ each: true })
  @Type(() => ExperienceDto)
  experience!: ExperienceDto[];

  @ApiProperty({ type: [ProjectDto] })
  @IsDefined()
  @IsArray()
  @ArrayMaxSize(PROFILE_ARRAY_LIMITS.projects)
  @ValidateNested({ each: true })
  @Type(() => ProjectDto)
  projects!: ProjectDto[];

  @ApiProperty({ type: [CertificationDto] })
  @IsDefined()
  @IsArray()
  @ArrayMaxSize(PROFILE_ARRAY_LIMITS.certifications)
  @ValidateNested({ each: true })
  @Type(() => CertificationDto)
  certifications!: CertificationDto[];

  @ApiProperty({ type: [ActivityDto] })
  @IsDefined()
  @IsArray()
  @ArrayMaxSize(PROFILE_ARRAY_LIMITS.activities)
  @ValidateNested({ each: true })
  @Type(() => ActivityDto)
  activities!: ActivityDto[];

  @ApiProperty({ type: [PublicationDto] })
  @IsDefined()
  @IsArray()
  @ArrayMaxSize(PROFILE_ARRAY_LIMITS.publications)
  @ValidateNested({ each: true })
  @Type(() => PublicationDto)
  publications!: PublicationDto[];
}

export class ReplaceProfileDto extends ProfileContentDto {
  @ApiProperty({ minimum: 0 })
  @IsInt()
  @Min(0)
  version!: number;

  @ApiProperty({ enum: PROFILE_BACKGROUNDS })
  @IsDefined()
  @IsEnum(ProfileBackground)
  background!: ProfileBackground;

  @ApiProperty({ type: [String], enum: HIDDEN_SECTIONS })
  @IsDefined()
  @IsArray()
  @ArrayMaxSize(PROFILE_ARRAY_LIMITS.hiddenSections)
  @IsIn(HIDDEN_SECTIONS, { each: true })
  hiddenSections!: string[];
}
