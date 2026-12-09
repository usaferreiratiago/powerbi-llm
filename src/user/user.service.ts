import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common'
import * as crypto from 'node:crypto'
import { AuditService } from '../audit/audit.service'
import { Prisma, Role } from '../generated/prisma/client'
import { PrismaService } from '../prisma/prisma.service'
import {
  AVATAR_URL_REGEX,
  AssignOrganizationRoleDto,
  ChangeUserPasswordDto,
  CreateUserDto,
  MAX_AVATAR_URL_LENGTH,
  UpdateUserAvatarDto,
  UpdateUserDto,
  UserQueryDto,
} from './dto/user.dto'

const ALLOWED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
  'image/gif',
  'image/svg+xml',
])

const MAX_AVATAR_FILE_BYTES = 2 * 1024 * 1024 // 2 MB

export type UploadedAvatarFile = {
  originalname?: string
  mimetype: string
  size: number
  buffer: Buffer
}

export type SafeUserMembership = {
  id: string
  organizationId: string
  organizationName: string
  organizationSlug: string
  role: Role
  createdAt: Date
}

export type SafeUserResponse = {
  id: string
  email: string
  name: string
  avatarUrl: string | null
  jobTitle: string | null
  phone: string | null
  isActive: boolean
  hasPassword: boolean
  createdAt: Date
  updatedAt: Date
  memberships: SafeUserMembership[]
}

export type PaginatedUsersResponse = {
  items: SafeUserResponse[]
  total: number
  page: number
  limit: number
  totalPages: number
}

const userWithMembershipsInclude = {
  memberships: {
    include: {
      organization: {
        select: {
          id: true,
          name: true,
          slug: true,
        },
      },
    },
    orderBy: {
      createdAt: 'asc' as const,
    },
  },
} satisfies Prisma.UserInclude

type UserWithMemberships = Prisma.UserGetPayload<{
  include: typeof userWithMembershipsInclude
}>

@Injectable()
export class UserService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  private hashPassword(plainPassword: string): string {
    const salt = crypto.randomBytes(16).toString('hex')
    const derivedKey = crypto.scryptSync(plainPassword, salt, 64).toString('hex')
    return `scrypt:${salt}:${derivedKey}`
  }

  private verifyPassword(plainPassword: string, storedHash: string): boolean {
    if (!storedHash.startsWith('scrypt:')) {
      return false
    }
    const parts = storedHash.split(':')
    if (parts.length !== 3) {
      return false
    }
    const [, salt, originalKeyHex] = parts
    const derivedKey = crypto.scryptSync(plainPassword, salt, 64)
    const originalKey = Buffer.from(originalKeyHex, 'hex')
    if (derivedKey.length !== originalKey.length) {
      return false
    }
    return crypto.timingSafeEqual(derivedKey, originalKey)
  }

  private normalizeAvatarUrl(
    avatarUrl?: string | null,
  ): string | null | undefined {
    if (avatarUrl === undefined) return undefined
    if (avatarUrl === null) return null
    const trimmed = avatarUrl.trim()
    if (!trimmed) return null

    if (trimmed.length > MAX_AVATAR_URL_LENGTH) {
      throw new BadRequestException(
        'Profile photo exceeds the maximum allowed payload size (2 MB).',
      )
    }

    if (!AVATAR_URL_REGEX.test(trimmed)) {
      throw new BadRequestException(
        'Invalid profile photo format. Provide a valid HTTP/HTTPS URL or a base64 image data URI.',
      )
    }

    return trimmed
  }

  private toSafeUser(user: UserWithMemberships): SafeUserResponse {
    return {
      id: user.id,
      email: user.email,
      name: user.name,
      avatarUrl: user.avatarUrl ?? null,
      jobTitle: user.jobTitle ?? null,
      phone: user.phone ?? null,
      isActive: user.isActive,
      hasPassword: Boolean(user.passwordHash),
      createdAt: user.createdAt,
      updatedAt: user.updatedAt,
      memberships: user.memberships.map(
        (m: UserWithMemberships['memberships'][number]): SafeUserMembership => ({
          id: m.id,
          organizationId: m.organizationId,
          organizationName: m.organization.name,
          organizationSlug: m.organization.slug,
          role: m.role,
          createdAt: m.createdAt,
        }),
      ),
    }
  }

  private async logUserAudit(
    user: UserWithMemberships,
    actorId: string,
    action: string,
    metadata?: Record<string, unknown>,
  ): Promise<void> {
    const primaryOrgId = user.memberships[0]?.organizationId
    if (!primaryOrgId) return

    await this.audit.record({
      organizationId: primaryOrgId,
      actorId,
      action,
      entity: 'user',
      entityId: user.id,
      metadata,
    })
  }

  async listUsers(query: UserQueryDto = {}): Promise<PaginatedUsersResponse> {
    const page = Math.max(1, query.page ?? 1)
    const limit = Math.min(100, Math.max(1, query.limit ?? 20))
    const skip = (page - 1) * limit

    const where: Prisma.UserWhereInput = {}

    if (typeof query.isActive === 'boolean') {
      where.isActive = query.isActive
    }

    if (query.search?.trim()) {
      const term = query.search.trim()
      where.OR = [
        { name: { contains: term } },
        { email: { contains: term } },
        { jobTitle: { contains: term } },
      ]
    }

    if (query.organizationId || query.role) {
      where.memberships = {
        some: {
          ...(query.organizationId
            ? { organizationId: query.organizationId }
            : {}),
          ...(query.role ? { role: query.role } : {}),
        },
      }
    }

    const [total, users]: [number, UserWithMemberships[]] = await Promise.all([
      this.prisma.user.count({ where }),
      this.prisma.user.findMany({
        where,
        include: userWithMembershipsInclude,
        orderBy: [{ createdAt: 'desc' }],
        skip,
        take: limit,
      }),
    ])

    return {
      items: users.map((u: UserWithMemberships) => this.toSafeUser(u)),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    }
  }

  async getUserById(userId: string): Promise<SafeUserResponse> {
    const user: UserWithMemberships | null = await this.prisma.user.findUnique({
      where: { id: userId },
      include: userWithMembershipsInclude,
    })

    if (!user) {
      throw new NotFoundException('User not found.')
    }

    return this.toSafeUser(user)
  }

  async getUserByEmail(email: string): Promise<SafeUserResponse> {
    const normalizedEmail = email.trim().toLowerCase()
    const user: UserWithMemberships | null = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
      include: userWithMembershipsInclude,
    })

    if (!user) {
      throw new NotFoundException('User not found.')
    }

    return this.toSafeUser(user)
  }

  async createUser(
    dto: CreateUserDto,
    actorId = 'system',
  ): Promise<SafeUserResponse> {
    const normalizedEmail = dto.email.trim().toLowerCase()

    const existing = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
      select: { id: true },
    })

    if (existing) {
      throw new ConflictException('A user with this email already exists.')
    }

    if (dto.organizationId) {
      const org = await this.prisma.organization.findUnique({
        where: { id: dto.organizationId },
        select: { id: true },
      })
      if (!org) {
        throw new NotFoundException('Organization not found.')
      }
    }

    const avatarUrl = this.normalizeAvatarUrl(dto.avatarUrl) ?? null
    const passwordHash = dto.password ? this.hashPassword(dto.password) : null

    const created: UserWithMemberships = await this.prisma.user.create({
      data: {
        email: normalizedEmail,
        name: dto.name.trim(),
        avatarUrl,
        jobTitle: dto.jobTitle?.trim() || null,
        phone: dto.phone?.trim() || null,
        passwordHash,
        isActive: dto.isActive ?? true,
        ...(dto.organizationId
          ? {
              memberships: {
                create: {
                  organizationId: dto.organizationId,
                  role: dto.role ?? Role.VIEWER,
                },
              },
            }
          : {}),
      },
      include: userWithMembershipsInclude,
    })

    await this.logUserAudit(created, actorId, 'user.created', {
      email: created.email,
      hasAvatar: Boolean(created.avatarUrl),
      organizationId: dto.organizationId ?? null,
      role: dto.role ?? null,
    })

    return this.toSafeUser(created)
  }

  async updateUser(
    userId: string,
    dto: UpdateUserDto,
    actorId = 'system',
  ): Promise<SafeUserResponse> {
    const existing: UserWithMemberships | null =
      await this.prisma.user.findUnique({
        where: { id: userId },
        include: userWithMembershipsInclude,
      })

    if (!existing) {
      throw new NotFoundException('User not found.')
    }

    let normalizedEmail: string | undefined
    if (dto.email !== undefined) {
      normalizedEmail = dto.email.trim().toLowerCase()
      if (normalizedEmail !== existing.email) {
        const duplicate = await this.prisma.user.findUnique({
          where: { email: normalizedEmail },
          select: { id: true },
        })
        if (duplicate) {
          throw new ConflictException('Another user already uses this email.')
        }
      }
    }

    const avatarUrl = this.normalizeAvatarUrl(dto.avatarUrl)

    const updated: UserWithMemberships = await this.prisma.user.update({
      where: { id: userId },
      data: {
        ...(normalizedEmail !== undefined ? { email: normalizedEmail } : {}),
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(avatarUrl !== undefined ? { avatarUrl } : {}),
        ...(dto.jobTitle !== undefined
          ? { jobTitle: dto.jobTitle?.trim() || null }
          : {}),
        ...(dto.phone !== undefined
          ? { phone: dto.phone?.trim() || null }
          : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      },
      include: userWithMembershipsInclude,
    })

    await this.logUserAudit(updated, actorId, 'user.updated', {
      updatedFields: Object.keys(dto),
    })

    return this.toSafeUser(updated)
  }

  async updateAvatarByUrl(
    userId: string,
    dto: UpdateUserAvatarDto,
    actorId = 'system',
  ): Promise<SafeUserResponse> {
    const existing = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    })

    if (!existing) {
      throw new NotFoundException('User not found.')
    }

    const normalizedAvatar =
      this.normalizeAvatarUrl(dto.avatarUrl ?? null) ?? null

    const updated: UserWithMemberships = await this.prisma.user.update({
      where: { id: userId },
      data: { avatarUrl: normalizedAvatar },
      include: userWithMembershipsInclude,
    })

    await this.logUserAudit(updated, actorId, 'user.avatar_updated', {
      hasAvatar: Boolean(normalizedAvatar),
      source: normalizedAvatar?.startsWith('data:image/') ? 'data_uri' : 'url',
    })

    return this.toSafeUser(updated)
  }

  async uploadAvatarFile(
    userId: string,
    file: UploadedAvatarFile,
    actorId = 'system',
  ): Promise<SafeUserResponse> {
    if (!file || !file.buffer || file.buffer.length === 0) {
      throw new BadRequestException('No image file was uploaded.')
    }

    const mimeType = file.mimetype?.toLowerCase().trim()
    if (!mimeType || !ALLOWED_IMAGE_MIME_TYPES.has(mimeType)) {
      throw new BadRequestException(
        'Unsupported image type. Allowed formats: PNG, JPEG, WEBP, GIF, and SVG.',
      )
    }

    if (
      file.size > MAX_AVATAR_FILE_BYTES ||
      file.buffer.length > MAX_AVATAR_FILE_BYTES
    ) {
      throw new BadRequestException(
        'Uploaded photo exceeds the 2 MB maximum file size.',
      )
    }

    const existing = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    })

    if (!existing) {
      throw new NotFoundException('User not found.')
    }

    const base64Data = file.buffer.toString('base64')
    const dataUri = `data:${mimeType};base64,${base64Data}`

    const updated: UserWithMemberships = await this.prisma.user.update({
      where: { id: userId },
      data: { avatarUrl: dataUri },
      include: userWithMembershipsInclude,
    })

    await this.logUserAudit(updated, actorId, 'user.avatar_uploaded', {
      mimeType,
      sizeBytes: file.buffer.length,
      originalName: file.originalname ?? null,
    })

    return this.toSafeUser(updated)
  }

  async removeAvatar(
    userId: string,
    actorId = 'system',
  ): Promise<SafeUserResponse> {
    const existing = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true },
    })

    if (!existing) {
      throw new NotFoundException('User not found.')
    }

    const updated: UserWithMemberships = await this.prisma.user.update({
      where: { id: userId },
      data: { avatarUrl: null },
      include: userWithMembershipsInclude,
    })

    await this.logUserAudit(updated, actorId, 'user.avatar_removed')

    return this.toSafeUser(updated)
  }

  async changePassword(
    userId: string,
    dto: ChangeUserPasswordDto,
    actorId = 'system',
  ): Promise<{ success: true }> {
    const user: UserWithMemberships | null = await this.prisma.user.findUnique({
      where: { id: userId },
      include: userWithMembershipsInclude,
    })

    if (!user) {
      throw new NotFoundException('User not found.')
    }

    if (user.passwordHash && dto.currentPassword) {
      const valid = this.verifyPassword(dto.currentPassword, user.passwordHash)
      if (!valid) {
        throw new UnauthorizedException('Current password is incorrect.')
      }
    }

    const nextHash = this.hashPassword(dto.newPassword)

    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash: nextHash },
    })

    await this.logUserAudit(user, actorId, 'user.password_changed')

    return { success: true }
  }

  async assignOrganizationRole(
    userId: string,
    dto: AssignOrganizationRoleDto,
    actorId = 'system',
  ): Promise<SafeUserResponse> {
    const [user, organization] = await Promise.all([
      this.prisma.user.findUnique({
        where: { id: userId },
        select: { id: true },
      }),
      this.prisma.organization.findUnique({
        where: { id: dto.organizationId },
        select: { id: true },
      }),
    ])

    if (!user) {
      throw new NotFoundException('User not found.')
    }
    if (!organization) {
      throw new NotFoundException('Organization not found.')
    }

    await this.prisma.membership.upsert({
      where: {
        userId_organizationId: {
          userId,
          organizationId: dto.organizationId,
        },
      },
      update: {
        role: dto.role,
      },
      create: {
        userId,
        organizationId: dto.organizationId,
        role: dto.role,
      },
    })

    const updated: UserWithMemberships =
      await this.prisma.user.findUniqueOrThrow({
        where: { id: userId },
        include: userWithMembershipsInclude,
      })

    await this.audit.record({
      organizationId: dto.organizationId,
      actorId,
      action: 'user.membership_updated',
      entity: 'user',
      entityId: userId,
      metadata: {
        role: dto.role,
      },
    })

    return this.toSafeUser(updated)
  }

  async removeOrganizationMembership(
    userId: string,
    organizationId: string,
    actorId = 'system',
  ): Promise<SafeUserResponse> {
    const membership = await this.prisma.membership.findUnique({
      where: {
        userId_organizationId: {
          userId,
          organizationId,
        },
      },
    })

    if (!membership) {
      throw new NotFoundException('Organization membership not found.')
    }

    await this.prisma.membership.delete({
      where: {
        userId_organizationId: {
          userId,
          organizationId,
        },
      },
    })

    await this.audit.record({
      organizationId,
      actorId,
      action: 'user.membership_removed',
      entity: 'user',
      entityId: userId,
    })

    return this.getUserById(userId)
  }

  async deleteUser(
    userId: string,
    actorId = 'system',
  ): Promise<{ deleted: true; id: string }> {
    const existing: UserWithMemberships | null =
      await this.prisma.user.findUnique({
        where: { id: userId },
        include: userWithMembershipsInclude,
      })

    if (!existing) {
      throw new NotFoundException('User not found.')
    }

    await this.logUserAudit(existing, actorId, 'user.deleted', {
      email: existing.email,
    })

    await this.prisma.user.delete({
      where: { id: userId },
    })

    return { deleted: true, id: userId }
  }
}
