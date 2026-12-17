import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import { uuidv7 } from '../../common/uuidv7';
import { EncryptionService } from '../secrets/encryption.service';
import { PrismaService } from '../../prisma/prisma.service';

export interface GithubAccount {
  providerAccountId: string;
  login: string;
  avatarUrl: string | null;
}
export interface GithubTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresIn: number | null;
}

const githubWhere = (userId: string) => ({
  userId_provider: { userId, provider: 'GITHUB' as const },
});
const tokenContext = (userId: string, connectionId: string) =>
  `oauth-token:${userId}:${connectionId}`;

@Injectable()
export class OAuthConnectionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly encryption: EncryptionService,
  ) {}

  findGithub(userId: string) {
    return this.prisma.oAuthConnection.findUnique({
      where: githubWhere(userId),
      select: {
        id: true,
        userId: true,
        providerAccountId: true,
        providerLogin: true,
        avatarUrl: true,
        scopes: true,
        accessTokenEnc: true,
        refreshTokenEnc: true,
        accessExpiresAt: true,
        status: true,
        lastUsedAt: true,
        createdAt: true,
      },
    });
  }

  findLinkedin(userId: string) {
    return this.prisma.oAuthConnection.findUnique({
      where: { userId_provider: { userId, provider: 'LINKEDIN' } },
      select: {
        id: true,
        userId: true,
        providerAccountId: true,
        providerLogin: true,
        avatarUrl: true,
        scopes: true,
        accessTokenEnc: true,
        refreshTokenEnc: true,
        accessExpiresAt: true,
        status: true,
        lastUsedAt: true,
        createdAt: true,
      },
    });
  }

  findLinkedinAccount(providerAccountId: string) {
    return this.prisma.oAuthConnection.findUnique({
      where: { provider_providerAccountId: { provider: 'LINKEDIN', providerAccountId } },
      select: { id: true, userId: true },
    });
  }

  async saveLinkedin(
    userId: string,
    account: { sub: string; name: string; picture: string | null },
    scopes: string[],
    accessToken: string,
    expiresIn: number,
  ) {
    const existing = await this.prisma.oAuthConnection.findUnique({
      where: { userId_provider: { userId, provider: 'LINKEDIN' } },
      select: { id: true },
    });
    const id = existing?.id ?? uuidv7();
    const accessTokenEnc = this.encryption.encrypt(accessToken, tokenContext(userId, id));
    const accessExpiresAt = new Date(Date.now() + expiresIn * 1000);
    return this.prisma.oAuthConnection.upsert({
      where: { userId_provider: { userId, provider: 'LINKEDIN' } },
      create: {
        id,
        userId,
        provider: 'LINKEDIN',
        providerAccountId: account.sub,
        providerLogin: account.name.slice(0, 100),
        avatarUrl: account.picture,
        scopes,
        accessTokenEnc,
        refreshTokenEnc: null,
        accessExpiresAt,
        status: 'ACTIVE',
      },
      update: {
        providerAccountId: account.sub,
        providerLogin: account.name.slice(0, 100),
        avatarUrl: account.picture,
        scopes,
        accessTokenEnc,
        refreshTokenEnc: null,
        accessExpiresAt,
        status: 'ACTIVE',
        lastUsedAt: null,
      },
      select: { id: true, userId: true, providerAccountId: true },
    });
  }

  findGithubAccount(providerAccountId: string) {
    return this.prisma.oAuthConnection.findUnique({
      where: { provider_providerAccountId: { provider: 'GITHUB', providerAccountId } },
      select: { id: true, userId: true },
    });
  }

  async saveGithub(userId: string, account: GithubAccount, scopes: string[], tokens: GithubTokens) {
    const existing = await this.prisma.oAuthConnection.findUnique({
      where: githubWhere(userId),
      select: { id: true, providerAccountId: true },
    });
    const id = existing?.id ?? uuidv7();
    const context = tokenContext(userId, id);
    const accessTokenEnc = this.encryption.encrypt(tokens.accessToken, context);
    const refreshTokenEnc = tokens.refreshToken
      ? this.encryption.encrypt(tokens.refreshToken, context)
      : null;
    const accessExpiresAt =
      tokens.expiresIn && tokens.expiresIn > 0
        ? new Date(Date.now() + tokens.expiresIn * 1000)
        : null;
    return this.prisma.$transaction(async (tx) => {
      if (existing && existing.providerAccountId !== account.providerAccountId) {
        await tx.githubRepo.deleteMany({ where: { userId, connectionId: id } });
      }
      return tx.oAuthConnection.upsert({
        where: githubWhere(userId),
        create: {
          id,
          userId,
          provider: 'GITHUB',
          providerAccountId: account.providerAccountId,
          providerLogin: account.login,
          avatarUrl: account.avatarUrl,
          scopes,
          accessTokenEnc,
          refreshTokenEnc,
          accessExpiresAt,
          status: 'ACTIVE',
        },
        update: {
          providerAccountId: account.providerAccountId,
          providerLogin: account.login,
          avatarUrl: account.avatarUrl,
          scopes,
          accessTokenEnc,
          refreshTokenEnc,
          accessExpiresAt,
          status: 'ACTIVE',
          lastUsedAt: null,
        },
        select: { id: true, userId: true, providerAccountId: true },
      });
    });
  }

  accessToken(connection: { userId: string; id: string; accessTokenEnc: string }): string {
    return this.encryption.decrypt(
      connection.accessTokenEnc,
      tokenContext(connection.userId, connection.id),
    );
  }

  async markNeedsReauth(userId: string): Promise<void> {
    await this.prisma.oAuthConnection.updateMany({
      where: { userId, provider: 'GITHUB' },
      data: { status: 'NEEDS_REAUTH' },
    });
  }

  async markLinkedinNeedsReauth(userId: string): Promise<void> {
    await this.prisma.oAuthConnection.updateMany({
      where: { userId, provider: 'LINKEDIN' },
      data: { status: 'NEEDS_REAUTH' },
    });
  }

  async markUsed(id: string): Promise<void> {
    await this.prisma.oAuthConnection.update({
      where: { id },
      data: { lastUsedAt: new Date() },
    });
  }

  async deleteGithub(userId: string): Promise<{ id: string; accessToken: string | null } | null> {
    const connection = await this.prisma.oAuthConnection.findUnique({
      where: githubWhere(userId),
      select: { id: true, userId: true, accessTokenEnc: true },
    });
    if (!connection) return null;
    let accessToken: string | null = null;
    try {
      accessToken = this.accessToken(connection);
    } catch {
      accessToken = null;
    }
    await this.prisma.oAuthConnection.delete({ where: { id: connection.id } });
    return { id: connection.id, accessToken };
  }

  async deleteLinkedin(userId: string): Promise<{ id: string } | null> {
    const connection = await this.prisma.oAuthConnection.findUnique({
      where: { userId_provider: { userId, provider: 'LINKEDIN' } },
      select: { id: true },
    });
    if (!connection) return null;
    await this.prisma.oAuthConnection.delete({ where: { id: connection.id } });
    return { id: connection.id };
  }

  isUniqueAccountConflict(error: unknown): boolean {
    return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
  }
}
