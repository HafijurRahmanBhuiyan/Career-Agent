const { mkdirSync, writeFileSync } = require('node:fs');
const { join, resolve } = require('node:path');
const { renderCvPdf } = require('../dist/modules/cv/pdf/renderer.js');

const outputDir = resolve(__dirname, '../tmp');
mkdirSync(outputDir, { recursive: true });

function sample(title, background, content, overrides = {}) {
  return {
    id: '00000000-0000-7000-8000-000000000001',
    userId: '00000000-0000-7000-8000-000000000002',
    title,
    background,
    templateKey: 'classic',
    hiddenSections: [],
    targetJob: '',
    content,
    version: 1,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

const base = {
  fullName: 'Ada Lovelace',
  headline: 'Software Engineer',
  contactEmail: 'ada@example.com',
  phone: '+1 555 0100',
  location: 'London, UK',
  linkedinUrl: 'linkedin.com/in/ada',
  githubUrl: 'github.com/ada',
  summary: 'Engineer with experience building reliable software and clear documentation.',
  achievements: 'Delivered a production analytics platform.',
  referencesText: '',
  skills: ['TypeScript', 'PostgreSQL', 'Systems design'],
  languages: ['English'],
  education: [
    {
      level: 'BACHELOR',
      degree: 'BSc',
      major: 'Mathematics',
      institute: 'University of London',
      passingYear: 1843,
      resultScale: 'CGPA_4',
      resultValue: '3.9',
      thesis: 'On analytical engines',
    },
  ],
  experience: [
    {
      role: 'Software Engineer',
      company: 'Engines Ltd',
      employmentType: 'FULL_TIME',
      location: 'London',
      startMonth: '1841-01',
      endMonth: null,
      isCurrent: true,
      description: 'Designed reliable tools.\nWorked with research teams.',
    },
  ],
  projects: [
    {
      name: 'Analytical Engine',
      techStack: 'TypeScript',
      url: 'example.com/engine',
      description: 'Built a model and documented its behavior.',
    },
  ],
  certifications: [{ name: 'Systems Design', issuer: 'Engineering Guild', year: '1842' }],
  activities: [],
  publications: [],
};

const professional = {
  ...base,
  fullName: 'আদা Lovelace',
  headline: 'Software Engineer | Bengali and English',
  summary: 'প্রযুক্তি দিয়ে মানুষের কাজ সহজ করি। I build useful and reliable software.',
  experience: [
    {
      ...base.experience[0],
      company: 'Bengal Systems',
      employmentType: 'INTERNSHIP',
      description: 'সহজ ব্যবহারযোগ্য সফটওয়্যার তৈরি করেছি।\nBuilt dependable services for customers.',
    },
  ],
};

const long = {
  ...base,
  fullName: 'আদা Lovelace — Long CV',
  experience: Array.from({ length: 12 }, (_, index) => ({
    role: `Research Engineer ${index + 1}`,
    company: `Analytical Systems Group ${index + 1}`,
    employmentType: index % 2 ? 'FULL_TIME' : 'INTERNSHIP',
    location: 'London and Dhaka',
    startMonth: `20${10 + index}-01`,
    endMonth: `20${11 + index}-12`,
    isCurrent: false,
    description:
      'সহযোগিতায় জটিল সমস্যার সমাধান করেছি এবং ব্যবহারকারীদের জন্য পরিষ্কার নথি তৈরি করেছি। Built and maintained reliable systems with measurable impact across multiple teams. '.repeat(
        7,
      ),
  })),
};

async function write(name, cv) {
  const path = join(outputDir, name);
  writeFileSync(path, await renderCvPdf(cv));
  process.stdout.write(`${path}\n`);
}

Promise.all([
  write('student-english.pdf', sample('English Student CV', 'STUDENT', base)),
  write(
    'professional-bengali.pdf',
    sample('Bengali Professional CV', 'PROFESSIONAL', professional),
  ),
  write('long-multipage.pdf', sample('Long Multi-page CV', 'PROFESSIONAL', long)),
]).catch((error) => {
  process.stderr.write(`${error.stack || error}\n`);
  process.exitCode = 1;
});
