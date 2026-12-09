export const CV_LIMIT_PER_USER = 20;
export const CV_CONTENT_MAX_BYTES = 200 * 1024;
export const CV_PDF_LIMIT_PER_MINUTE = 10;
export const CV_PDF_LIMIT_WINDOW_MS = 60_000;
export const CV_PDF_MAX_CONCURRENT = 4;
export const CV_PDF_QUEUE_TIMEOUT_MS = 5_000;
export const CV_TEMPLATE_KEY = 'classic';

export const CV_SECTION_ORDER = {
  STUDENT: [
    'summary',
    'education',
    'projects',
    'experience',
    'skills',
    'certifications',
    'activities',
    'achievements',
    'languages',
    'publications',
    'references',
  ],
  PROFESSIONAL: [
    'summary',
    'experience',
    'skills',
    'projects',
    'education',
    'certifications',
    'achievements',
    'languages',
    'activities',
    'publications',
    'references',
  ],
  RESEARCH: [
    'summary',
    'education',
    'publications',
    'experience',
    'projects',
    'skills',
    'certifications',
    'achievements',
    'languages',
    'activities',
    'references',
  ],
} as const;

export const CV_SECTION_TITLES: Record<string, string> = {
  summary: 'Summary',
  education: 'Education',
  experience: 'Work Experience',
  projects: 'Projects',
  skills: 'Skills',
  certifications: 'Certifications',
  activities: 'Activities & Volunteering',
  achievements: 'Achievements',
  languages: 'Languages',
  publications: 'Publications',
  references: 'References',
};
