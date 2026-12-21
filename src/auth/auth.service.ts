
import {
  BadRequestException,
  ConflictException,
  Injectable,
  InternalServerErrorException,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import * as nodemailer from 'nodemailer';
import { createHash, randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import {
  ForgotPasswordDto,
  LoginDto,
  RegisterDto,
  ResetPasswordDto,
} from './dto/auth.dto';

const RESET_TOKEN_TTL_MS = 30 * 60 * 1000;

const slugify = (value: string): string =>
  value
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 40);

const hashResetToken = (rawToken: string): string =>
  createHash('sha256').update(rawToken).digest('hex');

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);
  private transporter: nodemailer.Transporter | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
  ) {}

  async register(dto: RegisterDto) {
    const email = dto.email.toLowerCase().trim();

    const existing = await this.prisma.user.findUnique({
      where: { email },
    });

    if (existing) {
      throw new ConflictException('Email already registered');
    }

    const orgSlug = `${slugify(dto.organizationName) || 'org'}-${randomBytes(3).toString('hex')}`;

    const passwordHash = await argon2.hash(dto.password);

    const user = await this.prisma.user.create({
      data: {
        email,
        name: dto.name,
        passwordHash,
        memberships: {
          create: {
            role: 'OWNER',
            organization: {
              create: {
                name: dto.organizationName,
                slug: orgSlug,
              },
            },
          },
        },
      },
      include: {
        memberships: true,
      },
    });

    return {
      ...this.token(user.id, user.email),
      organizationId: user.memberships[0]?.organizationId ?? null,
    };
  }

  async login(dto: LoginDto) {
    const email = dto.email.toLowerCase().trim();

    let user: Awaited<
      ReturnType<typeof this.prisma.user.findUnique>
    >;

    try {
      user = await this.prisma.user.findUnique({
        where: { email },
      });
    } catch (error) {
      this.logAuthFailure('Login database lookup failed', error);
      throw error;
    }

    if (!user || !user.passwordHash) {
      throw new UnauthorizedException('Invalid credentials');
    }

    let isValidPassword: boolean;

    try {
      isValidPassword = await argon2.verify(
        user.passwordHash,
        dto.password,
      );
    } catch (error) {
      this.logAuthFailure('Login password verification failed', error);
      throw error;
    }

    if (!isValidPassword) {
      throw new UnauthorizedException('Invalid credentials');
    }

    try {
      return this.token(user.id, user.email);
    } catch (error) {
      this.logAuthFailure('Login token generation failed', error);
      throw error;
    }
  }

  async forgotPassword(
    dto: ForgotPasswordDto,
  ): Promise<{ message: string }> {
    const email = dto.email.toLowerCase().trim();

    const genericResponse = {
      message:
        'If an account exists for that email address, a password reset link has been sent.',
    };

    const user = await this.prisma.user.findUnique({
      where: { email },
    });

    if (!user) {
      return genericResponse;
    }

    const rawToken = randomBytes(32).toString('hex');
    const tokenHash = hashResetToken(rawToken);
    const expiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS);

    await this.prisma.$transaction([
      this.prisma.passwordResetToken.updateMany({
        where: {
          userId: user.id,
          usedAt: null,
        },
        data: {
          usedAt: new Date(),
        },
      }),
      this.prisma.passwordResetToken.create({
        data: {
          userId: user.id,
          tokenHash,
          expiresAt,
        },
      }),
    ]);

    const appUrl = (
      this.config.get<string>('APP_URL') ??
      this.config.get<string>('CORS_ORIGINS')?.split(',')[0] ??
      'http://localhost:5173'
    ).replace(/\/+$/, '');

    const resetUrl = `${appUrl}/?resetToken=${encodeURIComponent(rawToken)}`;

    await this.sendPasswordResetEmail(user.email, resetUrl);

    return genericResponse;
  }

  async resetPassword(
    dto: ResetPasswordDto,
  ): Promise<{ message: string }> {
    const tokenHash = hashResetToken(dto.token.trim());
    const now = new Date();

    const record = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash },
      include: { user: true },
    });

    if (!record || record.usedAt || record.expiresAt <= now) {
      throw new BadRequestException(
        'Invalid or expired password reset token',
      );
    }

    const nextPasswordHash = await argon2.hash(dto.newPassword);

    await this.prisma.$transaction([
      this.prisma.user.update({
        where: { id: record.userId },
        data: {
          passwordHash: nextPasswordHash,
        },
      }),
      this.prisma.passwordResetToken.update({
        where: { id: record.id },
        data: {
          usedAt: now,
        },
      }),
    ]);

    return {
      message:
        'Password has been reset successfully. You can now sign in.',
    };
  }

  async me(userId: string) {
    return this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        name: true,
        avatarUrl: true,
        jobTitle: true,
        phone: true,
        memberships: {
          select: {
            role: true,
            organization: {
              select: {
                id: true,
                name: true,
                slug: true,
              },
            },
          },
        },
      },
    });
  }

  private logAuthFailure(
    stage: string,
    error: unknown,
  ): void {
    const errorName =
      error instanceof Error ? error.name : 'UnknownError';

    const errorMessage =
      error instanceof Error ? error.message : String(error);

    const errorCode =
      typeof error === 'object' &&
      error !== null &&
      'code' in error
        ? String((error as { code?: unknown }).code ?? 'N/A')
        : 'N/A';

    const sanitizedMessage = errorMessage
      .replace(
        /\b(postgres(?:ql)?|mysql|mongodb(?:\+srv)?):\/\/[^\s"'`]+/gi,
        '[REDACTED_CONNECTION_STRING]',
      )
      .replace(
        /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi,
        '[REDACTED_EMAIL]',
      )
      .replace(
        /\b(password|passwd|secret|token|authorization)\b(\s*[:=]\s*)[^\s,;]+/gi,
        '$1$2[REDACTED]',
      );

    this.logger.error(
      `${stage} | name=${errorName} | code=${errorCode} | message=${sanitizedMessage}`,
    );
  }

  private getTransporter(): nodemailer.Transporter | null {
    if (this.transporter) {
      return this.transporter;
    }

    const host = this.config.get<string>('SMTP_HOST')?.trim();

    if (!host) {
      return null;
    }

    const port = Number(
      this.config.get<string>('SMTP_PORT') ?? 587,
    );

    const secureEnv = this.config.get<string>('SMTP_SECURE');

    const secure =
      secureEnv !== undefined
        ? secureEnv === 'true'
        : port === 465;

    const user = this.config.get<string>('SMTP_USER')?.trim();
    const pass = this.config.get<string>('SMTP_PASS');

    this.transporter = nodemailer.createTransport({
      host,
      port,
      secure,
      ...(user && pass
        ? {
            auth: {
              user,
              pass,
            },
          }
        : {}),
    });

    return this.transporter;
  }

  private async sendPasswordResetEmail(
    email: string,
    resetUrl: string,
  ): Promise<void> {
    if (this.config.get<string>('NODE_ENV') !== 'production') {
      this.logger.log(
        'Password reset email requested outside production.',
      );
    }

    const transporter = this.getTransporter();

    if (!transporter) {
      if (this.config.get<string>('NODE_ENV') === 'production') {
        this.logger.warn(
          'SMTP_HOST is not configured; password reset email was not sent.',
        );
      }

      return;
    }

    const from =
      this.config.get<string>('MAIL_FROM')?.trim() ??
      this.config.get<string>('SMTP_USER')?.trim() ??
      'no-reply@localhost';

    const safeUrl = escapeHtml(resetUrl);

    await transporter.sendMail({
      from,
      to: email,
      subject: 'Reset your password',
      text: [
        'We received a request to reset your password.',
        '',
        'Open this link to choose a new password (valid for 30 minutes):',
        resetUrl,
        '',
        'If you did not request this, you can safely ignore this email.',
      ].join('\n'),
      html: [
        '<p>We received a request to reset your password.</p>',
        `<p><a href="${safeUrl}">Reset your password</a> (valid for 30 minutes).</p>`,
        '<p>If you did not request this, you can safely ignore this email.</p>',
      ].join(''),
    });
  }

  private token(sub: string, email: string) {
    return {
      accessToken: this.jwt.sign({
        sub,
        email,
      }),
    };
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
