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

  async getMany(keys: string[]): Promise<(string | null)[]> {
    if (keys.length === 0) return [];
    return this.underlying.mget(...keys);
  }

  async delete(key: string): Promise<void> {
    await this.underlying.del(key);
  }

  async incrementFixedWindow(
    key: string,
    seconds: number,
  ): Promise<{ count: number; ttl: number }> {
    const count = Number(
      await this.underlying.eval(
        "local count = redis.call('INCR', KEYS[1]); if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end; return count",
        1,
        key,
        seconds,
      ),
    );
    const ttl = Math.max(0, await this.underlying.ttl(key));
    return { count, ttl };
  }

  async decrementFixedWindow(key: string): Promise<void> {
    await this.underlying.eval(
      "local count = redis.call('DECR', KEYS[1]); if count <= 0 then redis.call('DEL', KEYS[1]) end; return count",
      1,
      key,
    );
  }

  async peekFixedWindow(key: string): Promise<{ count: number; ttl: number }> {
    const [value, ttl] = await Promise.all([this.underlying.get(key), this.underlying.ttl(key)]);
    return { count: value === null ? 0 : Math.max(0, Number(value) || 0), ttl: Math.max(0, ttl) };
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
