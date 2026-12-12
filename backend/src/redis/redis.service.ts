import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Redis } from 'ioredis';
import { AppConfigService } from '../config/app-config.service';

@Injectable()
export class RedisService implements OnModuleInit, OnModuleDestroy {
  private readonly underlying: Redis;

  constructor(config: AppConfigService) {
    this.underlying = new Redis(config.redisUrl, {
      lazyConnect: true,
      enableOfflineQueue: false,
      maxRetriesPerRequest: 1,
      connectTimeout: 2_000,
    });

    // ioredis emits this for connection failures. The error object can contain
    // endpoint details, so it is deliberately neither logged nor rethrown here.
    this.underlying.on('error', () => undefined);
  }

  get client(): Redis {
    return this.underlying;
  }

  async onModuleInit(): Promise<void> {
    if (this.underlying.status === 'wait') {
      await this.underlying.connect();
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.underlying.status === 'end' || this.underlying.status === 'wait') {
      return;
    }
    await this.underlying.quit();
  }

  async checkConnection(): Promise<void> {
    await this.underlying.ping();
  }

  async setWithTtl(key: string, value: string, ttlSeconds: number): Promise<void> {
    await this.underlying.set(key, value, 'EX', ttlSeconds);
  }

  async get(key: string): Promise<string | null> {
    return this.underlying.get(key);
  }

  async getAndDelete(key: string): Promise<string | null> {
    const result: unknown = await this.underlying.eval(
      "local value = redis.call('GET', KEYS[1]) if value then redis.call('DEL', KEYS[1]) end return value",
      1,
      key,
    );

    if (result === null || result === undefined || typeof result !== 'string') {
      return null;
    }

    return result;
  }
}
