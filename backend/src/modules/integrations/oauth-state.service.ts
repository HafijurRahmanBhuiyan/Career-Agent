import { createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { RedisService } from '../../redis/redis.service';

export type OAuthStateProvider = 'GITHUB';
export interface OAuthStateRecord {
  userId: string;
  provider: OAuthStateProvider;
  codeVerifier?: string;
}
export interface CreatedOAuthState {
  state: string;
  codeVerifier: string;
  codeChallenge: string;
}

@Injectable()
export class OAuthStateService {
  constructor(private readonly redis: RedisService) {}

  async create(
    userId: string,
    provider: OAuthStateProvider,
    ttlSeconds: number,
  ): Promise<CreatedOAuthState> {
    const state = randomBytes(32).toString('base64url');
    const codeVerifier = randomBytes(32).toString('base64url');
    const codeChallenge = createHash('sha256').update(codeVerifier).digest('base64url');
    const key = this.key(state);
    await this.redis.setWithTtl(
      key,
      JSON.stringify({ userId, provider, codeVerifier } satisfies OAuthStateRecord),
      ttlSeconds,
    );
    return { state, codeVerifier, codeChallenge };
  }

  async consume(state: string): Promise<OAuthStateRecord | null> {
    if (!state || state.length > 256) return null;
    const raw = await this.redis.getAndDelete(this.key(state));
    if (!raw) return null;
    try {
      const parsed: unknown = JSON.parse(raw);
      if (typeof parsed !== 'object' || parsed === null) return null;
      const record = parsed as Partial<OAuthStateRecord>;
      if (
        typeof record.userId !== 'string' ||
        record.provider !== 'GITHUB' ||
        (record.codeVerifier !== undefined && typeof record.codeVerifier !== 'string')
      )
        return null;
      return record as OAuthStateRecord;
    } catch {
      return null;
    }
  }

  private key(state: string): string {
    return `oauth:state:${createHash('sha256').update(state).digest('hex')}`;
  }
}
