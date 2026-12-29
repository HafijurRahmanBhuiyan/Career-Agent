import { AnswerTextExtractor, StreamingAnswerSanitizer } from './answer-stream';

function collectDeltas(chunks: string[], finalAnswer?: string) {
  const deltas: string[] = [];
  const ex = new AnswerTextExtractor({ onDelta: (t) => deltas.push(t) });
  for (const c of chunks) ex.push(c);
  ex.finish(finalAnswer);
  return deltas.join('');
}

function splitEvery(s: string): string[] {
  return s.split('');
}

describe('AnswerTextExtractor', () => {
  it('streams a JSON final answer incrementally and decodes escapes', () => {
    const reply = '{"type":"final","answer":"Line 1\\n- line 2 \\"ok\\"","actions":[]}';
    const out = collectDeltas(splitEvery(reply), 'Line 1\n- line 2 "ok"');
    expect(out).toBe('Line 1\n- line 2 "ok"');
  });

  it('handles unicode escapes and surrogate pairs split across chunks', () => {
    // split so surrogate pair is broken
    const chunks = ['{"type":"final","answer":"Hi \\u263A \\uD83D', '\\uDE00!","actions":[]}'];
    expect(collectDeltas(chunks, 'Hi ☺ 😀!')).toBe('Hi ☺ 😀!');
  });

  it('tolerates raw newlines/tabs inside JSON strings', () => {
    const reply = '{"type":"final","answer":"Line 1\n\tindented","actions":[]}';
    expect(collectDeltas([reply], 'Line 1\n\tindented')).toBe('Line 1\n\tindented');
  });

  it('emits nothing for tool-request replies', () => {
    const reply = '{"type":"tools","calls":[{"tool":"get_profile","args":{}}]}';
    expect(collectDeltas(splitEvery(reply), '')).toBe('');
  });

  it('streams plain prose replies directly', () => {
    const reply = 'Hello, this is plain text advice.';
    expect(collectDeltas(splitEvery(reply), reply)).toBe(reply);
  });

  it('strips a leading <think> block from prose and does not emit it when split', () => {
    const chunks = ['<thi', 'nk>internal reasoning</th', 'ink>\nActual answer.'];
    expect(collectDeltas(chunks, 'Actual answer.')).toBe('Actual answer.');
  });

  it('emits nothing for fenced replies until finish provides final answer', () => {
    const deltas: string[] = [];
    const ex = new AnswerTextExtractor({ onDelta: (t) => deltas.push(t) });
    ex.push('```json\n{"type":"final","answer":"ok","actions":[]}\n```');
    expect(deltas.join('')).toBe('');
    ex.finish('ok');
    expect(deltas.join('')).toBe('ok');
  });

  it('does not emit answer for a JSON object whose type is tools even if answer appears later', () => {
    const reply = '{"type":"tools","calls":[],"answer":"should not leak"}';
    expect(collectDeltas([reply], '')).toBe('');
  });

  it('property: split at every position yields same answer as final parsed answer', () => {
    const cases = [
      '{"type":"final","answer":"Simple.","actions":[]}',
      '{"type":"final","answer":"Line\\nTwo\\nThree","actions":[{"type":"OPEN_PAGE","page":"jobs"}]}',
      '{"type":"final","answer":"Quotes: \\"hi\\" and backslash \\\\","actions":[]}',
      '{"type":"final","answer":"Unicode ☺ café বাংলা","actions":[]}',
      '{"type":"final","answer":"Tab\\there","actions":[]}',
    ];
    for (const reply of cases) {
      // extract expected by parsing the JSON
      const expected = (JSON.parse(reply) as { answer: string }).answer;
      for (let i = 0; i <= reply.length; i += 1) {
        const chunks = [reply.slice(0, i), reply.slice(i)].filter((s) => s.length > 0);
        const out = collectDeltas(chunks, expected);
        expect(out).toBe(expected);
      }
    }
  });
});

describe('StreamingAnswerSanitizer', () => {
  function run(chunks: string[], allowed: string[] = [], { eof = true } = {}) {
    const out: string[] = [];
    let now = 0;
    const s = new StreamingAnswerSanitizer(new Set(allowed), (t) => out.push(t), {
      now: () => now,
      flushIntervalMs: 300,
      maxBufferChars: 80,
    });
    for (const c of chunks) {
      s.push(c);
      now += 10;
    }
    if (eof) s.finish();
    return out.join('');
  }

  it('removes markdown markers and control chars', () => {
    expect(run(['## Hi **there**\u0000'])).toBe('Hi there');
  });

  it('keeps allowed URLs and drops disallowed ones', () => {
    expect(
      run(['See https://ok.example/a and https://bad.example/x '], ['https://ok.example/a']),
    ).toBe('See https://ok.example/a and  ');
  });

  it('handles a markdown link split across chunks', () => {
    expect(run(['Check [', 'jobs', '](https://example.com) now'])).toBe('Check jobs now');
  });

  it('handles a tag split across chunks', () => {
    expect(run(['Hello <b', '>world</b>'])).toBe('Hello world');
  });

  it('handles URL split across chunks (allowed)', () => {
    expect(run(['Go to https://ex', 'ample.com/path ok'], ['https://example.com/path'])).toBe(
      'Go to https://example.com/path ok',
    );
  });

  it('preserves Bengali text', () => {
    const text = 'আমি একটি ব্যাকএন্ড ইঞ্জিনিয়ার।';
    expect(run([text])).toBe(text);
  });

  it('final cleaned text equals concatenated streamed text for plain safe content', () => {
    const text = 'Line 1\n- item\nLine 2';
    expect(run(splitEvery(text))).toBe(text);
  });
});
