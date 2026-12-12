import { OAuthFlashService } from './oauth-flash.service';

describe('OAuthFlashService', () => {
  it('stores a short-lived flash and returns it once', async () => {
    const values = new Map<string, string>();
    const redis = {
      setWithTtl: jest.fn((key: string, value: string, ttl: number) => {
        expect(ttl).toBe(120);
        values.set(key, value);
        return Promise.resolve();
      }),
      getAndDelete: (key: string) => {
        const value = values.get(key) ?? null;
        values.delete(key);
        return Promise.resolve(value);
      },
    };
    const service = new OAuthFlashService(redis as never);
    await service.setGithub('user-a', { type: 'error', code: 'access_denied' });
    expect(await service.consumeGithub('user-a')).toEqual({ type: 'error', code: 'access_denied' });
    expect(await service.consumeGithub('user-a')).toBeNull();
  });
});
