// Pure adapter between the Career Profile API shape and the frontend shape.
// The frontend keeps its existing `D` object and human-readable labels.

import { D } from '../lib/constants.js';

const BACKGROUND_TO_API = { student: 'STUDENT', pro: 'PROFESSIONAL', research: 'RESEARCH' };
const BACKGROUND_FROM_API = { STUDENT: 'student', PROFESSIONAL: 'pro', RESEARCH: 'research' };

const LEVEL_TO_API = {
  SSC: 'SSC',
  'O Level': 'O_LEVEL',
  HSC: 'HSC',
  'A Level': 'A_LEVEL',
  Diploma: 'DIPLOMA',
  Bachelor: 'BACHELOR',
  Master: 'MASTER',
  'MBA / EMBA': 'MBA',
  PhD: 'PHD',
};
const LEVEL_FROM_API = Object.fromEntries(
  Object.entries(LEVEL_TO_API).map(([label, value]) => [value, label]),
);

const SCALE_TO_API = {
  'CGPA /4.00': 'CGPA_4',
  'CGPA /5.00': 'CGPA_5',
  Percentage: 'PERCENTAGE',
  'Class / Division': 'CLASS_DIVISION',
};
const SCALE_FROM_API = Object.fromEntries(
  Object.entries(SCALE_TO_API).map(([label, value]) => [value, label]),
);

const EMPLOYMENT_TO_API = {
  'Full-time': 'FULL_TIME',
  'Part-time': 'PART_TIME',
  Internship: 'INTERNSHIP',
  Freelance: 'FREELANCE',
  Contract: 'CONTRACT',
};
const EMPLOYMENT_FROM_API = Object.fromEntries(
  Object.entries(EMPLOYMENT_TO_API).map(([label, value]) => [value, label]),
);

const HIDDEN_TO_API = {
  summary: 'summary',
  edu: 'education',
  exp: 'experience',
  proj: 'projects',
  skills: 'skills',
  cert: 'certifications',
  act: 'activities',
  ach: 'achievements',
  langs: 'languages',
  pub: 'publications',
  ref: 'references',
};
const HIDDEN_FROM_API = Object.fromEntries(
  Object.entries(HIDDEN_TO_API).map(([frontend, api]) => [api, frontend]),
);

const BOARD_LEVELS = new Set(['SSC', 'O Level', 'HSC', 'A Level']);

function toText(value) {
  return value ?? '';
}

function passingYearToApi(value) {
  const text = String(value ?? '').trim();
  if (!/^\d{4}$/.test(text)) return null;
  return Number(text);
}

function passingYearFromApi(value) {
  return typeof value === 'number' ? String(value) : '';
}

function scaleToApi(level, scale) {
  if (BOARD_LEVELS.has(level)) return null;
  return SCALE_TO_API[scale] || 'CGPA_4';
}

function monthToApi(value) {
  return value ? value : null;
}

function monthFromApi(value) {
  return value ?? '';
}

function normalizeUrl(value) {
  const trimmed = toText(value).trim();
  if (trimmed !== '' && !/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return trimmed;
}

export function fromApi(response) {
  const profile = response?.profile ?? {};
  const hiddenSections = Array.isArray(profile.hiddenSections) ? profile.hiddenSections : [];
  const hide = {};
  for (const section of hiddenSections) {
    const key = HIDDEN_FROM_API[section];
    if (key) hide[key] = true;
  }

  return {
    ...D,
    bg: BACKGROUND_FROM_API[profile.background] || D.bg,
    name: toText(profile.fullName),
    title: toText(profile.headline),
    email: toText(profile.contactEmail),
    phone: toText(profile.phone),
    loc: toText(profile.location),
    linkedin: toText(profile.linkedinUrl),
    github: toText(profile.githubUrl),
    summary: toText(profile.summary),
    skills: [...(profile.skills ?? [])],
    langs: [...(profile.languages ?? [])],
    edu: (profile.education ?? []).map((entry) => ({
      id: entry.id,
      level: LEVEL_FROM_API[entry.level] || 'Bachelor',
      inst: toText(entry.institute),
      deg: toText(entry.degree),
      major: toText(entry.major),
      year: passingYearFromApi(entry.passingYear),
      scale: entry.resultScale ? SCALE_FROM_API[entry.resultScale] : undefined,
      res: toText(entry.resultValue),
      thesis: toText(entry.thesis),
    })),
    exp: (profile.experience ?? []).map((entry) => ({
      id: entry.id,
      co: toText(entry.company),
      role: toText(entry.role),
      type: EMPLOYMENT_FROM_API[entry.employmentType] || 'Full-time',
      loc: toText(entry.location),
      s: monthFromApi(entry.startMonth),
      en: monthFromApi(entry.endMonth),
      cur: entry.isCurrent === true,
      desc: toText(entry.description),
    })),
    proj: (profile.projects ?? []).map((entry) => ({
      id: entry.id,
      name: toText(entry.name),
      tech: toText(entry.techStack),
      link: toText(entry.url),
      desc: toText(entry.description),
    })),
    cert: (profile.certifications ?? []).map((entry) => ({
      id: entry.id,
      name: toText(entry.name),
      org: toText(entry.issuer),
      year: toText(entry.year),
    })),
    act: (profile.activities ?? []).map((entry) => ({
      id: entry.id,
      org: toText(entry.organisation),
      role: toText(entry.role),
      per: toText(entry.period),
      desc: toText(entry.description),
    })),
    pub: (profile.publications ?? []).map((entry) => ({
      id: entry.id,
      name: toText(entry.title),
      org: toText(entry.venue),
      year: toText(entry.year),
    })),
    ach: toText(profile.achievements),
    ref: toText(profile.referencesText),
    hide,
  };
}

export function toApi(data, version) {
  return {
    version,
    background: BACKGROUND_TO_API[data.bg] || 'STUDENT',
    fullName: toText(data.name),
    headline: toText(data.title),
    contactEmail: toText(data.email),
    phone: toText(data.phone),
    location: toText(data.loc),
    linkedinUrl: normalizeUrl(data.linkedin),
    githubUrl: normalizeUrl(data.github),
    summary: toText(data.summary),
    achievements: toText(data.ach),
    referencesText: toText(data.ref),
    hiddenSections: Object.entries(HIDDEN_TO_API)
      .filter(([key]) => data.hide?.[key] === true)
      .map(([, value]) => value),
    skills: [...(data.skills ?? [])],
    languages: [...(data.langs ?? [])],
    education: (data.edu ?? []).map((entry) => ({
      level: LEVEL_TO_API[entry.level] || 'BACHELOR',
      institute: toText(entry.inst),
      degree: toText(entry.deg),
      major: toText(entry.major),
      passingYear: passingYearToApi(entry.year),
      resultScale: scaleToApi(entry.level, entry.scale),
      resultValue: toText(entry.res),
      thesis: toText(entry.thesis),
    })),
    experience: (data.exp ?? []).map((entry) => ({
      company: toText(entry.co),
      role: toText(entry.role),
      employmentType: EMPLOYMENT_TO_API[entry.type] || 'FULL_TIME',
      location: toText(entry.loc),
      startMonth: monthToApi(entry.s),
      endMonth: monthToApi(entry.en),
      isCurrent: entry.cur === true,
      description: toText(entry.desc),
    })),
    projects: (data.proj ?? []).map((entry) => ({
      name: toText(entry.name),
      techStack: toText(entry.tech),
      url: normalizeUrl(entry.link),
      description: toText(entry.desc),
    })),
    certifications: (data.cert ?? []).map((entry) => ({
      name: toText(entry.name),
      issuer: toText(entry.org),
      year: toText(entry.year),
    })),
    activities: (data.act ?? []).map((entry) => ({
      organisation: toText(entry.org),
      role: toText(entry.role),
      period: toText(entry.per),
      description: toText(entry.desc),
    })),
    publications: (data.pub ?? []).map((entry) => ({
      title: toText(entry.name),
      venue: toText(entry.org),
      year: toText(entry.year),
    })),
  };
}
