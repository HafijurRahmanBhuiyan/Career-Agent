/**
 * Incremental extraction/sanitization for assistant answer streaming.
 * The final saved/returned answer remains authoritative; this only emits safe deltas.
 */

export interface AnswerStreamEvents {
  onDelta: (text: string) => void;
  onReset?: () => void;
}

type Mode = 'detecting' | 'json' | 'prose' | 'ignore';

function isWhitespace(ch: string): boolean {
  return ch === ' ' || ch === '\n' || ch === '\r' || ch === '\t';
}

function decodeUnicodeEscape(hex: string): string | null {
  if (!/^[0-9a-fA-F]{4}$/.test(hex)) return null;
  return String.fromCharCode(parseInt(hex, 16));
}

/**
 * Extracts assistant answer text from a streaming model reply.
 * - JSON final replies: emits decoded chars of top-level "answer" string incrementally.
 * - Tool JSON replies: emits nothing.
 * - Plain prose (not starting with { [ `): streams directly, stripping a leading <think>...</think>.
 * - Fenced replies: emits nothing (caller should emit final answer once at end).
 */
export class AnswerTextExtractor {
  private mode: Mode = 'detecting';
  private emitted = false;
  private prefix = '';
  // JSON scanner
  private stack: Array<'object' | 'array'> = [];
  private inString = false;
  private stringEscaped = false;
  private unicode: string | null = null;
  private stringValue = '';
  private stringIsKey = false;
  private activeKey: string | null = null;
  private topType: string | null = null;
  private answerStreaming = false;
  private answerDone = false;
  private pendingHighSurrogate: number | null = null;
  // prose
  private proseBuf = '';
  private proseInThink = false;
  private proseThinkDone = false;

  constructor(private readonly events: AnswerStreamEvents) {}

  get didEmit(): boolean {
    return this.emitted;
  }

  resetForRetry(): void {
    if (this.emitted) this.events.onReset?.();
    this.mode = 'detecting';
    this.emitted = false;
    this.prefix = '';
    this.stack = [];
    this.inString = false;
    this.stringEscaped = false;
    this.unicode = null;
    this.stringValue = '';
    this.stringIsKey = false;
    this.activeKey = null;
    this.topType = null;
    this.answerStreaming = false;
    this.answerDone = false;
    this.pendingHighSurrogate = null;
    this.proseBuf = '';
    this.proseInThink = false;
    this.proseThinkDone = false;
  }

  push(chunk: string): void {
    if (!chunk || this.mode === 'ignore' || this.answerDone) return;
    if (this.mode === 'detecting') {
      this.prefix += chunk;
      this.detect();
      return;
    }
    if (this.mode === 'json') {
      this.consumeJson(chunk);
      return;
    }
    if (this.mode === 'prose') {
      this.consumeProse(chunk);
    }
  }

  finish(finalAnswer?: string): void {
    if (this.mode === 'ignore') {
      // Fenced or tool replies: wait for the final parsed answer, then emit once.
      if (finalAnswer && !this.emitted) {
        this.events.onDelta(finalAnswer);
        this.emitted = true;
      }
      this.answerDone = true;
      return;
    }
    if (this.mode === 'detecting') {
      // Only emit fallback if there was non-whitespace content that never got classified.
      const rest = this.prefix.replace(/^\uFEFF/, '').trim();
      if (rest && finalAnswer && !this.emitted) {
        this.events.onDelta(finalAnswer);
        this.emitted = true;
      }
      this.mode = 'ignore';
      return;
    }
    if (this.mode === 'json') {
      if (!this.answerStreaming && !this.answerDone && finalAnswer && !this.emitted) {
        this.events.onDelta(finalAnswer);
        this.emitted = true;
      }
      this.flushPendingSurrogate();
      this.answerDone = true;
      return;
    }
    if (this.mode === 'prose') {
      this.flushProse(true);
      if (!this.emitted && finalAnswer) {
        this.events.onDelta(finalAnswer);
        this.emitted = true;
      }
      this.mode = 'ignore';
    }
  }

  private detect(): void {
    let i = 0;
    while (i < this.prefix.length) {
      const ch = this.prefix[i] ?? '';
      const code = ch.codePointAt(0) ?? 0;
      if (isWhitespace(ch) || code === 0xfeff) {
        i += 1;
        continue;
      }
      break;
    }
    const rest = this.prefix.slice(i);
    if (!rest) return;
    if (rest.startsWith('```')) {
      this.mode = 'ignore'; // fenced: wait for final
      return;
    }
    if (rest[0] === '{' || rest[0] === '[') {
      this.mode = 'json';
      const text = this.prefix;
      this.prefix = '';
      this.consumeJson(text);
      return;
    }
    // prose (including leading <think>)
    this.mode = 'prose';
    const text = this.prefix;
    this.prefix = '';
    this.consumeProse(text);
  }

  private emitAnswerText(text: string): void {
    if (!text) return;
    let out = '';
    for (let i = 0; i < text.length; i += 1) {
      const code = text.charCodeAt(i);
      if (this.pendingHighSurrogate !== null) {
        if (code >= 0xdc00 && code <= 0xdfff) {
          out += String.fromCharCode(this.pendingHighSurrogate, code);
          this.pendingHighSurrogate = null;
          continue;
        }
        out += String.fromCharCode(this.pendingHighSurrogate);
        this.pendingHighSurrogate = null;
      }
      if (code >= 0xd800 && code <= 0xdbff) {
        this.pendingHighSurrogate = code;
        continue;
      }
      out += text[i] ?? '';
    }
    if (out) {
      this.emitted = true;
      this.events.onDelta(out);
    }
  }

  private flushPendingSurrogate(): void {
    if (this.pendingHighSurrogate !== null) {
      this.emitted = true;
      this.events.onDelta(String.fromCharCode(this.pendingHighSurrogate));
      this.pendingHighSurrogate = null;
    }
  }

  private topIsObject(): boolean {
    return this.stack.length === 1 && this.stack[0] === 'object';
  }

  private consumeJson(chunk: string): void {
    for (let i = 0; i < chunk.length; i += 1) {
      const ch = chunk[i] ?? '';
      if (this.answerDone || this.mode === 'ignore') return;

      if (this.inString) {
        if (this.unicode !== null) {
          this.unicode += ch;
          if (this.unicode.length === 4) {
            const decoded = decodeUnicodeEscape(this.unicode);
            this.unicode = null;
            if (decoded !== null) this.onStringChar(decoded);
          }
          continue;
        }
        if (this.stringEscaped) {
          this.stringEscaped = false;
          if (ch === 'n') this.onStringChar('\n');
          else if (ch === 't') this.onStringChar('\t');
          else if (ch === 'r') this.onStringChar('\r');
          else if (ch === '"') this.onStringChar('"');
          else if (ch === '\\') this.onStringChar('\\');
          else if (ch === '/') this.onStringChar('/');
          else if (ch === 'b') this.onStringChar('\b');
          else if (ch === 'f') this.onStringChar('\f');
          else if (ch === 'u') this.unicode = '';
          else this.onStringChar(ch);
          continue;
        }
        if (ch === '\\') {
          this.stringEscaped = true;
          continue;
        }
        if (ch === '"') {
          this.endString();
          continue;
        }
        // raw control chars tolerated
        if (ch === '\n') this.onStringChar('\n');
        else if (ch === '\r') this.onStringChar('\r');
        else if (ch === '\t') this.onStringChar('\t');
        else this.onStringChar(ch);
        continue;
      }

      // outside string
      if (ch === '"') {
        this.beginString();
        continue;
      }
      if (ch === '{') {
        this.stack.push('object');
        this.activeKey = null;
        continue;
      }
      if (ch === '[') {
        this.stack.push('array');
        continue;
      }
      if (ch === '}' || ch === ']') {
        this.stack.pop();
        this.activeKey = null;
        continue;
      }
      if (ch === ':') {
        // activeKey already set when key string ended
        continue;
      }
      if (ch === ',') {
        this.activeKey = null;
        continue;
      }
      // whitespace / literals / numbers - ignore
    }
  }

  private beginString(): void {
    this.inString = true;
    this.stringEscaped = false;
    this.unicode = null;
    this.stringValue = '';
    const parent = this.stack[this.stack.length - 1];
    // A string is a key if we're directly inside an object and don't have an active key yet.
    this.stringIsKey = parent === 'object' && this.activeKey === null;
    // If this is the value of top-level "type" or "answer", mark streaming.
    if (!this.stringIsKey && this.topIsObject() && this.activeKey === 'answer') {
      // only stream answer for final (or when type not seen yet; we confirm type later)
      if (this.topType !== 'tools') {
        this.answerStreaming = true;
      }
    } else {
      this.answerStreaming = false;
    }
  }

  private onStringChar(decoded: string): void {
    if (this.answerStreaming) {
      this.emitAnswerText(decoded);
      return;
    }
    // collect small strings we need (keys, type value)
    if (this.stringIsKey || (this.topIsObject() && this.activeKey === 'type')) {
      if (this.stringValue.length < 256) this.stringValue += decoded;
    }
  }

  private endString(): void {
    this.inString = false;
    if (this.stringIsKey) {
      this.activeKey = this.stringValue;
      this.stringValue = '';
      return;
    }
    if (this.topIsObject() && this.activeKey === 'type') {
      this.topType = this.stringValue;
      this.stringValue = '';
      if (this.topType === 'tools') {
        // tool request - never emit.
        this.mode = 'ignore';
        this.answerDone = true;
        this.answerStreaming = false;
        return;
      }
      this.activeKey = null;
      return;
    }
    if (this.answerStreaming) {
      this.flushPendingSurrogate();
      this.answerDone = true;
      this.answerStreaming = false;
      this.activeKey = null;
      return;
    }
    // other string value ended
    this.activeKey = null;
    this.stringValue = '';
  }

  private consumeProse(chunk: string): void {
    this.proseBuf += chunk;
    this.flushProse(false);
  }

  private flushProse(eof: boolean): void {
    if (this.mode !== 'prose') return;
    let buf = this.proseBuf;
    if (!this.proseThinkDone) {
      // strip leading whitespace before possible think tag
      const leadingWs = buf.match(/^\s*/)?.[0] ?? '';
      const rest = buf.slice(leadingWs.length);
      if (!this.proseInThink) {
        const lower = rest.toLowerCase();
        if (lower.startsWith('<think>')) {
          this.proseInThink = true;
          buf = rest.slice('<think>'.length);
          this.proseBuf = buf;
        } else if ('<think>'.startsWith(lower) && !eof && rest.length > 0) {
          // might be a partial <think> tag; wait
          return;
        } else {
          this.proseThinkDone = true;
          // fall through to emit (including leading whitespace as original)
          buf = this.proseBuf;
        }
      }
      if (this.proseInThink) {
        const lower = buf.toLowerCase();
        const end = lower.indexOf('</think>');
        if (end === -1) {
          // keep tail that could be partial closing tag
          const keep = Math.min(buf.length, '</think>'.length - 1);
          this.proseBuf = buf.slice(buf.length - keep);
          return;
        }
        buf = buf.slice(end + '</think>'.length);
        this.proseInThink = false;
        this.proseThinkDone = true;
        this.proseBuf = buf;
        // drop leading newlines after think block
        buf = buf.replace(/^\s+/, '');
        this.proseBuf = buf;
      }
    }
    if (!this.proseThinkDone) return;
    if (!buf) return;
    if (!eof) {
      // keep a small tail to avoid splitting a trailing partial <think-like sequence; prose has no other tags
      // but also don't flush nothing forever.
    }
    this.emitted = true;
    this.events.onDelta(buf);
    this.proseBuf = '';
  }
}

export interface SanitizerOptions {
  allowedUrls?: Set<string>;
  now?: () => number;
  flushIntervalMs?: number;
  maxBufferChars?: number;
}

const URL_RE = /https?:\/\/[^\s<>"')\]]+/g;
const TAG_RE = /<\/?[^>]+>/g;
const LINK_RE = /\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g;
const HEADING_RE = /^\s{0,3}#{1,6}\s+/gm;
const BOLD_RE = /\*\*/g;

function cleanSafePart(text: string, allowedUrls: Set<string>): string {
  return text
    .replace(TAG_RE, '')
    .replace(LINK_RE, '$1')
    .replace(HEADING_RE, '')
    .replace(BOLD_RE, '')
    .replace(URL_RE, (url) => (allowedUrls.has(url) ? url : ''));
}

function stripControls(value: string): string {
  let out = '';
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code === 9 || code === 10 || code === 13 || (code >= 32 && code !== 127)) out += ch;
  }
  return out;
}

/**
 * Sanitizes streamed answer deltas with the same cleaning rules as cleanAssistantAnswer,
 * buffering at whitespace boundaries and around markup/URLs so unsafe fragments are
 * never emitted. The final done event remains authoritative.
 */
const HOLDBACK_CHARS = 200;

interface IncompleteConstruct {
  index: number;
  kind: 'link' | 'tag' | 'url' | 'bold' | 'heading';
}

export class StreamingAnswerSanitizer {
  private buffer = '';
  private lastFlushAt: number;
  private readonly now: () => number;
  private readonly flushIntervalMs: number;
  private readonly maxBufferChars: number;
  private started = false;

  constructor(
    private allowedUrls: Set<string>,
    private readonly onDelta: (text: string) => void,
    options: SanitizerOptions = {},
  ) {
    this.now = options.now ?? (() => Date.now());
    this.flushIntervalMs = options.flushIntervalMs ?? 50;
    this.maxBufferChars = options.maxBufferChars ?? 32;
    this.lastFlushAt = this.now();
  }

  setAllowedUrls(allowedUrls: Set<string>): void {
    this.allowedUrls = allowedUrls ?? new Set();
  }

  reset(): void {
    this.buffer = '';
    this.lastFlushAt = this.now();
    this.started = false;
  }

  push(text: string): void {
    if (!text) return;
    this.buffer += stripControls(text);
    this.drain(false);
  }

  finish(): void {
    this.drain(true);
    this.buffer = '';
  }

  private emit(text: string): void {
    if (!text) return;
    let cleaned = cleanSafePart(text, this.allowedUrls);
    if (!this.started) {
      cleaned = cleaned.replace(/^\s+/, '');
      if (cleaned) this.started = true;
    }
    if (cleaned) {
      this.onDelta(cleaned);
      this.lastFlushAt = this.now();
    }
  }

  /**
   * Finds the earliest construct in the buffer that could still continue in a later chunk.
   * Cutting before its start guarantees cleanSafePart sees complete constructs only.
   */
  private incompleteConstruct(): IncompleteConstruct | null {
    const b = this.buffer;
    for (let i = 0; i < b.length; i += 1) {
      const ch = b[i];
      if (ch === '<') {
        if (b.indexOf('>', i + 1) === -1) return { index: i, kind: 'tag' };
        continue;
      }
      if (ch === '[') {
        const open = b.indexOf('](', i + 1);
        if (open === -1 || b.indexOf(')', open + 2) === -1) {
          return { index: i, kind: 'link' };
        }
        continue;
      }
      if (ch === 'h' && (b.startsWith('https://', i) || b.startsWith('http://', i))) {
        const url = /^https?:\/\/[^\s<>"')\]]+/.exec(b.slice(i))?.[0];
        if (url && i + url.length === b.length) return { index: i, kind: 'url' };
        if (url) i += url.length - 1;
        continue;
      }
    }
    const stars = /\*+$/.exec(b);
    if (stars && stars.index !== undefined) return { index: stars.index, kind: 'bold' };
    const heading = /(?:^|\n)[ \t]{0,3}(#{1,6})$/.exec(b);
    const headingHashes = heading?.[1];
    if (headingHashes) return { index: b.length - headingHashes.length, kind: 'heading' };
    return null;
  }

  private lastWhitespaceBoundary(limit: number): number {
    for (let i = limit - 1; i >= 0; i -= 1) {
      if (isWhitespace(this.buffer[i] ?? '')) return i + 1;
    }
    return 0;
  }

  private drain(eof: boolean): void {
    while (this.buffer.length > 0) {
      const inc = this.incompleteConstruct();
      if (inc && inc.index === 0 && (inc.kind === 'link' || inc.kind === 'tag')) {
        // Hold an incomplete markdown link/tag until it closes, but never stall indefinitely.
        if (eof || this.buffer.length > HOLDBACK_CHARS) {
          this.buffer = '';
          return;
        }
        return;
      }
      if (eof) {
        if (inc && inc.index === 0) {
          if (inc.kind === 'bold' || inc.kind === 'heading') {
            this.buffer = '';
            return;
          }
          this.emit(this.buffer);
          this.buffer = '';
          return;
        }
      } else {
        const age = this.now() - this.lastFlushAt;
        const forced = age >= this.flushIntervalMs || this.buffer.length >= this.maxBufferChars;
        if (!forced) return;
      }
      const blockedAt = inc ? inc.index : this.buffer.length;
      let cut = eof ? blockedAt : this.lastWhitespaceBoundary(blockedAt);
      if (cut <= 0 && !eof && blockedAt > HOLDBACK_CHARS) cut = blockedAt;
      if (cut <= 0) return;
      this.emit(this.buffer.slice(0, cut));
      this.buffer = this.buffer.slice(cut);
    }
  }
}
