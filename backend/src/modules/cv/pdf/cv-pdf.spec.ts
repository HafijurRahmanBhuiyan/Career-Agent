import type { Cv } from '../../../generated/prisma/client';
import PDFDocument from 'pdfkit';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { safePdfFilename } from './filename';
import { formatMonth, resultLabel, sectionsForCv } from './layout';
import { RenderConcurrencyLimiter } from './render-concurrency-limiter';
import { layoutMixed, renderCvPdf, toUnit } from './renderer';
import type { CvContent } from '../cv.mapper';

const baseContent: CvContent = {
  fullName: 'Ada Lovelace',
  headline: 'Engineer',
  contactEmail: 'ada@example.com',
  phone: '',
  location: 'London',
  linkedinUrl: '',
  githubUrl: '',
  summary: 'Analytical engine pioneer.',
  achievements: '',
  referencesText: '',
  skills: ['Math'],
  languages: ['English'],
  education: [
    {
      level: 'BACHELOR',
      degree: 'BSc',
      institute: 'University',
      passingYear: 1843,
      resultScale: 'CGPA_4',
      resultValue: '3.9',
    },
  ],
  experience: [
    {
      role: 'Engineer',
      company: 'Engines Ltd',
      startMonth: '1842-01',
      endMonth: null,
      isCurrent: true,
      description: 'Built engines',
    },
  ],
  projects: [{ name: 'Engine', techStack: 'Notes', description: 'Created a model' }],
  certifications: [],
  activities: [],
  publications: [],
};

function cv(overrides: Partial<Omit<Cv, 'content'>> & { content?: CvContent } = {}): Cv {
  return {
    id: '00000000-0000-7000-8000-000000000001',
    userId: '00000000-0000-7000-8000-000000000002',
    title: 'Ada CV',
    background: 'STUDENT',
    templateKey: 'classic',
    hiddenSections: [],
    targetJob: '',
    content: baseContent,
    version: 1,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as unknown as Cv;
}

async function pdfText(buffer: Buffer) {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const document = await pdfjs.getDocument({ data: new Uint8Array(buffer), useSystemFonts: true })
    .promise;
  const pages: string[] = [];
  const positions: Array<{ page: number; str: string; x: number; y: number; width: number }> = [];
  for (let page = 1; page <= document.numPages; page += 1) {
    const pdfPage = await document.getPage(page);
    const content = await pdfPage.getTextContent();
    pages.push(content.items.map((item) => ('str' in item ? item.str : '')).join(' '));
    const pageHeight = pdfPage.view[3] ?? 0;
    for (const item of content.items) {
      if ('str' in item && 'transform' in item) {
        const transform = item.transform as number[];
        positions.push({
          page,
          str: item.str,
          x: Number(transform[4] ?? 0),
          y: pageHeight - Number(transform[5] ?? 0),
          width: item.width,
        });
      }
    }
  }
  const metadata = await document.getMetadata();
  const info = metadata.info as { Title?: string; Author?: string; Producer?: string };
  return { text: pages.join('\n'), pages: pages.length, info, positions };
}

function layoutDocument(): PDFKit.PDFDocument {
  const doc = new PDFDocument({ size: 'A4' });
  const fontDir = join(__dirname, 'fonts');
  doc.registerFont('NotoRegular', readFileSync(join(fontDir, 'NotoSans-Regular.ttf')));
  doc.registerFont('NotoBold', readFileSync(join(fontDir, 'NotoSans-Bold.ttf')));
  doc.registerFont('NotoItalic', readFileSync(join(fontDir, 'NotoSans-Italic.ttf')));
  doc.registerFont('NotoBengali', readFileSync(join(fontDir, 'NotoSansBengali-Regular.ttf')));
  return doc;
}

describe('CV PDF helpers', () => {
  it('matches section order for each background and skips empty or hidden sections', () => {
    const content = {
      ...baseContent,
      publications: [{ title: 'Paper', venue: 'Journal', year: '2020' }],
    };
    expect(sectionsForCv('STUDENT', [], content)).toEqual([
      'summary',
      'education',
      'projects',
      'experience',
      'skills',
      'languages',
      'publications',
    ]);
    expect(sectionsForCv('PROFESSIONAL', ['education'], content)).toEqual([
      'summary',
      'experience',
      'skills',
      'projects',
      'languages',
      'publications',
    ]);
    expect(sectionsForCv('RESEARCH', [], content)).toEqual([
      'summary',
      'education',
      'publications',
      'experience',
      'projects',
      'skills',
      'languages',
    ]);
  });

  it('formats education results and experience months', () => {
    expect(resultLabel({ level: 'SSC', resultValue: '4.8' })).toBe('GPA 4.8/5.00');
    expect(resultLabel({ level: 'MASTER', resultScale: 'CGPA_5', resultValue: '4.2' })).toBe(
      'CGPA 4.2/5.00',
    );
    expect(resultLabel({ resultScale: 'PERCENTAGE', resultValue: '82' })).toBe('82%');
    expect(resultLabel({ resultValue: 'Honours' })).toBe('Honours');
    expect(formatMonth('2024-03')).toBe('Mar 2024');
    expect(formatMonth('2024-13')).toBe('');
  });

  it('sanitizes ASCII, unicode, empty, and very long filenames', () => {
    expect(safePdfFilename('A "quote"/name')).toMatchObject({ filename: 'A quote name.pdf' });
    expect(safePdfFilename('বাংলা').filenameStar).toContain('%');
    expect(safePdfFilename('বাংলা').filename).toMatch(/^[\x20-\x7E]+$/);
    expect(safePdfFilename('   ')).toMatchObject({ filename: 'cv.pdf' });
    expect(safePdfFilename('Bad\u0000Title').filename).not.toContain('\u0000');
    expect(safePdfFilename('x'.repeat(400)).filename.length).toBeLessThanOrEqual(124);
  });

  it('creates extractable text in the requested order, with metadata and hidden sections omitted', async () => {
    const buffer = await renderCvPdf(cv({ hiddenSections: ['education'] }));
    expect(buffer.subarray(0, 5).toString()).toBe('%PDF-');
    const extracted = await pdfText(buffer);
    expect(extracted.text).toContain('Ada Lovelace');
    expect(extracted.text).not.toContain('University');
    expect(extracted.text).not.toMatch(/undefined|null/);
    expect(extracted.info.Title).toBe('Ada CV');
    expect(extracted.info.Author).toBe('Ada Lovelace');
    expect(extracted.info.Producer).toBe('Career Agent');
    const ordered = ['CAREER OBJECTIVE', 'PROJECTS', 'WORK EXPERIENCE', 'SKILLS'];
    expect(ordered.map((heading) => extracted.text.indexOf(heading))).toEqual(
      [...ordered].map((heading) => extracted.text.indexOf(heading)).sort((a, b) => a - b),
    );
  });

  it('renders the preview section order for student, professional, and research backgrounds', async () => {
    const cases = [
      [
        'STUDENT',
        [
          'Career Objective',
          'Education',
          'Projects',
          'Work Experience',
          'Skills',
          'Languages',
          'Publications',
        ],
      ],
      [
        'PROFESSIONAL',
        [
          'Summary',
          'Work Experience',
          'Skills',
          'Projects',
          'Education',
          'Languages',
          'Publications',
        ],
      ],
      [
        'RESEARCH',
        [
          'Summary',
          'Education',
          'Publications',
          'Work Experience',
          'Projects',
          'Skills',
          'Languages',
        ],
      ],
    ] as const;
    for (const [background, headings] of cases) {
      const content = {
        ...baseContent,
        publications: [{ title: 'Paper', venue: 'Journal', year: '2020' }],
      };
      const extracted = await pdfText(await renderCvPdf(cv({ background, content })));
      const positions = headings.map((heading) => extracted.text.indexOf(heading.toUpperCase()));
      expect(headings.filter((_, index) => (positions[index] ?? -1) < 0)).toEqual([]);
      expect(positions).toEqual([...positions].sort((left, right) => left - right));
    }
  });

  it('flows long text over pages and renders Bengali text without throwing', async () => {
    const long = {
      ...baseContent,
      summary: 'Long summary line. '.repeat(900),
      fullName: 'আদা Lovelace',
    };
    const result = await pdfText(await renderCvPdf(cv({ content: long })));
    expect(result.pages).toBeGreaterThan(1);
    expect(result.text).toContain('আদা');
  });

  it('keeps section headings and detail lines at the left margin and right items at the right margin', async () => {
    const content: CvContent = {
      ...baseContent,
      summary: 'A focused student.',
      education: [
        {
          level: 'BACHELOR',
          degree: 'BSc',
          major: 'Computing',
          institute: 'Example Institute',
          passingYear: 2022,
          resultScale: 'CGPA_4',
          resultValue: '3.8',
        },
      ],
      projects: [
        {
          name: 'Portfolio',
          techStack: 'TypeScript',
          url: 'portfolio.example/project',
          description: 'Built a useful tool.',
        },
      ],
      experience: [
        {
          role: 'Engineer',
          company: 'Example Co',
          employmentType: 'INTERNSHIP',
          location: 'Dhaka',
          startMonth: '2020-01',
          endMonth: null,
          isCurrent: true,
          description: 'Improved services.',
        },
      ],
      skills: ['TypeScript', 'PostgreSQL'],
    };
    const result = await pdfText(await renderCvPdf(cv({ content })));
    const left = 52;
    const right = 595.28 - 52;
    const closeToLeft = (value: number) => expect(value).toBeGreaterThanOrEqual(left - 1);
    const headingNames = ['CAREER OBJECTIVE', 'EDUCATION', 'PROJECTS', 'WORK EXPERIENCE', 'SKILLS'];
    for (const heading of headingNames) {
      const item = result.positions.find((entry) => entry.str === heading);
      expect(item).toBeDefined();
      expect(item!.x).toBeCloseTo(left, 0);
    }
    for (const detail of [
      'Example Institute | CGPA 3.8/4.00',
      'Internship | Dhaka',
      'portfolio.example/project',
      'TypeScript, PostgreSQL',
    ]) {
      const item = result.positions.find((entry) => entry.str === detail);
      expect(item).toBeDefined();
      expect(item!.x).toBeCloseTo(left, 0);
    }
    const bullet = result.positions.find((entry) => entry.str.includes('Improved services.'));
    expect(bullet).toBeDefined();
    expect(bullet!.x).toBeCloseTo(left + 10, 0);
    for (const rightItem of ['2022', 'Jan 2020 - Present']) {
      const item = result.positions.find((entry) => entry.str === rightItem);
      expect(item).toBeDefined();
      expect(item!.x + item!.width).toBeCloseTo(right, 0);
    }
    for (const item of result.positions) {
      closeToLeft(item.x);
      expect(item.x + item.width).toBeLessThanOrEqual(right + 2);
    }
  });

  it('keeps a short Bengali sentence and following English on one line', async () => {
    const summary = 'বাংলা ভাষা খুব সুন্দর। English words follow here.';
    const result = await pdfText(await renderCvPdf(cv({ content: { ...baseContent, summary } })));
    const bengaliWords = result.positions.filter((item) => /[\u0980-\u09FF\u0964]/u.test(item.str));
    expect(bengaliWords.length).toBeGreaterThan(0);
    const extractedBengali = bengaliWords
      .map((item) => item.str)
      .join(' ')
      .replace(/\s+/g, '');
    expect(extractedBengali).toContain('বাংলা');
    expect(extractedBengali).toContain('সুন্দর');
    expect(new Set(bengaliWords.map((item) => item.y)).size).toBe(1);
    const english = result.positions.find((item) =>
      item.str.includes('English words follow here.'),
    );
    expect(english).toBeDefined();
    expect(Math.abs(english!.y - bengaliWords[0]!.y)).toBeLessThanOrEqual(2);
  });

  it('uses Bengali font for Bengali punctuation and Latin font for attached commas', () => {
    const doc = layoutDocument();
    const word = toUnit(doc, 'ইঞ্জিনিয়ার,', 'regular', 10, 0);
    expect(word.pieces).toHaveLength(2);
    expect(word.pieces[0]).toMatchObject({ text: 'ইঞ্জিনিয়ার', font: 'NotoBengali' });
    expect(word.pieces[1]).toMatchObject({ text: ',', font: 'NotoRegular' });
    expect(toUnit(doc, '।', 'regular', 10, 0).pieces[0]).toMatchObject({
      text: '।',
      font: 'NotoBengali',
    });
    expect(layoutMixed(doc, 'ইঞ্জিনিয়ার, ঢাকা।', 'regular', 10, 400, 0)[0]?.units).toHaveLength(2);
  });

  it('wraps long URLs in summaries and bullets inside the right margin', async () => {
    const url = `https://${'a'.repeat(100)}.example/path`;
    const content = {
      ...baseContent,
      summary: `Summary link ${url}`,
      projects: [{ name: 'Long URL', techStack: '', url: '', description: url }],
    };
    const result = await pdfText(await renderCvPdf(cv({ content })));
    const right = 595.28 - 52;
    expect(result.positions.some((item) => item.str.includes('https://'))).toBe(true);
    for (const item of result.positions) {
      expect(item.x + item.width).toBeLessThanOrEqual(right + 2);
    }
  });

  it('paginates long mixed-script experience without stranded headings or margin drift', async () => {
    const content = {
      ...baseContent,
      experience: Array.from({ length: 12 }, (_, index) => ({
        role: `Research Engineer ${index + 1}`,
        company: `Systems Group ${index + 1}`,
        employmentType: 'FULL_TIME',
        location: 'Dhaka',
        startMonth: '2020-01',
        endMonth: '2021-01',
        isCurrent: false,
        description:
          'সহযোগিতায় জটিল সমস্যার সমাধান করেছি। Built dependable systems across research teams. '.repeat(
            12,
          ),
      })),
    };
    const result = await pdfText(await renderCvPdf(cv({ background: 'PROFESSIONAL', content })));
    expect(result.pages).toBeGreaterThan(1);
    const headingNames = new Set([
      'SUMMARY',
      'CAREER OBJECTIVE',
      'EDUCATION',
      'PROJECTS',
      'WORK EXPERIENCE',
      'SKILLS',
      'LANGUAGES',
      'CERTIFICATIONS',
      'ACTIVITIES',
      'ACHIEVEMENTS',
      'PUBLICATIONS',
      'REFERENCES',
    ]);
    const headings = result.positions.filter((item) => headingNames.has(item.str));
    expect(headings.length).toBeGreaterThan(0);
    for (const heading of headings) {
      expect(
        result.positions.some((item) => item.page === heading.page && item.y > heading.y),
      ).toBe(true);
    }
    const right = 595.28 - 52;
    for (const item of result.positions) {
      expect(item.x).toBeGreaterThanOrEqual(51);
      expect(item.x + item.width).toBeLessThanOrEqual(right + 2);
    }
  });

  it('humanizes employment types and education level fallback titles', async () => {
    const levels = [
      'SSC',
      'O_LEVEL',
      'HSC',
      'A_LEVEL',
      'DIPLOMA',
      'BACHELOR',
      'MASTER',
      'MBA',
      'PHD',
      'OTHER_LEVEL',
    ];
    const content = {
      ...baseContent,
      education: levels.map((level, index) => ({
        level,
        degree: '',
        major: '',
        institute: `School ${index}`,
        passingYear: 2000 + index,
      })),
      experience: [
        { ...baseContent.experience[0], employmentType: 'INTERNSHIP' },
        { ...baseContent.experience[0], employmentType: 'FULL_TIME' },
      ],
    };
    const result = await pdfText(await renderCvPdf(cv({ content })));
    expect(result.text).toContain('Internship');
    expect(result.text).toContain('Full-time');
    expect(result.text).not.toContain('INTERNSHIP');
    expect(result.text).not.toContain('FULL_TIME');
    for (const label of [
      'SSC',
      'O Level',
      'HSC',
      'A Level',
      'Diploma',
      'Bachelor',
      'Master',
      'MBA / EMBA',
      'PhD',
      'OTHER_LEVEL',
    ]) {
      expect(result.text).toContain(label);
    }
  });
});

describe('RenderConcurrencyLimiter', () => {
  it('bounds simultaneous renders and rejects a queued render after five seconds', async () => {
    jest.useFakeTimers();
    try {
      let finish!: () => void;
      const limiter = new RenderConcurrencyLimiter(1, 5000);
      const held = limiter.run(
        () =>
          new Promise<void>((resolve) => {
            finish = resolve;
          }),
      );
      await Promise.resolve();
      const waiting = limiter.run(() => Promise.resolve(undefined));
      const assertion = expect(waiting).rejects.toMatchObject({ code: 'SERVICE_UNAVAILABLE' });
      await jest.advanceTimersByTimeAsync(5000);
      await assertion;
      finish();
      await held;
    } finally {
      jest.useRealTimers();
    }
  });
});
