import { applyDecorators } from '@nestjs/common';
import { Transform } from 'class-transformer';
import {
  isEmail,
  registerDecorator,
  ValidationArguments,
  ValidationOptions,
  ValidatorConstraint,
  ValidatorConstraintInterface,
} from 'class-validator';
import { BOARD_LEVELS, OVERSEAS_LEVELS, RESULT_SCALES } from '../profile.constants';

export function normalizeText(value: unknown): unknown {
  return typeof value === 'string' ? value.replace(/\r\n/g, '\n').trim() : value;
}

export function normalizeTextArray(value: unknown): unknown {
  return Array.isArray(value) ? value.map(normalizeText) : value;
}

function noNul(value: unknown): boolean {
  return typeof value !== 'string' || !value.includes('\u0000');
}

function propertyValidator(
  name: string,
  validator: ValidatorConstraintInterface,
  validationOptions?: ValidationOptions,
): PropertyDecorator {
  return (target, propertyName) => {
    registerDecorator({
      name,
      target: target.constructor,
      propertyName: String(propertyName),
      options: validationOptions,
      validator,
    });
  };
}

export function IsText(validationOptions?: ValidationOptions): PropertyDecorator {
  return applyDecorators(
    Transform(({ value }) => normalizeText(value), { toClassOnly: true }),
    propertyValidator(
      'isTextWithoutNul',
      { validate: noNul, defaultMessage: () => 'must not contain NUL characters' },
      validationOptions,
    ),
  );
}

export function IsTextArray(validationOptions?: ValidationOptions): PropertyDecorator {
  return applyDecorators(
    Transform(({ value }) => normalizeTextArray(value), { toClassOnly: true }),
    propertyValidator(
      'areTextsWithoutNul',
      {
        validate: (value: unknown) => Array.isArray(value) && value.every(noNul),
        defaultMessage: () => 'each value must be a string without NUL characters',
      },
      validationOptions,
    ),
  );
}

export function IsHttpUrlOrEmpty(validationOptions?: ValidationOptions): PropertyDecorator {
  return propertyValidator(
    'isHttpUrlOrEmpty',
    {
      validate(value: unknown) {
        if (typeof value !== 'string') return false;
        if (value === '') return true;
        try {
          const url = new URL(value);
          return (url.protocol === 'http:' || url.protocol === 'https:') && url.hostname !== '';
        } catch {
          return false;
        }
      },
      defaultMessage: () => 'must be an empty string or an http/https URL',
    },
    validationOptions,
  );
}

export function IsEmailOrEmpty(validationOptions?: ValidationOptions): PropertyDecorator {
  return propertyValidator(
    'isEmailOrEmpty',
    {
      validate: (value: unknown) => typeof value === 'string' && (value === '' || isEmail(value)),
      defaultMessage: () => 'must be an empty string or a valid email address',
    },
    validationOptions,
  );
}

function isMonth(value: unknown): boolean {
  return typeof value === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(value);
}

export function IsMonth(validationOptions?: ValidationOptions): PropertyDecorator {
  return propertyValidator(
    'isMonth',
    { validate: isMonth, defaultMessage: () => 'must use YYYY-MM format' },
    validationOptions,
  );
}

@ValidatorConstraint({ name: 'endMonthAfterStartMonth', async: false })
export class EndMonthAfterStartConstraint implements ValidatorConstraintInterface {
  validate(_value: unknown, args: ValidationArguments): boolean {
    const input = args.object as {
      isCurrent?: boolean;
      startMonth?: string | null;
      endMonth?: string | null;
    };
    if (input.isCurrent === true || !input.endMonth || !input.startMonth) return true;
    return input.endMonth >= input.startMonth;
  }

  defaultMessage(): string {
    return 'endMonth must not be earlier than startMonth';
  }
}

@ValidatorConstraint({ name: 'profileResultValueInRange', async: false })
export class ResultValueConstraint implements ValidatorConstraintInterface {
  validate(_value: unknown, args: ValidationArguments): boolean {
    const input = args.object as {
      level?: string;
      resultScale?: string | null;
      resultValue?: string;
    };
    const resultValue = input.resultValue ?? '';
    if (resultValue === '') return true;

    if (BOARD_LEVELS.has(input.level as never)) {
      return isNumericInRange(resultValue, 0, 5);
    }
    if (OVERSEAS_LEVELS.has(input.level as never)) {
      return true;
    }

    const scale = input.resultScale ?? 'CGPA_4';
    if (!RESULT_SCALES.includes(scale as never)) return true;
    if (scale === 'CLASS_DIVISION') return true;
    if (scale === 'CGPA_4') return isNumericInRange(resultValue, 0, 4);
    if (scale === 'CGPA_5') return isNumericInRange(resultValue, 0, 5);
    return isNumericInRange(resultValue, 0, 100);
  }

  defaultMessage(): string {
    return 'resultValue is outside the allowed range for the level or result scale';
  }
}

function isNumericInRange(value: string, min: number, max: number): boolean {
  if (!/^\d+(?:\.\d+)?$/.test(value)) return false;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= min && parsed <= max;
}
