import {
  BadRequestException,
  ConflictException,
  Injectable,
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

    let user: Awaited<ReturnType<typeof this.prisma.user.findUnique>>;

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
      isValidPassword = await argon2.verify(user.passwordHash, dto.password);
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

  async forgotPassword(dto: ForgotPasswordDto): Promise<{ message: string }> {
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

  async resetPassword(dto: ResetPasswordDto): Promise<{ message: string }> {
    const tokenHash = hashResetToken(dto.token.trim());
    const now = new Date();

    const record = await this.prisma.passwordResetToken.findUnique({
      where: { tokenHash },
      include: { user: true },
    });

    if (!record || record.usedAt || record.expiresAt <= now) {
      throw new BadRequestException('Invalid or expired password reset token');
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
      message: 'Password has been reset successfully. You can now sign in.',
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

  private logAuthFailure(stage: string, error: unknown): void {
    const errorName = error instanceof Error ? error.name : 'UnknownError';
    const errorMessage =
      error instanceof Error ? error.message : String(error);

    const errorCode =
      typeof error === 'object' && error !== null && 'code' in error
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

    const port = Number(this.config.get<string>('SMTP_PORT') ?? 587);
    const secureEnv = this.config.get<string>('SMTP_SECURE');
    const secure =
      secureEnv !== undefined ? secureEnv === 'true' : port === 465;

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

  private buildPasswordResetHtml(safeUrl: string): string {
    const currentYear = new Date().getFullYear();

    return `<!DOCTYPE html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="light" />
    <meta name="supported-color-schemes" content="light" />
    <title>Reset your password</title>
  </head>
  <body style="margin:0;padding:0;background-color:#f8fafc;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif;color:#1e293b;">
    <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f8fafc;padding:40px 16px;">
      <tr>
        <td align="center">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="max-width:560px;background-color:#ffffff;border:1px solid #eab308;border-radius:12px;overflow:hidden;box-shadow:0 1px 3px rgba(15,23,42,0.06);">
            <!-- Top Accent Bar -->
            <tr>
              <td style="background-color:#ca8a04;height:4px;font-size:0;line-height:0;">&nbsp;</td>
            </tr>

            <!-- Header -->
            <tr>
              <td style="padding:28px 32px 20px 32px;border-bottom:1px solid #e2e8f0;">
                <span style="display:inline-block;padding:4px 10px;border-radius:9999px;background-color:#fef9c3;border:1px solid #fde047;color:#854d0e;font-size:11px;font-weight:600;letter-spacing:0.04em;text-transform:uppercase;">
                  Security Notice
                </span>
                <h1 style="margin:14px 0 0 0;font-size:22px;line-height:1.3;font-weight:700;color:#0f172a;letter-spacing:-0.01em;">
                  Reset your password
                </h1>
                <p style="margin:6px 0 0 0;font-size:14px;line-height:1.5;color:#64748b;">
                  Ledger · Semantic Model &amp; AI Governance Workspace
                </p>
              </td>
            </tr>

            <!-- Body -->
            <tr>
              <td style="padding:28px 32px;">
                <p style="margin:0 0 16px 0;font-size:15px;line-height:1.6;color:#334155;">
                  We received a request to reset the password for your account. Click the button below to choose a new password.
                </p>

                <!-- CTA Button -->
                <table role="presentation" cellspacing="0" cellpadding="0" border="0" style="margin:24px 0;">
                  <tr>
                    <td align="center" style="border-radius:8px;background-color:#ca8a04;">
                      <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:12px 24px;font-size:14px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px;">
                        Reset your password
                      </a>
                    </td>
                  </tr>
                </table>

                <p style="margin:0 0 20px 0;font-size:13px;line-height:1.6;color:#64748b;">
                  For your security, this link is valid for <strong style="color:#0f172a;">30 minutes</strong> and can only be used once.
                </p>

                <!-- Fallback Link Box -->
                <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="background-color:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;">
                  <tr>
                    <td style="padding:14px 16px;">
                      <p style="margin:0 0 6px 0;font-size:12px;font-weight:600;color:#475569;">
                        If the button does not work, copy and paste this link into your browser:
                      </p>
                      <p style="margin:0;font-family:ui-monospace,SFMono-Regular,Menlo,Monaco,Consolas,'Liberation Mono','Courier New',monospace;font-size:12px;line-height:1.5;color:#ca8a04;word-break:break-all;">
                        <a href="${safeUrl}" target="_blank" rel="noopener noreferrer" style="color:#ca8a04;text-decoration:underline;">${safeUrl}</a>
                      </p>
                    </td>
                  </tr>
                </table>

                <p style="margin:22px 0 0 0;font-size:13px;line-height:1.6;color:#64748b;">
                  If you did not request a password reset, you can safely ignore this email. Your password will remain unchanged.
                </p>
              </td>
            </tr>

            <!-- Footer -->
            <tr>
              <td style="padding:18px 32px;background-color:#f8fafc;border-top:1px solid #e2e8f0;">
                <p style="margin:0;font-size:12px;line-height:1.5;color:#94a3b8;">
                  &copy; ${currentYear} Ledger. This is an automated message, please do not reply.
                </p>
              </td>
            </tr>
          </table>
        </td>
      </tr>
    </table>
  </body>
</html>`;
  }

  private async sendPasswordResetEmail(
    email: string,
    resetUrl: string,
  ): Promise<void> {
    if (this.config.get<string>('NODE_ENV') !== 'production') {
      this.logger.log('Password reset email requested outside production.');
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
      html: this.buildPasswordResetHtml(safeUrl),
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
