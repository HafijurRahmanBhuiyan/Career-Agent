import { matchJob, buildProfileSearchTerms, deduplicateJobs } from './job-match';
import type { NormalizedJob } from './job.types';
const job = (overrides: Partial<NormalizedJob> = {}): NormalizedJob => ({
  source: 'REMOTEOK',
  externalId: '1',
  title: 'Senior React Engineer',
  company: 'Co',
  location: 'Remote',
  remote: true,
  url: 'https://example.test',
  description: 'Build Node.js apps with PostgreSQL, TypeScript, C++, C# and Kubernetes.',
  tags: ['React'],
  salaryMin: null,
  salaryMax: null,
  salaryEstimated: false,
  salaryCurrency: null,
  employmentType: null,
  postedAt: null,
  sourceName: 'Remote OK',
  attributionUrl: 'https://remoteok.com',
  ...overrides,
});
describe('deterministic profile matching', () => {
  it('matches whole skills and documented aliases, with saturated score and reasons', () => {
    const result = matchJob(
      {
        headline: 'React engineer',
        location: 'London',
        skills: ['ReactJS', 'node', 'postgres', 'ts', 'k8s', 'C++', 'C#'],
      },
      job(),
    );
    expect(result.matchedSkills).toEqual(['ReactJS', 'node', 'postgres', 'ts', 'k8s', 'C++', 'C#']);
    expect(result.score).toBe(100);
    expect(result.reasons).toContain('Remote role');
  });
  it('avoids short skill false positives except exact tags and capitalized standalone terms', () => {
    expect(
      matchJob(
        { headline: '', location: '', skills: ['C', 'R', 'Go'] },
        job({ title: 'Engineer', description: 'company research and good code', tags: [] }),
      ).matchedSkills,
    ).toEqual([]);
    expect(
      matchJob(
        { headline: '', location: '', skills: ['Go'] },
        job({ title: 'Engineer', description: 'Use Go daily', tags: [] }),
      ).matchedSkills,
    ).toEqual(['Go']);
    expect(
      matchJob(
        { headline: '', location: '', skills: ['C'] },
        job({ title: 'Engineer', tags: ['C'], description: '' }),
      ).matchedSkills,
    ).toEqual(['C']);
  });
  it('handles title overlap, location credit and no profile score', () => {
    expect(
      matchJob(
        { headline: 'Product Manager', location: 'Dhaka', skills: [] },
        job({ title: 'Product Manager', location: 'Dhaka', remote: false }),
      ).score,
    ).toBe(40);
    expect(matchJob({ headline: '', location: '', skills: [] }, job()).score).toBeNull();
  });
  it('builds profile search terms from stopword-free headline tokens and top five skills', () => {
    expect(
      buildProfileSearchTerms({
        headline: 'Senior Engineer for the Web',
        location: '',
        skills: ['React', 'TypeScript', 'Node.js', 'SQL', 'Docker', 'Ignored'],
      }),
    ).toEqual({
      headline: 'Senior Engineer for the Web',
      skills: ['React', 'TypeScript', 'Node.js', 'SQL', 'Docker'],
      keywords: ['engineer', 'web', 'react', 'typescript', 'node.js', 'sql', 'docker'],
    });
  });
  it('deduplicates normalized title, company and location while retaining the first source', () => {
    const first = job({ source: 'ADZUNA', title: ' Engineer ', company: 'Co', location: 'London' });
    const second = job({
      source: 'REMOTEOK',
      title: 'engineer',
      company: 'co',
      location: 'london',
    });
    expect(deduplicateJobs([first, second])).toEqual([first]);
  });
});
