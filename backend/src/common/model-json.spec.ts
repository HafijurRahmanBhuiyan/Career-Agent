import { parseModelJson } from './model-json';

describe('parseModelJson', () => {
  it('parses raw newlines inside JSON strings', () => {
    const result = parseModelJson('{"type":"final","answer":"line 1\n- line 2\tok","actions":[]}');
    expect(result).toEqual({
      ok: true,
      value: { type: 'final', answer: 'line 1\n- line 2\tok', actions: [] },
    });
  });

  it('parses text before and after the object and uses the first object', () => {
    expect(
      parseModelJson(
        'Here you go:\n{"type":"final","answer":"A","actions":[]} trailing {"type":"final","answer":"B","actions":[]}',
      ),
    ).toEqual({ ok: true, value: { type: 'final', answer: 'A', actions: [] } });
  });

  it('parses fenced json and untagged fenced blocks', () => {
    expect(
      parseModelJson('```json\n{"type":"final","answer":"ok","actions":[]}\n```'),
    ).toMatchObject({
      ok: true,
    });
    expect(parseModelJson('```\n{"type":"final","answer":"ok","actions":[]}\n```')).toMatchObject({
      ok: true,
    });
  });

  it('handles think blocks and unclosed think blocks', () => {
    expect(
      parseModelJson('<think>reasoning</think>\n{"type":"final","answer":"ok","actions":[]}'),
    ).toMatchObject({ ok: true });
    expect(
      parseModelJson('<think>reasoning only {"type":"final","answer":"hidden"}'),
    ).toMatchObject({ ok: true, value: { type: 'final', answer: 'hidden' } });
  });

  it('repairs trailing commas and detects truncated objects', () => {
    expect(parseModelJson('{"type":"final","answer":"ok","actions":[1,],}')).toMatchObject({
      ok: true,
    });
    expect(parseModelJson('{"type":"final","answer":"ok"')).toEqual({
      ok: false,
      reason: 'truncated',
    });
  });

  it('handles braces and escaped quotes inside strings and Bengali text', () => {
    expect(
      parseModelJson('{"type":"final","answer":"He said \\"{hi}\\" এবং বাংলা","actions":[]}'),
    ).toEqual({
      ok: true,
      value: { type: 'final', answer: 'He said "{hi}" এবং বাংলা', actions: [] },
    });
  });

  it('rejects no-json, empty, oversized, and array-root payloads cleanly', () => {
    expect(parseModelJson('plain answer only')).toEqual({ ok: false, reason: 'no_json_object' });
    expect(parseModelJson('   ')).toEqual({ ok: false, reason: 'empty_reply' });
    expect(parseModelJson('x'.repeat(100_001))).toEqual({ ok: false, reason: 'invalid_json' });
    expect(parseModelJson('[{"type":"final","answer":"x","actions":[]}]')).toEqual({
      ok: false,
      reason: 'schema_mismatch',
    });
  });

  it('parses a prototype-pollution-shaped object as data (schema layer drops unsafe keys)', () => {
    const result = parseModelJson('{"type":"final","answer":"ok","__proto__":{"polluted":true}}');
    expect(result.ok).toBe(true);
    if (result.ok) {
      expect((result.value as Record<string, unknown>).answer).toBe('ok');
      expect(Object.prototype.hasOwnProperty.call(result.value, '__proto__')).toBe(true);
      expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    }
  });
});
