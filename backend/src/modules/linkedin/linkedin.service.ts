import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AuditAction } from '../../generated/prisma/client';
import { ApiErrorException } from '../../common/api-error.exception';
import { ApiErrorCode } from '../../common/error-codes';
import { readJsonLimited, safeFetch } from '../../common/safe-http';
import { AppConfigService } from '../../config/app-config.service';
import { AuditService } from '../auth/audit.service';
import type { RequestMetadata } from '../auth/auth.types';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../redis/redis.service';
import { OAuthConnectionService } from '../integrations/oauth-connection.service';
import { AiService } from '../ai/ai.service';
import type { LlmMessage } from '../ai/providers/llm-provider';
import { TaskType } from '../../generated/prisma/client';
import type { LinkedInGenerateDto } from './dto/linkedin.dto';
import {
  buildLinkedInPostMessages,
  buildRepoPostSource,
  generatedPostRetryKind,
  isLinkedinAnalysisStale,
  validateGeneratedPost,
} from './linkedin-ai.helpers';
import {
  buildPostUrl,
  normalizePostContent,
  postContentHash,
  providerErrorCode,
  toLinkedInCommentary,
} from './linkedin.helpers';

const MAX_POSTS = 100;
const apiError = (status: number, code: ApiErrorCode, message: string) =>
  new ApiErrorException(status, code, message);
const conflict = () => apiError(409, ApiErrorCode.CONFLICT, 'Post changed; reload and try again');

@Injectable()
export class LinkedInService {
  private readonly logger = new Logger(LinkedInService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly connections: OAuthConnectionService,
    private readonly redis: RedisService,
    private readonly audit: AuditService,
    private readonly ai: AiService,
  ) {}

  async list(userId: string) {
    await this.sweep(userId);
    const rows = await this.prisma.linkedInPost.findMany({
      where: { userId },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      take: MAX_POSTS,
      include: { sourceRepo: { select: { fullName: true, htmlUrl: true } } },
    });
    return { items: rows.map((row) => this.toItem(row)), maxPosts: MAX_POSTS };
  }

  async create(userId: string, value: unknown) {
    let content: string;
    try {
      content = normalizePostContent(value);
    } catch {
      throw apiError(
        400,
        ApiErrorCode.VALIDATION_ERROR,
        'Post content must contain 1 to 3000 valid characters',
      );
    }
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw<
        Array<{ locked: number }>
      >`WITH lock AS MATERIALIZED (SELECT pg_advisory_xact_lock(hashtext(${userId}), hashtext('linkedin-posts')) AS locked) SELECT 1::int AS locked FROM lock`;
      const count = await tx.linkedInPost.count({ where: { userId } });
      if (count >= MAX_POSTS)
        throw apiError(422, ApiErrorCode.LIMIT_REACHED, 'You have reached the 100 post limit');
      const post = await tx.linkedInPost.create({
        data: { userId, content, contentHash: postContentHash(content) },
      });
      return this.toItem(post);
    });
  }

  async update(userId: string, id: string, version: number, value: unknown, aiAssisted = false) {
    let content: string;
    try {
      content = normalizePostContent(value);
    } catch {
      throw apiError(
        400,
        ApiErrorCode.VALIDATION_ERROR,
        'Post content must contain 1 to 3000 valid characters',
      );
    }
    const current = await this.owned(userId, id);
    if (current.version !== version || !['DRAFT', 'APPROVED', 'FAILED'].includes(current.status))
      throw conflict();
    const contentHash = postContentHash(content);
    const changed = contentHash !== current.contentHash;
    const result = await this.prisma.linkedInPost.updateMany({
      where: { id, userId, version, status: { in: ['DRAFT', 'APPROVED', 'FAILED'] } },
      data: {
        content,
        contentHash,
        ...(changed
          ? { status: 'DRAFT', approvedHash: null, approvedAt: null, errorCode: null }
          : {}),
        version: { increment: 1 },
        ...(aiAssisted ? { aiGenerated: true } : {}),
      },
    });
    if (!result.count) throw conflict();
    return this.toItem(await this.owned(userId, id));
  }

  async delete(userId: string, id: string): Promise<void> {
    const post = await this.owned(userId, id);
    if (post.status === 'PUBLISHING') throw conflict();
    const result = await this.prisma.linkedInPost.deleteMany({
      where: { id, userId, status: { not: 'PUBLISHING' } },
    });
    if (!result.count) throw conflict();
  }

  async sources(userId: string) {
    const [connection, repos] = await Promise.all([
      this.connections.findGithub(userId),
      this.prisma.githubRepo.findMany({
        where: { userId },
        orderBy: [{ pushedAt: { sort: 'desc', nulls: 'last' } }, { fullName: 'asc' }],
        take: 300,
        select: {
          id: true,
          githubRepoId: true,
          fullName: true,
          description: true,
          language: true,
          htmlUrl: true,
          pushedAt: true,
          isFork: true,
          isArchived: true,
        },
      }),
    ]);
    const ids = repos.map((repo) => repo.id);
    const [analyses, tasks] = ids.length
      ? await Promise.all([
          this.prisma.repoAnalysis.findMany({ where: { userId, repoId: { in: ids } } }),
          this.prisma.taskRun.findMany({
            where: { userId, type: TaskType.REPO_ANALYSIS, refId: { in: ids } },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          }),
        ])
      : [[], []];
    const analysisByRepo = new Map(analyses.map((analysis) => [analysis.repoId, analysis]));
    const taskByRepo = new Map<string, (typeof tasks)[number]>();
    for (const task of tasks)
      if (task.refId && !taskByRepo.has(task.refId)) taskByRepo.set(task.refId, task);
    return {
      githubConnected: connection?.status === 'ACTIVE',
      repos: repos.map((repo) => {
        const analysis = analysisByRepo.get(repo.id);
        const task = taskByRepo.get(repo.id);
        return {
          id: repo.githubRepoId.toString(),
          fullName: repo.fullName,
          description: repo.description,
          language: repo.language,
          htmlUrl: repo.htmlUrl,
          pushedAt: repo.pushedAt?.toISOString() ?? null,
          isFork: repo.isFork,
          isArchived: repo.isArchived,
          analysis: analysis
            ? {
                analyzedAt: analysis.analyzedAt.toISOString(),
                headSha: analysis.headSha,
                stale: isLinkedinAnalysisStale(repo.pushedAt, analysis.analyzedAt),
              }
            : null,
          task: task
            ? {
                id: task.id,
                status: task.status,
                progress: task.progress,
                errorCode: task.errorCode,
                attempts: task.attempts,
              }
            : null,
        };
      }),
    };
  }

  async generatePost(userId: string, dto: LinkedInGenerateDto, requestId: string | null) {
    const rateKey = `linkedin:generate:rate:${userId}`;
    const lockKey = `linkedin:generate:lock:${userId}`;
    let rate;
    let owner: string;
    try {
      rate = await this.redis.incrementFixedWindow(rateKey, 60);
      if (rate.count > this.config.linkedinGenerationsPerMinute)
        throw apiError(429, ApiErrorCode.RATE_LIMITED, 'LinkedIn generation limit reached');
      owner = randomUUID();
      const result = await this.redis.client.set(lockKey, owner, 'EX', 60, 'NX');
      if (result !== 'OK')
        throw apiError(429, ApiErrorCode.RATE_LIMITED, 'A LinkedIn generation is already running');
    } catch (error) {
      if (error instanceof ApiErrorException) throw error;
      throw apiError(
        503,
        ApiErrorCode.SERVICE_UNAVAILABLE,
        'LinkedIn generation is temporarily unavailable',
      );
    }

    try {
      let source: string;
      let repoRowId: string | null = null;
      let allowedHashtags: string[] | undefined;
      let messages: LlmMessage[];
      let feature: string;
      if (dto.mode === 'REPO') {
        let githubRepoId: bigint;
        try {
          githubRepoId = BigInt(dto.repoId!);
        } catch {
          throw apiError(404, ApiErrorCode.NOT_FOUND, 'Repository not found');
        }
        const repo = await this.prisma.githubRepo.findFirst({
          where: { userId, githubRepoId },
        });
        if (!repo) throw apiError(404, ApiErrorCode.NOT_FOUND, 'Repository not found');
        repoRowId = repo.id;
        const analysis = await this.prisma.repoAnalysis.findFirst({
          where: { userId, repoId: repo.id },
        });
        if (!analysis)
          throw new ApiErrorException(
            409,
            ApiErrorCode.ANALYSIS_REQUIRED,
            'Analyze this repository before writing a post',
            [{ field: 'repoId', message: dto.repoId! }],
          );
        const repoSource = buildRepoPostSource({
          repo,
          analysis: {
            ...(analysis.result as Record<string, unknown>),
            languages: analysis.languages,
          },
          includeRepoLink: dto.includeRepoLink !== false,
        });
        allowedHashtags = [
          ...(repoSource.primaryLanguage ? [repoSource.primaryLanguage] : []),
          ...Object.keys(repoSource.languagePercentages),
          ...repoSource.technologies,
        ];
        source = JSON.stringify(repoSource);
        messages = buildLinkedInPostMessages({
          mode: dto.mode,
          tone: dto.tone,
          language: dto.language,
          source: repoSource,
          ...(dto.angle ? { angle: dto.angle } : {}),
        });
        feature = 'linkedin-post-repo';
      } else if (dto.mode === 'NOTES') {
        source = dto.notes!;
        messages = buildLinkedInPostMessages({
          mode: dto.mode,
          tone: dto.tone,
          language: dto.language,
          source,
          postType: dto.postType ?? 'GENERAL',
        });
        feature = 'linkedin-post-notes';
      } else {
        source = dto.content!;
        messages = buildLinkedInPostMessages({
          mode: dto.mode,
          tone: dto.tone,
          language: dto.language,
          source,
        });
        feature = 'linkedin-post-polish';
      }

      let result: Awaited<ReturnType<AiService['generate']>> | null = null;
      let invalidJsonRetried = false;
      let shorterRetried = false;
      let retryMessages: LlmMessage[] = messages;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        result = await this.ai.generate(userId, {
          feature,
          messages: retryMessages,
          temperature: 0.5,
          maxTokens: 1500,
          reasoningEffort: 'low',
          requestId,
        });
        const retryKind = generatedPostRetryKind(result.text, result.finishReason);
        if (retryKind === 'JSON' && !invalidJsonRetried) {
          invalidJsonRetried = true;
          retryMessages = [
            ...messages,
            { role: 'assistant', content: result.text },
            {
              role: 'user',
              content:
                'Your previous answer was not valid JSON. Return exactly one valid JSON object with a string post field. Do not repeat the source data.',
            },
          ];
          continue;
        }
        if (retryKind === 'SHORTER' && !shorterRetried) {
          shorterRetried = true;
          retryMessages = [
            ...messages,
            { role: 'assistant', content: result.text },
            {
              role: 'user',
              content:
                'Your previous answer was truncated or too long. Return a complete shorter JSON object with a post of at most 2500 characters. Do not repeat the source data.',
            },
          ];
          continue;
        }
        break;
      }
      const validated = validateGeneratedPost(result?.text ?? '', source, allowedHashtags);
      if ('error' in validated)
        throw apiError(
          502,
          ApiErrorCode.AI_INVALID_RESPONSE,
          'AI returned an unusable LinkedIn post',
        );
      this.logger.log({ requestId, mode: dto.mode, droppedClaims: validated.droppedClaims });
      if (dto.mode === 'POLISH')
        return { text: validated.post, droppedClaims: validated.droppedClaims };
      const post = await this.createGenerated(userId, validated.post, repoRowId);
      return { post, droppedClaims: validated.droppedClaims };
    } finally {
      await this.redis.client
        .eval(
          "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end",
          1,
          lockKey,
          owner,
        )
        .catch(() => undefined);
    }
  }

  private async createGenerated(userId: string, value: string, sourceRepoId: string | null) {
    const content = normalizePostContent(value);
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw<
        Array<{ locked: number }>
      >`WITH lock AS MATERIALIZED (SELECT pg_advisory_xact_lock(hashtext(${userId}), hashtext('linkedin-posts')) AS locked) SELECT 1::int AS locked FROM lock`;
      const count = await tx.linkedInPost.count({ where: { userId } });
      if (count >= MAX_POSTS)
        throw apiError(422, ApiErrorCode.LIMIT_REACHED, 'You have reached the 100 post limit');
      const post = await tx.linkedInPost.create({
        data: {
          userId,
          content,
          contentHash: postContentHash(content),
          aiGenerated: true,
          sourceRepoId,
        },
        include: { sourceRepo: { select: { fullName: true, htmlUrl: true } } },
      });
      return this.toItem(post);
    });
  }

  async approve(userId: string, id: string, version: number, metadata: RequestMetadata) {
    const changed = await this.prisma.$queryRaw<
      Array<{ id: string }>
    >`UPDATE "linkedin_posts" SET "status" = 'APPROVED', "approved_hash" = "content_hash", "approved_at" = CURRENT_TIMESTAMP, "error_code" = NULL, "version" = "version" + 1, "updated_at" = CURRENT_TIMESTAMP WHERE "id" = ${id}::uuid AND "user_id" = ${userId}::uuid AND "version" = ${version} AND "status" IN ('DRAFT', 'FAILED') RETURNING "id"`;
    if (!changed.length) {
      await this.owned(userId, id);
      throw conflict();
    }
    const post = await this.owned(userId, id);
    await this.audit.record({
      userId,
      action: AuditAction.LINKEDIN_POST_APPROVED,
      reason: 'linkedin_post_approved',
      requestId: metadata.requestId,
      userAgent: metadata.userAgent,
      metadata: { postId: id, version: post.version },
    });
    return this.toItem(await this.owned(userId, id));
  }

  async publish(userId: string, id: string, version: number, metadata: RequestMetadata) {
    await this.sweepOne(userId, id);
    const before = await this.owned(userId, id);
    if (
      before.status !== 'APPROVED' ||
      before.approvedHash !== before.contentHash ||
      before.version !== version
    )
      throw conflict();
    const connection = await this.connections.findLinkedin(userId);
    if (!connection)
      throw apiError(
        409,
        ApiErrorCode.INTEGRATION_NOT_CONNECTED,
        'Connect LinkedIn before publishing',
      );
    if (
      connection.status !== 'ACTIVE' ||
      (connection.accessExpiresAt && connection.accessExpiresAt.getTime() <= Date.now())
    ) {
      if (connection.status === 'ACTIVE') await this.connections.markLinkedinNeedsReauth(userId);
      await this.failPost(before, 'INTEGRATION_REAUTH_REQUIRED', null, null, metadata);
      return this.failureResult(userId, id);
    }
    const rateKey = `linkedin:publish:${userId}`;
    let quota;
    try {
      quota = await this.redis.incrementFixedWindow(rateKey, 3600);
    } catch {
      throw apiError(
        503,
        ApiErrorCode.SERVICE_UNAVAILABLE,
        'Publishing is temporarily unavailable',
      );
    }
    if (quota.count > this.config.linkedinPublishesPerHour) {
      await this.releasePublishSlot(rateKey);
      throw apiError(429, ApiErrorCode.RATE_LIMITED, 'LinkedIn publish limit reached');
    }
    const transition = await this.prisma.linkedInPost.updateMany({
      where: {
        id,
        userId,
        status: 'APPROVED',
        approvedHash: before.contentHash,
        contentHash: before.contentHash,
        version,
      },
      data: { status: 'PUBLISHING', version: { increment: 1 } },
    });
    if (!transition.count) {
      await this.releasePublishSlot(rateKey);
      throw conflict();
    }
    const publishing = await this.owned(userId, id);
    let token: string;
    try {
      token = this.connections.accessToken(connection);
    } catch {
      await this.connections.markLinkedinNeedsReauth(userId);
      await this.failPost(publishing, 'INTEGRATION_REAUTH_REQUIRED', null, null, metadata);
      return this.failureResult(userId, id);
    }

    let response: Response;
    try {
      response = await safeFetch(
        new URL('/rest/posts', this.config.linkedinApiBaseUrl),
        {
          method: 'POST',
          redirect: 'error',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
            'LinkedIn-Version': this.config.linkedinApiVersion,
            'X-Restli-Protocol-Version': '2.0.0',
          },
          body: JSON.stringify({
            author: `urn:li:person:${connection.providerAccountId}`,
            commentary: toLinkedInCommentary(publishing.content),
            visibility: 'PUBLIC',
            distribution: { feedDistribution: 'MAIN_FEED' },
            lifecycleState: 'PUBLISHED',
            isReshareDisabledByAuthor: false,
          }),
        },
        8000,
      );
    } catch {
      await this.failPost(publishing, 'PUBLISH_UNCERTAIN', null, null, metadata);
      return this.failureResult(userId, id);
    }
    const httpStatus = response.status;
    let providerCode: string | null = null;
    if (httpStatus !== 201) {
      try {
        providerCode = providerErrorCode(await readJsonLimited(response, 64 * 1024));
      } catch {
        providerCode = null;
      }
      let code = 'PUBLISH_REJECTED';
      if (httpStatus === 401) {
        code = 'INTEGRATION_REAUTH_REQUIRED';
        await this.connections.markLinkedinNeedsReauth(userId);
      } else if (httpStatus === 429) code = 'RATE_LIMITED';
      else if (httpStatus >= 500) code = 'PUBLISH_UNCERTAIN';
      else if (httpStatus >= 200 && httpStatus < 300) code = 'PUBLISH_UNCERTAIN';
      else if ([409, 422].includes(httpStatus) && providerCode && /DUPLICATE/.test(providerCode))
        code = 'DUPLICATE_POST';
      await this.failPost(publishing, code, httpStatus, providerCode, metadata);
      return this.failureResult(userId, id);
    }
    const urn = response.headers.get('x-restli-id');
    if (!urn || urn.length > 200 || !buildPostUrl(urn)) {
      await this.failPost(publishing, 'PUBLISH_UNCERTAIN', httpStatus, null, metadata);
      return this.failureResult(userId, id);
    }
    const now = new Date();
    await this.prisma.linkedInPost.update({
      where: { id },
      data: {
        status: 'PUBLISHED',
        linkedinPostUrn: urn,
        publishedAt: now,
        approvedHash: null,
        errorCode: null,
        version: { increment: 1 },
      },
    });
    await this.connections.markUsed(connection.id);
    await this.audit.record({
      userId,
      action: AuditAction.LINKEDIN_POST_PUBLISHED,
      reason: 'linkedin_post_published',
      requestId: metadata.requestId,
      userAgent: metadata.userAgent,
      metadata: { postId: id },
    });
    const post = await this.owned(userId, id);
    const postUrl = buildPostUrl(urn);
    return { post: this.toItem(post), postUrl };
  }

  private async failPost(
    post: { id: string; userId: string },
    code: string,
    httpStatus: number | null,
    providerCode: string | null,
    metadata: RequestMetadata,
  ) {
    await this.prisma.linkedInPost.updateMany({
      where: { id: post.id, userId: post.userId, status: { in: ['APPROVED', 'PUBLISHING'] } },
      data: { status: 'FAILED', approvedHash: null, errorCode: code, version: { increment: 1 } },
    });
    this.logger.error(
      JSON.stringify({ postId: post.id, errorCode: code, httpStatus, providerCode }),
    );
    await this.audit.record({
      userId: post.userId,
      action: AuditAction.LINKEDIN_POST_PUBLISH_FAILED,
      reason: 'linkedin_post_publish_failed',
      requestId: metadata.requestId,
      userAgent: metadata.userAgent,
      metadata: { postId: post.id, errorCode: code },
    });
  }

  private async failureResult(userId: string, id: string) {
    const post = await this.owned(userId, id);
    return { post: this.toItem(post), postUrl: null };
  }

  private async releasePublishSlot(key: string): Promise<void> {
    try {
      await this.redis.decrementFixedWindow(key);
    } catch {
      throw apiError(
        503,
        ApiErrorCode.SERVICE_UNAVAILABLE,
        'Publishing is temporarily unavailable',
      );
    }
  }

  private async sweep(userId: string): Promise<void> {
    const cutoff = new Date(Date.now() - 120_000);
    const stale = await this.prisma.linkedInPost.findMany({
      where: { userId, status: 'PUBLISHING', updatedAt: { lt: cutoff } },
      select: { id: true },
    });
    for (const post of stale) await this.sweepOne(userId, post.id);
  }
  private async sweepOne(userId: string, id: string): Promise<void> {
    const result = await this.prisma.linkedInPost.updateMany({
      where: {
        id,
        userId,
        status: 'PUBLISHING',
        updatedAt: { lt: new Date(Date.now() - 120_000) },
      },
      data: {
        status: 'FAILED',
        approvedHash: null,
        errorCode: 'PUBLISH_UNCERTAIN',
        version: { increment: 1 },
      },
    });
    if (result.count) {
      this.logger.error(
        JSON.stringify({
          postId: id,
          errorCode: 'PUBLISH_UNCERTAIN',
          httpStatus: null,
          providerCode: null,
        }),
      );
      await this.audit.record({
        userId,
        action: AuditAction.LINKEDIN_POST_PUBLISH_FAILED,
        reason: 'linkedin_post_publish_failed',
        requestId: 'linkedin-lazy-sweep',
        userAgent: '',
        metadata: { postId: id, errorCode: 'PUBLISH_UNCERTAIN' },
      });
    }
  }
  private async owned(userId: string, id: string) {
    const post = await this.prisma.linkedInPost.findFirst({
      where: { id, userId },
      include: { sourceRepo: { select: { fullName: true, htmlUrl: true } } },
    });
    if (!post) throw apiError(404, ApiErrorCode.NOT_FOUND, 'Post not found');
    return post;
  }
  private toItem(row: {
    id: string;
    content: string;
    status: string;
    version: number;
    errorCode: string | null;
    linkedinPostUrn: string | null;
    createdAt: Date;
    updatedAt: Date;
    publishedAt: Date | null;
    aiGenerated?: boolean;
    sourceRepo?: { fullName: string; htmlUrl: string } | null;
  }) {
    return {
      id: row.id,
      content: row.content,
      status: row.status,
      version: row.version,
      errorCode: row.errorCode,
      postUrl: buildPostUrl(row.linkedinPostUrn),
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
      publishedAt: row.publishedAt?.toISOString() ?? null,
      aiGenerated: row.aiGenerated ?? false,
      sourceRepo: row.sourceRepo ?? null,
    };
  }
}
