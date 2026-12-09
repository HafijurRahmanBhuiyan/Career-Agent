import { ValidatorConstraint, ValidatorConstraintInterface } from 'class-validator';
import { CV_CONTENT_MAX_BYTES } from '../cv.constants';

@ValidatorConstraint({ name: 'cvContentSize', async: false })
export class CvContentSizeConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    try {
      return Buffer.byteLength(JSON.stringify(value), 'utf8') <= CV_CONTENT_MAX_BYTES;
    } catch {
      return false;
    }
  }

  defaultMessage(): string {
    return `must serialize to no more than ${CV_CONTENT_MAX_BYTES} bytes`;
  }
}
