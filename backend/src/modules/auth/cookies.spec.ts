import {
  buildClearSessionCookieOptions,
  buildSessionCookieOptions,
  sessionCookieName,
} from './cookies';
import type { AppConfig } from '../../config/config.schema';

function config(cookieSecure: boolean): Pick<AppConfig, 'cookieSecure' | 'sessionAbsoluteTtlDays'> {
  return { cookieSecure, sessionAbsoluteTtlDays: 30 };
}

describe('session cookies', () => {
  it('uses the __Host- prefixed name when the cookie is secure', () => {
    expect(sessionCookieName(true)).toBe('__Host-ca_session');
  });

  it('uses the plain name when the cookie is not secure', () => {
    expect(sessionCookieName(false)).toBe('ca_session');
  });

  it('builds a session cookie with the expected attributes', () => {
    const options = buildSessionCookieOptions(config(true));

    expect(options.httpOnly).toBe(true);
    expect(options.sameSite).toBe('lax');
    expect(options.path).toBe('/');
    expect(options.secure).toBe(true);
    expect(options.maxAge).toBe(30 * 24 * 60 * 60);
  });

  it('builds a clearing cookie with a zero max age', () => {
    const options = buildClearSessionCookieOptions(config(true));

    expect(options.httpOnly).toBe(true);
    expect(options.sameSite).toBe('lax');
    expect(options.path).toBe('/');
    expect(options.secure).toBe(true);
    expect(options.maxAge).toBe(0);
    expect(options.expires).toEqual(new Date(0));
  });
});
