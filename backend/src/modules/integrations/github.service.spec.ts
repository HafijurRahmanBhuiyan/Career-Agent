import { ApiErrorCode } from '../../common/error-codes';
import { GithubService } from './github.service';

describe('GithubService configuration guard', () => {
  it('reports an unconfigured integration without creating OAuth state', async () => {
    const state = { create: jest.fn() };
    const service = new GithubService(
      { githubClientId: undefined, githubClientSecret: undefined } as never,
      state as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const error = await service.connect('user-id').catch((value: unknown) => value);
    expect(error).toMatchObject({ code: ApiErrorCode.INTEGRATION_NOT_CONFIGURED });
    expect((error as { getStatus: () => number }).getStatus()).toBe(422);
    expect(state.create).not.toHaveBeenCalled();
  });
});
