import { apiFetch, apiDownload } from './client.js';
import { fromApi, toApi } from './profile.js';

const HIDDEN_TO_VIEW = { summary: 'summary', education: 'edu', experience: 'exp', projects: 'proj', skills: 'skills', certifications: 'cert', activities: 'act', achievements: 'ach', languages: 'langs', publications: 'pub', references: 'ref' };
const BACKGROUND_TO_VIEW = { STUDENT: 'student', PROFESSIONAL: 'pro', RESEARCH: 'research' };
const BACKGROUND_TO_API = { student: 'STUDENT', pro: 'PROFESSIONAL', research: 'RESEARCH' };

export function cvFromApi(response) {
  const cv = response?.cv ?? {};
  const profile = { ...cv.content, background: cv.background, hiddenSections: cv.hiddenSections };
  const view = fromApi({ profile });
  for (const key of ['edu', 'exp', 'proj', 'cert', 'act', 'pub']) {
    view[key] = view[key].map((entry, index) => ({ ...entry, id: entry.id ?? `${cv.id}-${key}-${index}` }));
  }
  view.hide = Object.fromEntries((cv.hiddenSections ?? []).map((key) => [HIDDEN_TO_VIEW[key], true]).filter(([key]) => key));
  view.bg = BACKGROUND_TO_VIEW[cv.background] || 'student';
  return { ...view, targetJob: cv.targetJob ?? '', cv: { id: cv.id, title: cv.title, templateKey: cv.templateKey }, version: response?.version ?? 1 };
}

export function cvToApi(data, version) {
  const profile = toApi(data, version);
  const content = { ...profile };
  delete content.version;
  delete content.background;
  delete content.hiddenSections;
  return {
    version,
    title: data.cv.title,
    background: BACKGROUND_TO_API[data.bg] || 'STUDENT',
    hiddenSections: Object.entries(HIDDEN_TO_VIEW).filter(([, view]) => data.hide?.[view] === true).map(([key]) => key),
    targetJob: data.targetJob ?? '',
    content,
  };
}

export const cvApi = {
  list: () => apiFetch('/cvs'),
  get: (id) => apiFetch(`/cvs/${encodeURIComponent(id)}`),
  create: (title) => apiFetch('/cvs', { method: 'POST', body: { title } }),
  duplicate: (id) => apiFetch(`/cvs/${encodeURIComponent(id)}/duplicate`, { method: 'POST' }),
  refresh: (id, version) => apiFetch(`/cvs/${encodeURIComponent(id)}/refresh-from-profile`, { method: 'POST', body: { version } }),
  suggest: (id, mode) => apiFetch(`/cvs/${encodeURIComponent(id)}/ai-suggestions`, { method: 'POST', body: { mode } }),
  replace: (id, body, options = {}) => apiFetch(`/cvs/${encodeURIComponent(id)}`, { method: 'PUT', body, ...options }),
  remove: (id) => apiFetch(`/cvs/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  download: (id) => apiDownload(`/cvs/${encodeURIComponent(id)}/pdf`),
};
