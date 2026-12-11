import { HttpException } from '@nestjs/common';
import { ApiErrorCode, FieldError } from './error-codes';

export class ApiErrorException extends HttpException {
  readonly code: ApiErrorCode;
  readonly publicMessage: string;

  readonly details?: FieldError[];

  constructor(status: number, code: ApiErrorCode, message: string, details?: FieldError[]) {
    super({ code, message }, status);
    this.name = 'ApiErrorException';
    this.code = code;
    this.publicMessage = message;
    this.details = details;
  }
}
