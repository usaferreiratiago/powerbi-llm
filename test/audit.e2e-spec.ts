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

type AuditActor = {
  id: string
  name: string
  email: string
}

type AuditLogItem = {
  id: string
  organizationId: string
  actorId?: string | null
  actor?: AuditActor | null
  action: string
  entity: string
  entityId?: string | null
  metadata?: unknown
  createdAt: string
}

type PaginatedAuditResponse = {
  items: AuditLogItem[]
  total: number
  page: number
  limit: number
  totalPages: number
}

describe('Audit logs (e2e)', () => {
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

  it('GET /audit-logs returns an empty paginated list for a freshly registered organization', async () => {
    const user = await registerUser(ctx.app)

    const res = await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${user.organizationId}/audit-logs`)
      .set(bearer(user.accessToken))
      .expect(200)

    const body = res.body as PaginatedAuditResponse
    expect(body.items).toEqual([])
    expect(body.total).toBe(0)
    expect(body.page).toBe(1)
    expect(body.limit).toBeGreaterThan(0)
    expect(body.totalPages).toBe(1)
  })

  it('creating a semantic model adds an audit entry with action and entity', async () => {
    const user = await registerUser(ctx.app)

    const modelRes = await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${user.organizationId}/semantic-models`)
      .set(bearer(user.accessToken))
      .send({ name: 'Audited Model' })
      .expect(201)

    const { id: modelId } = modelRes.body as { id: string }
    expect(typeof modelId).toBe('string')

    const entries = await ctx.prisma.auditLog.findMany({
      where: {
        organizationId: user.organizationId,
        entityId: modelId,
      },
    })
    expect(entries.length).toBeGreaterThanOrEqual(1)
    expect(entries[0]).toHaveProperty('action')
    expect(entries[0]).toHaveProperty('entity')

    const res = await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${user.organizationId}/audit-logs`)
      .query({ entityId: modelId, page: 1, limit: 10 })
      .set(bearer(user.accessToken))
      .expect(200)

    const body = res.body as PaginatedAuditResponse
    expect(body.page).toBe(1)
    expect(body.limit).toBe(10)
    expect(body.items.length).toBeGreaterThanOrEqual(1)
    expect(body.items.some((entry) => entry.entityId === modelId)).toBe(true)
    expect(body.total).toBeGreaterThanOrEqual(1)
  })

  it("audit entries are scoped to the caller's organization", async () => {
    const alice = await registerUser(ctx.app, { email: 'alice@test.com' })
    const bob = await registerUser(ctx.app, { email: 'bob@test.com' })

    await request(ctx.app.getHttpServer())
      .post(`/api/v1/organizations/${alice.organizationId}/semantic-models`)
      .set(bearer(alice.accessToken))
      .send({ name: 'Alice Model' })
      .expect(201)

    const res = await request(ctx.app.getHttpServer())
      .get(`/api/v1/organizations/${bob.organizationId}/audit-logs`)
      .set(bearer(bob.accessToken))
      .expect(200)

    const body = res.body as PaginatedAuditResponse
    expect(body.items).toHaveLength(0)
    expect(body.total).toBe(0)
  })

  it('rejects access to an unknown or non-member organization identifier with 403', async () => {
    const user = await registerUser(ctx.app)

    await request(ctx.app.getHttpServer())
      .get('/api/v1/organizations/not-a-valid-uuid/audit-logs')
      .set(bearer(user.accessToken))
      .expect(403)
  })
})
/*
 * 20 9 1 7 15 8 5 14 18 9 17 21 5 18 9 2 5 9
 * 18 15 6 5 18 18 5 9 18 1
 */
