import { createHash, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { RedisService } from '../../redis/redis.service';

export type OAuthStateProvider = 'GITHUB' | 'LINKEDIN' | 'GMAIL';
export interface OAuthStateRecord {
  userId: string;
  provider: OAuthStateProvider;
  codeVerifier?: string;
  acknowledgeAiProcessing?: boolean;
}
export interface CreatedOAuthState {
  state: string;
  codeVerifier?: string;
  codeChallenge?: string;
}

@Injectable()
export class OAuthStateService {
  constructor(private readonly redis: RedisService) {}

  async create(
    userId: string,
    provider: OAuthStateProvider,
    ttlSeconds: number,
    usePkce = true,
    extra: Partial<Pick<OAuthStateRecord, 'acknowledgeAiProcessing'>> = {},
  ): Promise<CreatedOAuthState> {
    const state = randomBytes(32).toString('base64url');
    const codeVerifier = usePkce ? randomBytes(32).toString('base64url') : undefined;
    const codeChallenge = codeVerifier
      ? createHash('sha256').update(codeVerifier).digest('base64url')
      : undefined;
    const key = this.key(state);
    await this.redis.setWithTtl(
      key,
      JSON.stringify({
        userId,
        provider,
        ...(codeVerifier ? { codeVerifier } : {}),
        ...(extra.acknowledgeAiProcessing ? { acknowledgeAiProcessing: true } : {}),
      } satisfies OAuthStateRecord),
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
        !['GITHUB', 'LINKEDIN', 'GMAIL'].includes(String(record.provider)) ||
        (record.codeVerifier !== undefined && typeof record.codeVerifier !== 'string') ||
        (record.acknowledgeAiProcessing !== undefined &&
          typeof record.acknowledgeAiProcessing !== 'boolean')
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
