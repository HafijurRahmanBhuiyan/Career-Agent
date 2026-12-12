import { Injectable } from '@nestjs/common';
import { RedisService } from '../../redis/redis.service';

export type OAuthFlashType = 'success' | 'error';
export interface OAuthFlash {
  type: OAuthFlashType;
  code: string;
}

@Injectable()
export class OAuthFlashService {
  constructor(private readonly redis: RedisService) {}

  async setGithub(userId: string, flash: OAuthFlash): Promise<void> {
    await this.redis.setWithTtl(`oauth:flash:${userId}:github`, JSON.stringify(flash), 120);
  }

  async consumeGithub(userId: string): Promise<OAuthFlash | null> {
    const raw = await this.redis.getAndDelete(`oauth:flash:${userId}:github`);
    if (!raw) return null;
    try {
      const value: unknown = JSON.parse(raw);
      if (typeof value !== 'object' || value === null) return null;
      const flash = value as { type?: unknown; code?: unknown };
      if (
        !['success', 'error'].includes(String(flash.type)) ||
        typeof flash.code !== 'string' ||
        !/^[a-z_]{1,40}$/.test(flash.code)
      )
        return null;
      return { type: flash.type as OAuthFlashType, code: flash.code };
    } catch {
      return null;
    }
  }
}
