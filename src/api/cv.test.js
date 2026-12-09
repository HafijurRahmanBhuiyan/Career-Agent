import { describe, expect, it } from 'vitest';
import { cvFromApi, cvToApi } from './cv.js';

const content = { fullName: 'Ada', headline: 'Engineer', contactEmail: 'ada@example.com', phone: '', location: '', linkedinUrl: '', githubUrl: '', summary: 'Summary', achievements: '', referencesText: '', skills: ['Math'], languages: [], education: [], experience: [], projects: [], certifications: [], activities: [], publications: [] };

describe('CV adapter', () => {
  it('maps stored CV fields to the existing preview shape and back without ids', () => {
    const data = cvFromApi({ version: 3, cv: { id: 'cv-1', title: 'Research CV', background: 'RESEARCH', templateKey: 'classic', hiddenSections: ['projects', 'references'], targetJob: 'Research role', content: { ...content, projects: [{ name: 'Model', techStack: 'Python', url: 'model.example', description: '' }] } } });
    expect(data).toMatchObject({ bg: 'research', hide: { proj: true, ref: true }, targetJob: 'Research role', cv: { id: 'cv-1', title: 'Research CV' }, proj: [{ name: 'Model', link: 'model.example' }] });
    const body = cvToApi(data, 3);
    expect(body).toMatchObject({ version: 3, title: 'Research CV', background: 'RESEARCH', hiddenSections: ['projects', 'references'], targetJob: 'Research role', content: { fullName: 'Ada' } });
    expect(Object.keys(body.content).sort()).toEqual(['fullName','headline','contactEmail','phone','location','linkedinUrl','githubUrl','summary','achievements','referencesText','skills','languages','education','experience','projects','certifications','activities','publications'].sort());
    expect(body.content.projects[0]).not.toHaveProperty('id');
  });
});
