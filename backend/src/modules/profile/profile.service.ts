import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { ApiErrorException } from '../../common/api-error.exception';
import { ApiErrorCode } from '../../common/error-codes';
import { PrismaService } from '../../prisma/prisma.service';
import type { ReplaceProfileDto } from './dto/profile.dto';
import { emptyProfile, fromRows, toWriteData, type ProfileResponse } from './profile.mapper';

function conflict(): ApiErrorException {
  return new ApiErrorException(409, ApiErrorCode.CONFLICT, 'Profile version conflict');
}

function isCreateRace(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    (error.code === 'P2002' || error.code === 'P2034')
  );
}

@Injectable()
export class ProfileService {
  constructor(private readonly prisma: PrismaService) {}

  async getProfile(userId: string): Promise<ProfileResponse> {
    const [profile, education, experiences, projects, items, skills, languages] = await Promise.all(
      [
        this.prisma.profile.findUnique({ where: { userId } }),
        this.prisma.education.findMany({
          where: { userId },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        }),
        this.prisma.experience.findMany({
          where: { userId },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        }),
        this.prisma.project.findMany({
          where: { userId },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        }),
        this.prisma.profileItem.findMany({
          where: { userId },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        }),
        this.prisma.profileSkill.findMany({
          where: { userId },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        }),
        this.prisma.profileLanguage.findMany({
          where: { userId },
          orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
        }),
      ],
    );

    if (profile === null) {
      return emptyProfile();
    }

    return fromRows({ profile, education, experiences, projects, items, skills, languages });
  }

  async replaceProfile(userId: string, input: ReplaceProfileDto): Promise<ProfileResponse> {
    const write = toWriteData(input, userId);

    try {
      return await this.prisma.$transaction(
        async (tx) => {
          const existing = await tx.profile.findUnique({ where: { userId } });

          if (input.version === 0) {
            if (existing !== null) {
              throw conflict();
            }
            await tx.profile.create({ data: { ...write.profile, userId, version: 1 } });
          } else {
            if (existing === null || existing.version !== input.version) {
              throw conflict();
            }
            const updated = await tx.profile.updateMany({
              where: { userId, version: input.version },
              data: { ...write.profile, version: { increment: 1 } },
            });
            if (updated.count !== 1) {
              throw conflict();
            }
          }

          await tx.education.deleteMany({ where: { userId } });
          await tx.experience.deleteMany({ where: { userId } });
          await tx.project.deleteMany({ where: { userId } });
          await tx.profileItem.deleteMany({ where: { userId } });
          await tx.profileSkill.deleteMany({ where: { userId } });
          await tx.profileLanguage.deleteMany({ where: { userId } });

          if (write.education.length > 0) {
            await tx.education.createMany({ data: write.education });
          }
          if (write.experiences.length > 0) {
            await tx.experience.createMany({ data: write.experiences });
          }
          if (write.projects.length > 0) {
            await tx.project.createMany({ data: write.projects });
          }
          if (write.items.length > 0) {
            await tx.profileItem.createMany({ data: write.items });
          }
          if (write.skills.length > 0) {
            await tx.profileSkill.createMany({ data: write.skills });
          }
          if (write.languages.length > 0) {
            await tx.profileLanguage.createMany({ data: write.languages });
          }
          const [profile, education, experiences, projects, items, skills, languages] =
            await Promise.all([
              tx.profile.findUnique({ where: { userId } }),
              tx.education.findMany({
                where: { userId },
                orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
              }),
              tx.experience.findMany({
                where: { userId },
                orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
              }),
              tx.project.findMany({
                where: { userId },
                orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }],
              }),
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

          if (profile === null) {
            return emptyProfile();
          }
          return fromRows({ profile, education, experiences, projects, items, skills, languages });
        },
        { maxWait: 5000, timeout: 15000 },
      );
    } catch (error) {
      if (error instanceof ApiErrorException) throw error;
      if (isCreateRace(error)) throw conflict();
      throw error;
    }
  }
}
