import { describe, expect, it, vi } from 'vitest';
import { labelFor, applySuggestions } from './cvAi.js';

vi.mock('./client.js', () => ({
  apiFetch: vi.fn(async (...args) => args),
  apiDownload: vi.fn(),
}));

describe('CV AI suggestion helpers', () => {
  it('labels supported paths for review', () => {
    expect(labelFor('summary')).toBe('Summary');
    expect(labelFor('headline')).toBe('Headline');
    expect(labelFor('skills')).toBe('Skills order');
    expect(labelFor('experience.1.description')).toBe('Experience 2: description');
    expect(labelFor('projects.0.description')).toBe('Project 1: description');
  });

  it('applies accepted suggestions, skips stale and unknown paths, and leaves input unchanged', () => {
    const data = {
      summary: 'Old summary', title: 'Engineer', skills: ['JS', 'SQL'],
      exp: [{ desc: 'Old experience' }], proj: [{ desc: 'Old project' }], act: [],
    };
    const before = structuredClone(data);
    const result = applySuggestions(data, [
      { path: 'summary', before: 'Old summary', after: 'New summary' },
      { path: 'headline', before: 'Engineer', after: 'Senior Engineer' },
      { path: 'experience.0.description', before: 'Changed elsewhere', after: 'Ignored' },
      { path: 'projects.0.description', before: 'Old project', after: 'New project' },
      { path: 'unknown.path', before: '', after: 'Ignored' },
    ]);
    expect(result).toMatchObject({ applied: 3, stale: 1 });
    expect(result.next).toMatchObject({ summary: 'New summary', title: 'Senior Engineer', proj: [{ desc: 'New project' }] });
    expect(data).toEqual(before);
  });

  it('applies a skills reorder and reports stale skills without mutating arrays', () => {
    const data = { skills: ['JS', 'SQL'], summary: '', title: '', exp: [], proj: [], act: [] };
    const result = applySuggestions(data, [{ path: 'skills', before: ['JS', 'SQL'], after: ['SQL', 'JS'] }]);
    expect(result.next.skills).toEqual(['SQL', 'JS']);
    expect(result.applied).toBe(1);
    expect(data.skills).toEqual(['JS', 'SQL']);
    expect(applySuggestions({ ...data, skills: ['Go', 'SQL'] }, [{ path: 'skills', before: ['JS', 'SQL'], after: ['SQL', 'JS'] }]).stale).toBe(1);
  });

  it('sends the selected CV and mode as the suggestion request body', async () => {
    const { cvApi } = await import('./cv.js');
    const result = await cvApi.suggest('cv/id', 'TAILOR');
    expect(result).toEqual(['/cvs/cv%2Fid/ai-suggestions', { method: 'POST', body: { mode: 'TAILOR' } }]);
  });
});
