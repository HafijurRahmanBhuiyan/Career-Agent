import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { ApiErrorException } from '../../common/api-error.exception';
import { ApiErrorCode } from '../../common/error-codes';
import { ApiValidationException } from '../../common/validation';
import { FixedWindowLimiter } from '../../common/fixed-window-limiter';
import { PrismaService } from '../../prisma/prisma.service';
import { emptyProfile, fromRows, type ProfileResponse } from '../profile/profile.mapper';
import type { CvReplaceDto, CvVersionDto, CreateCvDto } from './dto/cv.dto';
import {
  CV_CONTENT_MAX_BYTES,
  CV_LIMIT_PER_USER,
  CV_PDF_LIMIT_PER_MINUTE,
  CV_PDF_LIMIT_WINDOW_MS,
  CV_TEMPLATE_KEY,
} from './cv.constants';
import { contentFromProfile, cvResponse, listItem, normalizeCvContent } from './cv.mapper';

function notFound(): ApiErrorException {
  return new ApiErrorException(404, ApiErrorCode.NOT_FOUND, 'Not found');
}

function conflict(): ApiErrorException {
  return new ApiErrorException(409, ApiErrorCode.CONFLICT, 'CV version conflict');
}

function profileRequired(): ApiErrorException {
  return new ApiErrorException(
    422,
    ApiErrorCode.PROFILE_REQUIRED,
    'Create a profile before creating a CV',
  );
}

function limitReached(): ApiErrorException {
  return new ApiErrorException(422, ApiErrorCode.LIMIT_REACHED, 'You have reached the 20 CV limit');
}

@Injectable()
export class CvService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly limiter: FixedWindowLimiter,
  ) {}

  async list(userId: string) {
    const cvs = await this.prisma.cv.findMany({
      where: { userId },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      select: { id: true, title: true, background: true, updatedAt: true, version: true },
    });
    return { items: cvs.map(listItem), limit: CV_LIMIT_PER_USER };
  }

  async get(userId: string, id: string) {
    const cv = await this.prisma.cv.findFirst({ where: { id, userId } });
    if (cv === null) throw notFound();
    return cvResponse(cv);
  }

  async create(userId: string, input: CreateCvDto) {
    const title = input.title.trim();
    const cv = await this.prisma.$transaction(
      async (tx) => {
        await this.lockUser(tx, userId);
        const profile = await this.readProfile(tx, userId);
        if (profile.version === 0) throw profileRequired();
        await this.ensureCapacity(tx, userId);
        const content = contentFromProfile(profile.profile);
        this.ensureContentSize(content);
        return tx.cv.create({
          data: {
            userId,
            title,
            background: profile.profile.background,
            hiddenSections: profile.profile.hiddenSections,
            targetJob: '',
            templateKey: CV_TEMPLATE_KEY,
            content: content as unknown as Prisma.InputJsonValue,
            version: 1,
          },
        });
      },
      { maxWait: 5000, timeout: 15000 },
    );
    return cvResponse(cv);
  }

  async duplicate(userId: string, id: string) {
    const cv = await this.prisma.$transaction(
      async (tx) => {
        await this.lockUser(tx, userId);
        const source = await tx.cv.findFirst({ where: { id, userId } });
        if (source === null) throw notFound();
        await this.ensureCapacity(tx, userId);
        const title = `Copy of ${source.title}`.slice(0, 120);
        return tx.cv.create({
          data: {
            userId,
            title,
            background: source.background,
            templateKey: source.templateKey,
            hiddenSections: source.hiddenSections,
            targetJob: source.targetJob,
            content: source.content as Prisma.InputJsonValue,
            version: 1,
          },
        });
      },
      { maxWait: 5000, timeout: 15000 },
    );
    return cvResponse(cv);
  }

  async refreshFromProfile(userId: string, id: string, input: CvVersionDto) {
    const cv = await this.prisma.$transaction(
      async (tx) => {
        const current = await tx.cv.findFirst({ where: { id, userId } });
        if (current === null) throw notFound();
        if (current.version !== input.version) throw conflict();
        const profile = await this.readProfile(tx, userId);
        if (profile.version === 0) throw profileRequired();
        const content = contentFromProfile(profile.profile);
        this.ensureContentSize(content);
        const updated = await tx.cv.updateMany({
          where: { id, userId, version: input.version },
          data: { content: content as unknown as Prisma.InputJsonValue, version: { increment: 1 } },
        });
        if (updated.count !== 1) throw conflict();
        return tx.cv.findFirstOrThrow({ where: { id, userId } });
      },
      { maxWait: 5000, timeout: 15000 },
    );
    return cvResponse(cv);
  }

  async replace(userId: string, id: string, input: CvReplaceDto) {
    const content = normalizeCvContent(input.content);
    this.ensureContentSize(content);
    const cv = await this.prisma.$transaction(
      async (tx) => {
        const current = await tx.cv.findFirst({ where: { id, userId } });
        if (current === null) throw notFound();
        if (current.version !== input.version) throw conflict();
        const updated = await tx.cv.updateMany({
          where: { id, userId, version: input.version },
          data: {
            title: input.title.trim(),
            background: input.background,
            hiddenSections: input.hiddenSections,
            targetJob: input.targetJob,
            content: content as unknown as Prisma.InputJsonValue,
            version: { increment: 1 },
          },
        });
        if (updated.count !== 1) throw conflict();
        return tx.cv.findFirstOrThrow({ where: { id, userId } });
      },
      { maxWait: 5000, timeout: 15000 },
    );
    return cvResponse(cv);
  }

  async remove(userId: string, id: string): Promise<void> {
    const deleted = await this.prisma.cv.deleteMany({ where: { id, userId } });
    if (deleted.count !== 1) throw notFound();
  }

  async forPdf(userId: string, id: string) {
    const cv = await this.prisma.cv.findFirst({ where: { id, userId } });
    if (cv === null) throw notFound();
    this.limiter.consume(
      `cv-pdf:${userId}`,
      CV_PDF_LIMIT_PER_MINUTE,
      CV_PDF_LIMIT_WINDOW_MS,
      () => {
        throw new ApiErrorException(429, ApiErrorCode.RATE_LIMITED, 'Too many PDF requests');
      },
    );
    return cv;
  }

  async readProfile(tx: Prisma.TransactionClient, userId: string): Promise<ProfileResponse> {
    const profile = await tx.profile.findUnique({ where: { userId } });
    if (profile === null) return emptyProfile();
    const [education, experiences, projects, items, skills, languages] = await Promise.all([
      tx.education.findMany({ where: { userId }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] }),
      tx.experience.findMany({ where: { userId }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] }),
      tx.project.findMany({ where: { userId }, orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }] }),
      tx.profileItem.findMany({
        where: { userId },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      }),
      tx.profileSkill.findMany({
        where: { userId },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      }),
      tx.profileLanguage.findMany({
        where: { userId },
        orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
      }),
    ]);
    return fromRows({ profile, education, experiences, projects, items, skills, languages });
  }

  private async lockUser(tx: Prisma.TransactionClient, userId: string): Promise<void> {
    await tx.$queryRaw`
      WITH advisory_lock AS MATERIALIZED (
        SELECT pg_advisory_xact_lock(hashtextextended(${userId}, 0))
      )
      SELECT 1 FROM advisory_lock
    `;
  }

  private async ensureCapacity(tx: Prisma.TransactionClient, userId: string): Promise<void> {
    const count = await tx.cv.count({ where: { userId } });
    if (count >= CV_LIMIT_PER_USER) throw limitReached();
  }

  private ensureContentSize(content: unknown): void {
    if (Buffer.byteLength(JSON.stringify(content), 'utf8') > CV_CONTENT_MAX_BYTES) {
      throw new ApiValidationException([
        {
          field: 'content',
          message: `must serialize to no more than ${CV_CONTENT_MAX_BYTES} bytes`,
        },
      ]);
    }
  }
}
