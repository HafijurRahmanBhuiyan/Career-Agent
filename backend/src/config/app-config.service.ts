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

  get googleClientId(): string {
    return this.values.googleClientId;
  }

  get cookieSecure(): boolean {
    return this.values.cookieSecure;
  }

  get sessionAbsoluteTtlDays(): number {
    return this.values.sessionAbsoluteTtlDays;
  }

  get sessionIdleTtlDays(): number {
    return this.values.sessionIdleTtlDays;
  }

  get maxSessionsPerUser(): number {
    return this.values.maxSessionsPerUser;
  }

  get nonceTtlSeconds(): number {
    return this.values.nonceTtlSeconds;
  }

  get authRateLimitMax(): number {
    return this.values.authRateLimitMax;
  }

  get authRateLimitWindowMs(): number {
    return this.values.authRateLimitWindowMs;
  }

  get encryptionKeys(): AppConfig['encryptionKeys'] {
    return this.values.encryptionKeys;
  }

  get encryptionKeyId(): string {
    return this.values.encryptionKeyId;
  }

  get aiRequestsPerMinute(): number {
    return this.values.aiRequestsPerMinute;
  }

  get aiDailyTokenLimit(): number {
    return this.values.aiDailyTokenLimit;
  }

  get aiDailyTokenLimitMax(): number {
    return this.values.aiDailyTokenLimitMax;
  }

  get aiRequestTimeoutMs(): number {
    return this.values.aiRequestTimeoutMs;
  }

  get aiBatchRequestTimeoutMs(): number {
    return this.values.aiBatchRequestTimeoutMs;
  }

  get aiMaxAttempts(): number {
    return this.values.aiMaxAttempts;
  }

  get aiTotalTimeoutMs(): number {
    return this.values.aiTotalTimeoutMs;
  }

  get aiBatchTotalTimeoutMs(): number {
    return this.values.aiBatchTotalTimeoutMs;
  }

  get aiAllowPrivateBaseUrls(): boolean {
    return this.values.aiAllowPrivateBaseUrls;
  }

  get adzunaAppId(): string | undefined {
    return this.values.adzunaAppId;
  }
  get adzunaAppKey(): string | undefined {
    return this.values.adzunaAppKey;
  }
  get jobsCacheTtlSeconds(): number {
    return this.values.jobsCacheTtlSeconds;
  }
  get jobsRequestsPerMinute(): number {
    return this.values.jobsRequestsPerMinute;
  }
  get jobsProviderTimeoutMs(): number {
    return this.values.jobsProviderTimeoutMs;
  }
  get adzunaBaseUrl(): string {
    return this.values.adzunaBaseUrl;
  }
  get arbeitnowBaseUrl(): string {
    return this.values.arbeitnowBaseUrl;
  }
  get remoteokBaseUrl(): string {
    return this.values.remoteokBaseUrl;
  }
  get githubClientId(): string | undefined {
    return this.values.githubClientId;
  }
  get githubClientSecret(): string | undefined {
    return this.values.githubClientSecret;
  }
  get githubOauthBaseUrl(): string {
    return this.values.githubOauthBaseUrl;
  }
  get githubApiBaseUrl(): string {
    return this.values.githubApiBaseUrl;
  }
  get linkedinClientId(): string | undefined {
    return this.values.linkedinClientId;
  }
  get linkedinClientSecret(): string | undefined {
    return this.values.linkedinClientSecret;
  }
  get linkedinOauthBaseUrl(): string {
    return this.values.linkedinOauthBaseUrl;
  }
  get linkedinApiBaseUrl(): string {
    return this.values.linkedinApiBaseUrl;
  }
  get linkedinApiVersion(): string {
    return this.values.linkedinApiVersion;
  }
  get linkedinPublishesPerHour(): number {
    return this.values.linkedinPublishesPerHour;
  }
  get linkedinGenerationsPerMinute(): number {
    return this.values.linkedinGenerationsPerMinute;
  }

  get gmailClientId(): string | undefined {
    return this.values.gmailClientId;
  }
  get gmailClientSecret(): string | undefined {
    return this.values.gmailClientSecret;
  }
  get googleOauthBaseUrl(): string {
    return this.values.googleOauthBaseUrl;
  }
  get googleTokenBaseUrl(): string {
    return this.values.googleTokenBaseUrl;
  }
  get gmailApiBaseUrl(): string {
    return this.values.gmailApiBaseUrl;
  }
  get googleUserinfoBaseUrl(): string {
    return this.values.googleUserinfoBaseUrl;
  }
  get gmailInitialDays(): number {
    return this.values.gmailInitialDays;
  }
  get gmailInitialMaxMessages(): number {
    return this.values.gmailInitialMaxMessages;
  }
  get gmailBodyChars(): number {
    return this.values.gmailBodyChars;
  }
  get gmailSyncsPerMinute(): number {
    return this.values.gmailSyncsPerMinute;
  }
  get gmailRefreshSkewSeconds(): number {
    return this.values.gmailRefreshSkewSeconds;
  }

  get gmailIncludeJobAlerts(): boolean {
    return this.values.gmailIncludeJobAlerts;
  }

  get assistantMaxSteps(): number {
    return this.values.assistantMaxSteps;
  }
  get assistantMaxToolCalls(): number {
    return this.values.assistantMaxToolCalls;
  }
  get assistantTotalTimeoutMs(): number {
    return this.values.assistantTotalTimeoutMs;
  }
  get assistantMessagesPerMinute(): number {
    return this.values.assistantMessagesPerMinute;
  }
  get assistantHistoryMessages(): number {
    return this.values.assistantHistoryMessages;
  }
  get assistantToolOutputChars(): number {
    return this.values.assistantToolOutputChars;
  }
  get assistantDebugReplies(): boolean {
    return this.values.assistantDebugReplies;
  }
  get assistantStreamIdleMs(): number {
    return this.values.assistantStreamIdleMs;
  }
  get assistantStreamHeartbeatMs(): number {
    return this.values.assistantStreamHeartbeatMs;
  }
  get oauthStateTtlSeconds(): number {
    return this.values.oauthStateTtlSeconds;
  }
  get githubRequestsPerMinute(): number {
    return this.values.githubRequestsPerMinute;
  }
  get workerConcurrency(): number {
    return this.values.workerConcurrency;
  }
  get runWorkerInApi(): boolean {
    return this.values.runWorkerInApi;
  }
  get analysisMaxFiles(): number {
    return this.values.analysisMaxFiles;
  }
  get analysisMaxFileBytes(): number {
    return this.values.analysisMaxFileBytes;
  }
  get analysisMaxTotalBytes(): number {
    return this.values.analysisMaxTotalBytes;
  }
  get analysisMaxActiveTasksPerUser(): number {
    return this.values.analysisMaxActiveTasksPerUser;
  }
  get analysisRequestsPerMinute(): number {
    return this.values.analysisRequestsPerMinute;
  }
  get analysisMaxOutputTokens(): number {
    return this.values.analysisMaxOutputTokens;
  }
  get taskQueuePrefix(): string {
    return this.values.taskQueuePrefix;
  }
}
