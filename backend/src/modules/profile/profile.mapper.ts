import {
  EducationLevel,
  EmploymentType,
  Prisma,
  ProfileBackground,
  ProfileItemKind,
  ResultScale,
  type Education,
  type Experience,
  type Profile,
  type ProfileItem,
  type ProfileLanguage,
  type ProfileSkill,
  type Project,
} from '../../generated/prisma/client';
import type {
  ActivityDto,
  CertificationDto,
  EducationDto,
  ExperienceDto,
  ProjectDto,
  PublicationDto,
  ReplaceProfileDto,
} from './dto/profile.dto';
import { BOARD_LEVELS, OVERSEAS_LEVELS } from './profile.constants';

export interface EducationResponse {
  id: string;
  level: EducationLevel;
  institute: string;
  degree: string;
  major: string;
  passingYear: number | null;
  resultScale: ResultScale | null;
  resultValue: string;
  thesis: string;
}

export interface ExperienceResponse {
  id: string;
  company: string;
  role: string;
  employmentType: EmploymentType;
  location: string;
  startMonth: string | null;
  endMonth: string | null;
  isCurrent: boolean;
  description: string;
}

export interface ProjectResponse {
  id: string;
  name: string;
  techStack: string;
  url: string;
  description: string;
}

export interface CertificationResponse {
  id: string;
  name: string;
  issuer: string;
  year: string;
}

export interface ActivityResponse {
  id: string;
  organisation: string;
  role: string;
  period: string;
  description: string;
}

export interface PublicationResponse {
  id: string;
  title: string;
  venue: string;
  year: string;
}

export interface ProfileBody {
  background: ProfileBackground;
  fullName: string;
  headline: string;
  contactEmail: string;
  phone: string;
  location: string;
  linkedinUrl: string;
  githubUrl: string;
  summary: string;
  achievements: string;
  referencesText: string;
  hiddenSections: string[];
  skills: string[];
  languages: string[];
  education: EducationResponse[];
  experience: ExperienceResponse[];
  projects: ProjectResponse[];
  certifications: CertificationResponse[];
  activities: ActivityResponse[];
  publications: PublicationResponse[];
}

export interface ProfileResponse {
  profile: ProfileBody;
  version: number;
}

export interface ProfileWriteData {
  userId: string;
  profile: Omit<Prisma.ProfileUncheckedCreateInput, 'version' | 'userId'>;
  education: Prisma.EducationUncheckedCreateInput[];
  experiences: Prisma.ExperienceUncheckedCreateInput[];
  projects: Prisma.ProjectUncheckedCreateInput[];
  items: Prisma.ProfileItemUncheckedCreateInput[];
  skills: Prisma.ProfileSkillUncheckedCreateInput[];
  languages: Prisma.ProfileLanguageUncheckedCreateInput[];
}

export interface ProfileRows {
  profile: Profile;
  education: Education[];
  experiences: Experience[];
  projects: Project[];
  items: ProfileItem[];
  skills: ProfileSkill[];
  languages: ProfileLanguage[];
}

function text(value: string | null | undefined): string {
  return value ?? '';
}

function hasText(...values: Array<string | null | undefined>): boolean {
  return values.some((value) => text(value).trim() !== '');
}

function monthToDate(value: string | null | undefined): Date | null {
  return value ? new Date(`${value}-01T00:00:00.000Z`) : null;
}

function dateToMonth(value: Date | null): string | null {
  return value === null ? null : value.toISOString().slice(0, 7);
}

function effectiveScale(level: EducationLevel | undefined, scale: ResultScale | null | undefined) {
  if (level !== undefined && (BOARD_LEVELS.has(level) || OVERSEAS_LEVELS.has(level))) {
    return null;
  }
  return scale ?? ResultScale.CGPA_4;
}

export function dedupeSkills(skills: readonly string[]): string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const skill of skills) {
    const name = text(skill).trim();
    const key = name.toLowerCase();
    if (name !== '' && !seen.has(key)) {
      seen.add(key);
      result.push(name);
    }
  }
  return result;
}

export function dropBlankEducation(entries: readonly EducationDto[]): EducationDto[] {
  return entries.filter(
    (entry) =>
      hasText(entry.institute, entry.degree, entry.major, entry.resultValue, entry.thesis) ||
      typeof entry.passingYear === 'number',
  );
}

export function dropBlankExperience(entries: readonly ExperienceDto[]): ExperienceDto[] {
  return entries.filter(
    (entry) =>
      hasText(entry.company, entry.role, entry.location, entry.description) ||
      typeof entry.startMonth === 'string' ||
      typeof entry.endMonth === 'string',
  );
}

export function dropBlankProjects(entries: readonly ProjectDto[]): ProjectDto[] {
  return entries.filter((entry) =>
    hasText(entry.name, entry.techStack, entry.url, entry.description),
  );
}

export function dropBlankCertifications(entries: readonly CertificationDto[]): CertificationDto[] {
  return entries.filter((entry) => hasText(entry.name, entry.issuer, entry.year));
}

export function dropBlankActivities(entries: readonly ActivityDto[]): ActivityDto[] {
  return entries.filter((entry) =>
    hasText(entry.organisation, entry.role, entry.period, entry.description),
  );
}

export function dropBlankPublications(entries: readonly PublicationDto[]): PublicationDto[] {
  return entries.filter((entry) => hasText(entry.title, entry.venue, entry.year));
}

export function emptyProfile(): ProfileResponse {
  return {
    profile: {
      background: ProfileBackground.STUDENT,
      fullName: '',
      headline: '',
      contactEmail: '',
      phone: '',
      location: '',
      linkedinUrl: '',
      githubUrl: '',
      summary: '',
      achievements: '',
      referencesText: '',
      hiddenSections: [],
      skills: [],
      languages: [],
      education: [],
      experience: [],
      projects: [],
      certifications: [],
      activities: [],
      publications: [],
    },
    version: 0,
  };
}

export function toWriteData(input: ReplaceProfileDto, userId: string): ProfileWriteData {
  const education = dropBlankEducation(input.education);
  const experiences = dropBlankExperience(input.experience);
  const projects = dropBlankProjects(input.projects);
  const certifications = dropBlankCertifications(input.certifications);
  const activities = dropBlankActivities(input.activities);
  const publications = dropBlankPublications(input.publications);

  const items: Prisma.ProfileItemUncheckedCreateInput[] = [];
  certifications.forEach((entry, index) => {
    items.push({
      userId,
      kind: ProfileItemKind.CERTIFICATION,
      sortOrder: index,
      data: {
        name: text(entry.name),
        issuer: text(entry.issuer),
        year: text(entry.year),
      },
    });
  });
  activities.forEach((entry, index) => {
    items.push({
      userId,
      kind: ProfileItemKind.ACTIVITY,
      sortOrder: index,
      data: {
        organisation: text(entry.organisation),
        role: text(entry.role),
        period: text(entry.period),
        description: text(entry.description),
      },
    });
  });
  publications.forEach((entry, index) => {
    items.push({
      userId,
      kind: ProfileItemKind.PUBLICATION,
      sortOrder: index,
      data: {
        title: text(entry.title),
        venue: text(entry.venue),
        year: text(entry.year),
      },
    });
  });

  return {
    userId,
    profile: {
      background: input.background,
      fullName: input.fullName,
      headline: input.headline,
      contactEmail: input.contactEmail,
      phone: input.phone,
      location: input.location,
      linkedinUrl: input.linkedinUrl,
      githubUrl: input.githubUrl,
      summary: input.summary,
      achievements: input.achievements,
      referencesText: input.referencesText,
      hiddenSections: input.hiddenSections,
    },
    education: education.map((entry, index) => ({
      userId,
      level: entry.level ?? EducationLevel.BACHELOR,
      institute: text(entry.institute),
      degree: text(entry.degree),
      major: text(entry.major),
      passingYear: entry.passingYear ?? null,
      resultScale: effectiveScale(entry.level, entry.resultScale),
      resultValue: text(entry.resultValue),
      thesis: text(entry.thesis),
      sortOrder: index,
    })),
    experiences: experiences.map((entry, index) => ({
      userId,
      company: text(entry.company),
      role: text(entry.role),
      employmentType: entry.employmentType ?? EmploymentType.FULL_TIME,
      location: text(entry.location),
      startMonth: monthToDate(entry.startMonth),
      endMonth: entry.isCurrent === true ? null : monthToDate(entry.endMonth),
      isCurrent: entry.isCurrent ?? false,
      description: text(entry.description),
      sortOrder: index,
    })),
    projects: projects.map((entry, index) => ({
      userId,
      name: text(entry.name),
      techStack: text(entry.techStack),
      url: text(entry.url),
      description: text(entry.description),
      sortOrder: index,
    })),
    items,
    skills: dedupeSkills(input.skills).map((name, index) => ({
      userId,
      name,
      nameKey: name.toLowerCase(),
      sortOrder: index,
    })),
    languages: input.languages
      .map((label) => text(label).trim())
      .filter((label) => label !== '')
      .map((label, index) => ({ userId, label, sortOrder: index })),
  };
}

function jsonString(data: Prisma.JsonValue, field: string): string {
  if (typeof data === 'object' && data !== null && !Array.isArray(data)) {
    const value = (data as Record<string, unknown>)[field];
    return typeof value === 'string' ? value : '';
  }
  return '';
}

export function fromRows(rows: ProfileRows): ProfileResponse {
  const { profile } = rows;
  const certifications = rows.items
    .filter((item) => item.kind === ProfileItemKind.CERTIFICATION)
    .map((item) => ({
      id: item.id,
      name: jsonString(item.data, 'name'),
      issuer: jsonString(item.data, 'issuer'),
      year: jsonString(item.data, 'year'),
    }));
  const activities = rows.items
    .filter((item) => item.kind === ProfileItemKind.ACTIVITY)
    .map((item) => ({
      id: item.id,
      organisation: jsonString(item.data, 'organisation'),
      role: jsonString(item.data, 'role'),
      period: jsonString(item.data, 'period'),
      description: jsonString(item.data, 'description'),
    }));
  const publications = rows.items
    .filter((item) => item.kind === ProfileItemKind.PUBLICATION)
    .map((item) => ({
      id: item.id,
      title: jsonString(item.data, 'title'),
      venue: jsonString(item.data, 'venue'),
      year: jsonString(item.data, 'year'),
    }));

  return {
    version: profile.version,
    profile: {
      background: profile.background,
      fullName: profile.fullName,
      headline: profile.headline,
      contactEmail: profile.contactEmail,
      phone: profile.phone,
      location: profile.location,
      linkedinUrl: profile.linkedinUrl,
      githubUrl: profile.githubUrl,
      summary: profile.summary,
      achievements: profile.achievements,
      referencesText: profile.referencesText,
      hiddenSections: profile.hiddenSections ?? [],
      skills: rows.skills.map((skill) => skill.name),
      languages: rows.languages.map((language) => language.label),
      education: rows.education.map((entry) => ({
        id: entry.id,
        level: entry.level,
        institute: entry.institute,
        degree: entry.degree,
        major: entry.major,
        passingYear: entry.passingYear,
        resultScale: entry.resultScale,
        resultValue: entry.resultValue,
        thesis: entry.thesis,
      })),
      experience: rows.experiences.map((entry) => ({
        id: entry.id,
        company: entry.company,
        role: entry.role,
        employmentType: entry.employmentType,
        location: entry.location,
        startMonth: dateToMonth(entry.startMonth),
        endMonth: dateToMonth(entry.endMonth),
        isCurrent: entry.isCurrent,
        description: entry.description,
      })),
      projects: rows.projects.map((entry) => ({
        id: entry.id,
        name: entry.name,
        techStack: entry.techStack,
        url: entry.url,
        description: entry.description,
      })),
      certifications,
      activities,
      publications,
    },
  };
}
