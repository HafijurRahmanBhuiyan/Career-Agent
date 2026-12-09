import { normalizeCvContent } from './cv.mapper';
import { CV_CONTENT_MAX_BYTES } from './cv.constants';
import { CvContentSizeConstraint } from './dto/cv.validators';
import type { ProfileContentDto } from '../profile/dto/profile.dto';

function content(overrides: Partial<ProfileContentDto> = {}): ProfileContentDto {
  return {
    fullName: '  Ada\r\nLovelace  ',
    headline: '',
    contactEmail: '',
    phone: '',
    location: '',
    linkedinUrl: '',
    githubUrl: '',
    summary: '',
    achievements: '',
    referencesText: '',
    skills: ['TypeScript', ' typescript ', 'React'],
    languages: [' English ', ''],
    education: [{ institute: ' Uni ', degree: 'BSc', level: 'BACHELOR' }],
    experience: [
      { company: ' Company ', role: 'Engineer', startMonth: '2024-01', isCurrent: true },
    ],
    projects: [{ name: 'Project', url: 'https://example.com' }],
    certifications: [],
    activities: [],
    publications: [],
    ...overrides,
  };
}

describe('CV content normalization', () => {
  it('trims, normalizes newlines, removes blank rows and deduplicates skills', () => {
    const normalized = normalizeCvContent(content());
    expect(normalized.fullName).toBe('Ada\nLovelace');
    expect(normalized.skills).toEqual(['TypeScript', 'React']);
    expect(normalized.education).toHaveLength(1);
    expect(normalized.education[0]).toMatchObject({ institute: 'Uni', degree: 'BSc' });
    expect(normalized.experience[0]).toMatchObject({
      company: 'Company',
      endMonth: null,
      isCurrent: true,
    });
    expect(normalized.projects[0]?.url).toBe('https://example.com');
    expect(normalizeCvContent(content({ education: [{ institute: ' ' }] })).education).toHaveLength(
      0,
    );
  });

  it('accepts content at 200 KB and rejects larger serialized content', () => {
    const validator = new CvContentSizeConstraint();
    const maximum = { value: 'x'.repeat(CV_CONTENT_MAX_BYTES - 12) };
    expect(validator.validate(maximum)).toBe(true);
    expect(validator.validate({ value: 'x'.repeat(CV_CONTENT_MAX_BYTES) })).toBe(false);
  });
});
