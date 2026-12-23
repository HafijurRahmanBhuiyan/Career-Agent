export enum ApiErrorCode {
  BAD_REQUEST = 'BAD_REQUEST',
  VALIDATION_ERROR = 'VALIDATION_ERROR',
  UNAUTHORIZED = 'UNAUTHORIZED',
  FORBIDDEN = 'FORBIDDEN',
  NOT_FOUND = 'NOT_FOUND',
  CONFLICT = 'CONFLICT',
  RATE_LIMITED = 'RATE_LIMITED',
  PAYLOAD_TOO_LARGE = 'PAYLOAD_TOO_LARGE',
  SERVICE_UNAVAILABLE = 'SERVICE_UNAVAILABLE',
  LIMIT_REACHED = 'LIMIT_REACHED',
  AI_LIMIT_REACHED = 'AI_LIMIT_REACHED',
  AI_NOT_CONFIGURED = 'AI_NOT_CONFIGURED',
  AI_UNAVAILABLE = 'AI_UNAVAILABLE',
  AI_INVALID_RESPONSE = 'AI_INVALID_RESPONSE',
  REPO_UNAVAILABLE = 'REPO_UNAVAILABLE',
  REPO_EMPTY = 'REPO_EMPTY',
  INSUFFICIENT_CONTENT = 'INSUFFICIENT_CONTENT',
  ANALYSIS_REQUIRED = 'ANALYSIS_REQUIRED',
  PROFILE_REQUIRED = 'PROFILE_REQUIRED',
  INTEGRATION_NOT_CONFIGURED = 'INTEGRATION_NOT_CONFIGURED',
  INTEGRATION_NOT_CONNECTED = 'INTEGRATION_NOT_CONNECTED',
  INTEGRATION_REAUTH_REQUIRED = 'INTEGRATION_REAUTH_REQUIRED',
  GMAIL_ACCESS_DENIED = 'GMAIL_ACCESS_DENIED',
  UPSTREAM_UNAVAILABLE = 'UPSTREAM_UNAVAILABLE',
  INTERNAL_ERROR = 'INTERNAL_ERROR',
}

export interface FieldError {
  field: string;
  message: string;
}

export function statusToErrorCode(status: number, hasDetails = false): ApiErrorCode {
  switch (status) {
    case 400:
      return hasDetails ? ApiErrorCode.VALIDATION_ERROR : ApiErrorCode.BAD_REQUEST;
    case 401:
      return ApiErrorCode.UNAUTHORIZED;
    case 403:
      return ApiErrorCode.FORBIDDEN;
    case 404:
      return ApiErrorCode.NOT_FOUND;
    case 409:
      return ApiErrorCode.CONFLICT;
    case 413:
      return ApiErrorCode.PAYLOAD_TOO_LARGE;
    case 429:
      return ApiErrorCode.RATE_LIMITED;
    case 503:
      return ApiErrorCode.SERVICE_UNAVAILABLE;
    default:
      return status >= 500 ? ApiErrorCode.INTERNAL_ERROR : ApiErrorCode.BAD_REQUEST;
  }
}

export function publicMessageForStatus(status: number): string {
  switch (status) {
    case 400:
      return 'Bad request';
    case 401:
      return 'Unauthorized';
    case 403:
      return 'Forbidden';
    case 404:
      return 'Not found';
    case 409:
      return 'Conflict';
    case 413:
      return 'Payload too large';
    case 429:
      return 'Too many requests';
    case 503:
      return 'Service temporarily unavailable';
    case 422:
      return 'Request cannot be processed';
    default:
      return status >= 500 ? 'Internal server error' : 'Request failed';
  }
}
