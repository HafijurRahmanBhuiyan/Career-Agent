import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { PrismaService } from '../../../prisma/prisma.service';
import { ProfileService } from '../../profile/profile.service';
import { CvService } from '../../cv/cv.service';
import { JobsService } from '../../jobs/jobs.service';
import { SearchJobsDto } from '../../jobs/dto/jobs.dto';
import { GmailInboxService } from '../../gmail/inbox.service';
import { AppConfigService } from '../../../config/app-config.service';
import { RedisService } from '../../../redis/redis.service';
import { skillGap } from './skills.dictionary';
import { stripControlCharacters } from '../graph/protocol';

const empty = z.object({}).strict();
const asString = (value: unknown): string => (typeof value === 'string' ? value : '');
const schemas = {
  get_profile: empty,
  list_cvs: empty,
  get_cv: z.object({ cvId: z.string().uuid().optional() }).strict(),
  search_jobs: z
    .object({
      query: z.string().max(100).optional(),
      location: z.string().max(100).optional(),
      remoteOnly: z.boolean().optional(),
      limit: z.number().int().min(1).max(8).default(5),
    })
    .strict(),
  list_saved_jobs: z
    .object({ status: z.enum(['SAVED', 'APPLIED', 'INTERVIEW', 'OFFER', 'REJECTED']).optional() })
    .strict(),
  get_job: z
    .object({
      source: z.enum(['ADZUNA', 'ARBEITNOW', 'REMOTEOK']),
      externalId: z.string().min(1).max(200),
    })
    .strict(),
  skill_gap: z
    .object({
      source: z.enum(['ADZUNA', 'ARBEITNOW', 'REMOTEOK']).optional(),
      externalId: z.string().max(200).optional(),
      text: z.string().min(1).max(6000).optional(),
    })
    .strict()
    .superRefine((value, context) => {
      const hasSource = value.source !== undefined;
      const hasExternalId = value.externalId !== undefined;
      const hasText = value.text !== undefined;
      if (hasSource !== hasExternalId || hasText === (hasSource && hasExternalId)) {
        context.addIssue({
          code: 'custom',
          message: 'Provide either source and externalId or text',
        });
      }
    }),
  list_repo_analyses: empty,
  get_repo_analysis: z.object({ repoId: z.string().uuid() }).strict(),
  list_inbox: z
    .object({
      category: z
        .enum([
          'INTERVIEW',
          'ASSESSMENT',
          'OFFER',
          'APPLICATION_UPDATE',
          'REJECTION',
          'OTHER_CAREER',
        ])
        .optional(),
      limit: z.number().int().min(1).max(10).default(10),
    })
    .strict(),
  list_linkedin_drafts: z.object({ limit: z.number().int().min(1).max(5).default(5) }).strict(),
  search_my_data: z.object({ query: z.string().min(2).max(100) }).strict(),
};

export type ToolContext = { seenJobs: Map<string, { title: string; company: string }> };

@Injectable()
export class AssistantToolsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly profile: ProfileService,
    private readonly cvs: CvService,
    private readonly jobs: JobsService,
    private readonly inbox: GmailInboxService,
    private readonly config: AppConfigService,
    private readonly redis: RedisService,
  ) {}

  catalog() {
    return Object.keys(schemas).map((name) => {
      const argumentsSchema =
        name === 'skill_gap'
          ? {
              type: 'object',
              properties: {
                source: { type: 'string', enum: ['ADZUNA', 'ARBEITNOW', 'REMOTEOK'] },
                externalId: { type: 'string', maxLength: 200 },
                text: { type: 'string', minLength: 1, maxLength: 6000 },
              },
              oneOf: [{ required: ['source', 'externalId'] }, { required: ['text'] }],
              additionalProperties: false,
            }
          : schemas[name as keyof typeof schemas].toJSONSchema();
      return { name, arguments: argumentsSchema };
    });
  }

  async run(
    userId: string,
    name: string,
    raw: Record<string, unknown>,
    context: ToolContext,
  ): Promise<unknown> {
    const schema = schemas[name as keyof typeof schemas];
    if (!schema) return { error: 'UNKNOWN_TOOL' };
    const parsed = schema.safeParse(raw);
    if (!parsed.success) return { error: 'INVALID_ARGUMENTS' };
    try {
      const args = parsed.data as Record<string, unknown>;
      let result: unknown;
      switch (name) {
        case 'get_profile': {
          const value = (await this.profile.getProfile(userId)).profile;
          const goal = await this.prisma.assistantSettings.findUnique({
            where: { userId },
            select: { careerGoal: true },
          });
          result = {
            headline: value.headline,
            background: value.background,
            summary: value.summary,
            skills: value.skills,
            languages: value.languages,
            education: value.education.map(
              ({ level, institute, degree, major, passingYear, resultValue }) => ({
                level,
                institute,
                degree,
                major,
                year: passingYear,
                result: resultValue,
              }),
            ),
            experience: value.experience.map(
              ({ company, role, employmentType, startMonth, endMonth, description }) => ({
                company,
                role,
                type: employmentType,
                start: startMonth,
                end: endMonth,
                description,
              }),
            ),
            projects: value.projects.map(({ name, techStack, description }) => ({
              name,
              tech: techStack,
              description,
            })),
            certifications: value.certifications,
            activities: value.activities,
            publications: value.publications,
            achievements: value.achievements,
            careerGoal: goal?.careerGoal ?? null,
          };
          break;
        }
        case 'list_cvs':
          result = {
            items: (await this.cvs.list(userId)).items.map(
              ({ id, title, background, updatedAt }) => ({ id, title, background, updatedAt }),
            ),
          };
          break;
        case 'get_cv': {
          const row = args.cvId
            ? await this.cvs.get(userId, asString(args.cvId))
            : (await this.prisma.cv.findFirst({
                  where: { userId },
                  orderBy: { updatedAt: 'desc' },
                  select: { id: true },
                }))
              ? await this.cvs.get(
                  userId,
                  (await this.prisma.cv.findFirst({
                    where: { userId },
                    orderBy: { updatedAt: 'desc' },
                    select: { id: true },
                  }))!.id,
                )
              : null;
          if (!row) {
            result = { error: 'NOT_FOUND' };
            break;
          }
          const content = row.cv.content as Record<string, unknown>;
          result = {
            title: row.cv.title,
            targetJob: row.cv.targetJob,
            content: {
              headline: content.headline,
              summary: content.summary,
              achievements: content.achievements,
              skills: content.skills,
              languages: content.languages,
              education: content.education,
              experience: content.experience,
              projects: content.projects,
              certifications: content.certifications,
              activities: content.activities,
              publications: content.publications,
            },
          };
          break;
        }
        case 'search_jobs': {
          const input = Object.assign(new SearchJobsDto(), {
            q: asString(args.query),
            location: asString(args.location),
            remoteOnly: args.remoteOnly === true,
          });
          const found = await this.jobs.search(userId, input);
          const items = found.jobs.slice(0, Number(args.limit)).map((job) => {
            context.seenJobs.set(`${job.source}:${job.externalId}`, {
              title: job.title,
              company: job.company,
            });
            return {
              title: job.title,
              company: job.company,
              location: job.location,
              remote: job.remote,
              salary: { min: job.salaryMin, max: job.salaryMax, currency: job.salaryCurrency },
              postedAt: job.postedAt,
              url: job.url,
              matchScore: job.score,
              matchedSkills: job.matchedSkills,
              reasons: job.reasons,
              description: job.description.slice(0, 300),
              source: job.source,
              externalId: job.externalId,
            };
          });
          result = { items, truncated: found.jobs.length > items.length };
          break;
        }
        case 'list_saved_jobs': {
          const rows = await this.prisma.userJob.findMany({
            where: { userId, ...(args.status ? { status: args.status as never } : {}) },
            orderBy: { updatedAt: 'desc' },
            take: 30,
            select: { snapshot: true, status: true, notes: true, source: true, externalId: true },
          });
          result = {
            items: rows.map((row) => {
              const snap = row.snapshot as Record<string, unknown>;
              return {
                title: asString(snap.title),
                company: asString(snap.company),
                status: row.status,
                notesLength: row.notes.length,
                source: row.source,
                externalId: row.externalId,
              };
            }),
          };
          break;
        }
        case 'get_job': {
          const row = await this.prisma.userJob.findFirst({
            where: { userId, source: args.source as never, externalId: asString(args.externalId) },
            select: { snapshot: true, source: true, externalId: true },
          });
          if (row) {
            const snapshot = row.snapshot as Record<string, unknown>;
            context.seenJobs.set(`${row.source}:${row.externalId}`, {
              title: asString(snapshot.title),
              company: asString(snapshot.company),
            });
          }
          if (row) {
            const snap = row.snapshot as Record<string, unknown>;
            result = {
              title: snap.title,
              company: snap.company,
              location: snap.location,
              url: snap.url,
              source: row.source,
              externalId: row.externalId,
              description: asString(snap.description).slice(0, 1500),
            };
          } else {
            const cached = await this.redis.get(
              `jobs:v1:item:${asString(args.source)}:${asString(args.externalId)}`,
            );
            if (cached) {
              const job = JSON.parse(cached) as Record<string, unknown>;
              result = {
                title: job.title,
                company: job.company,
                location: job.location,
                url: job.url,
                source: args.source,
                externalId: args.externalId,
                description: asString(job.description).slice(0, 1500),
              };
              context.seenJobs.set(`${asString(args.source)}:${asString(args.externalId)}`, {
                title: asString(job.title),
                company: asString(job.company),
              });
            } else result = { error: 'NOT_FOUND' };
          }
          break;
        }
        case 'skill_gap': {
          let text = typeof args.text === 'string' ? args.text : '';
          if (args.externalId && args.source) {
            const row = await this.prisma.userJob.findFirst({
              where: {
                userId,
                source: args.source as never,
                externalId: asString(args.externalId),
              },
              select: { snapshot: true },
            });
            if (row) {
              text = asString((row.snapshot as Record<string, unknown>).description);
            } else {
              const cached = await this.redis.get(
                `jobs:v1:item:${asString(args.source)}:${asString(args.externalId)}`,
              );
              text = cached
                ? asString((JSON.parse(cached) as Record<string, unknown>).description)
                : '';
            }
          }
          const profile = (await this.profile.getProfile(userId)).profile;
          result = skillGap(profile.skills, text);
          break;
        }
        case 'list_repo_analyses': {
          const rows = await this.prisma.repoAnalysis.findMany({
            where: { userId },
            include: { repo: true },
            orderBy: { analyzedAt: 'desc' },
            take: 30,
          });
          result = {
            items: rows.map((row) => ({
              repoId: row.repoId,
              fullName: row.repo.fullName,
              language: row.repo.language,
              analyzedAt: row.analyzedAt,
              summary: asString((row.result as Record<string, unknown>).summary).slice(0, 200),
              technologies: (row.result as Record<string, unknown>).technologies ?? [],
            })),
          };
          break;
        }
        case 'get_repo_analysis': {
          const row = await this.prisma.repoAnalysis.findFirst({
            where: { userId, repoId: asString(args.repoId) },
            select: { result: true },
          });
          if (!row) {
            result = { error: 'NOT_FOUND' };
            break;
          }
          const analysis = row.result as Record<string, unknown>;
          result = {
            summary: analysis.summary,
            technologies: analysis.technologies,
            features: analysis.features,
            architecture: analysis.architecture,
            highlights: analysis.highlights,
          };
          break;
        }
        case 'list_inbox': {
          const rows = await this.inbox.list(userId, {
            category: args.category as never,
            limit: Number(args.limit),
          });
          result = {
            items: rows.items.map(
              ({ category, company, summary, actionRequired, importantDates, receivedAt }) => ({
                category,
                company,
                summary,
                actionRequired,
                importantDates,
                receivedAt,
              }),
            ),
          };
          break;
        }
        case 'list_linkedin_drafts': {
          const rows = await this.prisma.linkedInPost.findMany({
            where: { userId },
            orderBy: { updatedAt: 'desc' },
            take: Number(args.limit),
            select: { status: true, aiGenerated: true, content: true },
          });
          result = {
            items: rows.map((row) => ({
              status: row.status,
              aiGenerated: row.aiGenerated,
              text: row.content.slice(0, 120),
            })),
          };
          break;
        }
        case 'search_my_data': {
          const escaped = asString(args.query).replace(/[!%_]/g, (character) => `!${character}`);
          const pattern = `%${escaped}%`;
          const hits = await this.prisma.$queryRaw<
            Array<{ source: string; id: string; snippet: string }>
          >`
            SELECT source, id, left(content, 160) AS snippet FROM (
              SELECT 'repo_analysis'::text AS source, id::text AS id, coalesce(result->>'summary', '') AS content FROM repo_analyses WHERE user_id = ${userId}::uuid
              UNION ALL SELECT 'saved_job', id::text, coalesce(snapshot->>'title', '') || ' ' || coalesce(snapshot->>'description', '') FROM user_jobs WHERE user_id = ${userId}::uuid
              UNION ALL SELECT 'cv', id::text, coalesce(content->>'summary', '') FROM cvs WHERE user_id = ${userId}::uuid
              UNION ALL SELECT 'inbox', id::text, coalesce(summary, '') FROM email_messages WHERE user_id = ${userId}::uuid
              UNION ALL SELECT 'linkedin_draft', id::text, content FROM linkedin_posts WHERE user_id = ${userId}::uuid
            ) AS user_data WHERE content ILIKE ${pattern} ESCAPE '!' LIMIT 10`;
          result = { items: hits };
          break;
        }
        default:
          result = { error: 'UNKNOWN_TOOL' };
      }
      return this.cap(result, userId);
    } catch {
      return { error: 'TOOL_UNAVAILABLE' };
    }
  }

  private async cap(value: unknown, userId: string): Promise<unknown> {
    const profile = (await this.profile.getProfile(userId)).profile;
    const privateValues = [
      profile.fullName,
      profile.contactEmail,
      profile.phone,
      profile.location,
      profile.linkedinUrl,
      profile.githubUrl,
      profile.referencesText,
    ].filter((entry) => entry.trim().length > 0);
    const scrub = (entry: unknown): unknown => {
      if (typeof entry === 'string') {
        let safe = stripControlCharacters(entry)
          .replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/gi, '[private]')
          .replace(/(?:\+?\d[\d\s().-]{7,}\d)/g, '[private]');
        for (const privateValue of privateValues) safe = safe.split(privateValue).join('[private]');
        return safe;
      }
      if (Array.isArray(entry)) return entry.map(scrub);
      if (entry && typeof entry === 'object')
        return Object.fromEntries(Object.entries(entry).map(([key, child]) => [key, scrub(child)]));
      return entry;
    };
    value = scrub(value);
    const limit = this.config.assistantToolOutputChars;
    const data = JSON.stringify(value);
    if (data.length <= limit) return value;
    if (
      value &&
      typeof value === 'object' &&
      'items' in value &&
      Array.isArray((value as { items: unknown[] }).items)
    ) {
      const items = [...(value as { items: unknown[] }).items];
      while (items.length && JSON.stringify({ items, truncated: true }).length > limit) items.pop();
      return { items, truncated: true };
    }
    return { error: 'OUTPUT_LIMIT', truncated: true };
  }
}
