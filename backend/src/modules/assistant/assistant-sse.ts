import type { FastifyReply } from 'fastify';

const SSE_HEADERS = {
  'content-type': 'text/event-stream; charset=utf-8',
  'cache-control': 'no-store',
  'x-accel-buffering': 'no',
  connection: 'keep-alive',
};

/**
 * Minimal raw-reply SSE writer for hijacked Fastify replies.
 * Client disconnects never propagate into the generation/save pipeline.
 */
export class AssistantSseWriter {
  private closed = false;
  private heartbeat: ReturnType<typeof setInterval> | undefined;
  private deltaCount = 0;

  constructor(
    private readonly reply: FastifyReply,
    heartbeatMs: number,
  ) {
    this.reply.raw.on('close', () => {
      this.closed = true;
      this.stopHeartbeat();
    });
    const inherited: Record<string, string> = {};
    for (const [key, value] of Object.entries(this.reply.getHeaders())) {
      if (typeof value === 'string') inherited[key] = value;
      else if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
        inherited[key] = value.join(', ');
      }
    }
    this.reply.raw.writeHead(200, { ...inherited, ...SSE_HEADERS });
    this.heartbeat = setInterval(() => this.comment('heartbeat'), heartbeatMs);
    this.heartbeat.unref?.();
    this.write('start', {});
  }

  get clientClosed(): boolean {
    return this.closed;
  }

  get deltas(): number {
    return this.deltaCount;
  }

  write(event: string, data: unknown): void {
    if (this.closed) return;
    if (event === 'delta') this.deltaCount += 1;
    try {
      this.reply.raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    } catch {
      this.closed = true;
      this.stopHeartbeat();
    }
  }

  comment(text: string): void {
    if (this.closed) return;
    try {
      this.reply.raw.write(`: ${text}\n\n`);
    } catch {
      this.closed = true;
      this.stopHeartbeat();
    }
  }

  close(): void {
    this.stopHeartbeat();
    if (!this.closed) {
      try {
        this.reply.raw.end();
      } catch {
        /* ignore write errors after socket close */
      }
    }
    this.closed = true;
  }

  private stopHeartbeat(): void {
    if (this.heartbeat) {
      clearInterval(this.heartbeat);
      this.heartbeat = undefined;
    }
  }
}
