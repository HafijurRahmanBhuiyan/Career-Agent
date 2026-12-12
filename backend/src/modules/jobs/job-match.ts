import type { JobMatch, JobProfile, NormalizedJob } from './job.types';

const ALIASES = [
  ['js', 'javascript'],
  ['ts', 'typescript'],
  ['node', 'node.js', 'nodejs'],
  ['reactjs', 'react'],
  ['postgres', 'postgresql'],
  ['k8s', 'kubernetes'],
];
const STOP = new Set([
  'a',
  'an',
  'and',
  'as',
  'at',
  'by',
  'for',
  'from',
  'in',
  'of',
  'on',
  'or',
  'the',
  'to',
  'with',
  'senior',
  'junior',
  'lead',
]);
const normalize = (s: string) => s.normalize('NFKC').toLocaleLowerCase();
function aliasValues(skill: string): string[] {
  const n = normalize(skill);
  return [...new Set([n, ...ALIASES.filter((group) => group.includes(n)).flat()])];
}
function containsPhrase(haystack: string, phrase: string): boolean {
  const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
  return new RegExp(`(^|[^\\p{L}\\p{N}_])${escaped}($|[^\\p{L}\\p{N}_])`, 'iu').test(haystack);
}
function shortSkillMatch(skill: string, job: NormalizedJob): boolean {
  if (!['c', 'r', 'go'].includes(normalize(skill))) return false;
  if (job.tags.some((tag) => normalize(tag).trim() === normalize(skill))) return true;
  const capitalized = normalize(skill) === 'go' ? 'Go' : normalize(skill).toUpperCase();
  return new RegExp(`(^|[^\\p{L}\\p{N}_])${capitalized}($|[^\\p{L}\\p{N}_])`, 'u').test(
    `${job.title} ${job.description}`,
  );
}
function tokens(s: string): Set<string> {
  return new Set(
    normalize(s)
      .split(/[^\p{L}\p{N}+#.]+/u)
      .filter((x) => x && !STOP.has(x)),
  );
}
export function matchJob(profile: JobProfile, job: NormalizedJob): JobMatch {
  if (!profile.skills.length && !profile.headline.trim())
    return {
      score: null,
      matchedSkills: [],
      reasons: ['Add skills and a title to your profile to see matches'],
    };
  const searchable = normalize(`${job.title} ${job.tags.join(' ')} ${job.description}`);
  const matchedSkills = profile.skills.filter((skill) => {
    if (['c', 'r', 'go'].includes(normalize(skill))) return shortSkillMatch(skill, job);
    return aliasValues(skill).some((alias) => containsPhrase(searchable, alias));
  });
  const reasons: string[] = [];
  if (matchedSkills.length)
    reasons.push(
      `Matches ${matchedSkills.length} of your skills: ${matchedSkills.slice(0, 6).join(', ')}`,
    );
  const headlineTokens = tokens(profile.headline),
    titleTokens = tokens(job.title);
  const overlap = headlineTokens.size
    ? [...headlineTokens].filter((t) => titleTokens.has(t)).length / headlineTokens.size
    : 0;
  if (overlap > 0) reasons.push('The job title aligns with your profile headline');
  const remoteCredit = job.remote === true;
  const loc = normalize(profile.location.trim());
  const locationParts = loc
    .split(/[,;]/)
    .map((part) => part.trim())
    .filter(Boolean);
  const locationCredit =
    remoteCredit || locationParts.some((part) => normalize(job.location).includes(part));
  if (remoteCredit) reasons.push('Remote role');
  else if (locationCredit) reasons.push('Matches your location');
  const skillPart = profile.skills.length ? Math.min(6, matchedSkills.length) / 6 : 0;
  const score = Math.round(60 * skillPart + 30 * overlap + 10 * Number(locationCredit));
  return { score, matchedSkills, reasons };
}
export function buildProfileSearchTerms(profile: JobProfile): {
  headline: string;
  skills: string[];
  keywords: string[];
} {
  const headlineTokens = [...tokens(profile.headline)];
  const skills = profile.skills
    .slice(0, 5)
    .map((skill) => skill.trim())
    .filter(Boolean);
  const keywords = [...new Set([...headlineTokens, ...skills].map(normalize))];
  return { headline: profile.headline.trim(), skills, keywords };
}

export function deduplicateJobs(jobs: NormalizedJob[]): NormalizedJob[] {
  const unique = new Map<string, NormalizedJob>();
  for (const job of jobs) {
    const key = [job.title, job.company, job.location]
      .map((part) => part.normalize('NFKC').trim().replace(/\s+/g, ' ').toLocaleLowerCase())
      .join('|');
    if (!unique.has(key)) unique.set(key, job);
  }
  return [...unique.values()];
}
