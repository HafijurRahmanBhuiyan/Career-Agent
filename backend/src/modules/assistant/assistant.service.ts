import { Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { FixedWindowLimiter } from '../../common/fixed-window-limiter';
import { ApiErrorException } from '../../common/api-error.exception';
import { ApiErrorCode } from '../../common/error-codes';
import { PrismaService } from '../../prisma/prisma.service';
import { RedisService } from '../../redis/redis.service';
import { AppConfigService } from '../../config/app-config.service';
import { AssistantRole, Prisma } from '../../generated/prisma/client';
import {
  AssistantGraphService,
  type AssistantStreamCallbacks,
} from './graph/assistant-graph.service';
import { AiService } from '../ai/ai.service';
import { stripControlCharacters } from './graph/protocol';

const bad = (status: number, code: ApiErrorCode, message: string) =>
  new ApiErrorException(status, code, message);

@Injectable()
export class AssistantService {
  private readonly logger = new Logger(AssistantService.name);
  constructor(
    private readonly prisma: PrismaService,
    private readonly redis: RedisService,
    private readonly graph: AssistantGraphService,
    private readonly ai: AiService,
    private readonly config: AppConfigService,
    private readonly fixedLimiter: FixedWindowLimiter,
  ) {}

  /**
   * Performs every check that must fail as a normal JSON envelope before an SSE
   * reply starts: rate limits, in-flight lock, conversation ownership, AI config.
   */
  async acquireChatTurn(
    userId: string,
    conversationId: string | undefined,
    rawMessage: string,
  ): Promise<{ message: string; release: () => Promise<void> }> {
    const message = rawMessage.trim();
    this.fixedLimiter.consume(
      `assistant-local:${userId}`,
      this.config.assistantMessagesPerMinute,
      60_000,
      () => {
        throw bad(429, ApiErrorCode.RATE_LIMITED, 'Too many assistant messages');
      },
    );
    const minute = await this.redis.incrementFixedWindow(`assistant:rpm:${userId}`, 60);
    if (minute.count > this.config.assistantMessagesPerMinute)
      throw bad(429, ApiErrorCode.RATE_LIMITED, 'Too many assistant messages');
    const lockKey = `assistant:lock:${userId}`;
    const lockValue = randomUUID();
    const acquired = await this.redis.client.set(
      lockKey,
      lockValue,
      'PX',
      this.config.assistantTotalTimeoutMs,
      'NX',
    );
    if (acquired !== 'OK')
      throw bad(429, ApiErrorCode.RATE_LIMITED, 'An assistant request is already running');
    const release = async () => {
      await this.redis.client.eval(
        "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end",
        1,
        lockKey,
        lockValue,
      );
    };
    try {
      if (conversationId) {
        const owner = await this.prisma.assistantConversation.findFirst({
          where: { id: conversationId, userId },
          select: { id: true },
        });
        if (!owner) throw bad(404, ApiErrorCode.NOT_FOUND, 'Conversation not found');
        const count = await this.prisma.assistantMessage.count({
          where: { conversationId, userId },
        });
        if (count + 2 > 200)
          throw bad(
            422,
            ApiErrorCode.LIMIT_REACHED,
            'This chat reached its message limit. Please start a new chat.',
          );
      } else if ((await this.prisma.assistantConversation.count({ where: { userId } })) >= 50) {
        throw bad(422, ApiErrorCode.LIMIT_REACHED, 'You have reached the 50 conversation limit');
      }
      if (!(await this.ai.hasUsableProvider(userId))) {
        throw bad(422, ApiErrorCode.AI_NOT_CONFIGURED, 'Configure an AI provider first');
      }
      return { message, release };
    } catch (error) {
      await release();
      throw error;
    }
  }

  async chat(userId: string, conversationId: string | undefined, rawMessage: string) {
    const { message, release } = await this.acquireChatTurn(userId, conversationId, rawMessage);
    try {
      return await this.executeChatTurn(userId, conversationId, message);
    } finally {
      await release();
    }
  }

  async chatStream(
    userId: string,
    conversationId: string | undefined,
    message: string,
    stream: AssistantStreamCallbacks,
    requestId: string,
    logExtra: () => Record<string, unknown>,
  ) {
    return this.executeChatTurn(userId, conversationId, message, stream, requestId, logExtra);
  }

  private async executeChatTurn(
    userId: string,
    conversationId: string | undefined,
    message: string,
    stream?: AssistantStreamCallbacks,
    requestId: string = randomUUID(),
    logExtra?: () => Record<string, unknown>,
  ) {
    let outcome = 'failure';
    let steps = 0;
    let toolCalls = 0;
    let toolsUsed: string[] = [];
    try {
      let history: Array<{ role: 'USER' | 'ASSISTANT'; content: string }> = [];
      if (conversationId) {
        history = await this.prisma.assistantMessage
          .findMany({
            where: { conversationId, userId },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
            take: 20,
            select: { role: true, content: true },
          })
          .then((rows) => rows.reverse());
      }
      const output = await this.graph.run(userId, message, history, stream);
      steps = output.steps;
      toolCalls = output.toolCalls;
      toolsUsed = output.toolsUsed;
      outcome = 'success';
      const saved = await this.prisma.$transaction(async (tx) => {
        await tx.$queryRaw<
          Array<{ locked: number }>
        >`WITH assistant_lock AS MATERIALIZED (SELECT pg_advisory_xact_lock(hashtextextended(${userId}, 0)) AS locked) SELECT 1::int AS locked FROM assistant_lock`;
        let conversation = conversationId
          ? await tx.assistantConversation.findFirst({ where: { id: conversationId, userId } })
          : null;
        if (conversationId && !conversation)
          throw bad(404, ApiErrorCode.NOT_FOUND, 'Conversation not found');
        if (!conversation) {
          if ((await tx.assistantConversation.count({ where: { userId } })) >= 50)
            throw bad(
              422,
              ApiErrorCode.LIMIT_REACHED,
              'You have reached the 50 conversation limit',
            );
          conversation = await tx.assistantConversation.create({
            data: {
              userId,
              title: stripControlCharacters(message).trim().slice(0, 60) || 'New chat',
            },
          });
        }
        if (
          (await tx.assistantMessage.count({
            where: { conversationId: conversation.id, userId },
          })) +
            2 >
          200
        )
          throw bad(
            422,
            ApiErrorCode.LIMIT_REACHED,
            'This chat reached its message limit. Please start a new chat.',
          );
        const now = new Date();
        const userMessage = await tx.assistantMessage.create({
          data: {
            conversationId: conversation.id,
            userId,
            role: AssistantRole.USER,
            content: message,
            toolsUsed: [] as Prisma.InputJsonValue,
            proposedActions: [] as Prisma.InputJsonValue,
            createdAt: now,
          },
        });
        const assistantMessage = await tx.assistantMessage.create({
          data: {
            conversationId: conversation.id,
            userId,
            role: AssistantRole.ASSISTANT,
            content: output.answer,
            toolsUsed: output.toolsUsed,
            proposedActions: output.actions as Prisma.InputJsonValue,
            createdAt: new Date(now.getTime() + 1),
          },
        });
        const updated = await tx.assistantConversation.update({
          where: { id: conversation.id },
          data: { lastMessageAt: assistantMessage.createdAt },
        });
        return {
          conversation: { id: updated.id, title: updated.title },
          userMessage: {
            id: userMessage.id,
            content: userMessage.content,
            createdAt: userMessage.createdAt,
          },
          assistantMessage: {
            id: assistantMessage.id,
            content: assistantMessage.content,
            toolsUsed: output.toolsUsed,
            actions: output.actions,
            createdAt: assistantMessage.createdAt,
          },
        };
      });
      this.logger.log(
        JSON.stringify({
          requestId,
          steps,
          toolCalls,
          toolsUsed,
          outcome,
          ...(logExtra ? logExtra() : {}),
        }),
      );
      return saved;
    } catch (error) {
      this.logger.log(
        JSON.stringify({
          requestId,
          steps,
          toolCalls,
          toolsUsed,
          outcome,
          ...(logExtra ? logExtra() : {}),
        }),
      );
      throw error;
    }
  }

  async conversations(userId: string) {
    return {
      items: await this.prisma.assistantConversation.findMany({
        where: { userId },
        orderBy: { lastMessageAt: 'desc' },
        take: 50,
        select: { id: true, title: true, lastMessageAt: true },
      }),
      max: 50,
    };
  }

  async conversation(userId: string, id: string) {
    const row = await this.prisma.assistantConversation.findFirst({
      where: { id, userId },
      select: { id: true, title: true, lastMessageAt: true },
    });
    if (!row) throw bad(404, ApiErrorCode.NOT_FOUND, 'Conversation not found');
    const messages = await this.prisma.assistantMessage.findMany({
      where: { conversationId: id, userId },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      select: {
        id: true,
        role: true,
        content: true,
        toolsUsed: true,
        proposedActions: true,
        createdAt: true,
      },
    });
    return { conversation: row, messages };
  }

  async remove(userId: string, id: string) {
    const deleted = await this.prisma.assistantConversation.deleteMany({ where: { id, userId } });
    if (!deleted.count) throw bad(404, ApiErrorCode.NOT_FOUND, 'Conversation not found');
  }

  async settings(userId: string) {
    const row = await this.prisma.assistantSettings.findUnique({
      where: { userId },
      select: { careerGoal: true },
    });
    return { careerGoal: row?.careerGoal ?? null };
  }

  async updateSettings(userId: string, careerGoal: string | null) {
    const normalized = careerGoal?.trim() || null;
    const row = await this.prisma.assistantSettings.upsert({
      where: { userId },
      create: { userId, careerGoal: normalized },
      update: { careerGoal: normalized },
      select: { careerGoal: true },
    });
    return { careerGoal: row.careerGoal };
  }
}
