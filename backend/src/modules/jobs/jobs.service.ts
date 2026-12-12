import { Injectable } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PinoLogger } from 'nestjs-pino';
import { ApiErrorException } from '../../common/api-error.exception';
import { ApiErrorCode } from '../../common/error-codes';
import { FixedWindowLimiter } from '../../common/fixed-window-limiter';
import { AppConfigService } from '../../config/app-config.service';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../redis/redis.service';
import type { Prisma } from '../../generated/prisma/client';
import { Prisma as PrismaNamespace } from '../../generated/prisma/client';
import type {
  JobProfile,
  JobSource,
  JobSourceStatus,
  NormalizedJob,
  SearchParams,
} from './job.types';
import { buildProfileSearchTerms, deduplicateJobs, matchJob } from './job-match';
import { JobProviderError, JobProviders } from './job-providers';
import type { PatchSavedJobDto, SaveJobDto, SearchJobsDto } from './dto/jobs.dto';

const SOURCE_NAMES: Record<JobSource, string> = {
  ADZUNA: 'Adzuna',
  ARBEITNOW: 'Arbeitnow',
  REMOTEOK: 'Remote OK',
};
const itemKey = (source: JobSource, id: string) => `jobs:v1:item:${source}:${id}`;
const cacheKey = (source: JobSource, params: SearchParams) =>
  `jobs:v1:${source.toLowerCase()}:${createHash('sha256').update(JSON.stringify(params)).digest('hex')}`;
const limitError = (status: number, code: ApiErrorCode, message: string) =>
  new ApiErrorException(status, code, message);

@Injectable()
export class JobsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly providers: JobProviders,
    private readonly config: AppConfigService,
    private readonly limiter: FixedWindowLimiter,
    private readonly logger: PinoLogger,
  ) {}

  async search(userId: string, input: SearchJobsDto) {
    this.limiter.consume(`jobs:${userId}`, this.config.jobsRequestsPerMinute, 60_000, () => {
      throw limitError(429, ApiErrorCode.RATE_LIMITED, 'Too many job searches');
    });
    const [profileRow, skills] = await Promise.all([
      this.prisma.profile.findUnique({
        where: { userId },
        select: { headline: true, location: true, background: true },
      }),
      this.prisma.profileSkill.findMany({
        where: { userId },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        take: 20,
        select: { name: true },
      }),
    ]);
    const profile: JobProfile = {
      headline: profileRow?.headline ?? '',
      location: profileRow?.location ?? '',
      background: profileRow?.background,
      skills: skills.map((x) => x.name),
    };
    const queryFromProfile = !input.q.trim();
    const profileTerms = queryFromProfile ? buildProfileSearchTerms(profile) : null;
    const params: SearchParams = {
      q: queryFromProfile ? '' : input.q.trim(),
      queryMode: queryFromProfile ? 'PROFILE' : 'EXPLICIT',
      ...(profileTerms
        ? {
            profileHeadline: profileTerms.headline,
            profileSkills: profileTerms.skills,
            profileKeywords: profileTerms.keywords,
          }
        : {}),
      location: input.location.trim(),
      remoteOnly: input.remoteOnly,
      sources: input.sources,
      country: input.country,
      salaryMin: input.salaryMin,
      sort: input.sort,
    };
    const sourceResults = await Promise.all(
      params.sources.map(async (source) => {
        const key = cacheKey(source, { ...params, sources: [source] });
        let staleKey: string | null = null;
        try {
          const hit = await this.redis.get(key);
          if (hit)
            return {
              source,
              status: 'OK' as const,
              stale: false,
              jobs: JSON.parse(hit) as NormalizedJob[],
            };
        } catch {
          /* Cache is optional. */
        }
        try {
          const result = await this.providers.search(source, params);
          if (result.status === 'NOT_CONFIGURED')
            return { source, status: result.status, stale: false, jobs: [] };
          const serialized = JSON.stringify(result.jobs);
          try {
            await this.redis.setWithTtl(key, serialized, this.config.jobsCacheTtlSeconds);
            staleKey = `${key}:stale`;
            await this.redis.setWithTtl(
              staleKey,
              serialized,
              this.config.jobsCacheTtlSeconds + 86400,
            );
          } catch {
            /* direct provider result still works */
          }
          return { source, status: 'OK' as const, stale: false, jobs: result.jobs };
        } catch (error) {
          const code = error instanceof JobProviderError ? error.code : 'UNAVAILABLE';
          const status: JobSourceStatus =
            code === 'TIMEOUT'
              ? 'TIMEOUT'
              : code === 'RATE_LIMITED'
                ? 'RATE_LIMITED'
                : 'UNAVAILABLE';
          this.logger.warn(
            { providerName: SOURCE_NAMES[source], errorCode: code },
            'Job provider request failed',
          );
          try {
            const stale = staleKey
              ? await this.redis.get(staleKey)
              : await this.redis.get(`${key}:stale`);
            if (stale)
              return { source, status, stale: true, jobs: JSON.parse(stale) as NormalizedJob[] };
          } catch {
            /* Redis outage */
          }
          return { source, status, stale: false, jobs: [] };
        }
      }),
    );
    const uniqueJobs = deduplicateJobs(sourceResults.flatMap((result) => result.jobs)).slice(0, 60);
    const saved = await this.prisma.userJob.findMany({
      where: { userId },
      select: { source: true, externalId: true },
    });
    const savedKeys = new Set(saved.map((x) => `${x.source}:${x.externalId}`));
    const jobs = uniqueJobs.map((job) => ({
      ...job,
      ...matchJob(profile, job),
      saved: savedKeys.has(`${job.source}:${job.externalId}`),
    }));
    jobs.sort((a, b) =>
      input.sort === 'date'
        ? (Date.parse(b.postedAt ?? '') || 0) - (Date.parse(a.postedAt ?? '') || 0)
        : (b.score ?? -1) - (a.score ?? -1),
    );
    await Promise.all(
      jobs.map(async (job) => {
        try {
          const snapshot: Record<string, unknown> = { ...job };
          delete snapshot.score;
          delete snapshot.matchedSkills;
          delete snapshot.reasons;
          delete snapshot.saved;
          await this.redis.setWithTtl(
            itemKey(job.source, job.externalId),
            JSON.stringify(snapshot),
            86400,
          );
        } catch {
          /* save will report unavailable if cache is down */
        }
      }),
    );
    const sources = sourceResults.map((result) => ({
      source: result.source,
      status: result.status,
      stale: result.stale,
      count: result.jobs.length,
    }));
    return { jobs, sources, queryFromProfile, total: jobs.length };
  }

  async save(userId: string, body: SaveJobDto) {
    let raw: string | null;
    try {
      raw = await this.redis.get(itemKey(body.source, body.externalId));
    } catch {
      throw limitError(
        503,
        ApiErrorCode.SERVICE_UNAVAILABLE,
        'Job saving is temporarily unavailable',
      );
    }
    const existing = await this.prisma.userJob.findUnique({
      where: {
        userId_source_externalId: { userId, source: body.source, externalId: body.externalId },
      },
      select: {
        id: true,
        status: true,
        notes: true,
        snapshot: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    if (existing) return { item: existing, created: false };
    if (!raw)
      throw limitError(409, ApiErrorCode.CONFLICT, 'Job is no longer available, search again');
    const snapshot = JSON.parse(raw) as Record<string, unknown>;
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw`WITH advisory_lock AS MATERIALIZED (SELECT pg_advisory_xact_lock(hashtext(${userId}), hashtext('user-jobs')) AS locked) SELECT 1 FROM advisory_lock`;
        const count = await tx.userJob.count({ where: { userId } });
        if (count >= 200)
          throw limitError(
            422,
            ApiErrorCode.LIMIT_REACHED,
            'You have reached the 200 saved job limit',
          );
        return tx.userJob.create({
          data: {
            userId,
            source: body.source,
            externalId: body.externalId,
            snapshot: snapshot as Prisma.InputJsonObject,
          },
          select: {
            id: true,
            status: true,
            notes: true,
            snapshot: true,
            createdAt: true,
            updatedAt: true,
          },
        });
      });
      return { item: row, created: true };
    } catch (error) {
      if (
        error instanceof PrismaNamespace.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        const duplicate = await this.prisma.userJob.findUnique({
          where: {
            userId_source_externalId: {
              userId,
              source: body.source,
              externalId: body.externalId,
            },
          },
          select: {
            id: true,
            status: true,
            notes: true,
            snapshot: true,
            createdAt: true,
            updatedAt: true,
          },
        });
        if (duplicate) return { item: duplicate, created: false };
      }
      throw error;
    }
  }
  listSaved(userId: string, status?: string) {
    return this.prisma.userJob
      .findMany({
        where: {
          userId,
          ...(status ? { status: status as import('./job.types').JobTrackingStatus } : {}),
        },
        orderBy: [{ updatedAt: 'desc' }],
        select: {
          id: true,
          status: true,
          notes: true,
          snapshot: true,
          createdAt: true,
          updatedAt: true,
        },
      })
      .then((items) => ({ items }));
  }
  async patchSaved(userId: string, id: string, body: PatchSavedJobDto) {
    if (body.status === undefined && body.notes === undefined)
      throw limitError(400, ApiErrorCode.VALIDATION_ERROR, 'At least one field is required');
    if (body.notes?.includes('\0'))
      throw limitError(400, ApiErrorCode.VALIDATION_ERROR, 'Notes contain invalid characters');
    const exists = await this.prisma.userJob.findFirst({
      where: { id, userId },
      select: { id: true },
    });
    if (!exists) throw limitError(404, ApiErrorCode.NOT_FOUND, 'Not found');
    return this.prisma.userJob.update({
      where: { id },
      data: {
        ...(body.status ? { status: body.status } : {}),
        ...(body.notes !== undefined ? { notes: body.notes } : {}),
      },
      select: {
        id: true,
        status: true,
        notes: true,
        snapshot: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }
  async deleteSaved(userId: string, id: string): Promise<void> {
    const deleted = await this.prisma.userJob.deleteMany({ where: { id, userId } });
    if (deleted.count !== 1) throw limitError(404, ApiErrorCode.NOT_FOUND, 'Not found');
  }
}
