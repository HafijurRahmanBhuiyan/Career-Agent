import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('react', async (importOriginal) => {
  const react = await importOriginal();
  return {
    ...react,
    useEffect: (effect) => effect(),
    useState: (initial) => [typeof initial === 'function' ? initial() : initial, vi.fn()],
    useCallback: (callback) => callback,
  };
});

vi.mock('../api/session.js', () => ({
  endSession: vi.fn(),
  loadSession: vi.fn().mockResolvedValue(null),
}));

describe('AuthProvider legacy storage cleanup', () => {
  beforeEach(() => {
    vi.resetModules();
  });

  it('removes career-agent:user on mount and ignores unavailable storage', async () => {
    const removeItem = vi.fn();
    vi.stubGlobal('localStorage', { removeItem });
    const { AuthProvider } = await import('./AuthContext.js');

    expect(() => AuthProvider({ children: null })).not.toThrow();
    expect(removeItem).toHaveBeenCalledWith('career-agent:user');

    vi.stubGlobal('localStorage', {
      removeItem: () => {
        throw new Error('storage unavailable');
      },
    });
    expect(() => AuthProvider({ children: null })).not.toThrow();
  });
});
