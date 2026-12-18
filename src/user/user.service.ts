import { CACHE_MANAGER } from '@nestjs/cache-manager'
import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common'
import * as argon2 from 'argon2'
import type { Cache } from 'cache-manager'
import { createHash } from 'crypto'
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

const CACHE_TTL_MS = {
  userById: 60_000,
  userByEmail: 60_000,
  listUsers: 30_000,
  listVersion: 86_400_000,
} as const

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
  private readonly logger = new Logger(UserService.name)

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
  ) {}

  private userIdCacheKey(userId: string): string {
    return `users:id:${userId}`
  }

  private userEmailCacheKey(email: string): string {
    return `users:email:${email.trim().toLowerCase()}`
  }

  private listVersionKey(): string {
    return 'users:list:version'
  }

  private listCacheKey(version: number, query: UserQueryDto): string {
    const normalized = JSON.stringify({
      v: version,
      search: query.search?.trim().toLowerCase() ?? null,
      organizationId: query.organizationId ?? null,
      role: query.role ?? null,
      isActive:
        typeof query.isActive === 'boolean' ? query.isActive : null,
      page: Math.max(1, query.page ?? 1),
      limit: Math.min(100, Math.max(1, query.limit ?? 20)),
    })
    const digest = createHash('sha256').update(normalized).digest('hex')
    return `users:list:v${version}:${digest}`
  }

  private async cacheGet<T>(key: string): Promise<T | undefined> {
    try {
      const value = await this.cacheManager.get<T>(key)
      return value === null ? undefined : value
    } catch (error) {
      this.logger.warn(`Cache read failed for key "${key}": ${String(error)}`)
      return undefined
    }
  }

  private async cacheSet<T>(
    key: string,
    value: T,
    ttlMs: number,
  ): Promise<void> {
    try {
      await this.cacheManager.set(key, value, ttlMs)
    } catch (error) {
      this.logger.warn(`Cache write failed for key "${key}": ${String(error)}`)
    }
  }

  private async cacheDel(key: string): Promise<void> {
    try {
      await this.cacheManager.del(key)
    } catch (error) {
      this.logger.warn(`Cache delete failed for key "${key}": ${String(error)}`)
    }
  }

  private async getListVersion(): Promise<number> {
    const current = await this.cacheGet<number>(this.listVersionKey())
    if (typeof current === 'number' && Number.isFinite(current)) {
      return current
    }
    await this.cacheSet(this.listVersionKey(), 1, CACHE_TTL_MS.listVersion)
    return 1
  }

  private async invalidateUserCaches(
    userId: string,
    emails: Array<string | null | undefined> = [],
  ): Promise<void> {
    const keysToDelete = [
      this.userIdCacheKey(userId),
      ...emails
        .filter((e): e is string => Boolean(e && e.trim()))
        .map((e) => this.userEmailCacheKey(e)),
    ]

    await Promise.all(keysToDelete.map((key) => this.cacheDel(key)))

    const nextVersion = (await this.getListVersion()) + 1
    await this.cacheSet(
      this.listVersionKey(),
      nextVersion,
      CACHE_TTL_MS.listVersion,
    )
  }

  private async hashPassword(plainPassword: string): Promise<string> {
    return argon2.hash(plainPassword)
  }

  private async verifyPassword(
    plainPassword: string,
    storedHash: string,
  ): Promise<boolean> {
    if (!storedHash.startsWith('$argon2')) {
      return false
    }
    return argon2.verify(storedHash, plainPassword)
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
    metadata?: Prisma.InputJsonValue | null,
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

    const version = await this.getListVersion()
    const cacheKey = this.listCacheKey(version, query)
    const cached = await this.cacheGet<PaginatedUsersResponse>(cacheKey)
    if (cached) {
      return cached
    }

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

    const response: PaginatedUsersResponse = {
      items: users.map((u: UserWithMemberships) => this.toSafeUser(u)),
      total,
      page,
      limit,
      totalPages: Math.max(1, Math.ceil(total / limit)),
    }

    await this.cacheSet(cacheKey, response, CACHE_TTL_MS.listUsers)
    return response
  }

  async getUserById(userId: string): Promise<SafeUserResponse> {
    const cacheKey = this.userIdCacheKey(userId)
    const cached = await this.cacheGet<SafeUserResponse>(cacheKey)
    if (cached) {
      return cached
    }

    const user: UserWithMemberships | null = await this.prisma.user.findUnique({
      where: { id: userId },
      include: userWithMembershipsInclude,
    })

    if (!user) {
      throw new NotFoundException('User not found.')
    }

    const safeUser = this.toSafeUser(user)
    await this.cacheSet(cacheKey, safeUser, CACHE_TTL_MS.userById)
    await this.cacheSet(
      this.userEmailCacheKey(safeUser.email),
      safeUser,
      CACHE_TTL_MS.userByEmail,
    )
    return safeUser
  }

  async getUserByEmail(email: string): Promise<SafeUserResponse> {
    const normalizedEmail = email.trim().toLowerCase()
    const cacheKey = this.userEmailCacheKey(normalizedEmail)
    const cached = await this.cacheGet<SafeUserResponse>(cacheKey)
    if (cached) {
      return cached
    }

    const user: UserWithMemberships | null = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
      include: userWithMembershipsInclude,
    })

    if (!user) {
      throw new NotFoundException('User not found.')
    }

    const safeUser = this.toSafeUser(user)
    await this.cacheSet(cacheKey, safeUser, CACHE_TTL_MS.userByEmail)
    await this.cacheSet(
      this.userIdCacheKey(safeUser.id),
      safeUser,
      CACHE_TTL_MS.userById,
    )
    return safeUser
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
    const passwordHash = dto.password
      ? await this.hashPassword(dto.password)
      : null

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

    await this.invalidateUserCaches(created.id, [created.email])

    const safeUser = this.toSafeUser(created)
    await this.cacheSet(
      this.userIdCacheKey(safeUser.id),
      safeUser,
      CACHE_TTL_MS.userById,
    )
    await this.cacheSet(
      this.userEmailCacheKey(safeUser.email),
      safeUser,
      CACHE_TTL_MS.userByEmail,
    )
    return safeUser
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

    await this.invalidateUserCaches(userId, [existing.email, updated.email])

    const safeUser = this.toSafeUser(updated)
    await this.cacheSet(
      this.userIdCacheKey(safeUser.id),
      safeUser,
      CACHE_TTL_MS.userById,
    )
    await this.cacheSet(
      this.userEmailCacheKey(safeUser.email),
      safeUser,
      CACHE_TTL_MS.userByEmail,
    )
    return safeUser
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

    await this.invalidateUserCaches(userId, [updated.email])

    const safeUser = this.toSafeUser(updated)
    await this.cacheSet(
      this.userIdCacheKey(safeUser.id),
      safeUser,
      CACHE_TTL_MS.userById,
    )
    return safeUser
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

    await this.invalidateUserCaches(userId, [updated.email])

    const safeUser = this.toSafeUser(updated)
    await this.cacheSet(
      this.userIdCacheKey(safeUser.id),
      safeUser,
      CACHE_TTL_MS.userById,
    )
    return safeUser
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
    await this.invalidateUserCaches(userId, [updated.email])

    const safeUser = this.toSafeUser(updated)
    await this.cacheSet(
      this.userIdCacheKey(safeUser.id),
      safeUser,
      CACHE_TTL_MS.userById,
    )
    return safeUser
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
      const valid = await this.verifyPassword(
        dto.currentPassword,
        user.passwordHash,
      )
      if (!valid) {
        throw new UnauthorizedException('Current password is incorrect.')
      }
    }

    const nextHash = await this.hashPassword(dto.newPassword)

    await this.prisma.user.update({
      where: { id: userId },
      data: { passwordHash: nextHash },
    })

    await this.logUserAudit(user, actorId, 'user.password_changed')
    await this.invalidateUserCaches(userId, [user.email])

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

    await this.invalidateUserCaches(userId, [updated.email])

    const safeUser = this.toSafeUser(updated)
    await this.cacheSet(
      this.userIdCacheKey(safeUser.id),
      safeUser,
      CACHE_TTL_MS.userById,
    )
    return safeUser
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

    const user = await this.getUserById(userId)
    await this.invalidateUserCaches(userId, [user.email])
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

    await this.invalidateUserCaches(userId, [existing.email])

    return { deleted: true, id: userId }
  }
}
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
