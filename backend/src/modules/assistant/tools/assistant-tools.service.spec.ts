import { AssistantToolsService } from './assistant-tools.service';

describe('AssistantToolsService', () => {
  const profileValue = {
    profile: {
      fullName: 'PRIVATE_NAME_MARKER',
      headline: 'Backend engineer',
      background: 'PROFESSIONAL',
      contactEmail: 'private@example.test',
      phone: '+1 555 123 4567',
      location: 'Private address',
      linkedinUrl: 'https://private.example/link',
      githubUrl: 'https://private.example/code',
      referencesText: 'PRIVATE_REFERENCE_MARKER',
      summary: 'PRIVATE_NAME_MARKER builds APIs.',
      achievements: '',
      skills: ['TypeScript'],
      languages: [],
      education: [],
      experience: [],
      projects: [],
      certifications: [],
      activities: [],
      publications: [],
    },
  };

  it('catalogs every strict read-only tool and rejects unknown argument keys', async () => {
    const profile = { getProfile: jest.fn().mockResolvedValue(profileValue) };
    const prisma = {
      assistantSettings: { findUnique: jest.fn().mockResolvedValue({ careerGoal: null }) },
    };
    const service = new AssistantToolsService(
      prisma as never,
      profile as never,
      {} as never,
      {} as never,
      {} as never,
      { assistantToolOutputChars: 4000 } as never,
      {} as never,
    );
    expect(service.catalog().map((tool) => tool.name)).toEqual(
      expect.arrayContaining([
        'get_profile',
        'list_cvs',
        'get_cv',
        'search_jobs',
        'list_saved_jobs',
        'get_job',
        'skill_gap',
        'list_repo_analyses',
        'get_repo_analysis',
        'list_inbox',
        'list_linkedin_drafts',
        'search_my_data',
      ]),
    );
    expect(
      await service.run('user-id', 'get_profile', { unexpected: true }, { seenJobs: new Map() }),
    ).toEqual({ error: 'INVALID_ARGUMENTS' });
    expect(profile.getProfile).not.toHaveBeenCalled();
  });

  it('returns a profile whitelist and scrubs contact, identity, link and reference markers', async () => {
    const profile = { getProfile: jest.fn().mockResolvedValue(profileValue) };
    const prisma = {
      assistantSettings: {
        findUnique: jest.fn().mockResolvedValue({ careerGoal: 'Backend roles' }),
      },
    };
    const service = new AssistantToolsService(
      prisma as never,
      profile as never,
      {} as never,
      {} as never,
      {} as never,
      { assistantToolOutputChars: 4000 } as never,
      {} as never,
    );
    const output = JSON.stringify(
      await service.run('user-id', 'get_profile', {}, { seenJobs: new Map() }),
    );
    for (const marker of [
      'PRIVATE_NAME_MARKER',
      'private@example.test',
      '+1 555 123 4567',
      'Private address',
      'private.example',
      'PRIVATE_REFERENCE_MARKER',
    ])
      expect(output).not.toContain(marker);
    expect(output).toContain('Backend engineer');
    expect(output).toContain('TypeScript');
    expect(output).toContain('Backend roles');
  });

  it('caps list results at a whole item boundary and marks them truncated', async () => {
    const cvs = {
      list: jest.fn().mockResolvedValue({
        items: Array.from({ length: 20 }, (_, index) => ({
          id: `id-${index}`,
          title: `title-${index}-${'x'.repeat(100)}`,
          background: 'PROFESSIONAL',
          updatedAt: new Date(),
        })),
      }),
    };
    const profile = { getProfile: jest.fn().mockResolvedValue(profileValue) };
    const service = new AssistantToolsService(
      {} as never,
      profile as never,
      cvs as never,
      {} as never,
      {} as never,
      { assistantToolOutputChars: 500 } as never,
      {} as never,
    );
    const result = (await service.run('user-id', 'list_cvs', {}, { seenJobs: new Map() })) as {
      items: unknown[];
      truncated: boolean;
    };
    expect(result).toMatchObject({ truncated: true });
    expect(result.items.length).toBeGreaterThan(0);
    expect(JSON.stringify(result).length).toBeLessThanOrEqual(500);
  });
});
