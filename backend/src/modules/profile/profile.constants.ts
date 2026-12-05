import {
  EducationLevel,
  EmploymentType,
  ProfileBackground,
  ResultScale,
} from '../../generated/prisma/client';

export const HIDDEN_SECTIONS = [
  'summary',
  'education',
  'experience',
  'projects',
  'skills',
  'certifications',
  'activities',
  'achievements',
  'languages',
  'publications',
  'references',
] as const;

export const PROFILE_BACKGROUNDS = Object.values(ProfileBackground);
export const EDUCATION_LEVELS = Object.values(EducationLevel);
export const RESULT_SCALES = Object.values(ResultScale);
export const EMPLOYMENT_TYPES = Object.values(EmploymentType);

export const BOARD_LEVELS = new Set<EducationLevel>([EducationLevel.SSC, EducationLevel.HSC]);
export const OVERSEAS_LEVELS = new Set<EducationLevel>([
  EducationLevel.O_LEVEL,
  EducationLevel.A_LEVEL,
]);

export const PROFILE_LIMITS = {
  shortText: 200,
  summary: 3000,
  description: 4000,
  achievements: 4000,
  referencesText: 2000,
  resultValue: 40,
  url: 500,
  email: 254,
  phone: 200,
  skill: 60,
  language: 80,
  techStack: 4000,
  certYear: 200,
  activityPeriod: 200,
  publicationVenue: 200,
  thesis: 4000,
} as const;

export const PROFILE_ARRAY_LIMITS = {
  education: 15,
  experience: 30,
  projects: 40,
  certifications: 40,
  activities: 30,
  publications: 60,
  skills: 100,
  languages: 20,
  hiddenSections: HIDDEN_SECTIONS.length,
} as const;
