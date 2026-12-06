import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';

export type OktaOAuthMode = 'login' | 'link';

interface OktaOAuthState {
  purpose: 'okta-oauth';
  mode: OktaOAuthMode;
  userId?: string;
  issuer: string;
  nonce: string;
  codeVerifier: string;
  expiresAt: number;
}

interface OktaTokenResponse {
  access_token?: string;
  id_token?: string;
  token_type?: string;
  expires_in?: number;
}

interface OktaIdTokenClaims {
  sub?: string;
  iss?: string;
  aud?: string | string[];
  nonce?: string;
  email?: string;
  preferred_username?: string;
  name?: string;
}

interface OktaUserInfoResponse {
  sub?: string;
  email?: string;
  name?: string;
  preferred_username?: string;
}

@Injectable()
export class OktaService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly jwt: JwtService,
  ) {}

  private normalizeIssuer(rawIssuer?: string): string {
    const candidate = (
      rawIssuer?.trim() ||
      this.config.get<string>('OKTA_ISSUER')?.trim() ||
      ''
    ).replace(/\/+$/, '');

    if (!candidate) {
      throw new BadRequestException('OKTA_ISSUER is not configured.');
    }

    return candidate;
  }

  private getScopes(): string[] {
    const raw = this.config.get<string>('OKTA_SCOPES');
    const parsed = (raw ?? 'openid profile email')
      .split(/[\s,]+/)
      .map((s) => s.trim())
      .filter(Boolean);

    const unique = new Set(['openid', 'profile', 'email', ...parsed]);
    return Array.from(unique);
  }

  private getStateSecret(): string {
    const secret =
      this.config.get<string>('OAUTH_STATE_SECRET')?.trim() ||
      this.config.get<string>('JWT_SECRET')?.trim();

    if (!secret) {
      throw new BadRequestException(
        'OAUTH_STATE_SECRET or JWT_SECRET must be configured.',
      );
    }

    return secret;
  }

  private decodeJwtPayload(jwtToken: string): OktaIdTokenClaims {
    const parts = jwtToken.split('.');
    if (parts.length !== 3) {
      throw new UnauthorizedException('Invalid Okta ID token format.');
    }

    try {
      const json = Buffer.from(parts[1], 'base64url').toString('utf8');
      return JSON.parse(json) as OktaIdTokenClaims;
    } catch {
      throw new UnauthorizedException('Unable to decode Okta ID token claims.');
    }
  }

  async createAuthorizationUrl(
    mode: OktaOAuthMode,
    userId?: string,
    issuerOverride?: string,
  ): Promise<{ authorizationUrl: string }> {
    if (mode === 'link' && !userId) {
      throw new UnauthorizedException(
        'An authenticated user is required to link an Okta account.',
      );
    }

    const issuer = this.normalizeIssuer(issuerOverride);
    const clientId = this.config.getOrThrow<string>('OKTA_CLIENT_ID').trim();
    const redirectUri = this.config
      .getOrThrow<string>('OKTA_REDIRECT_URI')
      .trim();

    const codeVerifier = randomBytes(32).toString('base64url');
    const codeChallenge = createHash('sha256')
      .update(codeVerifier)
      .digest('base64url');
    const nonce = randomBytes(32).toString('base64url');

    const statePayload: OktaOAuthState = {
      purpose: 'okta-oauth',
      mode,
      userId,
      issuer,
      nonce,
      codeVerifier,
      expiresAt: Date.now() + 5 * 60 * 1000,
    };

    const state = this.signState(statePayload);
    const url = new URL(`${issuer}/v1/authorize`);
    url.searchParams.set('client_id', clientId);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('scope', this.getScopes().join(' '));
    url.searchParams.set('redirect_uri', redirectUri);
    url.searchParams.set('state', state);
    url.searchParams.set('nonce', nonce);
    url.searchParams.set('code_challenge', codeChallenge);
    url.searchParams.set('code_challenge_method', 'S256');

    return { authorizationUrl: url.toString() };
  }

  async handleCallback(
    code?: string,
    state?: string,
    oauthError?: string,
    oauthErrorDescription?: string,
  ): Promise<Record<string, unknown>> {
    if (oauthError) {
      throw new UnauthorizedException(
        oauthErrorDescription || `Okta authentication failed: ${oauthError}`,
      );
    }

    if (!code || !state) {
      throw new BadRequestException(
        'Okta authorization code and state are required.',
      );
    }

    const statePayload = this.verifyState(state);
    const clientId = this.config.getOrThrow<string>('OKTA_CLIENT_ID').trim();
    const clientSecret = this.config
      .getOrThrow<string>('OKTA_CLIENT_SECRET')
      .trim();
    const redirectUri = this.config
      .getOrThrow<string>('OKTA_REDIRECT_URI')
      .trim();

    const params = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: clientId,
      client_secret: clientSecret,
      redirect_uri: redirectUri,
      code,
      code_verifier: statePayload.codeVerifier,
    });

    const tokenResponse = await fetch(`${statePayload.issuer}/v1/token`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Accept: 'application/json',
      },
      body: params.toString(),
    });

    if (!tokenResponse.ok) {
      throw new UnauthorizedException(
        'Okta authorization code could not be exchanged for tokens.',
      );
    }

    const tokens = (await tokenResponse.json()) as OktaTokenResponse;
    if (!tokens.id_token) {
      throw new UnauthorizedException('Okta did not return an ID token.');
    }

    const claims = this.decodeJwtPayload(tokens.id_token);

    if (
      !claims.sub ||
      !claims.nonce ||
      claims.nonce !== statePayload.nonce
    ) {
      throw new UnauthorizedException('Okta identity claim validation failed.');
    }

    if (claims.iss && claims.iss.replace(/\/+$/, '') !== statePayload.issuer) {
      throw new UnauthorizedException('Okta token issuer mismatch.');
    }

    let email = claims.email ?? claims.preferred_username ?? null;
    let displayName = claims.name ?? null;

    if ((!email || !displayName) && tokens.access_token) {
      const userInfo = await this.fetchUserInfo(
        statePayload.issuer,
        tokens.access_token,
      );
      email = email ?? userInfo?.email ?? userInfo?.preferred_username ?? null;
      displayName = displayName ?? userInfo?.name ?? null;
    }

    const effectiveIssuer = (claims.iss ?? statePayload.issuer).replace(
      /\/+$/,
      '',
    );
    const oktaSubjectId = claims.sub;

    if (statePayload.mode === 'link') {
      return this.linkOktaIdentity({
        userId: statePayload.userId!,
        issuer: effectiveIssuer,
        oktaSubjectId,
        email,
        displayName,
      });
    }

    return this.loginWithOkta({
      issuer: effectiveIssuer,
      oktaSubjectId,
      email,
    });
  }

  private async fetchUserInfo(
    issuer: string,
    accessToken: string,
  ): Promise<OktaUserInfoResponse | null> {
    try {
      const res = await fetch(`${issuer}/v1/userinfo`, {
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
      });
      if (!res.ok) {
        return null;
      }
      return (await res.json()) as OktaUserInfoResponse;
    } catch {
      return null;
    }
  }

  private async loginWithOkta(input: {
    issuer: string;
    oktaSubjectId: string;
    email: string | null;
  }): Promise<Record<string, unknown>> {
    const identity = await this.prisma.oktaIdentity.findUnique({
      where: {
        issuer_oktaSubjectId: {
          issuer: input.issuer,
          oktaSubjectId: input.oktaSubjectId,
        },
      },
      include: {
        user: true,
      },
    });

    if (!identity) {
      throw new UnauthorizedException(
        'This Okta account is not linked to an application user. Sign in using your existing account and link Okta from your account settings.',
      );
    }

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

  private async linkOktaIdentity(input: {
    userId: string;
    issuer: string;
    oktaSubjectId: string;
    email: string | null;
    displayName: string | null;
  }): Promise<Record<string, unknown>> {
    const user = await this.prisma.user.findUnique({
      where: { id: input.userId },
    });

    if (!user) {
      throw new UnauthorizedException('The application user no longer exists.');
    }

    const existingIdentity = await this.prisma.oktaIdentity.findUnique({
      where: {
        issuer_oktaSubjectId: {
          issuer: input.issuer,
          oktaSubjectId: input.oktaSubjectId,
        },
      },
    });

    if (existingIdentity && existingIdentity.userId !== input.userId) {
      throw new ConflictException(
        'This Okta account is already linked to another application user.',
      );
    }

    await this.prisma.oktaIdentity.upsert({
      where: {
        issuer_oktaSubjectId: {
          issuer: input.issuer,
          oktaSubjectId: input.oktaSubjectId,
        },
      },
      create: {
        userId: input.userId,
        issuer: input.issuer,
        oktaSubjectId: input.oktaSubjectId,
        email: input.email,
        displayName: input.displayName,
      },
      update: {
        email: input.email,
        displayName: input.displayName,
      },
    });

    return {
      linked: true,
      message: 'Okta account successfully linked.',
    };
  }

  private signState(payload: OktaOAuthState): string {
    const secret = this.getStateSecret();
    const encodedPayload = Buffer.from(JSON.stringify(payload)).toString(
      'base64url',
    );
    const signature = createHmac('sha256', secret)
      .update(encodedPayload)
      .digest('base64url');

    return `${encodedPayload}.${signature}`;
  }

  private verifyState(state: string): OktaOAuthState {
    try {
      const secret = this.getStateSecret();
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
      ) as OktaOAuthState;

      if (
        payload.purpose !== 'okta-oauth' ||
        !['login', 'link'].includes(payload.mode) ||
        !payload.nonce ||
        !payload.codeVerifier ||
        !payload.issuer ||
        !Number.isFinite(payload.expiresAt) ||
        payload.expiresAt < Date.now()
      ) {
        throw new Error('Expired or invalid OAuth state.');
      }

      if (payload.mode === 'link' && !payload.userId) {
        throw new Error('Missing user identity.');
      }

      return payload;
    } catch {
      throw new UnauthorizedException(
        'Okta OAuth state is invalid or expired. Please restart authentication.',
      );
    }
  }
}