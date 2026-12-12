import { OAuthStateService } from './oauth-state.service';

describe('OAuthStateService', () => {
  it('stores a hashed state with PKCE verifier and consumes it only once', async () => {
    const values = new Map<string, string>();
    const redis = {
      setWithTtl: jest.fn((key: string, value: string, ttl: number) => {
        expect(ttl).toBe(600);
        values.set(key, value);
        return Promise.resolve();
      }),
      getAndDelete: jest.fn((key: string) => {
        const value = values.get(key) ?? null;
        values.delete(key);
        return Promise.resolve(value);
      }),
    };
    const service = new OAuthStateService(redis as never);
    const created = await service.create('user-a', 'GITHUB', 600);
    const key = [...values.keys()][0] ?? '';
    const stored = JSON.parse(values.get(key) ?? '{}') as {
      userId: string;
      provider: string;
      codeVerifier: string;
    };
    expect(created.state.length >= 40).toBe(true);
    expect(!key.includes(created.state)).toBe(true);
    expect(stored.userId).toBe('user-a');
    expect(stored.provider).toBe('GITHUB');
    expect(stored.codeVerifier === created.codeVerifier).toBe(true);
    const consumed = await service.consume(created.state);
    expect(
      consumed?.userId === 'user-a' &&
        consumed.provider === 'GITHUB' &&
        consumed.codeVerifier === created.codeVerifier,
    ).toBe(true);
    expect(await service.consume(created.state)).toBeNull();
  });

  it('rejects an expired or unknown state', async () => {
    const service = new OAuthStateService({ getAndDelete: () => Promise.resolve(null) } as never);
    expect(await service.consume('expired-state')).toBeNull();
    expect(await service.consume('')).toBeNull();
  });
});
