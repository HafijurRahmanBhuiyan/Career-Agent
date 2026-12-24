import { Injectable } from '@nestjs/common';
import { ApiErrorException } from '../../common/api-error.exception';
import { ApiErrorCode } from '../../common/error-codes';
import { Prisma, type EmailCategory, type EmailMessage } from '../../generated/prisma/client';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../redis/redis.service';
import { escapeLike, gmailSeenKey, isGmailJobAlert } from './gmail.helpers';

const apiError = (status: number, code: ApiErrorCode, message: string) =>
  new ApiErrorException(status, code, message);

type SummaryRow = {
  emailId: string;
  label: string;
  dateText: string;
  iso: string | null;
  subject: string;
  category: string;
};
type EmailItem = {
  id: string;
  gmailMessageId: string;
  threadId: string;
  fromName: string | null;
  fromAddress: string;
  subject: string;
  receivedAt: string;
  category: string;
  company: string | null;
  summary: string;
  actionRequired: boolean;
  actionText: string | null;
  handled: boolean;
  importantDates: Array<{ label: string; dateText: string; iso: string | null }>;
  classifiedAt: string;
};

@Injectable()
export class GmailInboxService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
  ) {}

  async summary(userId: string) {
    const [total, unhandledActions, rows, upcoming, alerts] = await Promise.all([
      this.prisma.emailMessage.count({ where: { userId } }),
      this.prisma.emailMessage.count({ where: { userId, actionRequired: true, handled: false } }),
      this.prisma.emailMessage.groupBy({
        by: ['category'],
        where: { userId },
        _count: { _all: true },
      }),
      this.prisma.$queryRaw<SummaryRow[]>`
        SELECT m.id as "emailId", d->>'label' as label, d->>'dateText' as "dateText",
          CASE
            WHEN d->>'iso' IS NULL THEN NULL
            WHEN d->>'iso' ~ '^\\d{4}-\\d{2}-\\d{2}$' THEN d->>'iso'
            ELSE (d->>'iso')::timestamptz::text
          END as iso,
          m.subject, m.category::text as category
        FROM email_messages m, jsonb_array_elements(m.important_dates) d
        WHERE m.user_id = ${userId}::uuid
          AND (d->>'iso') IS NOT NULL
          AND CASE
            WHEN d->>'iso' ~ '^\\d{4}-\\d{2}-\\d{2}$' THEN (d->>'iso')::date >= CURRENT_DATE
            ELSE (d->>'iso')::timestamptz >= NOW()
          END
        ORDER BY CASE
          WHEN d->>'iso' ~ '^\\d{4}-\\d{2}-\\d{2}$'
            THEN (d->>'iso')::date::timestamp AT TIME ZONE 'UTC'
          ELSE (d->>'iso')::timestamptz
        END ASC
        LIMIT 10
      `.catch((): SummaryRow[] => []),
      this.prisma.emailMessage.findMany({
        where: { userId },
        select: { fromAddress: true, subject: true },
      }),
    ]);
    const byCategory: Record<string, number> = {
      INTERVIEW: 0,
      ASSESSMENT: 0,
      OFFER: 0,
      APPLICATION_UPDATE: 0,
      REJECTION: 0,
      OTHER_CAREER: 0,
    };
    for (const r of rows) byCategory[String(r.category)] = r._count._all;
    return {
      total,
      unhandledActions,
      byCategory,
      jobAlertCount: alerts.filter((email) => isGmailJobAlert(email)).length,
      upcoming: upcoming.map((u) => ({
        emailId: u.emailId,
        label: String(u.label ?? ''),
        dateText: String(u.dateText ?? ''),
        iso: u.iso
          ? /^\d{4}-\d{2}-\d{2}$/.test(u.iso)
            ? u.iso
            : new Date(u.iso).toISOString()
          : null,
        subject: u.subject,
        category: u.category,
      })),
    };
  }

  async list(
    userId: string,
    q: {
      category?: string;
      needsAction?: boolean;
      handled?: boolean;
      q?: string;
      cursor?: string;
      limit?: number;
    },
  ) {
    const limit = Math.min(50, Math.max(1, q.limit ?? 25));
    const where: Prisma.EmailMessageWhereInput = { userId };
    if (q.category) where.category = q.category as EmailCategory;
    if (q.needsAction !== undefined) where.actionRequired = q.needsAction;
    if (q.handled !== undefined) where.handled = q.handled;
    if (q.q && q.q.trim()) {
      const needle = escapeLike(q.q.trim().slice(0, 100));
      where.OR = [
        { subject: { contains: needle, mode: 'insensitive' } },
        { summary: { contains: needle, mode: 'insensitive' } },
        { fromName: { contains: needle, mode: 'insensitive' } },
        { fromAddress: { contains: needle, mode: 'insensitive' } },
        { company: { contains: needle, mode: 'insensitive' } },
      ];
    }
    const cursor = decodeCursor(q.cursor);
    if (cursor) {
      where.AND = [
        {
          OR: [
            { receivedAt: { lt: cursor.receivedAt } },
            { receivedAt: cursor.receivedAt, id: { lt: cursor.id } },
          ],
        },
      ];
    }
    const rows = await this.prisma.emailMessage.findMany({
      where,
      orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const items = rows.slice(0, limit).map((r) => this.toItem(r));
    const next = rows.length > limit ? rows[limit - 1] : null;
    const matchingAlerts = await this.prisma.emailMessage.findMany({
      where: { userId },
      select: { fromAddress: true, subject: true },
    });
    return {
      items,
      nextCursor: next ? encodeCursor({ receivedAt: next.receivedAt, id: next.id }) : null,
      jobAlertCount: matchingAlerts.filter((email) => isGmailJobAlert(email)).length,
    };
  }

  async updateHandled(userId: string, id: string, handled: boolean) {
    const existing = await this.prisma.emailMessage.findFirst({ where: { id, userId } });
    if (!existing) throw apiError(404, ApiErrorCode.NOT_FOUND, 'Email not found');
    const row = await this.prisma.emailMessage.update({ where: { id }, data: { handled } });
    return this.toItem(row);
  }

  async remove(userId: string, id: string): Promise<void> {
    const existing = await this.prisma.emailMessage.findFirst({
      where: { id, userId },
      select: { id: true, connectionId: true, gmailMessageId: true },
    });
    if (!existing) throw apiError(404, ApiErrorCode.NOT_FOUND, 'Email not found');
    await this.prisma.emailMessage.delete({ where: { id } });
    await this.redis.client
      .sadd(gmailSeenKey(existing.connectionId), existing.gmailMessageId)
      .catch(() => undefined);
    await this.redis.client
      .expire(gmailSeenKey(existing.connectionId), 30 * 24 * 3600)
      .catch(() => undefined);
  }

  async cleanupAlerts(userId: string): Promise<{ removed: number }> {
    const rows = await this.prisma.emailMessage.findMany({
      where: { userId },
      select: {
        id: true,
        connectionId: true,
        gmailMessageId: true,
        fromAddress: true,
        subject: true,
      },
    });
    const matches = rows.filter((email) => isGmailJobAlert(email));
    if (matches.length === 0) return { removed: 0 };
    await this.prisma.emailMessage.deleteMany({
      where: { userId, id: { in: matches.map((email) => email.id) } },
    });
    const idsByConnection = new Map<string, string[]>();
    for (const email of matches) {
      const ids = idsByConnection.get(email.connectionId) ?? [];
      ids.push(email.gmailMessageId);
      idsByConnection.set(email.connectionId, ids);
    }
    await Promise.all(
      [...idsByConnection].map(async ([connectionId, ids]) => {
        const key = gmailSeenKey(connectionId);
        await this.redis.client.sadd(key, ...ids).catch(() => undefined);
        await this.redis.client.expire(key, 30 * 24 * 3600).catch(() => undefined);
      }),
    );
    return { removed: matches.length };
  }

  private toItem(r: EmailMessage): EmailItem {
    const importantDates = Array.isArray(r.importantDates)
      ? (r.importantDates as Array<Record<string, unknown>>).map((d) => ({
          label: typeof d.label === 'string' ? d.label : '',
          dateText: typeof d.dateText === 'string' ? d.dateText : '',
          iso: typeof d.iso === 'string' ? d.iso : null,
        }))
      : [];
    return {
      id: r.id,
      gmailMessageId: r.gmailMessageId,
      threadId: r.threadId,
      fromName: r.fromName,
      fromAddress: r.fromAddress,
      subject: r.subject,
      receivedAt: r.receivedAt.toISOString(),
      category: String(r.category),
      company: r.company,
      summary: r.summary,
      actionRequired: r.actionRequired,
      actionText: r.actionText,
      handled: r.handled,
      importantDates,
      classifiedAt: r.classifiedAt.toISOString(),
    };
  }
}

function encodeCursor(v: { receivedAt: Date; id: string }): string {
  return Buffer.from(JSON.stringify({ r: v.receivedAt.toISOString(), id: v.id })).toString(
    'base64url',
  );
}
function decodeCursor(v?: string): { receivedAt: Date; id: string } | null {
  if (!v) return null;
  try {
    const p = JSON.parse(Buffer.from(v, 'base64url').toString('utf8')) as {
      r?: unknown;
      id?: unknown;
    };
    if (typeof p.r !== 'string' || typeof p.id !== 'string') return null;
    const d = new Date(p.r);
    if (Number.isNaN(d.getTime()) || !/^[0-9a-f-]{36}$/i.test(p.id)) return null;
    return { receivedAt: d, id: p.id };
  } catch {
    return null;
  }
}
