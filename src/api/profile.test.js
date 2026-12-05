import { describe, expect, it } from 'vitest';
import { fromApi, toApi } from './profile.js';

function apiProfile(overrides = {}) {
  return {
    background: 'PROFESSIONAL',
    fullName: 'Ada Lovelace',
    headline: 'Engineer',
    contactEmail: 'ada@example.com',
    phone: '+1 555',
    location: 'London',
    linkedinUrl: 'https://linkedin.com/in/ada',
    githubUrl: 'https://github.com/ada',
    summary: 'Summary',
    achievements: 'Award',
    referencesText: 'Ref',
    hiddenSections: ['projects', 'references'],
    skills: ['Math', 'Writing'],
    languages: ['English (Fluent)'],
    education: [
      {
        id: 'edu-1',
        level: 'MBA',
        institute: 'Institute',
        degree: 'MBA',
        major: 'Finance',
        passingYear: 2024,
        resultScale: 'CGPA_5',
        resultValue: '4.75',
        thesis: 'Thesis',
      },
      {
        id: 'edu-2',
        level: 'O_LEVEL',
        institute: 'School',
        degree: 'Cambridge',
        major: 'Science',
        passingYear: null,
        resultScale: null,
        resultValue: '5A*',
        thesis: '',
      },
    ],
    experience: [
      {
        id: 'exp-1',
        company: 'Company',
        role: 'Role',
        employmentType: 'PART_TIME',
        location: 'Remote',
        startMonth: '2022-03',
        endMonth: '2023-04',
        isCurrent: false,
        description: 'Did work',
      },
    ],
    projects: [
      { id: 'proj-1', name: 'Project', techStack: 'React', url: 'https://example.com', description: 'Built it' },
    ],
    certifications: [{ id: 'cert-1', name: 'Cert', issuer: 'Issuer', year: '2022' }],
    activities: [{ id: 'act-1', organisation: 'Club', role: 'Lead', period: '2021 - 2022', description: 'Led' }],
    publications: [{ id: 'pub-1', title: 'Paper', venue: 'Journal', year: '2023' }],
    ...overrides,
  };
}

function withoutId(entry) {
  const copy = { ...entry };
  delete copy.id;
  return copy;
}

describe('profile adapter', () => {
  it('maps API labels, hidden sections and entries into the frontend shape', () => {
    const data = fromApi({ profile: apiProfile(), version: 3 });

    expect(data.bg).toBe('pro');
    expect(data.name).toBe('Ada Lovelace');
    expect(data.title).toBe('Engineer');
    expect(data.loc).toBe('London');
    expect(data.langs).toEqual(['English (Fluent)']);
    expect(data.edu[0]).toMatchObject({ id: 'edu-1', level: 'MBA / EMBA', year: '2024', scale: 'CGPA /5.00' });
    expect(data.edu[1]).toMatchObject({ level: 'O Level', year: '', scale: undefined, res: '5A*' });
    expect(data.exp[0]).toMatchObject({ type: 'Part-time', s: '2022-03', en: '2023-04', cur: false });
    expect(data.proj[0]).toMatchObject({ name: 'Project', tech: 'React', link: 'https://example.com' });
    expect(data.cert[0]).toEqual({ id: 'cert-1', name: 'Cert', org: 'Issuer', year: '2022' });
    expect(data.act[0]).toMatchObject({ org: 'Club', role: 'Lead', per: '2021 - 2022' });
    expect(data.pub[0]).toMatchObject({ name: 'Paper', org: 'Journal', year: '2023' });
    expect(data.hide).toEqual({ proj: true, ref: true });
  });

  it('maps the frontend shape back to the API and strips client ids', () => {
    const data = fromApi({ profile: apiProfile(), version: 3 });
    const body = toApi(data, 3);

    expect(body).toMatchObject({
      version: 3,
      background: 'PROFESSIONAL',
      fullName: 'Ada Lovelace',
      headline: 'Engineer',
      contactEmail: 'ada@example.com',
      hiddenSections: ['proj', 'ref'].map((key) => (key === 'proj' ? 'projects' : 'references')),
      skills: ['Math', 'Writing'],
      languages: ['English (Fluent)'],
    });
    expect(body.education[0]).toEqual({
      level: 'MBA',
      institute: 'Institute',
      degree: 'MBA',
      major: 'Finance',
      passingYear: 2024,
      resultScale: 'CGPA_5',
      resultValue: '4.75',
      thesis: 'Thesis',
    });
    expect(body.education[0]).not.toHaveProperty('id');
    expect(body.experience[0]).toEqual({
      company: 'Company',
      role: 'Role',
      employmentType: 'PART_TIME',
      location: 'Remote',
      startMonth: '2022-03',
      endMonth: '2023-04',
      isCurrent: false,
      description: 'Did work',
    });
    expect(body.experience[0]).not.toHaveProperty('id');
    expect(body.projects[0]).not.toHaveProperty('id');
    expect(body.certifications[0]).not.toHaveProperty('id');
    expect(body.activities[0]).not.toHaveProperty('id');
    expect(body.publications[0]).not.toHaveProperty('id');
  });

  it('normalizes URL values for the request without mutating local profile data', () => {
    const data = {
      ...fromApi({ profile: {} }),
      linkedin: '  linkedin.com/in/ada  ',
      github: 'https://github.com/ada',
      proj: [
        { name: 'Bare', link: ' example.com ' },
        { name: 'HTTPS', link: 'https://example.com' },
        { name: 'HTTP', link: 'http://example.com' },
        { name: 'Empty', link: '' },
        { name: 'Unsafe scheme', link: 'javascript:alert(1)' },
        { name: 'Whitespace', link: '   ' },
      ],
    };

    const body = toApi(data, 0);

    expect(body.linkedinUrl).toBe('https://linkedin.com/in/ada');
    expect(body.githubUrl).toBe('https://github.com/ada');
    expect(body.projects.map(({ url }) => url)).toEqual([
      'https://example.com',
      'https://example.com',
      'http://example.com',
      '',
      'javascript:alert(1)',
      '',
    ]);
    expect(data.linkedin).toBe('  linkedin.com/in/ada  ');
    expect(data.proj[0].link).toBe(' example.com ');
  });

  it('always emits every top-level PUT field', () => {
    expect(Object.keys(toApi(fromApi({ profile: {} }), 0)).sort()).toEqual([
      'achievements', 'activities', 'background', 'certifications', 'contactEmail', 'education',
      'experience', 'fullName', 'githubUrl', 'headline', 'hiddenSections', 'languages',
      'linkedinUrl', 'location', 'phone', 'projects', 'publications', 'referencesText', 'skills',
      'summary', 'version',
    ].sort());
  });

  it('is lossless for API to frontend to API content', () => {
    const source = apiProfile();
    const body = toApi(fromApi({ profile: source, version: 0 }), 0);
    const { education, experience, projects, certifications, activities, publications, ...rest } = source;

    expect(body.education).toEqual(education.map(withoutId));
    expect(body.experience).toEqual(experience.map(withoutId));
    expect(body.projects).toEqual(projects.map(withoutId));
    expect(body.certifications).toEqual(certifications.map(withoutId));
    expect(body.activities).toEqual(activities.map(withoutId));
    expect(body.publications).toEqual(publications.map(withoutId));
    expect(body).toMatchObject(rest);
  });

  it('maps every background and education label pair', () => {
    expect(toApi(fromApi({ profile: { background: 'STUDENT' } }), 0).background).toBe('STUDENT');
    expect(toApi(fromApi({ profile: { background: 'PROFESSIONAL' } }), 0).background).toBe('PROFESSIONAL');
    expect(toApi(fromApi({ profile: { background: 'RESEARCH' } }), 0).background).toBe('RESEARCH');

    for (const [label, api] of [
      ['SSC', 'SSC'],
      ['O Level', 'O_LEVEL'],
      ['HSC', 'HSC'],
      ['A Level', 'A_LEVEL'],
      ['Diploma', 'DIPLOMA'],
      ['Bachelor', 'BACHELOR'],
      ['Master', 'MASTER'],
      ['MBA / EMBA', 'MBA'],
      ['PhD', 'PHD'],
    ]) {
      const data = fromApi({ profile: { education: [{ id: 'e', level: api }] } });
      expect(data.edu[0].level).toBe(label);
      expect(toApi(data, 0).education[0].level).toBe(api);
    }
  });
});
