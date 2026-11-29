import { ConflictException, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as argon2 from 'argon2';
import { randomBytes } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { LoginDto, RegisterDto } from './dto/auth.dto';

const slugify = (s: string) =>
  s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
  ) {}

  async register(dto: RegisterDto) {
    const email = dto.email.toLowerCase();
    if (await this.prisma.user.findUnique({ where: { email } })) {
      throw new ConflictException('Email already registered');
    }
    const user = await this.prisma.user.create({
      data: {
        email,
        name: dto.name,
        passwordHash: await argon2.hash(dto.password),
        memberships: {
          create: {
            role: 'OWNER',
            organization: {
              create: {
                name: dto.organizationName,
                slug: `${slugify(dto.organizationName) || 'org'}-${randomBytes(3).toString('hex')}`,
              },
            },
          },
        },
      },
      include: { memberships: true },
    });
    return {
      ...this.token(user.id, user.email),
      organizationId: user.memberships[0].organizationId,
    };
  }

  async login(dto: LoginDto) {
    const user = await this.prisma.user.findUnique({ where: { email: dto.email.toLowerCase() } });
    const ok = user && (await argon2.verify(user.passwordHash, dto.password));
    if (!user || !ok) throw new UnauthorizedException('Invalid credentials');
    return this.token(user.id, user.email);
  }

  async me(userId: string) {
    return this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: {
        id: true, email: true, name: true,
        memberships: { select: { role: true, organization: { select: { id: true, name: true, slug: true } } } },
      },
    });
  }

  private token(sub: string, email: string) {
    return { accessToken: this.jwt.sign({ sub, email }) };
  }
}
