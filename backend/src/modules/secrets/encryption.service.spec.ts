import { loadConfig } from '../../config/config.schema';
import { AppConfigService } from '../../config/app-config.service';
import { DecryptionError, EncryptionService } from './encryption.service';

const testKeys = {
  old: Buffer.alloc(32, 1).toString('base64'),
  current: Buffer.alloc(32, 2).toString('base64'),
};

function service(currentId = 'current') {
  const config = loadConfig({
    DATABASE_URL: 'postgresql://u:p@127.0.0.1:5432/db',
    REDIS_URL: 'redis://127.0.0.1:6379',
    GOOGLE_CLIENT_ID: 'test-client',
    ENCRYPTION_KEYS: JSON.stringify(testKeys),
    ENCRYPTION_KEY_ID: currentId,
  });
  return new EncryptionService({ config } as AppConfigService);
}

describe('EncryptionService', () => {
  const encryption = service();

  it('round trips with context and randomizes each encryption', () => {
    const one = encryption.encrypt('provider-secret-1234', 'ai-provider-key:user:record');
    const two = encryption.encrypt('provider-secret-1234', 'ai-provider-key:user:record');
    expect(one).not.toBe(two);
    expect(one.startsWith('v1.current.')).toBe(true);
    expect(encryption.decrypt(one, 'ai-provider-key:user:record')).toBe('provider-secret-1234');
  });

  it.each([
    ['data', (parts: string[]) => `${parts.slice(0, 4).join('.')}.${parts[4]}x`],
    [
      'tag',
      (parts: string[]) => `${parts[0]}.${parts[1]}.${parts[2]}.${'A'.repeat(22)}.${parts[4]}`,
    ],
    [
      'iv',
      (parts: string[]) => `${parts[0]}.${parts[1]}.${'A'.repeat(16)}.${parts[3]}.${parts[4]}`,
    ],
    ['key id', (parts: string[]) => `${parts[0]}.missing.${parts[2]}.${parts[3]}.${parts[4]}`],
  ])('rejects tampered %s without exposing secret material', (_name, tamper) => {
    const ciphertext = encryption.encrypt('do-not-expose-key-or-plaintext', 'context');
    const corrupted = tamper(ciphertext.split('.'));
    let caught: unknown;
    try {
      encryption.decrypt(corrupted, 'context');
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(DecryptionError);
    expect((caught as Error).message).not.toContain('do-not-expose');
    expect((caught as Error).message).not.toContain(testKeys.current);
  });

  it('rejects ciphertext moved to another user or record', () => {
    const ciphertext = encryption.encrypt('secret', 'ai-provider-key:user-a:record-a');
    expect(() => encryption.decrypt(ciphertext, 'ai-provider-key:user-b:record-a')).toThrow(
      DecryptionError,
    );
    expect(() => encryption.decrypt(ciphertext, 'ai-provider-key:user-a:record-b')).toThrow(
      DecryptionError,
    );
  });

  it('decrypts old key ciphertext and re-encrypts under the current key', () => {
    const oldService = service('old');
    const oldCiphertext = oldService.encrypt('secret', 'context');
    expect(encryption.needsRotation(oldCiphertext)).toBe(true);
    const currentCiphertext = encryption.encrypt(
      encryption.decrypt(oldCiphertext, 'context'),
      'context',
    );
    expect(encryption.needsRotation(currentCiphertext)).toBe(false);
    expect(encryption.decrypt(currentCiphertext, 'context')).toBe('secret');
  });
});
