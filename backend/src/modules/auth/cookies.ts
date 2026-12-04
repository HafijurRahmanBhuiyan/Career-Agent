import type { CookieSerializeOptions } from '@fastify/cookie';
import type { AppConfig } from '../../config/config.schema';
import {
  SECURE_SESSION_COOKIE_NAME,
  SESSION_COOKIE_NAME,
  SESSION_COOKIE_PATH,
} from './auth.constants';

type CookieConfig = Pick<AppConfig, 'cookieSecure' | 'sessionAbsoluteTtlDays'>;

export function sessionCookieName(cookieSecure: boolean): string {
  return cookieSecure ? SECURE_SESSION_COOKIE_NAME : SESSION_COOKIE_NAME;
}

export function buildSessionCookieOptions(config: CookieConfig): CookieSerializeOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    path: SESSION_COOKIE_PATH,
    secure: config.cookieSecure,
    maxAge: config.sessionAbsoluteTtlDays * 24 * 60 * 60,
  };
}

export function buildClearSessionCookieOptions(config: CookieConfig): CookieSerializeOptions {
  return {
    httpOnly: true,
    sameSite: 'lax',
    path: SESSION_COOKIE_PATH,
    secure: config.cookieSecure,
    maxAge: 0,
    expires: new Date(0),
  };
}
