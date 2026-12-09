import {
  EducationLevel,
  EmploymentType,
  ProfileBackground,
  ResultScale,
} from '../../generated/prisma/client';
import type { ProfileContentDto } from '../profile/dto/profile.dto';
import { BOARD_LEVELS, OVERSEAS_LEVELS } from '../profile/profile.constants';
import {
  dropBlankActivities,
  dropBlankCertifications,
  dropBlankEducation,
  dropBlankExperience,
  dropBlankProjects,
  dropBlankPublications,
  dedupeSkills,
} from '../profile/profile.mapper';
import type { ProfileResponse } from '../profile/profile.mapper';

export interface CvContent {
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
  skills: string[];
  languages: string[];
  education: Array<Record<string, string | number | null>>;
  experience: Array<Record<string, string | boolean | null>>;
  projects: Array<Record<string, string>>;
  certifications: Array<Record<string, string>>;
  activities: Array<Record<string, string>>;
  publications: Array<Record<string, string>>;
}

function clean(value: string | null | undefined): string {
  return (value ?? '').replace(/\r\n/g, '\n').trim();
}

export function normalizeCvContent(input: ProfileContentDto): CvContent {
  return {
    fullName: clean(input.fullName),
    headline: clean(input.headline),
    contactEmail: clean(input.contactEmail),
    phone: clean(input.phone),
    location: clean(input.location),
    linkedinUrl: clean(input.linkedinUrl),
    githubUrl: clean(input.githubUrl),
    summary: clean(input.summary),
    achievements: clean(input.achievements),
    referencesText: clean(input.referencesText),
    skills: dedupeSkills(input.skills),
    languages: input.languages.map(clean).filter(Boolean),
    education: dropBlankEducation(input.education).map((entry) => ({
      level: entry.level ?? EducationLevel.BACHELOR,
      institute: clean(entry.institute),
      degree: clean(entry.degree),
      major: clean(entry.major),
      passingYear: entry.passingYear ?? null,
      resultScale:
        entry.level !== undefined &&
        (BOARD_LEVELS.has(entry.level) || OVERSEAS_LEVELS.has(entry.level))
          ? null
          : (entry.resultScale ?? ResultScale.CGPA_4),
      resultValue: clean(entry.resultValue),
      thesis: clean(entry.thesis),
    })),
    experience: dropBlankExperience(input.experience).map((entry) => ({
      company: clean(entry.company),
      role: clean(entry.role),
      employmentType: entry.employmentType ?? EmploymentType.FULL_TIME,
      location: clean(entry.location),
      startMonth: entry.startMonth ?? null,
      endMonth: entry.isCurrent === true ? null : (entry.endMonth ?? null),
      isCurrent: entry.isCurrent ?? false,
      description: clean(entry.description),
    })),
    projects: dropBlankProjects(input.projects).map((entry) => ({
      name: clean(entry.name),
      techStack: clean(entry.techStack),
      url: clean(entry.url),
      description: clean(entry.description),
    })),
    certifications: dropBlankCertifications(input.certifications).map((entry) => ({
      name: clean(entry.name),
      issuer: clean(entry.issuer),
      year: clean(entry.year),
    })),
    activities: dropBlankActivities(input.activities).map((entry) => ({
      organisation: clean(entry.organisation),
      role: clean(entry.role),
      period: clean(entry.period),
      description: clean(entry.description),
    })),
    publications: dropBlankPublications(input.publications).map((entry) => ({
      title: clean(entry.title),
      venue: clean(entry.venue),
      year: clean(entry.year),
    })),
  };
}

export function contentFromProfile(profile: ProfileResponse['profile']): CvContent {
  const content: ProfileContentDto = {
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
    skills: profile.skills,
    languages: profile.languages,
    education: profile.education.map(({ id: _id, ...entry }) => entry),
    experience: profile.experience.map(({ id: _id, ...entry }) => entry),
    projects: profile.projects.map(({ id: _id, ...entry }) => entry),
    certifications: profile.certifications.map(({ id: _id, ...entry }) => entry),
    activities: profile.activities.map(({ id: _id, ...entry }) => entry),
    publications: profile.publications.map(({ id: _id, ...entry }) => entry),
  };
  return normalizeCvContent(content);
}

export function listItem(cv: {
  id: string;
  title: string;
  background: ProfileBackground;
  updatedAt: Date;
  version: number;
}) {
  return {
    id: cv.id,
    title: cv.title,
    background: cv.background,
    updatedAt: cv.updatedAt,
    version: cv.version,
  };
}

export function cvResponse(cv: {
  id: string;
  title: string;
  background: ProfileBackground;
  templateKey: string;
  hiddenSections: string[];
  targetJob: string;
  content: unknown;
  createdAt: Date;
  updatedAt: Date;
  version: number;
}) {
  return {
    cv: {
      id: cv.id,
      title: cv.title,
      background: cv.background,
      templateKey: cv.templateKey,
      hiddenSections: cv.hiddenSections,
      targetJob: cv.targetJob,
      content: cv.content,
      createdAt: cv.createdAt,
      updatedAt: cv.updatedAt,
    },
    version: cv.version,
  };
}
