import {
  buildLinkedinAuthorizeUrl,
  buildPostUrl,
  fromLinkedInCommentary,
  LINKEDIN_SCOPES,
  linkedinIssuerMatches,
  linkedinHasPublishScope,
  linkedinScopesAreAllowed,
  LITTLE_RESERVED,
  normalizePostContent,
  parseLinkedinCallbackQuery,
  parseLinkedinScopes,
  postContentHash,
  providerErrorCode,
  toLinkedInCommentary,
  LINKEDIN_TRANSITIONS,
} from './linkedin.helpers';
import { LinkedInService } from './linkedin.service';

describe('LinkedIn pure helpers', () => {
  it('normalizes newlines and blank lines, rejects controls, and hashes normalized text', () => {
    expect(normalizePostContent('  Hello\r\n\r\n\r\nWorld  ')).toBe('Hello\n\nWorld');
    expect(() => normalizePostContent('bad\u0000text')).toThrow();
    expect(() => normalizePostContent('   ')).toThrow();
    expect(() => normalizePostContent('x'.repeat(3001))).toThrow();
    expect(postContentHash(normalizePostContent(' same\r\ntext '))).toBe(
      postContentHash('same\ntext'),
    );
  });

  it('escapes each documented little reserved character and round trips unicode text', () => {
    const original = `${LITTLE_RESERVED.join('')} 🙂 বাংলা\nhttps://example.com/a_(b) #hashtag @name`;
    expect(fromLinkedInCommentary(toLinkedInCommentary(original))).toBe(original);
    expect(toLinkedInCommentary('#hashtag @name')).toBe('{hashtag|\\#|hashtag} \\@name');
  });

  it('links only plain ASCII hashtag tokens and leaves C sharp, number, Bengali and URL text literal as specified', () => {
    const text = 'C# #1 #Career, (#build_in_public)! বাংলা #বাংলা https://example.test/#inside';
    const encoded = toLinkedInCommentary(text);
    expect(encoded).toContain('C\\#');
    expect(encoded).toContain('{hashtag|\\#|1}');
    expect(encoded).toContain('{hashtag|\\#|Career}');
    expect(encoded).toContain('{hashtag|\\#|build\\_in\\_public}');
    expect(encoded).toContain('\\#বাংলা');
    expect(encoded).toContain('https://example.test/\\#inside');
    expect(fromLinkedInCommentary(encoded)).toBe(text);
  });

  it('builds post URLs only for post URNs', () => {
    expect(buildPostUrl('urn:li:share:123456')).toBe(
      'https://www.linkedin.com/feed/update/urn:li:share:123456/',
    );
    expect(buildPostUrl('urn:li:organization:12')).toBeNull();
    expect(buildPostUrl(null)).toBeNull();
  });

  it('builds the exact authorization parameters with the approved scope list', () => {
    const url = new URL(
      buildLinkedinAuthorizeUrl(
        'https://www.linkedin.com',
        'client',
        'https://web.example/api/callback',
        'state',
      ),
    );
    expect(url.origin + url.pathname).toBe('https://www.linkedin.com/oauth/v2/authorization');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: 'code',
      client_id: 'client',
      redirect_uri: 'https://web.example/api/callback',
      state: 'state',
      scope: LINKEDIN_SCOPES.join(' '),
    });
    expect(url.searchParams.has('code_challenge')).toBe(false);
  });

  it('parses only known callback values, handles issuer check, scopes and provider codes safely', () => {
    expect(
      parseLinkedinCallbackQuery(
        '?state=s&code=c&iss=https%3A%2F%2Fwww.linkedin.com&unrecognized=ignored',
      ),
    ).toEqual({ state: 's', code: 'c', iss: 'https://www.linkedin.com' });
    expect(parseLinkedinCallbackQuery('?code=c')).toBeNull();
    expect(linkedinIssuerMatches('https://www.linkedin.com')).toBe(true);
    expect(linkedinIssuerMatches('https://evil.example')).toBe(false);
    expect(linkedinHasPublishScope(parseLinkedinScopes('openid profile w_member_social'))).toBe(
      true,
    );
    expect(linkedinHasPublishScope(parseLinkedinScopes('openid profile'))).toBe(false);
    expect(linkedinScopesAreAllowed(parseLinkedinScopes('openid profile w_member_social'))).toBe(
      true,
    );
    expect(
      linkedinScopesAreAllowed(parseLinkedinScopes('openid profile w_member_social email')),
    ).toBe(false);
    expect(providerErrorCode({ code: 'NONEXISTENT_VERSION' })).toBe('NONEXISTENT_VERSION');
    expect(providerErrorCode({ code: 'has secret' })).toBeNull();
  });

  it('defines the allowed state transitions', () => {
    expect(LINKEDIN_TRANSITIONS.DRAFT).toEqual(['DRAFT', 'APPROVED']);
    expect(LINKEDIN_TRANSITIONS.APPROVED).toEqual(['DRAFT', 'PUBLISHING']);
    expect(LINKEDIN_TRANSITIONS.PUBLISHING).toEqual(['PUBLISHED', 'FAILED']);
    expect(LINKEDIN_TRANSITIONS.PUBLISHED).toEqual([]);
    expect(LINKEDIN_TRANSITIONS.FAILED).toEqual(['DRAFT', 'APPROVED']);
  });

  it('lazily sweeps stale publishing rows when listing posts', async () => {
    type SweepCall = {
      where: { userId: string; status: string; updatedAt: { lt: Date } };
      data: {
        status: string;
        approvedHash: null;
        errorCode: string;
        version: { increment: number };
      };
    };
    let sweepCall: SweepCall | undefined;
    const audit = { record: jest.fn().mockResolvedValue(undefined) };
    const prisma = {
      linkedInPost: {
        updateMany: jest.fn((call: SweepCall) => {
          sweepCall = call;
          return Promise.resolve({ count: 1 });
        }),
        findMany: jest
          .fn()
          .mockResolvedValueOnce([{ id: 'post-id' }])
          .mockResolvedValueOnce([]),
      },
    };
    const service = new LinkedInService(
      prisma as never,
      {} as never,
      {} as never,
      {} as never,
      audit as never,
      {} as never,
    );
    await expect(service.list('user-id')).resolves.toEqual({ items: [], maxPosts: 100 });
    if (!sweepCall) throw new Error('Expected publishing sweep');
    const call = sweepCall;
    expect(call.where.userId).toBe('user-id');
    expect(call.where.status).toBe('PUBLISHING');
    expect(call.where.updatedAt.lt).toBeInstanceOf(Date);
    expect(call.data).toEqual({
      status: 'FAILED',
      approvedHash: null,
      errorCode: 'PUBLISH_UNCERTAIN',
      version: { increment: 1 },
    });
    expect(audit.record).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'LINKEDIN_POST_PUBLISH_FAILED',
        metadata: { postId: 'post-id', errorCode: 'PUBLISH_UNCERTAIN' },
      }),
    );
  });
});
