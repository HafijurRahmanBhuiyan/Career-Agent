import { isOriginAllowed, requiresOriginCheck } from './origin';

describe('origin guard helpers', () => {
  it('treats safe methods as exempt from the origin check', () => {
    expect(requiresOriginCheck('GET')).toBe(false);
    expect(requiresOriginCheck('HEAD')).toBe(false);
    expect(requiresOriginCheck('OPTIONS')).toBe(false);
  });

  it('requires an origin check for state-changing methods', () => {
    expect(requiresOriginCheck('POST')).toBe(true);
    expect(requiresOriginCheck('PUT')).toBe(true);
    expect(requiresOriginCheck('PATCH')).toBe(true);
    expect(requiresOriginCheck('DELETE')).toBe(true);
  });

  it('accepts only the exact configured origin', () => {
    expect(isOriginAllowed('http://localhost:5173', 'http://localhost:5173')).toBe(true);
    expect(isOriginAllowed('https://evil.example', 'http://localhost:5173')).toBe(false);
    expect(isOriginAllowed(undefined, 'http://localhost:5173')).toBe(false);
    expect(isOriginAllowed(['http://localhost:5173'], 'http://localhost:5173')).toBe(false);
  });
});
