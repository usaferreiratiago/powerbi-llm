import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  jest,
} from '@jest/globals'
import {
  ExecutionContext,
  INestApplication,
  ValidationPipe,
  VersioningType,
} from '@nestjs/common'
import { ConfigModule } from '@nestjs/config'
import { Test } from '@nestjs/testing'
import request from 'supertest'
import { AuditService } from '../src/audit/audit.service'
import { OrgAccessGuard } from '../src/common/guards/org-access.guard'
import { Role } from '../src/generated/prisma/enums'
import { MembersModule } from '../src/members/members.module'
import { PrismaService } from '../src/prisma/prisma.service'

type PrismaWriteArgs<TData = Record<string, unknown>> = {
  data: TData
}

describe('Organization members endpoints (e2e)', () => {
  let app: INestApplication

  const orgId = '01a22c59-0b0a-7139-9a14-3603e1deac61'
  const actorId = '01a22c59-1111-7139-9a14-3603e1deac61'
  const membershipId = '01a22c59-2222-7139-9a14-3603e1deac61'
  const targetUserId = '01a22c59-3333-7139-9a14-3603e1deac61'

  let auditRecordMock: jest.Mock
  let membershipFindManyMock: jest.Mock
  let membershipFindFirstMock: jest.Mock
  let membershipFindUniqueMock: jest.Mock
  let membershipCountMock: jest.Mock
  let membershipCreateMock: jest.Mock
  let membershipUpdateMock: jest.Mock
  let membershipDeleteMock: jest.Mock
  let userFindUniqueMock: jest.Mock
  let userCreateMock: jest.Mock

  beforeEach(async () => {
    jest.clearAllMocks()

    auditRecordMock = jest.fn(async () => undefined)
    membershipFindManyMock = jest.fn(async () => [])
    membershipFindFirstMock = jest.fn(async () => null)
    membershipFindUniqueMock = jest.fn(async () => null)
    membershipCountMock = jest.fn(async () => 2)
    membershipCreateMock = jest.fn()
    membershipUpdateMock = jest.fn()
    membershipDeleteMock = jest.fn(async () => undefined)
    userFindUniqueMock = jest.fn(async () => null)
    userCreateMock = jest.fn()

    const moduleRef = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          ignoreEnvFile: true,
        }),
        MembersModule,
      ],
    })
      .overrideProvider(PrismaService)
      .useValue({
        membership: {
          findMany: membershipFindManyMock,
          findFirst: membershipFindFirstMock,
          findUnique: membershipFindUniqueMock,
          count: membershipCountMock,
          create: membershipCreateMock,
          update: membershipUpdateMock,
          delete: membershipDeleteMock,
        },
        user: {
          findUnique: userFindUniqueMock,
          create: userCreateMock,
        },
      })
      .overrideProvider(AuditService)
      .useValue({
        record: auditRecordMock,
      })
      .overrideGuard(OrgAccessGuard)
      .useValue({
        canActivate: (context: ExecutionContext) => {
          const req = context.switchToHttp().getRequest()
          req.user = { sub: actorId, email: 'owner@example.com' }
          return true
        },
      })
      .compile()

    app = moduleRef.createNestApplication()
    app.setGlobalPrefix('api')
    app.enableVersioning({
      type: VersioningType.URI,
      defaultVersion: '1',
    })
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        transform: true,
        forbidNonWhitelisted: true,
      }),
    )

    await app.init()
  })

  afterEach(async () => {
    await app.close()
  })

  describe('GET /api/v1/organizations/:orgId/members', () => {
    it('lists members in the organization', async () => {
      const sampleMembers = [
        {
          id: membershipId,
          userId: targetUserId,
          organizationId: orgId,
          role: Role.EDITOR,
          createdAt: '2026-11-30T12:00:00.000Z',
          user: {
            id: targetUserId,
            email: 'analyst@example.com',
            name: 'Data Analyst',
            createdAt: '2026-11-30T12:00:00.000Z',
          },
        },
      ]
      membershipFindManyMock.mockImplementation(async () => sampleMembers)

      const res = await request(app.getHttpServer())
        .get(`/api/v1/organizations/${orgId}/members`)
        .expect(200)

      expect(res.body).toEqual(sampleMembers)
      expect(membershipFindManyMock).toHaveBeenCalledWith(
        expect.objectContaining({
          where: { organizationId: orgId },
        }),
      )
    })

    it('rejects invalid organization UUID with 400', async () => {
      await request(app.getHttpServer())
        .get('/api/v1/organizations/invalid-org-id/members')
        .expect(400)
    })
  })

  describe('POST /api/v1/organizations/:orgId/members', () => {
    it('provisions a new user when not found and adds organization membership with audit log', async () => {
      userFindUniqueMock.mockImplementation(async () => null)
      userCreateMock.mockImplementation(async (args: unknown) => {
        const { data } = args as PrismaWriteArgs<{
          email: string
          name: string
        }>
        return {
          id: targetUserId,
          email: data.email,
          name: data.name,
        }
      })
      membershipFindUniqueMock.mockImplementation(async () => null)
      membershipCreateMock.mockImplementation(async (args: unknown) => {
        const { data } = args as PrismaWriteArgs<{
          userId: string
          organizationId: string
          role: Role
        }>
        return {
          id: membershipId,
          userId: data.userId,
          organizationId: data.organizationId,
          role: data.role,
          user: {
            id: targetUserId,
            email: 'new.analyst@example.com',
            name: 'New Analyst',
          },
        }
      })

      const res = await request(app.getHttpServer())
        .post(`/api/v1/organizations/${orgId}/members`)
        .send({
          email: 'New.Analyst@Example.com',
          name: 'New Analyst',
          role: Role.EDITOR,
        })
        .expect(201)

      expect(userCreateMock).toHaveBeenCalledTimes(1)
      expect(membershipCreateMock).toHaveBeenCalledWith(
        expect.objectContaining({
          data: {
            userId: targetUserId,
            organizationId: orgId,
            role: Role.EDITOR,
          },
        }),
      )
      expect(res.body.role).toBe(Role.EDITOR)
      expect(auditRecordMock).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: orgId,
          actorId,
          action: 'member.add',
          entity: 'membership',
          entityId: membershipId,
        }),
      )
    })

    it('returns 409 when user is already a member of the organization', async () => {
      userFindUniqueMock.mockImplementation(async () => ({
        id: targetUserId,
        email: 'analyst@example.com',
        name: 'Data Analyst',
      }))
      membershipFindUniqueMock.mockImplementation(async () => ({
        id: membershipId,
        userId: targetUserId,
        organizationId: orgId,
        role: Role.VIEWER,
      }))

      await request(app.getHttpServer())
        .post(`/api/v1/organizations/${orgId}/members`)
        .send({
          email: 'analyst@example.com',
          role: Role.VIEWER,
        })
        .expect(409)

      expect(membershipCreateMock).not.toHaveBeenCalled()
    })

    it('returns 400 for invalid email or unknown role', async () => {
      await request(app.getHttpServer())
        .post(`/api/v1/organizations/${orgId}/members`)
        .send({
          email: 'not-an-email',
          role: 'SUPERUSER',
        })
        .expect(400)
    })
  })

  describe('PATCH /api/v1/organizations/:orgId/members/:id/role', () => {
    it('updates member role and records audit log', async () => {
      membershipFindFirstMock.mockImplementation(async () => ({
        id: membershipId,
        userId: targetUserId,
        organizationId: orgId,
        role: Role.VIEWER,
        user: {
          id: targetUserId,
          email: 'analyst@example.com',
          name: 'Data Analyst',
        },
      }))
      membershipUpdateMock.mockImplementation(async (args: unknown) => {
        const { data } = args as PrismaWriteArgs<{ role: Role }>
        return {
          id: membershipId,
          userId: targetUserId,
          organizationId: orgId,
          role: data.role,
          user: {
            id: targetUserId,
            email: 'analyst@example.com',
            name: 'Data Analyst',
          },
        }
      })

      const res = await request(app.getHttpServer())
        .patch(`/api/v1/organizations/${orgId}/members/${membershipId}/role`)
        .send({ role: Role.ADMIN })
        .expect(200)

      expect(res.body.role).toBe(Role.ADMIN)
      expect(auditRecordMock).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: orgId,
          actorId,
          action: 'member.role.update',
          entity: 'membership',
          entityId: membershipId,
        }),
      )
    })

    it('returns 400 when attempting to demote the last OWNER', async () => {
      membershipFindFirstMock.mockImplementation(async () => ({
        id: membershipId,
        userId: targetUserId,
        organizationId: orgId,
        role: Role.OWNER,
        user: {
          id: targetUserId,
          email: 'owner@example.com',
          name: 'Sole Owner',
        },
      }))
      membershipCountMock.mockImplementation(async () => 1)

      await request(app.getHttpServer())
        .patch(`/api/v1/organizations/${orgId}/members/${membershipId}/role`)
        .send({ role: Role.EDITOR })
        .expect(400)

      expect(membershipUpdateMock).not.toHaveBeenCalled()
    })

    it('returns 404 when membership does not exist in organization', async () => {
      membershipFindFirstMock.mockImplementation(async () => null)

      await request(app.getHttpServer())
        .patch(`/api/v1/organizations/${orgId}/members/${membershipId}/role`)
        .send({ role: Role.EDITOR })
        .expect(404)
    })
  })

  describe('DELETE /api/v1/organizations/:orgId/members/:id', () => {
    it('removes a member and returns 204 with audit log', async () => {
      membershipFindFirstMock.mockImplementation(async () => ({
        id: membershipId,
        userId: targetUserId,
        organizationId: orgId,
        role: Role.EDITOR,
        user: {
          id: targetUserId,
          email: 'analyst@example.com',
          name: 'Data Analyst',
        },
      }))

      await request(app.getHttpServer())
        .delete(`/api/v1/organizations/${orgId}/members/${membershipId}`)
        .expect(204)

      expect(membershipDeleteMock).toHaveBeenCalledWith({
        where: { id: membershipId },
      })
      expect(auditRecordMock).toHaveBeenCalledWith(
        expect.objectContaining({
          organizationId: orgId,
          actorId,
          action: 'member.remove',
          entity: 'membership',
          entityId: membershipId,
        }),
      )
    })

    it('returns 403 when an OWNER tries to remove themselves', async () => {
      membershipFindFirstMock.mockImplementation(async () => ({
        id: membershipId,
        userId: actorId,
        organizationId: orgId,
        role: Role.OWNER,
        user: {
          id: actorId,
          email: 'owner@example.com',
          name: 'Current Actor',
        },
      }))

      await request(app.getHttpServer())
        .delete(`/api/v1/organizations/${orgId}/members/${membershipId}`)
        .expect(403)

      expect(membershipDeleteMock).not.toHaveBeenCalled()
    })
  })
})
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */