import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  normalizeAdzuna,
  normalizeArbeitnow,
  normalizeJob,
  normalizeRemoteOk,
  plainText,
} from './job-normalization';

const fixture = (name: string): unknown =>
  JSON.parse(
    readFileSync(resolve(__dirname, `../../../test/fixtures/jobs/${name}.json`), 'utf8'),
  ) as unknown;

describe('job provider normalization', () => {
  it('normalizes Adzuna fields without guessing currency', () => {
    const [job] = normalizeAdzuna(fixture('adzuna'));
    expect(
      Boolean(
        job &&
        job.source === 'ADZUNA' &&
        job.externalId === 'sample-1' &&
        job.title === 'Software Engineer' &&
        job.company === 'Example Ltd' &&
        job.location === 'London' &&
        job.salaryMin === 50000 &&
        job.salaryMax === 70000 &&
        job.salaryEstimated === false &&
        job.salaryCurrency === null &&
        job.employmentType === 'permanent',
      ),
    ).toBe(true);
  });
  it('normalizes Arbeitnow HTML, entities, tags and unix dates', () => {
    const [job] = normalizeArbeitnow(fixture('arbeitnow'));
    expect(job?.description === 'Build APIs & systems').toBe(true);
    expect(job?.remote).toBe(true);
    expect(JSON.stringify(job?.tags) === JSON.stringify(['Node.js', 'Full-time'])).toBe(true);
    expect(job?.postedAt).not.toBeNull();
  });
  it('skips RemoteOK notice and maps feed job fields', () => {
    const [job] = normalizeRemoteOk(fixture('remoteok'));
    expect(
      Boolean(
        job &&
        job.source === 'REMOTEOK' &&
        job.externalId === 'sample-remote' &&
        job.sourceName === 'Remote OK' &&
        job.remote === true &&
        job.description === 'Operate platforms',
      ),
    ).toBe(true);
  });
  it('treats invalid Adzuna salary bounds as missing and marks predicted pay', () => {
    const [job] = normalizeAdzuna({
      results: [
        {
          id: 'a',
          title: 'A',
          redirect_url: 'https://jobs.example/a',
          salary_min: 0,
          salary_max: -1,
          salary_is_predicted: 1,
        },
      ],
    });
    expect(job?.salaryMin === null && job.salaryMax === null && job.salaryEstimated).toBe(true);
  });
  it('treats invalid Arbeitnow salary bounds as missing', () => {
    const [job] = normalizeArbeitnow({
      data: [
        {
          slug: 'b',
          title: 'B',
          url: 'https://jobs.example/b',
          salary_min: -10,
          salary_max: '120',
        },
      ],
    });
    expect(job?.salaryMin === null && job.salaryMax === null && !job.salaryEstimated).toBe(true);
  });
  it('treats non-finite Remote OK salary as missing and retains its positive bound', () => {
    const [job] = normalizeRemoteOk([
      { legal: 'notice' },
      {
        id: 'r',
        position: 'C',
        url: 'https://jobs.example/c',
        salary_min: Number.NaN,
        salary_max: 90000,
      },
    ]);
    expect(job?.salaryMin === null && job.salaryMax === 90000 && !job.salaryEstimated).toBe(true);
  });
  it('strips scripts, tags and controls, decodes entities and caps descriptions', () => {
    expect(plainText('<script>alert(1)</script><p>A&nbsp;&amp; B&#33;</p>') === 'A & B!').toBe(
      true,
    );
    expect(plainText('x'.repeat(6000))).toHaveLength(5000);
  });
  it.each(['javascript:alert(1)', 'data:text/html,hello', 'not a url'])(
    'drops invalid URL %s and missing titles',
    (url) => {
      expect(normalizeJob('REMOTEOK', { id: '1', position: 'Engineer', url })).toBeNull();
      expect(
        normalizeJob('REMOTEOK', { id: '2', position: '', url: 'https://example.test' }),
      ).toBeNull();
    },
  );
});
