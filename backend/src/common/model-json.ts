export type ModelJsonReason =
  'empty_reply' | 'no_json_object' | 'invalid_json' | 'truncated' | 'schema_mismatch';

export type ModelJsonResult = { ok: true; value: unknown } | { ok: false; reason: ModelJsonReason };

const MAX_INPUT = 60_000;

function removeBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

function removeThinkBlocks(text: string): string {
  let out = text;
  for (const tag of ['think', 'thinking']) {
    const open = new RegExp(`<${tag}\\b[^>]*>`, 'i');
    const close = new RegExp(`</${tag}>`, 'i');
    while (true) {
      const openMatch = out.match(open);
      if (!openMatch || openMatch.index === undefined) break;
      const afterOpen = out.slice(openMatch.index + openMatch[0].length);
      const closeMatch = afterOpen.match(close);
      if (closeMatch && closeMatch.index !== undefined) {
        out =
          out.slice(0, openMatch.index) +
          out.slice(
            openMatch.index + openMatch[0].length + closeMatch.index + closeMatch[0].length,
          );
      } else {
        const brace = afterOpen.indexOf('{');
        out = brace >= 0 ? afterOpen.slice(brace) : out.slice(0, openMatch.index);
        break;
      }
    }
  }
  return out;
}

function extractFenced(text: string): string | null {
  const match = text.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  return match ? (match[1] ?? null) : null;
}

function findObject(text: string): { candidate: string | null; truncated: boolean } {
  const start = text.indexOf('{');
  if (start < 0) return { candidate: null, truncated: false };
  let depth = 0;
  let inString = false;
  let escape = false;
  for (let i = start; i < text.length; i += 1) {
    const char = text[i] ?? '';
    if (inString) {
      if (escape) {
        escape = false;
      } else if (char === '\\') {
        escape = true;
      } else if (char === '"') {
        inString = false;
      }
      continue;
    }
    if (char === '"') inString = true;
    else if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return { candidate: text.slice(start, i + 1), truncated: false };
    }
  }
  return { candidate: text.slice(start), truncated: true };
}

function repairJsonStringControls(text: string): string {
  let out = '';
  let inString = false;
  let escape = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i] ?? '';
    const code = char.codePointAt(0) ?? 0;
    if (inString) {
      if (escape) {
        out += char;
        escape = false;
        continue;
      }
      if (char === '\\') {
        out += char;
        escape = true;
        continue;
      }
      if (char === '"') {
        out += char;
        inString = false;
        continue;
      }
      if (char === '\n') {
        out += '\\n';
        continue;
      }
      if (char === '\r') {
        out += '\\r';
        continue;
      }
      if (char === '\t') {
        out += '\\t';
        continue;
      }
      if (code < 32 || code === 127) continue;
      out += char;
      continue;
    }
    if (char === '"') inString = true;
    out += char;
  }
  return out;
}

function removeTrailingCommas(text: string): string {
  let out = '';
  let inString = false;
  let escape = false;
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i] ?? '';
    if (inString) {
      out += char;
      if (escape) escape = false;
      else if (char === '\\') escape = true;
      else if (char === '"') inString = false;
      continue;
    }
    if (char === '"') {
      inString = true;
      out += char;
      continue;
    }
    if (char === ',') {
      let j = i + 1;
      while (j < text.length && /\s/.test(text[j] ?? '')) j += 1;
      const next = text[j] ?? '';
      if (next === '}' || next === ']') continue;
    }
    out += char;
  }
  return out;
}

export function parseModelJson(text: string): ModelJsonResult {
  if (text.length > MAX_INPUT) return { ok: false, reason: 'invalid_json' };
  const cleaned = removeThinkBlocks(removeBom(text)).trim();
  if (!cleaned) return { ok: false, reason: 'empty_reply' };
  const fenced = extractFenced(cleaned);
  const source = (fenced ?? cleaned).trim();
  if (source.startsWith('[')) return { ok: false, reason: 'schema_mismatch' };
  const { candidate, truncated } = findObject(source);
  if (!candidate) return { ok: false, reason: 'no_json_object' };
  if (truncated) return { ok: false, reason: 'truncated' };
  const repaired = removeTrailingCommas(repairJsonStringControls(candidate));
  try {
    return { ok: true, value: JSON.parse(repaired) as unknown };
  } catch {
    return { ok: false, reason: 'invalid_json' };
  }
}
