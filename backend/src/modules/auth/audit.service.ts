import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import type { AuditAction } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { truncateUserAgent } from './tokens';

export interface AuditRecord {
  userId?: string | null;
  action: AuditAction;
  reason?: string | null;
  requestId: string;
  userAgent?: string;
  metadata?: Record<string, unknown>;
}

@Injectable()
export class AuditService {
  private readonly logger = new Logger(AuditService.name);

  constructor(private readonly prisma: PrismaService) {}

  async record(record: AuditRecord): Promise<void> {
    try {
      await this.prisma.auditLog.create({
        data: {
          userId: record.userId ?? null,
          action: record.action,
          reason: record.reason ?? null,
          requestId: record.requestId.slice(0, 64) || 'unknown',
          userAgent: truncateUserAgent(record.userAgent),
          metadata: (record.metadata ?? {}) as Prisma.InputJsonValue,
        },
      });
    } catch {
      this.logger.error({ action: record.action }, 'Failed to write audit log');
    }
  }
}
