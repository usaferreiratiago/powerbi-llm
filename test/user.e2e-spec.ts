import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
} from '@jest/globals'
import request from 'supertest'
import { cleanDb } from './utils/db'
import { bearer, registerUser } from './utils/auth'
import { TestContext, closeTestApp, createTestApp } from './utils/app'

type UserMembership = {
  id: string
  organizationId: string
  organizationName: string
  organizationSlug: string
  role: 'OWNER' | 'ADMIN' | 'EDITOR' | 'VIEWER'
  createdAt: string
}

type SafeUserResponse = {
  id: string
  email: string
  name: string
  avatarUrl: string | null
  jobTitle: string | null
  phone: string | null
  isActive: boolean
  hasPassword: boolean
  createdAt: string
  updatedAt: string
  memberships: UserMembership[]
}

type PaginatedUsersResponse = {
  items: SafeUserResponse[]
  total: number
  page: number
  limit: number
  totalPages: number
}

const TINY_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

describe('Users & Profile (e2e)', () => {
  let ctx: TestContext

  beforeAll(async () => {
    ctx = await createTestApp()
  })

  beforeEach(async () => {
    await cleanDb(ctx.prisma)
  })

  afterAll(async () => {
    await closeTestApp(ctx)
  })

  it('GET /api/v1/users/me returns the authenticated user profile without exposing passwordHash', async () => {
    const user = await registerUser(ctx.app, {
      email: 'owner@test.com',
      name: 'Owner User',
    })

    const res = await request(ctx.app.getHttpServer())
      .get('/api/v1/users/me')
      .set(bearer(user.accessToken))
      .expect(200)

    const body = res.body as SafeUserResponse & { passwordHash?: string }
    expect(body.id).toBe(user.user.id)
    expect(body.email).toBe('owner@test.com')
    expect(body.name).toBe('Owner User')
    expect(body.isActive).toBe(true)
    expect(body.hasPassword).toBe(true)
    expect(body.passwordHash).toBeUndefined()
    expect(
      body.memberships.some((m) => m.organizationId === user.organizationId),
    ).toBe(true)
  })

  it('POST /api/v1/users creates a new user with organization membership and GET /api/v1/users lists it', async () => {
    const owner = await registerUser(ctx.app, { email: 'admin@test.com' })

    const createRes = await request(ctx.app.getHttpServer())
      .post('/api/v1/users')
      .set(bearer(owner.accessToken))
      .send({
        name: 'Analyst User',
        email: 'analyst@test.com',
        jobTitle: 'Senior Data Engineer',
        phone: '+48 500 100 200',
        password: 'StrongPassword123!',
        organizationId: owner.organizationId,
        role: 'EDITOR',
      })
      .expect(201)

    const created = createRes.body as SafeUserResponse & { passwordHash?: string }
    expect(created.id).toBeTruthy()
    expect(created.email).toBe('analyst@test.com')
    expect(created.name).toBe('Analyst User')
    expect(created.jobTitle).toBe('Senior Data Engineer')
    expect(created.phone).toBe('+48 500 100 200')
    expect(created.hasPassword).toBe(true)
    expect(created.passwordHash).toBeUndefined()
    expect(created.memberships).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          organizationId: owner.organizationId,
          role: 'EDITOR',
        }),
      ]),
    )

    // Duplicate email should return 409 Conflict
    await request(ctx.app.getHttpServer())
      .post('/api/v1/users')
      .set(bearer(owner.accessToken))
      .send({
        name: 'Duplicate Analyst',
        email: 'analyst@test.com',
        organizationId: owner.organizationId,
        role: 'VIEWER',
      })
      .expect(409)

    const listRes = await request(ctx.app.getHttpServer())
      .get('/api/v1/users')
      .query({
        organizationId: owner.organizationId,
        search: 'analyst',
        page: 1,
        limit: 20,
      })
      .set(bearer(owner.accessToken))
      .expect(200)

    const listBody = listRes.body as PaginatedUsersResponse
    expect(listBody.total).toBe(1)
    expect(listBody.items).toHaveLength(1)
    expect(listBody.items[0].id).toBe(created.id)
  })

  it('PATCH /api/v1/users/me updates profile fields and uploads/removes a profile photo', async () => {
    const user = await registerUser(ctx.app, {
      email: 'profile@test.com',
      name: 'Initial Name',
    })

    const patchRes = await request(ctx.app.getHttpServer())
      .patch('/api/v1/users/me')
      .set(bearer(user.accessToken))
      .send({
        name: 'Updated Name',
        jobTitle: 'Data Tech Lead',
        phone: '+48 600 700 800',
      })
      .expect(200)

    const patched = patchRes.body as SafeUserResponse
    expect(patched.name).toBe('Updated Name')
    expect(patched.jobTitle).toBe('Data Tech Lead')
    expect(patched.phone).toBe('+48 600 700 800')

    const pngBuffer = Buffer.from(TINY_PNG_BASE64, 'base64')
    const uploadRes = await request(ctx.app.getHttpServer())
      .post('/api/v1/users/me/avatar/upload')
      .set(bearer(user.accessToken))
      .attach('file', pngBuffer, {
        filename: 'avatar.png',
        contentType: 'image/png',
      })
      .expect(201)

    const uploaded = uploadRes.body as SafeUserResponse
    expect(uploaded.avatarUrl).toMatch(/^data:image\/png;base64,/)

    const deleteRes = await request(ctx.app.getHttpServer())
      .delete('/api/v1/users/me/avatar')
      .set(bearer(user.accessToken))
      .expect(200)

    const afterDelete = deleteRes.body as SafeUserResponse
    expect(afterDelete.avatarUrl).toBeNull()
  })

  it('PATCH /api/v1/users/:userId/password updates password and allows login with new credentials', async () => {
    const nextPassword = 'UpdatedPassword456!'

    const user = await registerUser(ctx.app, {
      email: 'cred@test.com',
      name: 'Credential User',
    })

    const currentPassword =
      (user as { password?: string }).password ?? 'Password123!'

    await request(ctx.app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({
        email: user.user.email,
        password: currentPassword,
      })
      .expect(201)

    await request(ctx.app.getHttpServer())
      .patch(`/api/v1/users/${user.user.id}/password`)
      .set(bearer(user.accessToken))
      .send({
        currentPassword,
        newPassword: nextPassword,
      })
      .expect(200)

    await request(ctx.app.getHttpServer())
      .post('/api/v1/auth/login')
      .send({
        email: user.user.email,
        password: nextPassword,
      })
      .expect(201)
  })

  it('PUT /api/v1/users/:userId/memberships updates role and DELETE /api/v1/users/:userId removes user', async () => {
    const owner = await registerUser(ctx.app, { email: 'org-owner@test.com' })

    const createRes = await request(ctx.app.getHttpServer())
      .post('/api/v1/users')
      .set(bearer(owner.accessToken))
      .send({
        name: 'Member To Manage',
        email: 'member-manage@test.com',
        organizationId: owner.organizationId,
        role: 'VIEWER',
      })
      .expect(201)

    const created = createRes.body as SafeUserResponse

    const roleRes = await request(ctx.app.getHttpServer())
      .put(`/api/v1/users/${created.id}/memberships`)
      .set(bearer(owner.accessToken))
      .send({
        organizationId: owner.organizationId,
        role: 'ADMIN',
      })
      .expect(200)

    const updated = roleRes.body as SafeUserResponse
    expect(updated.memberships).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          organizationId: owner.organizationId,
          role: 'ADMIN',
        }),
      ]),
    )

    await request(ctx.app.getHttpServer())
      .delete(`/api/v1/users/${created.id}`)
      .set(bearer(owner.accessToken))
      .expect(200)

    await request(ctx.app.getHttpServer())
      .get(`/api/v1/users/${created.id}`)
      .set(bearer(owner.accessToken))
      .expect(404)
  })

  it('rejects unauthenticated requests to /api/v1/users/me with 401', async () => {
    await request(ctx.app.getHttpServer())
      .get('/api/v1/users/me')
      .expect(401)
  })
})
