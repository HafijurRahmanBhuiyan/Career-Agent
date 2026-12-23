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

export interface GoogleAccount {
  sub: string;
  email: string;
}
export interface GoogleTokens {
  accessToken: string;
  refreshToken: string | null;
  expiresIn: number | null;
  scope: string | null;
}

const githubWhere = (userId: string) => ({
  userId_provider: { userId, provider: 'GITHUB' as const },
});
const gmailWhere = (userId: string) => ({
  userId_provider: { userId, provider: 'GMAIL' as const },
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

  findGmail(userId: string) {
    return this.prisma.oAuthConnection.findUnique({
      where: gmailWhere(userId),
      select: {
        id: true,
        userId: true,
        providerAccountId: true,
        providerLogin: true,
        scopes: true,
        accessTokenEnc: true,
        refreshTokenEnc: true,
        accessExpiresAt: true,
        status: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }
  findGmailAccount(sub: string) {
    return this.prisma.oAuthConnection.findUnique({
      where: { provider_providerAccountId: { provider: 'GMAIL', providerAccountId: sub } },
      select: { userId: true },
    });
  }
  async saveGmail(
    userId: string,
    account: GoogleAccount,
    scopes: string[],
    tokens: GoogleTokens,
    aiConsentAt: Date,
  ): Promise<void> {
    const existing = await this.prisma.oAuthConnection.findUnique({
      where: gmailWhere(userId),
      select: { id: true },
    });
    const connectionId = existing?.id ?? uuidv7();
    const context = tokenContext(userId, connectionId);
    const accessTokenEnc = this.encryption.encrypt(tokens.accessToken, context);
    const refreshTokenEnc = tokens.refreshToken
      ? this.encryption.encrypt(tokens.refreshToken, context)
      : null;
    const accessExpiresAt = tokens.expiresIn
      ? new Date(Date.now() + tokens.expiresIn * 1000)
      : null;
    await this.prisma.$transaction(async (tx) => {
      await tx.oAuthConnection.upsert({
        where: gmailWhere(userId),
        create: {
          id: connectionId,
          userId,
          provider: 'GMAIL',
          providerAccountId: account.sub,
          providerLogin: account.email,
          avatarUrl: null,
          scopes,
          accessTokenEnc,
          refreshTokenEnc,
          accessExpiresAt,
          status: 'ACTIVE',
          lastUsedAt: new Date(),
        },
        update: {
          providerAccountId: account.sub,
          providerLogin: account.email,
          avatarUrl: null,
          scopes,
          accessTokenEnc,
          refreshTokenEnc,
          accessExpiresAt,
          status: 'ACTIVE',
          lastUsedAt: new Date(),
        },
      });
      await tx.emailSyncState.upsert({
        where: { connectionId },
        create: { connectionId, userId, aiConsentAt },
        update: { userId, aiConsentAt, lastErrorCode: null },
      });
    });
  }
  async markGmailNeedsReauth(userId: string): Promise<void> {
    await this.prisma.oAuthConnection.updateMany({
      where: { userId, provider: 'GMAIL', status: 'ACTIVE' },
      data: { status: 'NEEDS_REAUTH' },
    });
  }
  async updateGmailTokens(
    userId: string,
    connectionId: string,
    tokens: { accessToken: string; refreshToken?: string | null; expiresIn?: number | null },
  ): Promise<void> {
    const context = tokenContext(userId, connectionId);
    const data: Prisma.OAuthConnectionUpdateInput = {
      accessTokenEnc: this.encryption.encrypt(tokens.accessToken, context),
      accessExpiresAt: tokens.expiresIn ? new Date(Date.now() + tokens.expiresIn * 1000) : null,
      status: 'ACTIVE',
      lastUsedAt: new Date(),
    };
    if (tokens.refreshToken)
      data.refreshTokenEnc = this.encryption.encrypt(tokens.refreshToken, context);
    await this.prisma.oAuthConnection.update({ where: { id: connectionId }, data });
  }
  async deleteGmail(userId: string): Promise<boolean> {
    const deleted = await this.prisma.oAuthConnection.deleteMany({
      where: { userId, provider: 'GMAIL' },
    });
    return deleted.count > 0;
  }

  decryptToken(connection: { userId: string; id: string }, encrypted: string): string {
    return this.encryption.decrypt(encrypted, tokenContext(connection.userId, connection.id));
  }
}
