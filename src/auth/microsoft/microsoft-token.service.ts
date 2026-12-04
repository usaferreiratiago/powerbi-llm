
import {
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  AccountInfo,
  ConfidentialClientApplication,
} from '@azure/msal-node';

import { PrismaService } from '../../prisma/prisma.service';
import { EncryptionService } from '../../common/security/encryption.service';

@Injectable()
export class MicrosoftTokenService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly encryption: EncryptionService,
    private readonly config: ConfigService,
  ) {}

  createClient(
    tenantId: string,
  ): ConfidentialClientApplication {
    const clientId = this.config.getOrThrow<string>(
      'ENTRA_CLIENT_ID',
    );

    const clientSecret = this.config.getOrThrow<string>(
      'ENTRA_CLIENT_SECRET',
    );

    return new ConfidentialClientApplication({
      auth: {
        clientId,
        clientSecret,
        authority: `https://login.microsoftonline.com/${tenantId}`,
      },
      system: {
        loggerOptions: {
          piiLoggingEnabled: false,
          loggerCallback: () => undefined,
        },
      },
    });
  }

  async restoreCache(
    userId: string,
    tenantId: string,
    client: ConfidentialClientApplication,
  ): Promise<boolean> {
    const stored = await this.prisma.microsoftOAuthToken.findUnique({
      where: {
        userId_tenantId: {
          userId,
          tenantId,
        },
      },
    });

    if (!stored) {
      return false;
    }

    const serializedCache = this.encryption.decrypt(
      stored.encryptedTokenCache,
    );

    client.getTokenCache().deserialize(serializedCache);

    return true;
  }

  async persistCache(
    userId: string,
    tenantId: string,
    client: ConfidentialClientApplication,
  ): Promise<void> {
    const serializedCache = client.getTokenCache().serialize();

    if (!serializedCache) {
      throw new UnauthorizedException(
        'Microsoft token cache is empty.',
      );
    }

    const encryptedTokenCache = this.encryption.encrypt(
      serializedCache,
    );

    await this.prisma.microsoftOAuthToken.upsert({
      where: {
        userId_tenantId: {
          userId,
          tenantId,
        },
      },
      create: {
        userId,
        tenantId,
        encryptedTokenCache,
      },
      update: {
        encryptedTokenCache,
      },
    });
  }

  async getAccessToken(
    userId: string,
    tenantId: string,
    scopes?: string[],
  ): Promise<string> {
    const client = this.createClient(tenantId);

    const restored = await this.restoreCache(
      userId,
      tenantId,
      client,
    );

    if (!restored) {
      throw new UnauthorizedException(
        'Microsoft authorization is required. Please connect your Microsoft account.',
      );
    }

    const accounts: AccountInfo[] = await client
      .getTokenCache()
      .getAllAccounts();

    const account = accounts.find(
      (item) => item.tenantId === tenantId,
    );

    if (!account) {
      throw new UnauthorizedException(
        'No Microsoft account was found in the stored token cache.',
      );
    }

    const requestedScopes =
      scopes ?? this.getDefaultScopes();

    try {
      const result = await client.acquireTokenSilent({
        account,
        scopes: requestedScopes,
      });

      if (!result?.accessToken) {
        throw new UnauthorizedException(
          'Microsoft did not return a valid access token.',
        );
      }

      await this.persistCache(
        userId,
        tenantId,
        client,
      );

      return result.accessToken;
    } catch {
      throw new UnauthorizedException(
        'Unable to acquire a Microsoft access token silently. The user may need to reconnect their Microsoft account.',
      );
    }
  }

  getDefaultScopes(): string[] {
    const configured = this.config.get<string>(
      'MICROSOFT_OAUTH_SCOPES',
    );

    if (configured) {
      return configured
        .split(',')
        .map((scope) => scope.trim())
        .filter(Boolean);
    }

    return [
      'https://analysis.windows.net/powerbi/api/Dataset.Read.All',
      'https://analysis.windows.net/powerbi/api/Workspace.Read.All',
    ];
  }

  async removeTokenCache(
    userId: string,
    tenantId: string,
  ): Promise<void> {
    await this.prisma.microsoftOAuthToken.deleteMany({
      where: {
        userId,
        tenantId,
      },
    });
  }
}
