import { BadRequestException } from '@nestjs/common';
import { ValidationError } from 'class-validator';
import { FieldError } from './error-codes';

export class ApiValidationException extends BadRequestException {
  readonly details: FieldError[];

  constructor(details: FieldError[]) {
    super('Request validation failed');
    this.name = 'ApiValidationException';
    this.details = details;
  }
}

function flattenValidationErrors(errors: ValidationError[], parent = ''): FieldError[] {
  return errors.flatMap((error) => {
    const field = parent ? `${parent}.${error.property}` : error.property;
    const ownErrors = Object.values(error.constraints ?? {}).map((message) => ({ field, message }));
    const childErrors = error.children?.length
      ? flattenValidationErrors(error.children, field)
      : [];

    return [...ownErrors, ...childErrors];
  });
}

export function validationExceptionFactory(errors: ValidationError[]): ApiValidationException {
  return new ApiValidationException(flattenValidationErrors(errors));
}
