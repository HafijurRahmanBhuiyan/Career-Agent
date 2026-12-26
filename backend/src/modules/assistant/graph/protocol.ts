export type AssistantAction = { type: string; [key: string]: unknown };

export type AgentReply =
  | { type: 'tools'; calls: Array<{ tool: string; args: Record<string, unknown> }> }
  | { type: 'final'; answer: string; actions: AssistantAction[] };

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

export function parseAgentReply(text: string): AgentReply {
  const candidate = text
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```$/, '');
  const value: unknown = JSON.parse(candidate);
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid');
  const record = value as Record<string, unknown>;
  if (record.type === 'tools' && Array.isArray(record.calls) && record.calls.length <= 3) {
    const calls = record.calls.map((entry) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('invalid');
      const call = entry as Record<string, unknown>;
      if (
        typeof call.tool !== 'string' ||
        !call.args ||
        typeof call.args !== 'object' ||
        Array.isArray(call.args)
      )
        throw new Error('invalid');
      return { tool: call.tool, args: call.args as Record<string, unknown> };
    });
    return { type: 'tools', calls };
  }
  if (record.type === 'final' && typeof record.answer === 'string') {
    return {
      type: 'final',
      answer: record.answer,
      actions: Array.isArray(record.actions) ? (record.actions as AssistantAction[]) : [],
    };
  }
  throw new Error('invalid');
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
