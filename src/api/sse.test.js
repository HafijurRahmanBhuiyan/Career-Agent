import { describe, expect, it, vi } from 'vitest';
import { SseParser, parseSseText, readSseStream } from './sse.js';

describe('SSE parser', () => {
  it('parses named events, JSON data, comments and CRLF endings', () => {
    const text = ': heartbeat\r\n\r\nevent: status\r\ndata: {"status":"thinking"}\r\n\r\nevent: delta\r\ndata: {"text":"Hello"}\r\n\r\nevent: done\r\ndata: {"conversation":{"id":"c1"}}\r\n\r\n';
    expect(parseSseText(text)).toEqual([
      { event: 'status', data: { status: 'thinking' } },
      { event: 'delta', data: { text: 'Hello' } },
      { event: 'done', data: { conversation: { id: 'c1' } } },
    ]);
  });

  it('reassembles frames split across arbitrary chunks and multi-line data', () => {
    const parser = new SseParser();
    const events = [];
    parser.onEvent = (event) => { events.push(event); };
    const raw = 'event: delta\ndata: {"text":\ndata: "line one"}\n\n: heartbeat\n\nevent: done\ndata: {"ok":true}\n\n';
    for (let i = 0; i < raw.length; i += 3) parser.push(raw.slice(i, i + 3));
    parser.finish();
    expect(events).toEqual([
      { event: 'delta', data: { text: 'line one' } },
      { event: 'done', data: { ok: true } },
    ]);
  });

  it('handles split CRLF, bare CR, and non-JSON data', () => {
    const events = [];
    const parser = new SseParser((event) => events.push(event));
    parser.push('event: status\r');
    parser.push('\ndata: {"status":"writing"}\r');
    parser.push('\r: ping\r\r');
    parser.push('event: note\rdata: plain text\r');
    parser.finish();
    expect(events).toEqual([
      { event: 'status', data: { status: 'writing' } },
      { event: 'note', data: { raw: 'plain text' } },
    ]);
  });

  it('decodes multi-byte UTF-8 split across chunks', async () => {
    const bytes = new TextEncoder().encode('event: delta\ndata: {"text":"café ✅"}\n\n');
    const chunks = [];
    for (let i = 0; i < bytes.length; i += 2) chunks.push(bytes.slice(i, i + 2));
    const reader = {
      index: 0,
      read: async () => (reader.index < chunks.length
        ? { done: false, value: chunks[reader.index++] }
        : { done: true }),
      releaseLock: vi.fn(),
    };
    const events = [];
    await readSseStream({ body: { getReader: () => reader } }, (event) => events.push(event));
    expect(events).toEqual([{ event: 'delta', data: { text: 'café ✅' } }]);
    expect(reader.releaseLock).toHaveBeenCalled();
  });

  it('stops reading once the callback returns false', async () => {
    const events = [];
    let readCount = 0;
    const reader = {
      read: async () => {
        readCount += 1;
        return { done: false, value: new TextEncoder().encode('event: done\ndata: {"ok":1}\n\n') };
      },
      cancel: vi.fn().mockResolvedValue(undefined),
      releaseLock: vi.fn(),
    };
    await readSseStream({ body: { getReader: () => reader } }, (event) => {
      events.push(event);
      return false;
    });
    expect(events).toEqual([{ event: 'done', data: { ok: 1 } }]);
    expect(readCount).toBe(1);
    expect(reader.cancel).toHaveBeenCalled();
  });
});
