
import {
  Injectable,
  InternalServerErrorException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from 'node:crypto';

@Injectable()
export class EncryptionService {
  private readonly algorithm = 'aes-256-gcm';
  private readonly key: Buffer;

  constructor(private readonly config: ConfigService) {
    const secret = this.config.get<string>(
      'OAUTH_TOKEN_ENCRYPTION_KEY',
    );

    if (!secret || secret.length < 32) {
      throw new Error(
        'OAUTH_TOKEN_ENCRYPTION_KEY must contain at least 32 characters.',
      );
    }

    this.key = createHash('sha256')
      .update(secret, 'utf8')
      .digest();
  }

  encrypt(plaintext: string): string {
    if (!plaintext) {
      throw new InternalServerErrorException(
        'Cannot encrypt an empty value.',
      );
    }

    const iv = randomBytes(12);

    const cipher = createCipheriv(
      this.algorithm,
      this.key,
      iv,
    );

    const encrypted = Buffer.concat([
      cipher.update(plaintext, 'utf8'),
      cipher.final(),
    ]);

    const authTag = cipher.getAuthTag();

    return [
      'v1',
      iv.toString('hex'),
      authTag.toString('hex'),
      encrypted.toString('hex'),
    ].join(':');
  }

  decrypt(encryptedValue: string): string {
    try {
      const parts = encryptedValue.split(':');

      if (parts.length !== 4 || parts[0] !== 'v1') {
        throw new Error('Unsupported encrypted payload format.');
      }

      const [, ivHex, authTagHex, encryptedHex] = parts;

      const iv = Buffer.from(ivHex, 'hex');
      const authTag = Buffer.from(authTagHex, 'hex');
      const encrypted = Buffer.from(encryptedHex, 'hex');

      if (
        iv.length !== 12 ||
        authTag.length !== 16 ||
        encrypted.length === 0
      ) {
        throw new Error('Invalid encrypted payload.');
      }

      const decipher = createDecipheriv(
        this.algorithm,
        this.key,
        iv,
      );

      decipher.setAuthTag(authTag);

      const decrypted = Buffer.concat([
        decipher.update(encrypted),
        decipher.final(),
      ]);

      return decrypted.toString('utf8');
    } catch {
      throw new InternalServerErrorException(
        'Unable to decrypt the Microsoft OAuth token cache.',
      );
    }
  }
}
