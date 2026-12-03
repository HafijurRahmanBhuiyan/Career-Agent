import { resolveRequestId } from './request-id';

describe('resolveRequestId', () => {
  it('accepts a valid incoming request id', () => {
    expect(resolveRequestId('abcdefgh')).toBe('abcdefgh');
    expect(resolveRequestId('Client-Request_1234567890')).toBe('Client-Request_1234567890');
  });

  it('accepts the first value when the header is repeated', () => {
    expect(resolveRequestId(['first-request-id', 'second-request-id'])).toBe('first-request-id');
  });

  it('replaces a missing or invalid request id with a generated value', () => {
    expect(resolveRequestId(undefined, () => 'generated-id')).toBe('generated-id');
    expect(resolveRequestId('short', () => 'generated-id')).toBe('generated-id');
    expect(resolveRequestId('has spaces', () => 'generated-id')).toBe('generated-id');
    expect(resolveRequestId('a'.repeat(65), () => 'generated-id')).toBe('generated-id');
    expect(resolveRequestId('invalid/characters', () => 'generated-id')).toBe('generated-id');
  });

  it('generates a UUID when no generator is supplied', () => {
    const requestId = resolveRequestId(undefined);

    expect(requestId).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
  });
});
