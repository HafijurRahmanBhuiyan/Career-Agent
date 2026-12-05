import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import {
  EducationLevel,
  EmploymentType,
  ProfileBackground,
  ResultScale,
} from '../../generated/prisma/client';
import type {
  Education,
  Experience,
  Profile,
  ProfileItem,
  Project,
} from '../../generated/prisma/client';
import { EducationDto, ReplaceProfileDto } from './dto/profile.dto';
import {
  dedupeSkills,
  dropBlankEducation,
  fromRows,
  toWriteData,
  type ProfileRows,
  type ProfileWriteData,
} from './profile.mapper';

function input(overrides: Partial<ReplaceProfileDto> = {}): ReplaceProfileDto {
  return {
    version: 0,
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
    ...overrides,
  };
}

function rowsFrom(write: ProfileWriteData): ProfileRows {
  const profile = {
    userId: write.userId,
    background: write.profile.background,
    fullName: write.profile.fullName,
    headline: write.profile.headline,
    contactEmail: write.profile.contactEmail,
    phone: write.profile.phone,
    location: write.profile.location,
    linkedinUrl: write.profile.linkedinUrl,
    githubUrl: write.profile.githubUrl,
    summary: write.profile.summary,
    achievements: write.profile.achievements,
    referencesText: write.profile.referencesText,
    hiddenSections: write.profile.hiddenSections ?? [],
    version: 1,
    createdAt: new Date('2026-01-01T00:00:00.000Z'),
    updatedAt: new Date('2026-01-01T00:00:00.000Z'),
  } as Profile;

  return {
    profile,
    education: write.education.map(
      (entry, index) => ({ ...entry, id: `edu-${index}` }) as Education,
    ),
    experiences: write.experiences.map(
      (entry, index) => ({ ...entry, id: `exp-${index}` }) as Experience,
    ),
    projects: write.projects.map((entry, index) => ({ ...entry, id: `proj-${index}` }) as Project),
    items: write.items.map((entry, index) => ({ ...entry, id: `item-${index}` }) as ProfileItem),
    skills: write.skills.map((entry, index) => ({ ...entry, id: `skill-${index}` })),
    languages: write.languages.map((entry, index) => ({ ...entry, id: `lang-${index}` })),
  };
}

describe('profile mapper', () => {
  it('round trips profile content between write data and API rows', () => {
    const write = toWriteData(
      input({
        background: ProfileBackground.RESEARCH,
        fullName: 'Ada',
        summary: 'Summary',
        hiddenSections: ['education', 'references'],
        skills: ['Research', 'Writing'],
        languages: ['English (Fluent)'],
        education: [
          {
            level: EducationLevel.MASTER,
            institute: 'University',
            degree: 'MSc',
            major: 'CS',
            passingYear: 2024,
            resultScale: ResultScale.CGPA_4,
            resultValue: '3.80',
            thesis: 'Thesis',
          },
        ],
        experience: [
          {
            company: 'Lab',
            role: 'Researcher',
            employmentType: EmploymentType.PART_TIME,
            location: 'Remote',
            startMonth: '2022-03',
            endMonth: '2023-04',
            isCurrent: false,
            description: 'Work',
          },
        ],
        projects: [
          { name: 'Project', techStack: 'TS', url: 'https://example.com', description: 'D' },
        ],
        certifications: [{ name: 'Cert', issuer: 'Issuer', year: '2022' }],
        activities: [{ organisation: 'Club', role: 'Lead', period: '2021', description: 'Led' }],
        publications: [{ title: 'Paper', venue: 'Journal', year: '2023' }],
      }),
      'user-1',
    );

    const response = fromRows(rowsFrom(write));

    expect(response.version).toBe(1);
    expect(response.profile).toMatchObject({
      background: ProfileBackground.RESEARCH,
      fullName: 'Ada',
      summary: 'Summary',
      hiddenSections: ['education', 'references'],
      skills: ['Research', 'Writing'],
      languages: ['English (Fluent)'],
    });
    expect(response.profile.education[0]).toMatchObject({
      id: 'edu-0',
      level: EducationLevel.MASTER,
      institute: 'University',
      passingYear: 2024,
      resultScale: ResultScale.CGPA_4,
      resultValue: '3.80',
    });
    expect(response.profile.experience[0]).toMatchObject({
      id: 'exp-0',
      startMonth: '2022-03',
      endMonth: '2023-04',
      isCurrent: false,
    });
    expect(response.profile.projects[0]).toMatchObject({
      id: 'proj-0',
      url: 'https://example.com',
    });
    expect(response.profile.certifications[0]).toMatchObject({ id: 'item-0', name: 'Cert' });
    expect(response.profile.activities[0]).toMatchObject({ organisation: 'Club' });
    expect(response.profile.publications[0]).toMatchObject({ title: 'Paper' });
  });

  it('drops blank entries but keeps rows with any user content', () => {
    expect(
      dropBlankEducation([
        { level: EducationLevel.BACHELOR },
        { level: EducationLevel.BACHELOR, institute: '  ' },
        { level: EducationLevel.SSC, thesis: 'Topic' },
        { level: EducationLevel.BACHELOR, passingYear: 2024 },
      ]),
    ).toHaveLength(2);
  });

  it('de-duplicates skills case-insensitively and keeps the first spelling', () => {
    expect(dedupeSkills(['React', 'react', ' Node ', 'NODE', ''])).toEqual(['React', 'Node']);
  });

  it('stores current roles with a null end month and reads months back as YYYY-MM', () => {
    const write = toWriteData(
      input({
        experience: [
          {
            company: 'Company',
            startMonth: '2020-02',
            endMonth: '2021-03',
            isCurrent: true,
          },
        ],
      }),
      'user-1',
    );

    expect(write.experiences[0]?.startMonth).toEqual(new Date('2020-02-01T00:00:00.000Z'));
    expect(write.experiences[0]?.endMonth).toBeNull();

    const response = fromRows(rowsFrom(write));
    expect(response.profile.experience[0]?.startMonth).toBe('2020-02');
    expect(response.profile.experience[0]?.endMonth).toBeNull();
  });
});

describe('profile text normalization', () => {
  it('trims strings and normalizes CRLF to LF before validation', () => {
    const dto = plainToInstance(ReplaceProfileDto, {
      version: 0,
      fullName: '  Ada Lovelace  ',
      summary: 'Line one\r\nLine two',
      skills: [' React ', ''],
      education: [{ institute: '  University  ', thesis: 'Topic\r\nDetails' }],
    });

    expect(dto.fullName).toBe('Ada Lovelace');
    expect(dto.summary).toBe('Line one\nLine two');
    expect(dto.skills).toEqual(['React', '']);
    expect(dto.education?.[0]?.institute).toBe('University');
    expect(dto.education?.[0]?.thesis).toBe('Topic\nDetails');
  });
});

describe('profile result validation', () => {
  async function resultErrors(entry: Partial<EducationDto>): Promise<number> {
    const errors = await validate(plainToInstance(EducationDto, entry));
    return errors.length;
  }

  it('accepts board-scale and per-scale values at their boundaries', async () => {
    expect(await resultErrors({ level: EducationLevel.SSC, resultValue: '5.00' })).toBe(0);
    expect(await resultErrors({ level: EducationLevel.HSC, resultValue: '4.5' })).toBe(0);
    expect(
      await resultErrors({
        level: EducationLevel.BACHELOR,
        resultScale: ResultScale.CGPA_4,
        resultValue: '4.00',
      }),
    ).toBe(0);
    expect(
      await resultErrors({
        level: EducationLevel.MASTER,
        resultScale: ResultScale.CGPA_5,
        resultValue: '5.00',
      }),
    ).toBe(0);
    expect(
      await resultErrors({
        level: EducationLevel.BACHELOR,
        resultScale: ResultScale.PERCENTAGE,
        resultValue: '100',
      }),
    ).toBe(0);
    expect(
      await resultErrors({
        level: EducationLevel.BACHELOR,
        resultScale: ResultScale.CLASS_DIVISION,
        resultValue: 'First class',
      }),
    ).toBe(0);
    expect(await resultErrors({ level: EducationLevel.O_LEVEL, resultValue: '5A*' })).toBe(0);
  });

  it('rejects values outside the selected scale or board range', async () => {
    expect(await resultErrors({ level: EducationLevel.SSC, resultValue: '5.01' })).toBe(1);
    expect(
      await resultErrors({
        level: EducationLevel.BACHELOR,
        resultScale: ResultScale.CGPA_4,
        resultValue: '4.01',
      }),
    ).toBe(1);
    expect(
      await resultErrors({
        level: EducationLevel.MASTER,
        resultScale: ResultScale.CGPA_5,
        resultValue: '5.01',
      }),
    ).toBe(1);
    expect(
      await resultErrors({
        level: EducationLevel.BACHELOR,
        resultScale: ResultScale.PERCENTAGE,
        resultValue: '101',
      }),
    ).toBe(1);
  });
});
