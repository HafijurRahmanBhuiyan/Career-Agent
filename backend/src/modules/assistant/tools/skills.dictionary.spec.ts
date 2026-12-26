import { extractSkills, skillGap, SKILL_DICTIONARY } from './skills.dictionary';

describe('assistant skill dictionary', () => {
  it('includes at least 300 categorized entries and recognizes aliases and special language names', () => {
    expect(SKILL_DICTIONARY.length).toBeGreaterThanOrEqual(300);
    expect(SKILL_DICTIONARY.every((entry) => entry.category && Array.isArray(entry.aliases))).toBe(
      true,
    );
    expect(extractSkills('NodeJS, C++, C#, .NET, Bengali, Microsoft Excel, PowerBI')).toEqual(
      expect.arrayContaining([
        'Node.js',
        'C++',
        'C#',
        '.NET',
        'Bengali',
        'Microsoft Excel',
        'Power BI',
      ]),
    );
  });

  it('matches whole skill phrases without short-name false positives and calculates coverage', () => {
    expect(extractSkills('Reactively designed a JavaScript tool')).toEqual(['JavaScript']);
    expect(extractSkills('car')).not.toContain('R');
    expect(skillGap(['Python', 'Excel'], 'Python, SQL and Power BI')).toMatchObject({
      required: ['Python', 'SQL', 'Power BI'],
      matched: ['Python'],
      missing: ['SQL', 'Power BI'],
      coverage: 33,
    });
  });
});
