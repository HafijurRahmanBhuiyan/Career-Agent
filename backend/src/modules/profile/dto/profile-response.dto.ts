import { ApiProperty } from '@nestjs/swagger';
import {
  EducationLevel,
  EmploymentType,
  ProfileBackground,
  ResultScale,
} from '../../../generated/prisma/client';
import { HIDDEN_SECTIONS } from '../profile.constants';

export class EducationResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: EducationLevel }) level!: EducationLevel;
  @ApiProperty() institute!: string;
  @ApiProperty() degree!: string;
  @ApiProperty() major!: string;
  @ApiProperty({ nullable: true }) passingYear!: number | null;
  @ApiProperty({ enum: ResultScale, nullable: true }) resultScale!: ResultScale | null;
  @ApiProperty() resultValue!: string;
  @ApiProperty() thesis!: string;
}

export class ExperienceResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() company!: string;
  @ApiProperty() role!: string;
  @ApiProperty({ enum: EmploymentType }) employmentType!: EmploymentType;
  @ApiProperty() location!: string;
  @ApiProperty({ nullable: true }) startMonth!: string | null;
  @ApiProperty({ nullable: true }) endMonth!: string | null;
  @ApiProperty() isCurrent!: boolean;
  @ApiProperty() description!: string;
}

export class ProjectResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() techStack!: string;
  @ApiProperty() url!: string;
  @ApiProperty() description!: string;
}

export class CertificationResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() issuer!: string;
  @ApiProperty() year!: string;
}

export class ActivityResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() organisation!: string;
  @ApiProperty() role!: string;
  @ApiProperty() period!: string;
  @ApiProperty() description!: string;
}

export class PublicationResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() title!: string;
  @ApiProperty() venue!: string;
  @ApiProperty() year!: string;
}

export class ProfileBodyDto {
  @ApiProperty({ enum: ProfileBackground }) background!: ProfileBackground;
  @ApiProperty() fullName!: string;
  @ApiProperty() headline!: string;
  @ApiProperty() contactEmail!: string;
  @ApiProperty() phone!: string;
  @ApiProperty() location!: string;
  @ApiProperty() linkedinUrl!: string;
  @ApiProperty() githubUrl!: string;
  @ApiProperty() summary!: string;
  @ApiProperty() achievements!: string;
  @ApiProperty() referencesText!: string;
  @ApiProperty({ type: [String], enum: HIDDEN_SECTIONS }) hiddenSections!: string[];
  @ApiProperty({ type: [String] }) skills!: string[];
  @ApiProperty({ type: [String] }) languages!: string[];
  @ApiProperty({ type: [EducationResponseDto] }) education!: EducationResponseDto[];
  @ApiProperty({ type: [ExperienceResponseDto] }) experience!: ExperienceResponseDto[];
  @ApiProperty({ type: [ProjectResponseDto] }) projects!: ProjectResponseDto[];
  @ApiProperty({ type: [CertificationResponseDto] }) certifications!: CertificationResponseDto[];
  @ApiProperty({ type: [ActivityResponseDto] }) activities!: ActivityResponseDto[];
  @ApiProperty({ type: [PublicationResponseDto] }) publications!: PublicationResponseDto[];
}

export class ProfileResponseDto {
  @ApiProperty({ type: ProfileBodyDto }) profile!: ProfileBodyDto;
  @ApiProperty() version!: number;
}
