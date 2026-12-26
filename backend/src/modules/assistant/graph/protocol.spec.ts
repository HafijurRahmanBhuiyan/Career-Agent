import { cleanAssistantAnswer, parseAgentReply, parseAgentReplyDetailed } from './protocol';

describe('assistant JSON protocol', () => {
  it('parses plain and fenced tool and final replies', () => {
    expect(
      parseAgentReply('{"type":"tools","calls":[{"tool":"get_profile","args":{}}]}'),
    ).toMatchObject({ type: 'tools' });
    expect(
      parseAgentReply('```json\n{"type":"final","answer":"Hello","actions":[]}\n```'),
    ).toMatchObject({ type: 'final', answer: 'Hello' });
  });

  it('parses raw newlines inside JSON strings and think-prefixed replies', () => {
    expect(
      parseAgentReply('{"type":"final","answer":"Line 1\n- line 2","actions":[]}'),
    ).toMatchObject({ answer: 'Line 1\n- line 2' });
    expect(
      parseAgentReply('<think>plan</think>{"type":"final","answer":"ok","actions":[]}'),
    ).toMatchObject({ answer: 'ok' });
  });

  it('returns content-free reasons for malformed replies', () => {
    expect(parseAgentReplyDetailed('not json')).toEqual({ ok: false, reason: 'no_json_object' });
    expect(parseAgentReplyDetailed('{"type":"final","answer":"x"')).toEqual({
      ok: false,
      reason: 'truncated',
    });
    expect(parseAgentReplyDetailed('{"type":"maybe","answer":"x"}')).toEqual({
      ok: false,
      reason: 'unknown_type',
    });
    expect(parseAgentReplyDetailed('{"type":"final","actions":[]}')).toEqual({
      ok: false,
      reason: 'schema_mismatch',
    });
    expect(() =>
      parseAgentReply(
        '{"type":"tools","calls":[{"tool":"a","args":{}},{"tool":"b","args":{}},{"tool":"c","args":{}},{"tool":"d","args":{}}]}',
      ),
    ).toThrow();
  });

  it('removes control characters and markup and bounds the answer', () => {
    expect(
      cleanAssistantAnswer('## Hi\u0000 **there** <b>now</b> [jobs](https://private.example)'),
    ).toBe('Hi there now jobs');
    expect(cleanAssistantAnswer('x'.repeat(4100))).toHaveLength(4000);
    expect(cleanAssistantAnswer('')).toContain('could not form');
  });

  it('keeps only URLs that were present in a tool result', () => {
    expect(
      cleanAssistantAnswer(
        'Use https://jobs.example/a and https://invented.example/',
        new Set(['https://jobs.example/a']),
      ),
    ).toBe('Use https://jobs.example/a and');
  });
});
