// Pure incremental Server-Sent Events parser for browser ReadableStream responses.
// Handles LF/CRLF/CR line endings, multi-line data fields, and comment heartbeats.

const DEFAULT_EVENT = 'message';

export class SseParser {
  constructor(onEvent) {
    this.onEvent = typeof onEvent === 'function' ? onEvent : () => {};
    this.buffer = '';
    this.event = '';
    this.data = [];
    this.active = false;
  }

  push(chunk) {
    if (!chunk) return;
    this.buffer += chunk;
    let start = 0;
    while (start < this.buffer.length) {
      const lf = this.buffer.indexOf('\n', start);
      const cr = this.buffer.indexOf('\r', start);
      let end = -1;
      let stripped = 0;
      if (cr !== -1 && (lf === -1 || cr < lf)) {
        if (cr === this.buffer.length - 1) break; // wait for a possible following \n
        if (this.buffer[cr + 1] === '\n') { end = cr + 2; stripped = 2; }
        else { end = cr + 1; stripped = 1; }
      } else if (lf !== -1) {
        end = lf + 1;
        stripped = 1;
      }
      if (end === -1) break;
      this.handleLine(this.buffer.slice(start, end - stripped));
      start = end;
    }
    this.buffer = this.buffer.slice(start);
  }

  finish() {
    if (this.buffer) {
      const line = this.buffer.replace(/\r$/, '');
      if (line) this.handleLine(line);
    }
    this.buffer = '';
    this.flushEvent();
  }

  handleLine(line) {
    if (line === '') {
      this.flushEvent();
      return;
    }
    if (line.startsWith(':')) return; // comment / heartbeat
    const colon = line.indexOf(':');
    const field = colon === -1 ? line : line.slice(0, colon);
    let value = colon === -1 ? '' : line.slice(colon + 1);
    if (value.startsWith(' ')) value = value.slice(1);
    if (field === 'event') { this.event = value; this.active = true; }
    else if (field === 'data') { this.data.push(value); this.active = true; }
  }

  flushEvent() {
    if (!this.active) {
      this.event = '';
      return;
    }
    const raw = this.data.join('\n');
    let data = {};
    if (raw) {
      try { data = JSON.parse(raw); }
      catch { data = { raw }; }
    }
    const event = this.event || DEFAULT_EVENT;
    this.event = '';
    this.data = [];
    this.active = false;
    return this.onEvent({ event, data });
  }
}

export function parseSseText(text) {
  const events = [];
  const parser = new SseParser((event) => { events.push(event); });
  parser.push(text);
  parser.finish();
  return events;
}

export async function readSseStream(response, onEvent) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let stop = false;
  const parser = new SseParser((event) => {
    if (onEvent?.(event) === false) stop = true;
  });
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      parser.push(decoder.decode(value, { stream: true }));
      if (stop) {
        await reader.cancel?.().catch(() => {});
        break;
      }
    }
    if (!stop) {
      parser.push(decoder.decode());
      parser.finish();
    }
  } finally {
    reader.releaseLock?.();
  }
}
