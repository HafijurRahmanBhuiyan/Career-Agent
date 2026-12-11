import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { AppConfigService } from '../../config/app-config.service';

export class DecryptionError extends Error {
  constructor() {
    super('Unable to decrypt stored value');
    this.name = 'DecryptionError';
  }
}

const KEY_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]*$/;

function decodePart(value: string, length?: number): Buffer {
  if (!BASE64URL_PATTERN.test(value)) throw new DecryptionError();
  const decoded = Buffer.from(value, 'base64url');
  if (
    decoded.toString('base64url') !== value ||
    (length !== undefined && decoded.length !== length)
  ) {
    throw new DecryptionError();
  }
  return decoded;
}

@Injectable()
export class EncryptionService {
  private readonly keys: ReadonlyMap<string, Buffer>;

  constructor(private readonly config: AppConfigService) {
    this.keys = new Map(
      Object.entries(config.config.encryptionKeys).map(([id, key]) => [
        id,
        Buffer.from(key, 'base64'),
      ]),
    );
  }

  encrypt(plaintext: string, context: string): string {
    const keyId = this.config.config.encryptionKeyId;
    const key = this.keys.get(keyId);
    if (key === undefined) throw new DecryptionError();
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
    cipher.setAAD(Buffer.from(context, 'utf8'));
    const data = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v1.${keyId}.${iv.toString('base64url')}.${tag.toString('base64url')}.${data.toString('base64url')}`;
  }

  decrypt(ciphertext: string, context: string): string {
    try {
      const parts = ciphertext.split('.');
      const keyIdPart = parts[1] ?? '';
      if (parts.length !== 5 || parts[0] !== 'v1' || !KEY_ID_PATTERN.test(keyIdPart)) {
        throw new DecryptionError();
      }
      const keyId = keyIdPart;
      const encodedIv = parts[2] ?? '';
      const encodedTag = parts[3] ?? '';
      const encodedData = parts[4] ?? '';
      const key = this.keys.get(keyId);
      if (key === undefined) throw new DecryptionError();
      const iv = decodePart(encodedIv, 12);
      const tag = decodePart(encodedTag, 16);
      const data = decodePart(encodedData);
      const decipher = createDecipheriv('aes-256-gcm', key, iv, { authTagLength: 16 });
      decipher.setAAD(Buffer.from(context, 'utf8'));
      decipher.setAuthTag(tag);
      return Buffer.concat([decipher.update(data), decipher.final()]).toString('utf8');
    } catch {
      throw new DecryptionError();
    }
  }

  needsRotation(ciphertext: string): boolean {
    return ciphertext.split('.')[1] !== this.config.config.encryptionKeyId;
  }
}
