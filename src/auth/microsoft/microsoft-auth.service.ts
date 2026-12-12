
import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  AuthenticationResult,
} from '@azure/msal-node';
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';

import { PrismaService } from '../../prisma/prisma.service';
import { MicrosoftTokenService } from './microsoft-token.service';

type MicrosoftOAuthMode = 'login' | 'link';

interface MicrosoftOAuthState {
  purpose: 'microsoft-oauth';
  mode: MicrosoftOAuthMode;
  userId?: string;
  nonce: string;
  codeVerifier: string;
  authorityTenant: string;
  expiresAt: number;
}

interface MicrosoftIdTokenClaims {
  oid?: string;
  tid?: string;
  nonce?: string;
  email?: string;
  preferred_username?: string;
  name?: string;
}

@Injectable()
export class MicrosoftAuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly jwt: JwtService,
    private readonly microsoftTokens: MicrosoftTokenService,
  ) {}

  async createAuthorizationUrl(
    mode: MicrosoftOAuthMode,
    userId?: string,
  ): Promise<{ authorizationUrl: string }> {
    if (mode === 'link' && !userId) {
      throw new UnauthorizedException(
        'An authenticated user is required to link a Microsoft account.',
      );
    }

    const authorityTenant =
      this.config.get<string>('ENTRA_TENANT_ID') ||
      'organizations';

    const redirectUri = this.config.getOrThrow<string>(
      'ENTRA_REDIRECT_URI',
    );

    const client = this.microsoftTokens.createClient(
      authorityTenant,
    );

    const codeVerifier = randomBytes(32).toString('base64url');

    const codeChallenge = createHash('sha256')
      .update(codeVerifier)
      .digest('base64url');

    const nonce = randomBytes(32).toString('base64url');

    const statePayload: MicrosoftOAuthState = {
      purpose: 'microsoft-oauth',
      mode,
      userId,
      nonce,
      codeVerifier,
      authorityTenant,
      expiresAt: Date.now() + 5 * 60 * 1000,
    };

    const state = this.signState(statePayload);

    const scopes = [
      'openid',
      'profile',
      'email',
      'offline_access',
      ...this.microsoftTokens.getDefaultScopes(),
    ];

    const authorizationUrl = await client.getAuthCodeUrl({
      scopes,
      redirectUri,
      responseMode: 'query',
      state,
      nonce,
      codeChallenge,
      codeChallengeMethod: 'S256',
    });

    return { authorizationUrl };
  }

  async handleCallback(
    code: string,
    state: string,
  ): Promise<Record<string, unknown>> {
    if (!code || !state) {
      throw new BadRequestException(
        'Microsoft authorization code and state are required.',
      );
    }

    const statePayload = this.verifyState(state);

    const redirectUri = this.config.getOrThrow<string>(
      'ENTRA_REDIRECT_URI',
    );

    const client = this.microsoftTokens.createClient(
      statePayload.authorityTenant,
    );

    let tokenResponse: AuthenticationResult | null;

    try {
      tokenResponse = await client.acquireTokenByCode({
        code,
        redirectUri,
        scopes: [
          'openid',
          'profile',
          'email',
          'offline_access',
          ...this.microsoftTokens.getDefaultScopes(),
        ],
        codeVerifier: statePayload.codeVerifier,
      });
    } catch {
      throw new UnauthorizedException(
        'Microsoft authorization code could not be exchanged for tokens.',
      );
    }

    if (!tokenResponse?.idTokenClaims) {
      throw new UnauthorizedException(
        'Microsoft did not return valid identity claims.',
      );
    }

    const claims = tokenResponse.idTokenClaims as unknown as
      MicrosoftIdTokenClaims;

    if (
      !claims.oid ||
      !claims.tid ||
      !claims.nonce ||
      claims.nonce !== statePayload.nonce
    ) {
      throw new UnauthorizedException(
        'Microsoft identity validation failed.',
      );
    }

    const tenantId = claims.tid;
    const microsoftObjectId = claims.oid;

    const email =
      claims.preferred_username ??
      claims.email ??
      null;

    const displayName = claims.name ?? null;

    if (statePayload.mode === 'link') {
      return this.linkMicrosoftIdentity({
        userId: statePayload.userId!,
        tenantId,
        microsoftObjectId,
        email,
        displayName,
        client,
      });
    }

    return this.loginWithMicrosoft({
      tenantId,
      microsoftObjectId,
      email,
      client,
    });
  }

  private async loginWithMicrosoft(input: {
    tenantId: string;
    microsoftObjectId: string;
    email: string | null;
    client: ReturnType<MicrosoftTokenService['createClient']>;
  }): Promise<Record<string, unknown>> {
    const identity = await this.prisma.microsoftIdentity.findUnique({
      where: {
        tenantId_microsoftObjectId: {
          tenantId: input.tenantId,
          microsoftObjectId: input.microsoftObjectId,
        },
      },
      include: {
        user: true,
      },
    });

    if (!identity) {
      throw new UnauthorizedException(
        'This Microsoft account is not linked to an application user. Sign in using your existing account and link Microsoft from your account settings.',
      );
    }

    await this.microsoftTokens.persistCache(
      identity.userId,
      input.tenantId,
      input.client,
    );

    const accessToken = await this.jwt.signAsync({
      sub: identity.user.id,
      email: identity.user.email,
    });

    return {
      accessToken,
      tokenType: 'Bearer',
      user: {
        id: identity.user.id,
        email: identity.user.email,
        name: identity.user.name,
      },
    };
  }

  private async linkMicrosoftIdentity(input: {
    userId: string;
    tenantId: string;
    microsoftObjectId: string;
    email: string | null;
    displayName: string | null;
    client: ReturnType<MicrosoftTokenService['createClient']>;
  }): Promise<Record<string, unknown>> {
    const user = await this.prisma.user.findUnique({
      where: { id: input.userId },
    });

    if (!user) {
      throw new UnauthorizedException(
        'The application user no longer exists.',
      );
    }

    const existingIdentity =
      await this.prisma.microsoftIdentity.findUnique({
        where: {
          tenantId_microsoftObjectId: {
            tenantId: input.tenantId,
            microsoftObjectId: input.microsoftObjectId,
          },
        },
      });

    if (
      existingIdentity &&
      existingIdentity.userId !== input.userId
    ) {
      throw new ConflictException(
        'This Microsoft account is already linked to another application user.',
      );
    }

    await this.prisma.microsoftIdentity.upsert({
      where: {
        tenantId_microsoftObjectId: {
          tenantId: input.tenantId,
          microsoftObjectId: input.microsoftObjectId,
        },
      },
      create: {
        userId: input.userId,
        tenantId: input.tenantId,
        microsoftObjectId: input.microsoftObjectId,
        email: input.email,
        displayName: input.displayName,
      },
      update: {
        email: input.email,
        displayName: input.displayName,
      },
    });

    await this.microsoftTokens.persistCache(
      input.userId,
      input.tenantId,
      input.client,
    );

    return {
      linked: true,
      message: 'Microsoft account successfully linked.',
    };
  }

  private signState(payload: MicrosoftOAuthState): string {
    const secret = this.config.getOrThrow<string>(
      'OAUTH_STATE_SECRET',
    );

    const encodedPayload = Buffer.from(
      JSON.stringify(payload),
    ).toString('base64url');

    const signature = createHmac('sha256', secret)
      .update(encodedPayload)
      .digest('base64url');

    return `${encodedPayload}.${signature}`;
  }

  private verifyState(state: string): MicrosoftOAuthState {
    try {
      const secret = this.config.getOrThrow<string>(
        'OAUTH_STATE_SECRET',
      );

      const parts = state.split('.');

      if (parts.length !== 2) {
        throw new Error('Invalid state format.');
      }

      const [encodedPayload, suppliedSignature] = parts;

      const expectedSignature = createHmac('sha256', secret)
        .update(encodedPayload)
        .digest('base64url');

      const supplied = Buffer.from(suppliedSignature);
      const expected = Buffer.from(expectedSignature);

      if (
        supplied.length !== expected.length ||
        !timingSafeEqual(supplied, expected)
      ) {
        throw new Error('Invalid state signature.');
      }

      const payload = JSON.parse(
        Buffer.from(encodedPayload, 'base64url').toString('utf8'),
      ) as MicrosoftOAuthState;

      if (
        payload.purpose !== 'microsoft-oauth' ||
        !['login', 'link'].includes(payload.mode) ||
        !payload.nonce ||
        !payload.codeVerifier ||
        !payload.authorityTenant ||
        !Number.isFinite(payload.expiresAt) ||
        payload.expiresAt < Date.now()
      ) {
        throw new Error('Expired or invalid OAuth state.');
      }

      if (
        payload.mode === 'link' &&
        !payload.userId
      ) {
        throw new Error('Missing user identity.');
      }

      return payload;
    } catch {
      throw new UnauthorizedException(
        'Microsoft OAuth state is invalid or expired. Please restart authentication.',
      );
    }
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
