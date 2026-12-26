import { parseModelJson, type ModelJsonReason } from '../../../common/model-json';

export type AssistantAction = { type: string; [key: string]: unknown };

export type AgentReply =
  | { type: 'tools'; calls: Array<{ tool: string; args: Record<string, unknown> }> }
  | { type: 'final'; answer: string; actions: AssistantAction[] };

export type AgentReplyReason = ModelJsonReason | 'unknown_type' | 'schema_mismatch';

export type AgentReplyResult =
  { ok: true; reply: AgentReply } | { ok: false; reason: AgentReplyReason };

export function stripControlCharacters(
  value: string,
  options: { allowNewlines?: boolean } = {},
): string {
  return [...value]
    .filter((character) => {
      const code = character.codePointAt(0) ?? 0;
      if (options.allowNewlines && (code === 9 || code === 10 || code === 13)) return true;
      return code >= 32 && code !== 127;
    })
    .join('');
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function ownString(record: Record<string, unknown>, key: string): string | undefined {
  if (!Object.prototype.hasOwnProperty.call(record, key)) return undefined;
  const value = record[key];
  return typeof value === 'string' ? value : undefined;
}

export function parseAgentReplyDetailed(text: string): AgentReplyResult {
  const parsed = parseModelJson(text);
  if (!parsed.ok) return parsed;
  if (!isRecord(parsed.value)) return { ok: false, reason: 'schema_mismatch' };
  const record = parsed.value;
  const type = ownString(record, 'type');
  if (type === 'tools') {
    if (!Object.prototype.hasOwnProperty.call(record, 'calls') || !Array.isArray(record.calls))
      return { ok: false, reason: 'schema_mismatch' };
    if (record.calls.length > 3) return { ok: false, reason: 'schema_mismatch' };
    const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
    for (const entry of record.calls) {
      if (!isRecord(entry)) return { ok: false, reason: 'schema_mismatch' };
      const tool = ownString(entry, 'tool');
      if (!tool || !isRecord(entry.args)) return { ok: false, reason: 'schema_mismatch' };
      calls.push({ tool, args: entry.args });
    }
    return { ok: true, reply: { type: 'tools', calls } };
  }
  if (type === 'final') {
    const answer = ownString(record, 'answer');
    if (answer === undefined) return { ok: false, reason: 'schema_mismatch' };
    const actions = Array.isArray(record.actions) ? (record.actions as AssistantAction[]) : [];
    return { ok: true, reply: { type: 'final', answer, actions } };
  }
  if (type === undefined) return { ok: false, reason: 'schema_mismatch' };
  return { ok: false, reason: 'unknown_type' };
}

export function parseAgentReply(text: string): AgentReply {
  const result = parseAgentReplyDetailed(text);
  if (!result.ok) throw new Error(result.reason);
  return result.reply;
}

export function cleanAssistantAnswer(value: string, allowedUrls: Set<string> = new Set()): string {
  const cleaned =
    stripControlCharacters(value, { allowNewlines: true })
      .replace(/<\/?[^>]+>/g, '')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)]+)\)/g, '$1')
      .replace(/^\s{0,3}#{1,6}\s+/gm, '')
      .replace(/\*\*/g, '')
      .trim()
      .slice(0, 4000) || 'I could not form a useful answer from the available information.';
  return cleaned
    .replace(/https?:\/\/[^\s<>"')\]]+/g, (url) => (allowedUrls.has(url) ? url : ''))
    .trimEnd();
}
