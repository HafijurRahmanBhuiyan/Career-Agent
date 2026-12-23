import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ApiErrorException } from '../../common/api-error.exception';
import { ApiErrorCode } from '../../common/error-codes';
import { readJsonLimited, safeFetch } from '../../common/safe-http';
import { AppConfigService } from '../../config/app-config.service';
import { EncryptionService } from '../secrets/encryption.service';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../redis/redis.service';
import { OAuthConnectionService } from '../integrations/oauth-connection.service';
import { gmailRefreshLockKey } from './gmail.helpers';

type GmailConn = {
  id: string;
  userId: string;
  accessTokenEnc: string;
  refreshTokenEnc: string | null;
  accessExpiresAt: Date | null;
  status: string;
};
const apiError = (status: number, code: ApiErrorCode, message: string) =>
  new ApiErrorException(status, code, message);

@Injectable()
export class GmailTokenService {
  constructor(
    private readonly config: AppConfigService,
    private readonly encryption: EncryptionService,
    private readonly connections: OAuthConnectionService,
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async getAccessToken(connection: GmailConn): Promise<string> {
    const context = `oauth-token:${connection.userId}:${connection.id}`;
    const now = Date.now();
    const skew = this.config.gmailRefreshSkewSeconds * 1000;
    if (connection.accessExpiresAt && connection.accessExpiresAt.getTime() - skew > now) {
      return this.encryption.decrypt(connection.accessTokenEnc, context);
    }
    if (!connection.refreshTokenEnc) {
      await this.connections.markGmailNeedsReauth(connection.userId);
      throw apiError(
        409,
        ApiErrorCode.INTEGRATION_REAUTH_REQUIRED,
        'Gmail access expired. Reconnect.',
      );
    }
    const lockKey = gmailRefreshLockKey(connection.id);
    const lockToken = randomUUID();
    const locked = await this.redis.client.set(lockKey, lockToken, 'EX', 30, 'NX');
    if (locked !== 'OK') {
      // wait briefly and re-read
      for (let i = 0; i < 10; i += 1) {
        await new Promise((r) => setTimeout(r, 200));
        const fresh = await this.connections.findGmail(connection.userId);
        if (fresh?.accessExpiresAt && fresh.accessExpiresAt.getTime() - skew > Date.now()) {
          return this.encryption.decrypt(
            fresh.accessTokenEnc,
            `oauth-token:${fresh.userId}:${fresh.id}`,
          );
        }
      }
      const fresh = await this.connections.findGmail(connection.userId);
      if (fresh?.accessExpiresAt && fresh.accessExpiresAt.getTime() - skew > Date.now()) {
        return this.encryption.decrypt(
          fresh.accessTokenEnc,
          `oauth-token:${fresh.userId}:${fresh.id}`,
        );
      }
      throw apiError(503, ApiErrorCode.UPSTREAM_UNAVAILABLE, 'Gmail is temporarily unavailable');
    }
    try {
      const refreshToken = this.encryption.decrypt(connection.refreshTokenEnc, context);
      const body = new URLSearchParams({
        client_id: this.config.gmailClientId ?? '',
        client_secret: this.config.gmailClientSecret ?? '',
        grant_type: 'refresh_token',
        refresh_token: refreshToken,
      });
      const response = await safeFetch(
        new URL('/token', this.config.googleTokenBaseUrl),
        {
          method: 'POST',
          headers: {
            'content-type': 'application/x-www-form-urlencoded',
            accept: 'application/json',
          },
          body,
        },
        8000,
      );
      const payload = (await readJsonLimited(response, 64 * 1024).catch(() => null)) as Record<
        string,
        unknown
      > | null;
      if (!response.ok) {
        const err = typeof payload?.error === 'string' ? payload.error : '';
        if (err === 'invalid_grant') {
          await this.connections.markGmailNeedsReauth(connection.userId);
          throw apiError(
            409,
            ApiErrorCode.INTEGRATION_REAUTH_REQUIRED,
            'Gmail access expired. Reconnect.',
          );
        }
        throw apiError(503, ApiErrorCode.UPSTREAM_UNAVAILABLE, 'Gmail is temporarily unavailable');
      }
      const accessToken = typeof payload?.access_token === 'string' ? payload.access_token : '';
      const expiresIn = typeof payload?.expires_in === 'number' ? payload.expires_in : null;
      const newRefresh =
        typeof payload?.refresh_token === 'string' ? payload.refresh_token : undefined;
      if (!accessToken)
        throw apiError(503, ApiErrorCode.UPSTREAM_UNAVAILABLE, 'Gmail is temporarily unavailable');
      await this.connections.updateGmailTokens(connection.userId, connection.id, {
        accessToken,
        refreshToken: newRefresh,
        expiresIn,
      });
      return accessToken;
    } finally {
      const current = await this.redis.get(lockKey);
      if (current === lockToken) await this.redis.delete(lockKey).catch(() => undefined);
    }
  }
}
