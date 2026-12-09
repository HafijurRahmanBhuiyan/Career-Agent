import { CV_SECTION_ORDER, CV_SECTION_TITLES } from '../cv.constants';
import type { CvContent } from '../cv.mapper';

export function resultLabel(entry: Record<string, unknown>): string {
  const rawValue = entry.resultValue;
  const value =
    typeof rawValue === 'string' || typeof rawValue === 'number' ? String(rawValue).trim() : '';
  if (!value) return '';
  const level = entry.level;
  if (level === 'SSC' || level === 'HSC') return `GPA ${value}/5.00`;
  if (level === 'O_LEVEL' || level === 'A_LEVEL') return `Grades: ${value}`;
  switch (entry.resultScale) {
    case 'CGPA_4':
      return `CGPA ${value}/4.00`;
    case 'CGPA_5':
      return `CGPA ${value}/5.00`;
    case 'PERCENTAGE':
      return `${value}%`;
    default:
      return value;
  }
}

export function formatMonth(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}$/.test(value)) return '';
  const names = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'May',
    'Jun',
    'Jul',
    'Aug',
    'Sep',
    'Oct',
    'Nov',
    'Dec',
  ];
  const index = Number(value.slice(5)) - 1;
  return index >= 0 && index < 12 ? `${names[index]} ${value.slice(0, 4)}` : '';
}

function populated(section: string, content: CvContent): boolean {
  if (section === 'summary') return Boolean(content.summary.trim());
  if (section === 'achievements') return Boolean(content.achievements.trim());
  if (section === 'references') return Boolean(content.referencesText.trim());
  if (section === 'skills') return content.skills.some(Boolean);
  if (section === 'languages') return content.languages.some(Boolean);
  const field: Record<string, keyof CvContent> = {
    education: 'education',
    experience: 'experience',
    projects: 'projects',
    certifications: 'certifications',
    activities: 'activities',
    publications: 'publications',
  };
  const fieldName = field[section];
  if (fieldName === undefined) return false;
  const value = content[fieldName];
  return Array.isArray(value) && value.length > 0;
}

export function sectionsForCv(
  background: keyof typeof CV_SECTION_ORDER,
  hidden: readonly string[],
  content: CvContent,
): string[] {
  return CV_SECTION_ORDER[background].filter(
    (section) => !hidden.includes(section) && populated(section, content),
  );
}

export function sectionTitle(section: string, background: string): string {
  if (section === 'summary' && background === 'STUDENT') return 'Career Objective';
  return CV_SECTION_TITLES[section] ?? section;
}
