export type JobSource = 'ADZUNA' | 'ARBEITNOW' | 'REMOTEOK';
export type JobTrackingStatus = 'SAVED' | 'APPLIED' | 'INTERVIEW' | 'OFFER' | 'REJECTED';
export type JobSourceStatus = 'OK' | 'NOT_CONFIGURED' | 'TIMEOUT' | 'RATE_LIMITED' | 'UNAVAILABLE';

export interface NormalizedJob {
  source: JobSource;
  externalId: string;
  title: string;
  company: string;
  location: string;
  remote: boolean | null;
  url: string;
  description: string;
  tags: string[];
  salaryMin: number | null;
  salaryMax: number | null;
  salaryEstimated: boolean;
  salaryCurrency: string | null;
  employmentType: string | null;
  postedAt: string | null;
  sourceName: string;
  attributionUrl: string;
}
export interface JobProfile {
  headline: string;
  location: string;
  skills: string[];
  background?: string;
}
export interface JobMatch {
  score: number | null;
  matchedSkills: string[];
  reasons: string[];
}
export interface SearchParams {
  q: string;
  queryMode?: 'EXPLICIT' | 'PROFILE';
  profileHeadline?: string;
  profileSkills?: string[];
  profileKeywords?: string[];
  location: string;
  remoteOnly: boolean;
  sources: JobSource[];
  country: string;
  salaryMin?: number;
  sort: 'match' | 'date';
}
