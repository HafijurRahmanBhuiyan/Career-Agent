import { Injectable } from '@nestjs/common';
import { AppConfig, loadConfig } from './config.schema';

@Injectable()
export class AppConfigService {
  private readonly values: AppConfig;

  constructor() {
    this.values = loadConfig(process.env);
  }

  get config(): AppConfig {
    return this.values;
  }

  get nodeEnv(): AppConfig['nodeEnv'] {
    return this.values.nodeEnv;
  }

  get host(): string {
    return this.values.host;
  }

  get port(): number {
    return this.values.port;
  }

  get logLevel(): AppConfig['logLevel'] {
    return this.values.logLevel;
  }

  get webOrigin(): string {
    return this.values.webOrigin;
  }

  get trustProxy(): boolean {
    return this.values.trustProxy;
  }

  get rateLimitMax(): number {
    return this.values.rateLimitMax;
  }

  get rateLimitWindowMs(): number {
    return this.values.rateLimitWindowMs;
  }

  get bodyLimitBytes(): number {
    return this.values.bodyLimitBytes;
  }

  get enableDocs(): boolean {
    return this.values.enableDocs;
  }

  get databaseUrl(): string {
    return this.values.databaseUrl;
  }

  get databasePoolMax(): number {
    return this.values.databasePoolMax;
  }

  get redisUrl(): string {
    return this.values.redisUrl;
  }
}
