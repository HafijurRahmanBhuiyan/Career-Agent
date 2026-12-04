import { HttpException } from '@nestjs/common';
import { ApiErrorCode } from './error-codes';

export class ApiErrorException extends HttpException {
  readonly code: ApiErrorCode;
  readonly publicMessage: string;

  constructor(status: number, code: ApiErrorCode, message: string) {
    super({ code, message }, status);
    this.name = 'ApiErrorException';
    this.code = code;
    this.publicMessage = message;
  }
}
