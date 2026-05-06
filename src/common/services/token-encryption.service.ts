import { Inject, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createCipheriv, createDecipheriv, randomBytes } from 'crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;
const AUTH_TAG_LENGTH = 16;
const ENCRYPTED_PREFIX = 'enc:';

@Injectable()
export class TokenEncryptionService {
  private readonly logger = new Logger(TokenEncryptionService.name);
  private readonly key: Buffer | null;

  constructor(@Inject(ConfigService) private readonly configService: ConfigService) {
    const keyBase64 =
      this.configService.get<string>('TOKEN_ENCRYPTION_KEY') ??
      this.configService.get<string>('ENCRYPTION_KEY');

    if (keyBase64) {
      this.key = Buffer.from(keyBase64, 'base64');
      if (this.key.length !== 32) {
        throw new Error('TOKEN_ENCRYPTION_KEY must be 32 bytes (256 bits) base64-encoded');
      }
    } else {
      if (this.configService.get<string>('NODE_ENV') === 'production') {
        throw new Error('TOKEN_ENCRYPTION_KEY must be configured in production');
      }
      this.key = null;
      this.logger.warn('No TOKEN_ENCRYPTION_KEY set. OAuth tokens will be stored in plaintext.');
    }
  }

  encrypt(plaintext: string): string {
    if (!this.key) {
      return plaintext;
    }

    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv(ALGORITHM, this.key, iv);

    const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);

    const authTag = cipher.getAuthTag();
    const result = Buffer.concat([iv, encrypted, authTag]);

    return ENCRYPTED_PREFIX + result.toString('base64');
  }

  decrypt(ciphertext: string): string {
    if (!this.key) {
      return ciphertext;
    }

    if (!this.isEncrypted(ciphertext)) {
      return ciphertext;
    }

    const data = Buffer.from(ciphertext.slice(ENCRYPTED_PREFIX.length), 'base64');

    if (data.length < IV_LENGTH + AUTH_TAG_LENGTH) {
      throw new Error('Invalid encrypted token: too short');
    }

    const iv = data.subarray(0, IV_LENGTH);
    const authTag = data.subarray(data.length - AUTH_TAG_LENGTH);
    const encrypted = data.subarray(IV_LENGTH, data.length - AUTH_TAG_LENGTH);

    const decipher = createDecipheriv(ALGORITHM, this.key, iv);
    decipher.setAuthTag(authTag);

    const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);

    return decrypted.toString('utf8');
  }

  isEncrypted(value: string): boolean {
    return value.startsWith(ENCRYPTED_PREFIX);
  }

  isConfigured(): boolean {
    return this.key !== null;
  }
}
